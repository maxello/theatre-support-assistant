import { describe, expect, it } from "vitest";
import type { SeatMapSeat } from "@/agent/events";
import { buildHalls, type PlanHall } from "@/db/seed/halls";
import { cropWindow, type ViewBox } from "./seat-map-geometry";
import {
  controlSeats,
  moveSeat,
  seatKey,
  seatKeyAction,
  tabStop,
  type Direction,
  type KeyPress,
} from "./seat-navigation";

// US-8b AC1, AC3, AC4 (plan N1-N11; DESIGN.md §5.8 "Keyboard"): which seats
// are controls, the one tab stop, and the arrow keys, checked on the seed
// halls' real coordinates.

const halls = buildHalls();
const hall = (key: "small" | "large") => halls.find((h) => h.key === key)!;
const MAIN = hall("large");
const STUDIO = hall("small");

const DIRECTIONS: Direction[] = ["up", "down", "left", "right"];

function mapSeats(h: PlanHall, yours: readonly string[] = []): SeatMapSeat[] {
  return h.seats.map((s) => ({
    section: s.section,
    row: s.row,
    number: s.number,
    x: s.x,
    y: s.y,
    angle: s.angle,
    isWheelchair: s.isWheelchair,
    state: yours.includes(`${s.section}:${s.row}:${s.number}`)
      ? "yours"
      : "available",
  }));
}

const sectionsOf = (h: PlanHall) => h.layout.sections.map((s) => s.section);
const keyOf = (s: SeatMapSeat) => `${s.section}:${s.row}:${s.number}`;

// A move in the whole hall.
const move = (h: PlanHall, from: string, direction: Direction) =>
  moveSeat(mapSeats(h), sectionsOf(h), from, direction);

// The hall's rows, nearest the stage first.
function rowsOf(h: PlanHall, seats: readonly SeatMapSeat[]) {
  return sectionsOf(h).flatMap((section) => {
    const own = seats.filter((s) => s.section === section);
    return [...new Set(own.map((s) => s.row))]
      .sort((a, b) => a - b)
      .map((row) => own.filter((s) => s.row === row));
  });
}

// Every seat the arrows can reach from this one.
function reachable(
  h: PlanHall,
  controls: readonly SeatMapSeat[],
  start: string,
): Set<string> {
  const seen = new Set([start]);
  const queue = [start];
  for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
    for (const direction of DIRECTIONS) {
      const next = moveSeat(controls, sectionsOf(h), at, direction);
      if (next !== null && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

const isCentreIn = (s: SeatMapSeat, w: ViewBox) =>
  s.x >= w.x && s.x <= w.x + w.width && s.y >= w.y && s.y <= w.y + w.height;

describe("moveSeat: left and right", () => {
  it("N1: the next seat number, inside a block and across an aisle", () => {
    // Main Hall stalls row 1 has blocks of 3, 6 and 3; Studio row 1 of 3 and 3.
    expect(move(MAIN, "stalls:1:1", "right")).toBe("stalls:1:2");
    expect(move(MAIN, "stalls:1:2", "left")).toBe("stalls:1:1");
    expect(move(MAIN, "stalls:1:3", "right")).toBe("stalls:1:4");
    expect(move(MAIN, "stalls:1:10", "left")).toBe("stalls:1:9");
    expect(move(MAIN, "balcony:2:7", "right")).toBe("balcony:2:8");
    expect(move(STUDIO, "studio:1:3", "right")).toBe("studio:1:4");
    expect(move(STUDIO, "studio:1:4", "left")).toBe("studio:1:3");
  });

  it("N2: they stop at the row's ends", () => {
    // Positive checks first: a move that always stops would pass the rest.
    expect(move(MAIN, "stalls:7:15", "right")).toBe("stalls:7:16");
    expect(move(MAIN, "stalls:7:16", "right")).toBeNull();
    expect(move(MAIN, "stalls:2:1", "left")).toBeNull();
    expect(move(MAIN, "balcony:1:10", "right")).toBeNull();
    expect(move(STUDIO, "studio:6:1", "left")).toBeNull();
    expect(move(STUDIO, "studio:6:14", "right")).toBeNull();
  });
});

describe("moveSeat: up and down", () => {
  it.each([
    ["studio:1:1", "down", "studio:2:1"],
    ["studio:1:6", "down", "studio:2:8"],
    ["studio:2:4", "down", "studio:3:5"],
    ["studio:3:5", "up", "studio:2:4"],
    ["studio:6:1", "up", "studio:5:1"],
    ["studio:6:14", "up", "studio:5:12"],
  ] as const)("N3: Studio (thrust rows): %s %s is %s", (from, dir, to) => {
    expect(move(STUDIO, from, dir)).toBe(to);
  });

  it.each([
    ["stalls:1:1", "down", "stalls:2:1"],
    ["stalls:7:13", "up", "stalls:6:13"],
    // Stalls to balcony and back.
    ["stalls:7:1", "down", "balcony:1:1"],
    ["stalls:7:8", "down", "balcony:1:5"],
    ["stalls:7:16", "down", "balcony:1:10"],
    ["balcony:1:1", "up", "stalls:7:5"],
    ["balcony:1:5", "up", "stalls:7:8"],
    ["balcony:1:10", "up", "stalls:7:12"],
    // A seat on the centre line is as near to two seats: the lower number.
    ["stalls:2:7", "up", "stalls:1:6"],
    ["stalls:5:8", "up", "stalls:4:7"],
  ] as const)("N3: Main Hall: %s %s is %s", (from, dir, to) => {
    expect(move(MAIN, from, dir)).toBe(to);
  });

  it("N4: they stop at the first and the last row", () => {
    expect(move(MAIN, "stalls:2:3", "up")).not.toBeNull();
    expect(move(MAIN, "stalls:1:3", "up")).toBeNull();
    expect(move(MAIN, "balcony:2:3", "down")).toBeNull();
    expect(move(STUDIO, "studio:1:3", "up")).toBeNull();
    expect(move(STUDIO, "studio:6:3", "down")).toBeNull();
  });

  it.each([
    ["Studio", STUDIO],
    ["Main Hall", MAIN],
  ])(
    "N5: %s, every seat: the nearest seat of the adjacent row; up is towards the stage",
    (_, h) => {
      const seats = mapSeats(h);
      const rows = rowsOf(h, seats);
      expect(rows.length).toBe(h === MAIN ? 9 : 6);
      rows.forEach((row, i) => {
        for (const seat of row) {
          for (const [direction, next] of [
            ["up", rows[i - 1]],
            ["down", rows[i + 1]],
          ] as const) {
            const key = moveSeat(seats, sectionsOf(h), keyOf(seat), direction);
            if (!next) {
              expect(key).toBeNull();
              continue;
            }
            const to = next.find((s) => keyOf(s) === key);
            expect(to, `${keyOf(seat)} ${direction}`).toBeDefined();
            const distance = (s: SeatMapSeat) =>
              Math.hypot(s.x - seat.x, s.y - seat.y);
            // 0.05: the seed's coordinates are rounded to 0.01.
            for (const other of next) {
              expect(distance(to!)).toBeLessThanOrEqual(distance(other) + 0.05);
            }
            if (direction === "up") expect(to!.y).toBeLessThan(seat.y);
            else expect(to!.y).toBeGreaterThan(seat.y);
          }
        }
      });
    },
  );
});

describe("moveSeat: the whole view", () => {
  it.each([
    ["Studio", STUDIO, "studio:3:5"],
    ["Main Hall", MAIN, "stalls:7:13"],
  ])("N6: %s: every seat is reachable from the initial stop", (_, h, own) => {
    const seats = mapSeats(h, [own]);
    expect(tabStop(seats, null)).toBe(own);
    expect(reachable(h, seats, own)).toEqual(new Set(seats.map(keyOf)));
  });

  it.each([
    ["Main Hall", MAIN, ["stalls:7:13", "stalls:7:14"]],
    ["Studio", STUDIO, ["studio:2:7", "studio:2:8"]],
  ])(
    "N7: %s crop: arrows reach every control and nothing else",
    (_, h, yours) => {
      const seats = mapSeats(h, yours);
      const window = cropWindow(h.layout, seats)!;
      const controls = controlSeats(seats, window);
      const keys = new Set(controls.map(keyOf));
      expect(keys.size).toBeGreaterThan(10);
      expect(keys.size).toBeLessThan(seats.length);
      // reachable() holds only what moveSeat returned: a seat outside the
      // controls would be in it.
      expect(reachable(h, controls, yours[0])).toEqual(keys);
    },
  );

  it("N7: a row the crop cuts in the middle is crossed", () => {
    const controls = mapSeats(MAIN).filter(
      (s) =>
        s.section === "stalls" && s.row === 7 && (s.number < 4 || s.number > 9),
    );
    const go = (from: string, direction: Direction) =>
      moveSeat(controls, sectionsOf(MAIN), from, direction);
    expect(go("stalls:7:3", "right")).toBe("stalls:7:10");
    expect(go("stalls:7:10", "left")).toBe("stalls:7:3");
  });

  it("N7: up and down skip a row that has no control", () => {
    const controls = mapSeats(MAIN).filter(
      (s) => s.section === "stalls" && s.row !== 4,
    );
    const go = (from: string, direction: Direction) =>
      moveSeat(controls, sectionsOf(MAIN), from, direction);
    expect(go("stalls:5:1", "up")?.slice(0, 9)).toBe("stalls:3:");
    expect(go("stalls:3:1", "down")?.slice(0, 9)).toBe("stalls:5:");
  });

  it("N8: the payload's order does not matter", () => {
    const seats = mapSeats(MAIN);
    // Balcony first, as an alphabetical sort gives; then everything reversed.
    const balconyFirst = [
      ...seats.filter((s) => s.section === "balcony"),
      ...seats.filter((s) => s.section === "stalls"),
    ];
    expect(move(MAIN, "stalls:7:8", "down")).toBe("balcony:1:5");
    for (const other of [balconyFirst, [...seats].reverse()]) {
      for (const seat of seats) {
        for (const direction of DIRECTIONS) {
          expect(
            moveSeat(other, sectionsOf(MAIN), keyOf(seat), direction),
          ).toBe(move(MAIN, keyOf(seat), direction));
        }
      }
    }
  });
});

describe("controlSeats", () => {
  const at = (number: number, x: number, y: number): SeatMapSeat => ({
    section: "stalls",
    row: 1,
    number,
    x,
    y,
    angle: 0,
    isWheelchair: false,
    state: "available",
  });
  const WINDOW: ViewBox = { x: 10, y: 20, width: 100, height: 50 };

  it("N9: in a crop, only seats whose centre is inside the window, edges included", () => {
    const seats = [
      at(1, 60, 45),
      at(2, 10, 45), // left edge
      at(3, 110, 45), // right edge
      at(4, 60, 20), // top edge
      at(5, 60, 70), // bottom edge
      at(6, 9.9, 45),
      at(7, 110.1, 45),
      at(8, 60, 19.9),
      at(9, 60, 70.1),
    ];
    expect(controlSeats(seats, WINDOW).map((s) => s.number)).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });

  it("N9: in the whole hall, every seat", () => {
    const seats = mapSeats(MAIN);
    expect(controlSeats(seats, null)).toEqual(seats);
  });
});

describe("tabStop", () => {
  const seats = mapSeats(MAIN, ["stalls:7:13", "stalls:7:14"]);

  it("N10: the customer's first seat until a seat is active", () => {
    expect(tabStop(seats, null)).toBe("stalls:7:13");
  });

  it("N10: the active seat", () => {
    expect(tabStop(seats, "stalls:1:1")).toBe("stalls:1:1");
  });

  it("N10: an active seat that is not a control in this view does not count", () => {
    const controls = seats.filter((s) => s.row === 7);
    expect(tabStop(controls, "stalls:1:1")).toBe("stalls:7:13");
  });

  it("N10: without the customer's seats, the first control", () => {
    expect(tabStop(mapSeats(MAIN), null)).toBe("stalls:1:1");
    expect(tabStop([], null)).toBeNull();
  });
});

describe("seatKey and seatKeyAction", () => {
  const press = (key: string, patch: Partial<KeyPress> = {}): KeyPress => ({
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...patch,
  });

  it("N11: a seat's key is its section, row and number", () => {
    expect(seatKey({ section: "stalls", row: 7, number: 13 })).toBe(
      "stalls:7:13",
    );
  });

  it.each([
    ["ArrowUp", { type: "move", direction: "up" }],
    ["ArrowDown", { type: "move", direction: "down" }],
    ["ArrowLeft", { type: "move", direction: "left" }],
    ["ArrowRight", { type: "move", direction: "right" }],
    ["Enter", { type: "select" }],
    [" ", { type: "select" }],
    ["Escape", { type: "close" }],
  ])("N11: %j acts", (key, action) => {
    expect(seatKeyAction(press(key))).toEqual(action);
  });

  it("N11: any other key, and any key with a modifier, is the browser's", () => {
    expect(seatKeyAction(press("ArrowLeft"))).not.toBeNull();
    for (const key of ["Tab", "a", "Home", "PageDown"]) {
      expect(seatKeyAction(press(key))).toBeNull();
    }
    for (const modifier of [
      "altKey",
      "ctrlKey",
      "metaKey",
      "shiftKey",
    ] as const) {
      for (const key of ["ArrowLeft", "Enter", " ", "Escape"]) {
        expect(seatKeyAction(press(key, { [modifier]: true }))).toBeNull();
      }
    }
  });
});

describe("the crop's controls", () => {
  it("N9: persona A's crop draws seats that are not controls", () => {
    const seats = mapSeats(MAIN, ["stalls:7:13", "stalls:7:14"]);
    const window = cropWindow(MAIN.layout, seats)!;
    expect(controlSeats(seats, window)).toEqual(
      seats.filter((s) => isCentreIn(s, window)),
    );
  });
});
