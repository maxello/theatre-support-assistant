// Applies the seed plan to the database in one transaction (SPEC §3.5).
// Called by scripts/seed.ts and, from US-3b, by the daily cron route. It
// takes the client and the clock as arguments: no next/*, no env.
//
// It owns only: users with a seed persona_key, the halls `small` and
// `large`, their seats, the events in those halls, those events' tickets and
// the planned support ticket templates (US-15b), never visitors' copies.
// It never deletes users, halls or templates. Rows are compared structurally and
// written only when they differ, so a second run with the same `now` changes
// nothing and every id survives.

import { isDeepStrictEqual } from "node:util";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { planSeed, type SeedPlan } from "./plan";

export interface TableSummary {
  created: number;
  updated: number;
  deleted: number;
}

export interface SeedSummary {
  users: TableSummary;
  halls: TableSummary;
  seats: TableSummary;
  events: TableSummary;
  eventTickets: TableSummary;
  supportTickets: TableSummary;
}

// Serializes concurrent seed runs (a manual seed and the cron).
const SEED_LOCK_KEY = 7_302_551;

const TRANSACTION = { maxWait: 10_000, timeout: 30_000 };
const HOUR_MS = 60 * 60 * 1000;

type Tx = Prisma.TransactionClient;

const emptySummary = (): TableSummary => ({
  created: 0,
  updated: 0,
  deleted: 0,
});

const seatKey = (s: { section: string; row: number; number: number }) =>
  `${s.section}:${s.row}:${s.number}`;

export async function applySeed(
  db: PrismaClient,
  now: Date,
): Promise<SeedSummary> {
  const plan = planSeed(now);
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SEED_LOCK_KEY}::bigint)`;

    const summary: SeedSummary = {
      users: emptySummary(),
      halls: emptySummary(),
      seats: emptySummary(),
      events: emptySummary(),
      eventTickets: emptySummary(),
      supportTickets: emptySummary(),
    };
    const userIds = await applyUsers(tx, plan, summary.users);
    const hallIds = await applyHalls(tx, plan, summary.halls);
    const { seatIds, extraSeatIds } = await applySeats(
      tx,
      plan,
      hallIds,
      summary.seats,
    );
    const eventIds = await applyEvents(tx, plan, hallIds, summary.events);
    await applyTickets(
      tx,
      plan,
      { userIds, seatIds, eventIds },
      summary.eventTickets,
    );
    await applySupportTickets(tx, plan, userIds, now, summary.supportTickets);
    // Last: a seat can only go once no ticket refers to it.
    if (extraSeatIds.length > 0) {
      const { count } = await tx.seat.deleteMany({
        where: { id: { in: extraSeatIds } },
      });
      summary.seats.deleted += count;
    }
    return summary;
  }, TRANSACTION);
}

async function applyUsers(
  tx: Tx,
  plan: SeedPlan,
  summary: TableSummary,
): Promise<Map<string, string>> {
  const existing = await tx.user.findMany({
    where: { personaKey: { in: plan.users.map((u) => u.personaKey) } },
  });
  const ids = new Map<string, string>();
  for (const user of plan.users) {
    const row = existing.find((u) => u.personaKey === user.personaKey);
    if (!row) {
      const created = await tx.user.create({ data: user });
      ids.set(user.personaKey, created.id);
      summary.created++;
      continue;
    }
    ids.set(user.personaKey, row.id);
    if (row.role !== user.role || row.displayName !== user.displayName) {
      await tx.user.update({
        where: { id: row.id },
        data: { role: user.role, displayName: user.displayName },
      });
      summary.updated++;
    }
  }
  return ids;
}

async function applyHalls(
  tx: Tx,
  plan: SeedPlan,
  summary: TableSummary,
): Promise<Map<string, string>> {
  const existing = await tx.hall.findMany({
    where: { key: { in: plan.halls.map((h) => h.key) } },
  });
  const ids = new Map<string, string>();
  for (const hall of plan.halls) {
    const row = existing.find((h) => h.key === hall.key);
    if (!row) {
      const created = await tx.hall.create({
        data: { key: hall.key, name: hall.name, layout: hall.layout },
      });
      ids.set(hall.key, created.id);
      summary.created++;
      continue;
    }
    ids.set(hall.key, row.id);
    // Structural comparison: jsonb does not keep object key order.
    if (row.name !== hall.name || !isDeepStrictEqual(row.layout, hall.layout)) {
      await tx.hall.update({
        where: { id: row.id },
        data: { name: hall.name, layout: hall.layout },
      });
      summary.updated++;
    }
  }
  return ids;
}

// Returns seat ids by "<hall key>:<section>:<row>:<number>" and the ids of
// seeded-hall seats that are not in the plan (deleted at the end).
async function applySeats(
  tx: Tx,
  plan: SeedPlan,
  hallIds: Map<string, string>,
  summary: TableSummary,
) {
  const seatIds = new Map<string, string>();
  const extraSeatIds: string[] = [];

  for (const hall of plan.halls) {
    const hallId = hallIds.get(hall.key)!;
    const existing = new Map(
      (await tx.seat.findMany({ where: { hallId } })).map((s) => [
        seatKey(s),
        s,
      ]),
    );
    const planned = new Set(hall.seats.map(seatKey));
    const missing = [];

    for (const seat of hall.seats) {
      const data = {
        x: seat.x,
        y: seat.y,
        angle: seat.angle,
        priceZone: seat.priceZone,
        price: seat.price,
        viewDescription: seat.viewDescription,
        isWheelchair: seat.isWheelchair,
      };
      const row = existing.get(seatKey(seat));
      if (!row) {
        missing.push({
          hallId,
          section: seat.section,
          row: seat.row,
          number: seat.number,
          ...data,
        });
        continue;
      }
      seatIds.set(`${hall.key}:${seatKey(seat)}`, row.id);
      const current = {
        x: row.x,
        y: row.y,
        angle: row.angle,
        priceZone: row.priceZone,
        price: row.price,
        viewDescription: row.viewDescription,
        isWheelchair: row.isWheelchair,
      };
      if (!isDeepStrictEqual(current, data)) {
        await tx.seat.update({ where: { id: row.id }, data });
        summary.updated++;
      }
    }

    if (missing.length > 0) {
      const created = await tx.seat.createManyAndReturn({
        data: missing,
        select: { id: true, section: true, row: true, number: true },
      });
      for (const s of created) seatIds.set(`${hall.key}:${seatKey(s)}`, s.id);
      summary.created += created.length;
    }
    for (const [key, row] of existing) {
      if (!planned.has(key)) extraSeatIds.push(row.id);
    }
  }
  return { seatIds, extraSeatIds };
}

// Returns event ids by stable_key.
async function applyEvents(
  tx: Tx,
  plan: SeedPlan,
  hallIds: Map<string, string>,
  summary: TableSummary,
): Promise<Map<string, string>> {
  const existing = await tx.event.findMany({
    where: { hallId: { in: [...hallIds.values()] } },
  });
  const planned = new Map(plan.events.map((e) => [e.stableKey, e]));

  // Events that left the plan (past ones included); tickets cascade.
  const stale = existing.filter((e) => !planned.has(e.stableKey));
  if (stale.length > 0) {
    const { count } = await tx.event.deleteMany({
      where: { id: { in: stale.map((e) => e.id) } },
    });
    summary.deleted += count;
  }

  const ids = new Map<string, string>();
  const missing = [];
  for (const event of plan.events) {
    const data = {
      title: event.title,
      startsAt: event.startsAt,
      hallId: hallIds.get(event.hallKey)!,
      genre: event.genre,
      description: event.description,
      status: event.status,
    };
    const row = existing.find((e) => e.stableKey === event.stableKey);
    if (!row) {
      missing.push({ stableKey: event.stableKey, ...data });
      continue;
    }
    ids.set(event.stableKey, row.id);
    const current = {
      title: row.title,
      startsAt: row.startsAt,
      hallId: row.hallId,
      genre: row.genre,
      description: row.description,
      status: row.status,
    };
    if (!isDeepStrictEqual(current, data)) {
      await tx.event.update({ where: { id: row.id }, data });
      summary.updated++;
    }
  }

  if (missing.length > 0) {
    const created = await tx.event.createManyAndReturn({
      data: missing,
      select: { id: true, stableKey: true },
    });
    for (const e of created) ids.set(e.stableKey, e.id);
    summary.created += created.length;
  }
  return ids;
}

// Tickets have no key column: one is identified by (event, seat, user,
// status). Extra ones are deleted before missing ones are created, so the
// one-valid-ticket-per-seat index never sees two valid tickets at once.
async function applyTickets(
  tx: Tx,
  plan: SeedPlan,
  ids: {
    userIds: Map<string, string>;
    seatIds: Map<string, string>;
    eventIds: Map<string, string>;
  },
  summary: TableSummary,
) {
  const hallOf = new Map(plan.events.map((e) => [e.stableKey, e.hallKey]));
  const wanted = new Map<
    string,
    {
      userId: string;
      eventId: string;
      seatId: string;
      status: "valid" | "returned";
    }
  >();
  for (const ticket of plan.tickets) {
    const data = {
      userId: ids.userIds.get(ticket.userKey)!,
      eventId: ids.eventIds.get(ticket.eventStableKey)!,
      seatId: ids.seatIds.get(
        `${hallOf.get(ticket.eventStableKey)}:${seatKey(ticket.seat)}`,
      )!,
      status: ticket.status,
    };
    wanted.set(ticketKey(data), data);
  }

  const existing = await tx.eventTicket.findMany({
    where: { eventId: { in: [...ids.eventIds.values()] } },
  });
  const kept = new Set<string>();
  const extra: string[] = [];
  for (const row of existing) {
    const key = ticketKey(row);
    if (wanted.has(key) && !kept.has(key)) kept.add(key);
    else extra.push(row.id);
  }

  if (extra.length > 0) {
    const { count } = await tx.eventTicket.deleteMany({
      where: { id: { in: extra } },
    });
    summary.deleted += count;
  }
  const missing = [...wanted].filter(([key]) => !kept.has(key));
  if (missing.length > 0) {
    const { count } = await tx.eventTicket.createMany({
      data: missing.map(([, data]) => data),
    });
    summary.created += count;
  }
}

// Support ticket templates, found by their constant id (US-15b). Only the
// planned ids are read or written, so copies and support tickets logged in a
// chat stay as they are. `created_at` is set once and never compared.
async function applySupportTickets(
  tx: Tx,
  plan: SeedPlan,
  userIds: Map<string, string>,
  now: Date,
  summary: TableSummary,
) {
  const existing = await tx.supportTicket.findMany({
    where: { id: { in: plan.supportTickets.map((t) => t.id) } },
  });
  for (const template of plan.supportTickets) {
    const { id, userKey, operatorKey, resolvedAgoHours } = template;
    const data = {
      category: template.category,
      status: template.status,
      subject: template.subject,
      summaryEn: template.summaryEn,
      originalText: template.originalText,
      userId: userIds.get(userKey)!,
      operatorId: operatorKey ? userIds.get(operatorKey)! : null,
      isSeed: true,
    };
    const row = existing.find((t) => t.id === id);
    if (!row) {
      // `resolved_at`, like `created_at`, is set once and never compared
      // (US-17a); templates are never read.
      const resolvedAt =
        resolvedAgoHours === undefined
          ? null
          : new Date(now.getTime() - resolvedAgoHours * HOUR_MS);
      await tx.supportTicket.create({
        data: { id, ...data, resolvedAt, createdAt: now },
      });
      summary.created++;
      continue;
    }
    const current = {
      category: row.category,
      status: row.status,
      subject: row.subject,
      summaryEn: row.summaryEn,
      originalText: row.originalText,
      userId: row.userId,
      operatorId: row.operatorId,
      isSeed: row.isSeed,
    };
    if (!isDeepStrictEqual(current, data)) {
      await tx.supportTicket.update({ where: { id }, data });
      summary.updated++;
    }
  }
}

function ticketKey(t: {
  userId: string;
  eventId: string;
  seatId: string;
  status: string;
}): string {
  return `${t.eventId}|${t.seatId}|${t.userId}|${t.status}`;
}
