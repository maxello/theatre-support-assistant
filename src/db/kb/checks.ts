// The retrieval check of the reindex (SPEC §7.5; Decision log "Incremental
// reindex"; US-13): kb/retrieval-checks.json lists English questions with
// the chunk ids expected in their top FAQ_TOP_K results. This module holds
// the file's schema, its parsing and the pure evaluation of one question;
// the search itself runs in src/server/kb-reindex.ts.

import { readFileSync } from "node:fs";
import { z } from "zod";

export const RETRIEVAL_CHECKS_FILE = "kb/retrieval-checks.json";

const RetrievalCheck = z.strictObject({
  // As long as a search_faq query (FAQ_QUERY_MAX).
  question: z.string().trim().min(1).max(300),
  expectedIds: z
    .array(z.string().min(1))
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "expectedIds must be unique",
    }),
});
export type RetrievalCheck = z.infer<typeof RetrievalCheck>;

const RetrievalChecksSchema = z.strictObject({
  checks: z.array(RetrievalCheck).min(1),
});
export type RetrievalChecks = z.infer<typeof RetrievalChecksSchema>;

// One failing question: what was expected and what the search returned.
export interface CheckFailure {
  question: string;
  expectedIds: string[];
  returnedIds: string[];
  // Expected ids in the index but not among the returned ids.
  missingIds: string[];
  // Expected ids that are not in the index at all.
  notInIndex: string[];
}

// A malformed or unreadable checks file: `<file>: <reason>`.
export class KbChecksError extends Error {
  name = "KbChecksError";
  constructor(source: string, reason: string) {
    super(`${source}: ${reason}`);
  }
}

export function parseRetrievalChecks(
  source: string,
  text: string,
): RetrievalChecks {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new KbChecksError(source, "invalid JSON");
  }
  const parsed = RetrievalChecksSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    throw new KbChecksError(source, `${where}: ${issue.message}`);
  }
  return parsed.data;
}

export function readRetrievalChecks(
  file: string = RETRIEVAL_CHECKS_FILE,
): RetrievalChecks {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
    throw new KbChecksError(file, `cannot read (${code})`);
  }
  return parseRetrievalChecks(file, text);
}

// null when every expected id is among `rankedIds` (already cut to top-k).
export function evaluateCheck(
  check: RetrievalCheck,
  rankedIds: readonly string[],
  knownIds: ReadonlySet<string>,
): CheckFailure | null {
  const notInIndex = check.expectedIds.filter((id) => !knownIds.has(id));
  const missingIds = check.expectedIds.filter(
    (id) => knownIds.has(id) && !rankedIds.includes(id),
  );
  if (notInIndex.length === 0 && missingIds.length === 0) return null;
  return {
    question: check.question,
    expectedIds: [...check.expectedIds],
    returnedIds: [...rankedIds],
    missingIds,
    notInIndex,
  };
}
