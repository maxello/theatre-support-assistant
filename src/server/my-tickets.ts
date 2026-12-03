// The session user's event tickets (SPEC §5.6, §8.1): every ticket of
// `userId`, `valid` and `returned`, with event, hall and seat. Shared by
// GET /api/me/tickets(/:id) and, from US-7, the agent tool get_my_tickets.
//
// Imports only zod and Prisma types: src/agent/ must be able to import this
// module, and its lint rule does not see imports reached through it.
// `userId` is always a parameter from the server session, never from the
// request, the model or the client.

import { z } from "zod";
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

type Row = Prisma.EventTicketGetPayload<{ select: typeof SELECT }>;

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
