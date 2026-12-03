// Vitest globalSetup for the `db` project (`npm run test:db`): load and guard
// the test env, then apply migrations to `theatre_test` with
// `prisma migrate deploy` over the direct URL (DATABASE_URL_UNPOOLED).
// The e2e global setup reuses migrateTestDatabase (US-1).

import { execFileSync } from "node:child_process";
import path from "node:path";
import { assertTestDatabaseUrls, prepareTestDatabaseEnv } from "./test-env";

// Applies pending migrations with the given env, guarding the exact env
// object the child process receives.
export function migrateTestDatabase(env: NodeJS.ProcessEnv): void {
  const childEnv = { ...env };
  assertTestDatabaseUrls(childEnv);

  const prismaCli = path.join(
    process.cwd(),
    "node_modules",
    "prisma",
    "build",
    "index.js",
  );
  execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    env: childEnv,
    stdio: "inherit",
  });
}

export default function setup(): void {
  prepareTestDatabaseEnv();
  migrateTestDatabase(process.env);
}
