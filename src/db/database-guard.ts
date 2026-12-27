// Env file loader and database guard shared by the test database
// (test-env.ts) and the evals (evals/env.ts; US-19a). The callers word their
// own errors: nothing here returns a value read from the env, only variable
// names and reasons.

import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

// Pooled URL (runtime client) and direct URL (Prisma CLI).
const DATABASE_URL_VARIABLES = ["DATABASE_URL", "DATABASE_URL_UNPOOLED"];

// The file's variables, or the error code when it cannot be read.
export function readEnvFile(
  file: string,
): { values: Record<string, string | undefined> } | { code: string } {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    return { code: (error as NodeJS.ErrnoException).code ?? "read error" };
  }
  return { values: parseEnv(text) };
}

// The first database URL that does not target `databaseName`, as "<variable>
// <reason>", or null when all of them do. Never the URL, its parts, or the
// database name that was found.
export function databaseUrlProblem(
  env: Record<string, string | undefined>,
  databaseName: string,
): string | null {
  for (const variable of DATABASE_URL_VARIABLES) {
    const reason = refusalReason(env[variable], databaseName);
    if (reason) return `${variable} ${reason}`;
  }
  return null;
}

function refusalReason(
  value: string | undefined,
  databaseName: string,
): string | null {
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
  if (database !== databaseName) {
    return `does not point at the database ${databaseName}`;
  }
  return null;
}
