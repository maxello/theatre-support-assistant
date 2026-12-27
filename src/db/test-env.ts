// Test env loader and test database guard (SPEC §5.9). Used by `npm run
// test:db` (Vitest globalSetup and setupFiles); e2e reuses it from US-1.
// Tests may only ever run against the database `theatre_test`, which exists
// only on the Neon `test` branch.

import { databaseUrlProblem, readEnvFile } from "./database-guard";

export const TEST_ENV_FILE = ".env.test";
export const TEST_DATABASE_NAME = "theatre_test";

// Loads the test env file into process.env. Its values override the shell, so
// a DATABASE_URL exported in the terminal can't redirect tests elsewhere.
// A missing file is an error (fail closed). Messages never include values.
export function loadTestEnv(file: string = TEST_ENV_FILE): void {
  const read = readEnvFile(file);
  if ("code" in read) {
    throw new Error(`Test env file ${file} could not be read (${read.code}).`);
  }
  for (const [key, value] of Object.entries(read.values)) {
    process.env[key] = value;
  }
}

// Refuses unless every database URL targets `theatre_test`. Messages name
// only the variable and the reason: never the URL, its parts, or the
// database name that was found.
export function assertTestDatabaseUrls(
  env: Record<string, string | undefined>,
): void {
  const problem = databaseUrlProblem(env, TEST_DATABASE_NAME);
  if (problem) {
    throw new Error(
      `Test database guard: ${problem}. Tests run only against the database ${TEST_DATABASE_NAME}.`,
    );
  }
}

// Load the test env file, then guard it. Call before anything connects. Also
// forces the FTS backend over the shell and the file, so no test process and
// none of its children can call OpenAI (Decision log "US-14c scope" (3)).
export function prepareTestDatabaseEnv(file: string = TEST_ENV_FILE): void {
  loadTestEnv(file);
  process.env.FAQ_BACKEND = "fts";
  assertTestDatabaseUrls(process.env);
}
