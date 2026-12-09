import { describe, expect, it, vi } from "vitest";
import {
  createSeatInfoTools,
  GetSeatInfoOutput,
  SEAT_NOT_FOUND,
  type SeatFactsRow,
  type SeatInfoData,
} from "./seat-info";
import {
  toToolDefinitions,
  ToolResultError,
  type AnyAgentTool,
  type ToolContext,
} from "./registry";

// US-8a AC2, AC3 (SPEC §6.1, §6.2, §8.1; Decision log "Seat details"; plan
// D3, D5, D6): get_seat_info on an in-memory data fake. Static seat facts
// only: no event, no availability, no card.

const USER = "0193a0b2-0000-7000-8000-000000000001";
const NOW = new Date("2027-03-26T10:00:00Z");

const WHEELCHAIR: SeatFactsRow = {
  hall: { key: "large", name: "Main Hall" },
  section: "stalls",
  row: 7,
  number: 1,
  priceZone: "stalls-rear",
  pricePence: 3500,
  isWheelchair: true,
  viewDescription: "Rear stalls, with a full view of the stage.",
};

const FRONT: SeatFactsRow = {
  hall: { key: "large", name: "Main Hall" },
  section: "stalls",
  row: 1,
  number: 4,
  priceZone: "stalls-front",
  pricePence: 4550,
  isWheelchair: false,
  viewDescription: null,
};

function fakeData(row: SeatFactsRow | null = WHEELCHAIR) {
  return { findSeat: vi.fn<SeatInfoData["findSeat"]>(async () => row) };
}

function toolOf(data: SeatInfoData): AnyAgentTool {
  const tool = createSeatInfoTools(data).find(
    (t) => t.name === "get_seat_info",
  );
  expect(tool).toBeDefined();
  return tool!;
}

const ctx = (): ToolContext => ({
  userId: USER,
  now: NOW,
  signal: new AbortController().signal,
});

// Runs the tool as the core does: Zod input, run, Zod output.
async function call(tool: AnyAgentTool, raw: unknown) {
  const input = tool.input.parse(raw);
  return tool.output.parse(await tool.run(input, ctx()));
}

const VALID = { hall: "large", section: "stalls", row: 7, seat: 1 };

describe("get_seat_info input", () => {
  const tool = toolOf(fakeData());

  it("S1: accepts a hall, section, row and seat", () => {
    expect(tool.input.safeParse(VALID).success).toBe(true);
    expect(
      tool.input.safeParse({
        hall: "small",
        section: "studio",
        row: 1,
        seat: 1,
      }).success,
    ).toBe(true);
    expect(
      tool.input.safeParse({ ...VALID, row: 9999, seat: 9999 }).success,
    ).toBe(true);
  });

  it("S2: lowercases hall and section, as search_events does", () => {
    expect(
      tool.input.parse({ hall: "LARGE", section: "Stalls", row: 7, seat: 1 }),
    ).toEqual(VALID);
  });

  it.each([
    ["an unknown hall", { ...VALID, hall: "medium" }],
    ["an unknown section", { ...VALID, section: "circle" }],
    ["row 0", { ...VALID, row: 0 }],
    ["a negative row", { ...VALID, row: -1 }],
    ["a fractional row", { ...VALID, row: 1.5 }],
    ["a row past 9999", { ...VALID, row: 10000 }],
    ["a row as a string", { ...VALID, row: "7" }],
    ["seat 0", { ...VALID, seat: 0 }],
    ["a negative seat", { ...VALID, seat: -3 }],
    ["a fractional seat", { ...VALID, seat: 2.5 }],
    ["a seat past 9999", { ...VALID, seat: 10000 }],
    ["a seat as a string", { ...VALID, seat: "1" }],
    ["a missing seat", { hall: "large", section: "stalls", row: 7 }],
    ["an extra event_id", { ...VALID, event_id: USER }],
    ["an extra user_id", { ...VALID, user_id: USER }],
  ])("S3: rejects %s", (_label, raw) => {
    expect(tool.input.safeParse(raw).success).toBe(false);
  });
});

describe("get_seat_info definition", () => {
  const tool = toolOf(fakeData());
  const [definition] = toToolDefinitions([tool]);

  it("S4: is strict with four required parameters", () => {
    expect(definition.name).toBe("get_seat_info");
    expect(definition.strict).toBe(true);
    const schema = definition.input_schema as Record<string, unknown> & {
      properties: Record<string, Record<string, unknown>>;
      required?: string[];
    };
    expect(schema.additionalProperties).toBe(false);
    expect(Object.keys(schema.properties).sort()).toEqual([
      "hall",
      "row",
      "seat",
      "section",
    ]);
    expect([...(schema.required ?? [])].sort()).toEqual([
      "hall",
      "row",
      "seat",
      "section",
    ]);
    for (const key of ["row", "seat"]) {
      expect(schema.properties[key]).toEqual({ type: "integer" });
    }
    expect(JSON.stringify(schema.properties.hall)).toContain('"large"');
    expect(JSON.stringify(schema.properties.hall)).toContain('"small"');
    for (const section of ["studio", "stalls", "balcony"]) {
      expect(JSON.stringify(schema.properties.section)).toContain(
        `"${section}"`,
      );
    }
  });

  it("S5: describes what, when, when not and the formats (§6.2)", () => {
    const text = tool.description.toLowerCase();
    for (const phrase of [
      // what
      "view",
      "price",
      "zone",
      "wheelchair",
      // prices are fixed per zone, the same for every performance
      "every performance",
      // when not: free seats
      "free",
      "get_availability",
      // the visitor's own seats: get_my_tickets first
      "get_my_tickets",
      // formats
      "small is the studio",
      "large is the main hall",
      "studio",
      "stalls",
      "balcony",
      "whole number",
      "not found",
      "do not use",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    expect(tool.description).not.toMatch(/\b20\d{2}\b/);
    expect(tool.description).not.toMatch(/\b\d{4}-\d{2}-\d{2}\b/);
  });
});

describe("get_seat_info run", () => {
  it("S6: passes the lowercased input to the data layer", async () => {
    const data = fakeData();
    await call(toolOf(data), {
      hall: "Large",
      section: "STALLS",
      row: 7,
      seat: 1,
    });
    expect(data.findSeat).toHaveBeenCalledTimes(1);
    expect(data.findSeat).toHaveBeenCalledWith({
      hallKey: "large",
      section: "stalls",
      row: 7,
      number: 1,
    });
  });

  it("S7: gives the model text-ready facts", async () => {
    expect(await call(toolOf(fakeData()), VALID)).toEqual({
      hallName: "Main Hall",
      section: "stalls",
      row: 7,
      seat: 1,
      zoneLabel: "Rear stalls",
      priceLabel: "£35",
      wheelchairSpace: true,
      view: "Rear stalls, with a full view of the stage.",
    });
  });

  it("S8: words pence as a price label and keeps a missing view as null", async () => {
    const output = await call(toolOf(fakeData(FRONT)), {
      ...VALID,
      row: 1,
      seat: 4,
    });
    expect(output).toEqual({
      hallName: "Main Hall",
      section: "stalls",
      row: 1,
      seat: 4,
      zoneLabel: "Front stalls",
      priceLabel: "£45.50",
      wheelchairSpace: false,
      view: null,
    });
  });

  it("S9: sends no pence, no hall key and no ids to the model", async () => {
    const json = JSON.stringify(await call(toolOf(fakeData(FRONT)), VALID));
    expect(json).not.toContain("4550");
    expect(json).not.toMatch(/pence/i);
    expect(json).not.toContain('"large"');
    expect(json).not.toMatch(/"id"|Id"/);
    expect(json).not.toContain("stalls-front");
  });

  it("S10: an unknown zone key gives zoneLabel null", async () => {
    const output = await call(
      toolOf(fakeData({ ...FRONT, priceZone: "foreign" })),
      VALID,
    );
    expect(output.zoneLabel).toBeNull();
  });

  it("S11: an unknown seat is a plain not-found result", async () => {
    const tool = toolOf(fakeData(null));
    const input = tool.input.parse(VALID);
    const run = tool.run(input, ctx());
    await expect(run).rejects.toBeInstanceOf(ToolResultError);
    await expect(run).rejects.toThrow(SEAT_NOT_FOUND);
  });

  it("S12: builds no card and has no separate model view", () => {
    const tool = toolOf(fakeData());
    expect(tool.cards).toBeUndefined();
    expect(tool.forModel).toBeUndefined();
  });
});

// US-8a follow-up (Decision log "Own seat view"): the description sends
// own seats' zone and view to get_my_tickets, and this tool to other seats.
describe("get_seat_info description: own seat view", () => {
  it("S15: own seats' zone and view come from get_my_tickets; this tool is for any other seat", () => {
    const text = toolOf(fakeData()).description.toLowerCase();
    expect(text).toMatch(
      /zone and view of the visitor's own seats come from get_my_tickets/,
    );
    expect(text).toMatch(/use this tool for any other seat/);
    expect(text).not.toContain("get_my_tickets first");
  });
});

describe("GetSeatInfoOutput", () => {
  const OUTPUT = {
    hallName: "Studio",
    section: "studio",
    row: 1,
    seat: 1,
    zoneLabel: "Front studio",
    priceLabel: "£28",
    wheelchairSpace: false,
    view: "Front rows of the Studio, close to the thrust stage.",
  };

  it("S13: accepts the model view, with null zone and view", () => {
    expect(GetSeatInfoOutput.safeParse(OUTPUT).success).toBe(true);
    expect(
      GetSeatInfoOutput.safeParse({ ...OUTPUT, zoneLabel: null, view: null })
        .success,
    ).toBe(true);
  });

  it.each([
    ["an extra pricePence", { ...OUTPUT, pricePence: 2800 }],
    ["an extra free flag", { ...OUTPUT, free: true }],
    ["an unknown section", { ...OUTPUT, section: "circle" }],
    ["an empty price label", { ...OUTPUT, priceLabel: "" }],
    ["a missing view", { ...OUTPUT, view: undefined }],
  ])("S14: rejects %s (strict)", (_label, raw) => {
    expect(GetSeatInfoOutput.safeParse(raw).success).toBe(false);
  });
});
