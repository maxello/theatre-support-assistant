// Playbill tools (SPEC §6.1, §6.2; US-6a): `search_events` and
// `get_availability`. Read only. Inputs and outputs are Zod-validated; dates
// and counts are computed here and in the data module, never by the model;
// `now` comes from the turn (ToolContext). Data access is injected
// (`PlaybillData`, implemented in src/server/playbill.ts), so the core never
// imports Prisma queries directly.

import { z } from "zod";
import type { CardEvent } from "../events";
import { addDays, londonInstant } from "@/db/seed/london-time";
import { HALL_KEYS, type HallKey } from "@/db/seed/halls";
import { GENRES, type Genre } from "@/db/seed/repertoire";
import { priceLabel, rangeLabel, whenLabel } from "./labels";
import { defineTool, ToolResultError, type AnyAgentTool } from "./registry";

// At most this many events per search; the rest is counted (Decision log
// "Playbill cards").
export const SEARCH_LIMIT = 6;
// Longest searchable range, in calendar days, both ends included.
export const MAX_RANGE_DAYS = 31;

export const EVENT_NOT_FOUND =
  "No upcoming performance was found with this id.";

function isCalendarDay(day: string): boolean {
  try {
    addDays(day, 0);
    return true;
  } catch {
    return false;
  }
}

// A London calendar day, "YYYY-MM-DD". A simple pattern for strict tool use
// (no lookaround, character ranges only); the real-day check is Zod's.
export const Day = z
  .string()
  .regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/)
  .refine(isCalendarDay, { message: "Not a calendar day" });

// Strict tool use does not guarantee enum casing: lowercase strings first.
export const lowercase = (value: unknown) =>
  typeof value === "string" ? value.toLowerCase() : value;

export const SearchEventsInput = z
  .strictObject({
    date_from: Day,
    date_to: Day,
    genre: z.preprocess(lowercase, z.enum(GENRES)).optional(),
    hall: z.preprocess(lowercase, z.enum(HALL_KEYS)).optional(),
  })
  .superRefine((input, ctx) => {
    // Runs even when a field failed: compare only two valid days.
    if (
      typeof input.date_from !== "string" ||
      typeof input.date_to !== "string" ||
      !isCalendarDay(input.date_from) ||
      !isCalendarDay(input.date_to)
    ) {
      return;
    }
    if (input.date_from > input.date_to) {
      ctx.addIssue({
        code: "custom",
        message: "date_from is after date_to",
        path: ["date_to"],
      });
    } else if (addDays(input.date_from, MAX_RANGE_DAYS - 1) < input.date_to) {
      ctx.addIssue({
        code: "custom",
        message: `The range is longer than ${MAX_RANGE_DAYS} days`,
        path: ["date_to"],
      });
    }
  });

const PlaybillEvent = z.strictObject({
  id: z.uuid(),
  title: z.string().min(1),
  genre: z.string().min(1),
  hall: z.strictObject({ key: z.string().min(1), name: z.string().min(1) }),
  description: z.string(),
  startsAt: z.iso.datetime(),
  whenLabel: z.string().min(1),
  priceFromPence: z.number().int().nonnegative(),
  priceFromLabel: z.string().min(1),
});

export const SearchEventsOutput = z.strictObject({
  rangeLabel: z.string().min(1),
  events: z.array(PlaybillEvent).max(SEARCH_LIMIT),
  moreCount: z.number().int().nonnegative(),
});
export type SearchEventsOutput = z.infer<typeof SearchEventsOutput>;

export const GetAvailabilityInput = z.strictObject({ event_id: z.uuid() });

export const GetAvailabilityOutput = z.strictObject({
  eventId: z.uuid(),
  title: z.string().min(1),
  hallName: z.string().min(1),
  whenLabel: z.string().min(1),
  freeSeats: z.number().int().nonnegative(),
  totalSeats: z.number().int().nonnegative(),
});

export interface PlaybillEventRow {
  id: string;
  title: string;
  genre: string;
  hall: { key: string; name: string };
  description: string;
  startsAt: Date;
  // The lowest seat price of the event's hall, in pence.
  priceFromPence: number;
}

export interface EventAvailabilityRow {
  event: { id: string; title: string; hallName: string; startsAt: Date };
  totalSeats: number;
  // Valid tickets of the event.
  soldSeats: number;
}

export interface PlaybillData {
  // Scheduled events with from <= startsAt < to and startsAt > now, in
  // (startsAt, id) order, at most `limit`; `total` counts every match.
  searchEvents(args: {
    from: Date;
    to: Date;
    now: Date;
    genre?: Genre;
    hall?: HallKey;
    limit: number;
  }): Promise<{ events: PlaybillEventRow[]; total: number }>;
  // A scheduled event that starts after `now`, or null.
  findAvailability(args: {
    eventId: string;
    now: Date;
  }): Promise<EventAvailabilityRow | null>;
}

// One event card per event of a successful search, from the validated
// output (SPEC §5.5). Instants and pence only: the UI words them.
export function toEventCards(output: SearchEventsOutput): CardEvent[] {
  return output.events.map((event) => ({
    kind: "event",
    data: {
      eventId: event.id,
      title: event.title,
      genre: event.genre,
      hall: { key: event.hall.key, name: event.hall.name },
      description: event.description,
      startsAt: event.startsAt,
      priceFromPence: event.priceFromPence,
    },
  }));
}

// What, when, when not and formats (SPEC §6.2). No dates: these are part of
// the cached prefix.
const SEARCH_EVENTS_DESCRIPTION = `Searches the theatre playbill: the performances on a range of London calendar days, from date_from to date_to inclusive (at most ${MAX_RANGE_DAYS} days). Use it for any question about what is on, when a show plays or what a show is about, and again whenever the visitor refers to a performance from an earlier answer. Turn relative dates such as "this weekend" or "tomorrow" into days using the current date in the system prompt, and give both days as YYYY-MM-DD. Optional filters: genre, and hall (small is the Studio, large is the Main Hall). Returns at most ${SEARCH_LIMIT} upcoming performances in start order, each with an id, a when label and a price label, plus a range label and moreCount, the number of further matches. Quote dates, times and prices only from these labels. The visitor sees every returned performance as a card. Do not use it for seat counts (use get_availability) or for the visitor's own tickets.`;

// Appended by the core after the tool results when a search produced cards
// (Decision log "Playbill lead-in reminder"; SPEC §6.5). The same text every
// time, no dates: it must agree with the playbill rules of the prompt.
export const SEARCH_EVENTS_NOTE = `Note: the performances in these results are already shown to the visitor as cards under your reply. For a listing, write a lead-in of one or two sentences with no titles, halls, genres, days, dates, times, prices or descriptions, and refer to the range only in the visitor's own relative words, such as "this weekend", never as dates. Name no weekday in a listing, in any reply language, unless the visitor named it. When you answer about one performance, name it once by its title. When moreCount is above zero, also say that more performances matched and ask the visitor to narrow down the search by day, genre or hall, and never say how many performances there are in all. When moreCount is zero, say nothing about it or about further matches.`;

const GET_AVAILABILITY_DESCRIPTION = `Gives the number of free seats for one upcoming performance, counted by the box office system, with its title and a when label. Use it when the visitor asks how many seats are left or whether a performance still has seats. event_id is the id of a performance from a search_events result in this turn; call search_events first if you do not have one. Do not use it for prices, seat positions or the visitor's own tickets, and do not use ids from earlier answers. A performance that is unknown, cancelled or already started gives a not-found error.`;

export function createPlaybillTools(data: PlaybillData): AnyAgentTool[] {
  return [
    defineTool({
      name: "search_events",
      description: SEARCH_EVENTS_DESCRIPTION,
      input: SearchEventsInput,
      output: SearchEventsOutput,
      async run(input, ctx) {
        const { events, total } = await data.searchEvents({
          // [London 00:00 of date_from, London 00:00 after date_to)
          from: londonInstant(input.date_from, "00:00"),
          to: londonInstant(addDays(input.date_to, 1), "00:00"),
          now: ctx.now,
          ...(input.genre ? { genre: input.genre } : {}),
          ...(input.hall ? { hall: input.hall } : {}),
          limit: SEARCH_LIMIT,
        });
        return {
          rangeLabel: rangeLabel(input.date_from, input.date_to, ctx.now),
          events: events.map((event) => ({
            id: event.id,
            title: event.title,
            genre: event.genre,
            hall: { key: event.hall.key, name: event.hall.name },
            description: event.description,
            startsAt: event.startsAt.toISOString(),
            whenLabel: whenLabel(event.startsAt, ctx.now),
            priceFromPence: event.priceFromPence,
            priceFromLabel: priceLabel(event.priceFromPence),
          })),
          moreCount: Math.max(0, total - events.length),
        };
      },
      cards: toEventCards,
      resultNote: SEARCH_EVENTS_NOTE,
    }),
    defineTool({
      name: "get_availability",
      description: GET_AVAILABILITY_DESCRIPTION,
      input: GetAvailabilityInput,
      output: GetAvailabilityOutput,
      async run(input, ctx) {
        const row = await data.findAvailability({
          eventId: input.event_id,
          now: ctx.now,
        });
        // Unknown, past and cancelled look the same (SPEC §8.1).
        if (!row) throw new ToolResultError(EVENT_NOT_FOUND);
        return {
          eventId: row.event.id,
          title: row.event.title,
          hallName: row.event.hallName,
          whenLabel: whenLabel(row.event.startsAt, ctx.now),
          freeSeats: Math.max(0, row.totalSeats - row.soldSeats),
          totalSeats: row.totalSeats,
        };
      },
    }),
  ];
}
