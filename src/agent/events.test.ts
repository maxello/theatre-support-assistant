import { describe, expect, it } from "vitest";
import { AgentEventSchema } from "./events";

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
  card_ticket: { type: "card", kind: "ticket", data: null },
  card_seat_map: { type: "card", kind: "seat_map", data: [] },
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
