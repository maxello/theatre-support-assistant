import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AgentEventSchema, type AgentEvent } from "./events";
import { ERROR_MESSAGE, FALLBACK, TOOL_ERROR } from "./fallbacks";
import { RESOLVED_HANDOFF_MARKER, type HistoryMessage } from "./history";
import type { ModelRequest } from "./model/types";
import { createStubModel, type StubModel, type StubStep } from "./model/stub";
import { buildSystem } from "./prompt";
import {
  REPLY_LANGUAGE_REMINDER,
  runAgent,
  type RunAgentDeps,
} from "./run-agent";
import {
  EFFORT,
  MAX_ITERATIONS,
  MAX_TOKENS,
  HANDOFF_SETTLE_MS,
  MODEL_ID,
  TOOL_TIMEOUT_MS,
  TURN_DEADLINE_MS,
} from "./settings";
import type { AssistantTurn, ConversationStore } from "./store";
import { createFaqTools, type FaqHit } from "./tools/faq";
import {
  createHandoffTools,
  HANDOFF_NOTICE,
  type HandoffData,
} from "./tools/handoff";
import {
  defineTool,
  ToolOutcomeUnknownError,
  ToolResultError,
  toToolDefinitions,
  type AnyAgentTool,
  type ToolContext,
} from "./tools/registry";
import {
  createSupportTicketTools,
  type SupportTicketCategory,
  type SupportTicketsData,
} from "./tools/support-tickets";

// US-5a: the agent loop (SPEC §5.2-§5.4, §8.2, §8.3) with the scripted stub
// model, an in-memory store and an injected clock. Tools exist only here.

const USER_ID = "0193a0b2-0000-7000-8000-000000000001";
const OTHER_USER_ID = "0193a0b2-0000-7000-8000-000000000002";
const CONVERSATION_ID = "0193a0b2-0000-7000-8000-0000000000c1";
const MESSAGE_ID = "0193a0b2-0000-7000-8000-0000000000a1";
const NOW = new Date("2027-02-10T12:00:00Z");
const USER_TEXT = "What's on this weekend? My code word is plum-velvet.";

// ---- content blocks and script steps ------------------------------------

const text = (value: string) => ({
  type: "text",
  text: value,
  citations: null,
});
const thinking = (signature: string) => ({
  type: "thinking",
  thinking: "",
  signature,
});
const toolUse = (id: string, name: string, input: unknown) => ({
  type: "tool_use",
  id,
  name,
  input,
});

function reply(
  content: unknown[],
  stop_reason = "end_turn",
  usage?: Record<string, number | null>,
): StubStep {
  return { message: { content, stop_reason, usage } } as StubStep;
}

// ---- in-memory store -----------------------------------------------------

function createFakeStore(status: "bot" | "handed_off" | "closed" = "bot") {
  const saved: AssistantTurn[] = [];
  const lookups: Array<[string, string]> = [];
  let failSave = false;
  const store: ConversationStore = {
    async findConversation(id, userId) {
      lookups.push([id, userId]);
      return id === CONVERSATION_ID && userId === USER_ID
        ? { id, status }
        : null;
    },
    async listLoggedSupportTickets() {
      return [];
    },
    listResolvedHandoffTimes: async () => [],
    async saveAssistantTurn(turn) {
      if (failSave) {
        throw Object.assign(new Error("relation db.internal is locked"), {
          code: "P1001",
        });
      }
      saved.push(structuredClone(turn));
      return { messageId: MESSAGE_ID };
    },
  };
  return {
    store,
    saved,
    lookups,
    failNextSave: () => {
      failSave = true;
    },
  };
}

// ---- tools ---------------------------------------------------------------

let ticks = 0;
const clock = () => ticks;
const contexts: ToolContext[] = [];
const runs: string[] = [];

const EchoInput = z.object({ word: z.string().min(1) }).strict();
const EchoOutput = z.object({ echo: z.string() }).strict();

const echoTool = defineTool({
  name: "echo_tool",
  description: "Echo a word.",
  input: EchoInput,
  output: EchoOutput,
  run: async (input, ctx) => {
    runs.push(`echo:${input.word}`);
    contexts.push(ctx);
    ticks += 250;
    return { echo: input.word };
  },
});

const throwingTool = defineTool({
  name: "throwing_tool",
  description: "Always fails.",
  input: z.object({}).strict(),
  output: EchoOutput,
  run: async () => {
    runs.push("throwing");
    ticks += 40;
    throw Object.assign(new Error("connect ECONNREFUSED db.internal:5432"), {
      code: "ECONNREFUSED",
    });
  },
});

const badOutputTool = defineTool({
  name: "bad_output_tool",
  description: "Returns the wrong shape.",
  input: z.object({}).strict(),
  output: EchoOutput,
  run: async () => {
    runs.push("bad_output");
    return { echo: 42, leaked: "internal-row-7" } as never;
  },
});

const hangingSignals: AbortSignal[] = [];
const hangingTool = defineTool({
  name: "hanging_tool",
  description: "Never finishes.",
  input: z.object({}).strict(),
  output: EchoOutput,
  run: (_, ctx) => {
    runs.push("hanging");
    hangingSignals.push(ctx.signal);
    return new Promise(() => {});
  },
});

const ALL_TOOLS: AnyAgentTool[] = [
  echoTool,
  throwingTool,
  badOutputTool,
  hangingTool,
];

// ---- runner --------------------------------------------------------------

interface RunOptions {
  tools?: AnyAgentTool[];
  history?: HistoryMessage[];
  status?: "bot" | "handed_off" | "closed";
  conversationId?: string;
  userId?: string;
  signal?: AbortSignal;
  failSave?: boolean;
  // Makes deps.emit throw for matching events (a broken stream sink).
  emitThrows?: (event: AgentEvent) => boolean;
}

function start(script: StubStep[], options: RunOptions = {}) {
  const model = createStubModel(script);
  const events: AgentEvent[] = [];
  const fake = createFakeStore(options.status);
  if (options.failSave) fake.failNextSave();
  const deps: RunAgentDeps = {
    store: fake.store,
    tools: options.tools ?? ALL_TOOLS,
    emit: (event) => {
      if (options.emitThrows?.(event)) {
        throw Object.assign(new Error("stream closed: Good evening"), {
          code: "ERR_STREAM_CLOSED",
        });
      }
      events.push(event);
    },
    clock,
    signal: options.signal,
  };
  const promise = runAgent(
    {
      userId: options.userId ?? USER_ID,
      conversationId: options.conversationId ?? CONVERSATION_ID,
      messages: options.history ?? [{ role: "user", text: USER_TEXT }],
      now: NOW,
      model,
    },
    deps,
  );
  return { model, events, fake, promise };
}

async function run(script: StubStep[], options: RunOptions = {}) {
  const started = start(script, options);
  const result = await started.promise;
  return { ...started, result };
}

// Guards, so a missing request or saved turn fails on an assertion.
function requestAt(model: StubModel, index: number): ModelRequest {
  expect(model.requests.length).toBeGreaterThan(index);
  return model.requests[index];
}
function savedTurn(fake: { saved: AssistantTurn[] }): AssistantTurn {
  expect(fake.saved).toHaveLength(1);
  return fake.saved[0];
}

const streamedText = (events: AgentEvent[]) =>
  events
    .filter((event) => event.type === "text_delta")
    .map((event) => (event.type === "text_delta" ? event.text : ""))
    .join("");

const lastUserContent = (request: ModelRequest) =>
  (request.messages.at(-1) as { role: string; content: unknown }).content;

// US-12 follow-up 3 (Decision log "Reply language reminder"): the fixed text
// block after the tool_result blocks of every tool-results message.
const REMINDER_BLOCK = { type: "text", text: REPLY_LANGUAGE_REMINDER };

const allOutput = (r: {
  events: AgentEvent[];
  fake: { saved: AssistantTurn[] };
  model: { requests: unknown[] };
}) =>
  JSON.stringify(r.events) +
  JSON.stringify(r.fake.saved) +
  JSON.stringify(r.model.requests);

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  ticks = 0;
  contexts.length = 0;
  runs.length = 0;
  hangingSignals.length = 0;
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
  vi.useRealTimers();
});

// ---- tests ---------------------------------------------------------------

describe("runAgent: final answer", () => {
  it("streams text deltas, saves the reply and ends with done", async () => {
    const r = await run([
      reply([thinking("sig-1"), text("Good evening. "), text("Two shows.")]),
    ]);

    expect(r.events).toEqual([
      { type: "text_delta", text: "Good evening." },
      { type: "text_delta", text: " Two shows." },
      { type: "done", messageId: MESSAGE_ID, unsourced: false },
    ]);
    for (const event of r.events) {
      expect(AgentEventSchema.safeParse(event).success).toBe(true);
    }
    expect(r.result.outcome).toBe("reply");
    expect(r.result.messageId).toBe(MESSAGE_ID);
    expect(r.fake.saved).toHaveLength(1);
    expect(savedTurn(r.fake)).toMatchObject({
      conversationId: CONVERSATION_ID,
      text: "Good evening. Two shows.",
      toolCalls: [],
    });
    expect(r.model.requests).toHaveLength(1);
  });

  it("sums usage over iterations and reports it", async () => {
    const r = await run([
      reply([toolUse("tu_1", "echo_tool", { word: "hi" })], "tool_use", {
        input_tokens: 100,
        output_tokens: 20,
        cache_read_input_tokens: 4000,
        cache_creation_input_tokens: 0,
      }),
      reply([text("Done.")], "end_turn", {
        input_tokens: 150,
        output_tokens: 30,
        cache_read_input_tokens: 3900,
        cache_creation_input_tokens: null,
      }),
    ]);

    expect(r.result.usage).toEqual({
      inputTokens: 250,
      cachedInputTokens: 7900,
      cacheCreationInputTokens: 0,
      outputTokens: 50,
    });
  });

  it("counts cache creation tokens", async () => {
    const r = await run([
      reply([text("Hello.")], "end_turn", {
        input_tokens: 10,
        output_tokens: 3,
        cache_read_input_tokens: null,
        cache_creation_input_tokens: 600,
      }),
    ]);
    expect(r.result.usage).toEqual({
      inputTokens: 10,
      cachedInputTokens: 0,
      cacheCreationInputTokens: 600,
      outputTokens: 3,
    });
  });
});

describe("runAgent: request shape", () => {
  it("sends the model settings, the system blocks and strict tools", async () => {
    const r = await run([reply([text("Hello.")])]);
    const request = requestAt(r.model, 0) as unknown as Record<string, unknown>;

    expect(request.model).toBe(MODEL_ID);
    expect(MODEL_ID).toBe("claude-haiku-5-5");
    expect(request.max_tokens).toBe(MAX_TOKENS);
    expect(MAX_TOKENS).toBe(4096);
    expect(request.output_config).toEqual({ effort: EFFORT });
    expect(EFFORT).toBe("low");
    expect(request.thinking).toEqual({ type: "adaptive" });
    expect(request.system).toEqual(buildSystem(NOW));
    expect(request.tools).toEqual(toToolDefinitions(ALL_TOOLS));
    for (const key of ["temperature", "top_p", "top_k", "stream"]) {
      expect(request).not.toHaveProperty(key);
    }
  });

  it("maps stored history to user and assistant turns, ending with the user", async () => {
    const history: HistoryMessage[] = [
      { role: "user", text: "Hi" },
      { role: "assistant", text: "Good evening." },
      { role: "notice", text: "Transferring you to the duty manager." },
      { role: "operator", text: "Sam here." },
      { role: "user", text: "Thanks" },
    ];
    const r = await run([reply([text("You're welcome.")])], { history });

    expect(requestAt(r.model, 0).messages).toEqual([
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Good evening." },
      { role: "assistant", content: "Duty manager: Sam here." },
      { role: "user", content: "Thanks" },
    ]);
  });

  it("never sends a stored message with empty or blank text", async () => {
    const history: HistoryMessage[] = [
      { role: "user", text: "Hi" },
      { role: "assistant", text: "" },
      { role: "user", text: "Hello?" },
      { role: "assistant", text: "  \n " },
      { role: "user", text: "Anyone there?" },
    ];
    const r = await run([reply([text("Yes, sorry.")])], { history });

    expect(requestAt(r.model, 0).messages).toEqual([
      { role: "user", content: "Hi" },
      { role: "user", content: "Hello?" },
      { role: "user", content: "Anyone there?" },
    ]);
  });

  it("passes the assistant content back unchanged with one user message of results", async () => {
    const firstContent = [
      thinking("sig-1"),
      text("Let me check."),
      toolUse("tu_1", "echo_tool", { word: "hi" }),
    ];
    const r = await run([
      reply(firstContent, "tool_use"),
      reply([thinking("sig-2"), text("Done.")]),
    ]);

    expect(r.model.requests).toHaveLength(2);

    const [first, second] = r.model.requests;
    expect(second.system).toEqual(first.system);
    expect(second.tools).toEqual(first.tools);
    expect(second.messages).toEqual([
      ...first.messages,
      { role: "assistant", content: firstContent },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "tu_1",
            content: JSON.stringify({ echo: "hi" }),
          },
          REMINDER_BLOCK,
        ],
      },
    ]);
  });

  it("rejects an empty history before calling the model", async () => {
    const { model, promise } = start([reply([text("x")])], { history: [] });
    await expect(promise).rejects.toBeInstanceOf(z.ZodError);
    expect(model.requests).toHaveLength(0);
  });

  it("rejects a history that does not end with a user message", async () => {
    const { model, promise } = start([reply([text("x")])], {
      history: [
        { role: "user", text: "Hi" },
        { role: "assistant", text: "Hello." },
      ],
    });
    await expect(promise).rejects.toBeInstanceOf(z.ZodError);
    expect(model.requests).toHaveLength(0);
  });
});

describe("runAgent: tools", () => {
  it("runs a valid call, returns the result and records it", async () => {
    const r = await run([
      reply([toolUse("tu_1", "echo_tool", { word: "hi" })], "tool_use"),
      reply([toolUse("tu_2", "echo_tool", { word: "again" })], "tool_use"),
      reply([text("Done.")]),
    ]);

    expect(runs).toEqual(["echo:hi", "echo:again"]);
    expect(r.events.slice(0, 4)).toEqual([
      { type: "tool_started", tool: "echo_tool" },
      { type: "tool_finished", tool: "echo_tool", status: "ok" },
      { type: "tool_started", tool: "echo_tool" },
      { type: "tool_finished", tool: "echo_tool", status: "ok" },
    ]);
    expect(savedTurn(r.fake).toolCalls).toEqual([
      {
        tool: "echo_tool",
        input: { word: "hi" },
        result: { echo: "hi" },
        isError: false,
        startedAt: NOW,
        durationMs: 250,
      },
      {
        tool: "echo_tool",
        input: { word: "again" },
        result: { echo: "again" },
        isError: false,
        startedAt: new Date(NOW.getTime() + 250),
        durationMs: 250,
      },
    ]);
    expect(savedTurn(r.fake).createdAt).toEqual(new Date(NOW.getTime() + 500));
    expect(r.result.outcome).toBe("reply");
  });

  it("gives the tool the userId and now from runAgent, never from the model", async () => {
    const r = await run([
      reply([toolUse("tu_1", "echo_tool", { word: "hi" })], "tool_use"),
      reply(
        [toolUse("tu_2", "echo_tool", { word: "x", userId: OTHER_USER_ID })],
        "tool_use",
      ),
      reply([text("Done.")]),
    ]);

    expect(contexts).toHaveLength(1);
    expect(contexts[0].userId).toBe(USER_ID);
    expect(contexts[0].now).toEqual(NOW);
    expect(contexts[0].signal).toBeInstanceOf(AbortSignal);
    expect(runs).toEqual(["echo:hi"]);
    expect(lastUserContent(requestAt(r.model, 2))).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tu_2",
        content: TOOL_ERROR.invalidInput,
        is_error: true,
      },
      REMINDER_BLOCK,
    ]);
  });

  it.each([
    [
      "invalid input",
      toolUse("tu_1", "echo_tool", { word: "" }),
      TOOL_ERROR.invalidInput,
      { word: "" },
      "echo_tool",
    ],
    [
      "a throwing tool",
      toolUse("tu_1", "throwing_tool", {}),
      TOOL_ERROR.failed,
      {},
      "throwing_tool",
    ],
    [
      "invalid output",
      toolUse("tu_1", "bad_output_tool", {}),
      TOOL_ERROR.failed,
      {},
      "bad_output_tool",
    ],
  ])(
    "returns an is_error result for %s and continues",
    async (_, block, message, input, tool) => {
      const r = await run([
        reply([block], "tool_use"),
        reply([text("Sorry, I couldn't check that.")]),
      ]);

      expect(lastUserContent(requestAt(r.model, 1))).toEqual([
        {
          type: "tool_result",
          tool_use_id: "tu_1",
          content: message,
          is_error: true,
        },
        REMINDER_BLOCK,
      ]);
      expect(r.events).toContainEqual({
        type: "tool_finished",
        tool,
        status: "error",
      });
      expect(savedTurn(r.fake).toolCalls).toEqual([
        expect.objectContaining({ tool, input, result: null, isError: true }),
      ]);
      expect(r.result.outcome).toBe("reply");
      expect(r.events.at(-1)).toEqual({
        type: "done",
        messageId: MESSAGE_ID,
        unsourced: false,
      });
      const output = allOutput(r);
      for (const secret of ["ECONNREFUSED", "db.internal", "internal-row-7"]) {
        expect(output).not.toContain(secret);
      }
    },
  );

  it("does not run the tool on invalid input", async () => {
    const r = await run([
      reply([toolUse("tu_1", "echo_tool", { word: "" })], "tool_use"),
      reply([text("ok")]),
    ]);
    expect(runs).toEqual([]);
    expect(r.model.requests).toHaveLength(2);
    expect(r.events.at(-1)).toEqual({
      type: "done",
      messageId: MESSAGE_ID,
      unsourced: false,
    });
  });

  it("times out a tool, aborts its signal and continues", async () => {
    vi.useFakeTimers();
    const { model, events, fake, promise } = start([
      reply([toolUse("tu_1", "hanging_tool", {})], "tool_use"),
      reply([text("That took too long.")]),
    ]);

    await vi.advanceTimersByTimeAsync(TOOL_TIMEOUT_MS - 1);
    expect(hangingSignals).toHaveLength(1);
    expect(hangingSignals[0].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await promise;

    expect(TOOL_TIMEOUT_MS).toBe(10_000);
    expect(hangingSignals[0].aborted).toBe(true);
    expect(lastUserContent(requestAt(model, 1))).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tu_1",
        content: TOOL_ERROR.failed,
        is_error: true,
      },
      REMINDER_BLOCK,
    ]);
    expect(events).toContainEqual({
      type: "tool_finished",
      tool: "hanging_tool",
      status: "error",
    });
    expect(savedTurn(fake).toolCalls[0]).toMatchObject({
      tool: "hanging_tool",
      isError: true,
      result: null,
    });
    expect(result.outcome).toBe("reply");
  });

  it("returns all results of several calls in one user message, in order", async () => {
    const r = await run([
      reply(
        [
          toolUse("tu_1", "echo_tool", { word: "a" }),
          toolUse("tu_2", "throwing_tool", {}),
          toolUse("tu_3", "echo_tool", { word: "b" }),
        ],
        "tool_use",
      ),
      reply([text("Done.")]),
    ]);

    expect(r.model.requests).toHaveLength(2);

    const [first, second] = r.model.requests;
    expect(second.messages).toHaveLength(first.messages.length + 2);
    expect(lastUserContent(second)).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tu_1",
        content: JSON.stringify({ echo: "a" }),
      },
      {
        type: "tool_result",
        tool_use_id: "tu_2",
        content: TOOL_ERROR.failed,
        is_error: true,
      },
      {
        type: "tool_result",
        tool_use_id: "tu_3",
        content: JSON.stringify({ echo: "b" }),
      },
      REMINDER_BLOCK,
    ]);
    const started = r.events.filter((event) => event.type === "tool_started");
    const finished = r.events.filter((event) => event.type === "tool_finished");
    expect(started).toHaveLength(3);
    expect(finished).toHaveLength(3);
    expect(savedTurn(r.fake).toolCalls.map((call) => call.tool)).toEqual([
      "echo_tool",
      "throwing_tool",
      "echo_tool",
    ]);
  });

  it("separates the text of consecutive iterations", async () => {
    const r = await run([
      reply(
        [text("Let me check."), toolUse("tu_1", "echo_tool", { word: "a" })],
        "tool_use",
      ),
      reply([text("You have two tickets.")]),
    ]);

    expect(r.events.filter((event) => event.type === "text_delta")).toEqual([
      { type: "text_delta", text: "Let me check." },
      { type: "text_delta", text: "\n\n" },
      { type: "text_delta", text: "You have two tickets." },
    ]);
    expect(savedTurn(r.fake).text).toBe(
      "Let me check.\n\nYou have two tickets.",
    );
  });
});

describe("runAgent: unknown tool names", () => {
  it.each([
    ["an unknown", "missing_tool"],
    ["an empty", ""],
  ])(
    "gives %s tool name an is_error result and no tool events",
    async (_, name) => {
      const r = await run([
        reply([toolUse("tu_1", name, { word: "hi" })], "tool_use"),
        reply([text("Sorry, I couldn't check that.")]),
      ]);

      expect(lastUserContent(requestAt(r.model, 1))).toEqual([
        {
          type: "tool_result",
          tool_use_id: "tu_1",
          content: TOOL_ERROR.invalidInput,
          is_error: true,
        },
        REMINDER_BLOCK,
      ]);
      expect(
        r.events.filter(
          (event) =>
            event.type === "tool_started" || event.type === "tool_finished",
        ),
      ).toEqual([]);
      expect(savedTurn(r.fake).toolCalls).toEqual([
        expect.objectContaining({
          tool: name,
          input: { word: "hi" },
          result: null,
          isError: true,
        }),
      ]);
      expect(runs).toEqual([]);
      expect(r.result.outcome).toBe("reply");
      expect(r.events.at(-1)).toMatchObject({ type: "done" });
    },
  );
});

describe("runAgent: empty replies", () => {
  it("ends an end_turn with only thinking in the generic fallback", async () => {
    const r = await run([
      reply([thinking("sig-1")], "end_turn", {
        input_tokens: 40,
        output_tokens: 12,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      }),
    ]);

    expect(streamedText(r.events)).toBe(FALLBACK.generic);
    expect(savedTurn(r.fake).text).toBe(FALLBACK.generic);
    expect(r.result.outcome).toBe("fallback");
    expect(r.result.usage).toEqual({
      inputTokens: 40,
      cachedInputTokens: 0,
      cacheCreationInputTokens: 0,
      outputTokens: 12,
    });
    expect(r.events.at(-1)).toMatchObject({ type: "done" });
  });

  it("ends an empty end_turn after tool results in the generic fallback", async () => {
    const r = await run([
      reply([toolUse("tu_1", "echo_tool", { word: "hi" })], "tool_use"),
      reply([thinking("sig-2")], "end_turn"),
    ]);

    expect(streamedText(r.events)).toBe(FALLBACK.generic);
    expect(savedTurn(r.fake).text).toBe(FALLBACK.generic);
    expect(savedTurn(r.fake).toolCalls).toEqual([
      expect.objectContaining({ tool: "echo_tool", isError: false }),
    ]);
    expect(r.result.outcome).toBe("fallback");
  });
});

// fix/reply-leading-whitespace: no reply starts with whitespace, and a
// whitespace-only iteration never adds a "\n\n" join. Leading whitespace is
// dropped at the start of every iteration; streamed text is saved text.
describe("runAgent: whitespace", () => {
  const textDeltas = (events: AgentEvent[]) =>
    events.filter((event) => event.type === "text_delta");

  it.each([["\n"], [" "], ["\n\n"]])(
    "W1: drops whitespace-only text %j before a tool call",
    async (whitespace) => {
      const r = await run([
        reply(
          [text(whitespace), toolUse("tu_1", "echo_tool", { word: "a" })],
          "tool_use",
        ),
        reply([text("The cloakroom is in the foyer.")]),
      ]);

      expect(textDeltas(r.events)).toEqual([
        { type: "text_delta", text: "The cloakroom is in the foyer." },
      ]);
      expect(savedTurn(r.fake).text).toBe("The cloakroom is in the foyer.");
      expect(r.result.outcome).toBe("reply");
    },
  );

  it("W2: a whitespace-only middle iteration adds no join", async () => {
    const r = await run([
      reply(
        [text("Let me check."), toolUse("tu_1", "echo_tool", { word: "a" })],
        "tool_use",
      ),
      reply(
        [text("\n"), toolUse("tu_2", "echo_tool", { word: "b" })],
        "tool_use",
      ),
      reply([text("You have two tickets.")]),
    ]);

    expect(streamedText(r.events)).toBe(
      "Let me check.\n\nYou have two tickets.",
    );
    expect(savedTurn(r.fake).text).toBe(
      "Let me check.\n\nYou have two tickets.",
    );
  });

  it.each([
    ["  Hello", "Hello"],
    ["  Hello  world ", "Hello  world"],
  ])(
    "W3: trims the reply's whitespace at both ends in %j",
    async (chunk, expected) => {
      const r = await run([reply([text(chunk)])]);

      expect(streamedText(r.events)).toBe(expected);
      expect(savedTurn(r.fake).text).toBe(expected);
    },
  );

  it("W4: drops leading whitespace of a later iteration after the join", async () => {
    const r = await run([
      reply(
        [text("Let me check."), toolUse("tu_1", "echo_tool", { word: "a" })],
        "tool_use",
      ),
      reply([text("\nYou have two tickets.")]),
    ]);

    expect(textDeltas(r.events)).toEqual([
      { type: "text_delta", text: "Let me check." },
      { type: "text_delta", text: "\n\n" },
      { type: "text_delta", text: "You have two tickets." },
    ]);
    expect(savedTurn(r.fake).text).toBe(
      "Let me check.\n\nYou have two tickets.",
    );
  });

  it("W5: drops leading whitespace split over several chunks", async () => {
    const r = await run([reply([text(" "), text("\n"), text("Hi")])]);

    expect(textDeltas(r.events)).toEqual([{ type: "text_delta", text: "Hi" }]);
    expect(savedTurn(r.fake).text).toBe("Hi");
  });

  it.each([
    ["an end_turn", [reply([text("\n\n")])]],
    [
      "a tool call and an end_turn",
      [
        reply(
          [text(" \n"), toolUse("tu_1", "echo_tool", { word: "a" })],
          "tool_use",
        ),
        reply([text("\n")]),
      ],
    ],
  ])(
    "W6: ends an all-whitespace reply (%s) in the generic fallback",
    async (_, script) => {
      const r = await run(script);

      expect(textDeltas(r.events)).toEqual([
        { type: "text_delta", text: FALLBACK.generic },
      ]);
      expect(savedTurn(r.fake).text).toBe(FALLBACK.generic);
      expect(r.result.outcome).toBe("fallback");
    },
  );

  it("W7: whitespace-only text before a max_tokens stop adds no join", async () => {
    const r = await run([reply([text("\n ")], "max_tokens")]);

    expect(textDeltas(r.events)).toEqual([
      { type: "text_delta", text: FALLBACK.tooLong },
    ]);
    expect(savedTurn(r.fake).text).toBe(FALLBACK.tooLong);
    expect(r.result.outcome).toBe("fallback");
  });

  // Follow-up (PR #42 preview): trailing whitespace of an iteration is held
  // and sent only if real text follows in the same iteration.
  it.each([
    ["in one chunk", false],
    ["split before the marker", true],
  ])(
    "W8: drops the blank lines before a closing citation marker (%s)",
    async (_, split) => {
      // The citation helpers are defined with the US-11b tests below.
      const answer = "The cloakroom is in the foyer.\n\n";
      const marker = cite(CLOAKROOM_ID);
      const r = await citeRun(
        searchThen(
          split ? [text(answer), text(marker)] : [text(answer + marker)],
        ),
      );

      expectCleanStream(r);
      expect(savedTurn(r.fake).text).toBe("The cloakroom is in the foyer.");
      expect(citationEvents(r.events)).toEqual([
        { type: "citation", ...citationOf(CLOAKROOM_HIT) },
      ]);
      expect(doneEvent(r.events).unsourced).toBe(false);
    },
  );

  it.each([["\n"], [" "]])(
    "W9: drops trailing %j before a tool call; one join between the parts",
    async (whitespace) => {
      const r = await run([
        reply(
          [
            text(`Let me check.${whitespace}`),
            toolUse("tu_1", "echo_tool", { word: "a" }),
          ],
          "tool_use",
        ),
        reply([text("You have two tickets.")]),
      ]);

      expect(textDeltas(r.events)).toEqual([
        { type: "text_delta", text: "Let me check." },
        { type: "text_delta", text: "\n\n" },
        { type: "text_delta", text: "You have two tickets." },
      ]);
      expect(savedTurn(r.fake).text).toBe(
        "Let me check.\n\nYou have two tickets.",
      );
    },
  );

  it.each([[" "], ["\n"]])(
    "W10: sends inner whitespace %j split over chunks with the text after it",
    async (whitespace) => {
      const r = await run([
        reply([text("Hello"), text(whitespace), text("world")]),
      ]);

      expect(textDeltas(r.events)).toEqual([
        { type: "text_delta", text: "Hello" },
        { type: "text_delta", text: `${whitespace}world` },
      ]);
      expect(savedTurn(r.fake).text).toBe(`Hello${whitespace}world`);
    },
  );

  it.each([
    ["a space", [text("Hello"), text(" world ")]],
    ["a newline", [text("Hello world\n")]],
  ])("W11: drops %s at the end of the last chunk", async (_, content) => {
    const r = await run([reply(content)]);

    expect(streamedText(r.events)).toBe("Hello world");
    expect(savedTurn(r.fake).text).toBe("Hello world");
  });

  it("W12: drops trailing whitespace before a fallback; one join", async () => {
    const r = await run([
      { error: new Error("connection reset"), partialText: "Let me check\n" },
    ]);

    expect(streamedText(r.events)).toBe(`Let me check\n\n${FALLBACK.generic}`);
    expect(savedTurn(r.fake).text).toBe(`Let me check\n\n${FALLBACK.generic}`);
    expect(r.result.outcome).toBe("fallback");
  });
});

describe("runAgent: a failing event sink", () => {
  it("logs once, drops later events and still saves the whole turn", async () => {
    const r = await run(
      [
        reply([toolUse("tu_1", "echo_tool", { word: "hi" })], "tool_use"),
        reply([text("Good "), text("evening.")]),
      ],
      { emitThrows: (event) => event.type === "text_delta" },
    );

    expect(r.result.outcome).toBe("reply");
    expect(r.result.messageId).toBe(MESSAGE_ID);
    expect(savedTurn(r.fake).text).toBe("Good evening.");
    expect(savedTurn(r.fake).toolCalls).toHaveLength(1);
    // Events before the failure went through; nothing after it.
    expect(r.events).toEqual([
      { type: "tool_started", tool: "echo_tool" },
      { type: "tool_finished", tool: "echo_tool", status: "ok" },
    ]);
    expect(consoleError).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(consoleError.mock.calls);
    for (const secret of ["Good", "evening", "plum-velvet", "stream closed"]) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe("runAgent: limits and fallbacks", () => {
  it("stops after the iteration limit with the iteration fallback", async () => {
    const script = Array.from({ length: MAX_ITERATIONS + 2 }, (_, index) =>
      reply(
        [toolUse(`tu_${index}`, "echo_tool", { word: `w${index}` })],
        "tool_use",
        {
          input_tokens: 100 + index,
          output_tokens: 10,
          cache_read_input_tokens: 1000,
          cache_creation_input_tokens: index === 0 ? 500 : 0,
        },
      ),
    );
    const r = await run(script);

    expect(MAX_ITERATIONS).toBe(6);
    expect(r.model.requests).toHaveLength(MAX_ITERATIONS);
    expect(runs).toHaveLength(MAX_ITERATIONS - 1);
    expect(streamedText(r.events)).toBe(FALLBACK.iterationLimit);
    expect(savedTurn(r.fake).text).toBe(FALLBACK.iterationLimit);
    expect(savedTurn(r.fake).toolCalls).toHaveLength(MAX_ITERATIONS - 1);
    expect(r.result.outcome).toBe("fallback");
    // All six calls are billed, the last one included.
    expect(r.result.usage).toEqual({
      inputTokens: 615,
      cachedInputTokens: 6000,
      cacheCreationInputTokens: 500,
      outputTokens: 60,
    });
    expect(r.events.at(-1)).toEqual({
      type: "done",
      messageId: MESSAGE_ID,
      unsourced: false,
    });
  });

  it.each([
    ["refusal", FALLBACK.refusal],
    ["max_tokens", FALLBACK.tooLong],
    ["model_context_window_exceeded", FALLBACK.tooLong],
    ["pause_turn", FALLBACK.generic],
    ["stop_sequence", FALLBACK.generic],
  ])(
    "ends a %s stop with its fallback and runs no tools",
    async (stopReason, fallback) => {
      const r = await run([
        reply(
          [toolUse("tu_1", "echo_tool", { word: "hi" })],
          stopReason as string,
          {
            input_tokens: 70,
            output_tokens: 9,
            cache_read_input_tokens: 500,
            cache_creation_input_tokens: 5,
          },
        ),
      ]);

      expect(runs).toEqual([]);
      expect(r.model.requests).toHaveLength(1);
      expect(streamedText(r.events)).toBe(fallback);
      expect(savedTurn(r.fake).text).toBe(fallback);
      expect(savedTurn(r.fake).toolCalls).toEqual([]);
      expect(r.result.outcome).toBe("fallback");
      expect(r.result.usage).toEqual({
        inputTokens: 70,
        cachedInputTokens: 500,
        cacheCreationInputTokens: 5,
        outputTokens: 9,
      });
      expect(r.events.at(-1)).toMatchObject({ type: "done" });
    },
  );

  it("appends the fallback after text that was already streamed", async () => {
    const r = await run([reply([text("The answer is")], "max_tokens")]);
    expect(streamedText(r.events)).toBe(`The answer is\n\n${FALLBACK.tooLong}`);
    expect(savedTurn(r.fake).text).toBe(`The answer is\n\n${FALLBACK.tooLong}`);
  });

  it("ends a model error with the generic fallback, without its details", async () => {
    const error = Object.assign(new Error("overloaded: req_secret_42"), {
      status: 529,
    });
    const r = await run([{ error }]);

    expect(streamedText(r.events)).toBe(FALLBACK.generic);
    expect(savedTurn(r.fake).text).toBe(FALLBACK.generic);
    expect(r.result.outcome).toBe("fallback");
    expect(r.events.some((event) => event.type === "error")).toBe(false);
    expect(allOutput(r)).not.toContain("req_secret_42");
  });

  it("keeps partial text before a model error", async () => {
    const r = await run([
      { error: new Error("connection reset"), partialText: "Let me check" },
    ]);
    expect(streamedText(r.events)).toBe(`Let me check\n\n${FALLBACK.generic}`);
    expect(savedTurn(r.fake).text).toBe(`Let me check\n\n${FALLBACK.generic}`);
  });

  it("ends the turn at the deadline when the model never answers", async () => {
    vi.useFakeTimers();
    const { model, events, fake, promise } = start([{ hang: true }]);

    await vi.advanceTimersByTimeAsync(TURN_DEADLINE_MS - 1);
    expect(model.signals).toHaveLength(1);
    expect(model.signals[0].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await promise;

    expect(TURN_DEADLINE_MS).toBe(120_000);
    expect(model.signals[0].aborted).toBe(true);
    expect(streamedText(events)).toBe(FALLBACK.generic);
    expect(savedTurn(fake).text).toBe(FALLBACK.generic);
    expect(result.outcome).toBe("fallback");
    expect(events.at(-1)).toMatchObject({ type: "done" });
  });

  it("aborts a tool still running at the deadline and records it as an error", async () => {
    vi.useFakeTimers();
    const { model, events, fake, promise } = start([
      {
        ...reply([toolUse("tu_1", "hanging_tool", {})], "tool_use"),
        delayMs: TURN_DEADLINE_MS - 5_000,
      } as StubStep,
      reply([text("never sent")]),
    ]);

    await vi.advanceTimersByTimeAsync(TURN_DEADLINE_MS - 5_000);
    expect(hangingSignals).toHaveLength(1);
    expect(hangingSignals[0].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await promise;

    expect(hangingSignals[0].aborted).toBe(true);
    expect(model.requests).toHaveLength(1);
    expect(savedTurn(fake).toolCalls).toEqual([
      expect.objectContaining({ tool: "hanging_tool", isError: true }),
    ]);
    expect(streamedText(events)).toBe(FALLBACK.generic);
    expect(result.outcome).toBe("fallback");
  });

  it("treats an external abort like the deadline", async () => {
    const controller = new AbortController();
    const { model, events, fake, promise } = start([{ hang: true }], {
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(model.signals).toHaveLength(1));
    controller.abort();
    const result = await promise;

    expect(model.signals[0].aborted).toBe(true);
    expect(streamedText(events)).toBe(FALLBACK.generic);
    expect(savedTurn(fake).text).toBe(FALLBACK.generic);
    expect(result.outcome).toBe("fallback");
  });

  it("aborts a running tool on an external abort", async () => {
    const controller = new AbortController();
    const { events, fake, promise } = start(
      [reply([toolUse("tu_1", "hanging_tool", {})], "tool_use")],
      { signal: controller.signal },
    );
    await vi.waitFor(() => expect(hangingSignals).toHaveLength(1));
    controller.abort();
    const result = await promise;

    expect(hangingSignals[0].aborted).toBe(true);
    expect(savedTurn(fake).toolCalls[0]).toMatchObject({ isError: true });
    expect(streamedText(events)).toBe(FALLBACK.generic);
    expect(result.outcome).toBe("fallback");
  });
});

describe("runAgent: conversation state", () => {
  it("does not call the model for a handed-off conversation", async () => {
    const r = await run([reply([text("x")])], { status: "handed_off" });

    expect(r.model.requests).toHaveLength(0);
    expect(r.events).toEqual([]);
    expect(r.fake.saved).toEqual([]);
    expect(r.result).toEqual({
      outcome: "handed_off",
      messageId: null,
      usage: {
        inputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationInputTokens: 0,
        outputTokens: 0,
      },
    });
  });

  it("looks the conversation up by id and the runAgent user", async () => {
    const r = await run([reply([text("x")])]);
    expect(r.fake.lookups).toEqual([[CONVERSATION_ID, USER_ID]]);
  });

  it.each([
    ["another user's conversation", { userId: OTHER_USER_ID }],
    [
      "a missing conversation",
      { conversationId: "0193a0b2-0000-7000-8000-0000000000ff" },
    ],
  ])("gives an error and no model call for %s", async (_, options) => {
    const r = await run([reply([text("x")])], options);

    expect(r.model.requests).toHaveLength(0);
    expect(r.events).toEqual([{ type: "error", message: expect.any(String) }]);
    expect(r.fake.saved).toEqual([]);
    expect(r.result.outcome).toBe("error");
    expect(r.result.messageId).toBeNull();
  });

  it("gives an error event, not done, when the reply cannot be saved", async () => {
    const r = await run([reply([text("Hello.")])], { failSave: true });

    expect(r.events.at(-1)).toEqual({
      type: "error",
      message: expect.any(String),
    });
    expect(r.events.some((event) => event.type === "done")).toBe(false);
    expect(r.result.outcome).toBe("error");
    expect(r.result.messageId).toBeNull();
    expect(JSON.stringify(r.events)).not.toContain("db.internal");
  });
});

describe("runAgent: logs", () => {
  it("never logs message text, tool input, tool output or error messages", async () => {
    await run(
      [
        reply(
          [
            toolUse("tu_1", "echo_tool", { word: "secret-word" }),
            toolUse("tu_2", "throwing_tool", {}),
          ],
          "tool_use",
        ),
        { error: new Error("overloaded: req_secret_42"), partialText: "Hm" },
      ],
      { failSave: true },
    );

    expect(consoleError).toHaveBeenCalled();
    const logged = JSON.stringify(consoleError.mock.calls);
    for (const secret of [
      "plum-velvet",
      "secret-word",
      "db.internal",
      "req_secret_42",
      "Hm",
    ]) {
      expect(logged).not.toContain(secret);
    }
  });
});

// ---- US-6a: cards and tool result errors -----------------------------------

// US-6a AC4, AC5 (SPEC §5.5; Decision log "Playbill cards", "Cards stored
// with messages"; plan A1, A2, D6-D8): a tool with a card hook gives cards
// only when it succeeds; the core emits them after the text and before
// `done`, and saves them, only for a normal reply.

const CARD_EVENT_IDS = [
  "0193a0b2-0000-7000-8000-0000000000e1",
  "0193a0b2-0000-7000-8000-0000000000e2",
  "0193a0b2-0000-7000-8000-0000000000e3",
];

const cardData = (eventId: string) => ({
  eventId,
  title: `Show ${eventId.slice(-2)}`,
  genre: "drama",
  hall: { key: "large", name: "Main Hall" },
  description: "A play.",
  startsAt: "2027-02-13T19:30:00.000Z",
  priceFromPence: 2500,
});
const cardOf = (eventId: string) => ({
  kind: "event" as const,
  data: cardData(eventId),
});

const CardInput = z.object({ ids: z.array(z.uuid()).min(1) }).strict();
const CardOutput = z.object({ ids: z.array(z.uuid()) }).strict();

const cardTool = defineTool({
  name: "card_tool",
  description: "Finds shows.",
  input: CardInput,
  output: CardOutput,
  run: async (input) => {
    runs.push("card");
    return { ids: input.ids };
  },
  cards: (output) => output.ids.map(cardOf),
});

const badOutputCardTool = defineTool({
  name: "bad_output_card_tool",
  description: "Returns the wrong shape.",
  input: CardInput,
  output: CardOutput,
  run: async () => ({ ids: "not-an-array" }) as never,
  cards: (output) => output.ids.map(cardOf),
});

const hangingCardTool = defineTool({
  name: "hanging_card_tool",
  description: "Never finishes.",
  input: CardInput,
  output: CardOutput,
  run: () => new Promise<never>(() => {}),
  cards: (output) => output.ids.map(cardOf),
});

const NOT_FOUND_TEXT = "No upcoming performance was found with this id.";
const notFoundTool = defineTool({
  name: "not_found_tool",
  description: "Finds nothing.",
  input: CardInput,
  output: CardOutput,
  run: async () => {
    throw new ToolResultError(NOT_FOUND_TEXT);
  },
  cards: (output) => output.ids.map(cardOf),
});

const CARD_TOOLS: AnyAgentTool[] = [
  echoTool,
  throwingTool,
  cardTool,
  badOutputCardTool,
  hangingCardTool,
  notFoundTool,
];

const cardEvents = (events: AgentEvent[]) =>
  events.filter((event) => event.type === "card");
// Cards saved with the turn; none saved counts as [] (plan A4).
const savedCards = (fake: { saved: AssistantTurn[] }) =>
  (savedTurn(fake) as AssistantTurn & { cards?: unknown[] }).cards ?? [];

describe("runAgent: cards", () => {
  it("emits the cards after the text and before done, and saves them", async () => {
    const r = await run(
      [
        reply(
          [
            text("Let me look."),
            toolUse("tu_1", "card_tool", { ids: CARD_EVENT_IDS.slice(0, 2) }),
          ],
          "tool_use",
        ),
        reply([text("Here is what's on.")]),
      ],
      { tools: CARD_TOOLS },
    );

    const expected = CARD_EVENT_IDS.slice(0, 2).map((id) => ({
      type: "card",
      ...cardOf(id),
    }));
    expect(r.events.slice(-3)).toEqual([
      ...expected,
      { type: "done", messageId: MESSAGE_ID, unsourced: false },
    ]);
    const lastText = r.events.findLastIndex((e) => e.type === "text_delta");
    const firstCard = r.events.findIndex((e) => e.type === "card");
    expect(firstCard).toBeGreaterThan(lastText);
    expect(savedCards(r.fake)).toEqual(CARD_EVENT_IDS.slice(0, 2).map(cardOf));
    for (const event of r.events) {
      expect(AgentEventSchema.safeParse(event).success).toBe(true);
    }
    expect(r.result.outcome).toBe("reply");
  });

  it("keeps the cards of several calls in call order, without duplicates", async () => {
    const r = await run(
      [
        reply(
          [
            toolUse("tu_1", "card_tool", { ids: CARD_EVENT_IDS.slice(0, 2) }),
            toolUse("tu_2", "card_tool", { ids: CARD_EVENT_IDS.slice(1, 3) }),
          ],
          "tool_use",
        ),
        reply(
          [toolUse("tu_3", "card_tool", { ids: [CARD_EVENT_IDS[0]] })],
          "tool_use",
        ),
        reply([text("Here they are.")]),
      ],
      { tools: CARD_TOOLS },
    );

    expect(cardEvents(r.events)).toEqual(
      CARD_EVENT_IDS.map((id) => ({ type: "card", ...cardOf(id) })),
    );
    expect(savedCards(r.fake)).toEqual(CARD_EVENT_IDS.map(cardOf));
  });

  it.each([
    [
      "invalid input",
      toolUse("tu_1", "card_tool", { ids: [CARD_EVENT_IDS[0]], extra: true }),
    ],
    [
      "invalid output",
      toolUse("tu_1", "bad_output_card_tool", { ids: [CARD_EVENT_IDS[0]] }),
    ],
    [
      "a tool result error",
      toolUse("tu_1", "not_found_tool", { ids: [CARD_EVENT_IDS[0]] }),
    ],
  ])("gives no cards for %s", async (_, block) => {
    const r = await run(
      [reply([block], "tool_use"), reply([text("I couldn't find that.")])],
      { tools: CARD_TOOLS },
    );

    expect(cardEvents(r.events)).toEqual([]);
    expect(savedCards(r.fake)).toEqual([]);
    expect(r.result.outcome).toBe("reply");
  });

  it("gives no cards for a tool that timed out", async () => {
    vi.useFakeTimers();
    const { events, fake, promise } = start(
      [
        reply(
          [toolUse("tu_1", "hanging_card_tool", { ids: [CARD_EVENT_IDS[0]] })],
          "tool_use",
        ),
        reply([text("That took too long.")]),
      ],
      { tools: CARD_TOOLS },
    );

    await vi.advanceTimersByTimeAsync(TOOL_TIMEOUT_MS);
    await promise;

    expect(cardEvents(events)).toEqual([]);
    expect(savedCards(fake)).toEqual([]);
  });

  it("gives no cards from a tool without a card hook", async () => {
    const r = await run(
      [
        reply([toolUse("tu_1", "echo_tool", { word: "hi" })], "tool_use"),
        reply([text("Done.")]),
      ],
      { tools: CARD_TOOLS },
    );

    expect(cardEvents(r.events)).toEqual([]);
    expect(savedCards(r.fake)).toEqual([]);
  });

  it.each([
    [
      "a model error",
      [{ error: new Error("overloaded") }] as StubStep[],
      FALLBACK.generic,
    ],
    ["an empty reply", [reply([thinking("sig")])], FALLBACK.generic],
    ["a refusal", [reply([], "refusal")], FALLBACK.refusal],
  ])(
    "gives no cards when the turn ends in a fallback after a successful search (%s)",
    async (_, ending, fallback) => {
      const r = await run(
        [
          reply(
            [toolUse("tu_1", "card_tool", { ids: [CARD_EVENT_IDS[0]] })],
            "tool_use",
          ),
          ...ending,
        ],
        { tools: CARD_TOOLS },
      );

      expect(streamedText(r.events)).toContain(fallback);
      expect(r.result.outcome).toBe("fallback");
      expect(cardEvents(r.events)).toEqual([]);
      expect(savedCards(r.fake)).toEqual([]);
    },
  );

  it("gives no cards at the iteration limit", async () => {
    const script = Array.from({ length: MAX_ITERATIONS }, (_, i) =>
      reply(
        [toolUse(`tu_${i}`, "card_tool", { ids: [CARD_EVENT_IDS[0]] })],
        "tool_use",
      ),
    );
    const r = await run(script, { tools: CARD_TOOLS });

    expect(streamedText(r.events)).toContain(FALLBACK.iterationLimit);
    expect(cardEvents(r.events)).toEqual([]);
    expect(savedCards(r.fake)).toEqual([]);
  });
});

describe("runAgent: tool result errors", () => {
  it("returns a ToolResultError message as the is_error result, without a log", async () => {
    const r = await run(
      [
        reply(
          [toolUse("tu_1", "not_found_tool", { ids: [CARD_EVENT_IDS[0]] })],
          "tool_use",
        ),
        reply([text("I couldn't find that performance.")]),
      ],
      { tools: CARD_TOOLS },
    );

    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tu_1",
        content: NOT_FOUND_TEXT,
        is_error: true,
      },
      REMINDER_BLOCK,
    ]);
    expect(r.events).toContainEqual({
      type: "tool_finished",
      tool: "not_found_tool",
      status: "error",
    });
    expect(savedTurn(r.fake).toolCalls).toEqual([
      expect.objectContaining({
        tool: "not_found_tool",
        result: null,
        isError: true,
      }),
    ]);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("still gives the generic text for any other error", async () => {
    const r = await run(
      [
        reply([toolUse("tu_1", "throwing_tool", {})], "tool_use"),
        reply([text("Sorry.")]),
      ],
      { tools: CARD_TOOLS },
    );

    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tu_1",
        content: TOOL_ERROR.failed,
        is_error: true,
      },
      REMINDER_BLOCK,
    ]);
  });
});

// ---- US-7a: the model view ---------------------------------------------------

// US-7a (Decision log "US-7a details", answer 1; plan M1-M5): a tool with a
// `forModel` hook gives the model, and `tool_calls`, only the validated view;
// its cards come from the full output. Tools without the hook are unchanged.

const ViewOutput = z.strictObject({
  ids: z.array(z.uuid()),
  secret: z.string(),
});
const ViewSchema = z.strictObject({ count: z.number().int() });

const viewTool = defineTool({
  name: "view_tool",
  description: "Finds shows with a hidden part.",
  input: CardInput,
  output: ViewOutput,
  run: async (input) => ({ ids: input.ids, secret: "Hidden Title" }),
  // The card uses the field the view leaves out.
  cards: (output) =>
    output.ids.map((id) => ({
      kind: "event" as const,
      data: { ...cardData(id), title: output.secret },
    })),
  forModel: {
    schema: ViewSchema,
    view: (output) => ({ count: output.ids.length }),
  },
});

const badViewTool = defineTool({
  name: "bad_view_tool",
  description: "Gives a view that fails its schema.",
  input: CardInput,
  output: ViewOutput,
  run: async (input) => ({ ids: input.ids, secret: "Hidden Title" }),
  cards: (output) => output.ids.map(cardOf),
  forModel: {
    schema: ViewSchema,
    view: (output) => ({ count: output.ids.length, secret: output.secret }),
  },
});

const VIEW_TOOLS: AnyAgentTool[] = [cardTool, viewTool, badViewTool];

describe("runAgent: model view (US-7a)", () => {
  const viewRun = (name: string) =>
    run(
      [
        reply(
          [toolUse("tu_1", name, { ids: CARD_EVENT_IDS.slice(0, 2) })],
          "tool_use",
        ),
        reply([text("Here they are.")]),
      ],
      { tools: VIEW_TOOLS },
    );

  it("M1: the model gets the view, not the full output", async () => {
    const r = await viewRun("view_tool");

    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tu_1",
        content: JSON.stringify({ count: 2 }),
      },
      REMINDER_BLOCK,
    ]);
    expect(JSON.stringify(r.model.requests)).not.toContain("Hidden Title");
  });

  it("M2: tool_calls stores the view", async () => {
    const r = await viewRun("view_tool");

    expect(savedTurn(r.fake).toolCalls).toEqual([
      expect.objectContaining({
        tool: "view_tool",
        result: { count: 2 },
        isError: false,
      }),
    ]);
  });

  it("M3: cards come from the full output", async () => {
    const r = await viewRun("view_tool");

    const expected = CARD_EVENT_IDS.slice(0, 2).map((id) => ({
      kind: "event" as const,
      data: { ...cardData(id), title: "Hidden Title" },
    }));
    expect(cardEvents(r.events)).toEqual(
      expected.map((card) => ({ type: "card", ...card })),
    );
    expect(savedCards(r.fake)).toEqual(expected);
  });

  it("M4: a view that fails its schema is a generic tool error, without cards", async () => {
    const r = await viewRun("bad_view_tool");

    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tu_1",
        content: TOOL_ERROR.failed,
        is_error: true,
      },
      REMINDER_BLOCK,
    ]);
    expect(cardEvents(r.events)).toEqual([]);
    expect(savedCards(r.fake)).toEqual([]);
    expect(savedTurn(r.fake).toolCalls).toEqual([
      expect.objectContaining({ tool: "bad_view_tool", result: null }),
    ]);
    expect(consoleError).toHaveBeenCalledOnce();
    expect(consoleError).toHaveBeenCalledWith("agent.tool failed", {
      name: "InvalidModelViewError",
      code: undefined,
    });
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(
      "Hidden Title",
    );
  });

  it("M5: a tool without the hook still sends and stores the full output", async () => {
    const r = await viewRun("card_tool");

    const full = { ids: CARD_EVENT_IDS.slice(0, 2) };
    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tu_1",
        content: JSON.stringify(full),
      },
      REMINDER_BLOCK,
    ]);
    expect(savedTurn(r.fake).toolCalls).toEqual([
      expect.objectContaining({ tool: "card_tool", result: full }),
    ]);
  });
});

// ---- US-9a: usage per model call -----------------------------------------

// AC8 and Decision log "US-9a plan review" (1): each model call's usage is
// reported through deps.onModelUsage once the call settles, including a call
// aborted or failed after message_start; a call that failed before
// message_start reports nothing. AgentResult keeps its shape and its sum.
describe("runAgent: usage per model call (US-9a)", () => {
  const ZERO = {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationInputTokens: 0,
    outputTokens: 0,
  };

  function startWithUsage(
    script: StubStep[],
    options: { signal?: AbortSignal } = {},
  ) {
    const model = createStubModel(script);
    const fake = createFakeStore();
    const reports: unknown[] = [];
    const promise = runAgent(
      {
        userId: USER_ID,
        conversationId: CONVERSATION_ID,
        messages: [{ role: "user", text: USER_TEXT }],
        now: NOW,
        model,
      },
      {
        store: fake.store,
        tools: ALL_TOOLS,
        emit: () => {},
        clock,
        signal: options.signal,
        onModelUsage: (usage) => reports.push(structuredClone(usage)),
      },
    );
    return { model, fake, reports, promise };
  }

  it("reports each call once, and the result keeps the sum", async () => {
    const r = startWithUsage([
      reply([toolUse("tu_1", "echo_tool", { word: "hi" })], "tool_use", {
        input_tokens: 100,
        output_tokens: 20,
        cache_read_input_tokens: 4000,
        cache_creation_input_tokens: 0,
      }),
      reply([text("Done.")], "end_turn", {
        input_tokens: 150,
        output_tokens: 30,
        cache_read_input_tokens: 3900,
        cache_creation_input_tokens: 600,
      }),
    ]);
    const result = await r.promise;

    expect(r.reports).toEqual([
      { ...ZERO, inputTokens: 100, cachedInputTokens: 4000, outputTokens: 20 },
      {
        inputTokens: 150,
        cachedInputTokens: 3900,
        cacheCreationInputTokens: 600,
        outputTokens: 30,
      },
    ]);
    expect(result.usage).toEqual({
      inputTokens: 250,
      cachedInputTokens: 7900,
      cacheCreationInputTokens: 600,
      outputTokens: 50,
    });
  });

  it("reports a call that failed mid-stream after message_start", async () => {
    const r = startWithUsage([
      {
        error: new Error("connection reset"),
        partialText: "Let me check",
        usage: { input_tokens: 2000, output_tokens: 40 },
      },
    ]);
    const result = await r.promise;

    expect(result.outcome).toBe("fallback");
    expect(r.reports).toEqual([
      { ...ZERO, inputTokens: 2000, outputTokens: 40 },
    ]);
    expect(result.usage).toEqual({
      ...ZERO,
      inputTokens: 2000,
      outputTokens: 40,
    });
  });

  it("reports nothing for a call that failed before message_start", async () => {
    const r = startWithUsage([{ error: new Error("overloaded") }]);
    const result = await r.promise;

    expect(result.outcome).toBe("fallback");
    expect(r.reports).toEqual([]);
    expect(result.usage).toEqual(ZERO);
  });

  it("reports a call aborted after message_start (external abort)", async () => {
    const controller = new AbortController();
    const r = startWithUsage(
      [{ hang: true, usage: { input_tokens: 1200, output_tokens: 3 } }],
      { signal: controller.signal },
    );
    await vi.waitFor(() => expect(r.model.signals).toHaveLength(1));
    controller.abort();
    const result = await r.promise;

    expect(result.outcome).toBe("fallback");
    expect(r.reports).toEqual([
      { ...ZERO, inputTokens: 1200, outputTokens: 3 },
    ]);
    expect(result.usage).toEqual({
      ...ZERO,
      inputTokens: 1200,
      outputTokens: 3,
    });
  });

  it("reports a call aborted by the deadline after message_start", async () => {
    vi.useFakeTimers();
    const r = startWithUsage([
      {
        hang: true,
        usage: { input_tokens: 900, cache_read_input_tokens: 4000 },
      },
    ]);
    await vi.advanceTimersByTimeAsync(TURN_DEADLINE_MS);
    const result = await r.promise;

    expect(result.outcome).toBe("fallback");
    expect(r.reports).toEqual([
      { ...ZERO, inputTokens: 900, cachedInputTokens: 4000 },
    ]);
  });

  it("reports the earlier calls of a turn that later fails", async () => {
    const r = startWithUsage([
      reply([toolUse("tu_1", "echo_tool", { word: "hi" })], "tool_use", {
        input_tokens: 100,
        output_tokens: 20,
      }),
      { error: new Error("overloaded") },
    ]);
    await r.promise;

    expect(r.reports).toEqual([
      { ...ZERO, inputTokens: 100, outputTokens: 20 },
    ]);
  });
});

// ---- citations (US-11b) ----------------------------------------------------

// US-11b AC2-AC5 (SPEC §5.5, §7.4; Decision log "US-11 details" (1), "US-11b
// details"; plan Q1-Q7, C1-C13): the real search_faq tool on an in-memory
// FaqData. Markers are stripped from the stream; an id is accepted only if
// a successful search_faq call of this turn returned it; citations come from
// that call's full output, after the cards and before done; fallbacks carry
// no citations and no flag.

const RETURNS_HIT: FaqHit = {
  id: "tickets/returning-a-ticket#0",
  sectionPath: ["Tickets", "Returning a ticket"],
  text: "You can return a ticket up to **48 hours before the performance starts**.",
  source: "kb/tickets.md",
  contentHash: "a".repeat(64),
};
const CLOAKROOM_HIT: FaqHit = {
  id: "visiting/cloakroom#0",
  sectionPath: ["Visiting the theatre", "Cloakroom"],
  text: "The cloakroom is in the foyer.\n\n- Coats\n- Umbrellas",
  source: "kb/visiting.md",
  contentHash: "b".repeat(64),
};
const RETURNS_ID = RETURNS_HIT.id;
const CLOAKROOM_ID = CLOAKROOM_HIT.id;

const citationOf = (hit: FaqHit) => ({
  chunkId: hit.id,
  sectionPath: hit.sectionPath.join(" > "),
  quote: hit.text,
});

let faqHits: FaqHit[] = [];
let faqFails = false;
const [faqTool] = createFaqTools({
  search: async () => {
    if (faqFails) {
      throw Object.assign(new Error("connect ECONNREFUSED db.internal"), {
        code: "ECONNREFUSED",
      });
    }
    return faqHits;
  },
});

const badCitationsTool = defineTool({
  name: "bad_citations_tool",
  description: "Returns invalid citations.",
  input: z.object({}).strict(),
  output: EchoOutput,
  run: async () => ({ echo: "x" }),
  citations: () => [{ chunkId: "", sectionPath: "", quote: "" }],
});

const CITE_TOOLS: AnyAgentTool[] = [faqTool, cardTool, badCitationsTool];

const searchFaq = (id = "tu_faq") =>
  toolUse(id, "search_faq", { query: "Can I return a ticket?" });

const cite = (id: string) => `[[cite:${id}]]`;

// Searches once (with `before` as the text of that call), then replies.
const searchThen = (answer: unknown[], before: unknown[] = []): StubStep[] => [
  reply([...before, searchFaq()], "tool_use"),
  reply(answer),
];

const citationEvents = (events: AgentEvent[]) =>
  events.filter((event) => event.type === "citation");
const savedCitations = (fake: { saved: AssistantTurn[] }) =>
  savedTurn(fake).citations ?? [];
const savedUnsourced = (fake: { saved: AssistantTurn[] }) =>
  savedTurn(fake).unsourced ?? false;
const doneEvent = (events: AgentEvent[]) => {
  const done = events.at(-1);
  expect(done?.type).toBe("done");
  return done as Extract<AgentEvent, { type: "done" }>;
};

// Every turn: no delta carries a marker or is empty, every event is valid,
// and the stream is exactly what is saved.
function expectCleanStream(r: {
  events: AgentEvent[];
  fake: { saved: AssistantTurn[] };
}) {
  for (const event of r.events) {
    expect(AgentEventSchema.safeParse(event).success).toBe(true);
    if (event.type !== "text_delta") continue;
    expect(event.text).not.toContain("[[cite:");
    expect(event.text.length).toBeGreaterThan(0);
  }
  expect(streamedText(r.events)).toBe(savedTurn(r.fake).text);
}

const citeRun = (script: StubStep[], options: RunOptions = {}) =>
  run(script, { tools: CITE_TOOLS, ...options });

beforeEach(() => {
  faqHits = [RETURNS_HIT, CLOAKROOM_HIT];
  faqFails = false;
});

describe("runAgent: citations (US-11b)", () => {
  it("C1: an id from this turn's search_faq gives one citation from its full output", async () => {
    const r = await citeRun(
      searchThen(
        [
          text(
            `You can return a ticket up to 48 hours before. ${cite(RETURNS_ID)}`,
          ),
        ],
        [text("Let me check.")],
      ),
    );

    expectCleanStream(r);
    expect(savedTurn(r.fake).text).toBe(
      "Let me check.\n\nYou can return a ticket up to 48 hours before.",
    );
    expect(citationEvents(r.events)).toEqual([
      { type: "citation", ...citationOf(RETURNS_HIT) },
    ]);
    expect(doneEvent(r.events)).toEqual({
      type: "done",
      messageId: MESSAGE_ID,
      unsourced: false,
    });
    expect(savedCitations(r.fake)).toEqual([citationOf(RETURNS_HIT)]);
    expect(savedUnsourced(r.fake)).toBe(false);
    expect(r.result.outcome).toBe("reply");
  });

  it("C2: an unknown id is stripped, gives no citation and flags the reply", async () => {
    const r = await citeRun(
      searchThen([
        text(`Returns close 48 hours before. ${cite("tickets/made-up#9")}`),
      ]),
    );

    expectCleanStream(r);
    expect(savedTurn(r.fake).text).toBe("Returns close 48 hours before.");
    expect(citationEvents(r.events)).toEqual([]);
    expect(doneEvent(r.events).unsourced).toBe(true);
    expect(savedCitations(r.fake)).toEqual([]);
    expect(savedUnsourced(r.fake)).toBe(true);
  });

  it("C3: an id from an earlier turn is not accepted without a search in this turn", async () => {
    const r = await citeRun(
      [
        reply([
          text(`As I said, returns close 48 hours before. ${cite(RETURNS_ID)}`),
        ]),
      ],
      {
        history: [
          { role: "user", text: "Can I return a ticket?" },
          {
            role: "assistant",
            text: "You can return a ticket up to 48 hours before.",
          },
          { role: "user", text: "Remind me?" },
        ],
      },
    );

    expectCleanStream(r);
    expect(savedTurn(r.fake).text).toBe(
      "As I said, returns close 48 hours before.",
    );
    expect(citationEvents(r.events)).toEqual([]);
    expect(doneEvent(r.events).unsourced).toBe(true);
    expect(savedUnsourced(r.fake)).toBe(true);
  });

  it("C3: an earlier-turn id is not accepted when this turn's search returned other chunks", async () => {
    faqHits = [CLOAKROOM_HIT];
    const r = await citeRun(
      searchThen([
        text(
          `Coats go in the foyer ${cite(CLOAKROOM_ID)}; returns close 48 hours before ${cite(RETURNS_ID)}.`,
        ),
      ]),
    );

    expectCleanStream(r);
    expect(savedTurn(r.fake).text).toBe(
      "Coats go in the foyer; returns close 48 hours before.",
    );
    expect(citationEvents(r.events)).toEqual([
      { type: "citation", ...citationOf(CLOAKROOM_HIT) },
    ]);
    expect(doneEvent(r.events).unsourced).toBe(true);
    expect(savedCitations(r.fake)).toEqual([citationOf(CLOAKROOM_HIT)]);
  });

  it("C4: an id from a failed search_faq call is not accepted", async () => {
    faqFails = true;
    const r = await citeRun(
      searchThen([text(`Returns close 48 hours before. ${cite(RETURNS_ID)}`)]),
    );

    expectCleanStream(r);
    expect(r.events).toContainEqual({
      type: "tool_finished",
      tool: "search_faq",
      status: "error",
    });
    expect(citationEvents(r.events)).toEqual([]);
    expect(doneEvent(r.events).unsourced).toBe(true);
    expect(savedCitations(r.fake)).toEqual([]);
  });

  it("C4: an id from a search_faq call with invalid output is not accepted", async () => {
    faqHits = [{ ...RETURNS_HIT, contentHash: "not-a-hash" }];
    const r = await citeRun(
      searchThen([text(`Returns close 48 hours before. ${cite(RETURNS_ID)}`)]),
    );

    expectCleanStream(r);
    expect(r.events).toContainEqual({
      type: "tool_finished",
      tool: "search_faq",
      status: "error",
    });
    expect(citationEvents(r.events)).toEqual([]);
    expect(doneEvent(r.events).unsourced).toBe(true);
  });

  it("C5: repeated ids give one citation each, in order of first citation", async () => {
    const r = await citeRun(
      searchThen([
        text(
          `Coats go in the foyer ${cite(CLOAKROOM_ID)}. Returns close 48 hours before ${cite(RETURNS_ID)}. Umbrellas too ${cite(CLOAKROOM_ID)}.`,
        ),
      ]),
    );

    expectCleanStream(r);
    expect(citationEvents(r.events)).toEqual([
      { type: "citation", ...citationOf(CLOAKROOM_HIT) },
      { type: "citation", ...citationOf(RETURNS_HIT) },
    ]);
    expect(savedCitations(r.fake)).toEqual([
      citationOf(CLOAKROOM_HIT),
      citationOf(RETURNS_HIT),
    ]);
    expect(doneEvent(r.events).unsourced).toBe(false);
  });

  it("C5: accepted and unknown ids together give the accepted citations and the flag", async () => {
    const r = await citeRun(
      searchThen([
        text(
          `Returns close 48 hours before ${cite(RETURNS_ID)}. Parking is free ${cite("visiting/parking#7")}.`,
        ),
      ]),
    );

    expectCleanStream(r);
    expect(citationEvents(r.events)).toEqual([
      { type: "citation", ...citationOf(RETURNS_HIT) },
    ]);
    expect(doneEvent(r.events).unsourced).toBe(true);
    expect(savedUnsourced(r.fake)).toBe(true);
  });

  it("C6: sends the text, then the cards, then the citations, then done", async () => {
    const r = await citeRun([
      reply(
        [
          text("Let me look."),
          toolUse("tu_1", "card_tool", { ids: CARD_EVENT_IDS.slice(0, 2) }),
          searchFaq(),
        ],
        "tool_use",
      ),
      reply([
        text(`Here is what's on, and the return rule ${cite(RETURNS_ID)}.`),
      ]),
    ]);

    expectCleanStream(r);
    const tail = r.events.filter((event) =>
      ["text_delta", "card", "citation", "done"].includes(event.type),
    );
    expect(tail.map((event) => event.type)).toEqual([
      "text_delta",
      "text_delta",
      "text_delta",
      "card",
      "card",
      "citation",
      "done",
    ]);
    expect(savedCards(r.fake)).toEqual(CARD_EVENT_IDS.slice(0, 2).map(cardOf));
    expect(savedCitations(r.fake)).toEqual([citationOf(RETURNS_HIT)]);
  });

  it("C7: a reply with no markers has no citations and no flag", async () => {
    const r = await citeRun(
      searchThen([text("Returns close 48 hours before.")]),
    );

    expectCleanStream(r);
    expect(citationEvents(r.events)).toEqual([]);
    expect(doneEvent(r.events).unsourced).toBe(false);
    expect(savedCitations(r.fake)).toEqual([]);
    expect(savedUnsourced(r.fake)).toBe(false);
  });

  it("C7: an unterminated marker at the end of the reply is dropped and flags it", async () => {
    const r = await citeRun(
      searchThen([text("Returns close 48 hours before. [[cite:tickets/retu")]),
    );

    expectCleanStream(r);
    expect(savedTurn(r.fake).text).toBe("Returns close 48 hours before.");
    expect(citationEvents(r.events)).toEqual([]);
    expect(doneEvent(r.events).unsourced).toBe(true);
    expect(savedUnsourced(r.fake)).toBe(true);
  });

  it("C8: strips a marker streamed one character per delta", async () => {
    const source = `Returns close 48 hours before. ${cite(RETURNS_ID)} Ask us anything.`;
    const r = await citeRun(searchThen([...source].map((c) => text(c))));

    expectCleanStream(r);
    expect(savedTurn(r.fake).text).toBe(
      "Returns close 48 hours before. Ask us anything.",
    );
    expect(citationEvents(r.events)).toEqual([
      { type: "citation", ...citationOf(RETURNS_HIT) },
    ]);
    expect(doneEvent(r.events).unsourced).toBe(false);
  });

  it("C8: strips a marker split across two deltas", async () => {
    const r = await citeRun(
      searchThen([
        text("Returns close 48 hours before. [[cite:tickets/ret"),
        text("urning-a-ticket#0]] Ask us anything."),
      ]),
    );

    expectCleanStream(r);
    expect(savedTurn(r.fake).text).toBe(
      "Returns close 48 hours before. Ask us anything.",
    );
    expect(citationEvents(r.events)).toEqual([
      { type: "citation", ...citationOf(RETURNS_HIT) },
    ]);
  });

  it("C9: a marker never spans model calls: a dangling one is dropped at the end of its call", async () => {
    const r = await citeRun(
      searchThen(
        [text("]] more")],
        [text(`Returns close. [[cite:${RETURNS_ID}`)],
      ),
    );

    expectCleanStream(r);
    expect(savedTurn(r.fake).text).toBe("Returns close.\n\n]] more");
    expect(citationEvents(r.events)).toEqual([]);
    expect(doneEvent(r.events).unsourced).toBe(true);
  });

  it("C9: a near-miss at the end of a call is released before the join", async () => {
    const r = await citeRun(searchThen([text("Answer.")], [text("see [[ci")]));

    expectCleanStream(r);
    expect(savedTurn(r.fake).text).toBe("see [[ci\n\nAnswer.");
    expect(doneEvent(r.events).unsourced).toBe(false);
  });

  it("C10: no join before the first stripped text; an id cited before the search is accepted", async () => {
    const r = await citeRun(
      searchThen([text("Answer.")], [text(cite(RETURNS_ID))]),
    );

    expectCleanStream(r);
    expect(savedTurn(r.fake).text).toBe("Answer.");
    expect(r.events.find((event) => event.type === "text_delta")).toEqual({
      type: "text_delta",
      text: "Answer.",
    });
    expect(citationEvents(r.events)).toEqual([
      { type: "citation", ...citationOf(RETURNS_HIT) },
    ]);
    expect(doneEvent(r.events).unsourced).toBe(false);
  });

  it("C11: a reply of markers only ends in the generic fallback, without citations", async () => {
    const r = await citeRun(
      searchThen([text(`${cite(RETURNS_ID)} ${cite(CLOAKROOM_ID)}`)]),
    );

    expectCleanStream(r);
    expect(savedTurn(r.fake).text).toBe(FALLBACK.generic);
    expect(citationEvents(r.events)).toEqual([]);
    expect(doneEvent(r.events).unsourced).toBe(false);
    expect(savedCitations(r.fake)).toEqual([]);
    expect(savedUnsourced(r.fake)).toBe(false);
    expect(r.result.outcome).toBe("fallback");
  });

  it("C12: the iteration limit gives no citations and no flag", async () => {
    const script = Array.from({ length: MAX_ITERATIONS }, (_, index) =>
      reply(
        [
          text(
            `Rule ${index}. ${cite(index % 2 ? "x/unknown#1" : RETURNS_ID)}`,
          ),
          searchFaq(`tu_${index}`),
        ],
        "tool_use",
      ),
    );
    const r = await citeRun(script);

    expectCleanStream(r);
    expect(savedTurn(r.fake).text.endsWith(FALLBACK.iterationLimit)).toBe(true);
    expect(citationEvents(r.events)).toEqual([]);
    expect(doneEvent(r.events).unsourced).toBe(false);
    expect(savedCitations(r.fake)).toEqual([]);
    expect(savedUnsourced(r.fake)).toBe(false);
  });

  it("C12: a model error keeps the partial text, drops a dangling marker and gives no citations", async () => {
    const r = await citeRun([
      reply([searchFaq()], "tool_use"),
      {
        error: new Error("connection reset"),
        partialText: `Returns close ${cite(RETURNS_ID)} and [[cite:tick`,
      },
    ]);

    expectCleanStream(r);
    expect(savedTurn(r.fake).text).toBe(
      `Returns close and\n\n${FALLBACK.generic}`,
    );
    expect(citationEvents(r.events)).toEqual([]);
    expect(doneEvent(r.events).unsourced).toBe(false);
    expect(savedUnsourced(r.fake)).toBe(false);
  });

  it.each([
    ["refusal", FALLBACK.refusal],
    ["max_tokens", FALLBACK.tooLong],
  ])(
    "C12: a %s stop gives no citations and no flag",
    async (stopReason, fallback) => {
      const r = await citeRun([
        reply([searchFaq()], "tool_use"),
        reply([text(`Returns close. ${cite(RETURNS_ID)}`)], stopReason),
      ]);

      expectCleanStream(r);
      expect(savedTurn(r.fake).text).toBe(`Returns close.\n\n${fallback}`);
      expect(citationEvents(r.events)).toEqual([]);
      expect(doneEvent(r.events).unsourced).toBe(false);
      expect(savedCitations(r.fake)).toEqual([]);
      expect(savedUnsourced(r.fake)).toBe(false);
    },
  );

  it("C12: the turn deadline gives no citations and no flag", async () => {
    vi.useFakeTimers();
    const { events, fake, promise } = start(
      [
        reply(
          [text(`Returns close. ${cite(RETURNS_ID)}`), searchFaq()],
          "tool_use",
        ),
        { hang: true },
      ],
      { tools: CITE_TOOLS },
    );
    await vi.advanceTimersByTimeAsync(TURN_DEADLINE_MS);
    const result = await promise;

    expect(result.outcome).toBe("fallback");
    expectCleanStream({ events, fake });
    expect(savedTurn(fake).text).toBe(`Returns close.\n\n${FALLBACK.generic}`);
    expect(citationEvents(events)).toEqual([]);
    expect(doneEvent(events).unsourced).toBe(false);
    expect(savedUnsourced(fake)).toBe(false);
  });

  it("C13: a citations hook with invalid output is a generic tool error", async () => {
    const r = await citeRun([
      reply([toolUse("tu_bad", "bad_citations_tool", {})], "tool_use"),
      reply([text(`Done. ${cite("x")}`)]),
    ]);

    expectCleanStream(r);
    expect(r.events).toContainEqual({
      type: "tool_finished",
      tool: "bad_citations_tool",
      status: "error",
    });
    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tu_bad",
        content: TOOL_ERROR.failed,
        is_error: true,
      },
      REMINDER_BLOCK,
    ]);
    expect(citationEvents(r.events)).toEqual([]);
    expect(doneEvent(r.events).unsourced).toBe(true);
  });
});

// ---- US-12 follow-up 3: reply language reminder ---------------------------

// Decision log "Reply language reminder": every user message that returns
// tool results ends with one fixed text block after the tool_result blocks
// (the API requires tool_result blocks first). It is never stored, so the
// saved turn and later turns' history do not contain it.
describe("runAgent: reply language reminder (US-12)", () => {
  it("R1: a tool-results message has its tool_result blocks first, then the reminder", async () => {
    const r = await run([
      reply([toolUse("tu_1", "echo_tool", { word: "hi" })], "tool_use"),
      reply([text("Done.")]),
    ]);

    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tu_1",
        content: JSON.stringify({ echo: "hi" }),
      },
      { type: "text", text: REPLY_LANGUAGE_REMINDER },
    ]);
    expect(REPLY_LANGUAGE_REMINDER).toBe(
      "Reminder: write your reply in the language that the Language rules set (the visitor's latest message, or the language they asked for), not in the language of these tool results.",
    );
  });

  it("R2: an is_error result gets the reminder too", async () => {
    const r = await run([
      reply([toolUse("tu_1", "echo_tool", { word: "" })], "tool_use"),
      reply([text("Sorry.")]),
    ]);

    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tu_1",
        content: TOOL_ERROR.invalidInput,
        is_error: true,
      },
      { type: "text", text: REPLY_LANGUAGE_REMINDER },
    ]);
  });

  it("R3: one reminder per tool-results message, never edited in later requests", async () => {
    const r = await run([
      reply(
        [
          toolUse("tu_1", "echo_tool", { word: "a" }),
          toolUse("tu_2", "echo_tool", { word: "b" }),
        ],
        "tool_use",
      ),
      reply([toolUse("tu_3", "echo_tool", { word: "c" })], "tool_use"),
      reply([text("Done.")]),
    ]);

    const second = requestAt(r.model, 1);
    const third = requestAt(r.model, 2);
    expect(lastUserContent(second)).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tu_1",
        content: JSON.stringify({ echo: "a" }),
      },
      {
        type: "tool_result",
        tool_use_id: "tu_2",
        content: JSON.stringify({ echo: "b" }),
      },
      { type: "text", text: REPLY_LANGUAGE_REMINDER },
    ]);
    expect(third.messages.slice(0, second.messages.length)).toEqual(
      second.messages,
    );
    expect(lastUserContent(third)).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tu_3",
        content: JSON.stringify({ echo: "c" }),
      },
      { type: "text", text: REPLY_LANGUAGE_REMINDER },
    ]);
    expect(
      JSON.stringify(third.messages).split(REPLY_LANGUAGE_REMINDER),
    ).toHaveLength(3);
  });

  it("R4: the reminder is not stored and not sent in a later turn's history", async () => {
    const r = await run([
      reply([toolUse("tu_1", "echo_tool", { word: "hi" })], "tool_use"),
      reply([text("Готово.")]),
    ]);
    // The reminder reached the model in this turn.
    expect(JSON.stringify(requestAt(r.model, 1).messages)).toContain(
      REPLY_LANGUAGE_REMINDER,
    );

    const saved = savedTurn(r.fake);
    expect(saved.text).toBe("Готово.");
    expect(JSON.stringify(saved.toolCalls)).not.toContain("Reminder:");
    expect(JSON.stringify(saved)).not.toContain(REPLY_LANGUAGE_REMINDER);

    const later = await run([reply([text("Будь ласка.")])], {
      history: [
        { role: "user", text: USER_TEXT },
        { role: "assistant", text: saved.text },
        { role: "user", text: "Дякую" },
      ],
    });
    expect(JSON.stringify(requestAt(later.model, 0).messages)).not.toContain(
      "Reminder:",
    );
  });
});

// ---- fix/playbill-lead-in: tool result notes --------------------------------

// Decision log "Playbill lead-in reminder" (SPEC §6.5; plan N1-N8): a tool
// may declare one fixed note. When a tool-results message has a successful
// call of that tool that produced at least one card, the core appends the
// note once, after the tool_result blocks and before the reply language
// reminder. Never stored; system and tool definitions unchanged.
describe("runAgent: tool result notes (fix/playbill-lead-in)", () => {
  const TEST_NOTE = "Note: the shows above are already shown as cards.";
  const NOTE_BLOCK = { type: "text", text: TEST_NOTE };

  const NotedInput = z.object({ ids: z.array(z.uuid()) }).strict();

  const notedCardTool = defineTool({
    name: "noted_card_tool",
    description: "Finds shows, with a note.",
    input: NotedInput,
    output: CardOutput,
    run: async (input) => ({ ids: input.ids }),
    cards: (output) => output.ids.map(cardOf),
    resultNote: TEST_NOTE,
  });

  const notedNotFoundTool = defineTool({
    name: "noted_not_found_tool",
    description: "Finds nothing, with a note.",
    input: NotedInput,
    output: CardOutput,
    run: async () => {
      throw new ToolResultError(NOT_FOUND_TEXT);
    },
    cards: (output) => output.ids.map(cardOf),
    resultNote: TEST_NOTE,
  });

  const notedBadOutputTool = defineTool({
    name: "noted_bad_output_tool",
    description: "Returns the wrong shape, with a note.",
    input: NotedInput,
    output: CardOutput,
    run: async () => ({ ids: "not-an-array" }) as never,
    cards: (output) => output.ids.map(cardOf),
    resultNote: TEST_NOTE,
  });

  const NOTE_TOOLS: AnyAgentTool[] = [
    echoTool,
    cardTool,
    notedCardTool,
    notedNotFoundTool,
    notedBadOutputTool,
  ];

  const okResult = (id: string, ids: string[]) => ({
    type: "tool_result",
    tool_use_id: id,
    content: JSON.stringify({ ids }),
  });
  const errorResult = (id: string, content: string) => ({
    type: "tool_result",
    tool_use_id: id,
    content,
    is_error: true,
  });

  // One tool-use step with the given blocks, then a short final answer.
  const afterCalls = (blocks: unknown[]) =>
    run([reply(blocks, "tool_use"), reply([text("Here you are.")])], {
      tools: NOTE_TOOLS,
    });

  it("N1: a noted call with cards gets the note after its result, before the reminder", async () => {
    const ids = CARD_EVENT_IDS.slice(0, 2);
    const r = await afterCalls([toolUse("tu_1", "noted_card_tool", { ids })]);

    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      okResult("tu_1", ids),
      NOTE_BLOCK,
      REMINDER_BLOCK,
    ]);
  });

  it("N2: two noted calls in one iteration give the note once, after all results", async () => {
    const r = await afterCalls([
      toolUse("tu_1", "noted_card_tool", { ids: [CARD_EVENT_IDS[0]] }),
      toolUse("tu_2", "card_tool", { ids: [CARD_EVENT_IDS[1]] }),
      toolUse("tu_3", "noted_card_tool", { ids: [CARD_EVENT_IDS[2]] }),
    ]);

    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      okResult("tu_1", [CARD_EVENT_IDS[0]]),
      okResult("tu_2", [CARD_EVENT_IDS[1]]),
      okResult("tu_3", [CARD_EVENT_IDS[2]]),
      NOTE_BLOCK,
      REMINDER_BLOCK,
    ]);
  });

  it.each([
    [
      "invalid input",
      toolUse("tu_1", "noted_card_tool", {
        ids: [CARD_EVENT_IDS[0]],
        extra: true,
      }),
      TOOL_ERROR.invalidInput,
    ],
    [
      "a tool result error",
      toolUse("tu_1", "noted_not_found_tool", { ids: [CARD_EVENT_IDS[0]] }),
      NOT_FOUND_TEXT,
    ],
    [
      "invalid output",
      toolUse("tu_1", "noted_bad_output_tool", { ids: [CARD_EVENT_IDS[0]] }),
      TOOL_ERROR.failed,
    ],
  ])("N3: no note for a failed noted call (%s)", async (_, block, error) => {
    const r = await afterCalls([block]);

    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      errorResult("tu_1", error),
      REMINDER_BLOCK,
    ]);
  });

  it("N4: no note for a noted call with zero cards", async () => {
    const r = await afterCalls([
      toolUse("tu_1", "noted_card_tool", { ids: [] }),
    ]);

    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      okResult("tu_1", []),
      REMINDER_BLOCK,
    ]);
  });

  it("N5: no note for a tool with cards but without a note", async () => {
    const r = await afterCalls([
      toolUse("tu_1", "card_tool", { ids: [CARD_EVENT_IDS[0]] }),
    ]);

    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      okResult("tu_1", [CARD_EVENT_IDS[0]]),
      REMINDER_BLOCK,
    ]);
  });

  it("N6: one failed and one successful noted call give the note once", async () => {
    const r = await afterCalls([
      toolUse("tu_1", "noted_not_found_tool", { ids: [CARD_EVENT_IDS[0]] }),
      toolUse("tu_2", "noted_card_tool", { ids: [CARD_EVENT_IDS[1]] }),
    ]);

    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      errorResult("tu_1", NOT_FOUND_TEXT),
      okResult("tu_2", [CARD_EVENT_IDS[1]]),
      NOTE_BLOCK,
      REMINDER_BLOCK,
    ]);
  });

  it("N7: the note is not stored and not sent in a later turn's history", async () => {
    const r = await afterCalls([
      toolUse("tu_1", "noted_card_tool", { ids: [CARD_EVENT_IDS[0]] }),
    ]);
    // The note reached the model in this turn.
    expect(JSON.stringify(requestAt(r.model, 1).messages)).toContain(TEST_NOTE);

    const saved = savedTurn(r.fake);
    expect(saved.text).toBe("Here you are.");
    expect(JSON.stringify(saved)).not.toContain(TEST_NOTE);

    const later = await run([reply([text("You're welcome.")])], {
      tools: NOTE_TOOLS,
      history: [
        { role: "user", text: USER_TEXT },
        { role: "assistant", text: saved.text },
        { role: "user", text: "Thanks" },
      ],
    });
    expect(JSON.stringify(requestAt(later.model, 0).messages)).not.toContain(
      TEST_NOTE,
    );
  });

  it("N8: the note does not touch the system prompt or the tool definitions", async () => {
    const r = await afterCalls([
      toolUse("tu_1", "noted_card_tool", { ids: [CARD_EVENT_IDS[0]] }),
    ]);

    for (const index of [0, 1]) {
      const request = requestAt(r.model, index);
      expect(request.system).toEqual(buildSystem(NOW));
      expect(request.tools).toEqual(toToolDefinitions(NOTE_TOOLS));
      expect(JSON.stringify(request.system)).not.toContain(TEST_NOTE);
      expect(JSON.stringify(request.tools)).not.toContain(TEST_NOTE);
    }
    // The note did reach the model, so the checks above are not vacuous.
    expect(JSON.stringify(requestAt(r.model, 1).messages)).toContain(TEST_NOTE);
  });

  it("N9: once per message, not per turn: a repeat call with cards already shown gets the note again", async () => {
    const ids = [CARD_EVENT_IDS[0]];
    const r = await run(
      [
        reply([toolUse("tu_1", "noted_card_tool", { ids })], "tool_use"),
        reply([toolUse("tu_2", "noted_card_tool", { ids })], "tool_use"),
        reply([text("Here you are.")]),
      ],
      { tools: NOTE_TOOLS },
    );

    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      okResult("tu_1", ids),
      NOTE_BLOCK,
      REMINDER_BLOCK,
    ]);
    expect(lastUserContent(requestAt(r.model, 2))).toEqual([
      okResult("tu_2", ids),
      NOTE_BLOCK,
      REMINDER_BLOCK,
    ]);
  });
});

// Decision log "Bot mistakes of the eval baseline" (5) (SPEC §5.3): a
// successful call that produced a citable chunk gets its tool's note too,
// also without cards. The other rules of the notes above are unchanged.
describe("runAgent: tool result notes for citable chunks", () => {
  const CITE_NOTE = "Note: a reminder about the chunks.";
  const CARD_NOTE = "Note: a reminder about the cards.";
  const block = (note: string) => ({ type: "text", text: note });

  const NotedInput = z.object({ ids: z.array(z.uuid()) }).strict();
  type Ids = { ids: string[] };
  const citationsOf = (output: Ids) =>
    output.ids.map((id) => ({
      chunkId: id,
      sectionPath: "Tickets",
      quote: "A rule.",
    }));

  // Slower than notedCardsTool, so it finishes last in a shared message.
  const notedCiteTool = defineTool({
    name: "noted_cite_tool",
    description: "Finds chunks, with a note.",
    input: NotedInput,
    output: CardOutput,
    run: async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { ids: input.ids };
    },
    citations: citationsOf,
    resultNote: CITE_NOTE,
  });

  const notedCardsTool = defineTool({
    name: "noted_cards_tool",
    description: "Finds shows, with a note.",
    input: NotedInput,
    output: CardOutput,
    run: async (input) => ({ ids: input.ids }),
    cards: (output) => output.ids.map(cardOf),
    resultNote: CARD_NOTE,
  });

  const failingCiteTool = defineTool({
    name: "failing_cite_tool",
    description: "Finds nothing, with a note.",
    input: NotedInput,
    output: CardOutput,
    run: async () => {
      throw new ToolResultError(NOT_FOUND_TEXT);
    },
    citations: citationsOf,
    resultNote: CITE_NOTE,
  });

  const badOutputCiteTool = defineTool({
    name: "bad_output_cite_tool",
    description: "Returns the wrong shape, with a note.",
    input: NotedInput,
    output: CardOutput,
    run: async () => ({ ids: "not-an-array" }) as never,
    citations: citationsOf,
    resultNote: CITE_NOTE,
  });

  const TOOLS: AnyAgentTool[] = [
    notedCiteTool,
    notedCardsTool,
    failingCiteTool,
    badOutputCiteTool,
  ];

  const okResult = (id: string, ids: string[]) => ({
    type: "tool_result",
    tool_use_id: id,
    content: JSON.stringify({ ids }),
  });

  const afterCalls = (blocks: unknown[]) =>
    run([reply(blocks, "tool_use"), reply([text("Here you are.")])], {
      tools: TOOLS,
    });

  it("N10: noted calls with citable chunks and no cards give the note once, after the results, before the reminder", async () => {
    const r = await afterCalls([
      toolUse("tu_1", "noted_cite_tool", { ids: [CARD_EVENT_IDS[0]] }),
      toolUse("tu_2", "noted_cite_tool", { ids: [CARD_EVENT_IDS[1]] }),
    ]);

    expect(cardEvents(r.events)).toEqual([]);
    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      okResult("tu_1", [CARD_EVENT_IDS[0]]),
      okResult("tu_2", [CARD_EVENT_IDS[1]]),
      block(CITE_NOTE),
      REMINDER_BLOCK,
    ]);
  });

  it("N11: no note for an empty citable result", async () => {
    const r = await afterCalls([
      toolUse("tu_1", "noted_cite_tool", { ids: [] }),
    ]);

    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      okResult("tu_1", []),
      REMINDER_BLOCK,
    ]);
  });

  it.each([
    ["a tool result error", "failing_cite_tool", NOT_FOUND_TEXT],
    ["invalid output", "bad_output_cite_tool", TOOL_ERROR.failed],
  ])(
    "N11: no note for a failed citable call (%s)",
    async (_, name, content) => {
      const r = await afterCalls([
        toolUse("tu_1", name, { ids: [CARD_EVENT_IDS[0]] }),
      ]);

      expect(lastUserContent(requestAt(r.model, 1))).toEqual([
        { type: "tool_result", tool_use_id: "tu_1", content, is_error: true },
        REMINDER_BLOCK,
      ]);
    },
  );

  it("N12: two noted tools in one message give both notes in first-call order, whichever finishes first", async () => {
    const r = await afterCalls([
      toolUse("tu_1", "noted_cite_tool", { ids: [CARD_EVENT_IDS[0]] }),
      toolUse("tu_2", "noted_cards_tool", { ids: [CARD_EVENT_IDS[1]] }),
    ]);

    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      okResult("tu_1", [CARD_EVENT_IDS[0]]),
      okResult("tu_2", [CARD_EVENT_IDS[1]]),
      block(CITE_NOTE),
      block(CARD_NOTE),
      REMINDER_BLOCK,
    ]);
  });

  it("N13: the note is not stored and not sent in a later turn's history", async () => {
    const r = await afterCalls([
      toolUse("tu_1", "noted_cite_tool", { ids: [CARD_EVENT_IDS[0]] }),
    ]);
    // The note reached the model in this turn.
    expect(JSON.stringify(requestAt(r.model, 1).messages)).toContain(CITE_NOTE);

    const saved = savedTurn(r.fake);
    expect(saved.text).toBe("Here you are.");
    expect(JSON.stringify(saved)).not.toContain(CITE_NOTE);

    const later = await run([reply([text("You're welcome.")])], {
      tools: TOOLS,
      history: [
        { role: "user", text: USER_TEXT },
        { role: "assistant", text: saved.text },
        { role: "user", text: "Thanks" },
      ],
    });
    expect(JSON.stringify(requestAt(later.model, 0).messages)).not.toContain(
      CITE_NOTE,
    );
  });
});

// ---- US-15a: turn data, ordinals and the fallback after a logged effect ---

// AC3, AC5, AC9, AC11 (SPEC §6.3; plan Q2, Q3, Q6/Q7).
describe("runAgent: support tickets (US-15a)", () => {
  const CLIENT_ID = "0193a0b2-0000-7000-8000-0000000000d1";
  const HOOK_TEXT = "It is logged; the rest could not be finished.";

  // Records the turn of each call when it finishes; "slow" finishes last.
  function turnTool(name: string, fails = false) {
    const turns = new Map<string, ToolContext["turn"]>();
    const tool = defineTool({
      name,
      description: "Records its turn.",
      input: z.strictObject({ word: z.string().min(1) }),
      output: EchoOutput,
      fallbackAfterSuccess: HOOK_TEXT,
      run: async ({ word }, ctx) => {
        await new Promise((r) => setTimeout(r, word === "slow" ? 20 : 0));
        turns.set(word, ctx.turn);
        if (fails) throw new Error("not logged");
        return { echo: word };
      },
    });
    return { tool, turns };
  }

  async function ticketRun(
    script: StubStep[],
    tools: AnyAgentTool[],
    clientMessageId?: string,
  ) {
    const model = createStubModel(script);
    const events: AgentEvent[] = [];
    const fake = createFakeStore();
    const result = await runAgent(
      {
        userId: USER_ID,
        conversationId: CONVERSATION_ID,
        messages: [
          { role: "user", text: "An earlier question" },
          { role: "assistant", text: "An earlier answer" },
          { role: "user", text: USER_TEXT },
        ],
        clientMessageId,
        now: NOW,
        model,
      },
      { store: fake.store, tools, emit: (e) => events.push(e), clock },
    );
    return { model, events, fake, result };
  }

  const use = (id: string, name: string, word: string) =>
    toolUse(id, name, { word });

  it("O1: parallel calls get ordinals in block order, not in finishing order", async () => {
    const { tool, turns } = turnTool("log_tool");
    await ticketRun(
      [
        reply(
          [use("tu_1", "log_tool", "slow"), use("tu_2", "log_tool", "fast")],
          "tool_use",
        ),
        reply([text("Done.")]),
      ],
      [tool],
      CLIENT_ID,
    );
    expect([...turns.keys()]).toEqual(["fast", "slow"]);
    expect(turns.get("slow")?.ordinal).toBe(1);
    expect(turns.get("fast")?.ordinal).toBe(2);
  });

  it("O2: the count goes on in the next iteration, separately for each tool", async () => {
    const a = turnTool("log_tool");
    const b = turnTool("other_tool");
    await ticketRun(
      [
        reply(
          [use("tu_1", "other_tool", "b1"), use("tu_2", "log_tool", "a1")],
          "tool_use",
        ),
        reply([use("tu_3", "log_tool", "a2")], "tool_use"),
        reply([text("Done.")]),
      ],
      [a.tool, b.tool],
      CLIENT_ID,
    );
    expect(b.turns.get("b1")?.ordinal).toBe(1);
    expect(a.turns.get("a1")?.ordinal).toBe(1);
    expect(a.turns.get("a2")?.ordinal).toBe(2);
  });

  it("O3: an invalid call takes no ordinal", async () => {
    const { tool, turns } = turnTool("log_tool");
    await ticketRun(
      [
        reply([use("tu_1", "log_tool", "")], "tool_use"),
        reply([use("tu_2", "log_tool", "corrected")], "tool_use"),
        reply([text("Done.")]),
      ],
      [tool],
      CLIENT_ID,
    );
    expect(turns.size).toBe(1);
    expect(turns.get("corrected")?.ordinal).toBe(1);
  });

  it("O4: the turn holds the conversation, the client message id and the visitor's last message", async () => {
    const { tool, turns } = turnTool("log_tool");
    await ticketRun(
      [
        reply([use("tu_1", "log_tool", "one")], "tool_use"),
        reply([text("Done.")]),
      ],
      [tool],
      CLIENT_ID,
    );
    expect(turns.get("one")).toEqual({
      conversationId: CONVERSATION_ID,
      clientMessageId: CLIENT_ID,
      userText: USER_TEXT,
      ordinal: 1,
    });
  });

  it("O4: without a client message id, one is generated per run and shared by its calls", async () => {
    const ids: Array<string | undefined> = [];
    for (let i = 0; i < 2; i += 1) {
      const { tool, turns } = turnTool("log_tool");
      await ticketRun(
        [
          reply([use("tu_1", "log_tool", "one")], "tool_use"),
          reply([use("tu_2", "log_tool", "two")], "tool_use"),
          reply([text("Done.")]),
        ],
        [tool],
      );
      const id = turns.get("one")?.clientMessageId;
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      expect(turns.get("two")?.clientMessageId).toBe(id);
      ids.push(id);
    }
    expect(ids[0]).not.toBe(ids[1]);
  });

  const TICKET = {
    subject: "Umbrella-subject",
    text: "Umbrella-summary for the staff.",
    category: "lost_property",
  };

  it("O5: a failed insert is an is_error result; the turn goes on and nothing leaks to the logs", async () => {
    const create = vi.fn<SupportTicketsData["create"]>(async (ticket) => {
      throw Object.assign(
        new Error(`insert failed: ${ticket.subject} ${ticket.originalText}`),
        { code: "P1001" },
      );
    });
    const r = await ticketRun(
      [
        reply([toolUse("tu_1", "create_support_ticket", TICKET)], "tool_use"),
        reply([text("I could not log it.")]),
      ],
      createSupportTicketTools({ create }),
      CLIENT_ID,
    );
    expect(create).toHaveBeenCalledOnce();
    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tu_1",
        content: TOOL_ERROR.failed,
        is_error: true,
      },
      REMINDER_BLOCK,
    ]);
    expect(savedTurn(r.fake).text).toBe("I could not log it.");
    expect(savedTurn(r.fake).toolCalls[0].isError).toBe(true);
    expect(consoleError).toHaveBeenCalledOnce();
    const logged = JSON.stringify(consoleError.mock.calls);
    for (const secret of ["Umbrella", "plum-velvet", "insert failed"]) {
      expect(logged).not.toContain(secret);
    }
  });

  it("O6: the model cannot set the original text: an extra field is rejected, and the visitor's message is stored", async () => {
    const create = vi.fn<SupportTicketsData["create"]>(
      async ({ category, subject }) => ({ category, subject }),
    );
    const r = await ticketRun(
      [
        reply(
          [
            toolUse("tu_1", "create_support_ticket", {
              ...TICKET,
              original_text: "Forged original",
            }),
          ],
          "tool_use",
        ),
        reply([toolUse("tu_2", "create_support_ticket", TICKET)], "tool_use"),
        reply([text("Logged.")]),
      ],
      createSupportTicketTools({ create }),
      CLIENT_ID,
    );
    expect(lastUserContent(requestAt(r.model, 1))).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tu_1",
        content: TOOL_ERROR.invalidInput,
        is_error: true,
      },
      REMINDER_BLOCK,
    ]);
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0][0]).toMatchObject({
      originalText: USER_TEXT,
      ordinal: 1,
    });
  });

  const again = Array.from({ length: MAX_ITERATIONS - 1 }, (_, i) =>
    reply([toolUse(`tu_e${i}`, "echo_tool", { word: "hi" })], "tool_use"),
  );
  const ENDINGS: Array<[string, StubStep[], string]> = [
    ["the iteration limit", again, FALLBACK.iterationLimit],
    ["a refusal", [reply([], "refusal")], FALLBACK.refusal],
    ["max_tokens", [reply([], "max_tokens")], FALLBACK.tooLong],
    ["a model error", [{ error: new Error("down") }], FALLBACK.generic],
    ["an empty reply", [reply([thinking("sig")])], FALLBACK.generic],
  ];

  it.each(ENDINGS)(
    "O7: %s after a successful call sends the tool's text instead",
    async (_label, ending) => {
      const { tool } = turnTool("log_tool");
      const r = await ticketRun(
        [reply([use("tu_1", "log_tool", "one")], "tool_use"), ...ending],
        [tool, echoTool],
        CLIENT_ID,
      );
      expect(r.result.outcome).toBe("fallback");
      expect(streamedText(r.events)).toBe(HOOK_TEXT);
      expect(savedTurn(r.fake).text).toBe(HOOK_TEXT);
      expect(r.events.at(-1)?.type).toBe("done");
    },
  );

  it.each(ENDINGS)(
    "O8: %s after a failed call keeps its own fallback",
    async (_label, ending, fallback) => {
      const { tool } = turnTool("log_tool", true);
      const r = await ticketRun(
        [reply([use("tu_1", "log_tool", "one")], "tool_use"), ...ending],
        [tool, echoTool],
        CLIENT_ID,
      );
      expect(r.result.outcome).toBe("fallback");
      expect(streamedText(r.events)).toBe(fallback);
      expect(savedTurn(r.fake).text).toBe(fallback);
    },
  );

  it("O9: a normal reply after a successful call is not changed", async () => {
    const { tool } = turnTool("log_tool");
    const r = await ticketRun(
      [
        reply([use("tu_1", "log_tool", "one")], "tool_use"),
        reply([text("Your request is logged.")]),
      ],
      [tool],
      CLIENT_ID,
    );
    expect(r.result.outcome).toBe("reply");
    expect(savedTurn(r.fake).text).toBe("Your request is logged.");
  });
});

// US-15a preview fix: the core reads which support tickets the conversation
// already has and puts them in the turn's system prompt.
describe("runAgent: already logged support tickets (US-15a preview)", () => {
  async function loggedRun(
    script: StubStep[],
    list: ConversationStore["listLoggedSupportTickets"],
  ) {
    const model = createStubModel(script);
    const events: AgentEvent[] = [];
    const fake = createFakeStore();
    const listLoggedSupportTickets =
      vi.fn<ConversationStore["listLoggedSupportTickets"]>(list);
    const result = await runAgent(
      {
        userId: USER_ID,
        conversationId: CONVERSATION_ID,
        messages: [{ role: "user", text: USER_TEXT }],
        now: NOW,
        model,
      },
      {
        store: { ...fake.store, listLoggedSupportTickets },
        tools: [echoTool],
        emit: (event) => events.push(event),
        clock,
      },
    );
    return { model, events, fake, result, listLoggedSupportTickets };
  }

  it("G1: every request of the turn carries the fact read once at its start", async () => {
    // A later read would see one more support ticket.
    const logged: SupportTicketCategory[] = ["lost_property"];
    const r = await loggedRun(
      [
        reply([toolUse("tu_1", "echo_tool", { word: "hi" })], "tool_use"),
        reply([text("Yes, it is logged.")]),
      ],
      async () => {
        const now = [...logged];
        logged.push("complaint");
        return now;
      },
    );

    expect(r.listLoggedSupportTickets.mock.calls).toEqual([
      [CONVERSATION_ID, USER_ID],
    ]);
    expect(r.model.requests).toHaveLength(2);
    const system = r.model.requests[0].system as Array<{ text: string }>;
    expect(system[1].text).toContain(
      "Support tickets already logged in this conversation: 1 (lost_property: 1).",
    );
    expect(r.model.requests[1].system).toEqual(system);
  });

  it("G2: a failed read ends the turn with an error: no model call, nothing saved, only the error's name logged", async () => {
    const r = await loggedRun([reply([text("Never sent.")])], async () => {
      throw Object.assign(new Error("relation support_tickets is locked"), {
        code: "P1001",
      });
    });

    expect(r.result.outcome).toBe("error");
    expect(r.events.map((event) => event.type)).toEqual(["error"]);
    expect(r.model.requests).toHaveLength(0);
    expect(r.fake.saved).toHaveLength(0);
    expect(consoleError).toHaveBeenCalledOnce();
    expect(JSON.stringify(consoleError.mock.calls)).not.toMatch(
      /locked|plum-velvet/,
    );
  });
});

// Decision log "Resolved handoffs in the prompt", "Resolve marker in the
// history": the core reads when the conversation's handoffs were resolved,
// states their number for the turn and marks each one in the history.
describe("runAgent: resolved handoffs", () => {
  const COMPLAINT = "The usher was rude.";
  const minutesAgo = (minutes: number) =>
    new Date(NOW.getTime() - minutes * 60_000);

  async function resolvedRun(
    script: StubStep[],
    list: ConversationStore["listResolvedHandoffTimes"],
    status: "bot" | "handed_off" = "bot",
  ) {
    const model = createStubModel(script);
    const events: AgentEvent[] = [];
    const fake = createFakeStore(status);
    const listResolvedHandoffTimes =
      vi.fn<ConversationStore["listResolvedHandoffTimes"]>(list);
    const result = await runAgent(
      {
        userId: USER_ID,
        conversationId: CONVERSATION_ID,
        messages: [
          { role: "user", text: COMPLAINT, createdAt: minutesAgo(30) },
          { role: "user", text: USER_TEXT, createdAt: NOW },
        ],
        now: NOW,
        model,
      },
      {
        store: { ...fake.store, listResolvedHandoffTimes },
        tools: [echoTool],
        emit: (event) => events.push(event),
        clock,
      },
    );
    return { model, events, fake, result, listResolvedHandoffTimes };
  }

  it("RA1: every request of the turn carries the count and the marker, from one read at its start", async () => {
    // A later read would give one more resolve.
    const times = [minutesAgo(10)];
    const r = await resolvedRun(
      [
        reply([toolUse("tu_1", "echo_tool", { word: "hi" })], "tool_use"),
        reply([text("Hello again.")]),
      ],
      async () => {
        const read = [...times];
        times.push(minutesAgo(5));
        return read;
      },
    );

    expect(r.listResolvedHandoffTimes.mock.calls).toEqual([
      [CONVERSATION_ID, USER_ID],
    ]);
    expect(r.model.requests).toHaveLength(2);
    const system = r.model.requests[0].system as Array<{ text: string }>;
    expect(system[1].text).toContain(
      "Handoffs to the duty manager already resolved in this conversation: 1.",
    );
    expect(r.model.requests[1].system).toEqual(system);
    const history = [
      { role: "user", content: COMPLAINT },
      { role: "assistant", content: RESOLVED_HANDOFF_MARKER },
      { role: "user", content: USER_TEXT },
    ];
    expect(r.model.requests[0].messages).toEqual(history);
    expect(r.model.requests[1].messages.slice(0, 3)).toEqual(history);
  });

  it("RA2: a failed read ends the turn with an error: no model call, nothing saved, only the error's name logged", async () => {
    const r = await resolvedRun([reply([text("Never sent.")])], async () => {
      throw Object.assign(new Error("relation support_tickets is locked"), {
        code: "P1001",
      });
    });

    expect(r.result.outcome).toBe("error");
    expect(r.events.map((event) => event.type)).toEqual(["error"]);
    expect(r.model.requests).toHaveLength(0);
    expect(r.fake.saved).toHaveLength(0);
    expect(consoleError).toHaveBeenCalledOnce();
    expect(JSON.stringify(consoleError.mock.calls)).not.toMatch(
      /locked|plum-velvet/,
    );
  });

  it("RA3: nothing is read while the conversation is handed off", async () => {
    const r = await resolvedRun([], async () => [minutesAgo(10)], "handed_off");

    expect(r.result.outcome).toBe("handed_off");
    expect(r.listResolvedHandoffTimes).not.toHaveBeenCalled();
  });
});

// ---- US-16a: handoff_to_human ends the turn --------------------------------

// AC3, AC4 (SPEC §5.3, §6.3; Decision log "US-16 scope"; plan R2, R4, R5):
// the real handoff_to_human tool on an in-memory HandoffData.
describe("runAgent: handoff (US-16a)", () => {
  const NOTICE_ID = "0193a0b2-0000-7000-8000-0000000000f1";
  const REPLY_ID = "0193a0b2-0000-7000-8000-0000000000f2";
  const HANDOFF = {
    reason: "Complaint about an usher",
    summary: "The visitor says an usher was rude.",
  };
  const TICKET = {
    subject: "Umbrella in the cloakroom",
    text: "The visitor left an umbrella.",
    category: "lost_property",
  };
  const handoffUse = (id = "tu_h", input: unknown = HANDOFF) =>
    toolUse(id, "handoff_to_human", input);

  // The data layer: stores and returns the notice (and the reply's id when
  // there was text), unless `impl` says otherwise.
  function handoffData(impl?: HandoffData["handOff"]) {
    const handOff = vi.fn<HandoffData["handOff"]>(
      impl ??
        (async (handoff) => ({
          noticeId: NOTICE_ID,
          notice: handoff.notice,
          replyId: handoff.reply ? REPLY_ID : null,
        })),
    );
    return { handOff, tools: createHandoffTools({ handOff }) };
  }

  const handoffRun = (
    script: StubStep[],
    data = handoffData(),
    extra: AnyAgentTool[] = [echoTool, cardTool, faqTool],
    options: RunOptions = {},
  ) =>
    run(script, { tools: [...data.tools, ...extra], ...options }).then((r) => ({
      ...r,
      handOff: data.handOff,
    }));

  const lastHandoff = (handOff: ReturnType<typeof handoffData>["handOff"]) => {
    expect(handOff).toHaveBeenCalled();
    return handOff.mock.calls.at(-1)![0];
  };

  it("HA1: a successful handoff ends the turn: one model call, the notice, nothing saved by the core", async () => {
    const r = await handoffRun([reply([handoffUse()], "tool_use")]);

    expect(r.model.requests).toHaveLength(1);
    expect(r.events).toEqual([
      { type: "tool_started", tool: "handoff_to_human" },
      { type: "tool_finished", tool: "handoff_to_human", status: "ok" },
      { type: "notice", text: HANDOFF_NOTICE },
    ]);
    expect(r.fake.saved).toEqual([]);
    expect(r.result).toMatchObject({
      outcome: "handoff",
      messageId: NOTICE_ID,
    });
    expect(lastHandoff(r.handOff)).toMatchObject({
      userId: USER_ID,
      conversationId: CONVERSATION_ID,
      originalText: USER_TEXT,
      reply: null,
    });
  });

  it("HA2: the tool calls of the whole turn, earlier iterations included, go with the handoff, in order", async () => {
    const r = await handoffRun([
      reply([toolUse("tu_1", "echo_tool", { word: "hi" })], "tool_use"),
      reply([handoffUse()], "tool_use"),
    ]);

    expect(lastHandoff(r.handOff).toolCalls).toEqual([
      expect.objectContaining({
        tool: "echo_tool",
        input: { word: "hi" },
        result: { echo: "hi" },
        isError: false,
      }),
      expect.objectContaining({
        tool: "handoff_to_human",
        input: HANDOFF,
        result: { handedOff: true },
        isError: false,
      }),
    ]);
    expect(r.model.requests).toHaveLength(2);
    expect(r.result.outcome).toBe("handoff");
  });

  it("HA3: text streamed before the call is kept: text, cards, citations, done for the reply, then the notice", async () => {
    const ids = [CARD_EVENT_IDS[0]];
    const r = await handoffRun([
      reply(
        [
          toolUse("tu_1", "card_tool", { ids }),
          toolUse("tu_2", "search_faq", { query: "Can I return a ticket?" }),
        ],
        "tool_use",
      ),
      reply(
        [text(`Let me pass this on. ${cite(RETURNS_ID)}`), handoffUse()],
        "tool_use",
      ),
    ]);

    const passed = lastHandoff(r.handOff);
    expect(passed.reply).toEqual({
      text: "Let me pass this on.",
      cards: [cardOf(CARD_EVENT_IDS[0])],
      citations: [citationOf(RETURNS_HIT)],
      unsourced: false,
    });
    const tail = r.events.filter(
      (event) => !["tool_started", "tool_finished"].includes(event.type),
    );
    expect(tail).toEqual([
      { type: "text_delta", text: "Let me pass this on." },
      { type: "card", ...cardOf(CARD_EVENT_IDS[0]) },
      { type: "citation", ...citationOf(RETURNS_HIT) },
      { type: "done", messageId: REPLY_ID, unsourced: false },
      { type: "notice", text: HANDOFF_NOTICE },
    ]);
    expect(r.fake.saved).toEqual([]);
    expect(r.result).toMatchObject({
      outcome: "handoff",
      messageId: NOTICE_ID,
    });
  });

  it("HA3: with no text, cards and citations are dropped and only the notice is sent", async () => {
    const r = await handoffRun([
      reply(
        [toolUse("tu_1", "card_tool", { ids: [CARD_EVENT_IDS[0]] })],
        "tool_use",
      ),
      reply([handoffUse()], "tool_use"),
    ]);

    expect(lastHandoff(r.handOff).reply).toBeNull();
    expect(
      r.events.filter((event) =>
        ["card", "citation", "done", "text_delta"].includes(event.type),
      ),
    ).toEqual([]);
    expect(r.events.at(-1)).toEqual({ type: "notice", text: HANDOFF_NOTICE });
  });

  it.each([
    [
      "a failed write",
      async (): Promise<null> => {
        throw Object.assign(new Error("relation conversations is locked"), {
          code: "P1001",
        });
      },
      TOOL_ERROR.failed,
    ],
    ["a missing conversation", async (): Promise<null> => null, undefined],
  ] as const)(
    "HA4: after %s the result is an error and the loop goes on; nothing says handed off",
    async (_label, impl, content) => {
      const r = await handoffRun(
        [
          reply([handoffUse()], "tool_use"),
          reply([text("I could not pass this on.")]),
        ],
        handoffData(impl as HandoffData["handOff"]),
      );

      expect(r.model.requests).toHaveLength(2);
      const [result] = lastUserContent(requestAt(r.model, 1)) as Array<{
        type: string;
        is_error?: boolean;
        content?: string;
      }>;
      expect(result).toMatchObject({ type: "tool_result", is_error: true });
      if (content) expect(result.content).toBe(content);
      expect(r.result.outcome).toBe("reply");
      expect(savedTurn(r.fake).text).toBe("I could not pass this on.");
      expect(savedTurn(r.fake).toolCalls).toEqual([
        expect.objectContaining({ tool: "handoff_to_human", isError: true }),
      ]);
      expect(r.events.some((event) => event.type === "notice")).toBe(false);
      expect(JSON.stringify(r.events)).not.toContain("duty manager");
    },
  );

  it("HA5: with create_support_ticket in the same response, the ticket runs first and the handoff last, whatever the block order", async () => {
    const order: string[] = [];
    const create = vi.fn<SupportTicketsData["create"]>(async (ticket) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push("ticket");
      return { category: ticket.category, subject: ticket.subject };
    });
    const data = handoffData(async (handoff) => {
      order.push("handoff");
      return { noticeId: NOTICE_ID, notice: handoff.notice, replyId: null };
    });
    const r = await handoffRun(
      [
        reply(
          [
            handoffUse("tu_1"),
            toolUse("tu_2", "create_support_ticket", TICKET),
          ],
          "tool_use",
        ),
      ],
      data,
      createSupportTicketTools({ create }),
      { history: [{ role: "user", text: USER_TEXT }] },
    );

    expect(order).toEqual(["ticket", "handoff"]);
    expect(lastHandoff(r.handOff).toolCalls.map((call) => call.tool)).toEqual([
      "create_support_ticket",
      "handoff_to_human",
    ]);
    expect(r.result.outcome).toBe("handoff");
    expect(r.events.at(-1)).toEqual({ type: "notice", text: HANDOFF_NOTICE });
  });

  it("HA5: a failed support ticket does not stop the handoff, and no ticket text is sent", async () => {
    const create = vi.fn<SupportTicketsData["create"]>(async () => {
      throw new Error("insert failed");
    });
    const r = await handoffRun(
      [
        reply(
          [
            toolUse("tu_1", "create_support_ticket", TICKET),
            handoffUse("tu_2"),
          ],
          "tool_use",
        ),
      ],
      handoffData(),
      createSupportTicketTools({ create }),
    );

    expect(r.handOff).toHaveBeenCalledOnce();
    expect(lastHandoff(r.handOff).toolCalls).toEqual([
      expect.objectContaining({ tool: "create_support_ticket", isError: true }),
      expect.objectContaining({ tool: "handoff_to_human", isError: false }),
    ]);
    expect(streamedText(r.events)).toBe("");
    expect(r.result.outcome).toBe("handoff");
  });

  it("HA5: a logged support ticket does not turn the handoff into its fallback", async () => {
    const create = vi.fn<SupportTicketsData["create"]>(async (ticket) => ({
      category: ticket.category,
      subject: ticket.subject,
    }));
    const r = await handoffRun(
      [
        reply([toolUse("tu_1", "create_support_ticket", TICKET)], "tool_use"),
        reply([handoffUse()], "tool_use"),
      ],
      handoffData(),
      createSupportTicketTools({ create }),
    );
    expect(streamedText(r.events)).toBe("");
    expect(r.events.at(-1)).toEqual({ type: "notice", text: HANDOFF_NOTICE });
  });

  it("HA6: two valid handoff calls in one response: only the first runs, the second is an error record", async () => {
    const r = await handoffRun([
      reply(
        [
          handoffUse("tu_1"),
          handoffUse("tu_2", { reason: "Second", summary: "Second." }),
        ],
        "tool_use",
      ),
    ]);

    expect(r.handOff).toHaveBeenCalledOnce();
    expect(lastHandoff(r.handOff).reason).toBe(HANDOFF.reason);
    const calls = lastHandoff(r.handOff).toolCalls;
    expect(calls).toHaveLength(2);
    expect(calls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ input: HANDOFF, isError: false }),
        expect.objectContaining({
          input: { reason: "Second", summary: "Second." },
          isError: true,
        }),
      ]),
    );
    expect(r.result.outcome).toBe("handoff");
  });

  it("HA6: an invalid call followed by a valid one: the valid one runs", async () => {
    const r = await handoffRun([
      reply(
        [handoffUse("tu_1", { reason: "", summary: "x" }), handoffUse("tu_2")],
        "tool_use",
      ),
    ]);

    expect(r.handOff).toHaveBeenCalledOnce();
    expect(lastHandoff(r.handOff).toolCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          input: { reason: "", summary: "x" },
          isError: true,
        }),
        expect.objectContaining({ input: HANDOFF, isError: false }),
      ]),
    );
    expect(r.result.outcome).toBe("handoff");
  });

  it("HA7: a call that settles after the tool timeout, within the settle time, still hands off; its signal was aborted", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const data = handoffData(
      (handoff) =>
        new Promise((resolve) => {
          signal = handoff.signal;
          setTimeout(
            () =>
              resolve({
                noticeId: NOTICE_ID,
                notice: handoff.notice,
                replyId: null,
              }),
            TOOL_TIMEOUT_MS + HANDOFF_SETTLE_MS - 1,
          );
        }),
    );
    const { model, events, fake, promise } = start(
      [reply([handoffUse()], "tool_use"), reply([text("never sent")])],
      { tools: data.tools },
    );

    await vi.advanceTimersByTimeAsync(TOOL_TIMEOUT_MS);
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(HANDOFF_SETTLE_MS);
    const result = await promise;

    expect(result.outcome).toBe("handoff");
    expect(model.requests).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "notice", text: HANDOFF_NOTICE });
    expect(fake.saved).toEqual([]);
  });

  it("HA7: a call that never settles ends the turn with the generic error: no further model call, nothing saved, no failure claimed", async () => {
    vi.useFakeTimers();
    const data = handoffData(() => new Promise(() => {}));
    const { model, events, fake, promise } = start(
      [reply([handoffUse()], "tool_use"), reply([text("never sent")])],
      { tools: data.tools },
    );

    await vi.advanceTimersByTimeAsync(TOOL_TIMEOUT_MS + HANDOFF_SETTLE_MS - 1);
    expect(model.requests).toHaveLength(1);
    expect(events.some((event) => event.type === "error")).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await promise;

    expect(result).toMatchObject({ outcome: "error", messageId: null });
    expect(model.requests).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "error", message: ERROR_MESSAGE });
    expect(events.some((event) => event.type === "notice")).toBe(false);
    expect(fake.saved).toEqual([]);
    expect(HANDOFF_SETTLE_MS).toBe(5_000);
  });

  it("HA7: an unknown outcome reported by the data layer ends the turn with the generic error", async () => {
    const r = await handoffRun(
      [reply([handoffUse()], "tool_use"), reply([text("never sent")])],
      handoffData(async () => {
        throw new ToolOutcomeUnknownError("read-back failed");
      }),
    );

    expect(r.result.outcome).toBe("error");
    expect(r.model.requests).toHaveLength(1);
    expect(r.events.at(-1)).toEqual({ type: "error", message: ERROR_MESSAGE });
    expect(r.fake.saved).toEqual([]);
  });

  it("HA7: a handoff that succeeds after the turn deadline still ends with the notice", async () => {
    vi.useFakeTimers();
    const data = handoffData(
      (handoff) =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                noticeId: NOTICE_ID,
                notice: handoff.notice,
                replyId: null,
              }),
            2_000,
          ),
        ),
    );
    const { model, events, fake, promise } = start(
      [
        {
          ...reply([handoffUse()], "tool_use"),
          delayMs: TURN_DEADLINE_MS - 1_000,
        } as StubStep,
      ],
      { tools: data.tools },
    );

    await vi.advanceTimersByTimeAsync(TURN_DEADLINE_MS + 1_000);
    const result = await promise;

    expect(result.outcome).toBe("handoff");
    expect(model.requests).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "notice", text: HANDOFF_NOTICE });
    expect(fake.saved).toEqual([]);
  });

  it("HA8: a handoff asked for in the last allowed model call is not run", async () => {
    const again = Array.from({ length: MAX_ITERATIONS - 1 }, (_, i) =>
      reply([toolUse(`tu_e${i}`, "echo_tool", { word: "hi" })], "tool_use"),
    );
    const r = await handoffRun([...again, reply([handoffUse()], "tool_use")]);

    expect(r.handOff).not.toHaveBeenCalled();
    expect(r.result.outcome).toBe("fallback");
    expect(streamedText(r.events)).toBe(FALLBACK.iterationLimit);
  });
});
