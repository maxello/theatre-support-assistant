// The order of an eval run (US-19a): arguments, env and guard, cases,
// confirmation, database preparation, ids, cases one by one, report. Nothing
// before the confirmation connects or costs money. evals/run.ts wires the
// real parts; tests inject their own.

import { EFFORT, MODEL_ID } from "@/agent/settings";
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
import { NoTerminalError } from "./confirm";
import { EvalsEnvError } from "./env";
import { estimateRun, formatEstimate } from "./estimate";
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
import { EVAL_NOW, REPORTS_DIR } from "./settings";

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
    onCaseDone: (result: CaseResult) => void;
  }): Promise<RunResult>;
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

async function run(argv: readonly string[], deps: MainDeps): Promise<0 | 1> {
  const args = parseEvalArgs(argv);
  const { faqBackend } = deps.loadEnv();
  const cases = selectCases(parseCases(deps.buildCases()), args);
  const { maxCostUsd } = args;

  const userTurns = cases.reduce((sum, { turns }) => sum + turns.length, 0);
  const estimate = estimateRun({ userTurns, ...deps.promptSizes(faqBackend) });
  const question = formatEstimate(estimate, {
    cases: cases.length,
    userTurns,
    maxCostUsd,
    model: MODEL_ID,
    faqBackend,
  });
  if (!(await deps.confirm(`${question}\nType "yes" to start:`))) {
    deps.print("Cancelled: nothing was run.");
    return 1;
  }

  const meta: ReportMeta = {
    startedAt: deps.clock(),
    ...deps.git(),
    model: MODEL_ID,
    effort: EFFORT,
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
    onCaseDone: ({ id, status }) => deps.print(`${id}: ${status}`),
  });
  // Before writing, so a full disk does not hide the result.
  deps.print(summariseRun(result));
  const name = reportName(meta);
  await deps.writeReport(`${name}.json`, renderJson(meta, result));
  await deps.writeReport(`${name}.md`, renderMarkdown(meta, result));
  deps.print(`Report: ${REPORTS_DIR}/${name}.md`);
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
