import { afterEach, describe, expect, it, vi } from "vitest";
import { EventCardData } from "../events";
import { buildHalls, HALL_KEYS } from "@/db/seed/halls";
import { addDays } from "@/db/seed/london-time";
import { GENRES, showsOnDay } from "@/db/seed/repertoire";
import {
  createPlaybillTools,
  EVENT_NOT_FOUND,
  SEARCH_EVENTS_NOTE,
  SearchEventsOutput,
  toEventCards,
  type EventAvailabilityRow,
  type PlaybillData,
  type PlaybillEventRow,
} from "./playbill";
import {
  ToolResultError,
  toToolDefinitions,
  type AnyAgentTool,
  type ToolContext,
} from "./registry";

// US-6a AC1-AC4 (SPEC §6.1, §6.2; Decision log "Playbill cards", "Free
// seats in text", "Dates in playbill answers"; plan D1-D10, A1, A6): the two
// playbill tools with an in-memory PlaybillData. The SQL side is covered in
// src/server/playbill.db.test.ts.

const NOW = new Date("2027-03-26T10:00:00Z"); // Fri 26 Mar, 10:00 GMT

const EVENT_1 = "0193a0b2-0000-7000-8000-0000000000e1";
const EVENT_2 = "0193a0b2-0000-7000-8000-0000000000e2";

const ROWS: PlaybillEventRow[] = [
  {
    id: EVENT_1,
    title: "The Lantern Keeper",
    genre: "drama",
    hall: { key: "large", name: "Main Hall" },
    description: "A lighthouse keeper and a stranded sailor wait out a storm.",
    startsAt: new Date("2027-03-27T19:30:00Z"), // Sat 19:30 GMT
    priceFromPence: 2500,
  },
  {
    id: EVENT_2,
    title: "Small Hours",
    genre: "new writing",
    hall: { key: "small", name: "Studio" },
    description: "A night-shift radio host takes one call too many.",
    startsAt: new Date("2027-03-28T14:00:00Z"), // Sun 15:00 BST
    priceFromPence: 2250,
  },
];

const AVAILABILITY: EventAvailabilityRow = {
  event: {
    id: EVENT_1,
    title: "The Lantern Keeper",
    hallName: "Main Hall",
    startsAt: new Date("2027-03-27T19:30:00Z"),
  },
  totalSeats: 120,
  soldSeats: 7,
};

function fakeData(
  options: {
    events?: PlaybillEventRow[];
    total?: number;
    availability?: EventAvailabilityRow | null;
  } = {},
) {
  const data = {
    searchEvents: vi.fn<PlaybillData["searchEvents"]>(async () => ({
      events: options.events ?? ROWS,
      total: options.total ?? (options.events ?? ROWS).length,
    })),
    findAvailability: vi.fn<PlaybillData["findAvailability"]>(async () =>
      options.availability === undefined ? AVAILABILITY : options.availability,
    ),
  };
  return data;
}

function toolsOf(data: PlaybillData) {
  const tools = createPlaybillTools(data);
  const byName = (name: string): AnyAgentTool => {
    const tool = tools.find((t) => t.name === name);
    expect(tool, name).toBeDefined();
    return tool!;
  };
  return {
    tools,
    search: byName("search_events"),
    availability: byName("get_availability"),
  };
}

const ctx = (now: Date = NOW): ToolContext => ({
  userId: "0193a0b2-0000-7000-8000-000000000001",
  now,
  signal: new AbortController().signal,
});

// Runs a tool as the core does: Zod input, run, Zod output.
async function call(tool: AnyAgentTool, raw: unknown, now: Date = NOW) {
  const input = tool.input.parse(raw);
  return tool.output.parse(await tool.run(input, ctx(now)));
}

afterEach(() => {
  vi.useRealTimers();
});

describe("search_events input", () => {
  const { search } = toolsOf(fakeData());
  const base = { date_from: "2027-03-27", date_to: "2027-03-28" };

  it.each<[string, unknown]>([
    ["a weekend", base],
    ["one day", { date_from: "2027-03-27", date_to: "2027-03-27" }],
    ["exactly 31 days", { date_from: "2027-03-01", date_to: "2027-03-31" }],
    ...GENRES.map((genre): [string, unknown] => [
      `genre ${genre}`,
      { ...base, genre },
    ]),
    ...HALL_KEYS.map((hall): [string, unknown] => [
      `hall ${hall}`,
      { ...base, hall },
    ]),
    ["a capitalised genre", { ...base, genre: "Drama" }],
    ["a genre in title case", { ...base, genre: "New Writing" }],
    ["an upper-case hall", { ...base, hall: "SMALL" }],
  ])("accepts %s", (_, raw) => {
    expect(search.input.safeParse(raw).success).toBe(true);
  });

  it("lowercases genre and hall before the enum", () => {
    expect(
      search.input.parse({ ...base, genre: "New Writing", hall: "Large" }),
    ).toEqual({ ...base, genre: "new writing", hall: "large" });
  });

  it.each([
    ["a day without zero padding", { ...base, date_from: "2027-3-27" }],
    ["a day that does not exist", { ...base, date_from: "2027-02-30" }],
    ["month 13", { ...base, date_to: "2027-13-01" }],
    ["a datetime", { ...base, date_from: "2027-03-27T00:00:00Z" }],
    ["a British date", { ...base, date_from: "27/03/2027" }],
    [
      "date_from after date_to",
      { date_from: "2027-03-28", date_to: "2027-03-27" },
    ],
    ["32 days", { date_from: "2027-03-01", date_to: "2027-04-01" }],
    ["an unknown genre", { ...base, genre: "opera" }],
    ["an unknown hall", { ...base, hall: "balcony" }],
    ["a non-string genre", { ...base, genre: 42 }],
    ["an extra property", { ...base, userId: "someone-else" }],
    ["a missing date_to", { date_from: "2027-03-27" }],
  ])("rejects %s", (_, raw) => {
    expect(search.input.safeParse(raw).success).toBe(false);
  });
});

describe("search_events run", () => {
  it("passes London-midnight bounds, now, filters and the limit to the data", async () => {
    const data = fakeData();
    const { search } = toolsOf(data);

    await call(search, {
      date_from: "2027-03-27",
      date_to: "2027-03-28",
      genre: "New Writing",
      hall: "small",
    });

    expect(data.searchEvents).toHaveBeenCalledWith({
      // 00:00 GMT on Saturday 27 March.
      from: new Date("2027-03-27T00:00:00Z"),
      // 00:00 BST on Monday 29 March: the day after date_to.
      to: new Date("2027-03-28T23:00:00Z"),
      now: NOW,
      genre: "new writing",
      hall: "small",
      limit: 6,
    });
  });

  it("leaves out filters that were not given", async () => {
    const data = fakeData();
    const { search } = toolsOf(data);

    await call(search, { date_from: "2027-03-27", date_to: "2027-03-27" });

    const [args] = data.searchEvents.mock.calls[0];
    expect(args.genre).toBeUndefined();
    expect(args.hall).toBeUndefined();
    expect(args.to).toEqual(new Date("2027-03-28T00:00:00Z"));
  });

  it("returns events with code-made labels, the range label and moreCount", async () => {
    const { search } = toolsOf(fakeData({ total: 9 }));

    const output = await call(search, {
      date_from: "2027-03-27",
      date_to: "2027-03-28",
    });

    expect(output).toEqual({
      rangeLabel: "Tomorrow, Saturday 27 March to Sunday 28 March",
      events: [
        {
          id: EVENT_1,
          title: "The Lantern Keeper",
          genre: "drama",
          hall: { key: "large", name: "Main Hall" },
          description: ROWS[0].description,
          startsAt: "2027-03-27T19:30:00.000Z",
          whenLabel: "Tomorrow, Saturday 27 March, 19:30",
          priceFromPence: 2500,
          priceFromLabel: "£25",
        },
        {
          id: EVENT_2,
          title: "Small Hours",
          genre: "new writing",
          hall: { key: "small", name: "Studio" },
          description: ROWS[1].description,
          startsAt: "2027-03-28T14:00:00.000Z",
          whenLabel: "Sunday 28 March, 15:00",
          priceFromPence: 2250,
          priceFromLabel: "£22.50",
        },
      ],
      moreCount: 7,
    });
  });

  it("returns an empty result with the range label when nothing matches", async () => {
    const { search } = toolsOf(fakeData({ events: [], total: 0 }));

    const output = await call(search, {
      date_from: "2027-03-29",
      date_to: "2027-03-30",
    });

    expect(output).toEqual({
      rangeLabel: "Monday 29 March to Tuesday 30 March",
      events: [],
      moreCount: 0,
    });
  });

  it("takes now from the turn, never from the system clock", async () => {
    vi.useFakeTimers();
    // A system clock on Saturday would make Saturday "Today".
    vi.setSystemTime(new Date("2027-03-27T12:00:00Z"));
    const data = fakeData();
    const { search } = toolsOf(data);

    const output = await call(search, {
      date_from: "2027-03-27",
      date_to: "2027-03-28",
    });

    expect(data.searchEvents.mock.calls[0][0].now).toEqual(NOW);
    expect(output.rangeLabel).toBe(
      "Tomorrow, Saturday 27 March to Sunday 28 March",
    );
    expect(output.events[0].whenLabel).toBe(
      "Tomorrow, Saturday 27 March, 19:30",
    );
  });
});

describe("get_availability", () => {
  it("accepts only an event_id UUID", () => {
    const { availability } = toolsOf(fakeData());
    expect(availability.input.safeParse({ event_id: EVENT_1 }).success).toBe(
      true,
    );
    for (const raw of [
      { event_id: "evt_1" },
      { event_id: EVENT_1, userId: "someone-else" },
      {},
    ]) {
      expect(availability.input.safeParse(raw).success).toBe(false);
    }
  });

  it("returns free seats as hall seats minus sold, with labels", async () => {
    const data = fakeData();
    const { availability } = toolsOf(data);

    const output = await call(availability, { event_id: EVENT_1 });

    expect(data.findAvailability).toHaveBeenCalledWith({
      eventId: EVENT_1,
      now: NOW,
    });
    expect(output).toEqual({
      eventId: EVENT_1,
      title: "The Lantern Keeper",
      hallName: "Main Hall",
      whenLabel: "Tomorrow, Saturday 27 March, 19:30",
      freeSeats: 113,
      totalSeats: 120,
    });
  });

  it("gives the not-found tool error when there is no upcoming event", async () => {
    const { availability } = toolsOf(fakeData({ availability: null }));
    const input = availability.input.parse({ event_id: EVENT_2 });

    const promise = availability.run(input, ctx());

    await expect(promise).rejects.toBeInstanceOf(ToolResultError);
    await expect(promise).rejects.toThrow(EVENT_NOT_FOUND);
  });
});

describe("tool definitions", () => {
  const { tools, search, availability } = toolsOf(fakeData());
  const definitions = toToolDefinitions(tools);
  const definition = (name: string) =>
    definitions.find((d) => d.name === name)!;

  it("defines exactly the two playbill tools, strict", () => {
    expect(definitions.map((d) => d.name)).toEqual([
      "get_availability",
      "search_events",
    ]);
    for (const d of definitions) expect(d.strict).toBe(true);
  });

  it("gives search_events a strict schema with simple patterns and the enums", () => {
    const schema = definition("search_events").input_schema as Record<
      string,
      unknown
    > & { properties: Record<string, Record<string, unknown>> };
    expect(schema).not.toHaveProperty("$schema");
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(["date_from", "date_to"]);
    for (const key of ["date_from", "date_to"]) {
      expect(schema.properties[key]).toEqual({
        type: "string",
        pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
      });
    }
    expect(schema.properties.genre.enum).toEqual([...GENRES]);
    expect(schema.properties.hall.enum).toEqual([...HALL_KEYS]);
  });

  it("gives get_availability a strict schema with one required event_id", () => {
    const schema = definition("get_availability").input_schema as Record<
      string,
      unknown
    > & { properties: Record<string, Record<string, unknown>> };
    expect(schema.required).toEqual(["event_id"]);
    expect(Object.keys(schema.properties)).toEqual(["event_id"]);
    expect(schema.properties.event_id.format).toBe("uuid");
    expect(schema.additionalProperties).toBe(false);
  });

  it("describes what, when, when not and the formats of search_events", () => {
    const text = search.description.toLowerCase();
    for (const phrase of [
      "yyyy-mm-dd",
      "london",
      "inclusive",
      "31 days",
      "label",
      "small",
      "studio",
      "main hall",
      "do not use",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("describes what, when, when not and the format of get_availability", () => {
    const text = availability.description.toLowerCase();
    for (const phrase of [
      "free seats",
      "event_id",
      "search_events",
      "do not use",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("puts no calendar date or year in the descriptions (cached prefix)", () => {
    for (const tool of tools) {
      expect(tool.description).not.toMatch(/\b20\d{2}\b/);
      expect(tool.description).not.toMatch(/\b\d{4}-\d{2}-\d{2}\b/);
    }
  });
});

describe("event cards", () => {
  const output = SearchEventsOutput.parse({
    rangeLabel: "Tomorrow, Saturday 27 March to Sunday 28 March",
    events: [
      {
        id: EVENT_1,
        title: "The Lantern Keeper",
        genre: "drama",
        hall: { key: "large", name: "Main Hall" },
        description: ROWS[0].description,
        startsAt: "2027-03-27T19:30:00.000Z",
        whenLabel: "Tomorrow, Saturday 27 March, 19:30",
        priceFromPence: 2500,
        priceFromLabel: "£25",
      },
      {
        id: EVENT_2,
        title: "Small Hours",
        genre: "new writing",
        hall: { key: "small", name: "Studio" },
        description: ROWS[1].description,
        startsAt: "2027-03-28T14:00:00.000Z",
        whenLabel: "Sunday 28 March, 15:00",
        priceFromPence: 2250,
        priceFromLabel: "£22.50",
      },
    ],
    moreCount: 3,
  });

  it("builds one event card per event, in order, without labels", () => {
    const cards = toEventCards(output);

    expect(cards).toEqual([
      {
        kind: "event",
        data: {
          eventId: EVENT_1,
          title: "The Lantern Keeper",
          genre: "drama",
          hall: { key: "large", name: "Main Hall" },
          description: ROWS[0].description,
          startsAt: "2027-03-27T19:30:00.000Z",
          priceFromPence: 2500,
        },
      },
      {
        kind: "event",
        data: {
          eventId: EVENT_2,
          title: "Small Hours",
          genre: "new writing",
          hall: { key: "small", name: "Studio" },
          description: ROWS[1].description,
          startsAt: "2027-03-28T14:00:00.000Z",
          priceFromPence: 2250,
        },
      },
    ]);
    for (const card of cards) {
      expect(EventCardData.safeParse(card.data).success).toBe(true);
    }
  });

  it("builds no cards for an empty result", () => {
    expect(
      toEventCards({ rangeLabel: "Sunday 28 March", events: [], moreCount: 0 }),
    ).toEqual([]);
  });

  it("is the card hook of search_events only", () => {
    const { search, availability } = toolsOf(fakeData());
    expect(search.cards?.(output)).toEqual(toEventCards(output));
    expect(availability.cards).toBeUndefined();
  });
});

describe("enums in sync with the seed", () => {
  it("lists every genre of the repertoire and no other", () => {
    const seen = new Set<string>();
    // 12 weeks cover a full rotation of both halls' productions.
    for (let i = 0; i < 84; i++) {
      for (const show of showsOnDay(addDays("2027-01-04", i))) {
        seen.add(show.genre);
      }
    }
    expect([...seen].sort()).toEqual([...GENRES].sort());
  });

  it("lists every seeded hall key", () => {
    expect(buildHalls().map((hall) => hall.key)).toEqual([...HALL_KEYS]);
  });
});

// fix/playbill-lead-in (Decision log "Playbill lead-in reminder"; SPEC
// §6.5; plan P-N1, P-N2): search_events declares the fixed note the core
// appends after its results when it produced cards; get_availability has
// none. Key phrases only.
describe("search_events result note", () => {
  const { search, availability } = toolsOf(fakeData());
  const note = SEARCH_EVENTS_NOTE.toLowerCase();

  it("P-N1: search_events declares the note; get_availability has none", () => {
    expect(search.resultNote).toBe(SEARCH_EVENTS_NOTE);
    expect(SEARCH_EVENTS_NOTE).not.toBe("");
    expect(availability.resultNote).toBeUndefined();
  });

  it("P-N2: cards already shown; a short listing lead-in without card fields or dates", () => {
    expect(note).toMatch(/already shown[^.]*cards/);
    expect(note).toMatch(/listing[^.]*lead-in of one or two sentences/);
    expect(note).toMatch(
      /no titles, halls, genres, days, dates, times, prices or descriptions/,
    );
    expect(note).toMatch(/range only in the visitor's own relative words/);
    expect(note).toMatch(/never as dates/);
    expect(note).toMatch(/one performance[^.]*name it once by its title/);
    expect(note).not.toMatch(/[0-9]/);
  });

  // PR #44 preview (Decision log "Playbill note after the preview").
  it("P-N3: the cards are shown under the reply", () => {
    expect(note).toMatch(/already shown[^.]*cards under your reply/);
  });

  it("P-N4: with moreCount above zero, says more matched and asks to narrow down", () => {
    expect(note).toMatch(
      /morecount is above zero[^.]*more performances matched[^.]*narrow down[^.]*day, genre or hall/,
    );
  });

  it("P-N5: never gives a total of its own", () => {
    expect(note).toMatch(/never say how many performances there are in all/);
  });
});

// Decision log "Bot mistakes of the eval baseline" (3).
describe("search_events result note: weekdays and moreCount zero", () => {
  const note = SEARCH_EVENTS_NOTE.toLowerCase();

  it("P-N6: no weekday in a listing, in any reply language, unless the visitor named it", () => {
    expect(note).toMatch(
      /no weekday in a listing, in any reply language, unless the visitor named it/,
    );
    expect(note).not.toMatch(/[0-9]/);
  });

  it("P-N7: nothing about moreCount or further matches when it is zero", () => {
    expect(note).toMatch(
      /when morecount is zero, say nothing about it or about further matches/,
    );
  });
});
