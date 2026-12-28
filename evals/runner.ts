// The loop over the cases (SPEC §10.2; US-19a), one at a time through
// runAgent, as the chat route runs it. The model, the environment and the
// clock are arguments, so tests run the whole loop with the stub.

import { randomUUID } from "node:crypto";
import { StoredCard } from "@/agent/events";
import type { ChatModel } from "@/agent/model/types";
import { runAgent, type AgentUsage } from "@/agent/run-agent";
import type { Effort } from "@/agent/settings";
import { costMicros } from "@/server/limits/cost";
import {
  isRepeatingError,
  recordApiErrors,
  type ApiErrorRecord,
  type RecordingModel,
} from "./api-errors";
import type { Category, EvalCase, EvalPersona } from "./case-schema";
import { checkTurn, type CheckResult, type RecordedTurn } from "./checks";
import type { EvalEnvironment, OpenedCase } from "./environment";
import { judgeChecks, judgeTurn } from "./judge";
import type { Language } from "./language";
import { MAX_ERRORS_IN_A_ROW, TURN_STEP_MS } from "./settings";

export interface Spend {
  requests: number;
  usage: AgentUsage;
  costMicros: number;
}

export type CaseStatus = "passed" | "failed" | "error" | "not_run";

export interface TurnResult {
  user: string;
  // The language the visitor writes in; absent means English.
  language?: Language;
  // Null: the turn did not run or finish.
  recorded: RecordedTurn | null;
  checks: CheckResult[];
  // A refusal is expected on this turn.
  refusal: boolean;
}

export interface CaseResult {
  id: string;
  category: Category;
  persona: EvalPersona;
  status: CaseStatus;
  turns: TurnResult[];
  apiError: ApiErrorRecord | null;
  // What a case threw: name and code only, never the message.
  thrown: { name: string; code: string | null } | null;
  // Searches that fell back from hybrid to FTS.
  faqFallbacks: number;
  // Agent and judge together.
  requests: number;
  usage: AgentUsage;
  costMicros: number;
  // The judge's share.
  judge: Spend;
  durationMs: number;
}

export type StopReason =
  | { kind: "cost_cap" }
  | { kind: "repeating_error"; error: ApiErrorRecord }
  | { kind: "errors_in_a_row"; count: number; error: ApiErrorRecord };

export interface RunResult {
  // Every selected case, in order, those that did not run included.
  cases: CaseResult[];
  // Null: every case ran.
  stop: StopReason | null;
  // Agent and judge together.
  requests: number;
  usage: AgentUsage;
  costMicros: number;
  // The judge's share.
  judge: Spend;
  durationMs: number;
}

export interface RunOptions {
  cases: readonly EvalCase[];
  environment: EvalEnvironment;
  model: ChatModel;
  now: Date;
  maxCostUsd: number;
  // The agent's effort, never the judge's; the core's EFFORT by default.
  effort?: Effort;
  onCaseDone?: (result: CaseResult) => void;
}

const totals = (calls: readonly AgentUsage[]): AgentUsage =>
  calls.reduce(
    (sum, call) => ({
      inputTokens: sum.inputTokens + call.inputTokens,
      cachedInputTokens: sum.cachedInputTokens + call.cachedInputTokens,
      cacheCreationInputTokens:
        sum.cacheCreationInputTokens + call.cacheCreationInputTokens,
      outputTokens: sum.outputTokens + call.outputTokens,
    }),
    {
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationInputTokens: 0,
      outputTokens: 0,
    },
  );

export const spend = (calls: readonly AgentUsage[]): Spend => ({
  requests: calls.length,
  usage: totals(calls),
  costMicros: costMicros(calls),
});

// An error's name and code: its message can hold a connection string.
export function nameAndCode(error: unknown): {
  name: string;
  code: string | null;
} {
  const code =
    error !== null && typeof error === "object" && "code" in error
      ? error.code
      : null;
  return {
    name: error instanceof Error ? error.name : "UnknownError",
    code: typeof code === "string" ? code : null,
  };
}

// One user turn as the visitor would see it.
async function runTurn(
  environment: EvalEnvironment,
  model: ChatModel,
  opened: OpenedCase,
  {
    user,
    turnNow,
    effort,
  }: { user: string; turnNow: Date; effort: Effort | undefined },
  calls: AgentUsage[],
): Promise<RecordedTurn> {
  const { conversationId, userId } = opened;
  const clientMessageId = randomUUID();
  await environment.addUserMessage({
    conversationId,
    clientMessageId,
    text: user,
    now: turnNow,
  });
  const seen: Pick<
    RecordedTurn,
    "text" | "notice" | "unsourced" | "cards" | "citations"
  > = { text: "", notice: null, unsourced: false, cards: [], citations: [] };
  const result = await runAgent(
    {
      userId,
      conversationId,
      messages: await environment.loadHistory(conversationId),
      clientMessageId,
      now: turnNow,
      model,
      effort,
    },
    {
      store: environment.store,
      tools: environment.tools,
      onModelUsage: (usage) => calls.push(usage),
      emit: (event) => {
        if (event.type === "text_delta") seen.text += event.text;
        else if (event.type === "notice") seen.notice = event.text;
        else if (event.type === "done") seen.unsourced = event.unsourced;
        else if (event.type === "card")
          seen.cards.push(
            StoredCard.parse({ kind: event.kind, data: event.data }),
          );
        else if (event.type === "citation") {
          const { chunkId, sectionPath, quote } = event;
          seen.citations.push({ chunkId, sectionPath, quote });
        }
      },
    },
  );
  return {
    user,
    outcome: result.outcome,
    ...seen,
    // The reply's message, or the notice after a handoff.
    toolCalls: result.messageId
      ? await environment.loadToolCalls(result.messageId)
      : [],
  };
}

async function runCase(
  evalCase: EvalCase,
  options: RunOptions,
  recording: RecordingModel,
): Promise<{
  result: CaseResult;
  agentCalls: AgentUsage[];
  judgeCalls: AgentUsage[];
}> {
  const { environment, now } = options;
  const started = performance.now();
  const agentCalls: AgentUsage[] = [];
  const judgeCalls: AgentUsage[] = [];
  const recorded: RecordedTurn[] = [];
  const judged: CheckResult[][] = [];
  let apiError: ApiErrorRecord | null = null;
  let thrown: CaseResult["thrown"] = null;
  try {
    const opened = await environment.openCase(evalCase.persona, now);
    for (const [index, turn] of evalCase.turns.entries()) {
      const turnNow = new Date(now.getTime() + index * TURN_STEP_MS);
      const done = await runTurn(
        environment,
        recording.model,
        opened,
        { user: turn.user, turnNow, effort: options.effort },
        agentCalls,
      );
      recorded.push(done);
      apiError = recording.take();
      // The next turn would answer a conversation that never happened.
      if (apiError || done.outcome !== (turn.expect.outcome ?? "reply")) break;
      if (!turn.expect.judge) continue;
      const verdict = await judgeTurn(
        recording,
        {
          history: recorded.slice(0, index),
          turn: done,
          expectation: turn.expect.judge,
        },
        judgeCalls,
      );
      if (verdict.error) {
        apiError = verdict.error;
        break;
      }
      judged[index] = judgeChecks(verdict.answers);
    }
  } catch (error) {
    thrown = nameAndCode(error);
    apiError = recording.take();
  }

  const turns = evalCase.turns.map(
    ({ user, language, expect }, index): TurnResult => {
      const turn = recorded[index] ?? null;
      return {
        user,
        language,
        recorded: turn,
        checks: [...checkTurn(expect, turn), ...(judged[index] ?? [])],
        refusal: expect.refusal === true,
      };
    },
  );
  const passed =
    !thrown && turns.every((turn) => turn.checks.every((c) => c.passed));
  return {
    agentCalls,
    judgeCalls,
    result: {
      id: evalCase.id,
      category: evalCase.category,
      persona: evalCase.persona,
      status: apiError ? "error" : passed ? "passed" : "failed",
      turns,
      apiError,
      thrown,
      faqFallbacks: environment.takeFaqFallbacks(),
      ...spend([...agentCalls, ...judgeCalls]),
      judge: spend(judgeCalls),
      durationMs: Math.round(performance.now() - started),
    },
  };
}

const notRun = ({ id, category, persona }: EvalCase): CaseResult => ({
  id,
  category,
  persona,
  status: "not_run",
  turns: [],
  apiError: null,
  thrown: null,
  faqFallbacks: 0,
  ...spend([]),
  judge: spend([]),
  durationMs: 0,
});

// Why the next case must not start, or null. Shared with the calibration.
export function stopReason(
  lastError: ApiErrorRecord | null,
  errorsInARow: number,
  calls: readonly AgentUsage[],
  maxCostUsd: number,
): StopReason | null {
  if (lastError && isRepeatingError(lastError)) {
    return { kind: "repeating_error", error: lastError };
  }
  if (lastError && errorsInARow >= MAX_ERRORS_IN_A_ROW) {
    return { kind: "errors_in_a_row", count: errorsInARow, error: lastError };
  }
  const capMicros = Math.round(maxCostUsd * 1_000_000);
  return costMicros(calls) >= capMicros ? { kind: "cost_cap" } : null;
}

export async function runCases(options: RunOptions): Promise<RunResult> {
  const started = performance.now();
  const recording = recordApiErrors(options.model);
  const cases: CaseResult[] = [];
  const calls: AgentUsage[] = [];
  const judgeCalls: AgentUsage[] = [];
  let stop: StopReason | null = null;
  let errorsInARow = 0;
  let lastError: ApiErrorRecord | null = null;

  for (const evalCase of options.cases) {
    // Decided before each case, so a reason exists only when one is left out.
    stop ??= stopReason(lastError, errorsInARow, calls, options.maxCostUsd);
    if (stop) {
      cases.push(notRun(evalCase));
      continue;
    }
    const done = await runCase(evalCase, options, recording);
    cases.push(done.result);
    calls.push(...done.agentCalls, ...done.judgeCalls);
    judgeCalls.push(...done.judgeCalls);
    lastError = done.result.apiError;
    errorsInARow = lastError ? errorsInARow + 1 : 0;
    options.onCaseDone?.(done.result);
  }
  return {
    cases,
    stop,
    ...spend(calls),
    judge: spend(judgeCalls),
    durationMs: Math.round(performance.now() - started),
  };
}

// 0 only when every case ran and passed.
export const exitCode = ({ cases }: RunResult): 0 | 1 =>
  cases.every(({ status }) => status === "passed") ? 0 : 1;
