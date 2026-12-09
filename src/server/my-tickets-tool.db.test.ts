import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMyTicketsTools, type SeatRef } from "@/agent/tools/my-tickets";
import { zoneLabel } from "@/agent/tools/labels";
import type { AnyAgentTool, ToolContext } from "@/agent/tools/registry";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { buildHalls, HallLayout } from "@/db/seed/halls";
import { addDays, londonDay } from "@/db/seed/london-time";
import { planSeed, type PlanTicket } from "@/db/seed/plan";
import { createMyTicketsData, listMyTickets } from "./my-tickets";

// US-7a AC2-AC6 (SPEC §6.1, §8.1; Decision log "US-7 details", "US-7a
// details"; plan D1-D9): get_my_tickets on the real data module, against
// theatre_test seeded at a fixed NOW. Expected tickets and seats come from
// the seed plan for that NOW and from buildHalls(), never from calendar
// dates written here.

const NOW = new Date("2027-03-26T10:00:00Z"); // Fri 26 Mar, GMT
const MINUTE = 60 * 1000;
const TIMEOUT = 120_000;

const PLAN = planSeed(NOW);
const HALLS = new Map(buildHalls().map((hall) => [hall.key, hall]));

const seatKey = (s: SeatRef) => `${s.section}/${s.row}/${s.number}`;
const planOf = (userKey: string) =>
  PLAN.tickets.filter((t) => t.userKey === userKey);
const eventOf = (t: PlanTicket) =>
  PLAN.events.find((e) => e.stableKey === t.eventStableKey)!;

let tool: AnyAgentTool;
const userId = new Map<string, string>(); // persona key → id
const eventId = new Map<string, string>(); // stable key → id

const ctx = (user: string, now: Date = NOW): ToolContext => ({
  userId: user,
  now,
  signal: new AbortController().signal,
});

async function call(user: string, raw: unknown = {}, now: Date = NOW) {
  const input = tool.input.parse(raw);
  const output = tool.output.parse(await tool.run(input, ctx(user, now)));
  return { output, cards: tool.cards?.(output) ?? [] };
}

type OutTicket = {
  id: string;
  status: string;
  event: { id: string; startsAt: string };
  seat: SeatRef;
};

beforeAll(async () => {
  await applySeed(getDb(), NOW);
  for (const user of await getDb().user.findMany({
    where: { personaKey: { not: null } },
    select: { id: true, personaKey: true },
  })) {
    userId.set(user.personaKey!, user.id);
  }
  for (const event of await getDb().event.findMany({
    select: { id: true, stableKey: true },
  })) {
    eventId.set(event.stableKey, event.id);
  }
  tool = createMyTicketsTools(createMyTicketsData(getDb())).find(
    (t) => t.name === "get_my_tickets",
  )!;
}, TIMEOUT);

afterAll(async () => {
  await applySeed(getDb(), NOW);
}, TIMEOUT);

describe("get_my_tickets on the seeded data", () => {
  it(
    "D1: persona A gets exactly their upcoming tickets, in listMyTickets order, with the holder name",
    async () => {
      const a = userId.get("a")!;
      const { output } = await call(a);

      const planned = planOf("a");
      expect(planned).toHaveLength(2);
      const expected = (await listMyTickets(getDb(), a)).filter(
        (t) => new Date(t.event.startsAt) > NOW,
      );
      expect(expected).toHaveLength(2);

      expect(output.holderName).toBe("Emma Carter");
      expect(output.moreCount).toBe(0);
      const tickets = output.tickets as Array<Record<string, unknown>>;
      expect(
        tickets.map((t) => {
          const copy = { ...t };
          delete copy.whenLabel;
          delete copy.priceLabel;
          delete copy.view;
          return copy;
        }),
      ).toEqual(expected);
      expect(tickets.map((t) => seatKey((t as OutTicket).seat)).sort()).toEqual(
        planned.map((t) => seatKey(t.seat)).sort(),
      );
      for (const t of tickets) {
        expect((t as OutTicket).event.id).toBe(
          eventId.get(planned[0].eventStableKey),
        );
        expect(typeof t.whenLabel).toBe("string");
        expect(typeof t.priceLabel).toBe("string");
      }
    },
    TIMEOUT,
  );

  it(
    "D2: personas A and B never see each other's tickets",
    async () => {
      const a = userId.get("a")!;
      const b = userId.get("b")!;
      const aIds = (await call(a)).output.tickets.map((t: OutTicket) => t.id);
      const bIds = (await call(b)).output.tickets.map((t: OutTicket) => t.id);
      expect(aIds.length).toBeGreaterThan(0);
      expect(bIds.length).toBeGreaterThan(0);
      expect(aIds.filter((id: string) => bIds.includes(id))).toEqual([]);

      const owners = await getDb().eventTicket.findMany({
        where: { id: { in: [...aIds, ...bIds] } },
        select: { id: true, userId: true },
      });
      expect(owners).toHaveLength(aIds.length + bIds.length);
      for (const owner of owners) {
        expect(owner.userId).toBe(aIds.includes(owner.id) ? a : b);
      }
    },
    TIMEOUT,
  );

  it(
    "D3: persona B gets one returned ticket card and no seat map",
    async () => {
      const { output, cards } = await call(userId.get("b")!);
      expect(output.holderName).toBe("James Whitaker");
      expect(output.tickets).toHaveLength(1);
      expect(output.tickets[0].status).toBe("returned");
      expect(output.seatMaps).toEqual([]);
      expect(cards.map((card) => card.kind)).toEqual(["ticket"]);
    },
    TIMEOUT,
  );

  it(
    "D4: persona C gets an empty result and no cards",
    async () => {
      const { output, cards } = await call(userId.get("c")!);
      expect(output.holderName).toBe("Olivia Bennett");
      expect(output.tickets).toEqual([]);
      expect(output.moreCount).toBe(0);
      expect(cards).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "D5: a performance that has started is never returned",
    async () => {
      const aEvent = eventOf(planOf("a")[0]);
      const later = new Date(aEvent.startsAt.getTime() + MINUTE);
      const { output, cards } = await call(userId.get("a")!, {}, later);
      expect(output.tickets).toEqual([]);
      expect(cards).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "D6: one London day as a range filters on that day",
    async () => {
      const a = userId.get("a")!;
      const day = londonDay(eventOf(planOf("a")[0]).startsAt);
      const onDay = await call(a, { date_from: day, date_to: day });
      expect(onDay.output.tickets).toHaveLength(2);
      const before = addDays(day, -1);
      const dayBefore = await call(a, { date_from: before, date_to: before });
      expect(dayBefore.output.tickets).toEqual([]);
      expect(dayBefore.cards).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "D10: a multi-day range that covers A's performance returns A's tickets; one that ends the day before returns none",
    async () => {
      const a = userId.get("a")!;
      const day = londonDay(eventOf(planOf("a")[0]).startsAt);
      const covering = await call(a, {
        date_from: addDays(day, -3),
        date_to: addDays(day, 3),
      });
      expect(covering.output.tickets).toHaveLength(2);
      expect(covering.cards.map((card) => card.kind)).toEqual([
        "ticket",
        "ticket",
        "seat_map",
      ]);
      const endingBefore = await call(a, {
        date_from: addDays(day, -7),
        date_to: addDays(day, -1),
      });
      expect(endingBefore.output.tickets).toEqual([]);
      expect(endingBefore.cards).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "D7: A's seat map has every seat of the hall, A's seats yours and other valid tickets sold",
    async () => {
      const aPlan = planOf("a");
      const aEvent = eventOf(aPlan[0]);
      const hall = HALLS.get(aEvent.hallKey)!;
      const { output, cards } = await call(userId.get("a")!);

      expect(cards.map((card) => card.kind)).toEqual([
        "ticket",
        "ticket",
        "seat_map",
      ]);
      expect(output.seatMaps).toHaveLength(1);
      const map = output.seatMaps[0];
      expect(map.event).toEqual({
        id: eventId.get(aEvent.stableKey),
        title: aEvent.title,
        startsAt: aEvent.startsAt.toISOString(),
      });
      expect(map.hall.key).toBe(hall.key);
      expect(map.hall.name).toBe(hall.name);
      expect(HallLayout.safeParse(map.hall.layout).success).toBe(true);

      const yours = new Set(aPlan.map((t) => seatKey(t.seat)));
      const sold = new Set(
        PLAN.tickets
          .filter(
            (t) =>
              t.eventStableKey === aEvent.stableKey &&
              t.status === "valid" &&
              t.userKey !== "a",
          )
          .map((t) => seatKey(t.seat)),
      );
      expect(sold.size).toBeGreaterThan(0);

      type MapSeat = SeatRef & {
        x: number;
        y: number;
        angle: number;
        isWheelchair: boolean;
        state: string;
      };
      const seats = map.seats as MapSeat[];
      expect(seats).toHaveLength(hall.seats.length);
      const byKey = new Map(seats.map((s) => [seatKey(s), s]));
      expect(byKey.size).toBe(hall.seats.length);
      for (const planned of hall.seats) {
        const key = seatKey(planned);
        expect(byKey.get(key), key).toEqual({
          section: planned.section,
          row: planned.row,
          number: planned.number,
          x: planned.x,
          y: planned.y,
          angle: planned.angle,
          isWheelchair: planned.isWheelchair,
          state: yours.has(key)
            ? "yours"
            : sold.has(key)
              ? "sold"
              : "available",
        });
      }
    },
    TIMEOUT,
  );

  it(
    "D8: a returned ticket's seat is not sold",
    async () => {
      const [bTicket] = planOf("b");
      expect(bTicket.status).toBe("returned");
      const rows = await createMyTicketsData(getDb()).seatMaps({
        eventIds: [eventId.get(bTicket.eventStableKey)!],
      });
      expect(rows).toHaveLength(1);
      expect(rows[0].seats.length).toBeGreaterThan(0);
      expect(rows[0].soldSeats.map(seatKey)).not.toContain(
        seatKey(bTicket.seat),
      );
    },
    TIMEOUT,
  );

  it(
    "D9: A's cards carry no other user's id and no ticket id that is not A's",
    async () => {
      const a = userId.get("a")!;
      const { cards } = await call(a);
      expect(cards.length).toBeGreaterThan(0);
      const json = JSON.stringify(cards);

      const others = await getDb().user.findMany({
        where: { id: { not: a } },
        select: { id: true },
      });
      expect(others.length).toBeGreaterThanOrEqual(4);
      for (const other of others) expect(json).not.toContain(other.id);

      const foreignTickets = await getDb().eventTicket.findMany({
        where: { userId: { not: a } },
        select: { id: true },
      });
      expect(foreignTickets.length).toBeGreaterThan(0);
      for (const t of foreignTickets) expect(json).not.toContain(t.id);
    },
    TIMEOUT,
  );
});

// US-8a follow-up (Decision log "Own seat view"): the model view gives each
// own seat's zone label and view from the seed; the cards carry neither.
describe("get_my_tickets own seat view on the seeded data", () => {
  it(
    "D-OSV: persona A's model view has the seed zone label and view; the cards do not",
    async () => {
      const { output, cards } = await call(userId.get("a")!);
      const view = tool.forModel!.view(output) as {
        tickets: Array<{
          section: SeatRef["section"];
          row: number;
          number: number;
          zoneLabel: string | null;
          view: string | null;
        }>;
      };
      const planned = planOf("a");
      expect(view.tickets).toHaveLength(planned.length);
      const views: string[] = [];
      for (const t of view.tickets) {
        const plan = planned.find((p) => seatKey(p.seat) === seatKey(t))!;
        const hall = HALLS.get(eventOf(plan).hallKey)!;
        const seat = hall.seats.find((s) => seatKey(s) === seatKey(t))!;
        expect(t.zoneLabel).toBe(zoneLabel(seat.priceZone));
        expect(t.zoneLabel).not.toBeNull();
        expect(t.view).toBe(seat.viewDescription);
        views.push(seat.viewDescription);
      }
      expect(JSON.stringify(view)).not.toContain('"priceZone"');
      const json = JSON.stringify(cards);
      for (const text of views) expect(json).not.toContain(text);
      expect(json).not.toMatch(/"view"|viewDescription|zoneLabel/);
    },
    TIMEOUT,
  );
});
