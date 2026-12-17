// Playwright global setup (SPEC §5.9, e2e skill): guard the test env, apply
// migrations to theatre_test, clear usage_counters and the rows interrupted
// DB test runs left behind, then seed it with the
// real time captured once per run and reindex the knowledge base (US-13) (the server runs on the real clock). Specs read that instant from
// E2E_SEED_NOW and take expectations from planSeed(seedNow).

import { execFileSync } from "node:child_process";
import path from "node:path";
import {
  assertTestDatabaseUrls,
  prepareTestDatabaseEnv,
} from "../src/db/test-env";
import {
  clearLeftoverTestRows,
  clearUsageCounters,
  loadTestKnowledgeBase,
  migrateTestDatabase,
} from "../src/db/test-global-setup";

export default function globalSetup(): void {
  prepareTestDatabaseEnv();
  migrateTestDatabase(process.env);
  // Demo limits start from zero on every run (US-9a, plan D1).
  clearUsageCounters(process.env);
  // A leftover tagged "Test event" would show up in the event cards.
  clearLeftoverTestRows(process.env);

  const seedNow = new Date().toISOString();
  const childEnv = { ...process.env };
  assertTestDatabaseUrls(childEnv);
  const tsxCli = path.join(
    process.cwd(),
    "node_modules",
    "tsx",
    "dist",
    "cli.mjs",
  );
  execFileSync(
    process.execPath,
    [tsxCli, "scripts/seed.ts", "--now", seedNow],
    { env: childEnv, stdio: "inherit" },
  );

  // The FAQ index for search_faq (US-13), after the seed as in vercel-build.
  loadTestKnowledgeBase(process.env);

  process.env.E2E_SEED_NOW = seedNow;
}
