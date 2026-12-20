import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import {
  cleanupDaily,
  cleanupExpired,
  type CleanupSummary,
  type DailyCleanupSummary,
} from "./cleanup";

// US-3b: the daily cleanup (SPEC §3.4, §5.7, §8.3) on theatre_test with a
// fixed `now`. The file creates its own visitors and sessions and asserts
// only on them; rows left by other files may also be deleted, so counts are
// lower bounds. Cleanup removes every visitor this file created (sessions
// cascade).

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date("2027-02-10T12:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);

const SEEDED_HALLS = ["small", "large"];
const USER_KEYS = ["a", "b", "c", "operator", "filler"];
const TIMEOUT = 120_000;

const visitorsCreated: string[] = [];

async function createVisitor(lastActiveAt: Date): Promise<string> {
  const id = randomUUID();
  await getDb().demoVisitor.create({
    data: { id, createdAt: lastActiveAt, lastActiveAt },
  });
  visitorsCreated.push(id);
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

async function seededSnapshot() {
  const db = getDb();
  const users = await db.user.findMany({
    where: { personaKey: { in: USER_KEYS } },
    orderBy: { id: "asc" },
  });
  const halls = await db.hall.findMany({
    where: { key: { in: SEEDED_HALLS } },
    orderBy: { id: "asc" },
  });
  const hallIds = halls.map((h) => h.id);
  const seats = await db.seat.findMany({
    where: { hallId: { in: hallIds } },
    orderBy: { id: "asc" },
  });
  const events = await db.event.findMany({
    where: { hallId: { in: hallIds } },
    orderBy: { id: "asc" },
  });
  const tickets = await db.eventTicket.findMany({
    where: { event: { hallId: { in: hallIds } } },
    orderBy: { id: "asc" },
  });
  return { users, halls, seats, events, tickets };
}

const sessionExists = async (id: string) =>
  (await getDb().session.count({ where: { id } })) === 1;
const visitorExists = async (id: string) =>
  (await getDb().demoVisitor.count({ where: { id } })) === 1;

const ids = {} as Record<
  | "recentVisitor"
  | "expiredSession"
  | "sessionAtNow"
  | "liveSession"
  | "oldVisitor"
  | "oldVisitorSession"
  | "oldLiveVisitor"
  | "oldLiveVisitorSession"
  | "visitorAt30Days"
  | "visitorAt30DaysSession"
  | "dayOldVisitor",
  string
>;

let before: Awaited<ReturnType<typeof seededSnapshot>>;
let first: CleanupSummary;

beforeAll(async () => {
  const db = getDb();
  await applySeed(db, NOW);
  const user = await db.user.findUniqueOrThrow({ where: { personaKey: "a" } });

  ids.recentVisitor = await createVisitor(at(-HOUR));
  ids.expiredSession = await createSession(
    ids.recentVisitor,
    user.id,
    at(-MINUTE),
  );
  ids.sessionAtNow = await createSession(ids.recentVisitor, user.id, NOW);
  ids.liveSession = await createSession(
    ids.recentVisitor,
    user.id,
    at(30 * MINUTE),
  );

  ids.oldVisitor = await createVisitor(at(-31 * DAY));
  ids.oldVisitorSession = await createSession(
    ids.oldVisitor,
    user.id,
    at(-31 * DAY + HOUR),
  );

  ids.oldLiveVisitor = await createVisitor(at(-31 * DAY));
  ids.oldLiveVisitorSession = await createSession(
    ids.oldLiveVisitor,
    user.id,
    at(30 * MINUTE),
  );

  ids.visitorAt30Days = await createVisitor(at(-30 * DAY));
  ids.visitorAt30DaysSession = await createSession(
    ids.visitorAt30Days,
    user.id,
    at(-30 * DAY + HOUR),
  );

  ids.dayOldVisitor = await createVisitor(at(-DAY));

  before = await seededSnapshot();
  first = await cleanupExpired(db, NOW);
}, TIMEOUT);

afterAll(async () => {
  await getDb().demoVisitor.deleteMany({
    where: { id: { in: visitorsCreated } },
  });
}, TIMEOUT);

describe("cleanupExpired (US-3b)", { timeout: TIMEOUT }, () => {
  it("deletes sessions that expired before now or exactly at now, and keeps live ones (AC2)", async () => {
    expect(await sessionExists(ids.expiredSession)).toBe(false);
    expect(await sessionExists(ids.sessionAtNow)).toBe(false);
    expect(await sessionExists(ids.liveSession)).toBe(true);
    expect(await visitorExists(ids.recentVisitor)).toBe(true);
  });

  it("deletes a visitor inactive for more than 30 days with no live session, with its sessions (AC2)", async () => {
    expect(await visitorExists(ids.oldVisitor)).toBe(false);
    expect(await sessionExists(ids.oldVisitorSession)).toBe(false);
  });

  it("keeps an old visitor that still has a live session (AC2)", async () => {
    expect(await visitorExists(ids.oldLiveVisitor)).toBe(true);
    expect(await sessionExists(ids.oldLiveVisitorSession)).toBe(true);
  });

  it("keeps a visitor inactive for exactly 30 days; its expired session goes (AC2 boundary)", async () => {
    expect(await visitorExists(ids.visitorAt30Days)).toBe(true);
    expect(await sessionExists(ids.visitorAt30DaysSession)).toBe(false);
  });

  it("keeps a visitor active a day ago (AC2)", async () => {
    expect(await visitorExists(ids.dayOldVisitor)).toBe(true);
  });

  it("counts at least this file's deleted rows (AC1)", () => {
    // expiredSession, sessionAtNow, oldVisitorSession, visitorAt30DaysSession.
    expect(first.sessions).toBeGreaterThanOrEqual(4);
    // oldVisitor.
    expect(first.visitors).toBeGreaterThanOrEqual(1);
  });

  it("leaves users and seeded tables untouched (AC2)", async () => {
    expect(await seededSnapshot()).toEqual(before);
  });

  it("deletes nothing on a second run at the same now (AC2)", async () => {
    expect(await cleanupExpired(getDb(), NOW)).toEqual({
      sessions: 0,
      visitors: 0,
    });
    expect(await visitorExists(ids.oldLiveVisitor)).toBe(true);
    expect(await sessionExists(ids.liveSession)).toBe(true);
  });
});

// US-10: the daily cleanup also deletes expired conversations (messages and
// tool_calls cascade) and counts them, before the visitor cascade, so a
// deleted visitor's expired conversation is counted (Decision log "US-10
// conversation expiry"). Runs after the block above; the count is exact.
describe("cleanupDaily: conversations (US-10)", { timeout: TIMEOUT }, () => {
  const conversations = {} as Record<
    "expired" | "live" | "oldVisitorExpired",
    string
  >;
  let expiredMessage: string;
  let oldVisitor: string;
  let summary: DailyCleanupSummary;
  // Expired conversations in theatre_test right before the cleanup (DB test
  // files run serially), the stale visitor's included.
  let expiredBefore: number;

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

  beforeAll(async () => {
    const db = getDb();
    const user = await db.user.findUniqueOrThrow({
      where: { personaKey: "a" },
    });
    const visitor = await createVisitor(at(-HOUR));
    conversations.expired = await createConversation(
      visitor,
      user.id,
      at(-HOUR),
    );
    const message = await db.message.create({
      data: {
        conversationId: conversations.expired,
        role: "assistant",
        text: "An expired answer",
        createdAt: at(-HOUR),
      },
    });
    expiredMessage = message.id;
    await db.toolCall.create({
      data: {
        messageId: message.id,
        tool: "search_events",
        input: {},
        result: {},
        isError: false,
        startedAt: at(-HOUR),
        durationMs: 5,
      },
    });
    conversations.live = await createConversation(
      visitor,
      user.id,
      at(-HOUR + 1),
    );
    oldVisitor = await createVisitor(at(-31 * DAY));
    conversations.oldVisitorExpired = await createConversation(
      oldVisitor,
      user.id,
      at(-31 * DAY),
    );

    expiredBefore = await db.conversation.count({
      where: { lastActiveAt: { lte: at(-HOUR) } },
    });
    summary = await cleanupDaily(db, NOW);
  }, TIMEOUT);

  const conversationExists = async (id: string) =>
    (await getDb().conversation.count({ where: { id } })) === 1;

  it("deletes a conversation exactly 1 h old with its messages and tool calls (AC4)", async () => {
    expect(await conversationExists(conversations.expired)).toBe(false);
    expect(await getDb().message.count({ where: { id: expiredMessage } })).toBe(
      0,
    );
    expect(
      await getDb().toolCall.count({ where: { messageId: expiredMessage } }),
    ).toBe(0);
  });

  it("keeps a conversation 1 h - 1 ms old (AC4 boundary)", async () => {
    expect(await conversationExists(conversations.live)).toBe(true);
  });

  it("deletes a stale visitor's expired conversation along with the visitor (AC4)", async () => {
    expect(await conversationExists(conversations.oldVisitorExpired)).toBe(
      false,
    );
    expect(await visitorExists(oldVisitor)).toBe(false);
  });

  it("counts the deleted conversations, the stale visitor's included (AC4)", () => {
    expect(Object.keys(summary).sort()).toEqual([
      "conversations",
      "sessions",
      "supportTicketCopies",
      "usageCounters",
      "visitors",
    ]);
    expect(expiredBefore).toBeGreaterThanOrEqual(2);
    expect(summary.conversations).toBe(expiredBefore);
  });
});
