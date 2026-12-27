import { describe, expect, it, vi } from "vitest";
import {
  createMySupportTicketsTools,
  type MySupportTicket,
  type MySupportTicketsData,
} from "./my-support-tickets";
import {
  ToolResultError,
  toToolDefinitions,
  type ToolContext,
  type ToolTurn,
} from "./registry";

// US-15b AC5 (SPEC §6.1, §6.2; Decision log "US-15b details", "US-15b plan
// decisions"): get_my_support_tickets with an injected data layer.

const USER = "0193a0b2-0000-7000-8000-000000000001";
const NOW = new Date("2027-02-10T12:00:00Z"); // Wednesday, GMT

const TURN: ToolTurn = {
  conversationId: "0193a0b2-0000-7000-8000-0000000000c1",
  clientMessageId: "0193a0b2-0000-7000-8000-0000000000d1",
  userText: "What about my refund?",
  ordinal: 1,
};

const REFUND: MySupportTicket = {
  subject: "Refund for a returned ticket",
  category: "tickets",
  status: "open",
  createdAt: new Date("2027-02-09T12:00:00Z"),
};
const UMBRELLA: MySupportTicket = {
  subject: "Umbrella left behind",
  category: "lost_property",
  status: "resolved",
  createdAt: new Date("2027-02-10T11:00:00Z"),
};

function setup(
  listMine: MySupportTicketsData["listMine"] = async () => ({
    supportTickets: [UMBRELLA, REFUND],
    total: 2,
  }),
) {
  const data = { listMine: vi.fn<MySupportTicketsData["listMine"]>(listMine) };
  const tools = createMySupportTicketsTools(data);
  expect(tools).toHaveLength(1);
  return { data, tool: tools[0] };
}

const ctx = (): ToolContext => ({
  userId: USER,
  now: NOW,
  signal: new AbortController().signal,
  turn: TURN,
});

describe("get_my_support_tickets schemas", () => {
  it("G1: takes no parameters", () => {
    const { input } = setup().tool;
    expect(input.safeParse({}).success).toBe(true);
    for (const wrong of [{ userId: USER }, { status: "open" }, null]) {
      expect(input.safeParse(wrong).success).toBe(false);
    }
  });

  it("G2: the definition: strict, no parameters, what, when, when not (§6.2)", () => {
    const [definition] = toToolDefinitions([setup().tool]);
    expect(definition.name).toBe("get_my_support_tickets");
    expect(definition.strict).toBe(true);
    expect(definition.input_schema).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
    });

    const text = (definition.description ?? "").toLowerCase();
    for (const phrase of [
      "support tickets",
      "staff",
      "every question about the visitor's requests",
      "before you offer or log",
      "no parameters",
      "at most 6",
      "newest first",
      "in_progress",
      "created label",
      "morecount",
      "do not use it for theatre tickets",
      "get_my_tickets",
      "create_support_ticket",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    expect(text).not.toMatch(/\b20\d{2}\b/);
  });

  it("G3: the output is strict: no id, summary, original text or instant, at most 6", () => {
    const { output } = setup().tool;
    const item = {
      subject: "Umbrella",
      category: "other",
      status: "open",
      createdLabel: "Today",
    };
    const value = { supportTickets: [item], moreCount: 0 };
    expect(output.safeParse(value).success).toBe(true);
    for (const extra of [
      { id: USER },
      { summaryEn: "Text" },
      { originalText: "Text" },
      { createdAt: NOW.toISOString() },
    ]) {
      expect(
        output.safeParse({ ...value, supportTickets: [{ ...item, ...extra }] })
          .success,
      ).toBe(false);
    }
    expect(
      output.safeParse({ ...value, supportTickets: Array(6).fill(item) })
        .success,
    ).toBe(true);
    expect(
      output.safeParse({ ...value, supportTickets: Array(7).fill(item) })
        .success,
    ).toBe(false);
  });
});

describe("get_my_support_tickets run", () => {
  it("G4: asks for the session user, the turn's conversation, now and 6", async () => {
    const { data, tool } = setup();
    await tool.run({}, ctx());
    expect(data.listMine).toHaveBeenCalledOnce();
    expect(data.listMine).toHaveBeenCalledWith({
      conversationId: TURN.conversationId,
      userId: USER,
      now: NOW,
      limit: 6,
    });
  });

  it("G5: returns subject, category, status and a label in the data's order, nothing extra", async () => {
    const withExtras = { ...REFUND, id: USER, summaryEn: "Secret summary" };
    const { tool } = setup(async () => ({
      supportTickets: [UMBRELLA, withExtras],
      total: 2,
    }));
    const output = await tool.run({}, ctx());
    expect(output).toEqual({
      supportTickets: [
        {
          subject: "Umbrella left behind",
          category: "lost_property",
          status: "resolved",
          createdLabel: "Today",
        },
        {
          subject: "Refund for a returned ticket",
          category: "tickets",
          status: "open",
          createdLabel: "Yesterday",
        },
      ],
      moreCount: 0,
    });
    expect(tool.output.safeParse(output).success).toBe(true);
  });

  it("G6: moreCount is the number beyond those returned", async () => {
    const { tool } = setup(async () => ({
      supportTickets: Array(6).fill(REFUND),
      total: 9,
    }));
    const output = (await tool.run({}, ctx())) as {
      supportTickets: unknown[];
      moreCount: number;
    };
    expect(output.supportTickets).toHaveLength(6);
    expect(output.moreCount).toBe(3);
  });

  it("G7: none gives an empty list", async () => {
    const { data, tool } = setup(async () => ({
      supportTickets: [],
      total: 0,
    }));
    expect(await tool.run({}, ctx())).toEqual({
      supportTickets: [],
      moreCount: 0,
    });
    expect(data.listMine).toHaveBeenCalledOnce();
  });

  it("G8: a conversation that is not found is a model-safe error", async () => {
    const { tool } = setup(async () => null);
    await expect(tool.run({}, ctx())).rejects.toBeInstanceOf(ToolResultError);
  });

  it("G9: fails without the turn's data and never reaches the data layer", async () => {
    const { data, tool } = setup();
    await expect(tool.run({}, { ...ctx(), turn: undefined })).rejects.toThrow();
    expect(data.listMine).not.toHaveBeenCalled();
  });

  it("G10: has no cards and no fallback text", () => {
    const { tool } = setup();
    expect(tool.cards).toBeUndefined();
    expect(tool.fallbackAfterSuccess).toBeUndefined();
  });
});

// Decision log "Bot mistakes of the eval baseline" (1).
describe("get_my_support_tickets description: no answer", () => {
  it("G2b: does not suggest that the staff will answer", () => {
    const [definition] = toToolDefinitions([setup().tool]);
    const text = (definition.description ?? "").toLowerCase();
    expect(text).toContain("does not show what the staff wrote");
    expect(text).not.toContain("when they will answer");
  });
});
