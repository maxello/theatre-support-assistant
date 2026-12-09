// The session user's event tickets (SPEC §5.6, §8.1): every ticket of
// `userId`, `valid` and `returned`, with event, hall and seat. Shared by
// GET /api/me/tickets(/:id) and, from US-7, the agent tool get_my_tickets.
//
// Imports only zod, Prisma types and the tool's data contract (a type):
// src/agent/ must be able to import this
// module, and its lint rule does not see imports reached through it.
// `userId` is always a parameter from the server session, never from the
// request, the model or the client.

import { z } from "zod";
import type { MyTicketsData } from "@/agent/tools/my-tickets";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";

// A ticket id from a URL or a tool call. Anything z.uuid() accepts is valid
// Postgres uuid input, so a malformed id never reaches the database.
export const TicketIdParam = z.uuid();

export const MyTicket = z.strictObject({
  id: z.uuid(),
  status: z.enum(["valid", "returned"]),
  event: z.strictObject({
    id: z.uuid(),
    title: z.string(),
    startsAt: z.iso.datetime(),
    genre: z.string(),
    status: z.enum(["scheduled", "cancelled"]),
  }),
  hall: z.strictObject({
    key: z.string(),
    name: z.string(),
  }),
  seat: z.strictObject({
    section: z.enum(["studio", "stalls", "balcony"]),
    row: z.number().int(),
    number: z.number().int(),
    priceZone: z.string(),
    pricePence: z.number().int().nonnegative(),
  }),
});
export type MyTicket = z.infer<typeof MyTicket>;

// A ticket as get_my_tickets gets it: the API ticket plus the seat's view
// description, for the tool's model view only (Decision log "Own seat
// view"). The API and the cards keep MyTicket.
export const UpcomingTicket = MyTicket.extend({ view: z.string().nullable() });
export type UpcomingTicket = z.infer<typeof UpcomingTicket>;

const SELECT = {
  id: true,
  status: true,
  event: {
    select: {
      id: true,
      title: true,
      startsAt: true,
      genre: true,
      status: true,
      hall: { select: { key: true, name: true } },
    },
  },
  seat: {
    select: {
      section: true,
      row: true,
      number: true,
      priceZone: true,
      price: true,
    },
  },
} satisfies Prisma.EventTicketSelect;

// Start time, then seat (section in enum order, row, number), then id.
const ORDER: Prisma.EventTicketOrderByWithRelationInput[] = [
  { event: { startsAt: "asc" } },
  { seat: { section: "asc" } },
  { seat: { row: "asc" } },
  { seat: { number: "asc" } },
  { id: "asc" },
];

// SELECT plus the seat's view description, for get_my_tickets only.
const UPCOMING_SELECT = {
  ...SELECT,
  seat: {
    select: { ...SELECT.seat.select, viewDescription: true },
  },
} satisfies Prisma.EventTicketSelect;

type Row = Prisma.EventTicketGetPayload<{ select: typeof SELECT }>;
type UpcomingRow = Prisma.EventTicketGetPayload<{
  select: typeof UPCOMING_SELECT;
}>;

function toMyTicket(row: Row): MyTicket {
  return MyTicket.parse({
    id: row.id,
    status: row.status,
    event: {
      id: row.event.id,
      title: row.event.title,
      startsAt: row.event.startsAt.toISOString(),
      genre: row.event.genre,
      status: row.event.status,
    },
    hall: { key: row.event.hall.key, name: row.event.hall.name },
    seat: {
      section: row.seat.section,
      row: row.seat.row,
      number: row.seat.number,
      priceZone: row.seat.priceZone,
      pricePence: row.seat.price,
    },
  });
}

function toUpcomingTicket(row: UpcomingRow): UpcomingTicket {
  return UpcomingTicket.parse({
    ...toMyTicket(row),
    view: row.seat.viewDescription,
  });
}

// All of the user's tickets: no time or status filter.
export async function listMyTickets(
  db: PrismaClient,
  userId: string,
): Promise<MyTicket[]> {
  const rows = await db.eventTicket.findMany({
    where: { userId },
    select: SELECT,
    orderBy: ORDER,
  });
  return rows.map(toMyTicket);
}

// The user's tickets for events that start after `now` (and from <= startsAt
// < to when given), in the same order, at most `limit` (US-7a,
// get_my_tickets), each with its seat's view; `total` counts every match.
export async function listUpcomingTickets(
  db: PrismaClient,
  userId: string,
  {
    now,
    from,
    to,
    limit,
  }: { now: Date; from?: Date; to?: Date; limit: number },
): Promise<{ tickets: UpcomingTicket[]; total: number }> {
  const where: Prisma.EventTicketWhereInput = {
    userId,
    event: {
      startsAt: {
        gt: now,
        ...(from ? { gte: from } : {}),
        ...(to ? { lt: to } : {}),
      },
    },
  };
  const [rows, total] = await Promise.all([
    db.eventTicket.findMany({
      where,
      select: UPCOMING_SELECT,
      orderBy: ORDER,
      take: limit,
    }),
    db.eventTicket.count({ where }),
  ]);
  return { tickets: rows.map(toUpcomingTicket), total };
}

const SEAT_ORDER: Prisma.SeatOrderByWithRelationInput[] = [
  { section: "asc" },
  { row: "asc" },
  { number: "asc" },
];

// Data for the get_my_tickets tool (US-7a). Every query is scoped by the
// session `userId` except the seat maps, which carry only hall seats and
// sold seat positions of the events the tool asks for, never user or
// ticket ids (Decision log "US-7 details").
export function createMyTicketsData(db: PrismaClient): MyTicketsData {
  return {
    async listUpcoming({ userId, now, from, to, limit }) {
      const [user, list] = await Promise.all([
        db.user.findUniqueOrThrow({
          where: { id: userId },
          select: { displayName: true },
        }),
        listUpcomingTickets(db, userId, { now, from, to, limit }),
      ]);
      return { holderName: user.displayName, ...list };
    },

    async seatMaps({ eventIds }) {
      if (eventIds.length === 0) return [];
      const [events, sold] = await Promise.all([
        db.event.findMany({
          where: { id: { in: eventIds } },
          select: {
            id: true,
            hall: {
              select: {
                key: true,
                name: true,
                layout: true,
                seats: {
                  select: {
                    section: true,
                    row: true,
                    number: true,
                    x: true,
                    y: true,
                    angle: true,
                    isWheelchair: true,
                  },
                  orderBy: SEAT_ORDER,
                },
              },
            },
          },
        }),
        db.eventTicket.findMany({
          where: { eventId: { in: eventIds }, status: "valid" },
          select: {
            eventId: true,
            seat: { select: { section: true, row: true, number: true } },
          },
        }),
      ]);
      return events.map((event) => ({
        eventId: event.id,
        hall: {
          key: event.hall.key,
          name: event.hall.name,
          layout: event.hall.layout,
        },
        seats: event.hall.seats,
        soldSeats: sold
          .filter((ticket) => ticket.eventId === event.id)
          .map((ticket) => ticket.seat),
      }));
    },
  };
}

// The user's ticket with this id, or null: another user's ticket is the same
// as a missing one. `id` must already be a valid TicketIdParam.
export async function getMyTicket(
  db: PrismaClient,
  userId: string,
  id: string,
): Promise<MyTicket | null> {
  const row = await db.eventTicket.findFirst({
    where: { id, userId },
    select: SELECT,
  });
  return row ? toMyTicket(row) : null;
}
