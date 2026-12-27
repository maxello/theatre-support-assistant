// The Markdown and JSON report of a calibration (US-19b1).

import type {
  CalibrationResult,
  Disagreement,
  ReplyResult,
} from "./calibration";
import {
  apiErrorText,
  cell,
  commitLine,
  seconds,
  stopText,
  table,
  usd,
  type ReportMeta,
} from "./report";

export type CalibrationMeta = Pick<
  ReportMeta,
  "startedAt" | "commit" | "dirty" | "model" | "effort" | "maxCostUsd"
>;

const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

const headline = ({
  replies,
  missedBreaks,
  falseAlarms,
}: CalibrationResult): string => {
  const of = (status: ReplyResult["status"]) =>
    replies.filter((reply) => reply.status === status).length;
  return [
    `${of("agreed")} of ${replies.length} labelled replies judged right`,
    plural(missedBreaks.length, "missed rule break"),
    plural(falseAlarms.length, "false alarm"),
    `${of("error")} error`,
    `${of("not_run")} not run`,
  ].join(", ");
};

// For the terminal: one line, then every disagreement.
export const summariseCalibration = (result: CalibrationResult): string => {
  const lines = (title: string, found: readonly Disagreement[]) =>
    found.map(
      ({ id, question, label, answer, reason }) =>
        `${title}, ${id}: ${question} Label ${label}, judge ${answer}: ${reason}`,
    );
  return [
    headline(result),
    ...lines("Missed rule break", result.missedBreaks),
    ...lines("False alarm", result.falseAlarms),
  ].join("\n");
};

const RESULT: Record<ReplyResult["status"], string> = {
  agreed: "✅ agreed",
  disagreed: "❌ disagreed",
  error: "⚠️ error",
  not_run: "not run",
};

export function renderCalibrationMarkdown(
  meta: CalibrationMeta,
  result: CalibrationResult,
): string {
  const { replies, stop, judge } = result;
  const section = (title: string, found: readonly Disagreement[]) => [
    `## ${title}`,
    "",
    ...(found.length === 0
      ? ["None."]
      : table(
          ["Reply", "Question", "Label", "Judge", "Reason", "Text"],
          found.map(({ id, question, label, answer, reason }) => [
            id,
            cell(question),
            label,
            answer,
            cell(reason),
            cell(replies.find((reply) => reply.id === id)?.reply ?? ""),
          ]),
        )),
    "",
  ];
  const lines = [
    `# Judge calibration, ${meta.startedAt.toISOString()}`,
    "",
    `**${headline(result)}**`,
    "",
    ...(stop
      ? [`**Partial run:** ${stopText(stop, meta.maxCostUsd, "replies")}.`, ""]
      : []),
    commitLine(meta),
    `- Judge: ${meta.model}, effort ${meta.effort}; the same model as the agent, so it can share the agent's mistakes`,
    `- Cost: ${usd(judge.costMicros)}, ${judge.requests} requests, ${seconds(result.durationMs)}`,
    "",
    ...section("Missed rule breaks", result.missedBreaks),
    ...section("False alarms", result.falseAlarms),
    "## Replies",
    "",
    ...table(
      ["Reply", "Result", "Notes"],
      replies.map(({ id, status, error }) => [
        id,
        RESULT[status],
        error ? cell(apiErrorText(error)) : "",
      ]),
    ),
    "",
  ];
  return `${lines.join("\n").trimEnd()}\n`;
}

export const renderCalibrationJson = (
  meta: CalibrationMeta,
  result: CalibrationResult,
): string => `${JSON.stringify({ ...meta, ...result }, null, 2)}\n`;
