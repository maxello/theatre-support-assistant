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

export function createFaqData(db: PrismaClient): FaqData {
  return {
    search: (query, limit) => searchFaqChunks(db, query, limit),
  };
}
