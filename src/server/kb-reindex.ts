// Incremental knowledge-base reindex (SPEC §7.5; Decision log "Incremental
// reindex"; US-13). Replaces US-11a's full load.
//
// One transaction, serialised by an advisory lock (two preview builds share
// the Neon `preview` branch):
//   1. diff the chunks against the active version by id and content_hash;
//   2. no change: run the retrieval check against the active version and
//      write nothing;
//   3. otherwise build version max + 1: copy the unchanged rows with every
//      column (updated_at, tsv), write the changed and added ones with
//      updated_at = now and a fresh tsv, run the check against the new
//      version, then switch kb_index_state and delete every other version.
// A failed check or any error rolls everything back, so the active version
// and its rows stay as they were. The check ranks with the agent's own
// search (sanitizeFaqQuery, searchFaqChunks, FAQ_TOP_K).
//
// Vectors (US-14a; Decision log "Hybrid retrieval plan"): a new version
// copies the vectors of its unchanged chunks for every model, with or
// without an embedder (with no vectors in the database this is exactly
// US-13). With an embedder, changed and added chunks, and unchanged ones
// with no vector for its model, are embedded with it; such a missing vector
// alone makes the index out of date. Embedding runs before the lock
// transaction (a slow embedder must not hold the lock, a connection and the
// 30 s transaction); the diff inside the lock decides, and anything it
// needs that was not embedded before (another run switched the version
// meanwhile) is embedded inside the lock. With an embedder the check ranks
// with strict hybrid search: an embedder failure rolls back. The check's
// queries do not depend on the version, so they are embedded before the
// lock as well, one call per question (US-14b; US-14a review finding 1).
//
// Takes the client, the chunks, the checks and the clock as arguments: no
// next/*, no env.

import { z } from "zod";
import { FAQ_TOP_K, sanitizeFaqQuery } from "@/agent/tools/faq";
import {
  evaluateCheck,
  type CheckFailure,
  type RetrievalChecks,
} from "@/db/kb/checks";
import type { KbChunk } from "@/db/kb/chunk";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import {
  embedTexts,
  toVectorLiteral,
  type Embedder,
} from "./embeddings/embedder";
import { searchFaqChunks, searchFaqHybrid, type FaqDb } from "./faq";

export type ReindexResult =
  | { upToDate: true; version: number; checks: number }
  | {
      upToDate: false;
      version: number;
      unchanged: number;
      changed: number;
      added: number;
      removed: number;
      checks: number;
      // Rows of other versions deleted.
      pruned: number;
    };

// Input the reindex refuses before touching the database.
export class KbReindexError extends Error {
  name = "KbReindexError";
}

// The retrieval check failed; nothing was written.
export class ReindexCheckError extends Error {
  name = "ReindexCheckError";
  constructor(
    readonly failures: CheckFailure[],
    readonly total: number,
  ) {
    super(
      `retrieval check failed for ${failures.length} of ${total} questions`,
    );
  }
}

// Serialises concurrent runs; separate from the seed's key (7_302_551).
const KB_LOCK_KEY = 7_302_552;

const TRANSACTION = { maxWait: 10_000, timeout: 30_000 };

function assertChunks(chunks: readonly KbChunk[]): void {
  // An empty run would leave an empty active index.
  if (chunks.length === 0) {
    throw new KbReindexError("The knowledge base has no chunks to index");
  }
  const seen = new Set<string>();
  for (const { id } of chunks) {
    if (seen.has(id)) throw new KbReindexError(`duplicate chunk id "${id}"`);
    seen.add(id);
  }
}

// One sanitized query per check, with its vector when there is an
// embedder; an empty query is not searched.
interface CheckQuery {
  query: string;
  vector?: number[];
}

async function prepareChecks(
  checks: RetrievalChecks,
  embedder: Embedder | undefined,
): Promise<CheckQuery[]> {
  const prepared: CheckQuery[] = [];
  for (const check of checks.checks) {
    const query = sanitizeFaqQuery(check.question);
    if (!embedder || !query) {
      prepared.push({ query });
      continue;
    }
    const [vector] = await embedTexts(embedder, [query], "query");
    prepared.push({ query, vector });
  }
  return prepared;
}

async function runChecks(
  db: FaqDb,
  checks: RetrievalChecks,
  queries: readonly CheckQuery[],
  version: number,
  knownIds: ReadonlySet<string>,
  embedder: Embedder | undefined,
): Promise<void> {
  const failures: CheckFailure[] = [];
  for (const [i, check] of checks.checks.entries()) {
    const { query, vector } = queries[i];
    const hits = !query
      ? []
      : embedder
        ? await searchFaqHybrid(db, embedder, query, FAQ_TOP_K, {
            version,
            strict: true,
            queryVector: vector,
          })
        : await searchFaqChunks(db, query, FAQ_TOP_K, version);
    const failure = evaluateCheck(
      check,
      hits.map((hit) => hit.id),
      knownIds,
    );
    if (failure) failures.push(failure);
  }
  if (failures.length > 0) {
    throw new ReindexCheckError(failures, checks.checks.length);
  }
}

const vectorKey = (chunk: Pick<KbChunk, "id" | "contentHash">) =>
  `${chunk.id}\u0000${chunk.contentHash}`;

// Ids of the version's chunks that have a vector for the model.
async function coveredIds(
  db: FaqDb,
  version: number,
  model: string,
): Promise<Set<string>> {
  const rows = await db.$queryRaw<unknown[]>`
    SELECT chunk_id AS "chunkId" FROM faq_embeddings
     WHERE index_version = ${version} AND model = ${model}`;
  return new Set(ChunkIdRows.parse(rows).map((r) => r.chunkId));
}

const ChunkIdRows = z.array(z.strictObject({ chunkId: z.string().min(1) }));

// Before the lock: embed every chunk that the active version, as read now,
// has no vector for under the embedder's model.
async function embedBeforeLock(
  db: PrismaClient,
  chunks: readonly KbChunk[],
  embedder: Embedder,
): Promise<Map<string, number[]>> {
  const state = await db.kbIndexState.findUnique({ where: { id: 1 } });
  const active = state?.activeVersion ?? null;
  const hashes = new Map<string, string>();
  let covered = new Set<string>();
  if (active !== null) {
    const rows = await db.faqChunk.findMany({
      where: { indexVersion: active },
      select: { id: true, contentHash: true },
    });
    for (const row of rows) hashes.set(row.id, row.contentHash);
    covered = await coveredIds(db, active, embedder.model);
  }
  const needed = chunks.filter(
    (chunk) =>
      hashes.get(chunk.id) !== chunk.contentHash || !covered.has(chunk.id),
  );
  return embedChunks(embedder, needed);
}

async function embedChunks(
  embedder: Embedder,
  chunks: readonly KbChunk[],
): Promise<Map<string, number[]>> {
  const vectors = await embedTexts(
    embedder,
    chunks.map((chunk) => chunk.indexText),
    "document",
  );
  return new Map(chunks.map((chunk, i) => [vectorKey(chunk), vectors[i]]));
}

export interface ReindexOptions {
  // Embeds changed, added and uncovered chunks; ranks the check with hybrid.
  embedder?: Embedder;
}

export async function reindexKb(
  db: PrismaClient,
  chunks: readonly KbChunk[],
  checks: RetrievalChecks,
  now: Date,
  options: ReindexOptions = {},
): Promise<ReindexResult> {
  assertChunks(chunks);
  const knownIds = new Set(chunks.map((chunk) => chunk.id));
  const { embedder } = options;
  const embedded = embedder
    ? await embedBeforeLock(db, chunks, embedder)
    : new Map<string, number[]>();
  const queries = await prepareChecks(checks, embedder);

  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${KB_LOCK_KEY}::bigint)`;

    const state = await tx.kbIndexState.findUnique({ where: { id: 1 } });
    const active = state?.activeVersion ?? null;
    const activeRows =
      active === null
        ? []
        : await tx.faqChunk.findMany({
            where: { indexVersion: active },
            select: { id: true, contentHash: true },
          });
    const activeHash = new Map(activeRows.map((r) => [r.id, r.contentHash]));

    const unchangedIds: string[] = [];
    const toWrite: KbChunk[] = [];
    let changed = 0;
    for (const chunk of chunks) {
      const hash = activeHash.get(chunk.id);
      if (hash === chunk.contentHash) {
        unchangedIds.push(chunk.id);
      } else {
        if (hash !== undefined) changed += 1;
        toWrite.push(chunk);
      }
    }
    const added = toWrite.length - changed;
    const removed = activeRows.filter((r) => !knownIds.has(r.id)).length;

    // Unchanged chunks with no vector for the embedder's model.
    const covered =
      embedder && active !== null
        ? await coveredIds(tx, active, embedder.model)
        : new Set<string>();
    const uncovered = embedder
      ? chunks.filter(
          (chunk) => unchangedIds.includes(chunk.id) && !covered.has(chunk.id),
        )
      : [];

    if (
      active !== null &&
      toWrite.length === 0 &&
      removed === 0 &&
      uncovered.length === 0
    ) {
      await runChecks(tx, checks, queries, active, knownIds, embedder);
      return { upToDate: true, version: active, checks: checks.checks.length };
    }

    const [{ version }] = await tx.$queryRaw<{ version: number }[]>`
      SELECT (GREATEST(
        COALESCE((SELECT max(index_version) FROM faq_chunks), 0),
        COALESCE((SELECT active_version FROM kb_index_state WHERE id = 1), 0)
      ) + 1)::int AS version`;

    // Unchanged rows keep every column, updated_at and tsv included.
    if (active !== null && unchangedIds.length > 0) {
      await tx.$executeRaw`
        INSERT INTO faq_chunks
          (index_version, id, source, section_path, text, content_hash, updated_at, tsv)
        SELECT ${version}, id, source, section_path, text, content_hash, updated_at, tsv
          FROM faq_chunks
         WHERE index_version = ${active}
           AND id IN (${Prisma.join(unchangedIds)})`;
    }

    if (toWrite.length > 0) {
      await tx.faqChunk.createMany({
        data: toWrite.map((chunk) => ({
          indexVersion: version,
          id: chunk.id,
          source: chunk.source,
          sectionPath: chunk.sectionPath,
          text: chunk.text,
          contentHash: chunk.contentHash,
          updatedAt: now,
        })),
      });

      // Section path words weigh A, the text D (ts_rank's default weights).
      await tx.$executeRaw`
        UPDATE faq_chunks
           SET tsv = setweight(to_tsvector('english', array_to_string(section_path, ' ')), 'A')
                  || setweight(to_tsvector('english', text), 'D')
         WHERE index_version = ${version}
           AND id IN (${Prisma.join(toWrite.map((chunk) => chunk.id))})`;
    }

    // Unchanged chunks keep their vectors, for every model.
    if (active !== null && unchangedIds.length > 0) {
      await tx.$executeRaw`
        INSERT INTO faq_embeddings (index_version, chunk_id, model, embedding)
        SELECT ${version}, chunk_id, model, embedding
          FROM faq_embeddings
         WHERE index_version = ${active}
           AND chunk_id IN (${Prisma.join(unchangedIds)})`;
    }

    if (embedder) {
      const toEmbed = [...toWrite, ...uncovered];
      const leftovers = toEmbed.filter((c) => !embedded.has(vectorKey(c)));
      if (leftovers.length > 0) {
        for (const [key, vector] of await embedChunks(embedder, leftovers)) {
          embedded.set(key, vector);
        }
      }
      if (toEmbed.length > 0) {
        await tx.$executeRaw`
          INSERT INTO faq_embeddings (index_version, chunk_id, model, embedding)
          VALUES ${Prisma.join(
            toEmbed.map(
              (chunk) =>
                Prisma.sql`(${version}, ${chunk.id}, ${embedder.model}, ${toVectorLiteral(embedded.get(vectorKey(chunk))!)}::vector)`,
            ),
          )}`;
      }
    }

    await runChecks(tx, checks, queries, version, knownIds, embedder);

    await tx.kbIndexState.upsert({
      where: { id: 1 },
      create: { id: 1, activeVersion: version, updatedAt: now },
      update: { activeVersion: version, updatedAt: now },
    });

    const { count } = await tx.faqChunk.deleteMany({
      where: { indexVersion: { not: version } },
    });

    return {
      upToDate: false,
      version,
      unchanged: unchangedIds.length,
      changed,
      added,
      removed,
      checks: checks.checks.length,
      pruned: count,
    };
  }, TRANSACTION);
}
