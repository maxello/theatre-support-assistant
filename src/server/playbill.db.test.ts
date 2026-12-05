import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPlaybillTools, EVENT_NOT_FOUND } from "@/agent/tools/playbill";
import {
  ToolResultError,
  type AnyAgentTool,
  type ToolContext,
} from "@/agent/tools/registry";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { buildHalls } from "@/db/seed/halls";
import { londonDay } from "@/db/seed/london-time";
import { planSeed, type PlanEvent } from "@/db/seed/plan";
import { createPlaybillData } from "./playbill";

// US-6a AC1, AC2 (SPEC §6.1, §6.2, §8.1; Decision log "Playbill cards",
// "Free seats in text"; plan D4, D9, D10): the playbill tools on the real
// data module, against theatre_test seeded at a fixed NOW. Expected events
// come from the seed plan for that NOW, never from calendar dates written
// here. NOW is a Friday in GMT; the weekend after it has the clocks change
// (BST from Sunday 28 March 2027, 01:00 UTC).

const NOW = new Date("2027-03-26T10:00:00Z");
const TIMEOUT = 120_000;

const PLAN = planSeed(NOW);
const HALLS = new Map(buildHalls().map((hall) => [hall.key, hall]));
const minPrice = (hallKey: string) =>
  Math.min(
    ...HALLS.get(hallKey as "small" | "large")!.seats.map((s) => s.price),
  );

let search: AnyAgentTool;
let availability: AnyAgentTool;
const idOf = new Map<string, string>(); // stableKey → id

const ctx = (now: Date = NOW): ToolContext => ({
  userId: "0193a0b2-0000-7000-8000-000000000001",
  now,
  signal: new AbortController().signal,
});

async function call(tool: AnyAgentTool, raw: unknown, now: Date = NOW) {
  const input = tool.input.parse(raw);
  return tool.output.parse(await tool.run(input, ctx(now)));
}

// Plan events on the London days [from, to] that start after `now`, in
// start order (the plan is sorted by start, then stable key).
function planned(
  from: string,
  to: string,
  now: Date = NOW,
  filter: (event: PlanEvent) => boolean = () => true,
): PlanEvent[] {
  return PLAN.events.filter((event) => {
    const day = londonDay(event.startsAt);
    return (
      day >= from &&
      day <= to &&
      event.startsAt > now &&
      event.status === "scheduled" &&
      filter(event)
    );
  });
}

// What search_events must return for the plan events (without labels).
const expectedEvents = (events: PlanEvent[]) =>
  events.map((event) => ({
    id: idOf.get(event.stableKey),
    title: event.title,
    genre: event.genre,
    hall: { key: event.hallKey, name: HALLS.get(event.hallKey)!.name },
    description: event.description,
    startsAt: event.startsAt.toISOString(),
    priceFromPence: minPrice(event.hallKey),
  }));

const withoutLabels = (events: Array<Record<string, unknown>>) =>
  events.map((event) => {
    const copy = { ...event };
    delete copy.whenLabel;
    delete copy.priceFromLabel;
    return copy;
  });

beforeAll(async () => {
  await applySeed(getDb(), NOW);
  for (const row of await getDb().event.findMany({
    select: { id: true, stableKey: true },
  })) {
    idOf.set(row.stableKey, row.id);
  }
  const tools = createPlaybillTools(createPlaybillData(getDb()));
  search = tools.find((tool) => tool.name === "search_events")!;
  availability = tools.find((tool) => tool.name === "get_availability")!;
}, TIMEOUT);

afterAll(async () => {
  await applySeed(getDb(), NOW);
}, TIMEOUT);

describe("search_events on the seeded playbill", () => {
  it(
    "returns the weekend's events across the clock change, in start order",
    async () => {
      const expected = planned("2027-03-27", "2027-03-28");
      expect(expected.length).toBeGreaterThanOrEqual(2);
      // Both GMT (Saturday) and BST (Sunday) shows are in the range.
      expect(new Set(expected.map((e) => londonDay(e.startsAt))).size).toBe(2);

      const output = await call(search, {
        date_from: "2027-03-27",
        date_to: "2027-03-28",
      });

      expect(withoutLabels(output.events)).toEqual(expectedEvents(expected));
      expect(output.moreCount).toBe(0);
      for (const event of output.events) {
        expect(event.whenLabel).toEqual(expect.any(String));
        expect(event.priceFromLabel).toMatch(/^£\d+(\.\d{2})?$/);
      }
    },
    TIMEOUT,
  );

  it(
    "leaves out an event of the searched day that has already started",
    async () => {
      const saturday = planned("2027-03-27", "2027-03-27");
      expect(saturday.length).toBeGreaterThanOrEqual(2);
      // Just after the first Saturday show started.
      const later = new Date(saturday[0].startsAt.getTime() + 60_000);

      const output = await call(
        search,
        { date_from: "2027-03-27", date_to: "2027-03-27" },
        later,
      );

      expect(withoutLabels(output.events)).toEqual(
        expectedEvents(planned("2027-03-27", "2027-03-27", later)),
      );
      expect(output.events.map((e: { id: string }) => e.id)).not.toContain(
        idOf.get(saturday[0].stableKey),
      );
    },
    TIMEOUT,
  );

  it(
    "caps the result at 6 and counts the rest",
    async () => {
      const expected = planned("2027-03-26", "2027-04-08");
      expect(expected.length).toBeGreaterThan(6);

      const output = await call(search, {
        date_from: "2027-03-26",
        date_to: "2027-04-08",
      });

      expect(withoutLabels(output.events)).toEqual(
        expectedEvents(expected.slice(0, 6)),
      );
      expect(output.moreCount).toBe(expected.length - 6);
    },
    TIMEOUT,
  );

  it.each([
    ["genre", { genre: "drama" }, (e: PlanEvent) => e.genre === "drama"],
    ["hall", { hall: "small" }, (e: PlanEvent) => e.hallKey === "small"],
  ])(
    "filters by %s",
    async (_, filter, matches) => {
      const expected = planned("2027-03-26", "2027-04-25", NOW, matches);
      expect(expected.length).toBeGreaterThan(0);
      expect(expected.length).toBeLessThan(
        planned("2027-03-26", "2027-04-25").length,
      );

      const output = await call(search, {
        date_from: "2027-03-26",
        date_to: "2027-04-25",
        ...filter,
      });

      expect(withoutLabels(output.events)).toEqual(
        expectedEvents(expected.slice(0, 6)),
      );
      expect(output.moreCount).toBe(Math.max(0, expected.length - 6));
    },
    TIMEOUT,
  );

  it(
    "finds nothing in a past range",
    async () => {
      const output = await call(search, {
        date_from: "2027-03-01",
        date_to: "2027-03-25",
      });
      expect(output.events).toEqual([]);
      expect(output.moreCount).toBe(0);
    },
    TIMEOUT,
  );
});

describe("get_availability on the seeded playbill", () => {
  // Free seats counted independently: seats of the hall minus valid tickets.
  async function expectedFree(eventId: string) {
    const event = await getDb().event.findUniqueOrThrow({
      where: { id: eventId },
      select: { hallId: true },
    });
    const total = await getDb().seat.count({ where: { hallId: event.hallId } });
    const valid = await getDb().eventTicket.count({
      where: { eventId, status: "valid" },
    });
    return { total, free: total - valid };
  }

  async function ticketEventOf(
    personaKey: string,
    status: "valid" | "returned",
  ): Promise<string> {
    const ticket = await getDb().eventTicket.findFirstOrThrow({
      where: { user: { personaKey }, status },
      select: { eventId: true },
    });
    return ticket.eventId;
  }

  it(
    "gives hall seats minus valid tickets (persona A's event)",
    async () => {
      const eventId = await ticketEventOf("a", "valid");
      const { total, free } = await expectedFree(eventId);
      expect(free).toBeLessThan(total);

      const output = await call(availability, { event_id: eventId });

      expect(output).toMatchObject({
        eventId,
        freeSeats: free,
        totalSeats: total,
      });
      expect(output.whenLabel).toEqual(expect.any(String));
    },
    TIMEOUT,
  );

  it(
    "does not count a returned ticket as sold (persona B's event)",
    async () => {
      const eventId = await ticketEventOf("b", "returned");
      const { total, free } = await expectedFree(eventId);
      const allTickets = await getDb().eventTicket.count({
        where: { eventId },
      });
      expect(total - allTickets).toBeLessThan(free);

      const output = await call(availability, { event_id: eventId });

      expect(output.freeSeats).toBe(free);
    },
    TIMEOUT,
  );

  it.each([
    [
      "an unknown id",
      async (): Promise<string> => "0193a0b2-0000-7000-8000-0000000000ff",
      NOW,
    ],
    [
      "an event that has started",
      async (): Promise<string> => ticketEventOf("a", "valid"),
      // After every seeded event.
      new Date(NOW.getTime() + 70 * 24 * 60 * 60 * 1000),
    ],
  ] as const)(
    "gives the not-found tool error for %s",
    async (_, eventId, now) => {
      const input = availability.input.parse({ event_id: await eventId() });
      const promise = availability.run(input, ctx(now));
      await expect(promise).rejects.toBeInstanceOf(ToolResultError);
      await expect(promise).rejects.toThrow(EVENT_NOT_FOUND);
    },
    TIMEOUT,
  );
});

describe("a cancelled event", () => {
  it(
    "is left out of search and not found by get_availability",
    async () => {
      const [first, ...rest] = planned("2027-03-27", "2027-03-28");
      const cancelledId = idOf.get(first.stableKey)!;
      await getDb().event.update({
        where: { id: cancelledId },
        data: { status: "cancelled" },
      });
      try {
        const output = await call(search, {
          date_from: "2027-03-27",
          date_to: "2027-03-28",
        });
        expect(withoutLabels(output.events)).toEqual(expectedEvents(rest));

        const input = availability.input.parse({ event_id: cancelledId });
        await expect(availability.run(input, ctx())).rejects.toThrow(
          EVENT_NOT_FOUND,
        );
      } finally {
        await applySeed(getDb(), NOW);
      }
    },
    TIMEOUT,
  );
});
