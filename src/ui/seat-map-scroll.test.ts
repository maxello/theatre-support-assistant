import { describe, expect, it } from "vitest";
import type { SeatMapSeat } from "@/agent/events";
import { buildHalls } from "@/db/seed/halls";
import { stageLabelPoint } from "./seat-map-geometry";
import { seatKey } from "./seat-navigation";
import { centredScroll, keepInView, openingPoint } from "./seat-map-scroll";

// US-8c AC4, AC5 (plan P1-P3; DESIGN.md §5.8 "Expand"): where the expanded
// map opens, and how far it scrolls to keep a seat in view.

const halls = buildHalls();

// A hall's seats, with these keys as the customer's.
const seatsOf = (
  hall: (typeof halls)[number],
  yours: readonly string[],
): SeatMapSeat[] =>
  hall.seats.map((s) => ({
    section: s.section,
    row: s.row,
    number: s.number,
    x: s.x,
    y: s.y,
    angle: s.angle,
    isWheelchair: s.isWheelchair,
    state: yours.includes(seatKey(s)) ? "yours" : "available",
  }));

describe.each(halls)("P1: openingPoint in the $name", (hall) => {
  const first = hall.seats[0];
  const second = hall.seats[1];
  const last = hall.seats.at(-1)!;

  it("is the selected seat, whatever the customer's seats are", () => {
    const seats = seatsOf(hall, [seatKey(first)]);
    expect(openingPoint(hall.layout, seats, seatKey(last))).toEqual([
      last.x,
      last.y,
    ]);
  });

  it("is else the centre of the box around the customer's seats", () => {
    expect(
      openingPoint(hall.layout, seatsOf(hall, [seatKey(last)]), null),
    ).toEqual([last.x, last.y]);
    // Three seats: the box's centre, not their mean.
    const point = openingPoint(
      hall.layout,
      seatsOf(hall, [first, second, last].map(seatKey)),
      null,
    );
    const middle = (a: number[]) => (Math.min(...a) + Math.max(...a)) / 2;
    expect(point[0]).toBeCloseTo(middle([first.x, second.x, last.x]), 5);
    expect(point[1]).toBeCloseTo(middle([first.y, second.y, last.y]), 5);
  });

  it("is else the stage", () => {
    expect(openingPoint(hall.layout, seatsOf(hall, []), null)).toEqual(
      stageLabelPoint(hall.layout.stage.points),
    );
  });

  it("is the customer's seats when the selected seat is not in the hall", () => {
    expect(
      openingPoint(hall.layout, seatsOf(hall, [seatKey(last)]), "stalls:99:1"),
    ).toEqual([last.x, last.y]);
  });
});

describe("P2: centredScroll", () => {
  it.each([
    ["centres the target", 250, 100, 500, 200],
    ["stops at the start", 30, 100, 500, 0],
    ["stops at the end", 490, 100, 500, 400],
    ["reaches the end exactly", 450, 100, 500, 400],
    ["content smaller than the view does not scroll", 60, 100, 80, 0],
  ])("%s", (_, target, view, content, expected) => {
    expect(centredScroll(target, view, content)).toBe(expected);
  });
});

describe("P3: keepInView", () => {
  it.each([
    ["in view: stays", 100, 120, 160, 100, 500, 100],
    ["exactly in view: stays", 100, 100, 200, 100, 500, 100],
    ["cut at the start: the smallest move", 100, 90, 130, 100, 500, 90],
    ["cut at the end: the smallest move", 100, 180, 230, 100, 500, 130],
    ["larger than the view: centred", 100, 150, 300, 100, 500, 175],
    ["past the start: clamped", 50, -20, 10, 100, 500, 0],
    ["past the end: clamped", 0, 480, 520, 100, 500, 400],
    ["content smaller than the view: 0", 0, 60, 90, 100, 80, 0],
  ])("%s", (_, scroll, start, end, view, content, expected) => {
    expect(keepInView(scroll, { start, end }, view, content)).toBe(expected);
  });
});
