import { describe, expect, it } from "vitest";
import { AgentEventSchema, StoredCitation } from "./events";

// US-5a AC2: the stream event schemas (SPEC §5.5), shared by the core, the
// HTTP layer and the UI. All seven kinds are defined; `card` and `citation`
// are not produced in 5a.

const MESSAGE_ID = "0193a0b2-7c1d-7e4f-8a9b-0c1d2e3f4a5b";

// A valid event card payload (US-6a, plan D5).
const EVENT_CARD = {
  eventId: "0193a0b2-0000-7000-8000-0000000000e1",
  title: "The Lantern Keeper",
  genre: "drama",
  hall: { key: "large", name: "Main Hall" },
  description: "A lighthouse keeper and a stranded sailor wait out a storm.",
  startsAt: "2027-03-27T19:30:00.000Z",
  priceFromPence: 2500,
};

// Valid ticket and seat map payloads (US-7a, AC4).
const TICKET_CARD = {
  ticketId: "0193a0b2-0000-7000-8000-0000000000a1",
  status: "valid",
  event: {
    id: "0193a0b2-0000-7000-8000-0000000000e1",
    title: "The Lantern Keeper",
    startsAt: "2027-03-27T19:30:00.000Z",
    genre: "drama",
    status: "scheduled",
  },
  hall: { key: "large", name: "Main Hall" },
  seat: {
    section: "stalls",
    row: 1,
    number: 2,
    priceZone: "Front stalls",
    pricePence: 2500,
  },
  holderName: "Emma Carter",
};

const LAYOUT = {
  viewBox: { x: 0, y: 0, width: 100, height: 100 },
  stage: {
    points: [
      [0, 0],
      [100, 0],
      [50, 20],
    ],
  },
  sections: [{ section: "stalls", label: "Stalls", x: 50, y: 90 }],
  aisles: [],
};

const MAP_SEAT = {
  section: "stalls",
  row: 1,
  number: 2,
  x: 20,
  y: 10,
  angle: 0,
  isWheelchair: false,
  state: "yours",
};

const SEAT_MAP_CARD = {
  event: {
    id: "0193a0b2-0000-7000-8000-0000000000e1",
    title: "The Lantern Keeper",
    startsAt: "2027-03-27T19:30:00.000Z",
  },
  hall: { key: "large", name: "Main Hall", layout: LAYOUT },
  seats: [
    { ...MAP_SEAT, number: 1, x: 10, state: "sold" },
    MAP_SEAT,
    { ...MAP_SEAT, number: 3, x: 30, state: "available", isWheelchair: true },
  ],
};

const valid = {
  text_delta: { type: "text_delta", text: "Good evening" },
  tool_started: { type: "tool_started", tool: "search_events" },
  tool_finished_ok: {
    type: "tool_finished",
    tool: "search_events",
    status: "ok",
  },
  tool_finished_error: {
    type: "tool_finished",
    tool: "search_events",
    status: "error",
  },
  card: { type: "card", kind: "event", data: EVENT_CARD },
  card_ticket: { type: "card", kind: "ticket", data: TICKET_CARD },
  card_seat_map: { type: "card", kind: "seat_map", data: SEAT_MAP_CARD },
  citation: {
    type: "citation",
    chunkId: "returns/refunds#2",
    sectionPath: "Returns > Refunds",
    quote: "Tickets can be returned up to 24 hours before the performance.",
  },
  notice: { type: "notice", text: "Transferring you to the duty manager." },
  done: { type: "done", messageId: MESSAGE_ID, unsourced: false },
  error: { type: "error", message: "Something went wrong." },
} as const;

describe("AgentEventSchema", () => {
  it.each(Object.entries(valid))("accepts a valid %s event", (_, event) => {
    expect(AgentEventSchema.safeParse(event).success).toBe(true);
  });

  it("covers all seven kinds", () => {
    const kinds = new Set(Object.values(valid).map((event) => event.type));
    expect([...kinds].sort()).toEqual(
      [
        "card",
        "citation",
        "done",
        "error",
        "notice",
        "text_delta",
        "tool_finished",
        "tool_started",
      ].sort(),
    );
  });

  const invalid: Array<[string, unknown]> = [
    ["an unknown type", { type: "thinking_delta", text: "x" }],
    ["a missing type", { text: "x" }],
    ["an empty text delta", { type: "text_delta", text: "" }],
    ["a text delta without text", { type: "text_delta" }],
    [
      "an extra field",
      { type: "text_delta", text: "x", stack: "Error: at db.ts" },
    ],
    ["a tool_started without a tool", { type: "tool_started" }],
    [
      "a tool_started with the tool input",
      { type: "tool_started", tool: "t", input: { userId: "u" } },
    ],
    [
      "an unknown tool status",
      { type: "tool_finished", tool: "t", status: "running" },
    ],
    ["an unknown card kind", { type: "card", kind: "receipt", data: {} }],
    ["a card without data", { type: "card", kind: "event" }],
    // US-6a AC4: kind event has a strict Zod payload.
    [
      "an event card with any data",
      { type: "card", kind: "event", data: { anything: 1 } },
    ],
    [
      "an event card without a title",
      {
        type: "card",
        kind: "event",
        data: { ...EVENT_CARD, title: undefined },
      },
    ],
    [
      "an event card with a non-ISO startsAt",
      {
        type: "card",
        kind: "event",
        data: { ...EVENT_CARD, startsAt: "Saturday 27 March, 19:30" },
      },
    ],
    [
      "an event card with a pre-formatted label",
      {
        type: "card",
        kind: "event",
        data: { ...EVENT_CARD, whenLabel: "Tomorrow, 19:30" },
      },
    ],
    [
      "an event card with a non-integer price",
      {
        type: "card",
        kind: "event",
        data: { ...EVENT_CARD, priceFromPence: 25.5 },
      },
    ],
    // US-7a AC4: kinds ticket and seat_map have strict Zod payloads.
    [
      "a ticket card with any data",
      { type: "card", kind: "ticket", data: { ticketId: "t1" } },
    ],
    [
      "a ticket card without a holder name",
      {
        type: "card",
        kind: "ticket",
        data: { ...TICKET_CARD, holderName: undefined },
      },
    ],
    [
      "a ticket card with a user id",
      {
        type: "card",
        kind: "ticket",
        data: {
          ...TICKET_CARD,
          userId: "0193a0b2-0000-7000-8000-000000000001",
        },
      },
    ],
    [
      "a seat map with an unknown seat state",
      {
        type: "card",
        kind: "seat_map",
        data: { ...SEAT_MAP_CARD, seats: [{ ...MAP_SEAT, state: "selected" }] },
      },
    ],
    [
      "a seat map seat with a ticket id",
      {
        type: "card",
        kind: "seat_map",
        data: {
          ...SEAT_MAP_CARD,
          seats: [
            { ...MAP_SEAT, ticketId: "0193a0b2-0000-7000-8000-0000000000a9" },
          ],
        },
      },
    ],
    [
      "a seat map with a layout without a stage",
      {
        type: "card",
        kind: "seat_map",
        data: {
          ...SEAT_MAP_CARD,
          hall: {
            ...SEAT_MAP_CARD.hall,
            layout: { ...LAYOUT, stage: undefined },
          },
        },
      },
    ],
    [
      "a seat map with a non-ISO startsAt",
      {
        type: "card",
        kind: "seat_map",
        data: {
          ...SEAT_MAP_CARD,
          event: { ...SEAT_MAP_CARD.event, startsAt: "Saturday 27 March" },
        },
      },
    ],
    [
      "a citation without a quote",
      { type: "citation", chunkId: "a", sectionPath: "A" },
    ],
    ["a notice without text", { type: "notice" }],
    [
      "a done event with a non-UUID message id",
      { type: "done", messageId: "msg_1", unsourced: false },
    ],
    [
      "a done event without the unsourced flag",
      { type: "done", messageId: MESSAGE_ID },
    ],
    ["an error without a message", { type: "error" }],
    ["a string", "text_delta"],
    ["null", null],
  ];

  it.each(invalid)("rejects %s", (_, event) => {
    expect(AgentEventSchema.safeParse(event).success).toBe(false);
  });
});

// US-11b AC5 (plan E1): the stored citation shape, shared by the event,
// messages.citations and the citations hook.
describe("StoredCitation (US-11b)", () => {
  const citation = {
    chunkId: "tickets/returning-a-ticket#0",
    sectionPath: "Tickets > Returning a ticket",
    quote: "You can return a ticket up to **48 hours before**.",
  };

  it("E1: accepts a citation and matches the event without its type", () => {
    expect(StoredCitation.parse(citation)).toEqual(citation);
    expect(AgentEventSchema.parse({ type: "citation", ...citation })).toEqual({
      type: "citation",
      ...citation,
    });
  });

  it.each([
    ["an extra key", { ...citation, source: "kb/tickets.md" }],
    ["the event type", { ...citation, type: "citation" }],
    ["an empty chunk id", { ...citation, chunkId: "" }],
    ["an empty section path", { ...citation, sectionPath: "" }],
    ["an empty quote", { ...citation, quote: "" }],
    ["a missing quote", { chunkId: citation.chunkId, sectionPath: "x" }],
  ])("E1: rejects %s", (_label, value) => {
    expect(StoredCitation.safeParse(value).success).toBe(false);
  });
});
