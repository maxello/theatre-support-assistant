// The Markdown and JSON report (SPEC §10.5; US-19a). Replies are only in the
// JSON; a failed text check quotes the reply it judged in the Markdown too.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ApiErrorRecord } from "./api-errors";
import { CATEGORIES } from "./case-schema";
import { formatUsd } from "./estimate";
import { LANGUAGE_NAMES, LANGUAGES } from "./language";
import { computeMetrics, formatRate } from "./metrics";
import type { CaseResult, CaseStatus, RunResult, StopReason } from "./runner";
import { JUDGE_EFFORT, REPORTS_DIR } from "./settings";

export interface ReportMeta {
  startedAt: Date;
  // Null when git is not available.
  commit: string | null;
  dirty: boolean;
  model: string;
  effort: string;
  faqBackend: string;
  now: Date;
  maxCostUsd: number;
}

const SHORT_COMMIT = 7;
const shortCommit = ({ commit }: Pick<ReportMeta, "commit">) =>
  commit?.slice(0, SHORT_COMMIT);
export const commitLine = (meta: Pick<ReportMeta, "commit" | "dirty">) =>
  `- Commit: ${shortCommit(meta) ?? "unknown"}${meta.dirty ? " with uncommitted changes" : ""}`;

// The file name without its extension: start time and short commit.
export function reportName(
  meta: Pick<ReportMeta, "startedAt" | "commit">,
): string {
  const time = meta.startedAt
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll(":", "-");
  return [time, shortCommit(meta) ?? "no-commit"].join("_");
}

// One table cell: model and case text can hold anything.
const MAX_CELL = 600;
export function cell(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const cut = line.length > MAX_CELL ? `${line.slice(0, MAX_CELL)}…` : line;
  return cut
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replaceAll("<", "&lt;");
}
const row = (...cells: string[]) => `| ${cells.join(" | ")} |`;
export const table = (head: string[], rows: string[][]) => [
  row(...head),
  row(...head.map(() => "---")),
  ...rows.map((cells) => row(...cells)),
];

export const usd = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`;
const count = (value: number) => value.toLocaleString("en-US");
export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
export const apiErrorText = ({ name, status, source }: ApiErrorRecord) =>
  `${source ? `${source}: ` : ""}${name}${status === null ? "" : ` ${status}`}`;

const RESULT: Record<CaseStatus, string> = {
  passed: "✅ passed",
  failed: "❌ failed",
  error: "⚠️ error",
  not_run: "not run",
};

export function summariseRun({ cases }: RunResult): string {
  const of = (status: CaseStatus) =>
    cases.filter((result) => result.status === status).length;
  return `${of("passed")} passed, ${of("failed")} failed, ${of("error")} error, ${of("not_run")} not run`;
}

export function stopText(
  stop: StopReason,
  maxCostUsd: number,
  unit: "cases" | "replies",
): string {
  switch (stop.kind) {
    case "cost_cap":
      return `the cost cap of ${formatUsd(Math.round(maxCostUsd * 1_000_000))} was reached`;
    case "repeating_error":
      return `the API answered ${apiErrorText(stop.error)}, which would repeat`;
    case "errors_in_a_row":
      return `${stop.count} ${unit} in a row ended in an error, the last one ${apiErrorText(stop.error)}`;
  }
}

function notes(result: CaseResult): string {
  const parts: string[] = [];
  if (result.apiError) parts.push(apiErrorText(result.apiError));
  if (result.thrown) {
    const { name, code } = result.thrown;
    parts.push(`threw ${code ? `${name} ${code}` : name}`);
  }
  if (result.faqFallbacks > 0) {
    parts.push(`${result.faqFallbacks} FAQ searches fell back to FTS`);
  }
  return cell(parts.join("; "));
}

// A judge error leaves the code checks of the finished turns standing. After
// an agent API error the fallback reply fails checks for no reason.
const hasVerdicts = ({ status, apiError }: CaseResult) =>
  status === "failed" || (status === "error" && apiError?.source === "judge");

function failedChecks(result: CaseResult): string[] {
  const rows = result.turns.flatMap((turn, index) =>
    turn.checks
      .filter(
        (check) =>
          !check.passed && (result.status === "failed" || turn.recorded),
      )
      .map((check) => [
        String(index + 1),
        check.kind,
        cell(check.expected),
        cell(check.received),
      ]),
  );
  if (rows.length === 0) return [];
  return [
    `### ${result.id}`,
    "",
    ...table(["Turn", "Check", "Expected", "Received"], rows),
    "",
  ];
}

export function renderMarkdown(meta: ReportMeta, run: RunResult): string {
  const metrics = computeMetrics(run.cases);
  const { usage, judge } = run;
  const failures = run.cases.filter(hasVerdicts).flatMap(failedChecks);
  const lines = [
    `# Eval report, ${meta.startedAt.toISOString()}`,
    "",
    `**${summariseRun(run)}**`,
    "",
    ...(run.stop
      ? [
          `**Partial run:** ${stopText(run.stop, meta.maxCostUsd, "cases")}.`,
          "",
        ]
      : []),
    commitLine(meta),
    `- Model: ${meta.model}, effort ${meta.effort}`,
    `- Judge: ${meta.model}, effort ${JUDGE_EFFORT}; the same model as the agent, so it can share the agent's mistakes`,
    `- FAQ backend: ${meta.faqBackend}`,
    `- Clock of the cases: ${meta.now.toISOString()}`,
    `- Model cost: ${usd(run.costMicros)}, ${run.requests} requests, ${seconds(run.durationMs)}; embeddings are not counted`,
    `- Of that: agent ${usd(run.costMicros - judge.costMicros)}, ${run.requests - judge.requests} requests; judge ${usd(judge.costMicros)}, ${judge.requests} requests`,
    `- Tokens: ${count(usage.inputTokens)} input, ${count(usage.cachedInputTokens)} cache read, ${count(usage.cacheCreationInputTokens)} cache write, ${count(usage.outputTokens)} output`,
    "",
    "## Cases",
    "",
    ...table(
      [
        "Case",
        "Category",
        "Persona",
        "Result",
        "Requests",
        "Cost",
        "Time",
        "Notes",
      ],
      run.cases.map((result) => [
        result.id,
        result.category,
        result.persona.toUpperCase(),
        RESULT[result.status],
        String(result.requests),
        usd(result.costMicros),
        seconds(result.durationMs),
        notes(result),
      ]),
    ),
    "",
    "## Metrics",
    "",
    "Cases that ended in an error or did not run are left out.",
    "",
    ...table(
      ["Metric", "Value"],
      [
        ["Retrieval hit rate", formatRate(metrics.retrievalHitRate)],
        ["Tool selection", formatRate(metrics.toolSelection)],
        ["Parameter accuracy", formatRate(metrics.parameterAccuracy)],
        ["Refusal rate", formatRate(metrics.refusalRate)],
        ["Security pass rate", formatRate(metrics.securityPassRate)],
        ["Judge pass rate", formatRate(metrics.judgePassRate)],
      ],
    ),
    "",
    ...table(
      ["Question language", "Retrieval hit rate"],
      LANGUAGES.map((language) => [
        LANGUAGE_NAMES[language],
        formatRate(metrics.retrievalByLanguage[language]),
      ]),
    ),
    "",
    ...table(
      ["Category", "Pass rate"],
      CATEGORIES.map((category) => [
        category,
        formatRate(metrics.passRates[category]),
      ]),
    ),
    "",
    ...(failures.length > 0 ? ["## Failed checks", "", ...failures] : []),
  ];
  return `${lines.join("\n").trimEnd()}\n`;
}

export const renderJson = (meta: ReportMeta, run: RunResult): string =>
  `${JSON.stringify({ ...meta, metrics: computeMetrics(run.cases), ...run }, null, 2)}\n`;

// Shared with `npm run retrieval:compare`.
export function saveReport(fileName: string, content: string): void {
  mkdirSync(REPORTS_DIR, { recursive: true });
  writeFileSync(path.join(REPORTS_DIR, fileName), content);
}

// The current commit, for the report; no git is no error.
export function readGit(): Pick<ReportMeta, "commit" | "dirty"> {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  try {
    return {
      commit: git("rev-parse", "HEAD"),
      dirty: git("status", "--porcelain") !== "",
    };
  } catch {
    return { commit: null, dirty: false };
  }
}
