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
import type { LazyCleanup } from "./cleanup";
import {
  createChatDeps,
  handleChat,
  handleChatRequest,
  type ChatDeps,
  type RunAgentFn,
} from "./chat-handlers";
import type { LimitsConfig } from "./limits/config";
import type { UsageCounters } from "./limits/counters";
import type { RequestLimits } from "./limits/limits";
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
  "I've passed this to our duty manager. Their reply will appear here.";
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
    // US-16a: the handoff notice lookup; default: the user message, no notice.
    handoff?: { userMessageId: string; notice: string | null } | null;
    runAgent?: RunAgentFn;
    session?: CurrentSession | null;
    // US-9a: overrides of the permissive fake limits.
    limits?: Partial<FakeLimitsOptions>;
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
    findHandoffNotice: vi.fn<ChatData["findHandoffNotice"]>(async () =>
      options.handoff === undefined
        ? { userMessageId: USER_MESSAGE_ID, notice: null }
        : options.handoff,
    ),
    loadHistory: vi.fn<ChatData["loadHistory"]>(async () =>
      structuredClone(HISTORY),
    ),
    deleteUserMessage: vi.fn<ChatData["deleteUserMessage"]>(async () => {}),
  };
  const store: ConversationStore = {
    findConversation: vi.fn(async () => null),
    listLoggedSupportTickets: vi.fn(async () => []),
    listResolvedHandoffTimes: vi.fn(async () => []),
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
  const limits = fakeLimits(options.limits);
  // US-10: the lazy deletion; its background tasks are collected.
  const lazyTasks: Promise<void>[] = [];
  const lazyCleanup = {
    run: vi.fn<LazyCleanup["run"]>(async () => {}),
    runInBackground: vi.fn<LazyCleanup["runInBackground"]>((task) => {
      lazyTasks.push(task);
    }),
  };
  const deps: ChatDeps = {
    now: NOW,
    model,
    session,
    data,
    store,
    runAgent,
    runInBackground,
    tools: TOOLS,
    limits: limits.limits,
    lazyCleanup,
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
    limits,
    lazyCleanup,
    lazyTasks,
  };
}

// US-9a: fake demo limits; permissive unless a test overrides them.
interface FakeLimitsOptions {
  config: LimitsConfig;
  ipKey: () => string;
  admitMessage: UsageCounters["admitMessage"];
}

const LIMITS_CONFIG: LimitsConfig = {
  messagesPerVisitor: 20,
  messagesPerIp: 60,
  loginsPerIp: 30,
  maxMessageChars: 1000,
  dailyBudgetMicros: 150_000,
};

function fakeLimits(options: Partial<FakeLimitsOptions> = {}) {
  const config = vi.fn<RequestLimits["config"]>(
    () => options.config ?? LIMITS_CONFIG,
  );
  const ipKey = vi.fn<RequestLimits["ipKey"]>(
    options.ipKey ?? (() => "ip-key"),
  );
  const admitMessage = vi.fn<UsageCounters["admitMessage"]>(
    options.admitMessage ?? (async () => ({ ok: true })),
  );
  const admitLogin = vi.fn<UsageCounters["admitLogin"]>(async () => ({
    ok: true,
  }));
  const recordUsage = vi.fn<UsageCounters["recordUsage"]>(async () => {});
  const limits: RequestLimits = {
    config,
    ipKey,
    counters: { admitMessage, admitLogin, recordUsage },
  };
  return { limits, config, ipKey, admitMessage, admitLogin, recordUsage };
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
    // The 4000-character schema guard; the demo length limit (US-9a) is
    // raised here so it does not answer first.
    const { deps, data, tasks } = makeDeps({
      limits: { config: { ...LIMITS_CONFIG, maxMessageChars: 4000 } },
    });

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
      now: NOW,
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
      clientMessageId: CLIENT_MESSAGE_ID,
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

  it("ends with one done for the saved user message, and no notice, when the conversation is handed off", async () => {
    const { deps, data, tasks } = makeDeps({
      runAgent: runnerOf([], result("handed_off")),
    });

    const response = await handleChat(post(body()), deps);

    expectStreamHeaders(response);
    expect(await readEvents(response)).toEqual([
      { type: "done", messageId: USER_MESSAGE_ID, unsourced: false },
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

  it("ends with one done for the saved user message, and no notice again, in a handed-off conversation with no reply", async () => {
    const { deps, runAgent } = makeDeps({
      conversation: { id: CONVERSATION_ID, status: "handed_off" },
      duplicate: true,
      reply: null,
    });

    const response = await handleChat(post(body()), deps);

    expectStreamHeaders(response);
    expect(await readEvents(response)).toEqual([
      { type: "done", messageId: USER_MESSAGE_ID, unsourced: false },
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
      "create_support_ticket",
      "get_availability",
      "get_my_support_tickets",
      "get_my_tickets",
      "get_seat_info",
      "handoff_to_human",
      "search_events",
      "search_faq",
    ]);
  });
});

// ---- US-14c: the FAQ backend -----------------------------------------------

// AC3 (plan C1-C4): createChatDeps takes the backend from FAQ_BACKEND, and a
// configuration error is a generic 500, never a silent switch to FTS.
describe("POST /api/chat: FAQ backend (US-14c)", () => {
  const KEY = "sk-test-zz-9f31";

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function wire(env: Record<string, string | undefined>) {
    const queryRaw = vi.fn(async () => []);
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({
        data: [{ index: 0, embedding: new Array(3072).fill(0.01) }],
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const deps = createChatDeps({
      db: { $queryRaw: queryRaw } as unknown as PrismaClient,
      now: NOW,
      model: { stream: vi.fn() } as unknown as ChatModel,
      runInBackground: () => {},
      env,
    });
    const search = () =>
      deps.tools
        .find((tool) => tool.name === "search_faq")!
        .run(
          { query: "cloakroom" },
          {
            userId: SESSION.userId,
            now: NOW,
            signal: new AbortController().signal,
          },
        );
    return { search, fetch, queryRaw };
  }

  it("C1: FTS by default: one query and no request", async () => {
    const { search, fetch, queryRaw } = wire({ OPENAI_API_KEY: KEY });
    expect(await search()).toEqual({ results: [] });
    expect(fetch).not.toHaveBeenCalled();
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it("C2: hybrid embeds the query with OpenAI, then runs one query", async () => {
    const { search, fetch, queryRaw } = wire({
      FAQ_BACKEND: "hybrid",
      OPENAI_API_KEY: KEY,
    });
    expect(await search()).toEqual({ results: [] });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe("https://api.openai.com/v1/embeddings");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      `Bearer ${KEY}`,
    );
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it.each([
    ["an invalid FAQ_BACKEND", { FAQ_BACKEND: "other" }, "FAQ_BACKEND"],
    ["hybrid without a key", { FAQ_BACKEND: "hybrid" }, "OPENAI_API_KEY"],
  ])("C3: %s is a configuration error", (_label, env, variable) => {
    expect(() => wire(env)).toThrow(variable);
  });

  it("C4: failing deps give the generic 500, logged by name only", async () => {
    const error = Object.assign(new Error("FAQ_BACKEND zz-detail"), {
      name: "FaqBackendConfigError",
    });

    const response = await handleChatRequest(post(body()), () => {
      throw error;
    });

    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(await response.json()).toEqual({ error: "Something went wrong" });
    expect(consoleError.mock.calls).toEqual([
      ["chat failed", { name: "FaqBackendConfigError", code: undefined }],
    ]);
  });

  it("C4: working deps reach handleChat", async () => {
    const { deps, runAgent } = makeDeps({});
    const response = await handleChatRequest(post(body()), () => deps);
    expectStreamHeaders(response);
    await response.text();
    expect(runAgent).toHaveBeenCalledTimes(1);
  });
});

// ---- US-9a: demo limits ----------------------------------------------------

// AC3-AC6, AC12 and plan D3/D4 with fake limits (the counters and the DB are
// covered in limits.db.test.ts). Order: 403, 401, 413, 400, then 429 length;
// budget, visitor and IP after the 404 lookup and the user-message insert.
describe("POST /api/chat: demo limits (US-9a)", () => {
  const CAP = 16 * 1024;
  const TOO_LARGE = { error: "Request too large" };

  let consoleWarn: MockInstance<typeof console.warn>;
  beforeEach(() => {
    consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  const oversized = () => JSON.stringify(body({ text: "a".repeat(CAP) }));

  const usage = (inputTokens: number, outputTokens: number) => ({
    inputTokens,
    cachedInputTokens: 0,
    cacheCreationInputTokens: 0,
    outputTokens,
  });

  function expectNoticeBody(payload: unknown, kind: string) {
    expect(payload).toEqual({
      notice: { kind, text: expect.stringMatching(/\S/) },
    });
  }

  function expectLimitLogged(kind: string, ...secrets: string[]) {
    expect(consoleWarn).toHaveBeenCalledWith("chat limit hit", { kind });
    for (const call of [
      ...consoleWarn.mock.calls,
      ...consoleError.mock.calls,
    ]) {
      for (const secret of secrets) {
        expect(inspect(call, { depth: 10 })).not.toContain(secret);
      }
    }
  }

  it("answers 401 before reading an oversized body", async () => {
    const { deps, limits, data } = makeDeps({ session: null });
    const response = await handleChat(post(oversized()), deps);
    await expectJsonError(response, 401, { error: "Unauthorized" });
    expect(limits.admitMessage).not.toHaveBeenCalled();
    expect(data.insertUserMessage).not.toHaveBeenCalled();
  });

  it("answers 413 for a body over 16 KiB, before any limit", async () => {
    const { deps, limits, data, runAgent } = makeDeps({
      limits: { admitMessage: async () => ({ ok: false, kind: "visitor" }) },
    });
    const response = await handleChat(post(oversized()), deps);
    await expectJsonError(response, 413, TOO_LARGE);
    expect(limits.admitMessage).not.toHaveBeenCalled();
    expect(data.insertUserMessage).not.toHaveBeenCalled();
    expect(runAgent).not.toHaveBeenCalled();
  });

  it("answers 413 for a chunked body without Content-Length", async () => {
    const { deps } = makeDeps();
    const bytes = new TextEncoder().encode(oversized());
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 4096) {
          controller.enqueue(bytes.slice(i, i + 4096));
        }
        controller.close();
      },
    });
    const request = new NextRequest(CHAT_URL, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: stream,
      duplex: "half",
    } as ConstructorParameters<typeof NextRequest>[1]);
    expect(request.headers.get("content-length")).toBeNull();
    await expectJsonError(await handleChat(request, deps), 413, TOO_LARGE);
  });

  it("answers 400 for a schema error before the length limit", async () => {
    const { deps, limits } = makeDeps();
    const response = await handleChat(
      post(body({ text: "a".repeat(4001) })),
      deps,
    );
    await expectJsonError(response, 400, { error: "Invalid request" });
    expect(limits.admitMessage).not.toHaveBeenCalled();
  });

  it("answers 429 length for 1001 characters, before any lookup or insert", async () => {
    const { deps, limits, data, runAgent } = makeDeps();
    const text = "a".repeat(1001);
    const response = await handleChat(post(body({ text })), deps);

    expect(response.status).toBe(429);
    expect(response.headers.get("cache-control")).toBe(NO_STORE);
    expectNoticeBody(await response.json(), "length");
    expect(data.findOwnConversation).not.toHaveBeenCalled();
    expect(data.insertUserMessage).not.toHaveBeenCalled();
    expect(limits.ipKey).not.toHaveBeenCalled();
    expect(limits.admitMessage).not.toHaveBeenCalled();
    expect(runAgent).not.toHaveBeenCalled();
    expectLimitLogged("length", text);
  });

  it("uses the configured maximum", async () => {
    const { deps } = makeDeps({
      limits: { config: { ...LIMITS_CONFIG, maxMessageChars: 10 } },
    });
    const response = await handleChat(
      post(body({ text: "a".repeat(11) })),
      deps,
    );
    expect(response.status).toBe(429);
  });

  it("lets 1000 characters through and counts them before the model", async () => {
    const { deps, limits, runAgent, tasks } = makeDeps();
    const response = await handleChat(
      post(body({ text: ` ${"a".repeat(1000)} ` })),
      deps,
    );
    expectStreamHeaders(response);
    await readEvents(response);
    await Promise.all(tasks);

    expect(limits.ipKey).toHaveBeenCalledTimes(1);
    expect(limits.admitMessage).toHaveBeenCalledTimes(1);
    expect(limits.admitMessage).toHaveBeenCalledWith({
      visitorId: SESSION.visitorId,
      ipKey: "ip-key",
      now: NOW,
      config: LIMITS_CONFIG,
      checkBudget: true,
    });
    expect(limits.admitMessage.mock.invocationCallOrder[0]).toBeLessThan(
      runAgent.mock.invocationCallOrder[0],
    );
  });

  it("does not check or count the replay of a saved reply", async () => {
    const { deps, limits } = makeDeps({
      duplicate: true,
      reply: { id: ASSISTANT_MESSAGE_ID, text: "Row C.", unsourced: false },
      limits: { admitMessage: async () => ({ ok: false, kind: "budget" }) },
    });
    const response = await handleChat(post(body()), deps);
    expectStreamHeaders(response);
    expect(limits.admitMessage).not.toHaveBeenCalled();
  });

  it("does not check or count a repeated id still being answered (409)", async () => {
    const { deps, limits } = makeDeps({ duplicate: true, reply: null });
    const response = await handleChat(post(body()), deps);
    expect(response.status).toBe(409);
    expect(limits.admitMessage).not.toHaveBeenCalled();
  });

  it("does not check limits before the 404 lookup", async () => {
    const { deps, limits } = makeDeps({ conversation: null });
    const response = await handleChat(post(body()), deps);
    expect(response.status).toBe(404);
    expect(limits.ipKey).not.toHaveBeenCalled();
    expect(limits.admitMessage).not.toHaveBeenCalled();
  });

  it.each(["budget", "visitor", "ip"] as const)(
    "answers 429 %s, removes the inserted message and never runs the turn",
    async (kind) => {
      const { deps, data, runAgent, tasks } = makeDeps({
        limits: { admitMessage: async () => ({ ok: false, kind }) },
      });
      const response = await handleChat(post(body()), deps);

      expect(response.status).toBe(429);
      expect(response.headers.get("cache-control")).toBe(NO_STORE);
      expectNoticeBody(await response.json(), kind);
      expect(data.insertUserMessage).toHaveBeenCalledTimes(1);
      expect(data.deleteUserMessage).toHaveBeenCalledWith(USER_MESSAGE_ID);
      expect(data.loadHistory).not.toHaveBeenCalled();
      expect(runAgent).not.toHaveBeenCalled();
      expect(tasks).toEqual([]);
      expectLimitLogged(kind, TEXT, "ip-key");
    },
  );

  it("skips the budget check in a handed-off conversation", async () => {
    const { deps, limits } = makeDeps({
      conversation: { id: CONVERSATION_ID, status: "handed_off" },
      runAgent: runnerOf([], result("handed_off")),
    });
    await readEvents(await handleChat(post(body()), deps));
    expect(limits.admitMessage).toHaveBeenCalledWith(
      expect.objectContaining({ checkBudget: false }),
    );
  });

  it.each([
    ["the IP key", "ipKey"],
    ["the counters", "admitMessage"],
  ] as const)(
    "answers a generic 500 when %s fail, and removes the inserted message",
    async (_, failing) => {
      const fail = () => {
        throw Object.assign(new Error("IP_HASH_SECRET missing"), {
          code: "E_LIMITS",
        });
      };
      const { deps, data, runAgent, limits } = makeDeps({
        limits:
          failing === "ipKey"
            ? { ipKey: fail }
            : { admitMessage: async () => fail() },
      });
      const response = await handleChat(post(body()), deps);

      await expectJsonError(response, 500, { error: "Something went wrong" });
      expect(data.deleteUserMessage).toHaveBeenCalledWith(USER_MESSAGE_ID);
      expect(runAgent).not.toHaveBeenCalled();
      if (failing === "ipKey") {
        expect(limits.admitMessage).not.toHaveBeenCalled();
      }
      expectNoTextInLogs(TEXT);
      expectNoTextInLogs("IP_HASH_SECRET missing");
    },
  );

  it("answers a generic 500 for an invalid limit value, before the insert", async () => {
    const { deps, data, limits } = makeDeps();
    limits.config.mockImplementation(() => {
      throw new Error("DEMO_MESSAGES_PER_IP is invalid");
    });
    const response = await handleChat(post(body()), deps);
    await expectJsonError(response, 500, { error: "Something went wrong" });
    expect(data.insertUserMessage).not.toHaveBeenCalled();
    expect(limits.admitMessage).not.toHaveBeenCalled();
  });

  it.each([
    ["a reply", result("reply", ASSISTANT_MESSAGE_ID)],
    ["a fallback", result("fallback", ASSISTANT_MESSAGE_ID)],
    ["an error outcome", result("error")],
  ])("records the usage of every model call after %s", async (_, outcome) => {
    const runner = vi.fn<RunAgentFn>(async (_args, runDeps) => {
      runDeps.onModelUsage?.(usage(100, 20));
      runDeps.onModelUsage?.(usage(150, 30));
      return outcome;
    });
    const { deps, limits, tasks } = makeDeps({ runAgent: runner });
    await (await handleChat(post(body()), deps)).text();
    await Promise.all(tasks);

    expect(limits.recordUsage).toHaveBeenCalledTimes(1);
    expect(limits.recordUsage).toHaveBeenCalledWith({
      now: NOW,
      calls: [usage(100, 20), usage(150, 30)],
    });
  });

  it("records the usage reported before runAgent throws", async () => {
    const runner = vi.fn<RunAgentFn>(async (_args, runDeps) => {
      runDeps.onModelUsage?.(usage(70, 5));
      throw new Error("bug");
    });
    const { deps, limits, tasks } = makeDeps({ runAgent: runner });
    await (await handleChat(post(body()), deps)).text();
    await Promise.all(tasks);

    expect(limits.recordUsage).toHaveBeenCalledWith({
      now: NOW,
      calls: [usage(70, 5)],
    });
  });

  it("records the usage inside the background task", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runner = vi.fn<RunAgentFn>(async (_args, runDeps) => {
      runDeps.onModelUsage?.(usage(10, 1));
      await gate;
      return result("reply", ASSISTANT_MESSAGE_ID);
    });
    const { deps, limits, tasks, runInBackground } = makeDeps({
      runAgent: runner,
    });
    const response = await handleChat(post(body()), deps);
    expect(response.status).toBe(200);
    expect(runInBackground).toHaveBeenCalledTimes(1);
    expect(limits.recordUsage).not.toHaveBeenCalled();
    release();
    await Promise.all(tasks);
    expect(limits.recordUsage).toHaveBeenCalledTimes(1);
  });
});

// US-10: lazy deletion of expired data after a chat request that passed the
// Origin and session checks, whatever the later outcome (Decision log "US-10
// conversation expiry").
describe("POST /api/chat: lazy expiry (US-10)", () => {
  const MARKER = `expiry-marker-${randomUUID()}`;

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  type Made = ReturnType<typeof makeDeps>;

  function expectScheduledOnce({ lazyCleanup, lazyTasks }: Made) {
    expect(lazyCleanup.run).toHaveBeenCalledOnce();
    expect(lazyCleanup.runInBackground).toHaveBeenCalledOnce();
    expect(lazyTasks).toHaveLength(1);
  }

  function expectNotScheduled({ lazyCleanup, lazyTasks }: Made) {
    expect(lazyCleanup.run).not.toHaveBeenCalled();
    expect(lazyCleanup.runInBackground).not.toHaveBeenCalled();
    expect(lazyTasks).toHaveLength(0);
  }

  it("is scheduled after a turn", async () => {
    const made = makeDeps();

    const response = await handleChat(post(body()), made.deps);
    expectStreamHeaders(response);
    expect(await readEvents(response)).toEqual(REPLY_EVENTS);
    await Promise.all([...made.tasks, ...made.lazyTasks]);

    expectScheduledOnce(made);
  });

  it.each<[string, number, () => { made: Made; request: NextRequest }]>([
    [
      "a 400 (invalid body)",
      400,
      () => ({ made: makeDeps(), request: post("{not json") }),
    ],
    [
      "a 413 (body over 16 KiB)",
      413,
      () => ({
        made: makeDeps(),
        request: post(body({ text: "a".repeat(16 * 1024) })),
      }),
    ],
    [
      "a 429 length",
      429,
      () => ({
        made: makeDeps(),
        request: post(body({ text: "a".repeat(1001) })),
      }),
    ],
    [
      "a 429 visitor limit",
      429,
      () => ({
        made: makeDeps({
          limits: {
            admitMessage: async () => ({ ok: false, kind: "visitor" }),
          },
        }),
        request: post(body()),
      }),
    ],
    [
      "a 404 (no such conversation)",
      404,
      () => ({ made: makeDeps({ conversation: null }), request: post(body()) }),
    ],
    [
      "a 409 (reply still pending)",
      409,
      () => ({ made: makeDeps({ duplicate: true }), request: post(body()) }),
    ],
  ])("is scheduled after %s", async (_label, status, setup) => {
    const { made, request } = setup();

    const response = await handleChat(request, made.deps);

    expect(response.status).toBe(status);
    expect(made.runAgent).not.toHaveBeenCalled();
    expectScheduledOnce(made);
  });

  it("is scheduled after a 500 from the data layer", async () => {
    const made = makeDeps();
    made.data.findOwnConversation.mockRejectedValue(new Error("db down"));

    const response = await handleChat(post(body()), made.deps);

    await expectJsonError(response, 500, { error: "Something went wrong" });
    expectScheduledOnce(made);
  });

  it("is not scheduled after a 403 (missing Origin)", async () => {
    const made = makeDeps();

    const response = await handleChat(
      post(body(), { origin: null }),
      made.deps,
    );

    expect(response.status).toBe(403);
    expectNotScheduled(made);
  });

  it("is not scheduled after a 401 (no session)", async () => {
    const made = makeDeps({ session: null });

    const response = await handleChat(post(body()), made.deps);

    expect(response.status).toBe(401);
    expectNotScheduled(made);
  });

  it("is not scheduled when the session read fails (500)", async () => {
    const made = makeDeps();
    made.session.mockRejectedValue(new Error("db down"));

    const response = await handleChat(post(body()), made.deps);

    expect(response.status).toBe(500);
    expectNotScheduled(made);
  });

  it("logs a failed deletion by name only and keeps the response and the turn", async () => {
    const made = makeDeps();
    made.lazyCleanup.run.mockRejectedValue(
      Object.assign(new Error(`delete failed near "${MARKER}"`), {
        name: "ExpiryError",
        code: "P1001",
      }),
    );

    const response = await handleChat(post(body()), made.deps);
    expectStreamHeaders(response);
    expect(await readEvents(response)).toEqual(REPLY_EVENTS);
    await Promise.all([...made.tasks, ...made.lazyTasks]);

    expect(made.runAgent).toHaveBeenCalledOnce();
    expectScheduledOnce(made);
    expect(consoleError).toHaveBeenCalledWith("chat:expiry failed", {
      name: "ExpiryError",
      code: "P1001",
    });
    expectNoTextInLogs(MARKER);
  });
});

// US-10 AC5 (SPEC §8.4): application logs never carry message text, on any
// console channel, when the turn or the data layer fails.
describe("POST /api/chat: no message text in logs (US-10)", () => {
  it("logs no message text when the turn or the data layer throws it", async () => {
    const marker = `log-marker-${randomUUID()}`;
    const text = `Please keep ${marker} private`;
    const spies = [
      consoleError,
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "info").mockImplementation(() => {}),
    ];

    const failingTurn = makeDeps({
      runAgent: vi.fn<RunAgentFn>(async () => {
        throw new Error(`model failed on "${text}"`);
      }),
    });
    const first = await handleChat(post(body({ text })), failingTurn.deps);
    expect(first.status).toBe(200);
    await readEvents(first);
    await Promise.all(failingTurn.tasks);

    const failingData = makeDeps();
    failingData.data.findOwnConversation.mockRejectedValue(
      new Error(`query failed near "${text}"`),
    );
    const second = await handleChat(post(body({ text })), failingData.deps);
    expect(second.status).toBe(500);

    expect(consoleError).toHaveBeenCalled();
    for (const spy of spies) {
      for (const call of spy.mock.calls) {
        expect(inspect(call, { depth: 10 })).not.toContain(marker);
      }
    }
  });
});

// ---- US-16a: handoff ---------------------------------------------------------

// AC4-AC6 (SPEC §5.3, §6.3; Decision log "US-16 scope" (3), (4); plan R2,
// R3, correction 1): what the route streams for a handoff turn, a later
// message in a handed-off conversation and their retries.
describe("POST /api/chat: handoff (US-16a)", () => {
  const NOTICE_ID = randomUUID();
  const HANDOFF_EVENTS: AgentEvent[] = [
    { type: "tool_started", tool: "handoff_to_human" },
    { type: "tool_finished", tool: "handoff_to_human", status: "ok" },
    { type: "notice", text: HANDED_OFF_NOTICE },
  ];
  const SAVED: SavedReply = {
    id: ASSISTANT_MESSAGE_ID,
    text: "Let me pass this on.",
    unsourced: false,
  };

  it("CH1: a handoff turn streams what the core sent, adds nothing and keeps the user message", async () => {
    const { deps, data, tasks } = makeDeps({
      runAgent: runnerOf(HANDOFF_EVENTS, result("handoff", NOTICE_ID)),
    });

    const response = await handleChat(post(body()), deps);

    expectStreamHeaders(response);
    expect(await readEvents(response)).toEqual(HANDOFF_EVENTS);
    await Promise.all(tasks);
    expect(data.deleteUserMessage).not.toHaveBeenCalled();
  });

  it("CH2: a later message: saved, no model, one done for the user message, the lookup asked for this message", async () => {
    const { deps, data, model, tasks } = makeDeps({
      conversation: { id: CONVERSATION_ID, status: "handed_off" },
      runAgent: runnerOf([], result("handed_off")),
    });

    const response = await handleChat(post(body()), deps);

    expect(await readEvents(response)).toEqual([
      { type: "done", messageId: USER_MESSAGE_ID, unsourced: false },
    ]);
    await Promise.all(tasks);
    expect(data.findHandoffNotice).toHaveBeenCalledWith({
      conversationId: CONVERSATION_ID,
      clientMessageId: CLIENT_MESSAGE_ID,
    });
    expect(model.stream).not.toHaveBeenCalled();
    expect(data.deleteUserMessage).not.toHaveBeenCalled();
  });

  it("CH3: a message sent before another tab's handoff gets that notice, live and on retry", async () => {
    const handoff = {
      userMessageId: USER_MESSAGE_ID,
      notice: HANDED_OFF_NOTICE,
    };
    const live = makeDeps({
      runAgent: runnerOf([], result("handed_off")),
      handoff,
    });
    expect(await readEvents(await handleChat(post(body()), live.deps))).toEqual(
      [{ type: "notice", text: HANDED_OFF_NOTICE }],
    );

    const retry = makeDeps({
      conversation: { id: CONVERSATION_ID, status: "handed_off" },
      duplicate: true,
      reply: null,
      handoff,
    });
    expect(
      await readEvents(await handleChat(post(body()), retry.deps)),
    ).toEqual([{ type: "notice", text: HANDED_OFF_NOTICE }]);
    expect(retry.runAgent).not.toHaveBeenCalled();
  });

  it("CH4: a retry of the handoff turn replays the notice, with no model and no limit check", async () => {
    const { deps, runAgent, model, limits } = makeDeps({
      conversation: { id: CONVERSATION_ID, status: "handed_off" },
      duplicate: true,
      reply: null,
      handoff: { userMessageId: USER_MESSAGE_ID, notice: HANDED_OFF_NOTICE },
    });

    const response = await handleChat(post(body()), deps);

    expectStreamHeaders(response);
    expect(await readEvents(response)).toEqual([
      { type: "notice", text: HANDED_OFF_NOTICE },
    ]);
    expect(runAgent).not.toHaveBeenCalled();
    expect(model.stream).not.toHaveBeenCalled();
    expect(limits.admitMessage).not.toHaveBeenCalled();
  });

  it("CH4: a retry of a handoff turn with text replays the reply, done, then the notice", async () => {
    const { deps } = makeDeps({
      conversation: { id: CONVERSATION_ID, status: "handed_off" },
      duplicate: true,
      reply: SAVED,
      handoff: { userMessageId: USER_MESSAGE_ID, notice: HANDED_OFF_NOTICE },
    });

    expect(await readEvents(await handleChat(post(body()), deps))).toEqual([
      { type: "text_delta", text: SAVED.text },
      { type: "done", messageId: SAVED.id, unsourced: false },
      { type: "notice", text: HANDED_OFF_NOTICE },
    ]);
  });

  it("CH4: the notice is replayed even after the conversation went back to the bot", async () => {
    const { deps } = makeDeps({
      conversation: { id: CONVERSATION_ID, status: "bot" },
      duplicate: true,
      reply: null,
      handoff: { userMessageId: USER_MESSAGE_ID, notice: HANDED_OFF_NOTICE },
    });

    expect(await readEvents(await handleChat(post(body()), deps))).toEqual([
      { type: "notice", text: HANDED_OFF_NOTICE },
    ]);
  });

  it("CH5: a repeated id in a conversation that is not handed off, with no reply or notice, still gets 409", async () => {
    const { deps } = makeDeps({ duplicate: true, reply: null });
    await expectJsonError(
      await handleChat(post(body()), deps),
      409,
      PENDING_BODY,
    );
  });

  it("CH6: after outcome error, a stored notice keeps the user message, so a retry replays it", async () => {
    const { deps, data, tasks } = makeDeps({
      runAgent: runnerOf(
        [{ type: "error", message: "Sorry" }],
        result("error"),
      ),
      handoff: { userMessageId: USER_MESSAGE_ID, notice: HANDED_OFF_NOTICE },
    });

    await readEvents(await handleChat(post(body()), deps));
    await Promise.all(tasks);

    expect(data.findHandoffNotice).toHaveBeenCalled();
    expect(data.deleteUserMessage).not.toHaveBeenCalled();
  });

  it("CH6: a turn that throws keeps the user message when a notice is stored", async () => {
    const runAgent = vi.fn<RunAgentFn>(async () => {
      throw new Error("crashed");
    });
    const { deps, data, tasks } = makeDeps({
      runAgent,
      handoff: { userMessageId: USER_MESSAGE_ID, notice: HANDED_OFF_NOTICE },
    });

    await readEvents(await handleChat(post(body()), deps));
    await Promise.all(tasks);

    expect(data.deleteUserMessage).not.toHaveBeenCalled();
  });

  it("CH7: when the lookup after an error fails, the message stays and only the error's name is logged", async () => {
    const { deps, data, tasks } = makeDeps({
      runAgent: runnerOf(
        [{ type: "error", message: "Sorry" }],
        result("error"),
      ),
    });
    data.findHandoffNotice.mockRejectedValue(
      Object.assign(new Error(`lookup failed for "${TEXT}"`), {
        code: "P1001",
      }),
    );

    await readEvents(await handleChat(post(body()), deps));
    await Promise.all(tasks);

    expect(data.deleteUserMessage).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalled();
    expectNoTextInLogs(TEXT);
  });

  it("CH8: a later message over a visitor limit gets the 429 and is deleted; the budget is not checked", async () => {
    const { deps, data, limits, runAgent } = makeDeps({
      conversation: { id: CONVERSATION_ID, status: "handed_off" },
      limits: { admitMessage: async () => ({ ok: false, kind: "visitor" }) },
    });

    const response = await handleChat(post(body()), deps);

    expect(response.status).toBe(429);
    expect(limits.admitMessage).toHaveBeenCalledWith(
      expect.objectContaining({ checkBudget: false }),
    );
    expect(data.deleteUserMessage).toHaveBeenCalledWith(USER_MESSAGE_ID);
    expect(runAgent).not.toHaveBeenCalled();
  });

  // Decision log "Message during a resolve": the route's first read decides,
  // so runAgent (here one that would reply) is never called.
  const HANDED_OFF: ChatConversation = {
    id: CONVERSATION_ID,
    status: "handed_off",
  };

  it("CH9: when the first read says handed_off, the turn never runs: one done for the user message, no history read", async () => {
    const { deps, data, limits, runAgent, tasks } = makeDeps({
      conversation: HANDED_OFF,
    });

    const response = await handleChat(post(body()), deps);

    expectStreamHeaders(response);
    expect(await readEvents(response)).toEqual([
      { type: "done", messageId: USER_MESSAGE_ID, unsourced: false },
    ]);
    await Promise.all(tasks);
    expect(runAgent).not.toHaveBeenCalled();
    expect(data.loadHistory).not.toHaveBeenCalled();
    expect(data.deleteUserMessage).not.toHaveBeenCalled();
    expect(limits.admitMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ checkBudget: false }),
    );
  });

  it("CH10: when the first read says handed_off, a notice that answers the message is the whole stream", async () => {
    const { deps, data, runAgent, tasks } = makeDeps({
      conversation: HANDED_OFF,
      handoff: { userMessageId: USER_MESSAGE_ID, notice: HANDED_OFF_NOTICE },
    });

    const response = await handleChat(post(body()), deps);

    expectStreamHeaders(response);
    expect(await readEvents(response)).toEqual([
      { type: "notice", text: HANDED_OFF_NOTICE },
    ]);
    await Promise.all(tasks);
    expect(runAgent).not.toHaveBeenCalled();
    expect(data.deleteUserMessage).not.toHaveBeenCalled();
  });

  it("CH11: when the first read says handed_off and the notice lookup fails once, one error event, the message stays and only the error's name is logged", async () => {
    const { deps, data, runAgent, tasks } = makeDeps({
      conversation: HANDED_OFF,
    });
    // Only the first lookup fails: a second one followed by a delete would
    // lose the message.
    data.findHandoffNotice.mockRejectedValueOnce(
      Object.assign(new Error(`lookup failed for "${TEXT}"`), {
        code: "P1001",
      }),
    );

    const response = await handleChat(post(body()), deps);

    expectStreamHeaders(response);
    expect(await readEvents(response)).toEqual([
      {
        type: "error",
        message:
          "I'm sorry, something went wrong on our side. Please try again in a moment.",
      },
    ]);
    await Promise.all(tasks);
    expect(runAgent).not.toHaveBeenCalled();
    expect(data.deleteUserMessage).not.toHaveBeenCalled();
    expect(consoleError.mock.calls).toEqual([
      ["chat failed", { name: "Error", code: "P1001" }],
    ]);
  });
});
