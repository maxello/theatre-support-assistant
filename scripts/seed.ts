// `npm run seed`: applies the seed (SPEC §3.5) to the database in .env (the
// Neon `dev` branch while developing). The clock defaults to the current
// time; `npm run seed -- --now <ISO instant>` overrides it for manual checks.
// Prints the counts on success and the full error on failure.

import { parseArgs } from "node:util";
import { z } from "zod";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";

// A missing file is fine when the variables are already set (e.g. CI).
try {
  process.loadEnvFile(".env");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

const NowArg = z.iso.datetime({ offset: true });

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { now: { type: "string" } },
    strict: true,
  });
  const now =
    values.now === undefined ? new Date() : new Date(NowArg.parse(values.now));

  const db = getDb();
  try {
    const summary = await applySeed(db, now);
    console.log(`Seeded for now = ${now.toISOString()}`);
    console.table(summary);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error("Seed failed:", error);
  process.exitCode = 1;
});
