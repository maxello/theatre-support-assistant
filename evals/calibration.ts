// The calibration of the judge (US-19b1): labelled replies through the same
// code path as a judged turn, without the agent or the database.

import type { ChatModel } from "@/agent/model/types";
import type { AgentUsage } from "@/agent/run-agent";
import { recordApiErrors, type ApiErrorRecord } from "./api-errors";
import type { CalibrationLabel, CalibrationReply } from "./calibration-set";
import type { YesNo } from "./case-schema";
import { judgeTurn } from "./judge";
import { spend, stopReason, type Spend, type StopReason } from "./runner";

export interface LabelledAnswer extends CalibrationLabel {
  answer: YesNo;
  reason: string;
}

export interface ReplyResult {
  id: string;
  status: "agreed" | "disagreed" | "error" | "not_run";
  reply: string;
  answers: LabelledAnswer[];
  error: ApiErrorRecord | null;
}

export interface Disagreement extends LabelledAnswer {
  id: string;
}

export interface CalibrationResult {
  replies: ReplyResult[];
  // The label is a rule break and the judge let it pass.
  missedBreaks: Disagreement[];
  // The label passes and the judge did not.
  falseAlarms: Disagreement[];
  stop: StopReason | null;
  judge: Spend;
  durationMs: number;
}

export interface CalibrationOptions {
  replies: readonly CalibrationReply[];
  model: ChatModel;
  maxCostUsd: number;
  onReplyDone?: (result: ReplyResult) => void;
}

export async function runCalibration({
  replies,
  model,
  maxCostUsd,
  onReplyDone,
}: CalibrationOptions): Promise<CalibrationResult> {
  const started = performance.now();
  const recording = recordApiErrors(model);
  const calls: AgentUsage[] = [];
  const results: ReplyResult[] = [];
  let stop: StopReason | null = null;
  let errorsInARow = 0;
  let lastError: ApiErrorRecord | null = null;

  for (const { id, history, turn, reference, labels } of replies) {
    const base = { id, reply: turn.text, answers: [], error: null };
    // Before each reply, as before each case.
    stop ??= stopReason(lastError, errorsInARow, calls, maxCostUsd);
    if (stop) {
      results.push({ ...base, status: "not_run" });
      continue;
    }
    const questions = labels.map(({ question, passing }) => ({
      question,
      expected: passing,
    }));
    const verdict = await judgeTurn(
      recording,
      { history, turn, expectation: { reference, questions } },
      calls,
    );
    lastError = verdict.error;
    errorsInARow = lastError ? errorsInARow + 1 : 0;
    const answers = (verdict.answers ?? []).map(
      ({ answer, reason }, index): LabelledAnswer => ({
        ...labels[index],
        answer,
        reason,
      }),
    );
    const result: ReplyResult = {
      ...base,
      status: lastError
        ? "error"
        : answers.every(({ answer, label }) => answer === label)
          ? "agreed"
          : "disagreed",
      answers,
      error: lastError,
    };
    results.push(result);
    onReplyDone?.(result);
  }

  const disagreements = results.flatMap(({ id, answers }) =>
    answers
      .filter(({ answer, label }) => answer !== label)
      .map((answer): Disagreement => ({ id, ...answer })),
  );
  return {
    replies: results,
    missedBreaks: disagreements.filter((d) => d.label !== d.passing),
    falseAlarms: disagreements.filter((d) => d.label === d.passing),
    stop,
    judge: spend(calls),
    durationMs: Math.round(performance.now() - started),
  };
}

// 0 only when the judge agreed with every label.
export const calibrationExitCode = ({
  replies,
  missedBreaks,
  falseAlarms,
}: CalibrationResult): 0 | 1 =>
  missedBreaks.length === 0 &&
  falseAlarms.length === 0 &&
  replies.every(({ status }) => status === "agreed")
    ? 0
    : 1;
