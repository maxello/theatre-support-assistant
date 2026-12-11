import { describe, expect, it } from "vitest";
import type { SeatMapSeat } from "@/agent/events";
import {
  buildHalls,
  type HallLayoutData,
  type PlanHall,
} from "@/db/seed/halls";
import {
  cropWindow,
  rowLabels,
  seatMark,
  seatName,
  seatNumber,
  seatsInWindow,
  sectionLabels,
  stageLabelPoint,
  stagePath,
  type Point,
  type ViewBox,
} from "./seat-map-geometry";

// US-7c AC3, AC4, AC5, AC9 (plan G1-G6, S1-S5, M1, N1, R1, K1; DESIGN.md
// §5.8; Decision log "Seat map on phones", "US-7c details"): the seat map's
// geometry as pure functions, checked on the seed halls' real coordinates.

const halls = buildHalls();
const hall = (key: "small" | "large") => halls.find((h) => h.key === key)!;
const MAIN = hall("large");
const STUDIO = hall("small");

type SeatKey = readonly [SeatMapSeat["section"], number, number];

// The hall's seats as a seat map payload: `yours` and `sold` by key, the
// rest available.
function mapSeats(
  h: PlanHall,
  yours: readonly SeatKey[],
  sold: readonly SeatKey[] = [],
): SeatMapSeat[] {
  const has = (keys: readonly SeatKey[], s: PlanHall["seats"][number]) =>
    keys.some(
      ([sec, r, n]) => s.section === sec && s.row === r && s.number === n,
    );
  return h.seats.map((s) => ({
    section: s.section,
    row: s.row,
    number: s.number,
    x: s.x,
    y: s.y,
    angle: s.angle,
    isWheelchair: s.isWheelchair,
    state: has(yours, s) ? "yours" : has(sold, s) ? "sold" : "available",
  }));
}

function expectWindow(actual: ViewBox | null, expected: ViewBox) {
  expect(actual).not.toBeNull();
  expect(actual!.x).toBeCloseTo(expected.x, 2);
  expect(actual!.y).toBeCloseTo(expected.y, 2);
  expect(actual!.width).toBeCloseTo(expected.width, 2);
  expect(actual!.height).toBeCloseTo(expected.height, 2);
}

describe("cropWindow", () => {
  it("G1: Main Hall, persona A (stalls row 7, seats 13 and 14): clamped at the right edge", () => {
    // Box: the two seats and the nearest stage vertex (393.32, 132.34),
    // padded by 34: 219.04 x 332.35; widened to 360; height stays (more
    // than 0.75 x 360). Centred x 288.84 is clamped to 643 - 360 = 283.
    const seats = mapSeats(MAIN, [
      ["stalls", 7, 13],
      ["stalls", 7, 14],
    ]);
    expectWindow(cropWindow(MAIN.layout, seats), {
      x: 283,
      y: 98.34,
      width: 360,
      height: 332.35,
    });
  });

  it("G2: Studio, row 2 seat 7: not clamped, height from the 0.75 rule", () => {
    // Box with stage vertex (303.16, 190): 133.64 x 121.9 -> 360 x 270,
    // centred on (335.98, 216.95).
    const seats = mapSeats(STUDIO, [["studio", 2, 7]]);
    expectWindow(cropWindow(STUDIO.layout, seats), {
      x: 155.98,
      y: 81.95,
      width: 360,
      height: 270,
    });
  });

  it("G3: a seat near the hall's corner clamps the window to x = 0 and y = 0", () => {
    // Main Hall stalls row 1 seat 1: centred at (-39.83, -50.53).
    const seats = mapSeats(MAIN, [["stalls", 1, 1]]);
    expectWindow(cropWindow(MAIN.layout, seats), {
      x: 0,
      y: 0,
      width: 360,
      height: 270,
    });
    // Studio row 6 seat 1: clamped on x only.
    expectWindow(
      cropWindow(STUDIO.layout, mapSeats(STUDIO, [["studio", 6, 1]])),
      {
        x: 0,
        y: 137.19,
        width: 360,
        height: 270,
      },
    );
  });

  it("G4: seats wider apart than 360: the padded box's width, height 0.75 of it", () => {
    // Stalls row 7, seats 1 and 16 (both wheelchair spaces), stage vertex
    // (321.5, 145): box 6..636.99 x 111..382.23 -> 630.99 x 473.24.
    const seats = mapSeats(MAIN, [
      ["stalls", 7, 1],
      ["stalls", 7, 16],
    ]);
    expectWindow(cropWindow(MAIN.layout, seats), {
      x: 6,
      y: 9.99,
      width: 630.99,
      height: 0.75 * 630.99,
    });
  });

  it("G5: no crop when the window does not fit the hall, or with no yours seats", () => {
    // A synthetic hall: two yours seats 400 units apart in a 420 x 300 hall.
    // The padded box is 468 wide, wider than the viewBox.
    const layout: HallLayoutData = {
      viewBox: { x: 0, y: 0, width: 420, height: 300 },
      stage: {
        points: [
          [160, 10],
          [260, 10],
          [210, 40],
        ],
      },
      sections: [{ section: "stalls", label: "Stalls", x: 210, y: 280 }],
      aisles: [],
    };
    const seat = (number: number, x: number): SeatMapSeat => ({
      section: "stalls",
      row: 1,
      number,
      x,
      y: 150,
      angle: 0,
      isWheelchair: false,
      state: "yours",
    });
    expect(cropWindow(layout, [seat(1, 10), seat(2, 410)])).toBeNull();
    // Too tall: one seat in a hall 400 wide but only 200 high (0.75 x 360
    // = 270 > 200).
    const flat: HallLayoutData = {
      ...layout,
      viewBox: { x: 0, y: 0, width: 400, height: 200 },
    };
    expect(cropWindow(flat, [seat(1, 200)])).toBeNull();
    // No yours seats.
    expect(cropWindow(MAIN.layout, mapSeats(MAIN, []))).toBeNull();
  });
});

describe("seatsInWindow", () => {
  it("G6: keeps seats whose centre is within the window grown by 15, drops the rest", () => {
    const seats = mapSeats(MAIN, [
      ["stalls", 7, 13],
      ["stalls", 7, 14],
    ]);
    const window = { x: 283, y: 98.34, width: 360, height: 332.35 };
    const kept = seatsInWindow(seats, window);
    const has = (section: string, row: number, number: number) =>
      kept.some(
        (s) => s.section === section && s.row === row && s.number === number,
      );
    expect(has("stalls", 7, 13)).toBe(true);
    expect(has("stalls", 7, 14)).toBe(true);
    expect(has("stalls", 7, 7)).toBe(true); // x 270.58: 12.4 left of the window
    expect(has("stalls", 7, 10)).toBe(true); // y 432.4: 1.7 below the window
    expect(has("stalls", 7, 6)).toBe(false); // x 236.9
    expect(has("stalls", 1, 1)).toBe(false); // x 119.71
    expect(has("balcony", 1, 8)).toBe(false); // y 500.71
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(seats.length);
    // Kept seats are unchanged payload objects, in payload order.
    expect(kept).toEqual(seats.filter((s) => kept.includes(s)));
  });
});

// The path's segments: "M x y", then one "C c1x c1y c2x c2y x y" per
// vertex, then "Z".
function segments(d: string) {
  const parts = [...d.matchAll(/([MCZ])([^MCZ]*)/g)].map((m) => ({
    cmd: m[1],
    nums: [...m[2].matchAll(/-?\d+(?:\.\d+)?/g)].map((n) => Number(n[0])),
  }));
  return parts;
}

function curves(d: string) {
  return segments(d)
    .filter((s) => s.cmd === "C")
    .map(({ nums }) => ({
      c1: [nums[0], nums[1]] as const,
      c2: [nums[2], nums[3]] as const,
      end: [nums[4], nums[5]] as const,
    }));
}

function expectPoint(actual: readonly number[], expected: readonly number[]) {
  expect(actual[0]).toBeCloseTo(expected[0], 1);
  expect(actual[1]).toBeCloseTo(expected[1], 1);
}

describe("stagePath", () => {
  it("S1: a square has four corners: control points at 1/3 and 2/3 of each edge", () => {
    const square: Point[] = [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
    ];
    const cs = curves(stagePath(square));
    expect(cs).toHaveLength(4);
    square.forEach((p1, i) => {
      const p2 = square[(i + 1) % 4];
      const third = (t: number) => [
        p1[0] + (p2[0] - p1[0]) * t,
        p1[1] + (p2[1] - p1[1]) * t,
      ];
      expectPoint(cs[i].c1, third(1 / 3));
      expectPoint(cs[i].c2, third(2 / 3));
      expectPoint(cs[i].end, p2);
    });
  });

  it("S2: a vertex turning less than 20 degrees is smooth (Catmull-Rom); sharper ones stay corners", () => {
    // (100, 0) turns by about 5.7 degrees; every other vertex by 84-90.
    const pts: Point[] = [
      [0, 0],
      [100, 0],
      [200, 10],
      [200, 100],
      [0, 100],
    ];
    const cs = curves(stagePath(pts));
    expect(cs).toHaveLength(5);
    // Segment (0,0) -> (100,0): corner at the start, smooth at the end:
    // c2 = p2 - (p3 - p1) / 6.
    expectPoint(cs[0].c1, [33.33, 0]);
    expectPoint(cs[0].c2, [66.67, -1.67]);
    // Segment (100,0) -> (200,10): smooth at the start:
    // c1 = p1 + (p2 - p0) / 6; corner at the end.
    expectPoint(cs[1].c1, [133.33, 1.67]);
    expectPoint(cs[1].c2, [166.67, 6.67]);
  });

  it("S3: the path starts at the first point, passes every point unchanged and closes", () => {
    const pts = MAIN.layout.stage.points;
    const d = stagePath(pts);
    const segs = segments(d);
    expect(segs.length).toBeGreaterThan(1);
    expect(segs[0].cmd).toBe("M");
    expectPoint(segs[0].nums, pts[0]);
    expect(segs.at(-1)!.cmd).toBe("Z");
    const ends = curves(d).map((c) => c.end);
    expect(ends).toHaveLength(pts.length);
    ends.forEach((end, i) => expectPoint(end, pts[(i + 1) % pts.length]));
  });

  it("S4: Main Hall stage: the arc's vertices are smooth, the chord's ends are corners", () => {
    const pts = MAIN.layout.stage.points;
    const n = pts.length;
    const cs = curves(stagePath(pts));
    expect(cs).toHaveLength(n);
    for (let k = 0; k < n; k++) {
      const p = pts[k];
      const out = cs[k].c1; // leaves p
      const into = cs[(k - 1 + n) % n].c2; // arrives at p
      const smooth = k > 0 && k < n - 1;
      if (smooth) {
        // Catmull-Rom: the two handles are symmetric about the vertex.
        expectPoint([out[0] + into[0], out[1] + into[1]], [2 * p[0], 2 * p[1]]);
      } else {
        // Corner: the handle lies a third of the way to the next point.
        const next = pts[(k + 1) % n];
        expectPoint(out, [
          p[0] + (next[0] - p[0]) / 3,
          p[1] + (next[1] - p[1]) / 3,
        ]);
      }
    }
  });

  it("S5: the Stage label sits at the mean of the stage points", () => {
    expect(
      stageLabelPoint([
        [0, 0],
        [100, 0],
        [100, 60],
        [0, 60],
      ]),
    ).toEqual([50, 30]);
  });
});

const seatOf = (patch: Partial<SeatMapSeat>): SeatMapSeat => ({
  section: "stalls",
  row: 7,
  number: 14,
  x: 0,
  y: 0,
  angle: -26.47,
  isWheelchair: false,
  state: "available",
  ...patch,
});

describe("seatMark", () => {
  it("M1: each state has its own shape; a wheelchair space is a square rotated with the seat", () => {
    expect(seatMark(seatOf({ state: "available" }))).toEqual({
      shape: "circle",
      r: 10,
      dot: false,
    });
    expect(seatMark(seatOf({ state: "sold" }))).toEqual({
      shape: "circle",
      r: 5.5,
      dot: false,
    });
    expect(seatMark(seatOf({ state: "yours" }))).toEqual({
      shape: "circle",
      r: 10.5,
      dot: true,
    });
    const wc = { isWheelchair: true, angle: 34.26 };
    expect(seatMark(seatOf({ ...wc, state: "available" }))).toEqual({
      shape: "square",
      side: 20,
      rotate: 34.26,
      dot: false,
    });
    expect(seatMark(seatOf({ ...wc, state: "sold" }))).toEqual({
      shape: "square",
      side: 11,
      rotate: 34.26,
      dot: false,
    });
    expect(seatMark(seatOf({ ...wc, state: "yours" }))).toEqual({
      shape: "square",
      side: 21,
      rotate: 34.26,
      dot: true,
    });
  });
});

describe("seatName", () => {
  it("N1: section, row, seat, wheelchair space, then the state", () => {
    expect(seatName(seatOf({ state: "yours" }))).toBe(
      "Stalls, row 7, seat 14, your seat",
    );
    expect(
      seatName(seatOf({ number: 16, isWheelchair: true, state: "sold" })),
    ).toBe("Stalls, row 7, seat 16, wheelchair space, sold");
    expect(seatName(seatOf({ section: "studio", row: 2, number: 7 }))).toBe(
      "Studio, row 2, seat 7, available",
    );
    expect(seatName(seatOf({ section: "balcony", row: 1, number: 3 }))).toBe(
      "Balcony, row 1, seat 3, available",
    );
  });
});

describe("rowLabels", () => {
  const seats = mapSeats(MAIN, [["stalls", 7, 13]]);

  it("R1: one label per row, 24 units beyond seat 1, along the line from seat 2", () => {
    const labels = rowLabels(seats, false);
    // Stalls 7 rows, balcony 2 rows.
    expect(labels).toHaveLength(9);
    expect(labels.map((l) => `${l.section}:${l.row}`)).toEqual([
      ...[1, 2, 3, 4, 5, 6, 7].map((r) => `stalls:${r}`),
      "balcony:1",
      "balcony:2",
    ]);
    // Stalls row 7: seat 1 (40, 348.23), seat 2 (68.73, 366.4).
    const row7 = labels.find((l) => l.section === "stalls" && l.row === 7)!;
    const [dx, dy] = [40 - 68.73, 348.23 - 366.4];
    const len = Math.hypot(dx, dy);
    expectPoint(
      [row7.x, row7.y],
      [40 + (dx / len) * 24, 348.23 + (dy / len) * 24],
    );
  });

  it("R1: with both ends, a second label 24 units beyond the last seat", () => {
    const labels = rowLabels(seats, true);
    expect(labels).toHaveLength(18);
    const row7 = labels.filter((l) => l.section === "stalls" && l.row === 7);
    expect(row7).toHaveLength(2);
    // Stalls row 7: seat 16 (602.99, 348.23), seat 15 (574.26, 366.4).
    const [dx, dy] = [602.99 - 574.26, 348.23 - 366.4];
    const len = Math.hypot(dx, dy);
    const right = row7.find((l) => l.x > 321.5)!;
    expectPoint(
      [right.x, right.y],
      [602.99 + (dx / len) * 24, 348.23 + (dy / len) * 24],
    );
    expect(row7.some((l) => l.x < 40)).toBe(true);
  });
});

describe("rowLabels, one-seat row", () => {
  it("R2: a row with one seat is labelled 24 units along the seat's own angle", () => {
    // Angle 30: the row runs along (cos 30, sin 30); the left label sits
    // before the seat, the right one after it.
    const one = seatOf({ row: 9, number: 1, x: 100, y: 200, angle: 30 });
    const [ux, uy] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
    const left = rowLabels([one], false);
    expect(left).toHaveLength(1);
    expectPoint([left[0].x, left[0].y], [100 - 24 * ux, 200 - 24 * uy]);
    const both = rowLabels([one], true);
    expect(both).toHaveLength(2);
    expectPoint([both[0].x, both[0].y], [100 - 24 * ux, 200 - 24 * uy]);
    expectPoint([both[1].x, both[1].y], [100 + 24 * ux, 200 + 24 * uy]);
  });
});

describe("sectionLabels", () => {
  it("K1: skipped when the only section's label equals the hall name", () => {
    expect(sectionLabels(STUDIO.layout, STUDIO.name)).toEqual([]);
    expect(sectionLabels(MAIN.layout, MAIN.name).map((s) => s.label)).toEqual([
      "Stalls",
      "Balcony",
    ]);
    // One section with another label is kept.
    const renamed = {
      ...STUDIO.layout,
      sections: [{ ...STUDIO.layout.sections[0], label: "Amphitheatre" }],
    };
    expect(sectionLabels(renamed, STUDIO.name).map((s) => s.label)).toEqual([
      "Amphitheatre",
    ]);
  });
});

// US-8c AC2 (DESIGN.md §5.8 "Expand"): numbers in the expanded map.
describe("seatNumber", () => {
  it.each([
    ["available", false, 12],
    ["available", true, 12],
    ["yours", false, 12],
    ["yours", true, 12],
    ["sold", false, null],
    ["sold", true, null],
  ] as const)(
    "a %s seat (wheelchair: %s) gets %s",
    (state, isWheelchair, n) => {
      expect(seatNumber(seatOf({ state, isWheelchair, number: 12 }))).toBe(n);
    },
  );
});
