// Retrieval comparison metrics, threshold calibration and tables
// (Decision log "US-14b scope"; US-14b). Pure: no database, no embedder.
//
// Recall follows the reindex check rule (every expected id in the top k);
// MRR takes the first expected id in the top k; a refusal is an off-domain
// question with no hits. Rankings are taken in the order given: ties are
// already resolved by the SQL or the fusion.
//
// Calibration works on unthresholded vector rankings. A pair (paraphrase,
// expected id) hits at threshold t when its similarity is at least t and
// its rank in the ranking cut at t is within k; an off-domain question is
// refused when its best similarity is below t. Refusals are counted over
// every off-domain question and over those FTS refuses (no FTS hit): the
// agent ranks with hybrid, where an FTS hit is a hit whatever the vector
// threshold. Tables print ids only, never a question's text.

export interface Ratio {
  hits: number;
  total: number;
  rate: number;
}

// One paraphrase question's ranked result.
export interface RankedResult {
  expectedIds: readonly string[];
  rankedIds: readonly string[];
}

const ratio = (hits: number, total: number): Ratio | null =>
  total === 0 ? null : { hits, total, rate: hits / total };

export function recallAtK(
  results: readonly RankedResult[],
  k: number,
): Ratio | null {
  const hits = results.filter((r) => {
    const top = r.rankedIds.slice(0, k);
    return r.expectedIds.every((id) => top.includes(id));
  }).length;
  return ratio(hits, results.length);
}

export function meanReciprocalRank(
  results: readonly RankedResult[],
  k: number,
): number | null {
  if (results.length === 0) return null;
  const sum = results.reduce((total, r) => {
    const index = r.rankedIds
      .slice(0, k)
      .findIndex((id) => r.expectedIds.includes(id));
    return total + (index < 0 ? 0 : 1 / (index + 1));
  }, 0);
  return sum / results.length;
}

// Each entry is one off-domain question's returned ids.
export function refusalRate(
  results: readonly (readonly string[])[],
): Ratio | null {
  return ratio(
    results.filter((ids) => ids.length === 0).length,
    results.length,
  );
}

export interface Similarity {
  id: string;
  similarity: number;
}

// One question's unthresholded vector ranking, in vector-leg order.
export type SimilarityRow =
  | {
      id: string;
      kind: "paraphrase";
      expectedIds: readonly string[];
      similarities: readonly Similarity[];
    }
  | { id: string; kind: "off-domain"; similarities: readonly Similarity[] };

export interface SweepRow {
  threshold: number;
  pairsHit: number;
  pairsTotal: number;
  offRefused: number;
  offTotal: number;
  // Over the off-domain questions FTS refuses.
  noFtsRefused: number;
  noFtsTotal: number;
}

// Similarities of the pairs that hit at the threshold.
function countedPairs(
  rows: readonly SimilarityRow[],
  k: number,
  threshold: number,
): number[] {
  return rows.flatMap((row) => {
    if (row.kind !== "paraphrase") return [];
    return row.similarities
      .filter((s) => s.similarity >= threshold)
      .slice(0, k)
      .filter((s) => row.expectedIds.includes(s.id))
      .map((s) => s.similarity);
  });
}

const bestOf = (similarities: readonly Similarity[]): number | null =>
  similarities.length === 0
    ? null
    : Math.max(...similarities.map((s) => s.similarity));

// `ftsRefused`: ids of the off-domain questions with no FTS hit.
export function evaluateThreshold(
  rows: readonly SimilarityRow[],
  k: number,
  threshold: number,
  ftsRefused: ReadonlySet<string>,
): SweepRow {
  const paraphrases = rows.filter((r) => r.kind === "paraphrase");
  const offDomain = rows.filter((r) => r.kind === "off-domain");
  const noFts = offDomain.filter((r) => ftsRefused.has(r.id));
  const refused = (r: SimilarityRow) => {
    const best = bestOf(r.similarities);
    return best === null || best < threshold;
  };
  return {
    threshold,
    pairsHit: countedPairs(rows, k, threshold).length,
    pairsTotal: paraphrases.reduce((n, r) => n + r.expectedIds.length, 0),
    offRefused: offDomain.filter(refused).length,
    offTotal: offDomain.length,
    noFtsRefused: noFts.filter(refused).length,
    noFtsTotal: noFts.length,
  };
}

// One row per observed similarity in (0, 1], highest first.
export function sweep(
  rows: readonly SimilarityRow[],
  k: number,
  ftsRefused: ReadonlySet<string>,
): SweepRow[] {
  const candidates = [
    ...new Set(rows.flatMap((r) => r.similarities.map((s) => s.similarity))),
  ]
    .filter((t) => t > 0 && t <= 1)
    .sort((a, b) => b - a);
  return candidates.map((t) => evaluateThreshold(rows, k, t, ftsRefused));
}

// The calibrated threshold (Decision log "US-14b scope" (3), as changed by
// the user after the first US-14b calibration): the off-domain constraint
// covers only the questions FTS refuses, so hybrid refuses at least every
// off-domain question FTS refuses. H is the highest best similarity among
// them, L the lowest similarity among the pairs counted at the highest
// valid candidate with the most pairs; the threshold is (H + L) / 2 rounded
// to 3 decimals, if that value still refuses them all and keeps the same
// pair count. null when no candidate above H keeps a pair, the rounded
// midpoint fails, or H is undefined (no off-domain question FTS refuses has
// a vector ranking).
export interface Calibration extends SweepRow {
  offBest: number;
  // The question that sets H.
  offBestId: string;
  weakestPair: number;
}

export function calibrateThreshold(
  rows: readonly SimilarityRow[],
  k: number,
  ftsRefused: ReadonlySet<string>,
): Calibration | null {
  const valid = sweep(rows, k, ftsRefused).filter(
    (r) => r.noFtsRefused === r.noFtsTotal && r.pairsHit > 0,
  );
  let offBest = 0;
  let offBestId: string | null = null;
  for (const r of rows) {
    if (r.kind !== "off-domain" || !ftsRefused.has(r.id)) continue;
    const best = bestOf(r.similarities);
    if (best !== null && (offBestId === null || best > offBest)) {
      offBest = best;
      offBestId = r.id;
    }
  }
  // H is undefined: nothing to refuse, so no threshold follows from the rule.
  if (offBestId === null) return null;
  if (valid.length === 0) return null;
  const most = Math.max(...valid.map((r) => r.pairsHit));
  // Candidates are sorted highest first: the first at `most` is the highest.
  const level = valid.find((r) => r.pairsHit === most)!;
  const weakestPair = Math.min(...countedPairs(rows, k, level.threshold));

  const threshold = Math.round(((offBest + weakestPair) / 2) * 1000) / 1000;
  if (!(threshold > 0 && threshold <= 1)) return null;
  const result = evaluateThreshold(rows, k, threshold, ftsRefused);
  if (result.noFtsRefused !== result.noFtsTotal || result.pairsHit !== most) {
    return null;
  }
  return { ...result, offBest, offBestId, weakestPair };
}

export interface BestSimilarity {
  id: string;
  kind: "paraphrase" | "off-domain";
  // The top similarity of the question, any chunk.
  best: number | null;
  // Paraphrases: the highest similarity of an expected id, and the
  // 1-based unthresholded rank of the first expected id.
  bestExpected: number | null;
  expectedRank: number | null;
}

export function bestSimilarities(
  rows: readonly SimilarityRow[],
): BestSimilarity[] {
  return rows.map((row) => {
    const best = bestOf(row.similarities);
    if (row.kind !== "paraphrase") {
      return {
        id: row.id,
        kind: row.kind,
        best,
        bestExpected: null,
        expectedRank: null,
      };
    }
    const expected = row.similarities.filter((s) =>
      row.expectedIds.includes(s.id),
    );
    const index = row.similarities.findIndex((s) =>
      row.expectedIds.includes(s.id),
    );
    return {
      id: row.id,
      kind: row.kind,
      best,
      bestExpected: bestOf(expected),
      expectedRank: index < 0 ? null : index + 1,
    };
  });
}

export type Mode = "fts" | "vector" | "hybrid";

export interface ModeSummary {
  mode: Mode;
  recall: Ratio | null;
  mrr: number | null;
  refusal: Ratio | null;
}

const NONE = "–";

// Columns padded to their widest cell, two spaces apart, no trailing space.
function table(header: readonly string[], rows: readonly string[][]): string {
  const all = [header, ...rows];
  const widths = header.map((_, c) =>
    Math.max(...all.map((row) => row[c].length)),
  );
  return all
    .map((row) =>
      row
        .map((cell, c) => cell.padEnd(widths[c]))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

const formatRatio = (r: Ratio | null) =>
  r === null ? NONE : `${r.hits}/${r.total} (${r.rate.toFixed(2)})`;
const formatNumber = (value: number | null, digits: number) =>
  value === null ? NONE : value.toFixed(digits);

export function formatModeTable(
  rows: readonly ModeSummary[],
  k: number,
): string {
  return table(
    ["mode", `recall@${k}`, "MRR", "off-domain refused"],
    rows.map((r) => [
      r.mode,
      formatRatio(r.recall),
      formatNumber(r.mrr, 3),
      formatRatio(r.refusal),
    ]),
  );
}

export function formatSweepTable(rows: readonly SweepRow[]): string {
  return table(
    [
      "threshold",
      "pairs hit",
      "off-domain refused",
      "no-FTS off-domain refused",
    ],
    rows.map((r) => [
      r.threshold.toFixed(4),
      `${r.pairsHit}/${r.pairsTotal}`,
      `${r.offRefused}/${r.offTotal}`,
      `${r.noFtsRefused}/${r.noFtsTotal}`,
    ]),
  );
}

export function formatBestSimilarityTable(
  rows: readonly BestSimilarity[],
): string {
  return table(
    ["id", "kind", "best", "best expected", "expected rank"],
    rows.map((r) => [
      r.id,
      r.kind,
      formatNumber(r.best, 4),
      formatNumber(r.bestExpected, 4),
      r.expectedRank === null ? NONE : String(r.expectedRank),
    ]),
  );
}
