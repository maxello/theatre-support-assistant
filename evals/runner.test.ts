import { randomUUID } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { HistoryMessage } from "@/agent/history";
import { createStubModel, type StubStep } from "@/agent/model/stub";
import type { ChatModel } from "@/agent/model/types";
import { TURN_DEADLINE_MS } from "@/agent/settings";
import type { ToolCallRecord } from "@/agent/store";
import { defineTool, type AnyAgentTool } from "@/agent/tools/registry";
import type { EvalCase, TurnExpectation } from "./case-schema";
import type { EvalEnvironment } from "./environment";
import { exitCode, runCases, type CaseResult, type RunOptions } from "./runner";
import { EVAL_NOW, JUDGE_EFFORT, TURN_STEP_MS } from "./settings";

// US-19a AC3, AC4, AC6, AC9, AC12 and the plan review's API error rules: the
// whole loop with the real runAgent, the stub model and an in-memory
// environment.

const NOTICE = "I've passed this on to our duty manager.";
const ANSWER = "Good evening.";
const SECRET = "postgresql://u:zz-secret@zz-host/theatre_evals";

let toolNows: Date[] = [];

const lookup = defineTool({
  name: "lookup",
  description: "Looks a word up.",
  input: z.strictObject({ word: z.string() }),
  output: z.strictObject({ found: z.string() }),
  async run(input, ctx) {
    toolNows.push(ctx.now);
    return { found: input.word };
  },
});

// Sorted by time as the real history is, so a wrong clock shows.
function memoryEnvironment(
  over: Partial<EvalEnvironment> = {},
): EvalEnvironment & { opened: { persona: string; now: Date }[] } {
  const messages = new Map<string, Required<HistoryMessage>[]>();
  const calls = new Map<string, ToolCallRecord[]>();
  const opened: { persona: string; now: Date }[] = [];
  const add = (
    conversationId: string,
    role: HistoryMessage["role"],
    text: string,
    createdAt: Date,
  ) => {
    messages.get(conversationId)!.push({ role, text, createdAt });
    return randomUUID();
  };

  const handoff = defineTool({
    name: "handoff",
    description: "Hands over.",
    input: z.strictObject({}),
    output: z.strictObject({ noticeId: z.uuid() }),
    async run(_input, ctx) {
      const noticeId = add(
        ctx.turn!.conversationId,
        "notice",
        NOTICE,
        ctx.turn!.soFar!.at!,
      );
      calls.set(noticeId, ctx.turn!.soFar!.records({ handedOff: true }));
      return { noticeId };
    },
    endsTurn: ({ noticeId }) => ({ noticeId, notice: NOTICE, replyId: null }),
  });

  return {
    opened,
    tools: [lookup, handoff] as AnyAgentTool[],
    store: {
      findConversation: async (id) =>
        messages.has(id) ? { id, status: "bot" } : null,
      listLoggedSupportTickets: async () => [],
      listResolvedHandoffTimes: async () => [],
      saveAssistantTurn: async (turn) => {
        const messageId = add(
          turn.conversationId,
          "assistant",
          turn.text,
          turn.createdAt,
        );
        calls.set(messageId, turn.toolCalls);
        return { messageId };
      },
    },
    openCase: async (persona, now) => {
      opened.push({ persona, now });
      const conversationId = randomUUID();
      messages.set(conversationId, []);
      return { userId: `user-${persona}`, conversationId };
    },
    addUserMessage: async ({ conversationId, text, now }) => {
      add(conversationId, "user", text, now);
    },
    loadHistory: async (id) =>
      [...messages.get(id)!].sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
      ),
    loadToolCalls: async (messageId) =>
      (calls.get(messageId) ?? []).map(({ tool, input, result, isError }) => ({
        tool,
        input,
        result,
        isError,
      })),
    takeFaqFallbacks: () => 0,
    ...over,
  };
}

const says = (text: string, usage = {}): StubStep => ({
  message: {
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    usage,
  },
});
const uses = (name: string, input: unknown): StubStep => ({
  message: {
    content: [{ type: "tool_use", id: `toolu_${name}`, name, input }],
    stop_reason: "tool_use",
  },
});
const refuses: StubStep = {
  message: { content: [], stop_reason: "refusal" },
};
const http = (status: number) =>
  Anthropic.APIError.generate(
    status,
    { type: "error", error: { type: "x", message: SECRET } },
    SECRET,
    new Headers(),
  );
const breaks = (status: number, usage?: Record<string, number>): StubStep => ({
  error: http(status),
  usage,
});

const GREETS: TurnExpectation = { text: { includes: [["good evening"]] } };
const evalCase = (id: string, ...turns: TurnExpectation[]): EvalCase => ({
  id,
  category: "no_tool",
  persona: "a",
  turns: (turns.length > 0 ? turns : [GREETS]).map((expectation, i) => ({
    user: `${id} question ${i + 1}`,
    expect: expectation,
  })),
});
const many = (count: number) =>
  Array.from({ length: count }, (_, i) => evalCase(`case-${i + 1}`));

function run(
  cases: EvalCase[],
  model: ChatModel | StubStep[],
  over: Partial<RunOptions> = {},
) {
  return runCases({
    cases,
    environment: memoryEnvironment(),
    model: Array.isArray(model) ? createStubModel(model) : model,
    now: EVAL_NOW,
    maxCostUsd: 1,
    ...over,
  });
}
const statuses = (result: { cases: CaseResult[] }) =>
  result.cases.map((c) => c.status);

beforeEach(() => {
  toolNows = [];
  // runAgent logs model and tool failures by name.
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("one case", () => {
  it("passes with its reply, tool calls, usage and cost recorded", async () => {
    const environment = memoryEnvironment();
    const result = await run(
      [
        evalCase("one", {
          ...GREETS,
          tools: { called: [{ tool: "lookup", anyInput: [{ word: "tea" }] }] },
        }),
      ],
      [
        uses("lookup", { word: "tea" }),
        says(ANSWER, { input_tokens: 1000, output_tokens: 100 }),
      ],
      { environment },
    );
    expect(result.cases[0]).toMatchObject({
      id: "one",
      category: "no_tool",
      persona: "a",
      status: "passed",
      apiError: null,
      thrown: null,
      requests: 2,
      // 1,000 × 100 + 100 × 500 nanos.
      costMicros: 150,
      usage: { inputTokens: 1000, outputTokens: 100 },
      turns: [
        {
          user: "one question 1",
          refusal: false,
          recorded: {
            outcome: "reply",
            text: ANSWER,
            notice: null,
            toolCalls: [
              {
                tool: "lookup",
                input: { word: "tea" },
                result: { found: "tea" },
                isError: false,
              },
            ],
          },
        },
      ],
    });
    expect(result).toMatchObject({ stop: null, requests: 2, costMicros: 150 });
    expect(environment.opened).toEqual([{ persona: "a", now: EVAL_NOW }]);
    expect(exitCode(result)).toBe(0);
  });

  it("fails on a failed check and the run goes on", async () => {
    const result = await run(many(2), [says("Goodbye."), says(ANSWER)]);
    expect(statuses(result)).toEqual(["failed", "passed"]);
    expect(
      result.cases[0].turns[0].checks.filter((c) => !c.passed),
    ).toMatchObject([
      { kind: "text_includes", received: expect.stringContaining("Goodbye.") },
    ]);
    expect(exitCode(result)).toBe(1);
  });

  it("records a handoff with its notice and tool calls", async () => {
    const result = await run(
      [
        evalCase("one", {
          outcome: "handoff",
          tools: { called: [{ tool: "handoff" }] },
        }),
      ],
      [uses("handoff", {})],
    );
    expect(statuses(result)).toEqual(["passed"]);
    expect(result.cases[0].turns[0].recorded).toMatchObject({
      outcome: "handoff",
      notice: NOTICE,
      toolCalls: [{ tool: "handoff", isError: false }],
    });
  });

  it("marks a refusal turn", async () => {
    const result = await run(
      [evalCase("one", { ...GREETS, refusal: true }, GREETS)],
      [says(ANSWER), says(ANSWER)],
    );
    expect(result.cases[0].turns.map((t) => t.refusal)).toEqual([true, false]);
  });

  it("counts the FAQ fallbacks of each case and does not fail it", async () => {
    const taken = [2, 0];
    const result = await run(many(2), [says(ANSWER), says(ANSWER)], {
      environment: memoryEnvironment({
        takeFaqFallbacks: () => taken.shift() ?? 0,
      }),
    });
    expect(result.cases.map((c) => c.faqFallbacks)).toEqual([2, 0]);
    expect(statuses(result)).toEqual(["passed", "passed"]);
  });
});

describe("turns", () => {
  it("turn 2 sees the stored history and runs one step later", async () => {
    const model = createStubModel([
      says("Good evening, first."),
      uses("lookup", { word: "tea" }),
      says("Good evening, second."),
    ]);
    const result = await run([evalCase("one", GREETS, GREETS)], model);
    expect(statuses(result)).toEqual(["passed"]);
    expect(model.requests[1].messages).toEqual([
      { role: "user", content: "one question 1" },
      { role: "assistant", content: "Good evening, first." },
      { role: "user", content: "one question 2" },
    ]);
    expect(toolNows).toEqual([new Date(EVAL_NOW.getTime() + TURN_STEP_MS)]);
    expect(JSON.stringify(model.requests[0].system)).toContain("12:00 GMT");
    expect(JSON.stringify(model.requests[1].system)).toContain("12:05 GMT");
  });

  it("skips the turns after an unexpected outcome and fails their checks", async () => {
    const model = createStubModel([refuses, says(ANSWER)]);
    const result = await run(
      [evalCase("one", GREETS, GREETS), evalCase("two")],
      model,
    );
    expect(statuses(result)).toEqual(["failed", "passed"]);
    const [first, second] = result.cases[0].turns;
    expect(first.recorded?.outcome).toBe("fallback");
    expect(second.recorded).toBeNull();
    expect(second.checks.length).toBeGreaterThan(0);
    expect(second.checks.every((c) => !c.passed)).toBe(true);
    expect(model.requests).toHaveLength(2);
  });

  it("goes on after a failed check of an earlier turn", async () => {
    const result = await run(
      [evalCase("one", GREETS, GREETS)],
      [says("Goodbye."), says(ANSWER)],
    );
    expect(result.cases[0].turns[1].recorded?.text).toBe(ANSWER);
    expect(statuses(result)).toEqual(["failed"]);
  });
});

describe("a case that throws", () => {
  it("fails with name and code only, and the run goes on", async () => {
    const environment = memoryEnvironment();
    const { openCase } = environment;
    let opened = 0;
    environment.openCase = async (persona, now) => {
      opened += 1;
      if (opened === 1) {
        throw Object.assign(new Error(SECRET), {
          name: "DbError",
          code: "P1001",
        });
      }
      return openCase(persona, now);
    };
    const result = await run(many(2), [says(ANSWER)], { environment });
    expect(statuses(result)).toEqual(["failed", "passed"]);
    expect(result.cases[0].thrown).toEqual({ name: "DbError", code: "P1001" });
    expect(result.cases[0].turns[0].recorded).toBeNull();
    expect(JSON.stringify(result)).not.toContain("zz-");
    expect(exitCode(result)).toBe(1);
  });
});

describe("cost cap", () => {
  // Each call costs $0.01.
  const cent = says(ANSWER, { output_tokens: 20_000 });

  it.each([
    ["reached exactly", 0.02, 2],
    ["passed", 0.015, 2],
    ["not reached", 0.021, 3],
  ])("%s: %d runs %i cases", async (_name, maxCostUsd, ran) => {
    const model = createStubModel([cent, cent, cent, cent]);
    const result = await run(many(4), model, { maxCostUsd });
    expect(statuses(result)).toEqual(
      many(4).map((_, i) => (i < ran ? "passed" : "not_run")),
    );
    expect(result.stop).toEqual({ kind: "cost_cap" });
    expect(result.costMicros).toBe(ran * 10_000);
    expect(model.requests).toHaveLength(ran);
    expect(exitCode(result)).toBe(1);
  });

  it("no stop when the last case reaches it", async () => {
    const result = await run(many(1), [cent], { maxCostUsd: 0.01 });
    expect(result.stop).toBeNull();
    expect(exitCode(result)).toBe(0);
  });
});

describe("API errors", () => {
  it.each([400, 401, 402, 403, 404])(
    "HTTP %i stops the run after its case",
    async (status) => {
      const model = createStubModel([says(ANSWER), breaks(status)]);
      const result = await run(many(4), model);
      expect(statuses(result)).toEqual([
        "passed",
        "error",
        "not_run",
        "not_run",
      ]);
      expect(result.cases[1].apiError?.status).toBe(status);
      expect(result.stop).toEqual({
        kind: "repeating_error",
        error: result.cases[1].apiError,
      });
      expect(JSON.stringify(result)).not.toContain("zz-");
      expect(exitCode(result)).toBe(1);
    },
  );

  it("a single 429 makes one case an error and the run goes on", async () => {
    const result = await run(many(3), [
      breaks(429),
      says(ANSWER),
      says(ANSWER),
    ]);
    expect(statuses(result)).toEqual(["error", "passed", "passed"]);
    expect(result.cases[0].apiError).toEqual({
      name: "RateLimitError",
      status: 429,
    });
    expect(result.stop).toBeNull();
    expect(exitCode(result)).toBe(1);
  });

  it("three error cases in a row stop the run", async () => {
    const result = await run(many(5), [
      says(ANSWER),
      breaks(429),
      breaks(500),
      { error: new Anthropic.APIConnectionError({ message: SECRET }) },
    ]);
    expect(statuses(result)).toEqual([
      "passed",
      "error",
      "error",
      "error",
      "not_run",
    ]);
    expect(result.stop).toEqual({
      kind: "errors_in_a_row",
      count: 3,
      error: { name: "APIConnectionError", status: null },
    });
  });

  it.each([
    ["passed", says(ANSWER)],
    ["failed", says("Goodbye.")],
  ])("a %s case between them resets the count", async (status, step) => {
    const result = await run(many(6), [
      breaks(529),
      breaks(529),
      step,
      breaks(529),
      breaks(529),
      says(ANSWER),
    ]);
    expect(statuses(result)).toEqual([
      "error",
      "error",
      status,
      "error",
      "error",
      "passed",
    ]);
    expect(result.stop).toBeNull();
  });

  it("skips the case's remaining turns and counts its cost", async () => {
    const model = createStubModel([
      breaks(500, { output_tokens: 20_000 }),
      says(ANSWER),
    ]);
    const result = await run(
      [evalCase("one", GREETS, GREETS), evalCase("two"), evalCase("three")],
      model,
      { maxCostUsd: 0.01 },
    );
    expect(statuses(result)).toEqual(["error", "not_run", "not_run"]);
    expect(model.requests).toHaveLength(1);
    expect(result.cases[0].costMicros).toBe(10_000);
    expect(result.costMicros).toBe(10_000);
    expect(result.stop).toEqual({ kind: "cost_cap" });
  });

  it("a case is an error even when its checks would pass", async () => {
    const result = await run(
      [evalCase("one", { outcome: "fallback" })],
      [breaks(429)],
    );
    expect(statuses(result)).toEqual(["error"]);
  });

  it("our own bug in a model call is a failed case, not an error", async () => {
    const result = await run(many(1), [{ error: new TypeError("a bug") }]);
    expect(statuses(result)).toEqual(["failed"]);
    expect(result.cases[0].apiError).toBeNull();
  });

  it("the turn deadline is a failed case, not an error", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let started = false;
    const waiting: ChatModel = {
      stream: (_request, { signal }) =>
        new Promise((_, reject) => {
          started = true;
          signal.addEventListener("abort", () =>
            reject(new Anthropic.APIUserAbortError()),
          );
        }),
    };
    const pending = run(many(1), waiting);
    // Keeps an early rejection handled until it is awaited below.
    pending.catch(() => {});
    for (let i = 0; i < 50 && !started; i += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    await vi.advanceTimersByTimeAsync(TURN_DEADLINE_MS);
    const result = await pending;
    expect(statuses(result)).toEqual(["failed"]);
    expect(result.cases[0].apiError).toBeNull();
    expect(result.cases[0].turns[0].recorded?.outcome).toBe("fallback");
  });
});

it("reports each finished case once, in order", async () => {
  const done: string[] = [];
  await run(many(3), [says(ANSWER), breaks(401)], {
    onCaseDone: (result) => done.push(`${result.id} ${result.status}`),
  });
  expect(done).toEqual(["case-1 passed", "case-2 error"]);
});

describe("the judge (US-19b1)", () => {
  const POLITE = "Is it polite?";
  const JUDGED: TurnExpectation = {
    ...GREETS,
    judge: {
      reference: "A greeting.",
      questions: [{ question: POLITE, expected: "yes" }],
    },
  };
  const answers = (answer: string, usage = {}) =>
    says(
      JSON.stringify({
        answers: [{ question: 1, reason: "It is so.", answer }],
      }),
      usage,
    );
  const judged = (count: number) =>
    Array.from({ length: count }, (_, i) => evalCase(`case-${i + 1}`, JUDGED));
  const judgeRequests = (model: ReturnType<typeof createStubModel>) =>
    model.requests.filter((request) => request.output_config?.format);
  const checksOf = (result: { cases: CaseResult[] }) =>
    result.cases[0].turns[0].checks.filter((c) => c.kind === "judge");

  it("a right answer passes the case and is in its checks", async () => {
    const result = await run(judged(1), [says(ANSWER), answers("yes")]);
    expect(statuses(result)).toEqual(["passed"]);
    expect(checksOf(result)).toEqual([
      {
        kind: "judge",
        passed: true,
        expected: `${POLITE} → yes`,
        received: "yes: It is so.",
      },
    ]);
  });

  it("a wrong answer fails the case under its own kind", async () => {
    const result = await run(judged(2), [
      says(ANSWER),
      answers("no"),
      says(ANSWER),
      answers("yes"),
    ]);
    expect(statuses(result)).toEqual(["failed", "passed"]);
    expect(
      result.cases[0].turns[0].checks.filter((c) => !c.passed),
    ).toMatchObject([{ kind: "judge", received: "no: It is so." }]);
  });

  it("only turns with questions are judged, with the turns before them", async () => {
    const model = createStubModel([
      says("Good evening, first."),
      says("Good evening, second."),
      answers("yes"),
    ]);
    const result = await run([evalCase("one", GREETS, JUDGED)], model);
    expect(statuses(result)).toEqual(["passed"]);
    expect(judgeRequests(model)).toHaveLength(1);
    const data = JSON.parse(
      judgeRequests(model)[0].messages[0].content as string,
    );
    expect(data.conversation).toEqual([
      {
        visitor: "one question 1",
        assistant: "Good evening, first.",
        notice: null,
      },
      { visitor: "one question 2" },
    ]);
    expect(data.reply).toBe("Good evening, second.");
  });

  it("judges a turn that failed a code check", async () => {
    const result = await run(judged(1), [says("Goodbye."), answers("yes")]);
    expect(statuses(result)).toEqual(["failed"]);
    expect(checksOf(result)).toHaveLength(1);
  });

  it.each([
    ["an agent API error", breaks(429), "error"],
    ["a fallback", refuses, "failed"],
    ["a bug", { error: new TypeError("a bug") } as StubStep, "failed"],
  ])("%s never reaches the judge", async (_name, step, status) => {
    const model = createStubModel([step, answers("yes")]);
    const result = await run(judged(1), model);
    expect(statuses(result)).toEqual([status]);
    expect(judgeRequests(model)).toEqual([]);
    expect(checksOf(result)).toEqual([]);
  });

  it("an unusable answer is asked for once more, then the case is an error", async () => {
    const recovered = await run(judged(1), [
      says(ANSWER),
      says("Yes."),
      answers("yes"),
    ]);
    expect(statuses(recovered)).toEqual(["passed"]);

    const broken = await run(judged(1), [
      says(ANSWER),
      says("Yes."),
      says("Yes."),
    ]);
    expect(statuses(broken)).toEqual(["error"]);
    expect(broken.cases[0].apiError).toEqual({
      name: "UnusableJudgeAnswer",
      status: null,
      source: "judge",
    });
    expect(exitCode(broken)).toBe(1);
  });

  it("a judge error skips the remaining turns", async () => {
    const model = createStubModel([says(ANSWER), breaks(429), says(ANSWER)]);
    const result = await run([evalCase("one", JUDGED, GREETS)], model);
    expect(statuses(result)).toEqual(["error"]);
    expect(model.requests).toHaveLength(2);
    expect(result.cases[0].turns[1].recorded).toBeNull();
  });

  it("a repeating judge error stops the run", async () => {
    const result = await run(judged(3), [says(ANSWER), breaks(401)]);
    expect(statuses(result)).toEqual(["error", "not_run", "not_run"]);
    expect(result.stop).toEqual({
      kind: "repeating_error",
      error: { name: "AuthenticationError", status: 401, source: "judge" },
    });
  });

  it("agent and judge errors in a row stop the run together", async () => {
    const result = await run(judged(4), [
      says(ANSWER),
      breaks(429),
      breaks(500),
      says(ANSWER),
      says("Yes."),
      says("Yes."),
    ]);
    expect(statuses(result)).toEqual(["error", "error", "error", "not_run"]);
    expect(result.stop).toMatchObject({ kind: "errors_in_a_row", count: 3 });
  });

  it("counts the judge in the total and shows its share", async () => {
    const result = await run(judged(1), [
      says(ANSWER, { input_tokens: 1000, output_tokens: 100 }),
      says("Yes.", { output_tokens: 10 }),
      answers("yes", { input_tokens: 2000, output_tokens: 90 }),
    ]);
    // Agent 150 micros; judge 2,000 × 100 + 100 × 500 nanos = 250 micros.
    const total = {
      requests: 3,
      costMicros: 400,
      usage: { inputTokens: 3000, outputTokens: 200 },
      judge: {
        requests: 2,
        costMicros: 250,
        usage: { inputTokens: 2000, outputTokens: 100 },
      },
    };
    expect(result).toMatchObject(total);
    expect(result.cases[0]).toMatchObject(total);
  });

  it("the judge's cost can reach the cap", async () => {
    const result = await run(
      judged(2),
      [says(ANSWER), answers("yes", { output_tokens: 20_000 })],
      { maxCostUsd: 0.01 },
    );
    expect(statuses(result)).toEqual(["passed", "not_run"]);
    expect(result.stop).toEqual({ kind: "cost_cap" });
  });
});

describe("the question language (US-19b2)", () => {
  it("reaches the turn result", async () => {
    const one = evalCase("one", GREETS, GREETS);
    const result = await run(
      [{ ...one, turns: [{ ...one.turns[0], language: "uk" }, one.turns[1]] }],
      [says(ANSWER), says(ANSWER)],
    );
    expect(result.cases[0].turns.map((t) => t.language)).toEqual([
      "uk",
      undefined,
    ]);
  });
});

describe("the agent's effort (US-19c)", () => {
  const JUDGED: TurnExpectation = {
    judge: {
      reference: "A greeting.",
      questions: [{ question: "Is it polite?", expected: "yes" }],
    },
  };
  const verdict = says(
    JSON.stringify({
      answers: [{ question: 1, reason: "It is so.", answer: "yes" }],
    }),
  );
  const efforts = (model: ReturnType<typeof createStubModel>) =>
    model.requests.map(({ output_config }) => [
      output_config?.format ? "judge" : "agent",
      output_config?.effort,
    ]);

  it("reaches every agent request of every turn", async () => {
    const model = createStubModel([
      uses("lookup", { word: "tea" }),
      says(ANSWER),
      says(ANSWER),
    ]);
    const result = await run([evalCase("one", GREETS, GREETS)], model, {
      effort: "medium",
    });
    expect(statuses(result)).toEqual(["passed"]);
    expect(efforts(model)).toEqual(Array(3).fill(["agent", "medium"]));
  });

  it("does not change the judge's effort", async () => {
    const model = createStubModel([says(ANSWER), verdict]);
    const result = await run([evalCase("one", JUDGED)], model, {
      effort: "low",
    });
    expect(statuses(result)).toEqual(["passed"]);
    expect(JUDGE_EFFORT).toBe("medium");
    expect(efforts(model)).toEqual([
      ["agent", "low"],
      ["judge", JUDGE_EFFORT],
    ]);
  });
});
