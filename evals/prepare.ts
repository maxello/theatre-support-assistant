// The database preparation before a run (US-19a AC2): migrate, delete the
// last run's data, seed, reindex. The first step that touches the database.

import { execFileSync } from "node:child_process";
import path from "node:path";
import { assertEvalsDatabaseUrls } from "./env";

export interface PrepareSteps {
  migrate(): void | Promise<void>;
  clean(): Promise<unknown>;
  seed(now: Date): Promise<unknown>;
  reindex(now: Date): Promise<unknown>;
}

export async function prepareDatabase(
  steps: PrepareSteps,
  now: Date,
): Promise<void> {
  await steps.migrate();
  await steps.clean();
  await steps.seed(now);
  await steps.reindex(now);
}

// `prisma migrate deploy` failed; the message holds only Prisma's code.
export class MigrationError extends Error {
  name = "MigrationError";
}

export type ExecFile = (
  file: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; stdio: "pipe" },
) => unknown;

const prismaCode = (error: unknown): string | null => {
  const { stdout, stderr } = (error ?? {}) as Record<string, unknown>;
  return /\bP\d{4}\b/.exec(`${stderr ?? ""}\n${stdout ?? ""}`)?.[0] ?? null;
};

// Applies pending migrations, guarding the exact env object the child
// process receives. Its output is captured, not shown: it names the host.
export function runMigrations(
  env: NodeJS.ProcessEnv,
  exec: ExecFile = execFileSync,
): void {
  const childEnv = { ...env };
  assertEvalsDatabaseUrls(childEnv);
  const cli = path.join(
    process.cwd(),
    "node_modules",
    "prisma",
    "build",
    "index.js",
  );
  try {
    exec(process.execPath, [cli, "migrate", "deploy"], {
      env: childEnv,
      stdio: "pipe",
    });
  } catch (error) {
    throw new MigrationError(
      `prisma migrate deploy failed (${prismaCode(error) ?? "no Prisma code"}).`,
    );
  }
}
