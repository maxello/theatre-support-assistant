// Vitest globalSetup for the `db` project (`npm run test:db`): load and guard
// the test env, then apply migrations to `theatre_test` with
// `prisma migrate deploy` over the direct URL (DATABASE_URL_UNPOOLED).

import { execFileSync } from "node:child_process";
import path from "node:path";
import { assertTestDatabaseUrls, prepareTestDatabaseEnv } from "./test-env";

export default function setup(): void {
  prepareTestDatabaseEnv();

  // Guard the exact env object the child process receives.
  const childEnv = { ...process.env };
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
