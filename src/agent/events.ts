// Stream events (SPEC §5.5): one schema module for the core, the HTTP layer
// (NDJSON) and the UI. No server-only imports. `card` and `citation` are
// produced from tool and database data only (US-6/7/8, US-11), never from
// model text; their payloads are defined by those stories (the event card:
// US-6a).

import { z } from "zod";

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

const OtherCard = z
  .object({
    type: z.literal("card"),
    kind: z.enum(["ticket", "seat_map"]),
    // Payloads defined with their tools (US-7, US-8).
    data: z.unknown(),
  })
  .strict();

const Card = z.discriminatedUnion("kind", [EventCard, OtherCard]);

// A card without its event `type`: what a tool's card hook returns and what
// `messages.cards` stores (an array of these).
export const StoredCard = z.discriminatedUnion("kind", [
  EventCard.omit({ type: true }),
  OtherCard.omit({ type: true }),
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
