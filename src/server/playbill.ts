// Playbill data access for the agent tools (SPEC §6.1; US-6a). Imports only
// Prisma types and the agent's data contract: no `next/*`, so src/agent/
// tools can be wired with it (PROGRESS "For US-7"). Counts and filters run
// in SQL; dates arrive as instants computed by the tool.

import type { PlaybillData } from "@/agent/tools/playbill";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";

const EVENT_SELECT = {
  id: true,
  title: true,
  genre: true,
  description: true,
  startsAt: true,
  hallId: true,
  hall: { select: { key: true, name: true } },
} satisfies Prisma.EventSelect;

export function createPlaybillData(db: PrismaClient): PlaybillData {
  return {
    async searchEvents({ from, to, now, genre, hall, limit }) {
      const where: Prisma.EventWhereInput = {
        status: "scheduled",
        startsAt: { gte: from, lt: to, gt: now },
        ...(genre ? { genre } : {}),
        ...(hall ? { hall: { key: hall } } : {}),
      };
      const [rows, total, prices] = await Promise.all([
        db.event.findMany({
          where,
          select: EVENT_SELECT,
          orderBy: [{ startsAt: "asc" }, { id: "asc" }],
          take: limit,
        }),
        db.event.count({ where }),
        // The lowest seat price per hall (plan D4).
        db.seat.groupBy({ by: ["hallId"], _min: { price: true } }),
      ]);
      const minPrice = new Map(
        prices.map((row) => [row.hallId, row._min.price]),
      );
      return {
        events: rows.map((row) => {
          const priceFromPence = minPrice.get(row.hallId);
          if (priceFromPence === null || priceFromPence === undefined) {
            throw new Error("A hall without seats");
          }
          return {
            id: row.id,
            title: row.title,
            genre: row.genre,
            hall: { key: row.hall.key, name: row.hall.name },
            description: row.description,
            startsAt: row.startsAt,
            priceFromPence,
          };
        }),
        total,
      };
    },

    // Unknown, cancelled and started events are all null (SPEC §8.1).
    async findAvailability({ eventId, now }) {
      const event = await db.event.findFirst({
        where: { id: eventId, status: "scheduled", startsAt: { gt: now } },
        select: EVENT_SELECT,
      });
      if (!event) return null;
      const [totalSeats, soldSeats] = await Promise.all([
        db.seat.count({ where: { hallId: event.hallId } }),
        db.eventTicket.count({ where: { eventId, status: "valid" } }),
      ]);
      return {
        event: {
          id: event.id,
          title: event.title,
          hallName: event.hall.name,
          startsAt: event.startsAt,
        },
        totalSeats,
        soldSeats,
      };
    },
  };
}
