// `npm run retrieval:compare [-- --embedder=ollama|openai] [--calibrate]`:
// FTS vs vector-only vs hybrid on the question set
// kb/retrieval-comparison.json, against the active FAQ index of the database
// in .env (Neon dev), with the local Ollama embedder by default, or OpenAI
// (OPENAI_API_KEY, a paid API; Decision log "US-14b scope", "US-14c scope").
// Manual only: never in CI, builds, hooks or schedules.
//
// The active version is read once and pinned for the whole run. Every mode
// is strict (no FTS fallback) and takes the top FAQ_TOP_K, queries passed
// through sanitizeFaqQuery as search_faq does. Prints tables only, by
// question id: never a question's or a chunk's text. --calibrate adds the
// vector-only threshold sweep, the per-question best similarities, which
// off-domain questions FTS finds, and the calibrated threshold (Decision log
// "US-14b scope" (3): the off-domain constraint covers only the questions
// FTS refuses).
//
// A finished comparison is also written as Markdown and JSON to
// evals/reports/ (US-19c; retrieval-report.ts), once, at the end: a run that
// fails before that leaves no report.
//
// The active version must have a vector of the selected model for every
// chunk, or the run exits 1 and names the reindex command that writes them.

import { z } from "zod";
import { FAQ_TOP_K, sanitizeFaqQuery } from "@/agent/tools/faq";
import { getDb } from "@/db/client";
import { KbChecksError } from "@/db/kb/checks";
import {
  assertComparisonIds,
  ComparisonIdsError,
  readComparisonQuestions,
} from "@/db/kb/comparison-questions";
import { EmbedderOutputError, embedTexts } from "@/server/embeddings/embedder";
import { OllamaEmbedderError } from "@/server/embeddings/ollama";
import { OpenAiEmbedderError } from "@/server/embeddings/openai";
import {
  faqVectorSimilarities,
  searchFaqByVector,
  searchFaqChunks,
  searchFaqHybrid,
} from "@/server/faq";
import { FaqBackendConfigError } from "@/server/faq-backend";
import {
  bestSimilarities,
  calibrateThreshold,
  formatBestSimilarityTable,
  formatModeTable,
  formatSweepTable,
  meanReciprocalRank,
  recallAtK,
  refusalRate,
  sweep,
  type Mode,
  type ModeSummary,
  type RankedResult,
  type SimilarityRow,
} from "@/server/retrieval-metrics";
import { readGit, saveReport } from "../evals/report";
import { REPORTS_DIR } from "../evals/settings";
import { CliArgsError, parseCompareArgs } from "./cli-args";
import { comparisonEmbedder } from "./embedders";
import {
  renderRetrievalJson,
  renderRetrievalMarkdown,
  retrievalReportName,
  type RetrievalReport,
} from "./retrieval-report";

// A missing file is fine when the variables are already set.
try {
  process.loadEnvFile(".env");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

// The index cannot be compared: no active version, or missing vectors.
class ComparisonSetupError extends Error {
  name = "ComparisonSetupError";
}

const ChunkIdRows = z.array(z.strictObject({ chunkId: z.string().min(1) }));

const MODES: Mode[] = ["fts", "vector", "hybrid"];

async function main(): Promise<void> {
  const args = parseCompareArgs(process.argv.slice(2));
  // Of the start of the run: files can change while it lasts.
  const started = { startedAt: new Date(), ...readGit() };
  const { embedder, reindexCommand } = comparisonEmbedder(
    args.embedder,
    process.env,
  );
  const set = readComparisonQuestions();
  const db = getDb();
  try {
    const state = await db.kbIndexState.findUnique({ where: { id: 1 } });
    if (!state) {
      throw new ComparisonSetupError(
        "no active FAQ index; run `npm run reindex` first",
      );
    }
    const version = state.activeVersion;
    const chunks = await db.faqChunk.findMany({
      where: { indexVersion: version },
      select: { id: true },
    });
    const knownIds = new Set(chunks.map((c) => c.id));
    assertComparisonIds(set, knownIds);

    const covered = ChunkIdRows.parse(
      await db.$queryRaw<unknown[]>`
        SELECT chunk_id AS "chunkId" FROM faq_embeddings
         WHERE index_version = ${version} AND model = ${embedder.model}`,
    );
    const coveredIds = new Set(covered.map((r) => r.chunkId));
    const uncovered = [...knownIds].filter((id) => !coveredIds.has(id));
    if (uncovered.length > 0) {
      throw new ComparisonSetupError(
        `${uncovered.length} of ${knownIds.size} active chunks have no ${embedder.model} vector; run \`${reindexCommand}\` first`,
      );
    }

    console.log(
      `FAQ index version ${version}; ${embedder.model}, threshold ${embedder.threshold}; top ${FAQ_TOP_K}.`,
    );

    const search = async (mode: Mode, query: string): Promise<string[]> => {
      if (!query) return [];
      const hits =
        mode === "fts"
          ? await searchFaqChunks(db, query, FAQ_TOP_K, version)
          : mode === "vector"
            ? await searchFaqByVector(db, embedder, query, FAQ_TOP_K, version)
            : await searchFaqHybrid(db, embedder, query, FAQ_TOP_K, {
                version,
                strict: true,
              });
      return hits.map((hit) => hit.id);
    };

    const ranked = new Map<Mode, RankedResult[]>(MODES.map((m) => [m, []]));
    const offDomain = new Map<Mode, string[][]>(MODES.map((m) => [m, []]));
    // Off-domain question ids with no FTS hit, and those FTS finds.
    const ftsRefused = new Set<string>();
    const ftsFound: string[] = [];
    for (const question of set.questions) {
      const query = sanitizeFaqQuery(question.question);
      for (const mode of MODES) {
        const ids = await search(mode, query);
        if (question.kind === "paraphrase") {
          ranked
            .get(mode)!
            .push({ expectedIds: question.expectedIds, rankedIds: ids });
        } else {
          offDomain.get(mode)!.push(ids);
          if (mode === "fts") {
            if (ids.length === 0) ftsRefused.add(question.id);
            else ftsFound.push(question.id);
          }
        }
      }
    }

    const summaries: ModeSummary[] = MODES.map((mode) => ({
      mode,
      recall: recallAtK(ranked.get(mode)!, FAQ_TOP_K),
      mrr: meanReciprocalRank(ranked.get(mode)!, FAQ_TOP_K),
      refusal: refusalRate(offDomain.get(mode)!),
    }));
    console.log("");
    console.log(formatModeTable(summaries, FAQ_TOP_K));

    const writeReport = (calibration: RetrievalReport["calibration"]) => {
      const report: RetrievalReport = {
        ...started,
        embedder: args.embedder,
        indexVersion: version,
        model: embedder.model,
        threshold: embedder.threshold,
        topK: FAQ_TOP_K,
        modes: summaries,
        calibration,
      };
      const name = retrievalReportName(report);
      saveReport(`${name}.json`, renderRetrievalJson(report));
      saveReport(`${name}.md`, renderRetrievalMarkdown(report));
      console.log(`Report: ${REPORTS_DIR}/${name}.md`);
    };
    if (!args.calibrate) {
      writeReport(null);
      return;
    }

    const rows: SimilarityRow[] = [];
    for (const question of set.questions) {
      const query = sanitizeFaqQuery(question.question);
      const similarities = !query
        ? []
        : await faqVectorSimilarities(
            db,
            embedder.model,
            (await embedTexts(embedder, [query], "query"))[0],
            version,
          );
      rows.push(
        question.kind === "paraphrase"
          ? {
              id: question.id,
              kind: "paraphrase",
              expectedIds: question.expectedIds,
              similarities,
            }
          : { id: question.id, kind: "off-domain", similarities },
      );
    }

    console.log("");
    console.log(`Threshold sweep (vector-only, top ${FAQ_TOP_K}):`);
    const sweepRows = sweep(rows, FAQ_TOP_K, ftsRefused);
    console.log(formatSweepTable(sweepRows));
    console.log("");
    console.log("Best similarities (unthresholded):");
    const best = bestSimilarities(rows);
    console.log(formatBestSimilarityTable(best));
    console.log("");
    console.log(
      `Off-domain questions FTS finds (${ftsFound.length}): ${ftsFound.join(", ") || "none"}`,
    );
    console.log(
      `Off-domain questions FTS refuses (${ftsRefused.size}): ${[...ftsRefused].join(", ") || "none"}`,
    );
    const calibration = calibrateThreshold(rows, FAQ_TOP_K, ftsRefused);
    if (!calibration) {
      console.log(
        "No valid threshold: FTS finds every off-domain question (H is undefined), no candidate above every FTS-refused off-domain best keeps a pair, or the rounded midpoint fails.",
      );
      process.exitCode = 1;
    } else {
      console.log(
        `Calibrated threshold: ${calibration.threshold} (H = highest best of the off-domain questions FTS refuses ${calibration.offBest.toFixed(4)} (${calibration.offBestId}), L = weakest counted pair ${calibration.weakestPair.toFixed(4)}, margin L - H ${(calibration.weakestPair - calibration.offBest).toFixed(4)}); pairs hit ${calibration.pairsHit}/${calibration.pairsTotal}, off-domain refused ${calibration.offRefused}/${calibration.offTotal}, of those FTS refuses ${calibration.noFtsRefused}/${calibration.noFtsTotal}.`,
      );
    }
    writeReport({
      result: calibration,
      ftsFound,
      ftsRefused: [...ftsRefused],
      sweep: sweepRows,
      bestSimilarities: best,
    });
  } finally {
    await db.$disconnect();
  }
}

function describeError(error: unknown): string {
  if (
    error instanceof CliArgsError ||
    error instanceof KbChecksError ||
    error instanceof ComparisonIdsError ||
    error instanceof ComparisonSetupError ||
    error instanceof FaqBackendConfigError ||
    error instanceof OllamaEmbedderError ||
    error instanceof OpenAiEmbedderError ||
    error instanceof EmbedderOutputError
  ) {
    return error.message;
  }
  const name = error instanceof Error ? error.name : "unknown error";
  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
      ? ` ${error.code}`
      : "";
  return `${name}${code}`;
}

main().catch((error: unknown) => {
  console.error(`Comparison failed: ${describeError(error)}`);
  process.exitCode = 1;
});
