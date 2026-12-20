import { inspect } from "node:util";
import { NextRequest, type NextResponse } from "next/server";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import type { SeedSummary } from "@/db/seed/apply";
import type { PrismaClient } from "@/generated/prisma/client";
import type { CleanupSummary } from "./cleanup";
import { handleDailyCron, type CronDeps } from "./cron-handlers";

// US-3b: GET /api/cron/daily (SPEC §5.7, §8.4). The handler gets the client
// factory, clock, secret, seed and cleanup injected; here all are stubs.

const CRON_URL = "http://localhost:3000/api/cron/daily";
const NOW = new Date("2027-01-13T12:00:00Z");
const SECRET = "s3cret-value-for-tests-0123456789";

const DB = { stub: "db" } as unknown as PrismaClient;

const SEED_SUMMARY: SeedSummary = {
  users: { created: 0, updated: 0, deleted: 0 },
  halls: { created: 0, updated: 0, deleted: 0 },
  seats: { created: 0, updated: 0, deleted: 0 },
  events: { created: 2, updated: 0, deleted: 3 },
  eventTickets: { created: 7, updated: 0, deleted: 9 },
  supportTickets: { created: 0, updated: 0, deleted: 0 },
};
const CLEANUP_SUMMARY: CleanupSummary = { sessions: 4, visitors: 1 };

// A connection string in an error message must never reach the logs.
const LEAK = "postgres://user:pw@leak-host.example/db";

function request(authorization?: string): NextRequest {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers.authorization = authorization;
  return new NextRequest(CRON_URL, { method: "GET", headers });
}

function makeDeps(overrides: Partial<CronDeps> = {}) {
  const getDb = vi.fn<CronDeps["getDb"]>(() => DB);
  const seed = vi.fn<CronDeps["seed"]>(async () => SEED_SUMMARY);
  const cleanup = vi.fn<CronDeps["cleanup"]>(async () => CLEANUP_SUMMARY);
  const deps: CronDeps = {
    getDb,
    now: NOW,
    secret: SECRET,
    seed,
    cleanup,
    ...overrides,
  };
  return deps as CronDeps & {
    getDb: typeof getDb;
    seed: typeof seed;
    cleanup: typeof cleanup;
  };
}

function expectNoStore(response: NextResponse) {
  expect(response.headers.get("cache-control")).toBe("no-store");
}

let consoleError: MockInstance<typeof console.error>;

beforeEach(() => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
});

// Everything passed to console.error, serialized with messages and stacks.
const logged = () => consoleError.mock.calls.map((args) => inspect(args));

describe("handleDailyCron: auth (AC1)", () => {
  it.each([
    ["no Authorization header", SECRET, undefined],
    ["a Basic scheme", SECRET, `Basic ${SECRET}`],
    ["a lower-case bearer scheme", SECRET, `bearer ${SECRET}`],
    ["the secret without a scheme", SECRET, SECRET],
    [
      "a wrong secret of the same length",
      SECRET,
      `Bearer ${"x".repeat(SECRET.length)}`,
    ],
    ["a wrong secret of a different length", SECRET, "Bearer short"],
    ["an unset secret with `Bearer undefined`", undefined, "Bearer undefined"],
    ["an unset secret with `Bearer `", undefined, "Bearer "],
    ["an empty secret with `Bearer `", "", "Bearer "],
    ["an empty secret with `Bearer`", "", "Bearer"],
  ])(
    "returns 401 for %s, before any DB access",
    async (_label, secret, authorization) => {
      const deps = makeDeps({ secret });
      const response = await handleDailyCron(request(authorization), deps);

      expect(response.status).toBe(401);
      expectNoStore(response);
      expect(deps.getDb).not.toHaveBeenCalled();
      expect(deps.seed).not.toHaveBeenCalled();
      expect(deps.cleanup).not.toHaveBeenCalled();
    },
  );
});

describe("handleDailyCron: runs (AC1)", () => {
  it("returns 200 with counts only after the seed and then the cleanup", async () => {
    const deps = makeDeps();
    const response = await handleDailyCron(request(`Bearer ${SECRET}`), deps);

    expect(response.status).toBe(200);
    expectNoStore(response);
    expect(await response.json()).toEqual({
      seed: SEED_SUMMARY,
      cleanup: CLEANUP_SUMMARY,
    });
    expect(deps.seed).toHaveBeenCalledTimes(1);
    expect(deps.seed).toHaveBeenCalledWith(DB, NOW);
    expect(deps.cleanup).toHaveBeenCalledTimes(1);
    expect(deps.cleanup).toHaveBeenCalledWith(DB, NOW);
    expect(deps.seed.mock.invocationCallOrder[0]).toBeLessThan(
      deps.cleanup.mock.invocationCallOrder[0],
    );
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("still runs the cleanup when the seed fails, then returns a generic 500", async () => {
    const deps = makeDeps({
      seed: vi.fn<CronDeps["seed"]>(async () => {
        throw new Error(`seed failed at ${LEAK}`);
      }),
    });
    const response = await handleDailyCron(request(`Bearer ${SECRET}`), deps);

    expect(deps.cleanup).toHaveBeenCalledTimes(1);
    expect(deps.cleanup).toHaveBeenCalledWith(DB, NOW);
    expect(response.status).toBe(500);
    expectNoStore(response);
    expect(await response.json()).toEqual({ error: "Something went wrong" });
    expect(logged().some((line) => line.includes("cron-daily:seed"))).toBe(
      true,
    );
  });

  it("has run the seed when the cleanup fails, then returns a generic 500", async () => {
    const deps = makeDeps({
      cleanup: vi.fn<CronDeps["cleanup"]>(async () => {
        throw new Error(`cleanup failed at ${LEAK}`);
      }),
    });
    const response = await handleDailyCron(request(`Bearer ${SECRET}`), deps);

    expect(deps.seed).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(500);
    expectNoStore(response);
    expect(await response.json()).toEqual({ error: "Something went wrong" });
    expect(logged().some((line) => line.includes("cron-daily:cleanup"))).toBe(
      true,
    );
  });

  it("returns a generic 500 and logs once when the DB client cannot be constructed", async () => {
    const deps = makeDeps({
      getDb: vi.fn<CronDeps["getDb"]>(() => {
        throw new Error(`DATABASE_URL is ${LEAK}`);
      }),
    });
    const response = await handleDailyCron(request(`Bearer ${SECRET}`), deps);

    expect(response.status).toBe(500);
    expectNoStore(response);
    expect(await response.json()).toEqual({ error: "Something went wrong" });
    expect(deps.seed).not.toHaveBeenCalled();
    expect(deps.cleanup).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(logged()[0]).toContain("cron-daily:client");
  });

  it("never logs the error message text", async () => {
    const fail = async () => {
      throw new Error(`failed at ${LEAK}`);
    };
    const deps = makeDeps({
      seed: vi.fn<CronDeps["seed"]>(fail),
      cleanup: vi.fn<CronDeps["cleanup"]>(fail),
    });
    await handleDailyCron(request(`Bearer ${SECRET}`), deps);

    expect(consoleError).toHaveBeenCalled();
    for (const line of logged()) {
      expect(line).not.toContain("leak-host");
      expect(line).not.toContain("failed at");
    }
  });
});
