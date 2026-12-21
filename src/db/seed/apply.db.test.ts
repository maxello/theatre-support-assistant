import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { getDb } from "../client";
import { applySeed, type SeedSummary } from "./apply";
import { planSeed, type SeedPlan } from "./plan";

// US-3a part 2: applying the seed plan to theatre_test (SPEC §3.5, §5.9).
// Tests run in order. The file leaves theatre_test seeded at NOW2. It reads
// only the seeded halls (small, large) and keyed users, so rows created by
// schema.db.test.ts don't matter.

const DAY = 24 * 60 * 60 * 1000;
const NOW1 = new Date("2027-01-13T12:00:00Z"); // Wednesday
const NOW2 = new Date(NOW1.getTime() + 10 * DAY); // Saturday

const SEEDED_HALLS = ["small", "large"];
const USER_KEYS = ["a", "b", "c", "operator", "filler"];

// Applying the seed over the network takes a few seconds per run.
const TIMEOUT = 120_000;

async function snapshot() {
  const db = getDb();
  const users = await db.user.findMany({
    where: { personaKey: { in: USER_KEYS } },
    orderBy: { personaKey: "asc" },
  });
  const halls = await db.hall.findMany({
    where: { key: { in: SEEDED_HALLS } },
    orderBy: { key: "asc" },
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
type Snapshot = Awaited<ReturnType<typeof snapshot>>;

// Tickets as (user key, event stable_key, seat identity, status), sorted.
function ticketFacts(snap: Snapshot): string[] {
  const userKey = new Map(snap.users.map((u) => [u.id, u.personaKey]));
  const eventKey = new Map(snap.events.map((e) => [e.id, e.stableKey]));
  const seat = new Map(
    snap.seats.map((s) => [s.id, `${s.section}:${s.row}:${s.number}`]),
  );
  return snap.tickets
    .map(
      (t) =>
        `${userKey.get(t.userId)}|${eventKey.get(t.eventId)}|${seat.get(t.seatId)}|${t.status}`,
    )
    .sort();
}

function planTicketFacts(plan: SeedPlan): string[] {
  return plan.tickets
    .map(
      (t) =>
        `${t.userKey}|${t.eventStableKey}|${t.seat.section}:${t.seat.row}:${t.seat.number}|${t.status}`,
    )
    .sort();
}

// Seats as stored fields keyed by (hall key, section, row, number), sorted.
function seatFacts(snap: Snapshot) {
  const hallKey = new Map(snap.halls.map((h) => [h.id, h.key]));
  return snap.seats
    .map((s) => ({
      id: `${hallKey.get(s.hallId)}:${s.section}:${s.row}:${s.number}`,
      x: s.x,
      y: s.y,
      angle: s.angle,
      priceZone: s.priceZone,
      price: s.price,
      viewDescription: s.viewDescription,
      isWheelchair: s.isWheelchair,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function planSeatFacts(plan: SeedPlan) {
  return plan.halls
    .flatMap((h) =>
      h.seats.map((s) => ({
        id: `${h.key}:${s.section}:${s.row}:${s.number}`,
        x: s.x,
        y: s.y,
        angle: s.angle,
        priceZone: s.priceZone,
        price: s.price,
        viewDescription: s.viewDescription,
        isWheelchair: s.isWheelchair,
      })),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}

function expectNoChanges(summary: SeedSummary) {
  for (const table of Object.values(summary)) {
    expect(table).toEqual({ created: 0, updated: 0, deleted: 0 });
  }
}

describe("applySeed (US-3a part 2)", { timeout: TIMEOUT }, () => {
  it("is idempotent: a second run with the same now changes nothing and keeps every id (AC1)", async () => {
    const db = getDb();
    await applySeed(db, NOW1);
    const first = await snapshot();

    const summary = await applySeed(db, NOW1);
    const second = await snapshot();

    expectNoChanges(summary);
    expect(second).toEqual(first);
  });

  it("seeded rows match the plan (AC1-AC6)", async () => {
    const db = getDb();
    await applySeed(db, NOW1);
    const plan = planSeed(NOW1);
    const snap = await snapshot();

    expect(
      snap.users.map((u) => ({
        personaKey: u.personaKey,
        role: u.role,
        displayName: u.displayName,
      })),
    ).toEqual(
      [...plan.users].sort((a, b) => a.personaKey.localeCompare(b.personaKey)),
    );

    for (const hall of plan.halls) {
      const row = snap.halls.find((h) => h.key === hall.key);
      expect(row?.name).toBe(hall.name);
      expect(row?.layout).toEqual(hall.layout);
      expect(snap.seats.filter((s) => s.hallId === row?.id)).toHaveLength(
        hall.seats.length,
      );
    }

    // Every seeded seat equals the plan, field by field.
    expect(seatFacts(snap)).toEqual(planSeatFacts(plan));

    const hallKey = new Map(snap.halls.map((h) => [h.id, h.key]));
    expect(
      snap.events
        .map((e) => ({
          stableKey: e.stableKey,
          title: e.title,
          startsAt: e.startsAt,
          hallKey: hallKey.get(e.hallId),
          genre: e.genre,
          description: e.description,
          status: e.status,
        }))
        .sort((a, b) => a.stableKey.localeCompare(b.stableKey)),
    ).toEqual(
      [...plan.events].sort((a, b) => a.stableKey.localeCompare(b.stableKey)),
    );

    expect(ticketFacts(snap)).toEqual(planTicketFacts(plan));
  });

  it("a reseed at a later now removes past events and their tickets, keeps future ones and relinks persona A (AC7)", async () => {
    const db = getDb();
    await applySeed(db, NOW1);
    const before = await snapshot();

    await applySeed(db, NOW2);
    const after = await snapshot();
    const plan2 = planSeed(NOW2);

    // Past events and their tickets are gone.
    const past = before.events.filter((e) => e.startsAt <= NOW2);
    expect(past.length).toBeGreaterThan(0);
    const pastIds = past.map((e) => e.id);
    expect(await db.event.count({ where: { id: { in: pastIds } } })).toBe(0);
    expect(
      await db.eventTicket.count({ where: { eventId: { in: pastIds } } }),
    ).toBe(0);

    // Events in both plans keep their ids, and their filler tickets too.
    const plan2Keys = new Set(plan2.events.map((e) => e.stableKey));
    const kept = before.events.filter((e) => plan2Keys.has(e.stableKey));
    expect(kept.length).toBeGreaterThan(0);
    for (const event of kept) {
      expect(
        after.events.find((e) => e.stableKey === event.stableKey)?.id,
      ).toBe(event.id);
    }
    const fillerId = before.users.find((u) => u.personaKey === "filler")?.id;
    const keptIds = new Set(kept.map((e) => e.id));
    const fillerTickets = (snap: Snapshot) =>
      snap.tickets.filter(
        (t) => t.userId === fillerId && keptIds.has(t.eventId),
      );
    expect(fillerTickets(before).length).toBeGreaterThan(0);
    expect(fillerTickets(after)).toEqual(fillerTickets(before));

    // New events up to the horizon are added.
    const beforeKeys = new Set(before.events.map((e) => e.stableKey));
    const added = plan2.events.filter((e) => !beforeKeys.has(e.stableKey));
    expect(added.length).toBeGreaterThan(0);
    const afterKeys = new Set(after.events.map((e) => e.stableKey));
    for (const event of added)
      expect(afterKeys.has(event.stableKey)).toBe(true);

    // Persona A moved to plan2's event and has exactly 2 valid tickets.
    const aKey = (plan: SeedPlan) =>
      plan.tickets.find((t) => t.userKey === "a")?.eventStableKey;
    expect(aKey(plan2)).not.toBe(aKey(planSeed(NOW1)));
    const aId = after.users.find((u) => u.personaKey === "a")?.id;
    const aTickets = after.tickets.filter((t) => t.userId === aId);
    expect(aTickets).toHaveLength(2);
    expect(aTickets.every((t) => t.status === "valid")).toBe(true);
    const aEventKeys = new Set(
      aTickets.map(
        (t) => after.events.find((e) => e.id === t.eventId)?.stableKey,
      ),
    );
    expect([...aEventKeys]).toEqual([aKey(plan2)]);

    // The whole state equals plan2.
    expect(ticketFacts(after)).toEqual(planTicketFacts(plan2));
  });

  it("restores tampered seeded rows and removes seats not in the plan, keeping ids", async () => {
    const db = getDb();
    await applySeed(db, NOW1);
    const before = await snapshot();
    const plan = planSeed(NOW1);

    const small = before.halls.find((h) => h.key === "small")!;
    const large = before.halls.find((h) => h.key === "large")!;
    const seat = before.seats.find((s) => s.hallId === large.id)!;
    const event = before.events[0];

    await db.seat.update({
      where: { id: seat.id },
      data: { price: seat.price + 1 },
    });
    await db.event.update({
      where: { id: event.id },
      data: { title: `${event.title} (tampered)` },
    });
    await db.hall.update({
      where: { id: large.id },
      data: {
        layout: {
          ...(large.layout as Record<string, unknown>),
          tampered: true,
        },
      },
    });
    const extra = await db.seat.create({
      data: {
        hallId: small.id,
        section: "studio",
        row: 99,
        number: 99,
        x: 0,
        y: 0,
        angle: 0,
        priceZone: "studio-rear",
        price: 2200,
      },
    });
    const operator = before.users.find((u) => u.personaKey === "operator")!;
    await db.user.update({
      where: { id: operator.id },
      data: { role: "customer", displayName: "Tampered Name" },
    });
    const personaA = before.users.find((u) => u.personaKey === "a")!;
    const aTicket = before.tickets.find((t) => t.userId === personaA.id)!;
    await db.eventTicket.update({
      where: { id: aTicket.id },
      data: { status: "returned" },
    });

    const summary = await applySeed(db, NOW1);
    const after = await snapshot();

    // Users: the operator is restored in place.
    expect(summary.users.updated).toBeGreaterThanOrEqual(1);
    expect(after.users.find((u) => u.id === operator.id)).toEqual(operator);
    expect(operator).toMatchObject({
      role: "operator",
      displayName: "Sam Reed",
    });
    // Tickets: A's returned ticket is deleted and a valid one created.
    expect(summary.eventTickets.created).toBeGreaterThanOrEqual(1);
    expect(summary.eventTickets.deleted).toBeGreaterThanOrEqual(1);
    expect(ticketFacts(after)).toEqual(ticketFacts(before));

    expect(summary.seats.updated).toBeGreaterThanOrEqual(1);
    expect(summary.seats.deleted).toBeGreaterThanOrEqual(1);
    expect(summary.events.updated).toBeGreaterThanOrEqual(1);
    expect(summary.halls.updated).toBeGreaterThanOrEqual(1);

    // Each tampered row equals the plan again, with its id unchanged.
    expect(after.seats.find((s) => s.id === seat.id)).toEqual(seat);
    expect(after.events.find((e) => e.id === event.id)).toEqual(event);
    expect(after.halls.find((h) => h.id === large.id)).toEqual(large);
    expect(after.halls.find((h) => h.id === large.id)?.layout).toEqual(
      plan.halls.find((h) => h.key === "large")?.layout,
    );
    // The extra seat is gone; the rest is back to the plan.
    expect(await db.seat.findUnique({ where: { id: extra.id } })).toBeNull();
    // Users, halls, seats and events with their ids; tickets by facts (above),
    // since A's restored ticket has a new id.
    expect({ ...after, tickets: undefined }).toEqual({
      ...before,
      tickets: undefined,
    });
  });

  it("never deletes or changes users, halls, seats or events it does not own (AC2, AC8)", async () => {
    const db = getDb();
    const tag = `us3a-seed-${randomUUID().slice(0, 8)}`;
    const user = await db.user.create({
      data: { role: "customer", displayName: tag },
    });
    const hall = await db.hall.create({
      data: { key: tag, name: "Foreign hall", layout: {} },
    });
    try {
      const seat = await db.seat.create({
        data: {
          hallId: hall.id,
          section: "stalls",
          row: 1,
          number: 1,
          x: 0,
          y: 0,
          angle: 0,
          priceZone: "foreign",
          price: 100,
        },
      });
      const event = await db.event.create({
        data: {
          stableKey: tag,
          title: "Foreign event",
          // In the past relative to NOW2: the seed still leaves it alone.
          startsAt: new Date(NOW2.getTime() - 30 * DAY),
          hallId: hall.id,
          genre: "drama",
          description: "Not seeded",
        },
      });
      const ticket = await db.eventTicket.create({
        data: {
          userId: user.id,
          eventId: event.id,
          seatId: seat.id,
          status: "valid",
        },
      });

      await applySeed(db, NOW2);

      expect(await db.user.findUnique({ where: { id: user.id } })).toEqual(
        user,
      );
      expect(await db.hall.findUnique({ where: { id: hall.id } })).toEqual(
        hall,
      );
      expect(await db.seat.findUnique({ where: { id: seat.id } })).toEqual(
        seat,
      );
      expect(await db.event.findUnique({ where: { id: event.id } })).toEqual(
        event,
      );
      expect(
        await db.eventTicket.findUnique({ where: { id: ticket.id } }),
      ).toEqual(ticket);
    } finally {
      await db.eventTicket.deleteMany({
        where: { OR: [{ userId: user.id }, { event: { hallId: hall.id } }] },
      });
      await db.event.deleteMany({ where: { hallId: hall.id } });
      await db.seat.deleteMany({ where: { hallId: hall.id } });
      await db.hall.delete({ where: { id: hall.id } });
      await db.user.delete({ where: { id: user.id } });
    }
  });
});

// US-15b AC2 (Decision log "US-15b plan decisions" (4)): the support ticket
// templates. The seed owns only the planned ids: never a visitor's copy or a
// support ticket logged in a chat.
describe(
  "applySeed: support ticket templates (US-15b)",
  { timeout: TIMEOUT },
  () => {
    const templates = () =>
      getDb().supportTicket.findMany({
        where: { isSeed: true },
        orderBy: { id: "asc" },
      });

    it("creates the planned template for persona B, with no visitor or conversation", async () => {
      await applySeed(getDb(), NOW1);
      const userId = async (personaKey: string) =>
        (await getDb().user.findUniqueOrThrow({ where: { personaKey } })).id;
      const owners = {
        b: await userId("b"),
        filler: await userId("filler"),
      } as Record<string, string>;
      const operatorId = await userId("operator");
      const planned = planSeed(NOW1).supportTickets;
      expect(planned).toHaveLength(4);
      expect(await templates()).toEqual(
        planned.map((template) => ({
          ...template,
          userKey: undefined,
          copyAgeHours: undefined,
          resolvedAgoHours: undefined,
          operatorKey: undefined,
          userId: owners[template.userKey],
          operatorId: template.operatorKey ? operatorId : null,
          resolvedAt: template.resolvedAgoHours ? expect.any(Date) : null,
          conversationId: null,
          visitorId: null,
          type: "ticket",
          reason: null,
          idempotencyKey: null,
          isSeed: true,
          seedSourceId: null,
          lastActiveAt: null,
          createdAt: expect.any(Date),
        })),
      );
    });

    it("creates a missing template once and counts it", async () => {
      const [planned] = planSeed(NOW1).supportTickets;
      expect(planned).toBeDefined();
      // Copies left in theatre_test would block deleting their template.
      await getDb().supportTicket.deleteMany({
        where: { seedSourceId: planned.id },
      });
      await getDb().supportTicket.deleteMany({ where: { id: planned.id } });
      expect((await templates()).map((t) => t.id)).not.toContain(planned.id);

      const summary = await applySeed(getDb(), NOW1);

      expect(summary.supportTickets).toEqual({
        created: 1,
        updated: 0,
        deleted: 0,
      });
      const created = await templates();
      expect(created).toHaveLength(planSeed(NOW1).supportTickets.length);
      expect(created[0]).toMatchObject({ id: planned.id, createdAt: NOW1 });
    });

    it("a reseed at a later now changes nothing: the id and the creation time stay", async () => {
      await applySeed(getDb(), NOW1);
      const before = await templates();
      expect(before).toHaveLength(planSeed(NOW1).supportTickets.length);

      const summary = await applySeed(getDb(), NOW2);

      expect(summary.supportTickets).toEqual({
        created: 0,
        updated: 0,
        deleted: 0,
      });
      expect(await templates()).toEqual(before);
    });

    it("restores a changed template in place and leaves copies and chat tickets alone", async () => {
      const db = getDb();
      await applySeed(db, NOW1);
      const all = await templates();
      const [template] = all;
      expect(template).toBeDefined();
      const visitorId = randomUUID();
      await db.demoVisitor.create({
        data: { id: visitorId, createdAt: NOW1, lastActiveAt: NOW1 },
      });
      try {
        const conversation = await db.conversation.create({
          data: {
            userId: template.userId,
            visitorId,
            createdAt: NOW1,
            lastActiveAt: NOW1,
          },
        });
        const content = {
          userId: template.userId,
          visitorId,
          category: "other" as const,
          subject: "Changed",
          summaryEn: "Changed",
          originalText: "Changed",
          status: "resolved" as const,
          createdAt: NOW1,
        };
        await db.supportTicket.create({
          data: { ...content, seedSourceId: template.id, lastActiveAt: NOW1 },
        });
        await db.supportTicket.create({
          data: {
            ...content,
            conversationId: conversation.id,
            idempotencyKey: randomUUID(),
          },
        });
        const visitorRows = () =>
          db.supportTicket.findMany({
            where: { visitorId },
            orderBy: { id: "asc" },
          });
        const before = await visitorRows();
        expect(before).toHaveLength(2);
        await db.supportTicket.update({
          where: { id: template.id },
          data: { subject: "Tampered", status: "resolved", isSeed: false },
        });

        const summary = await applySeed(db, NOW2);

        expect(summary.supportTickets).toEqual({
          created: 0,
          updated: 1,
          deleted: 0,
        });
        expect(await templates()).toEqual(all);
        expect(await visitorRows()).toEqual(before);
      } finally {
        await db.demoVisitor.delete({ where: { id: visitorId } });
      }
    });
  },
);
