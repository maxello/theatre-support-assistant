import { describe, expect, it } from "vitest";
import { SeatFacts, SeatParams } from "./seats";

// US-8a AC5 (SPEC §5.6; plan D4, D5): the route's path params and body
// schema. Exact-case enums, whole numbers 1-9999 without signs or leading
// zeros; anything else fails (the handler answers 404).

const PARAMS = { key: "large", section: "stalls", row: "7", n: "1" };

describe("SeatParams", () => {
  it("R1: parses a valid path into a seat ref", () => {
    expect(SeatParams.parse(PARAMS)).toEqual({
      hallKey: "large",
      section: "stalls",
      row: 7,
      number: 1,
    });
    expect(
      SeatParams.parse({
        key: "small",
        section: "studio",
        row: "9999",
        n: "12",
      }),
    ).toEqual({ hallKey: "small", section: "studio", row: 9999, number: 12 });
  });

  it.each([
    ["a capitalised hall", { ...PARAMS, key: "Large" }],
    ["an upper-case section", { ...PARAMS, section: "STALLS" }],
    ["an unknown hall", { ...PARAMS, key: "medium" }],
    ["an unknown section", { ...PARAMS, section: "circle" }],
    ["row 0", { ...PARAMS, row: "0" }],
    ["a negative row", { ...PARAMS, row: "-1" }],
    ["a leading zero", { ...PARAMS, row: "01" }],
    ["a plus sign", { ...PARAMS, row: "+1" }],
    ["a fraction", { ...PARAMS, row: "1.5" }],
    ["an exponent", { ...PARAMS, row: "1e3" }],
    ["a row past 9999", { ...PARAMS, row: "10000" }],
    ["an empty row", { ...PARAMS, row: "" }],
    ["a row with spaces", { ...PARAMS, row: " 7" }],
    ["a word", { ...PARAMS, n: "abc" }],
    ["seat 0", { ...PARAMS, n: "0" }],
    ["a seat past 9999", { ...PARAMS, n: "10000" }],
  ])("R2: rejects %s", (_label, raw) => {
    expect(SeatParams.safeParse(raw).success).toBe(false);
  });
});

describe("SeatFacts", () => {
  const FACTS = {
    hall: { key: "large", name: "Main Hall" },
    section: "balcony",
    row: 2,
    number: 10,
    priceZone: "balcony",
    pricePence: 2000,
    isWheelchair: false,
    viewDescription: "Balcony, above and behind the stalls.",
  };

  it("R3: accepts the facts, with a null view", () => {
    expect(SeatFacts.safeParse(FACTS).success).toBe(true);
    expect(
      SeatFacts.safeParse({ ...FACTS, viewDescription: null }).success,
    ).toBe(true);
  });

  it.each([
    [
      "an extra seat id",
      { ...FACTS, id: "0193a0b2-0000-7000-8000-000000000001" },
    ],
    ["an extra status", { ...FACTS, status: "available" }],
    ["an extra hall id", { ...FACTS, hall: { ...FACTS.hall, id: "x" } }],
    ["negative pence", { ...FACTS, pricePence: -1 }],
    ["an unknown section", { ...FACTS, section: "circle" }],
    ["a missing view", { ...FACTS, viewDescription: undefined }],
  ])("R4: rejects %s (strict)", (_label, raw) => {
    expect(SeatFacts.safeParse(raw).success).toBe(false);
  });
});
