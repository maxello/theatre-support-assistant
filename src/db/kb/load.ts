// Full FAQ index load (SPEC §7.5 last bullet; Decision log "FAQ index
// load"; US-11a). Until US-13's incremental reindex: every run writes the
// whole knowledge base as a new index_version, fills its tsv, switches
// kb_index_state.active_version and deletes every other version, all in
// one transaction. A failure rolls back and leaves the previous version
// active. Two runs at once (two preview builds share the Neon `preview`
// branch) are serialised by an advisory lock. Takes the client and the
// clock as arguments: no next/*, no env.

import type { PrismaClient } from "@/generated/prisma/client";
import type { KbChunk } from "./chunk";

export interface KbLoadSummary {
  version: number;
  chunks: number;
  // Rows of older versions deleted.
  pruned: number;
}

// Serialises concurrent loads; separate from the seed's key (7_302_551).
const KB_LOCK_KEY = 7_302_552;

const TRANSACTION = { maxWait: 10_000, timeout: 30_000 };

export async function loadKbIndex(
  db: PrismaClient,
  chunks: readonly KbChunk[],
  now: Date,
): Promise<KbLoadSummary> {
  // An empty load would leave an empty active index.
  if (chunks.length === 0) {
    throw new Error("The knowledge base has no chunks to load");
  }
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${KB_LOCK_KEY}::bigint)`;

    const [{ version }] = await tx.$queryRaw<{ version: number }[]>`
      SELECT (GREATEST(
        COALESCE((SELECT max(index_version) FROM faq_chunks), 0),
        COALESCE((SELECT active_version FROM kb_index_state WHERE id = 1), 0)
      ) + 1)::int AS version`;

    await tx.faqChunk.createMany({
      data: chunks.map((chunk) => ({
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
       WHERE index_version = ${version}`;

    await tx.kbIndexState.upsert({
      where: { id: 1 },
      create: { id: 1, activeVersion: version, updatedAt: now },
      update: { activeVersion: version, updatedAt: now },
    });

    const { count } = await tx.faqChunk.deleteMany({
      where: { indexVersion: { not: version } },
    });

    return { version, chunks: chunks.length, pruned: count };
  }, TRANSACTION);
}
