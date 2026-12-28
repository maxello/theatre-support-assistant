// The order of an eval run (US-19a): arguments, env and guard, cases,
// confirmation, database preparation, ids, cases one by one, report. Nothing
// before the confirmation connects or costs money. evals/run.ts wires the
// real parts; tests inject their own.

import { EFFORT, MODEL_ID, type Effort } from "@/agent/settings";
import { KbChecksError } from "@/db/kb/checks";
import { KbFormatError } from "@/db/kb/chunk";
import { EmbedderOutputError } from "@/server/embeddings/embedder";
import { OpenAiEmbedderError } from "@/server/embeddings/openai";
import { FaqBackendConfigError } from "@/server/faq-backend";
import { KbReindexError, ReindexCheckError } from "@/server/kb-reindex";
import { CliArgsError } from "../scripts/cli-args";
import { parseEvalArgs, selectCases } from "./args";
import {
  EvalCaseError,
  parseCases,
  resolveTokens,
  type EvalCase,
  type SeededIds,
} from "./case-schema";
import {
  calibrationExitCode,
  type CalibrationResult,
  type ReplyResult,
} from "./calibration";
import {
  renderCalibrationJson,
  renderCalibrationMarkdown,
  summariseCalibration,
} from "./calibration-report";
import { CALIBRATION_SET } from "./calibration-set";
import { NoTerminalError } from "./confirm";
import { EvalsEnvError } from "./env";
import {
  estimateJudge,
  estimateRun,
  formatCalibrationEstimate,
  formatEstimate,
} from "./estimate";
import { MigrationError } from "./prepare";
import {
  renderJson,
  renderMarkdown,
  reportName,
  summariseRun,
  type ReportMeta,
} from "./report";
import {
  exitCode,
  nameAndCode,
  type CaseResult,
  type RunResult,
} from "./runner";
import { EVAL_NOW, JUDGE_EFFORT, REPORTS_DIR } from "./settings";

export interface MainDeps {
  // The whole case set, tokens unresolved. No I/O beyond the repo's files.
  buildCases(): EvalCase[];
  // Loads the evals env file, guards it and checks the FAQ backend.
  loadEnv(): { faqBackend: "fts" | "hybrid" };
  // Characters for the estimate; embeddingChars is null with FTS.
  promptSizes(faqBackend: "fts" | "hybrid"): {
    prefixChars: number;
    embeddingChars: number | null;
  };
  confirm(message: string): Promise<boolean>;
  // The first step that touches the database or a paid API.
  prepare(now: Date): Promise<void>;
  loadIds(): Promise<SeededIds>;
  runCases(options: {
    cases: EvalCase[];
    now: Date;
    maxCostUsd: number;
    effort: Effort;
    onCaseDone: (result: CaseResult) => void;
  }): Promise<RunResult>;
  // The judge alone, on the labelled replies: no agent, no database.
  calibrate(options: {
    maxCostUsd: number;
    onReplyDone: (result: ReplyResult) => void;
  }): Promise<CalibrationResult>;
  git(): { commit: string | null; dirty: boolean };
  // The real time, for the report's name only.
  clock(): Date;
  writeReport(fileName: string, content: string): Promise<void>;
  print(line: string): void;
}

// Errors whose message is ours and holds no secret.
const SAFE_ERRORS = [
  CliArgsError,
  EvalCaseError,
  EvalsEnvError,
  FaqBackendConfigError,
  NoTerminalError,
  MigrationError,
  KbFormatError,
  KbChecksError,
  KbReindexError,
  ReindexCheckError,
  EmbedderOutputError,
  OpenAiEmbedderError,
];

function describeError(error: unknown): string {
  if (SAFE_ERRORS.some((known) => error instanceof known)) {
    return (error as Error).message;
  }
  const { name, code } = nameAndCode(error);
  return code ? `${name} ${code}` : name;
}

const confirmed = async (deps: MainDeps, question: string) => {
  if (await deps.confirm(`${question}\nType "yes" to start:`)) return true;
  deps.print("Cancelled: nothing was run.");
  return false;
};

async function writeReports(
  deps: MainDeps,
  name: string,
  { json, markdown }: { json: string; markdown: string },
): Promise<void> {
  await deps.writeReport(`${name}.json`, json);
  await deps.writeReport(`${name}.md`, markdown);
  deps.print(`Report: ${REPORTS_DIR}/${name}.md`);
}

// The judge alone, on the labelled replies (US-19b1).
async function calibrate(maxCostUsd: number, deps: MainDeps): Promise<0 | 1> {
  const replies = CALIBRATION_SET.length;
  const question = formatCalibrationEstimate(estimateJudge(replies), {
    replies,
    maxCostUsd,
    model: MODEL_ID,
  });
  if (!(await confirmed(deps, question))) return 1;

  const meta = {
    startedAt: deps.clock(),
    ...deps.git(),
    model: MODEL_ID,
    effort: JUDGE_EFFORT,
    maxCostUsd,
  };
  const result = await deps.calibrate({
    maxCostUsd,
    onReplyDone: ({ id, status }) => deps.print(`${id}: ${status}`),
  });
  deps.print(summariseCalibration(result));
  await writeReports(deps, `${reportName(meta)}_calibration`, {
    json: renderCalibrationJson(meta, result),
    markdown: renderCalibrationMarkdown(meta, result),
  });
  return calibrationExitCode(result);
}

async function run(argv: readonly string[], deps: MainDeps): Promise<0 | 1> {
  const args = parseEvalArgs(argv);
  const { faqBackend } = deps.loadEnv();
  if (args.calibrateJudge) return calibrate(args.maxCostUsd, deps);
  const cases = selectCases(parseCases(deps.buildCases()), args);
  const { maxCostUsd, effort = EFFORT } = args;

  const userTurns = cases.reduce((sum, { turns }) => sum + turns.length, 0);
  const judgedTurns = cases
    .flatMap(({ turns }) => turns)
    .filter(({ expect }) => expect.judge).length;
  const estimate = estimateRun({
    userTurns,
    judgedTurns,
    ...deps.promptSizes(faqBackend),
  });
  const question = formatEstimate(estimate, {
    cases: cases.length,
    userTurns,
    judgedTurns,
    maxCostUsd,
    model: MODEL_ID,
    effort,
    faqBackend,
  });
  if (!(await confirmed(deps, question))) return 1;

  const meta: ReportMeta = {
    startedAt: deps.clock(),
    ...deps.git(),
    model: MODEL_ID,
    effort,
    faqBackend,
    now: EVAL_NOW,
    maxCostUsd,
  };
  deps.print("Preparing the database...");
  await deps.prepare(EVAL_NOW);
  const ids = await deps.loadIds();
  // All of them before the first model call.
  const resolved = cases.map((evalCase) => resolveTokens(evalCase, ids));

  const result = await deps.runCases({
    cases: resolved,
    now: EVAL_NOW,
    maxCostUsd,
    effort,
    onCaseDone: ({ id, status }) => deps.print(`${id}: ${status}`),
  });
  // Before writing, so a full disk does not hide the result.
  deps.print(summariseRun(result));
  await writeReports(deps, `${reportName(meta)}_${effort}`, {
    json: renderJson(meta, result),
    markdown: renderMarkdown(meta, result),
  });
  return exitCode(result);
}

// Returns the exit code and never throws.
export async function main(
  argv: readonly string[],
  deps: MainDeps,
): Promise<0 | 1> {
  try {
    return await run(argv, deps);
  } catch (error) {
    deps.print(`Evals failed: ${describeError(error)}`);
    return 1;
  }
}
