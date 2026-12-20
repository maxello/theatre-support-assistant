import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { cleanupDaily, cleanupLazily } from "./cleanup";
import { loadPersonaCards } from "./personas";
import { signIn, type PersonaChoice } from "./session";
import { createMySupportTicketsData } from "./support-tickets";

// US-15b AC3, AC4 (SPEC §3.4, §4; Decision log "US-15b details", "US-15b
// plan decisions"): per-visitor copies of the seed support tickets, made by
// the real signIn on theatre_test seeded at a fixed NOW, and their expiry.
// Cleanup removes every visitor of this file (its copies cascade).

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date("2027-06-09T12:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;
// Subjects of this file's extra templates.
const TAG = "us15b-copies-";

type Jar = Record<string, string>;

const visitorsSeen = new Set<string>();
const userIds = {} as Record<"a" | "b" | "c", string>;

// Copies first: they hold a restricting reference to their template.
async function deleteTaggedTemplates() {
  const db = getDb();
  const tagged = { isSeed: true, subject: { startsWith: TAG } };
  await db.supportTicket.deleteMany({ where: { seedSource: tagged } });
  await db.supportTicket.deleteMany({ where: tagged });
}

beforeAll(async () => {
  const db = getDb();
  await deleteTaggedTemplates();
  await applySeed(db, NOW);
  for (const key of ["a", "b", "c"] as const) {
    userIds[key] = (
      await db.user.findUniqueOrThrow({ where: { personaKey: key } })
    ).id;
  }
}, TIMEOUT);

afterAll(async () => {
  await getDb().demoVisitor.deleteMany({
    where: { id: { in: [...visitorsSeen] } },
  });
  await deleteTaggedTemplates();
}, TIMEOUT);

// Signs in through the real signIn and stores its cookies in the jar.
async function login(jar: Jar, persona: PersonaChoice, now: Date = NOW) {
  const cookie = Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  const request = new NextRequest(`${ORIGIN}/api/demo-login`, {
    method: "POST",
    headers: cookie ? { cookie } : {},
  });
  const response = NextResponse.json({});
  await signIn(request, response, persona, { db: getDb(), now });
  for (const { name, value } of response.cookies.getAll()) jar[name] = value;
  visitorsSeen.add(jar.demo_visitor_id);
  return jar.demo_visitor_id;
}

const copiesOf = (visitorId: string) =>
  getDb().supportTicket.findMany({
    where: { visitorId },
    orderBy: [{ subject: "asc" }, { id: "asc" }],
  });

const templates = () =>
  getDb().supportTicket.findMany({
    where: { isSeed: true },
    orderBy: { id: "asc" },
  });

// The only copy a visitor has.
async function onlyCopy(visitorId: string) {
  const copies = await copiesOf(visitorId);
  expect(copies).toHaveLength(1);
  return copies[0];
}

describe("copies at sign-in (US-15b AC3)", { timeout: TIMEOUT }, () => {
  it("SC1: James's sign-in copies his template for this visitor, one day old", async () => {
    const before = await templates();
    expect(before).toHaveLength(1);
    const [template] = before;

    const visitorId = await login({}, "b");

    const copy = await onlyCopy(visitorId);
    expect(copy).toEqual({
      id: expect.any(String),
      userId: userIds.b,
      conversationId: null,
      visitorId,
      type: "ticket",
      reason: null,
      category: "tickets",
      subject: "Refund for a returned ticket",
      summaryEn: template.summaryEn,
      originalText: template.originalText,
      status: "open",
      idempotencyKey: null,
      isSeed: false,
      seedSourceId: template.id,
      lastActiveAt: NOW,
      createdAt: at(-DAY),
    });
    expect(copy.id).not.toBe(template.id);
    expect(await templates()).toEqual(before);
  });

  it("SC2: the operator's sign-in makes James's copy for the same visitor; James's sign-in keeps it", async () => {
    const jar: Jar = {};
    const visitorId = await login(jar, "operator");
    const first = await onlyCopy(visitorId);
    expect(first).toMatchObject({ userId: userIds.b, visitorId });

    expect(await login(jar, "b", at(MINUTE))).toBe(visitorId);
    expect(await onlyCopy(visitorId)).toEqual({
      ...first,
      lastActiveAt: at(MINUTE),
    });
  });

  it("SC3: a repeated sign-in refreshes a live copy and keeps its id, status and content", async () => {
    const jar: Jar = {};
    const visitorId = await login(jar, "b");
    const first = await onlyCopy(visitorId);
    const changed = await getDb().supportTicket.update({
      where: { id: first.id },
      data: { status: "in_progress", summaryEn: "Changed by the operator." },
    });

    await login(jar, "b", at(HOUR - 1));
    expect(await onlyCopy(visitorId)).toEqual({
      ...changed,
      lastActiveAt: at(HOUR - 1),
    });

    // Live again for an hour from the refresh.
    await login(jar, "operator", at(2 * HOUR - 2));
    expect((await onlyCopy(visitorId)).id).toBe(first.id);
  });

  it.each(["b", "operator"] as const)(
    "SC4: a sign-in as %s exactly 1 h later replaces the expired copy with a fresh one",
    async (persona) => {
      const jar: Jar = {};
      const visitorId = await login(jar, "b");
      const first = await onlyCopy(visitorId);
      await getDb().supportTicket.update({
        where: { id: first.id },
        data: { status: "resolved" },
      });

      await login(jar, persona, at(HOUR));

      const fresh = await onlyCopy(visitorId);
      expect(fresh.id).not.toBe(first.id);
      expect(fresh).toEqual({
        ...first,
        id: fresh.id,
        lastActiveAt: at(HOUR),
        createdAt: at(HOUR - DAY),
      });
    },
  );

  it.each([
    ["James only", ["b", "b", "b", "b"]],
    ["James and the operator", ["b", "operator", "b", "operator"]],
  ] as const)(
    "SC5: concurrent sign-ins of one visitor (%s) all succeed with one copy, new and after expiry",
    async (_label, personas) => {
      // A known visitor with no copy yet.
      const jar: Jar = {};
      const visitorId = await login(jar, "a");
      expect(await copiesOf(visitorId)).toEqual([]);

      for (const now of [NOW, at(HOUR)]) {
        await Promise.all(personas.map((p) => login({ ...jar }, p, now)));
        expect((await onlyCopy(visitorId)).lastActiveAt).toEqual(now);
      }
    },
  );

  it("SC6: a sign-in together with cleanups ends with one live copy", async () => {
    const jar: Jar = {};
    const visitorId = await login(jar, "b");

    await Promise.all([
      cleanupLazily(getDb(), at(HOUR)),
      login({ ...jar }, "b", at(HOUR)),
      cleanupLazily(getDb(), at(HOUR)),
    ]);

    expect((await onlyCopy(visitorId)).lastActiveAt).toEqual(at(HOUR));
  });

  it("SC7: each visitor has an own copy, whatever visitor id the browser sends", async () => {
    const first = await login({}, "b");
    const before = await onlyCopy(first);
    const unknown = randomUUID();
    const second = await login({ demo_visitor_id: unknown }, "b", at(MINUTE));

    expect(second).not.toBe(unknown);
    expect((await onlyCopy(second)).id).not.toBe(before.id);
    expect(await copiesOf(unknown)).toEqual([]);
    expect(await onlyCopy(first)).toEqual(before);
  });
});

describe("several templates (US-15b AC3)", { timeout: TIMEOUT }, () => {
  beforeAll(async () => {
    await getDb().supportTicket.createMany({
      data: (["a", "b", "c"] as const).map((key) => ({
        userId: userIds[key],
        category: "other" as const,
        subject: `${TAG}${key}`,
        summaryEn: "An extra template.",
        originalText: "An extra template.",
        isSeed: true,
        createdAt: NOW,
      })),
    });
  }, TIMEOUT);
  afterAll(deleteTaggedTemplates, TIMEOUT);

  const owners = async (visitorId: string) =>
    (await copiesOf(visitorId)).map((c) => [c.subject, c.userId]);

  it("SC8: James's sign-in copies all his templates and nobody else's", async () => {
    expect(await owners(await login({}, "b"))).toEqual([
      ["Refund for a returned ticket", userIds.b],
      [`${TAG}b`, userIds.b],
    ]);
  });

  it("SC9: the operator's sign-in copies every template, each for its own persona", async () => {
    const jar: Jar = {};
    const expected = [
      ["Refund for a returned ticket", userIds.b],
      [`${TAG}a`, userIds.a],
      [`${TAG}b`, userIds.b],
      [`${TAG}c`, userIds.c],
    ];
    const visitorId = await login(jar, "operator");
    expect(await owners(visitorId)).toEqual(expected);
    await login(jar, "operator", at(MINUTE));
    expect(await owners(visitorId)).toEqual(expected);
  });

  it.each(["a", "c"] as const)(
    "SC10: a sign-in as %s copies nothing, even with a template of that persona",
    async (persona) => {
      expect(await copiesOf(await login({}, persona))).toEqual([]);
    },
  );

  it("SC11: James's sign-in refreshes his copies only", async () => {
    const jar: Jar = {};
    const visitorId = await login(jar, "operator");
    await login(jar, "b", at(MINUTE));
    expect(
      (await copiesOf(visitorId)).map((c) => [c.userId, c.lastActiveAt]),
    ).toEqual([
      [userIds.b, at(MINUTE)],
      [userIds.a, NOW],
      [userIds.b, at(MINUTE)],
      [userIds.c, NOW],
    ]);
  });
});

describe("expiry of copies (US-15b AC4)", { timeout: TIMEOUT }, () => {
  it("EX1: a copy is read until 1 ms before 1 h, by the tool and the login line", async () => {
    const visitorId = await login({}, "b");
    await onlyCopy(visitorId);
    // A live conversation, so only the copy's own expiry counts.
    const { id: conversationId } = await getDb().conversation.create({
      data: {
        userId: userIds.b,
        visitorId,
        createdAt: NOW,
        lastActiveAt: at(HOUR),
      },
    });
    const read = async (now: Date) => {
      const mine = await createMySupportTicketsData(getDb()).listMine({
        conversationId,
        userId: userIds.b,
        now,
        limit: 6,
      });
      const cards = await loadPersonaCards(getDb(), now, {
        userId: userIds.b,
        visitorId,
      });
      return {
        total: mine?.total,
        subjects: mine?.supportTickets.map((t) => t.subject),
        lines: cards.find((c) => c.personaKey === "b")?.stub.extraLines,
      };
    };

    expect(await read(at(HOUR - 1))).toEqual({
      total: 1,
      subjects: ["Refund for a returned ticket"],
      lines: ["Also 1 open support ticket"],
    });
    expect(await read(at(HOUR))).toEqual({ total: 0, subjects: [], lines: [] });
  });

  it.each([
    ["the lazy cleanup", cleanupLazily],
    ["the daily cleanup", cleanupDaily],
  ])(
    "EX2: %s deletes every visitor's expired copies, keeps live ones and templates",
    async (_label, cleanup) => {
      const expired = [
        await login({}, "b", at(-HOUR)),
        await login({}, "operator", at(-2 * HOUR)),
      ];
      const live = await login({}, "b", at(-HOUR + 1));
      for (const visitorId of [...expired, live]) await onlyCopy(visitorId);
      const before = await templates();
      expect(before).toHaveLength(1);

      await cleanup(getDb(), NOW);

      for (const visitorId of expired) {
        expect(await copiesOf(visitorId)).toEqual([]);
      }
      await onlyCopy(live);
      expect(await templates()).toEqual(before);
    },
  );

  it("EX3: the daily summary counts the deleted copies, a stale visitor's included", async () => {
    await login({}, "b", at(-HOUR));
    // Inactive for more than 30 days: the visitor itself goes too.
    const stale = await login({}, "b", at(-31 * DAY));
    const expected = await getDb().supportTicket.count({
      where: { seedSourceId: { not: null }, lastActiveAt: { lte: at(-HOUR) } },
    });
    expect(expected).toBeGreaterThanOrEqual(2);

    const summary = await cleanupDaily(getDb(), NOW);

    expect(summary.supportTicketCopies).toBe(expected);
    expect(await getDb().demoVisitor.count({ where: { id: stale } })).toBe(0);
  });
});
