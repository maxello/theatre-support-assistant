import { randomBytes, randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { NextRequest, type NextResponse } from "next/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import type { PrismaClient } from "@/generated/prisma/client";
import { handleDemoLogin } from "./auth-handlers";
import { cleanupLazily, createLazyCleanup, type LazyCleanup } from "./cleanup";
import { createRequestLimits } from "./limits/limits";

// US-10: the lazy deletion of expired data (SPEC §8.3 "Expiry of
// conversation data"; Decision log "US-10 conversation expiry") on
// theatre_test with a fixed NOW: the deletion function, and its scheduling
// after a successful demo login through the real handleDemoLogin. DB test
// files run serially, so counts are exact for all visitors. Cleanup removes
// every visitor this file created (the rest cascades).

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date("2027-04-20T12:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);

const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;

const visitorsCreated = new Set<string>();

let emmaId: string;
let jamesId: string;

async function createVisitor(lastActiveAt: Date): Promise<string> {
  const id = randomUUID();
  await getDb().demoVisitor.create({
    data: { id, createdAt: lastActiveAt, lastActiveAt },
  });
  visitorsCreated.add(id);
  return id;
}

async function createSession(
  visitorId: string,
  userId: string,
  expiresAt: Date,
): Promise<string> {
  const row = await getDb().session.create({
    data: {
      tokenHash: randomBytes(32).toString("hex"),
      visitorId,
      userId,
      role: "customer",
      createdAt: at(-2 * HOUR),
      lastActiveAt: new Date(expiresAt.getTime() - HOUR),
      expiresAt,
    },
  });
  return row.id;
}

async function createConversation(
  visitorId: string,
  userId: string,
  lastActiveAt: Date,
): Promise<string> {
  const row = await getDb().conversation.create({
    data: {
      userId,
      visitorId,
      status: "bot",
      createdAt: lastActiveAt,
      lastActiveAt,
    },
  });
  return row.id;
}

// A user message and an assistant message with one tool call.
async function addTurn(conversationId: string, createdAt: Date) {
  const db = getDb();
  const user = await db.message.create({
    data: {
      conversationId,
      clientMessageId: randomUUID(),
      role: "user",
      text: "What's on tonight?",
      createdAt,
    },
  });
  const assistant = await db.message.create({
    data: {
      conversationId,
      role: "assistant",
      text: "Here is tonight's show.",
      createdAt,
    },
  });
  await db.toolCall.create({
    data: {
      messageId: assistant.id,
      tool: "search_events",
      input: {},
      result: {},
      isError: false,
      startedAt: createdAt,
      durationMs: 5,
    },
  });
  return [user.id, assistant.id];
}

const exists = {
  conversation: async (id: string) =>
    (await getDb().conversation.count({ where: { id } })) === 1,
  session: async (id: string) =>
    (await getDb().session.count({ where: { id } })) === 1,
  visitor: async (id: string) =>
    (await getDb().demoVisitor.count({ where: { id } })) === 1,
};

const loginLimits = (env: Record<string, string> = {}) =>
  createRequestLimits(getDb(), { DEMO_LOGINS_PER_IP: "1000", ...env });

function loginRequest(
  body: unknown,
  options: { origin?: string; ip?: string; rawBody?: string } = {},
): NextRequest {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    origin: options.origin ?? ORIGIN,
  };
  if (options.ip) headers["x-forwarded-for"] = options.ip;
  return new NextRequest(`${ORIGIN}/api/demo-login`, {
    method: "POST",
    headers,
    body: options.rawBody ?? JSON.stringify(body),
  });
}

// Remembers the visitor a login created, for cleanup.
function rememberVisitor(response: NextResponse) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const eq = pair.indexOf("=");
    if (pair.slice(0, eq).trim() === "demo_visitor_id") {
      visitorsCreated.add(pair.slice(eq + 1));
    }
  }
}

// Spy lazy deletion; background tasks are collected.
function spyLazyCleanup(run: LazyCleanup["run"] = async () => {}) {
  const tasks: Promise<void>[] = [];
  const lazyCleanup = {
    run: vi.fn<LazyCleanup["run"]>(run),
    runInBackground: vi.fn<LazyCleanup["runInBackground"]>((task) => {
      tasks.push(task);
    }),
  };
  return { lazyCleanup, tasks };
}

beforeAll(async () => {
  const db = getDb();
  await applySeed(db, NOW);
  emmaId = (await db.user.findUniqueOrThrow({ where: { personaKey: "a" } })).id;
  jamesId = (await db.user.findUniqueOrThrow({ where: { personaKey: "b" } }))
    .id;
}, TIMEOUT);

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await getDb().demoVisitor.deleteMany({
    where: { id: { in: [...visitorsCreated] } },
  });
}, TIMEOUT);

describe("cleanupLazily (US-10)", { timeout: TIMEOUT }, () => {
  it("deletes expired conversations (with messages and tool calls) and expired sessions of every visitor, and keeps live rows and all visitors (AC3)", async () => {
    const x = await createVisitor(at(-2 * HOUR));
    const xExpired = await createConversation(x, emmaId, at(-HOUR));
    const xMessages = await addTurn(xExpired, at(-HOUR));
    const xLive = await createConversation(x, emmaId, at(-HOUR + 1));
    const xExpiredSession = await createSession(x, emmaId, NOW);
    const xLiveSession = await createSession(x, emmaId, at(30 * MINUTE));

    const y = await createVisitor(at(-3 * HOUR));
    const yExpired = await createConversation(y, jamesId, at(-2 * HOUR));
    const yExpiredSession = await createSession(y, jamesId, at(-MINUTE));
    const yLiveSession = await createSession(y, jamesId, at(10 * MINUTE));

    // Stale for the cron (31 days, no live session), but visitors are
    // cron-only.
    const stale = await createVisitor(at(-31 * DAY));

    // Expired rows of all visitors right before the call (DB test files run
    // serially).
    const expected = {
      conversations: await getDb().conversation.count({
        where: { lastActiveAt: { lte: at(-HOUR) } },
      }),
      sessions: await getDb().session.count({
        where: { expiresAt: { lte: NOW } },
      }),
    };
    const first = await cleanupLazily(getDb(), NOW);

    expect(await exists.conversation(xExpired)).toBe(false);
    expect(await exists.conversation(yExpired)).toBe(false);
    expect(
      await getDb().message.count({ where: { id: { in: xMessages } } }),
    ).toBe(0);
    expect(
      await getDb().toolCall.count({
        where: { messageId: { in: xMessages } },
      }),
    ).toBe(0);
    expect(await exists.session(xExpiredSession)).toBe(false);
    expect(await exists.session(yExpiredSession)).toBe(false);

    expect(await exists.conversation(xLive)).toBe(true);
    expect(await exists.session(xLiveSession)).toBe(true);
    expect(await exists.session(yLiveSession)).toBe(true);
    for (const visitor of [x, y, stale]) {
      expect(await exists.visitor(visitor)).toBe(true);
    }

    expect(expected.conversations).toBeGreaterThanOrEqual(2);
    expect(expected.sessions).toBeGreaterThanOrEqual(2);
    expect(first).toEqual(expected);
    expect(await cleanupLazily(getDb(), NOW)).toEqual({
      conversations: 0,
      sessions: 0,
    });
  });
});

describe(
  "demo login schedules the lazy deletion (US-10)",
  { timeout: TIMEOUT },
  () => {
    it("schedules it once after a successful login (AC3)", async () => {
      const { lazyCleanup, tasks } = spyLazyCleanup();

      const response = await handleDemoLogin(loginRequest({ persona: "a" }), {
        db: getDb(),
        now: NOW,
        limits: loginLimits(),
        lazyCleanup,
      });
      rememberVisitor(response);
      await Promise.all(tasks);

      expect(response.status).toBe(200);
      expect(lazyCleanup.run).toHaveBeenCalledOnce();
      expect(lazyCleanup.runInBackground).toHaveBeenCalledOnce();
      expect(tasks).toHaveLength(1);
    });

    it.each<[string, number, () => Parameters<typeof handleDemoLogin>[0]]>([
      [
        "a 403 (foreign Origin)",
        403,
        () =>
          loginRequest({ persona: "a" }, { origin: "https://evil.example" }),
      ],
      [
        "a 400 (invalid body)",
        400,
        () => loginRequest(null, { rawBody: "{persona" }),
      ],
    ])("does not schedule it after %s (AC3)", async (_label, status, build) => {
      const { lazyCleanup, tasks } = spyLazyCleanup();

      const response = await handleDemoLogin(build(), {
        db: getDb(),
        now: NOW,
        limits: loginLimits(),
        lazyCleanup,
      });

      expect(response.status).toBe(status);
      expect(lazyCleanup.run).not.toHaveBeenCalled();
      expect(lazyCleanup.runInBackground).not.toHaveBeenCalled();
      expect(tasks).toHaveLength(0);
    });

    it("does not schedule it after a 429 (login limit) (AC3)", async () => {
      const ip = `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
      const limits = loginLimits({ DEMO_LOGINS_PER_IP: "1" });
      const allowed = spyLazyCleanup();
      const first = await handleDemoLogin(
        loginRequest({ persona: "a" }, { ip }),
        { db: getDb(), now: NOW, limits, lazyCleanup: allowed.lazyCleanup },
      );
      rememberVisitor(first);
      expect(first.status).toBe(200);

      const { lazyCleanup, tasks } = spyLazyCleanup();
      const second = await handleDemoLogin(
        loginRequest({ persona: "a" }, { ip }),
        { db: getDb(), now: NOW, limits, lazyCleanup },
      );

      expect(second.status).toBe(429);
      expect(lazyCleanup.run).not.toHaveBeenCalled();
      expect(lazyCleanup.runInBackground).not.toHaveBeenCalled();
      expect(tasks).toHaveLength(0);
    });

    it("does not schedule it after a 500 from signIn (AC3)", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { lazyCleanup, tasks } = spyLazyCleanup();
      // signIn's first database call fails.
      const failingDb = {
        user: {
          findUnique: async () => {
            throw new Error("db down");
          },
        },
      } as unknown as PrismaClient;

      const response = await handleDemoLogin(loginRequest({ persona: "a" }), {
        db: failingDb,
        now: NOW,
        limits: loginLimits(),
        lazyCleanup,
      });

      expect(response.status).toBe(500);
      expect(lazyCleanup.run).not.toHaveBeenCalled();
      expect(lazyCleanup.runInBackground).not.toHaveBeenCalled();
      expect(tasks).toHaveLength(0);
    });

    it("logs a failed deletion by name only and keeps the login (AC3, AC5)", async () => {
      const marker = `expiry-marker-${randomUUID()}`;
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const { lazyCleanup, tasks } = spyLazyCleanup(async () => {
        throw Object.assign(new Error(`delete failed near "${marker}"`), {
          name: "ExpiryError",
        });
      });

      const response = await handleDemoLogin(loginRequest({ persona: "a" }), {
        db: getDb(),
        now: NOW,
        limits: loginLimits(),
        lazyCleanup,
      });
      rememberVisitor(response);
      await Promise.all(tasks);

      expect(response.status).toBe(200);
      expect(
        response.headers
          .getSetCookie()
          .some((line) => line.startsWith("sess_customer=")),
      ).toBe(true);
      expect(tasks).toHaveLength(1);
      expect(consoleError).toHaveBeenCalledWith(
        "demo-login:expiry failed",
        expect.objectContaining({ name: "ExpiryError" }),
      );
      for (const call of consoleError.mock.calls) {
        expect(inspect(call, { depth: 10 })).not.toContain(marker);
      }
    });

    it("with the real wiring, deletes another visitor's expired conversation (AC3)", async () => {
      const other = await createVisitor(at(-2 * HOUR));
      const expired = await createConversation(other, jamesId, at(-HOUR));
      const tasks: Promise<void>[] = [];

      const response = await handleDemoLogin(loginRequest({ persona: "a" }), {
        db: getDb(),
        now: NOW,
        limits: loginLimits(),
        lazyCleanup: createLazyCleanup(getDb(), NOW, (task) => {
          tasks.push(task);
        }),
      });
      rememberVisitor(response);
      await Promise.all(tasks);

      expect(response.status).toBe(200);
      expect(tasks).toHaveLength(1);
      expect(await exists.conversation(expired)).toBe(false);
      expect(await exists.visitor(other)).toBe(true);
    });
  },
);
