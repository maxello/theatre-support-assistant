// `npm run kb:load`: loads the knowledge base (kb/*.md) into a new FAQ
// index version of the database in .env and makes it active (SPEC §7.5
// last bullet; Decision log "FAQ index load"; US-11a). `vercel-build` runs
// it after the seed, and the `db` and e2e global setups run it on
// theatre_test. US-13 replaces it with the incremental `reindex`.
//
// Errors never print a URL or a secret: a markdown error names the file
// and line; any other error prints only its name and Prisma code.

import { getDb } from "@/db/client";
import { KbFormatError } from "@/db/kb/chunk";
import { chunkKb, readKbFiles } from "@/db/kb/files";
import { loadKbIndex } from "@/db/kb/load";

// A missing file is fine when the variables are already set (e.g. Vercel).
try {
  process.loadEnvFile(".env");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

class KbLoadError extends Error {
  name = "KbLoadError";
}

async function main(): Promise<void> {
  const files = readKbFiles("kb");
  if (files.length === 0) throw new KbLoadError("no kb/*.md files found");
  const chunks = chunkKb(files);

  const db = getDb();
  try {
    const summary = await loadKbIndex(db, chunks, new Date());
    console.log(
      `FAQ index version ${summary.version} is active: ${summary.chunks} chunks from ${files.length} files; ${summary.pruned} old rows pruned.`,
    );
  } finally {
    await db.$disconnect();
  }
}

function describeError(error: unknown): string {
  if (error instanceof KbFormatError || error instanceof KbLoadError) {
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
  console.error(`KB load failed: ${describeError(error)}`);
  process.exitCode = 1;
});
