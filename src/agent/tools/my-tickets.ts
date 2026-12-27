// get_my_tickets (SPEC §6.1, §6.2, §8.1; US-7a; Decision log "US-7 details",
// "US-7a details"): the session user's tickets for performances that have
// not started yet. Read only. `userId` and `now` come from the turn
// (ToolContext), never from the model; there is no user parameter. Labels,
// seat states and cards are computed here, never by the model. Data access
// is injected (`MyTicketsData`, implemented in src/server/my-tickets.ts), so
// the core never imports Prisma queries directly.

import { z } from "zod";
import {
  SeatMapCardData,
  type CardEvent,
  type SeatMapSeat,
  type TicketCardData,
} from "../events";
import { HallLayout, type SeatSection } from "@/db/seed/halls";
import { addDays, londonInstant } from "@/db/seed/london-time";
import { UpcomingTicket } from "@/server/my-tickets";
import { priceLabel, whenLabel, zoneLabel } from "./labels";
import { Day } from "./playbill";
import { defineTool, type AnyAgentTool } from "./registry";

// At most this many tickets per call; the rest is counted (Decision log
// "US-7 details").
export const MY_TICKETS_LIMIT = 6;

// An optional range of London days, both or neither, date_from <= date_to,
// no maximum length (Decision log "Ticket date range").
export const GetMyTicketsInput = z
  .strictObject({ date_from: Day.optional(), date_to: Day.optional() })
  .superRefine((input, ctx) => {
    const { date_from: from, date_to: to } = input;
    if ((from === undefined) !== (to === undefined)) {
      ctx.addIssue({
        code: "custom",
        message: "Give both date_from and date_to, or neither",
        path: [from === undefined ? "date_from" : "date_to"],
      });
      return;
    }
    // Runs even when a field failed: compare only two valid days.
    if (
      typeof from === "string" &&
      typeof to === "string" &&
      Day.safeParse(from).success &&
      Day.safeParse(to).success &&
      from > to
    ) {
      ctx.addIssue({
        code: "custom",
        message: "date_from is after date_to",
        path: ["date_to"],
      });
    }
  });

// The data layer's ticket (with the seat's view) plus code-made labels.
const ToolTicket = UpcomingTicket.extend({
  whenLabel: z.string().min(1),
  priceLabel: z.string().min(1),
});

// The full output: the cards are built from it (SPEC §5.5). The model sees
// only GetMyTicketsModelView (`forModel`).
export const GetMyTicketsOutput = z.strictObject({
  holderName: z.string().min(1),
  tickets: z.array(ToolTicket).max(MY_TICKETS_LIMIT),
  moreCount: z.number().int().nonnegative(),
  seatMaps: z.array(SeatMapCardData),
});
export type GetMyTicketsOutput = z.infer<typeof GetMyTicketsOutput>;

// What the model gets and tool_calls stores (Decision log "US-7a details"):
// labels and seat fields; no ticket ids, holder name, instants, pence or
// seat maps. The zone label and the seat's view replace the raw zone key
// (Decision log "Own seat view").
export const GetMyTicketsModelView = z.strictObject({
  tickets: z
    .array(
      z.strictObject({
        status: z.enum(["valid", "returned"]),
        eventId: z.uuid(),
        title: z.string(),
        genre: z.string(),
        eventStatus: z.enum(["scheduled", "cancelled"]),
        hallName: z.string(),
        whenLabel: z.string().min(1),
        section: z.enum(["studio", "stalls", "balcony"]),
        row: z.number().int(),
        number: z.number().int(),
        zoneLabel: z.string().min(1).nullable(),
        view: z.string().nullable(),
        priceLabel: z.string().min(1),
      }),
    )
    .max(MY_TICKETS_LIMIT),
  moreCount: z.number().int().nonnegative(),
});

export type SeatState = SeatMapSeat["state"];

export interface SeatRef {
  section: SeatSection;
  row: number;
  number: number;
}

export interface SeatRow extends SeatRef {
  x: number;
  y: number;
  angle: number;
  isWheelchair: boolean;
}

export interface SeatMapRow {
  eventId: string;
  hall: { key: string; name: string; layout: unknown };
  // Every seat of the event's hall.
  seats: SeatRow[];
  // Seats with a valid ticket for the event: seat refs only, no user or
  // ticket ids.
  soldSeats: SeatRef[];
}

export interface MyTicketsData {
  // The user's tickets (valid and returned) for events with startsAt > now,
  // and from <= startsAt < to when given, in listMyTickets order, at most
  // `limit`; `total` counts every match; the user's display name.
  listUpcoming(args: {
    userId: string;
    now: Date;
    from?: Date;
    to?: Date;
    limit: number;
  }): Promise<{
    holderName: string;
    tickets: UpcomingTicket[];
    total: number;
  }>;
  // Hall, seats and sold seats of these events.
  seatMaps(args: { eventIds: string[] }): Promise<SeatMapRow[]>;
}

const keyOf = (seat: SeatRef) => `${seat.section}/${seat.row}/${seat.number}`;

// One state per seat of the hall: yours > sold > available (Decision log
// "Seat states").
export function seatStates(
  seats: SeatRow[],
  sold: SeatRef[],
  yours: SeatRef[],
): (SeatRow & { state: SeatState })[] {
  const soldKeys = new Set(sold.map(keyOf));
  const yourKeys = new Set(yours.map(keyOf));
  return seats.map((seat) => {
    const key = keyOf(seat);
    const state: SeatState = yourKeys.has(key)
      ? "yours"
      : soldKeys.has(key)
        ? "sold"
        : "available";
    return {
      section: seat.section,
      row: seat.row,
      number: seat.number,
      x: seat.x,
      y: seat.y,
      angle: seat.angle,
      isWheelchair: seat.isWheelchair,
      state,
    };
  });
}

function ticketCard(
  ticket: GetMyTicketsOutput["tickets"][number],
  holderName: string,
): TicketCardData {
  return {
    ticketId: ticket.id,
    status: ticket.status,
    event: {
      id: ticket.event.id,
      title: ticket.event.title,
      startsAt: ticket.event.startsAt,
      genre: ticket.event.genre,
      status: ticket.event.status,
    },
    hall: { key: ticket.hall.key, name: ticket.hall.name },
    seat: {
      section: ticket.seat.section,
      row: ticket.seat.row,
      number: ticket.seat.number,
      priceZone: ticket.seat.priceZone,
      pricePence: ticket.seat.pricePence,
    },
    holderName,
  };
}

// For each performance, in ticket order: its ticket cards, then its seat
// map if it has one (Decision log "US-7 details").
export function toMyTicketsCards(output: GetMyTicketsOutput): CardEvent[] {
  const cards: CardEvent[] = [];
  const seen = new Set<string>();
  for (const first of output.tickets) {
    const eventId = first.event.id;
    if (seen.has(eventId)) continue;
    seen.add(eventId);
    for (const ticket of output.tickets) {
      if (ticket.event.id === eventId) {
        cards.push({
          kind: "ticket",
          data: ticketCard(ticket, output.holderName),
        });
      }
    }
    const map = output.seatMaps.find((m) => m.event.id === eventId);
    if (map) cards.push({ kind: "seat_map", data: map });
  }
  return cards;
}

function toModelView(output: GetMyTicketsOutput) {
  return {
    tickets: output.tickets.map((ticket) => ({
      status: ticket.status,
      eventId: ticket.event.id,
      title: ticket.event.title,
      genre: ticket.event.genre,
      eventStatus: ticket.event.status,
      hallName: ticket.hall.name,
      whenLabel: ticket.whenLabel,
      section: ticket.seat.section,
      row: ticket.seat.row,
      number: ticket.seat.number,
      zoneLabel: zoneLabel(ticket.seat.priceZone),
      view: ticket.view,
      priceLabel: ticket.priceLabel,
    })),
    moreCount: output.moreCount,
  };
}

// What, when, when not and formats (SPEC §6.2). No dates: these are part of
// the cached prefix.
const GET_MY_TICKETS_DESCRIPTION = `Lists the visitor's own tickets for performances that have not started yet, both valid and returned, with the performance, hall and seat. Use it for every question about the visitor's tickets, seats or bookings, and again whenever the visitor refers to a ticket from an earlier answer. Optional range: date_from and date_to, London calendar days as YYYY-MM-DD, both or neither, from date_from to date_to inclusive; for one day give the same day twice. With a range the result holds only tickets in that range; leave both out for a question without a time. Returns at most ${MY_TICKETS_LIMIT} tickets in start order, each with its status (valid, or returned and no longer valid), the performance's eventId, title, genre and status, the hall, a when label, the seat, its zone label, a description of the view from the seat (the view can be missing) and a price label, plus moreCount, the number of further tickets. Quote dates, times and prices only from these labels. The visitor sees every ticket in the result as a card, and a seat map card for each performance with a valid ticket. Do not use it for the playbill (use search_events) or for free seats (use get_availability).`;

// Appended by the core after the tool results when there are ticket cards
// (Decision log "Bot mistakes of the eval baseline"; SPEC §6.5). The same
// text every time, no dates: it must agree with the ticket rules of the
// prompt.
const GET_MY_TICKETS_NOTE = `Note: the tickets in these results are already shown to the visitor as cards under your reply, so never say that the cards are above. Write a lead-in of one or two sentences that does not retell the hall, zone, row, seat, day, date, time or price, in any reply language; you may name the show by its title. When the visitor asks about a particular detail, such as the price, the view or the seat, answer it from these results. If one of these tickets is returned, say plainly that it is no longer valid; if one of these performances is cancelled, say plainly that it is cancelled. Mention neither when there is none. When moreCount is above zero, also say that the visitor has more tickets and ask them to narrow down by day.`;

export function createMyTicketsTools(data: MyTicketsData): AnyAgentTool[] {
  return [
    defineTool({
      name: "get_my_tickets",
      description: GET_MY_TICKETS_DESCRIPTION,
      input: GetMyTicketsInput,
      output: GetMyTicketsOutput,
      async run(input, ctx) {
        const { holderName, tickets, total } = await data.listUpcoming({
          userId: ctx.userId,
          now: ctx.now,
          // [London 00:00 of date_from, London 00:00 after date_to)
          ...(input.date_from && input.date_to
            ? {
                from: londonInstant(input.date_from, "00:00"),
                to: londonInstant(addDays(input.date_to, 1), "00:00"),
              }
            : {}),
          limit: MY_TICKETS_LIMIT,
        });

        // A map for each scheduled performance with a returned valid ticket;
        // only those tickets are "yours" (Decision log "US-7a details").
        const mapEvents: string[] = [];
        for (const ticket of tickets) {
          if (
            ticket.status === "valid" &&
            ticket.event.status === "scheduled" &&
            !mapEvents.includes(ticket.event.id)
          ) {
            mapEvents.push(ticket.event.id);
          }
        }
        const rows =
          mapEvents.length > 0
            ? await data.seatMaps({ eventIds: mapEvents })
            : [];
        const seatMaps = mapEvents.flatMap((eventId) => {
          const row = rows.find((r) => r.eventId === eventId);
          if (!row) return [];
          const event = tickets.find((t) => t.event.id === eventId)!.event;
          const yours = tickets
            .filter((t) => t.event.id === eventId && t.status === "valid")
            .map((t) => t.seat);
          return [
            {
              event: {
                id: event.id,
                title: event.title,
                startsAt: event.startsAt,
              },
              hall: {
                key: row.hall.key,
                name: row.hall.name,
                layout: HallLayout.parse(row.hall.layout),
              },
              seats: seatStates(row.seats, row.soldSeats, yours),
            },
          ];
        });

        return {
          holderName,
          tickets: tickets.map((ticket) => ({
            ...ticket,
            whenLabel: whenLabel(new Date(ticket.event.startsAt), ctx.now),
            priceLabel: priceLabel(ticket.seat.pricePence),
          })),
          moreCount: Math.max(0, total - tickets.length),
          seatMaps,
        };
      },
      cards: toMyTicketsCards,
      resultNote: GET_MY_TICKETS_NOTE,
      forModel: { schema: GetMyTicketsModelView, view: toModelView },
    }),
  ];
}
