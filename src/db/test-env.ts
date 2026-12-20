// Test env loader and test database guard (SPEC §5.9). Used by `npm run
// test:db` (Vitest globalSetup and setupFiles); e2e reuses it from US-1.
// Tests may only ever run against the database `theatre_test`, which exists
// only on the Neon `test` branch.

import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

export const TEST_ENV_FILE = ".env.test";
export const TEST_DATABASE_NAME = "theatre_test";

// Pooled URL (runtime client) and direct URL (Prisma CLI).
const DATABASE_URL_VARIABLES = ["DATABASE_URL", "DATABASE_URL_UNPOOLED"];

// Loads the test env file into process.env. Its values override the shell, so
// a DATABASE_URL exported in the terminal can't redirect tests elsewhere.
// A missing file is an error (fail closed). Messages never include values.
export function loadTestEnv(file: string = TEST_ENV_FILE): void {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "read error";
    throw new Error(`Test env file ${file} could not be read (${code}).`);
  }
  for (const [key, value] of Object.entries(parseEnv(text))) {
    process.env[key] = value;
  }
}

// Refuses unless every database URL targets `theatre_test`. Messages name
// only the variable and the reason: never the URL, its parts, or the
// database name that was found.
export function assertTestDatabaseUrls(
  env: Record<string, string | undefined>,
): void {
  for (const variable of DATABASE_URL_VARIABLES) {
    const reason = refusalReason(env[variable]);
    if (reason) {
      throw new Error(
        `Test database guard: ${variable} ${reason}. Tests run only against the database ${TEST_DATABASE_NAME}.`,
      );
    }
  }
}

function refusalReason(value: string | undefined): string | null {
  if (!value) return "is missing";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "is not a valid URL";
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    return "is not a postgres URL";
  }
  let database: string;
  try {
    database = decodeURIComponent(url.pathname.slice(1));
  } catch {
    return "has an invalid database name";
  }
  if (database !== TEST_DATABASE_NAME) {
    return `does not point at the database ${TEST_DATABASE_NAME}`;
  }
  return null;
}

// Load the test env file, then guard it. Call before anything connects. Also
// forces the FTS backend over the shell and the file, so no test process and
// none of its children can call OpenAI (Decision log "US-14c scope" (3)).
export function prepareTestDatabaseEnv(file: string = TEST_ENV_FILE): void {
  loadTestEnv(file);
  process.env.FAQ_BACKEND = "fts";
  assertTestDatabaseUrls(process.env);
}
