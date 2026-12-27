import { describe, expect, it, vi } from "vitest";
import {
  MigrationError,
  prepareDatabase,
  runMigrations,
  type ExecFile,
} from "./prepare";
import { EvalsEnvError } from "./env";
import { EVAL_NOW } from "./settings";

// US-19a AC2: migrate, clean, seed, reindex, in this order, on a guarded
// database.

const HOST = "ep-zz-host-4b2d.neon.tech";
const url = (database: string) => `postgresql://u:p@${HOST}/${database}`;
const guardedEnv = () => ({
  ...process.env,
  DATABASE_URL: url("theatre_evals"),
  DATABASE_URL_UNPOOLED: url("theatre_evals"),
});

const STEPS = ["migrate", "clean", "seed", "reindex"] as const;

function recordingSteps(failing?: (typeof STEPS)[number]) {
  const calls: unknown[][] = [];
  const step =
    (name: (typeof STEPS)[number]) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args]);
      if (name === failing) throw new Error(`${name} broke`);
    };
  return {
    calls,
    steps: {
      migrate: step("migrate"),
      clean: step("clean"),
      seed: step("seed"),
      reindex: step("reindex"),
    },
  };
}

describe("prepareDatabase", () => {
  it("runs the steps in order with the same now", async () => {
    const { calls, steps } = recordingSteps();
    await prepareDatabase(steps, EVAL_NOW);
    expect(calls).toEqual([
      ["migrate"],
      ["clean"],
      ["seed", EVAL_NOW],
      ["reindex", EVAL_NOW],
    ]);
  });

  it.each(STEPS)("stops when %s fails", async (failing) => {
    const { calls, steps } = recordingSteps(failing);
    await expect(prepareDatabase(steps, EVAL_NOW)).rejects.toThrow(
      `${failing} broke`,
    );
    expect(calls.map(([name]) => name)).toEqual(
      STEPS.slice(0, STEPS.indexOf(failing) + 1),
    );
  });
});

describe("runMigrations", () => {
  it("runs prisma migrate deploy with the guarded env and captured output", () => {
    const exec = vi.fn<ExecFile>();
    const env = guardedEnv();
    runMigrations(env, exec);
    expect(exec).toHaveBeenCalledTimes(1);
    const [file, args, options] = exec.mock.calls[0];
    expect(file).toBe(process.execPath);
    expect(args.slice(-2)).toEqual(["migrate", "deploy"]);
    expect(options.stdio).toBe("pipe");
    expect(options.env.DATABASE_URL_UNPOOLED).toBe(env.DATABASE_URL_UNPOOLED);
  });

  it("refuses another database before starting anything", () => {
    const exec = vi.fn<ExecFile>();
    expect(() =>
      runMigrations(
        { ...guardedEnv(), DATABASE_URL_UNPOOLED: url("theatre_test") },
        exec,
      ),
    ).toThrow(EvalsEnvError);
    expect(exec).not.toHaveBeenCalled();
  });

  it("keeps only Prisma's error code", () => {
    const exec = vi.fn<ExecFile>(() => {
      throw Object.assign(new Error(`Command failed at ${HOST}`), {
        stderr: Buffer.from(`Error: P1001 Can't reach server at ${HOST}`),
      });
    });
    let error: unknown;
    try {
      runMigrations(guardedEnv(), exec);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(MigrationError);
    expect((error as Error).message).toContain("P1001");
    expect(String((error as Error).stack)).not.toContain(HOST);
    expect((error as Error).cause).toBeUndefined();
  });
});
