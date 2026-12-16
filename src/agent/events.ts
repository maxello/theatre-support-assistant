// Stream events (SPEC §5.5): one schema module for the core, the HTTP layer
// (NDJSON) and the UI. No server-only imports. `card` and `citation` are
// produced from tool and database data only (US-6/7/8, US-11), never from
// model text; their payloads are defined by those stories (the event card:
// US-6a; the ticket and seat map cards: US-7a).

import { z } from "zod";
import { HallLayout } from "@/db/seed/halls";

const TextDelta = z
  .object({ type: z.literal("text_delta"), text: z.string().min(1) })
  .strict();

const ToolStarted = z
  .object({ type: z.literal("tool_started"), tool: z.string().min(1) })
  .strict();

const ToolFinished = z
  .object({
    type: z.literal("tool_finished"),
    tool: z.string().min(1),
    status: z.enum(["ok", "error"]),
  })
  .strict();

// The event card (US-6a, DESIGN.md §5.6): data from `search_events`, with an
// ISO instant and pence, never pre-formatted labels, so a stored card never
// goes stale; the UI words "Tomorrow", the time and the price.
export const EventCardData = z.strictObject({
  eventId: z.uuid(),
  title: z.string().min(1),
  genre: z.string().min(1),
  hall: z.strictObject({ key: z.string().min(1), name: z.string().min(1) }),
  description: z.string(),
  startsAt: z.iso.datetime(),
  priceFromPence: z.number().int().nonnegative(),
});
export type EventCardData = z.infer<typeof EventCardData>;

const EventCard = z
  .object({
    type: z.literal("card"),
    kind: z.literal("event"),
    data: EventCardData,
  })
  .strict();

const Section = z.enum(["studio", "stalls", "balcony"]);

// The ticket card (US-7a; Decision log "US-7 details"): one of the session
// user's tickets from `get_my_tickets`, with the holder's display name read
// for the session userId. Instants and pence only, as the event card.
export const TicketCardData = z.strictObject({
  ticketId: z.uuid(),
  status: z.enum(["valid", "returned"]),
  event: z.strictObject({
    id: z.uuid(),
    title: z.string().min(1),
    startsAt: z.iso.datetime(),
    genre: z.string().min(1),
    status: z.enum(["scheduled", "cancelled"]),
  }),
  hall: z.strictObject({ key: z.string().min(1), name: z.string().min(1) }),
  seat: z.strictObject({
    section: Section,
    row: z.number().int(),
    number: z.number().int(),
    priceZone: z.string().min(1),
    pricePence: z.number().int().nonnegative(),
  }),
  holderName: z.string().min(1),
});
export type TicketCardData = z.infer<typeof TicketCardData>;

// One state per seat, computed in code: yours > sold > available (Decision
// log "Seat states"). No user or ticket ids (Decision log "US-7 details").
export const SeatMapSeat = z.strictObject({
  section: Section,
  row: z.number().int(),
  number: z.number().int(),
  x: z.number(),
  y: z.number(),
  angle: z.number(),
  isWheelchair: z.boolean(),
  state: z.enum(["available", "sold", "yours"]),
});
export type SeatMapSeat = z.infer<typeof SeatMapSeat>;

// The seat map card (US-7a): every seat of the performance's hall, with the
// hall layout from the seed's contract.
export const SeatMapCardData = z.strictObject({
  event: z.strictObject({
    id: z.uuid(),
    title: z.string().min(1),
    startsAt: z.iso.datetime(),
  }),
  hall: z.strictObject({
    key: z.string().min(1),
    name: z.string().min(1),
    layout: HallLayout,
  }),
  seats: z.array(SeatMapSeat).min(1),
});
export type SeatMapCardData = z.infer<typeof SeatMapCardData>;

const TicketCard = z
  .object({
    type: z.literal("card"),
    kind: z.literal("ticket"),
    data: TicketCardData,
  })
  .strict();

const SeatMapCard = z
  .object({
    type: z.literal("card"),
    kind: z.literal("seat_map"),
    data: SeatMapCardData,
  })
  .strict();

const Card = z.discriminatedUnion("kind", [EventCard, TicketCard, SeatMapCard]);

// A card without its event `type`: what a tool's card hook returns and what
// `messages.cards` stores (an array of these).
export const StoredCard = z.discriminatedUnion("kind", [
  EventCard.omit({ type: true }),
  TicketCard.omit({ type: true }),
  SeatMapCard.omit({ type: true }),
]);
export type CardEvent = z.infer<typeof StoredCard>;

const Citation = z
  .object({
    type: z.literal("citation"),
    chunkId: z.string().min(1),
    sectionPath: z.string().min(1),
    quote: z.string().min(1),
  })
  .strict();

// A citation without its event `type` (US-11b): what a tool's citations hook
// returns and what `messages.citations` stores (an array of these).
export const StoredCitation = Citation.omit({ type: true });
export type StoredCitation = z.infer<typeof StoredCitation>;

const Notice = z
  .object({ type: z.literal("notice"), text: z.string().min(1) })
  .strict();

const Done = z
  .object({
    type: z.literal("done"),
    messageId: z.uuid(),
    unsourced: z.boolean(),
  })
  .strict();

const ErrorEvent = z
  .object({ type: z.literal("error"), message: z.string().min(1) })
  .strict();

export const AgentEventSchema = z.discriminatedUnion("type", [
  TextDelta,
  ToolStarted,
  ToolFinished,
  Card,
  Citation,
  Notice,
  Done,
  ErrorEvent,
]);

export type AgentEvent = z.infer<typeof AgentEventSchema>;
