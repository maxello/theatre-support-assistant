// Seat facts (SPEC §4, §5.6; US-8a; Decision log "Seat details"): the one
// function behind GET /api/halls/:key/seats/:section/:row/:n and the agent
// tool get_seat_info. Static facts of one seat by (hall key, section, row,
// number): no event, availability, ticket or holder data.
//
// Imports only zod, Prisma types and the tool's data contract (types), so
// src/agent/ tools can be wired with it (as src/server/my-tickets.ts).

import { z } from "zod";
import { SEAT_SECTIONS, type SeatInfoData } from "@/agent/tools/seat-info";
import { HALL_KEYS, type HallKey, type SeatSection } from "@/db/seed/halls";
import type { PrismaClient } from "@/generated/prisma/client";

// The route body's `seat` (plan D4): raw values, worded by the UI.
export const SeatFacts = z.strictObject({
  hall: z.strictObject({ key: z.string().min(1), name: z.string().min(1) }),
  section: z.enum(SEAT_SECTIONS),
  row: z.number().int().positive(),
  number: z.number().int().positive(),
  priceZone: z.string().min(1),
  pricePence: z.number().int().nonnegative(),
  isWheelchair: z.boolean(),
  viewDescription: z.string().nullable(),
});
export type SeatFacts = z.infer<typeof SeatFacts>;

// A whole number 1-9999 as a path segment: no sign, no leading zero, no
// fraction, never past a Postgres int (plan D5).
const PathNumber = z
  .string()
  .regex(/^[1-9][0-9]{0,3}$/)
  .transform(Number);

// Route path params, exact case (plan D5). Any failure is a 404.
export const SeatParams = z
  .strictObject({
    key: z.enum(HALL_KEYS),
    section: z.enum(SEAT_SECTIONS),
    row: PathNumber,
    n: PathNumber,
  })
  .transform(({ key, section, row, n }) => ({
    hallKey: key,
    section,
    row,
    number: n,
  }));

export interface SeatRef {
  hallKey: HallKey;
  section: SeatSection;
  row: number;
  number: number;
}

// The seat at this position in this hall, or null: a section of the other
// hall, a row or a number past the end are all null.
export async function getSeatFacts(
  db: PrismaClient,
  { hallKey, section, row, number }: SeatRef,
): Promise<SeatFacts | null> {
  const seat = await db.seat.findFirst({
    where: { hall: { key: hallKey }, section, row, number },
    select: {
      section: true,
      row: true,
      number: true,
      priceZone: true,
      price: true,
      isWheelchair: true,
      viewDescription: true,
      hall: { select: { key: true, name: true } },
    },
  });
  if (!seat) return null;
  return SeatFacts.parse({
    hall: { key: seat.hall.key, name: seat.hall.name },
    section: seat.section,
    row: seat.row,
    number: seat.number,
    priceZone: seat.priceZone,
    pricePence: seat.price,
    isWheelchair: seat.isWheelchair,
    viewDescription: seat.viewDescription,
  });
}

// Data for the get_seat_info tool: the same function as the route.
export function createSeatInfoData(db: PrismaClient): SeatInfoData {
  return { findSeat: (ref) => getSeatFacts(db, ref) };
}
