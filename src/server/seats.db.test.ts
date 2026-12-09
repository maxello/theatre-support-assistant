import { beforeAll, describe, expect, it } from "vitest";
import { priceLabel } from "@/agent/tools/labels";
import {
  ToolResultError,
  type AnyAgentTool,
  type ToolContext,
} from "@/agent/tools/registry";
import { createSeatInfoTools, SEAT_NOT_FOUND } from "@/agent/tools/seat-info";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { buildHalls, type HallKey, type SeatSection } from "@/db/seed/halls";
import { createSeatInfoData, getSeatFacts, SeatFacts } from "./seats";

// US-8a AC1, AC2 (SPEC §4, §6.1; Decision log "Seat details"; plan D3, D6):
// the one seat facts function and get_seat_info on the real data module,
// against theatre_test seeded at a fixed NOW. Expected facts come from the
// seed geometry (buildHalls), never from literals.

const NOW = new Date("2027-03-26T10:00:00Z");
const TIMEOUT = 120_000;

const HALLS = new Map(buildHalls().map((hall) => [hall.key, hall]));

function planSeat(
  hallKey: HallKey,
  section: SeatSection,
  row: number,
  number: number,
) {
  const hall = HALLS.get(hallKey)!;
  const seat = hall.seats.find(
    (s) => s.section === section && s.row === row && s.number === number,
  );
  if (!seat) throw new Error("Not a seed seat");
  return { hall, seat };
}

// The facts getSeatFacts must return for a seed seat.
function expectedFacts(
  hallKey: HallKey,
  section: SeatSection,
  row: number,
  number: number,
) {
  const { hall, seat } = planSeat(hallKey, section, row, number);
  return {
    hall: { key: hall.key, name: hall.name },
    section,
    row,
    number,
    priceZone: seat.priceZone,
    pricePence: seat.price,
    isWheelchair: seat.isWheelchair,
    viewDescription: seat.viewDescription,
  };
}

const lastRow = (hallKey: HallKey, section: SeatSection) =>
  Math.max(
    ...HALLS.get(hallKey)!
      .seats.filter((s) => s.section === section)
      .map((s) => s.row),
  );

const lastNumber = (hallKey: HallKey, section: SeatSection, row: number) =>
  Math.max(
    ...HALLS.get(hallKey)!
      .seats.filter((s) => s.section === section && s.row === row)
      .map((s) => s.number),
  );

let tool: AnyAgentTool;

const ctx = (): ToolContext => ({
  userId: "0193a0b2-0000-7000-8000-000000000001",
  now: NOW,
  signal: new AbortController().signal,
});

beforeAll(async () => {
  await applySeed(getDb(), NOW);
  tool = createSeatInfoTools(createSeatInfoData(getDb())).find(
    (t) => t.name === "get_seat_info",
  )!;
}, TIMEOUT);

describe("getSeatFacts", () => {
  it("F0: the seed has the seats this file relies on", () => {
    // Guards the fixtures below against a change in the seed geometry.
    expect(planSeat("large", "stalls", 7, 1).seat.isWheelchair).toBe(true);
    expect(planSeat("large", "stalls", 1, 1).seat.isWheelchair).toBe(false);
    expect(planSeat("large", "balcony", 2, 10).seat).toBeDefined();
    expect(planSeat("small", "studio", 1, 1).seat).toBeDefined();
  });

  it.each([
    ["a Studio seat", "small", "studio", 1, 1],
    ["a rear Studio seat", "small", "studio", 6, 14],
    ["a front stalls seat", "large", "stalls", 1, 1],
    ["a wheelchair space", "large", "stalls", 7, 1],
    ["the other wheelchair space", "large", "stalls", 7, 16],
    ["a balcony seat", "large", "balcony", 2, 10],
  ] as const)(
    "F1: returns the facts of %s from the seed",
    async (_label, hallKey, section, row, number) => {
      const facts = await getSeatFacts(getDb(), {
        hallKey,
        section,
        row,
        number,
      });
      expect(facts).toEqual(expectedFacts(hallKey, section, row, number));
      // Only the facts: no ids, event, availability or holder (strict).
      expect(SeatFacts.safeParse(facts).success).toBe(true);
    },
  );

  it.each([
    ["the Studio section in the Main Hall", "large", "studio", 1, 1],
    ["the stalls in the Studio", "small", "stalls", 1, 1],
    ["the balcony in the Studio", "small", "balcony", 1, 1],
    [
      "a stalls row past the last",
      "large",
      "stalls",
      lastRow("large", "stalls") + 1,
      1,
    ],
    [
      "a balcony row past the last",
      "large",
      "balcony",
      lastRow("large", "balcony") + 1,
      1,
    ],
    [
      "a number past the end of the row",
      "large",
      "stalls",
      1,
      lastNumber("large", "stalls", 1) + 1,
    ],
    [
      "a Studio number past the end of the row",
      "small",
      "studio",
      1,
      lastNumber("small", "studio", 1) + 1,
    ],
  ] as const)(
    "F2: %s is not found",
    async (_label, hallKey, section, row, number) => {
      expect(
        await getSeatFacts(getDb(), { hallKey, section, row, number }),
      ).toBeNull();
    },
  );
});

describe("get_seat_info on the seed", () => {
  it("F3: gives the model the wheelchair space's facts as labels", async () => {
    const { hall, seat } = planSeat("large", "stalls", 7, 1);
    const input = tool.input.parse({
      hall: "large",
      section: "stalls",
      row: 7,
      seat: 1,
    });
    const output = tool.output.parse(await tool.run(input, ctx()));
    expect(output).toEqual({
      hallName: hall.name,
      section: "stalls",
      row: 7,
      seat: 1,
      zoneLabel: "Rear stalls",
      priceLabel: priceLabel(seat.price),
      wheelchairSpace: true,
      view: seat.viewDescription,
    });
  });

  it("F4: a section from the other hall is a plain not-found result", async () => {
    const input = tool.input.parse({
      hall: "large",
      section: "studio",
      row: 1,
      seat: 1,
    });
    const run = tool.run(input, ctx());
    await expect(run).rejects.toBeInstanceOf(ToolResultError);
    await expect(run).rejects.toThrow(SEAT_NOT_FOUND);
  });
});
