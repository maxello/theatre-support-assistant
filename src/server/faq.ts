// FAQ search over the active index version (SPEC §7.3 stage 4a; US-11a;
// plan Q6). No next/*. Postgres FTS with the English config.
//
// plainto_tsquery ANDs every lexeme, so a natural question ("What happens
// if I arrive late?") would need every word in one chunk. The query is
// therefore turned into an OR over its lexemes (plainto_tsquery's output
// with `&` replaced by `|`; its lexemes are quoted, so the replace never
// breaks the syntax) and ranked with ts_rank, section path words weighing
// more (see load.ts). A chunk must share at least one lexeme with the
// query, so an off-domain question returns nothing. Ties break by id.
//
// One statement reads the pointer and the chunks, so a load switching the
// version at the same time is never half seen.

import { z } from "zod";
import { FaqHit, type FaqData } from "@/agent/tools/faq";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import {
  embedTexts,
  toVectorLiteral,
  type Embedder,
} from "./embeddings/embedder";
import { FAQ_CANDIDATE_DEPTH, fuseRanks } from "./faq-fusion";
import { logError } from "./log";

const FaqHits = z.array(FaqHit);

export type FaqDb = PrismaClient | Prisma.TransactionClient;

// The search behind createFaqData. Without `version` it ranks the active
// version (pointer and chunks read in one statement); with `version` it
// ranks that index version instead, so the reindex check (US-13) can rank
// a version its own transaction has not switched to yet. Only the row
// source differs: the query, ranking and tie-break are shared.
export async function searchFaqChunks(
  db: FaqDb,
  query: string,
  limit: number,
  version?: number,
): Promise<FaqHit[]> {
  const source =
    version === undefined
      ? Prisma.sql`faq_chunks c
          JOIN kb_index_state s
            ON s.id = 1 AND c.index_version = s.active_version`
      : Prisma.sql`faq_chunks c`;
  const versionFilter =
    version === undefined
      ? Prisma.empty
      : Prisma.sql`AND c.index_version = ${version}`;
  const rows = await db.$queryRaw<unknown[]>`
    WITH q AS (
      SELECT replace(plainto_tsquery('english', ${query})::text, '&', '|')::tsquery AS q
    )
    SELECT c.id,
           c.section_path AS "sectionPath",
           c.text,
           c.source,
           c.content_hash AS "contentHash"
      FROM ${source}
     CROSS JOIN q
     WHERE c.tsv @@ q.q ${versionFilter}
     ORDER BY ts_rank(c.tsv, q.q) DESC, c.id
     LIMIT ${limit}`;
  return FaqHits.parse(rows);
}

// --- Vector and hybrid search (SPEC §7.3; Decision log "Hybrid retrieval
// plan"; US-14a) ---
//
// One statement ranks both legs over one version (the active one, read in
// the same statement, or an explicit one): the FTS leg with the query and
// order of searchFaqChunks, the vector leg by cosine similarity for the
// embedder's model at or above its threshold, each cut to
// FAQ_CANDIDATE_DEPTH, ties by id. The distance is computed only inside
// CASE WHEN e.model = <model>: PostgreSQL does not guarantee the order of
// WHERE conditions, and CASE is its documented way to force it, so another
// model's vectors of another dimension are never compared
// (https://www.postgresql.org/docs/current/sql-expressions.html#SYNTAX-EXPRESS-EVAL).
// The fusion is fuseRanks (faq-fusion.ts), in TS.

const Candidate = FaqHit.extend({
  ftsRank: z.number().int().positive().nullable(),
  vecRank: z.number().int().positive().nullable(),
});
type Candidate = z.infer<typeof Candidate>;
const Candidates = z.array(Candidate);

async function rankFaqCandidates(
  db: FaqDb,
  query: string,
  vector: readonly number[],
  embedder: Embedder,
  version?: number,
): Promise<Candidate[]> {
  const ver =
    version === undefined
      ? Prisma.sql`SELECT active_version AS v FROM kb_index_state WHERE id = 1`
      : Prisma.sql`SELECT ${version}::int AS v`;
  const rows = await db.$queryRaw<unknown[]>`
    WITH ver AS (${ver}),
    chunks AS (
      SELECT c.* FROM faq_chunks c JOIN ver ON c.index_version = ver.v
    ),
    q AS (
      SELECT replace(plainto_tsquery('english', ${query})::text, '&', '|')::tsquery AS q
    ),
    fts AS (
      SELECT c.id,
             (row_number() OVER (ORDER BY ts_rank(c.tsv, q.q) DESC, c.id))::int AS r
        FROM chunks c CROSS JOIN q
       WHERE c.tsv @@ q.q
       ORDER BY r
       LIMIT ${FAQ_CANDIDATE_DEPTH}
    ),
    dist AS (
      SELECT e.chunk_id AS id,
             CASE WHEN e.model = ${embedder.model}
                  THEN e.embedding <=> ${toVectorLiteral(vector)}::vector
             END AS d
        FROM faq_embeddings e JOIN ver ON e.index_version = ver.v
       WHERE e.model = ${embedder.model}
    ),
    vec AS (
      SELECT id, (row_number() OVER (ORDER BY d, id))::int AS r
        FROM dist
       -- NaN (a zero-norm vector) sorts above every number: never a hit.
       WHERE d IS NOT NULL AND d <> 'NaN'::float8
         AND 1 - d >= ${embedder.threshold}::float8
       ORDER BY r
       LIMIT ${FAQ_CANDIDATE_DEPTH}
    )
    SELECT c.id,
           c.section_path AS "sectionPath",
           c.text,
           c.source,
           c.content_hash AS "contentHash",
           fts.r AS "ftsRank",
           vec.r AS "vecRank"
      FROM chunks c
      LEFT JOIN fts ON fts.id = c.id
      LEFT JOIN vec ON vec.id = c.id
     WHERE fts.r IS NOT NULL OR vec.r IS NOT NULL`;
  return Candidates.parse(rows);
}

const toHit = ({ id, sectionPath, text, source, contentHash }: Candidate) =>
  FaqHit.parse({ id, sectionPath, text, source, contentHash });

function legIds(
  candidates: Candidate[],
  rank: (c: Candidate) => number | null,
): string[] {
  return candidates
    .filter((c) => rank(c) !== null)
    .sort((a, b) => rank(a)! - rank(b)!)
    .map((c) => c.id);
}

function fused(candidates: Candidate[], ids: string[]): FaqHit[] {
  const byId = new Map(candidates.map((c) => [c.id, c]));
  return ids.map((id) => toHit(byId.get(id)!));
}

// The chat's deadline for embedding a query, well before the core's 10 s
// tool timeout, so the FTS fallback comes in time (Decision log "US-14c
// scope" (4)).
export const QUERY_EMBED_TIMEOUT_MS = 2_000;

class EmbedTimeoutError extends Error {
  name = "EmbedTimeoutError";
}

interface EmbedQueryOptions {
  // The caller's abort: rejects with its reason.
  signal?: AbortSignal;
  // Unset: only the embedder's own timeout.
  embedTimeoutMs?: number;
}

// With a signal or a deadline the embedding races an abort, so it settles in
// time even if the embedder ignores its signal; the abort also cancels the
// request. The first cause wins and is the error.
async function embedQuery(
  embedder: Embedder,
  query: string,
  { signal, embedTimeoutMs }: EmbedQueryOptions = {},
): Promise<number[]> {
  if (!signal && embedTimeoutMs === undefined) {
    const [vector] = await embedTexts(embedder, [query], "query");
    return vector;
  }
  signal?.throwIfAborted();

  const controller = new AbortController();
  const aborted = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener(
      "abort",
      () => reject(controller.signal.reason),
      { once: true },
    );
  });
  const onCallerAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", onCallerAbort, { once: true });
  const timer =
    embedTimeoutMs === undefined
      ? undefined
      : setTimeout(
          () =>
            controller.abort(
              new EmbedTimeoutError(
                `query embedding timed out after ${embedTimeoutMs} ms`,
              ),
            ),
          embedTimeoutMs,
        );
  try {
    const [vector] = await Promise.race([
      embedTexts(embedder, [query], "query", { signal: controller.signal }),
      aborted,
    ]);
    return vector;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onCallerAbort);
  }
}

// Vector-only ranking, for the 14b comparison; never an agent backend.
// Strict: errors are rethrown.
export async function searchFaqByVector(
  db: FaqDb,
  embedder: Embedder,
  query: string,
  limit: number,
  version?: number,
): Promise<FaqHit[]> {
  const vector = await embedQuery(embedder, query);
  const candidates = await rankFaqCandidates(
    db,
    query,
    vector,
    embedder,
    version,
  );
  const ids = legIds(candidates, (c) => c.vecRank).slice(0, limit);
  return fused(candidates, ids);
}

// Every chunk of the version with a vector for `model`, with its cosine
// similarity to `vector` (1 - distance, computed in SQL as the vector leg
// does), in vector-leg order (distance, then id), with no threshold and no
// limit; NaN distances are left out as in the vector leg. For the 14b
// comparison's calibration only, never the agent or search_faq.
const SimilarityRows = z.array(
  z.strictObject({ id: z.string().min(1), similarity: z.number() }),
);

export async function faqVectorSimilarities(
  db: FaqDb,
  model: string,
  vector: readonly number[],
  version?: number,
): Promise<{ id: string; similarity: number }[]> {
  const ver =
    version === undefined
      ? Prisma.sql`SELECT active_version AS v FROM kb_index_state WHERE id = 1`
      : Prisma.sql`SELECT ${version}::int AS v`;
  const rows = await db.$queryRaw<unknown[]>`
    WITH ver AS (${ver}),
    dist AS (
      SELECT e.chunk_id AS id,
             CASE WHEN e.model = ${model}
                  THEN e.embedding <=> ${toVectorLiteral(vector)}::vector
             END AS d
        FROM faq_embeddings e JOIN ver ON e.index_version = ver.v
       WHERE e.model = ${model}
    )
    SELECT id, (1 - d)::float8 AS similarity
      FROM dist
     WHERE d IS NOT NULL AND d <> 'NaN'::float8
     ORDER BY d, id`;
  return SimilarityRows.parse(rows);
}

export interface HybridSearchOptions extends EmbedQueryOptions {
  version?: number;
  // No FTS fallback: errors are rethrown (the reindex check).
  strict?: boolean;
  // The query's vector, embedded by the caller with embedTexts (the reindex
  // check embeds before its lock). The agent path never sets it.
  queryVector?: readonly number[];
  // Not strict: called when the search falls back to FTS, so the evals can
  // mark it (US-19a). A throwing callback changes nothing.
  onFallback?: () => void;
}

// Hybrid ranking. Not strict (the agent): any failure of the vector leg
// (embedding, its deadline or SQL) is logged by name only and the FTS search
// runs as its own statement instead. After the caller's abort nobody waits
// for the result: it rejects with the signal's reason, with no log line and
// no further statement. The query is embedded as given: search_faq has
// already passed it through sanitizeFaqQuery.
export async function searchFaqHybrid(
  db: FaqDb,
  embedder: Embedder,
  query: string,
  limit: number,
  options: HybridSearchOptions = {},
): Promise<FaqHit[]> {
  try {
    const vector =
      options.queryVector ?? (await embedQuery(embedder, query, options));
    options.signal?.throwIfAborted();
    const candidates = await rankFaqCandidates(
      db,
      query,
      vector,
      embedder,
      options.version,
    );
    const ids = fuseRanks(
      legIds(candidates, (c) => c.ftsRank),
      legIds(candidates, (c) => c.vecRank),
      limit,
    );
    return fused(candidates, ids);
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if (options.strict) throw error;
    logError("faq.hybrid", error);
    try {
      options.onFallback?.();
    } catch (callbackError) {
      logError("faq.on-fallback", callbackError);
    }
    return searchFaqChunks(db, query, limit, options.version);
  }
}

export type FaqDataOptions =
  | { backend: "fts" }
  | { backend: "hybrid"; embedder: Embedder; onFallback?: () => void };

// FTS by default. The app takes its options from selectFaqBackend
// (faq-backend.ts). Hybrid embeds under the chat's deadline and the tool
// call's signal; the FTS search has no request to cancel.
export function createFaqData(
  db: PrismaClient,
  options: FaqDataOptions = { backend: "fts" },
): FaqData {
  if (options.backend === "hybrid") {
    const { embedder, onFallback } = options;
    return {
      search: (query, limit, signal) =>
        searchFaqHybrid(db, embedder, query, limit, {
          signal,
          embedTimeoutMs: QUERY_EMBED_TIMEOUT_MS,
          onFallback,
        }),
    };
  }
  return {
    search: (query, limit) => searchFaqChunks(db, query, limit),
  };
}
