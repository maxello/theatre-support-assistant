// `npm run reindex`: incremental reindex of the knowledge base (kb/*.md)
// into the database in .env, with the retrieval check of
// kb/retrieval-checks.json (SPEC §7.5; Decision log "Incremental reindex";
// US-13). `vercel-build` runs it after the seed, and the `db` and e2e
// global setups run it on theatre_test. A failed check exits 1 and leaves
// the active index as it was.
//
// Errors never print a URL or a secret: a markdown or checks file error
// names the file; any other error prints only its name and Prisma code.

import { getDb } from "@/db/client";
import { KbChecksError, readRetrievalChecks } from "@/db/kb/checks";
import { KbFormatError } from "@/db/kb/chunk";
import { chunkKb, readKbFiles } from "@/db/kb/files";
import {
  KbReindexError,
  ReindexCheckError,
  reindexKb,
} from "@/server/kb-reindex";

// A missing file is fine when the variables are already set (e.g. Vercel).
try {
  process.loadEnvFile(".env");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

async function main(): Promise<void> {
  const files = readKbFiles("kb");
  if (files.length === 0) throw new KbReindexError("no kb/*.md files found");
  const chunks = chunkKb(files);
  const checks = readRetrievalChecks();

  const db = getDb();
  try {
    const result = await reindexKb(db, chunks, checks, new Date());
    if (result.upToDate) {
      console.log(
        `FAQ index is up to date (version ${result.version}); ${result.checks} checks passed.`,
      );
    } else {
      console.log(
        `FAQ index version ${result.version} is active: ${result.unchanged} unchanged, ${result.changed} changed, ${result.added} added, ${result.removed} removed; ${result.checks} checks passed.`,
      );
    }
  } finally {
    await db.$disconnect();
  }
}

const list = (ids: readonly string[]) => `[${ids.join(", ")}]`;

function describeError(error: unknown): string {
  if (error instanceof ReindexCheckError) {
    const lines = error.failures.map((f) => {
      const notInIndex =
        f.notInIndex.length > 0
          ? `; not in the index: ${list(f.notInIndex)}`
          : "";
      return `- ${JSON.stringify(f.question)}: expected ${list(f.expectedIds)}; got ${list(f.returnedIds)}${notInIndex}`;
    });
    return [`${error.message}; the active index is unchanged.`, ...lines].join(
      "\n",
    );
  }
  if (
    error instanceof KbFormatError ||
    error instanceof KbChecksError ||
    error instanceof KbReindexError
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
  console.error(`Reindex failed: ${describeError(error)}`);
  process.exitCode = 1;
});
