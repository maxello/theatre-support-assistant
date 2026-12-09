import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { NextRequest } from "next/server";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { AgentEventSchema, type AgentEvent } from "@/agent/events";
import type { HistoryMessage } from "@/agent/history";
import type { ChatModel } from "@/agent/model/types";
import type { AgentResult, RunAgentDeps } from "@/agent/run-agent";
import type { ConversationStore } from "@/agent/store";
import type { AnyAgentTool } from "@/agent/tools/registry";
import type { PrismaClient } from "@/generated/prisma/client";
import type { ChatConversation, ChatData, SavedReply } from "./chat";
import {
  createChatDeps,
  handleChat,
  type ChatDeps,
  type RunAgentFn,
} from "./chat-handlers";
import type { CurrentSession } from "./session";

// US-5b: POST /api/chat with stub deps (SPEC §5.5, §5.6, §6.3, §8.1, §8.4;
// Decision log 2026-12-04 "Chat route basics", "Chat idempotency", "Chat
// retries and edge cases", "Handed-off chat request", "Client disconnect",
// "Chat conversation id"). The session, data layer, store, runner and
// background hook are injected; the DB wiring is covered in chat.db.test.ts.

const ORIGIN = "http://localhost:3000";
const CHAT_URL = `${ORIGIN}/api/chat`;
const NOW = new Date("2027-01-13T12:00:00Z");
const NO_STORE = "private, no-store";

const SESSION: CurrentSession = {
  sessionId: randomUUID(),
  role: "customer",
  userId: randomUUID(),
  visitorId: randomUUID(),
  displayName: "Emma Carter",
  personaKey: "a",
};

const CONVERSATION_ID = randomUUID();
const CLIENT_MESSAGE_ID = randomUUID();
const USER_MESSAGE_ID = randomUUID();
const ASSISTANT_MESSAGE_ID = randomUUID();
const TEXT = "Which seats are mine for the matinee, please?";

const HANDED_OFF_NOTICE =
  "I've passed this to our duty manager. They'll reply here shortly.";
const PENDING_BODY = {
  error: "Your previous message is still being answered. Please wait a moment.",
};

const HISTORY: HistoryMessage[] = [
  { role: "user", text: "Hello" },
  { role: "assistant", text: "Good evening! How can I help?" },
  { role: "user", text: TEXT },
];

const REPLY_EVENTS: AgentEvent[] = [
  { type: "text_delta", text: "Your seats " },
  { type: "text_delta", text: "are in row C." },
  { type: "done", messageId: ASSISTANT_MESSAGE_ID, unsourced: false },
];

// The tools handleChat must pass on to runAgent (US-6a AC6).
const TOOLS = [{ name: "fake_tool" }] as unknown as AnyAgentTool[];

const USAGE = {
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationInputTokens: 0,
  outputTokens: 0,
};

const result = (
  outcome: AgentResult["outcome"],
  messageId: string | null = null,
): AgentResult => ({ outcome, messageId, usage: USAGE });

function body(overrides: Record<string, unknown> = {}) {
  return {
    conversationId: CONVERSATION_ID,
    clientMessageId: CLIENT_MESSAGE_ID,
    text: TEXT,
    ...overrides,
  };
}

function post(
  payload: unknown,
  { origin = ORIGIN }: { origin?: string | null } = {},
): NextRequest {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (origin !== null) headers.origin = origin;
  return new NextRequest(CHAT_URL, {
    method: "POST",
    headers,
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
}

// A runner that emits the given events and returns the given result.
function runnerOf(
  events: AgentEvent[],
  outcome: AgentResult = result("reply", ASSISTANT_MESSAGE_ID),
) {
  return vi.fn<RunAgentFn>(async (_args, deps) => {
    for (const event of events) deps.emit(event);
    return outcome;
  });
}

function makeDeps(
  options: {
    conversation?: ChatConversation | null;
    duplicate?: boolean;
    reply?: SavedReply | null;
    runAgent?: RunAgentFn;
    session?: CurrentSession | null;
  } = {},
) {
  const conversation =
    options.conversation === undefined
      ? { id: CONVERSATION_ID, status: "bot" as const }
      : options.conversation;
  const session = vi.fn<ChatDeps["session"]>(async () =>
    options.session === undefined ? SESSION : options.session,
  );
  const data = {
    findOwnConversation: vi.fn<ChatData["findOwnConversation"]>(
      async () => conversation,
    ),
    findOrCreateLatestConversation: vi.fn<
      ChatData["findOrCreateLatestConversation"]
    >(async () => conversation ?? { id: CONVERSATION_ID, status: "bot" }),
    insertUserMessage: vi.fn<ChatData["insertUserMessage"]>(async () =>
      options.duplicate ? null : { messageId: USER_MESSAGE_ID },
    ),
    findReply: vi.fn<ChatData["findReply"]>(async () => options.reply ?? null),
    loadHistory: vi.fn<ChatData["loadHistory"]>(async () =>
      structuredClone(HISTORY),
    ),
    deleteUserMessage: vi.fn<ChatData["deleteUserMessage"]>(async () => {}),
  };
  const store: ConversationStore = {
    findConversation: vi.fn(async () => null),
    saveAssistantTurn: vi.fn(async () => ({ messageId: randomUUID() })),
  };
  const model = { stream: vi.fn() } as unknown as ChatModel & {
    stream: ReturnType<typeof vi.fn>;
  };
  const runAgent = vi.fn<RunAgentFn>(
    options.runAgent ?? runnerOf(REPLY_EVENTS),
  );
  const tasks: Promise<void>[] = [];
  const runInBackground = vi.fn<ChatDeps["runInBackground"]>((task) => {
    tasks.push(task);
  });
  const deps: ChatDeps = {
    now: NOW,
    model,
    session,
    data,
    store,
    runAgent,
    runInBackground,
    tools: TOOLS,
  };
  return {
    deps,
    session,
    data,
    store,
    model,
    runAgent,
    runInBackground,
    tasks,
  };
}

// Every NDJSON line, each parsed with the event schema.
async function readEvents(response: Response): Promise<AgentEvent[]> {
  const text = await response.text();
  expect(text.endsWith("\n")).toBe(true);
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => AgentEventSchema.parse(JSON.parse(line)));
}

function expectStreamHeaders(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/x-ndjson");
  expect(response.headers.get("cache-control")).toBe(NO_STORE);
  expect(response.headers.get("x-conversation-id")).toBe(CONVERSATION_ID);
}

async function expectJsonError(
  response: Response,
  status: number,
  payload: unknown,
) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe(NO_STORE);
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(await response.json()).toEqual(payload);
}

let consoleError: MockInstance<typeof console.error>;

beforeEach(() => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function expectNoTextInLogs(text: string) {
  for (const call of consoleError.mock.calls) {
    expect(inspect(call, { depth: 10 })).not.toContain(text);
  }
}

describe("POST /api/chat: checks before the stream", () => {
  it.each([
    ["missing", null],
    ["foreign", "https://evil.example"],
  ])(
    "returns 403 for a %s Origin without reading the session",
    async (_, origin) => {
      const { deps, session, runAgent } = makeDeps();

      const response = await handleChat(post(body(), { origin }), deps);

      await expectJsonError(response, 403, { error: "Forbidden" });
      expect(session).not.toHaveBeenCalled();
      expect(runAgent).not.toHaveBeenCalled();
    },
  );

  it("returns 401 without a customer session, before parsing the body", async () => {
    const { deps, session, data, runAgent } = makeDeps({ session: null });

    const response = await handleChat(post("not json"), deps);

    await expectJsonError(response, 401, { error: "Unauthorized" });
    expect(session).toHaveBeenCalledOnce();
    expect(data.insertUserMessage).not.toHaveBeenCalled();
    expect(runAgent).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ["a body that is not JSON", "{not json"],
    [
      "a missing conversationId key",
      { clientMessageId: CLIENT_MESSAGE_ID, text: TEXT },
    ],
    ["a conversationId that is not a UUID", body({ conversationId: "conv-1" })],
    [
      "a missing clientMessageId",
      { conversationId: CONVERSATION_ID, text: TEXT },
    ],
    ["a clientMessageId that is not a UUID", body({ clientMessageId: "42" })],
    [
      "a missing text",
      { conversationId: CONVERSATION_ID, clientMessageId: CLIENT_MESSAGE_ID },
    ],
    ["a text that is not a string", body({ text: 42 })],
    ["an empty text", body({ text: "" })],
    ["a whitespace-only text", body({ text: " \n\t " })],
    [
      "a text over 4000 characters after trimming",
      body({ text: `  ${"a".repeat(4001)}  ` }),
    ],
    ["an unknown field", body({ userId: randomUUID() })],
  ])("returns 400 for %s", async (_, payload) => {
    const { deps, data, runAgent } = makeDeps();

    const response = await handleChat(post(payload), deps);

    await expectJsonError(response, 400, { error: "Invalid request" });
    expect(data.findOwnConversation).not.toHaveBeenCalled();
    expect(data.insertUserMessage).not.toHaveBeenCalled();
    expect(runAgent).not.toHaveBeenCalled();
  });

  it("accepts 4000 characters with surrounding whitespace and stores the trimmed text", async () => {
    const text = "a".repeat(4000);
    const { deps, data, tasks } = makeDeps();

    const response = await handleChat(
      post(body({ text: `\n  ${text}  \n` })),
      deps,
    );
    await readEvents(response);
    await Promise.all(tasks);

    expect(response.status).toBe(200);
    expect(data.insertUserMessage).toHaveBeenCalledWith({
      conversationId: CONVERSATION_ID,
      clientMessageId: CLIENT_MESSAGE_ID,
      text,
      now: NOW,
    });
  });

  it("returns 404 for a conversation that is not the session's, without saving or running", async () => {
    const { deps, data, runAgent } = makeDeps({ conversation: null });

    const response = await handleChat(post(body()), deps);

    await expectJsonError(response, 404, { error: "Not found" });
    expect(data.findOwnConversation).toHaveBeenCalledWith({
      id: CONVERSATION_ID,
      userId: SESSION.userId,
      visitorId: SESSION.visitorId,
    });
    expect(data.insertUserMessage).not.toHaveBeenCalled();
    expect(runAgent).not.toHaveBeenCalled();
  });

  it("returns 500 with no-store and logs no message text when the data layer fails", async () => {
    const { deps, data, runAgent } = makeDeps();
    data.findOwnConversation.mockRejectedValue(
      Object.assign(new Error(`query failed near "${TEXT}"`), {
        code: "P1001",
      }),
    );

    const response = await handleChat(post(body()), deps);

    await expectJsonError(response, 500, { error: "Something went wrong" });
    expect(runAgent).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalled();
    expectNoTextInLogs(TEXT);
  });
});

describe("POST /api/chat: the stream", () => {
  it("streams the runner's events as NDJSON with the conversation id and no-store", async () => {
    const { deps, tasks } = makeDeps();

    const response = await handleChat(post(body()), deps);

    expectStreamHeaders(response);
    expect(await readEvents(response)).toEqual(REPLY_EVENTS);
    await Promise.all(tasks);
  });

  it("passes the session user, the stored history, the model and the tools, without a signal, to runAgent", async () => {
    const { deps, data, runAgent, model, store, tasks } = makeDeps();

    const response = await handleChat(post(body()), deps);
    await readEvents(response);
    await Promise.all(tasks);

    expect(runAgent).toHaveBeenCalledOnce();
    const [args, agentDeps] = runAgent.mock.calls[0];
    expect(args).toEqual({
      userId: SESSION.userId,
      conversationId: CONVERSATION_ID,
      messages: HISTORY,
      now: NOW,
      model,
    });
    expect(agentDeps.store).toBe(store);
    expect(agentDeps.tools).toBe(deps.tools);
    expect(agentDeps).not.toHaveProperty("signal");
    // The history is read after the new user message is saved.
    expect(data.loadHistory).toHaveBeenCalledWith(CONVERSATION_ID);
    expect(data.insertUserMessage.mock.invocationCallOrder[0]).toBeLessThan(
      data.loadHistory.mock.invocationCallOrder[0],
    );
  });

  it("hands the turn to runInBackground and ends the stream when the turn settles", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const runAgent = vi.fn<RunAgentFn>(async (_args, agentDeps) => {
      agentDeps.emit({ type: "text_delta", text: "Working on it" });
      await gate;
      agentDeps.emit({
        type: "done",
        messageId: ASSISTANT_MESSAGE_ID,
        unsourced: false,
      });
      return result("reply", ASSISTANT_MESSAGE_ID);
    });
    const { deps, runInBackground, tasks } = makeDeps({ runAgent });

    const response = await handleChat(post(body()), deps);

    expect(runInBackground).toHaveBeenCalledOnce();
    expect(tasks).toHaveLength(1);
    let settled = false;
    void tasks[0].then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);

    finish();
    expect(await readEvents(response)).toEqual([
      { type: "text_delta", text: "Working on it" },
      { type: "done", messageId: ASSISTANT_MESSAGE_ID, unsourced: false },
    ]);
    await tasks[0];
    expect(settled).toBe(true);
  });

  it("finds or creates the latest conversation for conversationId null", async () => {
    const created = randomUUID();
    const { deps, data, tasks } = makeDeps();
    data.findOrCreateLatestConversation.mockResolvedValue({
      id: created,
      status: "bot",
    });

    const response = await handleChat(
      post(body({ conversationId: null })),
      deps,
    );
    await readEvents(response);
    await Promise.all(tasks);

    expect(response.status).toBe(200);
    expect(response.headers.get("x-conversation-id")).toBe(created);
    expect(data.findOwnConversation).not.toHaveBeenCalled();
    expect(data.findOrCreateLatestConversation).toHaveBeenCalledWith({
      userId: SESSION.userId,
      visitorId: SESSION.visitorId,
      sessionId: SESSION.sessionId,
      now: NOW,
    });
    expect(data.insertUserMessage).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: created }),
    );
    expect(deps.runAgent).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: created }),
      expect.anything(),
    );
  });

  it("ends with one notice and no done when the conversation is handed off", async () => {
    const { deps, data, tasks } = makeDeps({
      runAgent: runnerOf([], result("handed_off")),
    });

    const response = await handleChat(post(body()), deps);

    expectStreamHeaders(response);
    expect(await readEvents(response)).toEqual([
      { type: "notice", text: HANDED_OFF_NOTICE },
    ]);
    await Promise.all(tasks);
    expect(data.insertUserMessage).toHaveBeenCalledOnce();
    expect(data.deleteUserMessage).not.toHaveBeenCalled();
  });

  it("deletes the inserted user message when the turn ends in outcome error", async () => {
    const errorEvent: AgentEvent = {
      type: "error",
      message:
        "I'm sorry, something went wrong on our side. Please try again in a moment.",
    };
    const { deps, data, tasks } = makeDeps({
      runAgent: runnerOf([errorEvent], result("error")),
    });

    const response = await handleChat(post(body()), deps);

    expectStreamHeaders(response);
    expect(await readEvents(response)).toEqual([errorEvent]);
    await Promise.all(tasks);
    expect(data.deleteUserMessage).toHaveBeenCalledExactlyOnceWith(
      USER_MESSAGE_ID,
    );
  });

  it("ends with one error event when the turn throws mid-stream, and deletes the user message", async () => {
    const runAgent = vi.fn<RunAgentFn>(async (_args, agentDeps) => {
      agentDeps.emit({ type: "text_delta", text: "Let me check" });
      throw Object.assign(new Error(`crashed on "${TEXT}"`), { code: "X1" });
    });
    const { deps, data, tasks } = makeDeps({ runAgent });

    const response = await handleChat(post(body()), deps);

    expectStreamHeaders(response);
    const events = await readEvents(response);
    await Promise.all(tasks);
    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({ type: "text_delta", text: "Let me check" });
    expect(events[1]).toMatchObject({ type: "error" });
    expect(data.deleteUserMessage).toHaveBeenCalledExactlyOnceWith(
      USER_MESSAGE_ID,
    );
    expect(consoleError).toHaveBeenCalled();
    expectNoTextInLogs(TEXT);
  });

  it("keeps the turn running after the client cancels the stream", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let agentDeps: RunAgentDeps | undefined;
    const runAgent = vi.fn<RunAgentFn>(async (_args, deps) => {
      agentDeps = deps;
      deps.emit({ type: "text_delta", text: "Partial" });
      await gate;
      return result("handed_off");
    });
    const { deps, data, tasks } = makeDeps({ runAgent });

    const response = await handleChat(post(body()), deps);
    expectStreamHeaders(response);
    expect(response.body).not.toBeNull();
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    finish();

    await expect(Promise.all(tasks)).resolves.toBeDefined();
    expect(agentDeps).toBeDefined();
    expect(agentDeps).not.toHaveProperty("signal");
    expect(data.deleteUserMessage).not.toHaveBeenCalled();
  });
});

describe("POST /api/chat: a repeated clientMessageId", () => {
  const SAVED: SavedReply = {
    id: ASSISTANT_MESSAGE_ID,
    text: "Your seats are in row C.",
    unsourced: false,
  };

  it("replays the saved reply as text_delta + done without running the turn", async () => {
    const { deps, data, model, runAgent } = makeDeps({
      duplicate: true,
      reply: SAVED,
    });

    const response = await handleChat(post(body()), deps);

    expectStreamHeaders(response);
    expect(await readEvents(response)).toEqual([
      { type: "text_delta", text: SAVED.text },
      { type: "done", messageId: SAVED.id, unsourced: false },
    ]);
    expect(data.findReply).toHaveBeenCalledWith({
      conversationId: CONVERSATION_ID,
      clientMessageId: CLIENT_MESSAGE_ID,
    });
    expect(runAgent).not.toHaveBeenCalled();
    expect(model.stream).not.toHaveBeenCalled();
    expect(data.deleteUserMessage).not.toHaveBeenCalled();
  });

  it("replays the saved unsourced flag", async () => {
    const { deps } = makeDeps({
      duplicate: true,
      reply: { ...SAVED, unsourced: true },
    });

    const response = await handleChat(post(body()), deps);

    expect((await readEvents(response)).at(-1)).toEqual({
      type: "done",
      messageId: SAVED.id,
      unsourced: true,
    });
  });

  it("returns 409 while no reply is saved yet", async () => {
    const { deps, runAgent } = makeDeps({ duplicate: true, reply: null });

    const response = await handleChat(post(body()), deps);

    await expectJsonError(response, 409, PENDING_BODY);
    expect(runAgent).not.toHaveBeenCalled();
  });

  it("sends the handed-off notice again, without done, in a handed-off conversation with no reply", async () => {
    const { deps, runAgent } = makeDeps({
      conversation: { id: CONVERSATION_ID, status: "handed_off" },
      duplicate: true,
      reply: null,
    });

    const response = await handleChat(post(body()), deps);

    expectStreamHeaders(response);
    expect(await readEvents(response)).toEqual([
      { type: "notice", text: HANDED_OFF_NOTICE },
    ]);
    expect(runAgent).not.toHaveBeenCalled();
  });

  it("replays a saved reply even when the conversation is now handed off", async () => {
    const { deps } = makeDeps({
      conversation: { id: CONVERSATION_ID, status: "handed_off" },
      duplicate: true,
      reply: SAVED,
    });

    const response = await handleChat(post(body()), deps);

    expect(await readEvents(response)).toEqual([
      { type: "text_delta", text: SAVED.text },
      { type: "done", messageId: SAVED.id, unsourced: false },
    ]);
  });
});

// US-6a AC5, AC6 (Decision log "Cards stored with messages"; plan D6, A4,
// A5): a replay emits the stored cards between the text and `done`, and the
// real wiring passes the two playbill tools.
describe("POST /api/chat: cards (US-6a)", () => {
  const CARD = {
    kind: "event" as const,
    data: {
      eventId: "0193a0b2-0000-7000-8000-0000000000e1",
      title: "The Lantern Keeper",
      genre: "drama",
      hall: { key: "large", name: "Main Hall" },
      description: "A lighthouse keeper and a stranded sailor.",
      startsAt: "2027-01-16T19:30:00.000Z",
      priceFromPence: 2500,
    },
  };
  const CARD_2 = {
    kind: "event" as const,
    data: {
      ...CARD.data,
      eventId: "0193a0b2-0000-7000-8000-0000000000e2",
      startsAt: "2027-01-17T15:00:00.000Z",
    },
  };
  const SAVED_WITH_CARDS = {
    id: ASSISTANT_MESSAGE_ID,
    text: "Here is what's on this weekend.",
    unsourced: false,
    cards: [CARD, CARD_2],
  };

  it("replays the stored cards after the text and before done", async () => {
    const { deps, runAgent } = makeDeps({
      duplicate: true,
      reply: SAVED_WITH_CARDS,
    });

    const response = await handleChat(post(body()), deps);

    expectStreamHeaders(response);
    expect(await readEvents(response)).toEqual([
      { type: "text_delta", text: SAVED_WITH_CARDS.text },
      { type: "card", ...CARD },
      { type: "card", ...CARD_2 },
      { type: "done", messageId: ASSISTANT_MESSAGE_ID, unsourced: false },
    ]);
    expect(runAgent).not.toHaveBeenCalled();
  });

  it("wires the playbill and ticket tools in createChatDeps", () => {
    const deps = createChatDeps({
      db: {} as PrismaClient,
      now: NOW,
      model: { stream: vi.fn() } as unknown as ChatModel,
      runInBackground: () => {},
    });

    expect(deps.tools.map((tool) => tool.name).sort()).toEqual([
      "get_availability",
      "get_my_tickets",
      "get_seat_info",
      "search_events",
    ]);
  });
});
