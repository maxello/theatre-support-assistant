import { afterEach, describe, expect, it, vi } from "vitest";
import { StoredCard } from "../events";
import type { MyTicket, UpcomingTicket } from "@/server/my-tickets";
import {
  createMyTicketsTools,
  GetMyTicketsModelView,
  GetMyTicketsOutput,
  MY_TICKETS_LIMIT,
  seatStates,
  toMyTicketsCards,
  type MyTicketsData,
  type SeatMapRow,
  type SeatRef,
  type SeatRow,
} from "./my-tickets";
import {
  toToolDefinitions,
  type AnyAgentTool,
  type ToolContext,
} from "./registry";

// US-7a AC1-AC6 (SPEC §6.1, §6.2, §8.1; Decision log "US-7 details",
// "US-7a details"; plan I1-I5, R1-R5, V1-V2, S1-S4, C1-C6): get_my_tickets
// with an in-memory MyTicketsData. The SQL side is covered in
// src/server/my-tickets-tool.db.test.ts.

const NOW = new Date("2027-03-26T10:00:00Z"); // Fri 26 Mar, 10:00 GMT
const USER = "0193a0b2-0000-7000-8000-000000000001";
const OTHER_USER = "0193a0b2-0000-7000-8000-000000000002";

const EVENT_1 = {
  id: "0193a0b2-0000-7000-8000-0000000000e1",
  title: "The Lantern Keeper",
  startsAt: "2027-03-27T19:30:00.000Z", // Sat 19:30 GMT
  genre: "drama",
  hall: { key: "large", name: "Main Hall" },
};
const EVENT_2 = {
  id: "0193a0b2-0000-7000-8000-0000000000e2",
  title: "Small Hours",
  startsAt: "2027-03-28T14:00:00.000Z", // Sun 15:00 BST
  genre: "new writing",
  hall: { key: "small", name: "Studio" },
};

type Ev = typeof EVENT_1;

const FRONT_VIEW = "Front stalls, close to the stage.";

const ticket = (
  n: number,
  event: Ev,
  seat: SeatRef & {
    priceZone?: string;
    pricePence?: number;
    view?: string | null;
  },
  status: "valid" | "returned" = "valid",
  eventStatus: "scheduled" | "cancelled" = "scheduled",
): UpcomingTicket => ({
  id: `0193a0b2-0000-7000-8000-0000000000a${n}`,
  status,
  event: {
    id: event.id,
    title: event.title,
    startsAt: event.startsAt,
    genre: event.genre,
    status: eventStatus,
  },
  hall: { ...event.hall },
  seat: {
    section: seat.section,
    row: seat.row,
    number: seat.number,
    priceZone: seat.priceZone ?? "stalls-front",
    pricePence: seat.pricePence ?? 2500,
  },
  view: seat.view === undefined ? FRONT_VIEW : seat.view,
});

const ref = (
  section: SeatRef["section"],
  row: number,
  number: number,
): SeatRef => ({ section, row, number });

// Persona A's shape: two valid tickets for one performance.
const A1 = ticket(1, EVENT_1, ref("stalls", 1, 1));
const A2 = ticket(2, EVENT_1, { ...ref("stalls", 1, 2), pricePence: 2250 });
// Persona B's shape: one returned ticket.
const B1 = ticket(3, EVENT_2, ref("studio", 2, 4), "returned");
// A second performance with a valid ticket.
const E2 = ticket(4, EVENT_2, ref("studio", 1, 1));

const LAYOUT = {
  viewBox: { x: 0, y: 0, width: 100, height: 100 },
  stage: {
    points: [
      [0, 0],
      [100, 0],
      [50, 20],
    ] as [number, number][],
  },
  sections: [{ section: "stalls" as const, label: "Stalls", x: 50, y: 90 }],
  aisles: [],
};

const seat = (
  section: SeatRef["section"],
  row: number,
  number: number,
  isWheelchair = false,
): SeatRow => ({
  section,
  row,
  number,
  x: number * 10,
  y: row * 10,
  angle: 0,
  isWheelchair,
});

const LARGE_SEATS = [
  seat("stalls", 1, 1),
  seat("stalls", 1, 2),
  seat("stalls", 1, 3),
  seat("stalls", 2, 1, true),
];
const SMALL_SEATS = [
  seat("studio", 1, 1),
  seat("studio", 1, 2),
  seat("studio", 2, 4),
];

// The sold set holds every valid ticket of the event, A's own seats too.
const MAP_ROWS: SeatMapRow[] = [
  {
    eventId: EVENT_1.id,
    hall: { ...EVENT_1.hall, layout: LAYOUT },
    seats: LARGE_SEATS,
    soldSeats: [ref("stalls", 1, 1), ref("stalls", 1, 2), ref("stalls", 1, 3)],
  },
  {
    eventId: EVENT_2.id,
    hall: { ...EVENT_2.hall, layout: LAYOUT },
    seats: SMALL_SEATS,
    soldSeats: [ref("studio", 1, 1)],
  },
];

const A_MAP = {
  event: { id: EVENT_1.id, title: EVENT_1.title, startsAt: EVENT_1.startsAt },
  hall: { key: "large", name: "Main Hall", layout: LAYOUT },
  seats: [
    { ...seat("stalls", 1, 1), state: "yours" as const },
    { ...seat("stalls", 1, 2), state: "yours" as const },
    { ...seat("stalls", 1, 3), state: "sold" as const },
    { ...seat("stalls", 2, 1, true), state: "available" as const },
  ],
};

const E2_MAP = {
  event: { id: EVENT_2.id, title: EVENT_2.title, startsAt: EVENT_2.startsAt },
  hall: { key: "small", name: "Studio", layout: LAYOUT },
  seats: [
    { ...seat("studio", 1, 1), state: "yours" as const },
    { ...seat("studio", 1, 2), state: "available" as const },
    { ...seat("studio", 2, 4), state: "available" as const },
  ],
};

const A1_OUT = {
  ...A1,
  whenLabel: "Tomorrow, Saturday 27 March, 19:30",
  priceLabel: "£25",
};
const A2_OUT = {
  ...A2,
  whenLabel: "Tomorrow, Saturday 27 March, 19:30",
  priceLabel: "£22.50",
};
const B1_OUT = {
  ...B1,
  whenLabel: "Sunday 28 March, 15:00",
  priceLabel: "£25",
};
const E2_OUT = {
  ...E2,
  whenLabel: "Sunday 28 March, 15:00",
  priceLabel: "£25",
};

const A_OUTPUT = {
  holderName: "Emma Carter",
  tickets: [A1_OUT, A2_OUT],
  moreCount: 0,
  seatMaps: [A_MAP],
};

const ticketCard = (t: MyTicket, holderName = "Emma Carter") => ({
  kind: "ticket",
  data: {
    ticketId: t.id,
    status: t.status,
    event: { ...t.event },
    hall: { ...t.hall },
    seat: { ...t.seat },
    holderName,
  },
});

function fakeData(
  options: {
    tickets?: UpcomingTicket[];
    total?: number;
    holderName?: string;
  } = {},
) {
  const tickets = options.tickets ?? [A1, A2];
  return {
    listUpcoming: vi.fn<MyTicketsData["listUpcoming"]>(async () => ({
      holderName: options.holderName ?? "Emma Carter",
      tickets,
      total: options.total ?? tickets.length,
    })),
    seatMaps: vi.fn<MyTicketsData["seatMaps"]>(async ({ eventIds }) =>
      MAP_ROWS.filter((row) => eventIds.includes(row.eventId)),
    ),
  };
}

function toolOf(data: MyTicketsData): AnyAgentTool {
  const tool = createMyTicketsTools(data).find(
    (t) => t.name === "get_my_tickets",
  );
  expect(tool).toBeDefined();
  return tool!;
}

const ctx = (now: Date = NOW, userId = USER): ToolContext => ({
  userId,
  now,
  signal: new AbortController().signal,
});

// Runs the tool as the core does: Zod input, run, Zod output.
async function call(
  tool: AnyAgentTool,
  raw: unknown,
  options: { now?: Date; userId?: string } = {},
) {
  const input = tool.input.parse(raw);
  return tool.output.parse(
    await tool.run(input, ctx(options.now, options.userId)),
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe("get_my_tickets input", () => {
  const tool = toolOf(fakeData());

  it("I1: accepts no range, one day as the same day twice, and a multi-day range", () => {
    expect(tool.input.safeParse({}).success).toBe(true);
    expect(
      tool.input.safeParse({ date_from: "2027-03-27", date_to: "2027-03-27" })
        .success,
    ).toBe(true);
    expect(
      tool.input.safeParse({ date_from: "2027-03-22", date_to: "2027-04-30" })
        .success,
    ).toBe(true);
  });

  const BAD_DAYS = [
    ["a day that does not exist", "2027-02-30"],
    ["a British date", "27/03/2027"],
    ["a relative word", "tomorrow"],
    ["a day without zero padding", "2027-3-7"],
    ["a date with a time", "2027-03-27T19:30"],
  ];

  it.each(BAD_DAYS)("I2: rejects %s as date_from", (_label, day) => {
    expect(
      tool.input.safeParse({ date_from: day, date_to: "2027-12-31" }).success,
    ).toBe(false);
  });

  it.each(BAD_DAYS)("I2: rejects %s as date_to", (_label, day) => {
    expect(
      tool.input.safeParse({ date_from: "2027-01-01", date_to: day }).success,
    ).toBe(false);
  });

  it.each([
    ["a user_id", { user_id: OTHER_USER }],
    ["a userId", { userId: OTHER_USER }],
    [
      "a limit next to the range",
      { date_from: "2027-03-27", date_to: "2027-03-27", limit: 20 },
    ],
    ["the old single date", { date: "2027-03-27" }],
  ])("I3: rejects %s (no user parameter, strict)", (_label, raw) => {
    expect(tool.input.safeParse(raw).success).toBe(false);
  });

  it.each([
    ["only date_from", { date_from: "2027-03-27" }],
    ["only date_to", { date_to: "2027-03-27" }],
  ])("I6: rejects %s (both or neither)", (_label, raw) => {
    expect(tool.input.safeParse(raw).success).toBe(false);
  });

  it("I7: rejects date_from after date_to", () => {
    expect(
      tool.input.safeParse({ date_from: "2027-03-28", date_to: "2027-03-27" })
        .success,
    ).toBe(false);
  });
});

describe("get_my_tickets definition", () => {
  const tool = toolOf(fakeData());
  const [definition] = toToolDefinitions([tool]);

  it("I4: is strict with an optional date range and no user parameter", () => {
    expect(definition.name).toBe("get_my_tickets");
    expect(definition.strict).toBe(true);
    const schema = definition.input_schema as Record<string, unknown> & {
      properties: Record<string, Record<string, unknown>>;
    };
    expect(schema.additionalProperties).toBe(false);
    expect(Object.keys(schema.properties)).toEqual(["date_from", "date_to"]);
    expect(schema.required ?? []).toEqual([]);
    for (const key of ["date_from", "date_to"]) {
      expect(schema.properties[key]).toEqual({
        type: "string",
        pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
      });
    }
  });

  it("I5: describes what, when, when not and the format", () => {
    const text = tool.description.toLowerCase();
    for (const phrase of [
      "own tickets",
      "every question",
      "again",
      "date_from",
      "date_to",
      "both or neither",
      "same day",
      "only tickets in that range",
      "yyyy-mm-dd",
      "london",
      "returned",
      "card",
      "label",
      "do not use",
      "search_events",
      "get_availability",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    expect(tool.description).not.toMatch(/\b20\d{2}\b/);
    expect(tool.description).not.toMatch(/\b\d{4}-\d{2}-\d{2}\b/);
  });
});

describe("get_my_tickets run", () => {
  it("R1: passes the turn's userId and now and the limit, no bounds without a date", async () => {
    const data = fakeData();
    await call(toolOf(data), {}, { userId: OTHER_USER });
    expect(MY_TICKETS_LIMIT).toBe(6);
    expect(data.listUpcoming).toHaveBeenCalledOnce();
    expect(data.listUpcoming.mock.calls[0][0]).toStrictEqual({
      userId: OTHER_USER,
      now: NOW,
      limit: 6,
    });
  });

  it.each([
    [
      "a GMT day",
      "2027-03-27",
      "2027-03-27T00:00:00.000Z",
      "2027-03-28T00:00:00.000Z",
    ],
    [
      "the day the clocks go forward",
      "2027-03-28",
      "2027-03-28T00:00:00.000Z",
      "2027-03-28T23:00:00.000Z",
    ],
  ])(
    "R2: one day as a range gives London-midnight bounds on %s",
    async (_l, date, from, to) => {
      const data = fakeData();
      await call(toolOf(data), { date_from: date, date_to: date });
      expect(data.listUpcoming).toHaveBeenCalledOnce();
      const args = data.listUpcoming.mock.calls[0][0];
      expect(args.userId).toBe(USER);
      expect(args.now).toEqual(NOW);
      expect(args.limit).toBe(6);
      expect(args.from?.toISOString()).toBe(from);
      expect(args.to?.toISOString()).toBe(to);
    },
  );

  it("R6: a week across the clocks change gives London 00:00 of date_from to London 00:00 after date_to", async () => {
    const data = fakeData();
    // Mon 22 Mar (GMT) to Sun 28 Mar 2027 (BST from 01:00 UTC).
    await call(toolOf(data), {
      date_from: "2027-03-22",
      date_to: "2027-03-28",
    });
    expect(data.listUpcoming).toHaveBeenCalledOnce();
    const args = data.listUpcoming.mock.calls[0][0];
    expect(args.now).toEqual(NOW);
    expect(args.from?.toISOString()).toBe("2027-03-22T00:00:00.000Z");
    expect(args.to?.toISOString()).toBe("2027-03-28T23:00:00.000Z");
  });

  it("R3: returns the tickets with code-made labels, moreCount and the holder", async () => {
    const data = fakeData({ total: 9 });
    const output = await call(toolOf(data), {});
    expect(output.holderName).toBe("Emma Carter");
    expect(output.tickets).toEqual([A1_OUT, A2_OUT]);
    expect(output.moreCount).toBe(7);
  });

  it("R4: takes now from the turn, never from the system clock", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-06-01T12:00:00Z"));
    const output = await call(toolOf(fakeData()), {});
    expect(
      output.tickets.map((t: { whenLabel: string }) => t.whenLabel),
    ).toEqual([A1_OUT.whenLabel, A2_OUT.whenLabel]);
  });

  it("R5: the output schema holds at most six tickets, a count and no extra field", () => {
    expect(GetMyTicketsOutput.safeParse(A_OUTPUT).success).toBe(true);
    const seven = { ...A_OUTPUT, tickets: Array(7).fill(A1_OUT) };
    expect(GetMyTicketsOutput.safeParse(seven).success).toBe(false);
    expect(
      GetMyTicketsOutput.safeParse({ ...A_OUTPUT, moreCount: -1 }).success,
    ).toBe(false);
    expect(
      GetMyTicketsOutput.safeParse({ ...A_OUTPUT, userId: USER }).success,
    ).toBe(false);
    expect(
      GetMyTicketsOutput.safeParse({
        ...A_OUTPUT,
        tickets: [{ ...A1_OUT, whenLabel: "" }],
      }).success,
    ).toBe(false);
  });
});

describe("get_my_tickets model view", () => {
  const tool = toolOf(fakeData());
  const VIEW = {
    tickets: [
      {
        status: "valid",
        eventId: EVENT_1.id,
        title: EVENT_1.title,
        genre: EVENT_1.genre,
        eventStatus: "scheduled",
        hallName: "Main Hall",
        whenLabel: A1_OUT.whenLabel,
        section: "stalls",
        row: 1,
        number: 1,
        zoneLabel: "Front stalls",
        view: FRONT_VIEW,
        priceLabel: "£25",
      },
      {
        status: "valid",
        eventId: EVENT_1.id,
        title: EVENT_1.title,
        genre: EVENT_1.genre,
        eventStatus: "scheduled",
        hallName: "Main Hall",
        whenLabel: A2_OUT.whenLabel,
        section: "stalls",
        row: 1,
        number: 2,
        zoneLabel: "Front stalls",
        view: FRONT_VIEW,
        priceLabel: "£22.50",
      },
    ],
    moreCount: 0,
  };

  it("V1: gives the model labels and seat fields only", () => {
    expect(tool.forModel).toBeDefined();
    const view = tool.forModel!.view(A_OUTPUT);
    expect(view).toEqual(VIEW);
    const json = JSON.stringify(view);
    for (const hidden of [
      A1.id,
      A2.id,
      "Emma Carter",
      EVENT_1.startsAt,
      "2500",
      "2250",
      "seats",
      "layout",
      "yours",
    ]) {
      expect(json, hidden).not.toContain(hidden);
    }
  });

  it("V2: the view schema is strict", () => {
    expect(tool.forModel).toBeDefined();
    expect(tool.forModel!.schema).toBe(GetMyTicketsModelView);
    expect(GetMyTicketsModelView.safeParse(VIEW).success).toBe(true);
    expect(
      GetMyTicketsModelView.safeParse({ ...VIEW, holderName: "Emma Carter" })
        .success,
    ).toBe(false);
    expect(
      GetMyTicketsModelView.safeParse({
        ...VIEW,
        tickets: [{ ...VIEW.tickets[0], ticketId: A1.id }],
      }).success,
    ).toBe(false);
  });
});

// US-8a follow-up (Decision log "Own seat view"): the model view gives the
// zone label and the seat's view instead of the raw zone key; cards keep
// their payload.
describe("get_my_tickets model view: own seat view", () => {
  const tool = toolOf(fakeData());
  const viewOf = (t: UpcomingTicket) =>
    tool.forModel!.view({
      holderName: "Emma Carter",
      tickets: [
        {
          ...t,
          whenLabel: "Tomorrow, Saturday 27 March, 19:30",
          priceLabel: "£25",
        },
      ],
      moreCount: 0,
      seatMaps: [],
    }) as { tickets: Array<Record<string, unknown>> };

  it.each([
    ["stalls-front", "Front stalls"],
    ["stalls-rear", "Rear stalls"],
    ["studio-front", "Front studio"],
    ["studio-rear", "Rear studio"],
    ["balcony", "Balcony"],
  ])("M1: words the zone key %s as %s", (key, label) => {
    const view = viewOf(
      ticket(1, EVENT_1, { ...ref("stalls", 1, 1), priceZone: key }),
    );
    expect(view.tickets[0].zoneLabel).toBe(label);
  });

  it("M1: an unknown zone key gives zoneLabel null", () => {
    const view = viewOf(
      ticket(1, EVENT_1, { ...ref("stalls", 1, 1), priceZone: "foreign" }),
    );
    expect(view.tickets[0].zoneLabel).toBeNull();
  });

  it("M2: passes the seat's view, and a missing view as null", () => {
    const rear = "Rear stalls, with a full view of the stage.";
    expect(
      viewOf(ticket(1, EVENT_1, { ...ref("stalls", 5, 1), view: rear }))
        .tickets[0].view,
    ).toBe(rear);
    expect(
      viewOf(ticket(1, EVENT_1, { ...ref("stalls", 5, 1), view: null }))
        .tickets[0].view,
    ).toBeNull();
  });

  it("M3: the model view has no raw zone key", () => {
    const view = viewOf(A1);
    expect(view.tickets[0]).not.toHaveProperty("priceZone");
    expect(JSON.stringify(view)).not.toContain("stalls-front");
  });

  it("M4: the view schema allows null zone and view and rejects priceZone", () => {
    const base = viewOf(A1);
    expect(
      GetMyTicketsModelView.safeParse({
        ...base,
        tickets: [{ ...base.tickets[0], zoneLabel: null, view: null }],
      }).success,
    ).toBe(true);
    expect(
      GetMyTicketsModelView.safeParse({
        ...base,
        tickets: [{ ...base.tickets[0], priceZone: "stalls-front" }],
      }).success,
    ).toBe(false);
  });

  it("M5: the run output carries each seat's view from the data layer", async () => {
    const quiet = ticket(2, EVENT_1, { ...ref("stalls", 1, 2), view: null });
    const output = await call(toolOf(fakeData({ tickets: [A1, quiet] })), {});
    expect(output.tickets.map((t: { view: unknown }) => t.view)).toEqual([
      FRONT_VIEW,
      null,
    ]);
  });

  it("M6: the cards do not change: no view in the ticket or seat map payload", async () => {
    const output = await call(toolOf(fakeData()), {});
    const cards = toMyTicketsCards(output);
    expect(cards).toEqual([
      ticketCard(A1),
      ticketCard(A2),
      { kind: "seat_map", data: A_MAP },
    ]);
    const json = JSON.stringify(cards);
    expect(json).not.toContain(FRONT_VIEW);
    expect(json).not.toMatch(/"view"|viewDescription|zoneLabel/);
  });
});

describe("seat maps", () => {
  it("S1: yours beats sold beats available, every hall seat once", () => {
    const states = seatStates(
      LARGE_SEATS,
      [ref("stalls", 1, 1), ref("stalls", 1, 3)],
      [ref("stalls", 1, 1), ref("stalls", 1, 2)],
    );
    expect(states).toEqual([
      { ...seat("stalls", 1, 1), state: "yours" as const },
      { ...seat("stalls", 1, 2), state: "yours" as const },
      { ...seat("stalls", 1, 3), state: "sold" as const },
      { ...seat("stalls", 2, 1, true), state: "available" as const },
    ]);
  });

  it("S2: two valid tickets for one performance give one map with two yours", async () => {
    const data = fakeData();
    const output = await call(toolOf(data), {});
    expect(data.seatMaps).toHaveBeenCalledWith({ eventIds: [EVENT_1.id] });
    expect(output.seatMaps).toEqual([A_MAP]);
  });

  it("S3: only the returned tickets mark yours; a ticket cut by the limit stays sold", async () => {
    const data = fakeData({ tickets: [A1], total: 2 });
    const output = await call(toolOf(data), {});
    expect(output.moreCount).toBe(1);
    expect(output.seatMaps).toHaveLength(1);
    const states = output.seatMaps[0].seats.map(
      (s: { state: string }) => s.state,
    );
    expect(states).toEqual(["yours", "sold", "sold", "available"]);
  });

  it("S4: no map for only returned tickets or a cancelled performance", async () => {
    const returned = fakeData({ tickets: [B1], holderName: "James Whitaker" });
    const bOutput = await call(toolOf(returned), {});
    expect(bOutput.tickets).toHaveLength(1);
    expect(bOutput.seatMaps).toEqual([]);
    expect(returned.seatMaps).not.toHaveBeenCalled();

    const cancelled = fakeData({
      tickets: [ticket(5, EVENT_1, ref("stalls", 1, 1), "valid", "cancelled")],
    });
    const cOutput = await call(toolOf(cancelled), {});
    expect(cOutput.tickets).toHaveLength(1);
    expect(cOutput.seatMaps).toEqual([]);
    expect(cancelled.seatMaps).not.toHaveBeenCalled();

    const mixed = fakeData({ tickets: [A1, B1] });
    const mOutput = await call(toolOf(mixed), {});
    expect(mixed.seatMaps).toHaveBeenCalledWith({ eventIds: [EVENT_1.id] });
    expect(
      mOutput.seatMaps.map((m: { event: { id: string } }) => m.event.id),
    ).toEqual([EVENT_1.id]);
  });
});

describe("ticket and seat map cards", () => {
  it("C1: persona A gives two ticket cards, then one seat map", () => {
    expect(toMyTicketsCards(A_OUTPUT)).toEqual([
      ticketCard(A1),
      ticketCard(A2),
      { kind: "seat_map", data: A_MAP },
    ]);
  });

  it("C2: a returned ticket gives a ticket card and no map", () => {
    const output = {
      holderName: "James Whitaker",
      tickets: [B1_OUT],
      moreCount: 0,
      seatMaps: [],
    };
    expect(toMyTicketsCards(output)).toEqual([
      ticketCard(B1, "James Whitaker"),
    ]);
  });

  it("C3: no tickets give no cards", () => {
    expect(
      toMyTicketsCards({
        holderName: "Olivia Bennett",
        tickets: [],
        moreCount: 0,
        seatMaps: [],
      }),
    ).toEqual([]);
  });

  it("C4: for each performance its ticket cards, then its map", () => {
    const output = {
      holderName: "Emma Carter",
      tickets: [A1_OUT, A2_OUT, E2_OUT],
      moreCount: 0,
      seatMaps: [A_MAP, E2_MAP],
    };
    expect(toMyTicketsCards(output)).toEqual([
      ticketCard(A1),
      ticketCard(A2),
      { kind: "seat_map", data: A_MAP },
      ticketCard(E2),
      { kind: "seat_map", data: E2_MAP },
    ]);
  });

  it("C5: every card is a valid stored card, without labels", () => {
    const cards = toMyTicketsCards(A_OUTPUT);
    expect(cards).toHaveLength(3);
    for (const card of cards) {
      expect(StoredCard.safeParse(card).success).toBe(true);
    }
    expect(JSON.stringify(cards)).not.toContain("Tomorrow");
    expect(JSON.stringify(cards)).not.toContain("£");
  });

  it("C6: cards and the model view are hooks of get_my_tickets", async () => {
    const data = fakeData();
    const tool = toolOf(data);
    expect(tool.cards).toBeDefined();
    expect(tool.forModel).toBeDefined();
    const output = await call(tool, {});
    expect(tool.cards!(output)).toEqual(toMyTicketsCards(A_OUTPUT));
  });
});

// Decision log "Bot mistakes of the eval baseline" (2) (SPEC §6.5): the fixed
// note the core appends after the results when there are ticket cards. Key
// phrases only.
describe("get_my_tickets result note", () => {
  const tool = toolOf(fakeData());
  const note = (tool.resultNote ?? "").toLowerCase();

  it("TN1: declares the note: cards under the reply, never above; no digits or dates", () => {
    expect(tool.resultNote).toBeDefined();
    expect(note).toMatch(/already shown[^.]*cards under your reply/);
    expect(note).toMatch(/never say that the cards are above/);
    expect(note).not.toMatch(/[0-9]/);
  });

  it("TN2: a short lead-in that retells no ticket details in any language; the title may be named", () => {
    expect(note).toMatch(
      /lead-in of one or two sentences that does not retell the hall, zone, row, seat, day, date, time or price, in any reply language/,
    );
    expect(note).toMatch(/may name the show by its title/);
  });

  it("TN3: a detail the visitor asks about is answered from the results", () => {
    expect(note).toMatch(
      /asks about a particular detail, such as the price, the view or the seat, answer it from these results/,
    );
  });

  it("TN4: returned and cancelled are said only when there is one; more tickets are still said", () => {
    expect(note).toMatch(
      /if one of these tickets is returned, say plainly that it is no longer valid/,
    );
    expect(note).toMatch(
      /if one of these performances is cancelled, say plainly that it is cancelled/,
    );
    expect(note).toContain("mention neither when there is none");
    expect(note).toMatch(
      /morecount is above zero[^.]*more tickets[^.]*narrow down by day/,
    );
  });
});
