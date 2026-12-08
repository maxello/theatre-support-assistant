import { describe, expect, it } from "vitest";
import type {
  CardEvent,
  EventCardData,
  SeatMapCardData,
  TicketCardData,
} from "@/agent/events";
import { cardRuns } from "./card-runs";

// US-7b AC6 (plan R1-R7; Decision log "US-7b details"): a message's cards in
// stored order, as runs. Consecutive event cards form a "performances" run;
// consecutive ticket and seat map cards a "tickets" run (a seat map is a
// member, so it never splits a ticket run); only an event card breaks it.

const event = (n: number): CardEvent => ({
  kind: "event",
  data: {
    eventId: `0193a0b2-0000-7000-8000-0000000000e${n}`,
    title: `Show ${n}`,
    genre: "drama",
    hall: { key: "large", name: "Main Hall" },
    description: "A play.",
    startsAt: "2027-03-27T19:30:00.000Z",
    priceFromPence: 2500,
  } satisfies EventCardData,
});

const ticket = (n: number): CardEvent => ({
  kind: "ticket",
  data: {
    ticketId: `0193a0b2-0000-7000-8000-0000000000a${n}`,
    status: "valid",
    event: {
      id: "0193a0b2-0000-7000-8000-0000000000e1",
      title: "Show 1",
      startsAt: "2027-03-27T19:30:00.000Z",
      genre: "drama",
      status: "scheduled",
    },
    hall: { key: "large", name: "Main Hall" },
    seat: {
      section: "stalls",
      row: 1,
      number: n,
      priceZone: "stalls-front",
      pricePence: 4500,
    },
    holderName: "Emma Carter",
  } satisfies TicketCardData,
});

const seatMap = (): CardEvent => ({
  kind: "seat_map",
  data: {
    event: {
      id: "0193a0b2-0000-7000-8000-0000000000e1",
      title: "Show 1",
      startsAt: "2027-03-27T19:30:00.000Z",
    },
    hall: {
      key: "large",
      name: "Main Hall",
      layout: {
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
      },
    },
    seats: [
      {
        section: "stalls",
        row: 1,
        number: 1,
        x: 20,
        y: 10,
        angle: 0,
        isWheelchair: false,
        state: "yours",
      },
    ],
  } satisfies SeatMapCardData,
});

const items = (cards: CardEvent[], from: number) =>
  cards.map((card, i) => ({ index: from + i, card }));

describe("cardRuns", () => {
  it("R1: event cards only form one performances run", () => {
    const cards = [event(1), event(2), event(3)];
    expect(cardRuns(cards)).toEqual([
      { kind: "performances", items: items(cards, 0) },
    ]);
  });

  it("R2: ticket cards only form one tickets run", () => {
    const cards = [ticket(1), ticket(2)];
    expect(cardRuns(cards)).toEqual([
      { kind: "tickets", items: items(cards, 0) },
    ]);
  });

  it("R3: event, ticket, ticket, event give three runs in stored order", () => {
    const [e1, t1, t2, e2] = [event(1), ticket(1), ticket(2), event(2)];
    expect(cardRuns([e1, t1, t2, e2])).toEqual([
      { kind: "performances", items: [{ index: 0, card: e1 }] },
      {
        kind: "tickets",
        items: [
          { index: 1, card: t1 },
          { index: 2, card: t2 },
        ],
      },
      { kind: "performances", items: [{ index: 3, card: e2 }] },
    ]);
  });

  it("R4: a seat map between tickets stays in the one tickets run", () => {
    const cards = [ticket(1), seatMap(), ticket(2)];
    expect(cardRuns(cards)).toEqual([
      { kind: "tickets", items: items(cards, 0) },
    ]);
  });

  it("R5: seat maps only form a tickets run of seat maps", () => {
    const cards = [seatMap(), seatMap()];
    expect(cardRuns(cards)).toEqual([
      { kind: "tickets", items: items(cards, 0) },
    ]);
  });

  it("R6: each item's index is its position in the message", () => {
    const cards = [
      event(1),
      ticket(1),
      seatMap(),
      event(2),
      event(3),
      ticket(2),
    ];
    const indexes = cardRuns(cards).flatMap((run) =>
      run.items.map((item) => item.index),
    );
    expect(indexes).toEqual([0, 1, 2, 3, 4, 5]);
    for (const run of cardRuns(cards)) {
      for (const item of run.items) expect(item.card).toBe(cards[item.index]);
    }
  });

  it("R7: no cards give no runs", () => {
    expect(cardRuns([])).toEqual([]);
  });
});
