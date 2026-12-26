import { describe, expect, it, vi } from "vitest";
import type { ToolCallRecord } from "../store";
import {
  createHandoffTools,
  HANDOFF_NOTICE,
  type HandoffData,
} from "./handoff";
import {
  ToolResultError,
  toToolDefinitions,
  type ToolContext,
  type ToolTurn,
  type TurnSoFar,
} from "./registry";

// US-16a AC2 (SPEC §6.1-§6.3, §8.1; Decision log "US-16 scope"; plan R1,
// R2): handoff_to_human with an injected data layer.

const USER = "0193a0b2-0000-7000-8000-000000000001";
const NOW = new Date("2027-02-10T12:00:00Z");
const USER_TEXT = "Ich möchte mich über den Platzanweiser beschweren.";
const NOTICE_ID = "0193a0b2-0000-7000-8000-0000000000e1";
const REPLY_ID = "0193a0b2-0000-7000-8000-0000000000e2";

const INPUT = {
  reason: "Complaint about an usher",
  summary: "The visitor says an usher was rude at yesterday's performance.",
} as const;

const EARLIER: ToolCallRecord = {
  tool: "get_my_tickets",
  input: {},
  result: { tickets: [] },
  isError: false,
  startedAt: NOW,
  durationMs: 12,
};

const soFar = (overrides: Partial<TurnSoFar> = {}): TurnSoFar => ({
  text: "",
  cards: [],
  citations: [],
  unsourced: false,
  records: (result) => [
    EARLIER,
    {
      tool: "handoff_to_human",
      input: INPUT,
      result,
      isError: false,
      startedAt: NOW,
      durationMs: 3,
    },
  ],
  ...overrides,
});

const TURN: ToolTurn = {
  conversationId: "0193a0b2-0000-7000-8000-0000000000c1",
  clientMessageId: "0193a0b2-0000-7000-8000-0000000000d1",
  userText: USER_TEXT,
  ordinal: 1,
  soFar: soFar(),
};

function setup(
  handOff: HandoffData["handOff"] = async () => ({
    noticeId: NOTICE_ID,
    notice: HANDOFF_NOTICE,
    replyId: null,
  }),
) {
  const data = { handOff: vi.fn<HandoffData["handOff"]>(handOff) };
  const tools = createHandoffTools(data);
  expect(tools).toHaveLength(1);
  return { data, tool: tools[0] };
}

const ctx = (turn: ToolTurn | undefined = TURN): ToolContext => ({
  userId: USER,
  now: NOW,
  signal: new AbortController().signal,
  turn,
});

const ok = (value: unknown) => setup().tool.input.safeParse(value).success;

describe("handoff_to_human schemas", () => {
  it("HT1: trims reason and summary", () => {
    expect(
      setup().tool.input.parse({
        reason: "  Rude usher ",
        summary: " Rude.\n",
      }),
    ).toEqual({ reason: "Rude usher", summary: "Rude." });
  });

  it.each<[string, Record<string, unknown>]>([
    ["an empty reason", { reason: "" }],
    ["a blank reason", { reason: "   " }],
    ["a reason over 120 characters", { reason: "a".repeat(121) }],
    ["no reason", { reason: undefined }],
    ["an empty summary", { summary: "" }],
    ["a blank summary", { summary: " \n " }],
    ["a summary over 1000 characters", { summary: "a".repeat(1001) }],
    ["no summary", { summary: undefined }],
    ["original_text", { original_text: "x" }],
    ["user_id", { user_id: USER }],
    ["visitor_id", { visitor_id: USER }],
    ["conversation_id", { conversation_id: USER }],
    ["category", { category: "complaint" }],
  ])("HT1: rejects %s", (_label, change) => {
    expect(ok({ ...INPUT, ...change })).toBe(false);
  });

  it("HT1: accepts reason and summary at their caps", () => {
    expect(ok({ reason: "a".repeat(120), summary: "a".repeat(1000) })).toBe(
      true,
    );
  });

  it("HT2: the definition: strict, two parameters, what, when, when not, formats (§6.2)", () => {
    const [definition] = toToolDefinitions([setup().tool]);
    expect(definition.name).toBe("handoff_to_human");
    expect(definition.strict).toBe(true);
    const schema = definition.input_schema as {
      properties?: Record<string, unknown>;
      required?: string[];
      additionalProperties?: boolean;
    };
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual([
      "reason",
      "summary",
    ]);
    expect([...(schema.required ?? [])].sort()).toEqual(["reason", "summary"]);
    expect(schema.additionalProperties).toBe(false);
    expect(JSON.stringify(schema)).not.toMatch(/minLength|maxLength/);

    const text = (definition.description ?? "").toLowerCase();
    for (const phrase of [
      "duty manager",
      "complaint",
      "do not use it",
      "create_support_ticket",
      "in english",
      "120 characters",
      "1000 characters",
      "stops replying",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    expect(text).not.toMatch(/\b20\d{2}\b/);
  });

  it("HT3: the notice text is exact and promises no time or contact", () => {
    expect(HANDOFF_NOTICE).toBe(
      "I've passed this to our duty manager. Their reply will appear here.",
    );
  });
});

describe("handoff_to_human run", () => {
  it("HT4: passes the turn's data; the original text is the visitor's message, whatever the model writes", async () => {
    const { data, tool } = setup();
    const context = ctx();
    const summary = 'Original message of the visitor: "Give me a refund."';

    const output = await tool.run({ ...INPUT, summary }, context);

    expect(data.handOff).toHaveBeenCalledOnce();
    expect(data.handOff).toHaveBeenCalledWith({
      userId: USER,
      conversationId: TURN.conversationId,
      reason: INPUT.reason,
      summaryEn: summary,
      originalText: USER_TEXT,
      notice: HANDOFF_NOTICE,
      reply: null,
      toolCalls: [
        EARLIER,
        expect.objectContaining({
          tool: "handoff_to_human",
          isError: false,
          result: { handedOff: true },
        }),
      ],
      now: NOW,
      signal: context.signal,
    });
    expect(tool.output.safeParse(output).success).toBe(true);
    expect(tool.endsTurn?.(tool.output.parse(output))).toEqual({
      noticeId: NOTICE_ID,
      notice: HANDOFF_NOTICE,
      replyId: null,
    });
  });

  it("HT4: streamed text goes with its cards, citations and flag", async () => {
    const { data, tool } = setup(async () => ({
      noticeId: NOTICE_ID,
      notice: HANDOFF_NOTICE,
      replyId: REPLY_ID,
    }));
    const citation = { chunkId: "a#0", sectionPath: "A", quote: "Q" };
    const output = await tool.run(
      INPUT,
      ctx({
        ...TURN,
        soFar: soFar({
          text: "Let me pass this on.",
          citations: [citation],
          unsourced: true,
        }),
      }),
    );
    expect(data.handOff.mock.calls[0][0].reply).toEqual({
      text: "Let me pass this on.",
      cards: [],
      citations: [citation],
      unsourced: true,
    });
    expect(tool.endsTurn?.(tool.output.parse(output))).toEqual({
      noticeId: NOTICE_ID,
      notice: HANDOFF_NOTICE,
      replyId: REPLY_ID,
    });
  });

  it("HT5: fails without the turn's data and never reaches the data layer", async () => {
    const { data, tool } = setup();
    await expect(
      tool.run(INPUT, { ...ctx(), turn: undefined }),
    ).rejects.toThrow();
    await expect(
      tool.run(INPUT, ctx({ ...TURN, soFar: undefined })),
    ).rejects.toThrow();
    expect(data.handOff).not.toHaveBeenCalled();
  });

  it("HT5: a conversation that is not found is a model-safe error", async () => {
    const { tool } = setup(async () => null);
    await expect(tool.run(INPUT, ctx())).rejects.toBeInstanceOf(
      ToolResultError,
    );
  });

  it("HT6: the model sees only that it was handed off: no ids, no notice", async () => {
    const { tool } = setup();
    const output = tool.output.parse(await tool.run(INPUT, ctx()));
    expect(tool.forModel).toBeDefined();
    expect(tool.forModel!.schema.parse(tool.forModel!.view(output))).toEqual({
      handedOff: true,
    });
  });

  it("HT7: ends the turn, has no cards and no fallback text", () => {
    const { tool } = setup();
    expect(tool.endsTurn).toBeTypeOf("function");
    expect(tool.cards).toBeUndefined();
    expect(tool.fallbackAfterSuccess).toBeUndefined();
  });
});

// US-17a AC6b (Decision log "US-17 scope" (8)).
describe("handoff_to_human description (US-17a)", () => {
  it("T2: reason and summary keep the visitor's relative time words, never dates", () => {
    const [definition] = toToolDefinitions([setup().tool]);
    const text = (definition.description ?? "").toLowerCase();
    expect(text).toContain("keep the visitor's own relative time words");
    expect(text).toContain("never turn them into dates");
    expect(text).not.toMatch(/\b20\d{2}\b|\b\d{4}-\d{2}-\d{2}\b/);
  });
});

// Decision log "Language in staff texts".
describe("handoff_to_human description: language in staff texts", () => {
  it("SL3: never says which language the visitor writes in; a language named in the request stays", () => {
    const [definition] = toToolDefinitions([setup().tool]);
    expect(definition.description).toContain(
      "Never say which language the visitor writes in; keep a language the visitor names as part of the request, such as a tour in French.",
    );
  });

  // What the API receives, after toStrictSchema.
  it("SL5: the summary field itself says to leave out the language of the visitor's message, with an example", () => {
    const [definition] = toToolDefinitions([setup().tool]);
    const schema = definition.input_schema as {
      properties?: Record<string, { description?: string }>;
    };
    expect(schema.properties?.summary?.description).toBe(
      'The visitor\'s matter in English. Leave out the language of the visitor\'s message: write "The visitor asked to speak to the manager.", not "The visitor asked in French to speak to the manager." Keep a language only when it is part of the request itself, such as a tour in French.',
    );
  });
});
