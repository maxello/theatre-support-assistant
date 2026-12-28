// The Markdown and JSON report of `npm run retrieval:compare` (US-19c;
// Decision log "US-19c scope"). Ids and numbers only: the schema drops every
// field it does not list, so the text of a question or a chunk cannot get in.
// Pure: compare-retrieval.ts writes the files.

import { z } from "zod";
import { commitLine, reportName, table } from "../evals/report";

const RatioSchema = z.object({
  hits: z.number(),
  total: z.number(),
  rate: z.number(),
});
const SweepRowSchema = z.object({
  threshold: z.number(),
  pairsHit: z.number(),
  pairsTotal: z.number(),
  offRefused: z.number(),
  offTotal: z.number(),
  noFtsRefused: z.number(),
  noFtsTotal: z.number(),
});
const RetrievalReportSchema = z.object({
  startedAt: z.date(),
  // Null when git is not available.
  commit: z.string().nullable(),
  dirty: z.boolean(),
  embedder: z.enum(["ollama", "openai"]),
  indexVersion: z.number(),
  // The embedding model as stored with the vectors.
  model: z.string(),
  threshold: z.number(),
  topK: z.number(),
  modes: z.array(
    z.object({
      mode: z.enum(["fts", "vector", "hybrid"]),
      recall: RatioSchema.nullable(),
      mrr: z.number().nullable(),
      refusal: RatioSchema.nullable(),
    }),
  ),
  // Null without --calibrate.
  calibration: z
    .object({
      // Null: no valid threshold.
      result: SweepRowSchema.extend({
        offBest: z.number(),
        offBestId: z.string(),
        weakestPair: z.number(),
      }).nullable(),
      // Off-domain question ids.
      ftsFound: z.array(z.string()),
      ftsRefused: z.array(z.string()),
      sweep: z.array(SweepRowSchema),
      bestSimilarities: z.array(
        z.object({
          id: z.string(),
          kind: z.enum(["paraphrase", "off-domain"]),
          best: z.number().nullable(),
          bestExpected: z.number().nullable(),
          expectedRank: z.number().nullable(),
        }),
      ),
    })
    .nullable(),
});
export type RetrievalReport = z.infer<typeof RetrievalReportSchema>;
type Calibration = NonNullable<RetrievalReport["calibration"]>;

export const retrievalReportName = (
  report: Pick<RetrievalReport, "startedAt" | "commit" | "embedder">,
): string => `${reportName(report)}_retrieval_${report.embedder}`;

const NONE = "–";
const ratio = (value: z.infer<typeof RatioSchema> | null) =>
  value === null
    ? NONE
    : `${value.hits}/${value.total} (${value.rate.toFixed(2)})`;
const ids = (values: readonly string[]) =>
  `(${values.length}): ${values.join(", ") || "none"}`;

function calibrationLines({ result, ftsFound, ftsRefused }: Calibration) {
  return [
    "",
    "## Calibration",
    "",
    ...(result
      ? [
          `- Calibrated threshold: ${result.threshold}`,
          `- H, the highest best similarity of the off-domain questions FTS refuses: ${result.offBest.toFixed(4)} (${result.offBestId})`,
          `- L, the weakest counted pair: ${result.weakestPair.toFixed(4)}; margin L - H: ${(result.weakestPair - result.offBest).toFixed(4)}`,
          `- Pairs hit: ${result.pairsHit}/${result.pairsTotal}`,
          `- Off-domain refused: ${result.offRefused}/${result.offTotal}, of those FTS refuses ${result.noFtsRefused}/${result.noFtsTotal}`,
        ]
      : ["- No valid threshold"]),
    `- Off-domain questions FTS finds ${ids(ftsFound)}`,
    `- Off-domain questions FTS refuses ${ids(ftsRefused)}`,
  ];
}

export function renderRetrievalMarkdown(input: RetrievalReport): string {
  const report = RetrievalReportSchema.parse(input);
  const lines = [
    `# Retrieval comparison, ${report.startedAt.toISOString()}`,
    "",
    commitLine(report),
    `- FAQ index version: ${report.indexVersion}`,
    `- Embedding model: ${report.model}, threshold ${report.threshold}`,
    `- Top k: ${report.topK}`,
    "",
    ...table(
      ["Mode", `recall@${report.topK}`, "MRR", "Off-domain refused"],
      report.modes.map(({ mode, recall, mrr, refusal }) => [
        mode,
        ratio(recall),
        mrr === null ? NONE : mrr.toFixed(3),
        ratio(refusal),
      ]),
    ),
    ...(report.calibration ? calibrationLines(report.calibration) : []),
  ];
  return `${lines.join("\n")}\n`;
}

export const renderRetrievalJson = (report: RetrievalReport): string =>
  `${JSON.stringify(RetrievalReportSchema.parse(report), null, 2)}\n`;
