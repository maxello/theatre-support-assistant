// Vitest globalSetup for the `db` project (`npm run test:db`): load and guard
// the test env, apply migrations to `theatre_test` with `prisma migrate
// deploy` over the direct URL (DATABASE_URL_UNPOOLED), then clear
// usage_counters, so demo limits never carry over from an earlier run on the
// same day (US-9a, plan D1). The e2e global setup reuses both helpers.

import { execFileSync } from "node:child_process";
import path from "node:path";
import { assertTestDatabaseUrls, prepareTestDatabaseEnv } from "./test-env";

const prismaCli = () =>
  path.join(process.cwd(), "node_modules", "prisma", "build", "index.js");

// Applies pending migrations with the given env, guarding the exact env
// object the child process receives.
export function migrateTestDatabase(env: NodeJS.ProcessEnv): void {
  const childEnv = { ...env };
  assertTestDatabaseUrls(childEnv);

  execFileSync(process.execPath, [prismaCli(), "migrate", "deploy"], {
    env: childEnv,
    stdio: "inherit",
  });
}

// Deletes every usage_counters row of the test database, guarding the exact
// env object the child process receives.
export function clearUsageCounters(env: NodeJS.ProcessEnv): void {
  const childEnv = { ...env };
  assertTestDatabaseUrls(childEnv);

  execFileSync(process.execPath, [prismaCli(), "db", "execute", "--stdin"], {
    env: childEnv,
    input: "DELETE FROM usage_counters;",
    stdio: ["pipe", "inherit", "inherit"],
  });
}

export default function setup(): void {
  prepareTestDatabaseEnv();
  migrateTestDatabase(process.env);
  clearUsageCounters(process.env);
}
