// The evals env file and the database guard (SPEC §10.2; US-19a). Evals run
// only on `theatre_evals`, with keys only from their own env file (Decision
// log "US-19a plan review"). Messages name variables, never values.

import { databaseUrlProblem, readEnvFile } from "@/db/database-guard";
import { EVALS_DATABASE_NAME, EVALS_ENV_FILE } from "./settings";

export class EvalsEnvError extends Error {
  name = "EvalsEnvError";
}

// Dropped from the shell before the file is loaded. The Anthropic SDK reads
// more than its key from the environment (base URL, auth token, headers).
const FILE_ONLY = new Set(["OPENAI_API_KEY", "FAQ_BACKEND", "CHAT_MODEL"]);
const isFileOnly = (name: string) =>
  name.startsWith("ANTHROPIC_") || FILE_ONLY.has(name);

export function assertEvalsDatabaseUrls(
  env: Record<string, string | undefined>,
): void {
  const problem = databaseUrlProblem(env, EVALS_DATABASE_NAME);
  if (problem) {
    throw new EvalsEnvError(
      `Evals database guard: ${problem}. Evals run only against the database ${EVALS_DATABASE_NAME}.`,
    );
  }
}

// Loads the file into process.env over the shell, then guards the result.
export function prepareEvalsEnv(file: string = EVALS_ENV_FILE): void {
  const read = readEnvFile(file);
  if ("code" in read) {
    throw new EvalsEnvError(
      `Evals env file ${file} could not be read (${read.code}).`,
    );
  }
  for (const name of Object.keys(process.env)) {
    // Windows env names have no case.
    if (isFileOnly(name.toUpperCase())) delete process.env[name];
  }
  for (const [name, value] of Object.entries(read.values)) {
    process.env[name] = value;
  }
  assertEvalsDatabaseUrls(process.env);
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new EvalsEnvError(`ANTHROPIC_API_KEY is missing in ${file}.`);
  }
  if (process.env.CHAT_MODEL === "stub") {
    throw new EvalsEnvError(
      "CHAT_MODEL=stub is refused: evals run the real model.",
    );
  }
}
