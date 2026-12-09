import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CardEvent } from "@/agent/events";
import { ReplyCards } from "./reply-cards";

// US-7b AC6 (plan L1-L4; Decision log "US-7b details"): the cards under a
// reply, as named lists in stored order. A seat map is part of the "Your
// tickets" run and renders there in its stored place (US-7c AC1, AC7).

const NOW = new Date("2027-03-26T10:00:00Z");

const event = (n: number, title: string): CardEvent => ({
  kind: "event",
  data: {
    eventId: `0193a0b2-0000-7000-8000-0000000000e${n}`,
    title,
    genre: "drama",
    hall: { key: "large", name: "Main Hall" },
    description: "A play.",
    startsAt: "2027-03-27T19:30:00.000Z",
    priceFromPence: 2500,
  },
});

const ticket = (n: number, title: string): CardEvent => ({
  kind: "ticket",
  data: {
    ticketId: `0193a0b2-0000-7000-8000-0000000000a${n}`,
    status: "valid",
    event: {
      id: "0193a0b2-0000-7000-8000-0000000000e1",
      title,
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
  },
});

const SEAT_MAP_TITLE = "Seat Map Show";
const seatMap = (): CardEvent => ({
  kind: "seat_map",
  data: {
    event: {
      id: "0193a0b2-0000-7000-8000-0000000000e1",
      title: SEAT_MAP_TITLE,
      startsAt: "2027-03-27T19:30:00.000Z",
    },
    hall: {
      key: "studio-hall",
      name: "Seat Map Hall",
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
  },
});

const render = (cards: CardEvent[]) =>
  renderToStaticMarkup(<ReplyCards cards={cards} now={NOW} />);

// Each list's name and the h2 titles of its articles, in document order.
function lists(html: string) {
  return [
    ...html.matchAll(/<ul[^>]*aria-label="([^"]+)"[^>]*>([\s\S]*?)<\/ul>/g),
  ].map((m) => ({
    name: m[1],
    items: [...m[2].matchAll(/<li[^>]*>\s*<article/g)].length,
    titles: [...m[2].matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((t) => t[1]),
  }));
}

describe("ReplyCards", () => {
  it("L1: event then tickets give a Performances list, then a Your tickets list", () => {
    const html = render([
      event(1, "The Lantern Keeper"),
      ticket(1, "Salt and Iron"),
      ticket(2, "Salt and Iron"),
    ]);
    expect(lists(html)).toEqual([
      { name: "Performances", items: 1, titles: ["The Lantern Keeper"] },
      {
        name: "Your tickets",
        items: 2,
        titles: ["Salt and Iron", "Salt and Iron"],
      },
    ]);
  });

  it("L2: a seat map between tickets renders in its stored place in the one list", () => {
    const html = render([
      ticket(1, "First Show"),
      seatMap(),
      ticket(2, "Second Show"),
    ]);
    expect(html).toMatch(/^<ul[^>]*aria-label="Your tickets"/);
    expect([...html.matchAll(/aria-label="Your tickets"/g)]).toHaveLength(1);
    expect(html).not.toContain('aria-label="Performances"');
    expect([...html.matchAll(/<li[^>]*>\s*<article/g)]).toHaveLength(2);
    expect([...html.matchAll(/<li[^>]*>\s*<figure/g)]).toHaveLength(1);
    const first = html.indexOf("First Show");
    const map = html.indexOf(SEAT_MAP_TITLE);
    const second = html.indexOf("Second Show");
    expect(first).toBeGreaterThan(-1);
    expect(map).toBeGreaterThan(first);
    expect(second).toBeGreaterThan(map);
    expect(html).toContain("Seat Map Hall");
    expect(html).toContain("<svg");
  });

  it("L3: seat maps only render a Your tickets list of seat maps", () => {
    const html = render([seatMap()]);
    expect(html).toMatch(/^<ul[^>]*aria-label="Your tickets"/);
    expect([...html.matchAll(/<li[^>]*>\s*<figure/g)]).toHaveLength(1);
    expect(html).not.toContain("<article");
    expect(html).toContain(SEAT_MAP_TITLE);
  });

  it("L4: event cards only give the Performances list of articles", () => {
    const html = render([event(1, "Low Tide"), event(2, "Small Hours")]);
    expect(lists(html)).toEqual([
      { name: "Performances", items: 2, titles: ["Low Tide", "Small Hours"] },
    ]);
    expect(html).toMatch(/^<ul[^>]*aria-label="Performances"/);
  });

  it("L4: no cards render nothing", () => {
    expect(render([])).toBe("");
  });
});
