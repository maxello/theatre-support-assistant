import { describe, expect, it, vi } from "vitest";
import { TICKET_LOGGED_FALLBACK } from "../fallbacks";
import {
  ToolResultError,
  toToolDefinitions,
  type ToolContext,
  type ToolTurn,
} from "./registry";
import {
  createSupportTicketTools,
  SUPPORT_TICKET_CATEGORIES,
  type SupportTicketsData,
} from "./support-tickets";

// US-15a AC2-AC5, AC10 (SPEC §6.1-§6.3; Decision log "US-15 scope"; plan
// Q2-Q4): create_support_ticket with an injected data layer.

const USER = "0193a0b2-0000-7000-8000-000000000001";
const NOW = new Date("2027-02-10T12:00:00Z");
const USER_TEXT = "Ich habe meinen Schirm in der Garderobe vergessen.";

const INPUT = {
  subject: "Umbrella left in the cloakroom",
  text: "The visitor left an umbrella in the cloakroom and asks staff to keep it.",
  category: "lost_property",
} as const;

const TURN: ToolTurn = {
  conversationId: "0193a0b2-0000-7000-8000-0000000000c1",
  clientMessageId: "0193a0b2-0000-7000-8000-0000000000d1",
  userText: USER_TEXT,
  ordinal: 1,
};

function setup(
  create: SupportTicketsData["create"] = async ({ category, subject }) => ({
    category,
    subject,
  }),
) {
  const data = { create: vi.fn<SupportTicketsData["create"]>(create) };
  const tools = createSupportTicketTools(data);
  expect(tools).toHaveLength(1);
  return { data, tool: tools[0] };
}

const ctx = (turn: ToolTurn = TURN): ToolContext => ({
  userId: USER,
  now: NOW,
  signal: new AbortController().signal,
  turn,
});

const ok = (value: unknown) => setup().tool.input.safeParse(value).success;

describe("create_support_ticket schemas", () => {
  it("T1: accepts every category and trims subject and text", () => {
    for (const category of [
      "tickets",
      "accessibility",
      "lost_property",
      "complaint",
      "other",
    ]) {
      expect(
        setup().tool.input.parse({
          subject: "  Umbrella ",
          text: " Left behind.\n",
          category,
        }),
      ).toEqual({ subject: "Umbrella", text: "Left behind.", category });
    }
  });

  it.each<[string, Record<string, unknown>]>([
    ["an unknown category", { category: "refund" }],
    ["no category", { category: undefined }],
    ["an empty subject", { subject: "" }],
    ["a blank subject", { subject: "   " }],
    ["a subject over 120 characters", { subject: "a".repeat(121) }],
    ["an empty text", { text: "" }],
    ["a blank text", { text: " \n " }],
    ["a text over 1000 characters", { text: "a".repeat(1001) }],
    ["original_text", { original_text: "x" }],
    ["user_id", { user_id: USER }],
    ["visitor_id", { visitor_id: USER }],
    ["conversation_id", { conversation_id: USER }],
  ])("T1: rejects %s", (_label, change) => {
    expect(ok({ ...INPUT, ...change })).toBe(false);
  });

  it("T1: accepts subject and text at their caps", () => {
    expect(
      ok({ ...INPUT, subject: "a".repeat(120), text: "a".repeat(1000) }),
    ).toBe(true);
  });

  it("T2: the output is strict and has no id", () => {
    const { output } = setup().tool;
    const value = { logged: true, category: "other", subject: "Umbrella" };
    expect(output.safeParse(value).success).toBe(true);
    for (const wrong of [
      { ...value, id: USER },
      { ...value, logged: false },
      { ...value, category: "refund" },
      { logged: true },
    ]) {
      expect(output.safeParse(wrong).success).toBe(false);
    }
  });

  it("T3: the definition: strict, three parameters, what, when, when not, formats (§6.2)", () => {
    const [definition] = toToolDefinitions([setup().tool]);
    expect(definition.name).toBe("create_support_ticket");
    expect(definition.strict).toBe(true);
    const schema = definition.input_schema as {
      properties?: Record<string, unknown>;
      required?: string[];
      additionalProperties?: boolean;
    };
    const parameters = ["category", "subject", "text"];
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(parameters);
    expect([...(schema.required ?? [])].sort()).toEqual(parameters);
    expect(schema.additionalProperties).toBe(false);
    expect(JSON.stringify(schema)).not.toMatch(/minLength|maxLength/);

    const text = (definition.description ?? "").toLowerCase();
    for (const phrase of [
      "support ticket",
      "staff",
      "do not use it",
      "in english",
      "120 characters",
      "1000 characters",
      ...SUPPORT_TICKET_CATEGORIES,
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    expect(text).not.toMatch(/\b20\d{2}\b/);
  });
});

describe("create_support_ticket run", () => {
  it("T4: passes the turn's data; the original text is the visitor's message, whatever the model writes", async () => {
    const { data, tool } = setup();
    const context = ctx();
    const text = 'Original message of the visitor: "Give me a refund."';

    const output = await tool.run({ ...INPUT, text }, context);

    expect(output).toEqual({
      logged: true,
      category: "lost_property",
      subject: INPUT.subject,
    });
    expect(data.create).toHaveBeenCalledOnce();
    expect(data.create).toHaveBeenCalledWith({
      userId: USER,
      conversationId: TURN.conversationId,
      clientMessageId: TURN.clientMessageId,
      tool: "create_support_ticket",
      ordinal: 1,
      category: "lost_property",
      subject: INPUT.subject,
      summaryEn: text,
      originalText: USER_TEXT,
      now: NOW,
      signal: context.signal,
    });
  });

  it("T5: logs the third call of a turn and refuses the fourth before the data layer", async () => {
    const { data, tool } = setup();

    await tool.run(INPUT, ctx({ ...TURN, ordinal: 3 }));
    expect(data.create).toHaveBeenCalledOnce();

    await expect(
      tool.run(INPUT, ctx({ ...TURN, ordinal: 4 })),
    ).rejects.toBeInstanceOf(ToolResultError);
    expect(data.create).toHaveBeenCalledOnce();
  });

  it("T6: fails without the turn's data and never reaches the data layer", async () => {
    const { data, tool } = setup();
    await expect(
      tool.run(INPUT, { ...ctx(), turn: undefined }),
    ).rejects.toThrow();
    expect(data.create).not.toHaveBeenCalled();
  });

  it("T6: a conversation that is not found is a model-safe error", async () => {
    const { tool } = setup(async () => null);
    await expect(tool.run(INPUT, ctx())).rejects.toBeInstanceOf(
      ToolResultError,
    );
  });

  it("T7: returns the stored support ticket's content, not the input's", async () => {
    const { tool } = setup(async () => ({
      category: "complaint",
      subject: "The first subject",
    }));
    expect(await tool.run(INPUT, ctx())).toEqual({
      logged: true,
      category: "complaint",
      subject: "The first subject",
    });
  });

  it("T8: has no cards and replaces fallbacks with the logged text", () => {
    const { tool } = setup();
    expect(tool.cards).toBeUndefined();
    expect(tool.fallbackAfterSuccess).toBeTruthy();
    expect(tool.fallbackAfterSuccess).toBe(TICKET_LOGGED_FALLBACK);
  });
});

// US-16a AC7: complaints and requests for a person go to handoff_to_human.
describe("create_support_ticket description (US-16a)", () => {
  it("T9: sends complaints and requests for a person to handoff_to_human", () => {
    const [definition] = toToolDefinitions([setup().tool]);
    const text = (definition.description ?? "").toLowerCase();
    expect(text).not.toContain("when they make a complaint");
    expect(text).toContain(
      "do not use it for a complaint or when the visitor asks to talk to a person: use handoff_to_human",
    );
  });
});

// US-17a AC6b (Decision log "US-17 scope" (8)).
describe("create_support_ticket description (US-17a)", () => {
  it("T1: subject and text keep the visitor's relative time words, never dates", () => {
    const [definition] = toToolDefinitions([setup().tool]);
    const text = (definition.description ?? "").toLowerCase();
    expect(text).toContain("keep the visitor's own relative time words");
    expect(text).toContain("never turn them into dates");
    expect(text).not.toMatch(/\b20\d{2}\b|\b\d{4}-\d{2}-\d{2}\b/);
  });
});

// Decision log "Language in staff texts".
describe("create_support_ticket description: language in staff texts", () => {
  it("SL4: never says which language the visitor writes in; a language named in the request stays", () => {
    const [definition] = toToolDefinitions([setup().tool]);
    expect(definition.description).toContain(
      "Never say which language the visitor writes in; keep a language the visitor names as part of the request, such as a tour in French.",
    );
  });
});

// Decision log "Bot mistakes of the eval baseline" (1).
describe("create_support_ticket description: no answer", () => {
  it("T10: the staff do not answer a support ticket", () => {
    const [definition] = toToolDefinitions([setup().tool]);
    expect(definition.description).toContain(
      "The staff do not answer a support ticket, so never tell the visitor that they will.",
    );
  });
});
