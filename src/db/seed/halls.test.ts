import { describe, expect, it } from "vitest";
import { buildHalls, HallLayout, type PlanHall, type PlanSeat } from "./halls";

// US-3a part 2, AC3 (SPEC §4 "Halls and seat layout").

const MIN_SEAT_DISTANCE = 30;

const PRICES: Record<string, number> = {
  "studio-front": 2800,
  "studio-rear": 2200,
  "stalls-front": 4500,
  "stalls-rear": 3500,
  balcony: 2000,
};

function expectedZone(seat: PlanSeat): string {
  if (seat.section === "studio") {
    return seat.row <= 2 ? "studio-front" : "studio-rear";
  }
  if (seat.section === "stalls") {
    return seat.row <= 3 ? "stalls-front" : "stalls-rear";
  }
  return "balcony";
}

function hall(key: "small" | "large"): PlanHall {
  const found = buildHalls().find((h) => h.key === key);
  if (!found) throw new Error(`hall ${key} missing`);
  return found;
}

// Seats per row, in row order, for one section.
function rowLengths(seats: PlanSeat[], section: string): number[] {
  const rows = new Map<number, number>();
  for (const seat of seats.filter((s) => s.section === section)) {
    rows.set(seat.row, (rows.get(seat.row) ?? 0) + 1);
  }
  return [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, n]) => n);
}

describe("buildHalls (US-3a AC3)", () => {
  it("builds exactly the halls small and large", () => {
    const halls = buildHalls();
    expect(halls.map((h) => h.key).sort()).toEqual(["large", "small"]);
    expect(hall("small").name).toBe("Studio");
    expect(hall("large").name).toBe("Main Hall");
  });

  it("Studio: 60 seats in 6 studio rows, longer towards the back", () => {
    const { seats } = hall("small");
    expect(seats).toHaveLength(60);
    expect(seats.every((s) => s.section === "studio")).toBe(true);
    expect(rowLengths(seats, "studio")).toEqual([6, 8, 10, 10, 12, 14]);
    // Two blocks per row (centre aisle).
    for (let row = 1; row <= 6; row++) {
      const blocks = new Set(
        seats.filter((s) => s.row === row).map((s) => s.block),
      );
      expect(blocks.size).toBe(2);
    }
  });

  it("Main Hall: 100 stalls seats in 7 rows of 3 blocks, 20 balcony seats in 2 rows", () => {
    const { seats } = hall("large");
    expect(seats).toHaveLength(120);
    expect(rowLengths(seats, "stalls")).toEqual([12, 13, 14, 14, 15, 16, 16]);
    expect(rowLengths(seats, "balcony")).toEqual([10, 10]);
    expect(seats.filter((s) => s.section === "studio")).toHaveLength(0);
    for (let row = 1; row <= 7; row++) {
      const blocks = new Set(
        seats
          .filter((s) => s.section === "stalls" && s.row === row)
          .map((s) => s.block),
      );
      expect(blocks.size).toBe(3);
    }
  });

  it("Main Hall has exactly 2 wheelchair spaces, at the ends of stalls row 7; the Studio has none", () => {
    const wheelchair = hall("large").seats.filter((s) => s.isWheelchair);
    expect(wheelchair.map((s) => [s.section, s.row, s.number]).sort()).toEqual([
      ["stalls", 7, 1],
      ["stalls", 7, 16],
    ]);
    expect(hall("small").seats.some((s) => s.isWheelchair)).toBe(false);
  });

  it("seat numbers run 1..n in every row; seat identity is unique per hall", () => {
    for (const { seats } of buildHalls()) {
      const ids = seats.map((s) => `${s.section}:${s.row}:${s.number}`);
      expect(new Set(ids).size).toBe(seats.length);

      const rows = new Map<string, number[]>();
      for (const s of seats) {
        const key = `${s.section}:${s.row}`;
        rows.set(key, [...(rows.get(key) ?? []), s.number]);
      }
      for (const numbers of rows.values()) {
        const sorted = [...numbers].sort((a, b) => a - b);
        expect(sorted).toEqual(sorted.map((_, i) => i + 1));
      }
    }
  });

  it("seats in one block are numbered consecutively (blocks do not interleave)", () => {
    for (const { seats } of buildHalls()) {
      const rows = new Map<string, PlanSeat[]>();
      for (const s of seats) {
        const key = `${s.section}:${s.row}`;
        rows.set(key, [...(rows.get(key) ?? []), s]);
      }
      for (const row of rows.values()) {
        const blocks = row
          .sort((a, b) => a.number - b.number)
          .map((s) => s.block);
        // Block index never decreases along the row.
        for (let i = 1; i < blocks.length; i++) {
          expect(blocks[i]).toBeGreaterThanOrEqual(blocks[i - 1]);
        }
      }
    }
  });

  it(`no two seats in a hall are closer than ${MIN_SEAT_DISTANCE} units, and all are inside the viewBox`, () => {
    for (const { seats, layout } of buildHalls()) {
      for (let i = 0; i < seats.length; i++) {
        for (let j = i + 1; j < seats.length; j++) {
          const d = Math.hypot(
            seats[i].x - seats[j].x,
            seats[i].y - seats[j].y,
          );
          expect(d).toBeGreaterThanOrEqual(MIN_SEAT_DISTANCE);
        }
      }
      const { x, y, width, height } = layout.viewBox;
      for (const s of seats) {
        expect(Number.isFinite(s.x) && Number.isFinite(s.y)).toBe(true);
        expect(Number.isFinite(s.angle)).toBe(true);
        expect(s.x).toBeGreaterThanOrEqual(x);
        expect(s.x).toBeLessThanOrEqual(x + width);
        expect(s.y).toBeGreaterThanOrEqual(y);
        expect(s.y).toBeLessThanOrEqual(y + height);
      }
    }
  });

  it("price zones follow section and row; one fixed integer price per zone", () => {
    for (const { seats } of buildHalls()) {
      for (const s of seats) {
        expect(s.priceZone).toBe(expectedZone(s));
        expect(s.price).toBe(PRICES[s.priceZone]);
        expect(Number.isInteger(s.price)).toBe(true);
        expect(s.viewDescription.length).toBeGreaterThan(0);
      }
    }
  });

  it("every layout parses with HallLayout and labels every section of its hall", () => {
    for (const { layout, seats } of buildHalls()) {
      const parsed = HallLayout.parse(layout);
      const labelled = new Set(parsed.sections.map((s) => s.section));
      const used = new Set(seats.map((s) => s.section));
      expect(labelled).toEqual(used);
    }
  });

  it("is deterministic", () => {
    expect(buildHalls()).toEqual(buildHalls());
  });
});
