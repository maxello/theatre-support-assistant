// Vitest globalSetup for the `db` project (`npm run test:db`): load and guard
// the test env, apply migrations to `theatre_test` with `prisma migrate
// deploy` over the direct URL (DATABASE_URL_UNPOOLED), then clear
// usage_counters, so demo limits never carry over from an earlier run on the
// same day (US-9a, plan D1), and the rows an interrupted DB test run left
// behind; then reindex the knowledge base (US-13). The e2e global setup
// reuses these helpers.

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

// Runs SQL that changes usage_counters on the test database, for e2e specs
// that reach a demo limit with real counter rows (US-9b, plan D8). The
// caller builds the SQL from constants and checked values only. Guards the
// exact env object the child process receives.
export function addUsage(env: NodeJS.ProcessEnv, sql: string): void {
  const childEnv = { ...env };
  assertTestDatabaseUrls(childEnv);

  execFileSync(process.execPath, [prismaCli(), "db", "execute", "--stdin"], {
    env: childEnv,
    input: sql,
    stdio: ["pipe", "inherit", "inherit"],
  });
}

// Runs SQL on the test database, for e2e specs that write rows no API
// writes yet: an operator reply or a resolved handoff (US-16b, plan answer
// 3). The caller builds the SQL from constants and checked UUIDs only.
// Guards the exact env object the child process receives.
export function runTestSql(env: NodeJS.ProcessEnv, sql: string): void {
  const childEnv = { ...env };
  assertTestDatabaseUrls(childEnv);

  execFileSync(process.execPath, [prismaCli(), "db", "execute", "--stdin"], {
    env: childEnv,
    input: sql,
    stdio: ["pipe", "inherit", "inherit"],
  });
}

// Tag of the rows created by the DB tests: hall keys and user display names
// start with it (schema.db.test.ts `us3a-<run>-`, seed/apply.db.test.ts
// `us3a-seed-<id>`).
const TEST_ROW_TAG = "us3a-";

// Deletes every row tagged by the DB tests that an interrupted run left in
// the test database, in foreign-key order: tickets, then events and seats of
// tagged halls, then those halls and tagged users. Guards the exact env
// object the child process receives.
export function clearLeftoverTestRows(env: NodeJS.ProcessEnv): void {
  const childEnv = { ...env };
  assertTestDatabaseUrls(childEnv);

  const tagged = `'${TEST_ROW_TAG}%'`;
  const taggedHalls = `SELECT id FROM halls WHERE "key" LIKE ${tagged}`;
  const sql = `
DELETE FROM event_tickets
 WHERE event_id IN (SELECT id FROM events WHERE hall_id IN (${taggedHalls}))
    OR seat_id IN (SELECT id FROM seats WHERE hall_id IN (${taggedHalls}))
    OR user_id IN (SELECT id FROM users WHERE display_name LIKE ${tagged});
DELETE FROM events WHERE hall_id IN (${taggedHalls});
DELETE FROM seats WHERE hall_id IN (${taggedHalls});
DELETE FROM halls WHERE "key" LIKE ${tagged};
DELETE FROM users WHERE display_name LIKE ${tagged};
`;

  execFileSync(process.execPath, [prismaCli(), "db", "execute", "--stdin"], {
    env: childEnv,
    input: sql,
    stdio: ["pipe", "inherit", "inherit"],
  });
}

// Indexes the knowledge base into theatre_test with `npm run reindex`'s
// script, retrieval check included (US-13; Decision log "Incremental
// reindex"), guarding the exact env object the child process receives.
// Always FTS, never OpenAI (US-14c).
export function loadTestKnowledgeBase(env: NodeJS.ProcessEnv): void {
  const childEnv = { ...env, FAQ_BACKEND: "fts" };
  assertTestDatabaseUrls(childEnv);

  const tsxCli = path.join(
    process.cwd(),
    "node_modules",
    "tsx",
    "dist",
    "cli.mjs",
  );
  execFileSync(process.execPath, [tsxCli, "scripts/reindex.ts"], {
    env: childEnv,
    stdio: "inherit",
  });
}

export default function setup(): void {
  prepareTestDatabaseEnv();
  migrateTestDatabase(process.env);
  clearUsageCounters(process.env);
  clearLeftoverTestRows(process.env);
  loadTestKnowledgeBase(process.env);
}
