import { describe, expect, it, vi } from "vitest";
import {
  createFaqTools,
  FAQ_TOP_K,
  sanitizeFaqQuery,
  SearchFaqOutput,
  type FaqData,
  type FaqHit,
} from "./faq";
import {
  toToolDefinitions,
  type AnyAgentTool,
  type ToolContext,
} from "./registry";

// US-11a AC5 (SPEC §6.1, §6.2, §6.4 rule 3, §7.3; Decision log "US-7a
// details" for forModel; plan D5, D6, Q6): search_faq on an in-memory data
// fake. The SQL side is covered in src/server/faq.db.test.ts.

const USER = "0193a0b2-0000-7000-8000-000000000001";
const NOW = new Date("2027-03-26T10:00:00Z");
const HASH = "a".repeat(64);

const RETURNS: FaqHit = {
  id: "tickets/returning-a-ticket#0",
  sectionPath: ["Tickets", "Returning a ticket"],
  text: "You can return a ticket up to **48 hours before the performance starts**.",
  source: "kb/tickets.md",
  contentHash: HASH,
};
const CLOAKROOM: FaqHit = {
  id: "visiting/cloakroom#0",
  sectionPath: ["Visiting the theatre", "Cloakroom"],
  text: "The cloakroom is in the foyer.",
  source: "kb/visiting.md",
  contentHash: "b".repeat(64),
};

function fakeData(hits: FaqHit[] = [RETURNS, CLOAKROOM]) {
  return { search: vi.fn<FaqData["search"]>(async () => hits) };
}

function toolOf(data: FaqData): AnyAgentTool {
  const tool = createFaqTools(data).find((t) => t.name === "search_faq");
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

describe("search_faq input", () => {
  const tool = toolOf(fakeData());

  it("F1: accepts a query of 1 to 300 characters, trimmed", () => {
    expect(tool.input.parse({ query: "  Can I return a ticket?  " })).toEqual({
      query: "Can I return a ticket?",
    });
    expect(tool.input.safeParse({ query: "a" }).success).toBe(true);
    expect(tool.input.safeParse({ query: "a".repeat(300) }).success).toBe(true);
  });

  it.each([
    ["an empty query", { query: "" }],
    ["a whitespace-only query", { query: "   " }],
    ["a query over 300 characters", { query: "a".repeat(301) }],
    ["a missing query", {}],
    ["a query that is not a string", { query: 42 }],
    ["an extra key", { query: "cloakroom", limit: 10 }],
    ["an extra user_id", { query: "cloakroom", user_id: USER }],
  ])("F2: rejects %s", (_label, raw) => {
    expect(tool.input.safeParse(raw).success).toBe(false);
  });
});

describe("search_faq definition", () => {
  const tool = toolOf(fakeData());
  const [definition] = toToolDefinitions([tool]);

  it("F3: is strict with one required string parameter", () => {
    expect(definition.name).toBe("search_faq");
    expect(definition.strict).toBe(true);
    const schema = definition.input_schema as Record<string, unknown> & {
      properties: Record<string, Record<string, unknown>>;
      required?: string[];
    };
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties).toEqual({ query: { type: "string" } });
    expect(schema.required).toEqual(["query"]);
  });

  it("F4: says what, when and when not (SPEC §6.2), and asks for a self-contained English query (§6.4 rule 3)", () => {
    const text = definition.description?.toLowerCase() ?? "";
    expect(text).toContain("house rules");
    for (const topic of [
      "returns",
      "late arrival",
      "cloakroom",
      "parking",
      "dress code",
      "age limits",
      "accessibility",
    ]) {
      expect(text, topic).toContain(topic);
    }
    expect(text).toMatch(
      /do not use it for[^.]*playbill[^.]*tickets[^.]*seats[^.]*availability[^.]*prices/,
    );
    for (const other of [
      "search_events",
      "get_my_tickets",
      "get_seat_info",
      "get_availability",
    ]) {
      expect(text, other).toContain(other);
    }
    expect(text).toMatch(/self-contained[^.]*english/);
    expect(text).toMatch(/whatever language/);
    expect(text).toMatch(/empty result[^.]*do not cover/);
  });
});

describe("search_faq run", () => {
  it("F5: searches the sanitised query for the top 4 hits", async () => {
    const data = fakeData();
    const context = ctx();
    await toolOf(data).run(
      { query: "Can I return a ticket? (R&B night / late)" },
      context,
    );
    expect(FAQ_TOP_K).toBe(4);
    expect(data.search).toHaveBeenCalledTimes(1);
    expect(data.search).toHaveBeenCalledWith(
      "Can I return a ticket R B night late",
      FAQ_TOP_K,
      context.signal,
    );
    expect(data.search.mock.calls[0][2]).toBe(context.signal);
  });

  it("F6: returns the hits in order", async () => {
    const output = await call(toolOf(fakeData()), { query: "returns" });
    expect(output).toEqual({ results: [RETURNS, CLOAKROOM] });
  });

  it("F7: an empty result is valid output, not an error", async () => {
    const output = await call(toolOf(fakeData([])), {
      query: "What is the capital of France?",
    });
    expect(output).toEqual({ results: [] });
  });

  it("F8: a query with nothing left after sanitising gives an empty result without a search", async () => {
    const data = fakeData();
    const output = await call(toolOf(data), { query: "?!&/" });
    expect(output).toEqual({ results: [] });
    expect(data.search).not.toHaveBeenCalled();
  });
});

describe("search_faq output and model view", () => {
  const tool = toolOf(fakeData());

  it.each([
    ["an empty id", { ...RETURNS, id: "" }],
    ["an empty section path", { ...RETURNS, sectionPath: [] }],
    ["empty text", { ...RETURNS, text: "" }],
    ["a bad hash", { ...RETURNS, contentHash: "xyz" }],
    ["an extra field", { ...RETURNS, rank: 0.3 }],
  ])("F9: rejects a hit with %s", (_label, hit) => {
    expect(tool.output.safeParse({ results: [hit] }).success).toBe(false);
    expect(SearchFaqOutput.safeParse({ results: [hit] }).success).toBe(false);
  });

  it("F10: rejects more than 4 hits", () => {
    const five = Array.from({ length: 5 }, (_, i) => ({
      ...RETURNS,
      id: `tickets/returning-a-ticket#${i}`,
    }));
    expect(tool.output.safeParse({ results: five }).success).toBe(false);
  });

  it("F11: the model sees only each hit's id, section path and text", () => {
    expect(tool.forModel).toBeDefined();
    const output = tool.output.parse({ results: [RETURNS, CLOAKROOM] });
    const view = tool.forModel!.schema.parse(tool.forModel!.view(output));
    expect(view).toEqual({
      results: [
        {
          id: RETURNS.id,
          sectionPath: "Tickets > Returning a ticket",
          text: RETURNS.text,
        },
        {
          id: CLOAKROOM.id,
          sectionPath: "Visiting the theatre > Cloakroom",
          text: CLOAKROOM.text,
        },
      ],
    });
  });

  it("F12: the model view schema refuses source, hash or rank", () => {
    expect(tool.forModel).toBeDefined();
    const hit = {
      id: RETURNS.id,
      sectionPath: "Tickets > Returning a ticket",
      text: RETURNS.text,
    };
    for (const extra of [
      { source: RETURNS.source },
      { contentHash: HASH },
      { rank: 0.3 },
    ]) {
      expect(
        tool.forModel!.schema.safeParse({ results: [{ ...hit, ...extra }] })
          .success,
      ).toBe(false);
    }
    expect(tool.forModel!.schema.safeParse({ results: [] }).success).toBe(true);
  });

  it("F13: adds no cards", () => {
    expect(tool.cards).toBeUndefined();
  });
});

describe("sanitizeFaqQuery", () => {
  it.each([
    ["Can I return a ticket?", "Can I return a ticket"],
    ["step-free access", "step-free access"],
    ["Children's tickets", "Children's tickets"],
    ["a.com/x?y=1&z=2", "a com x y 1 z 2"],
    ["  spaced   out  ", "spaced out"],
    ["Où est le vestiaire ?", "Où est le vestiaire"],
    ["?!&/", ""],
  ])("F14: %j becomes %j", (raw, expected) => {
    expect(sanitizeFaqQuery(raw)).toBe(expected);
  });
});

// US-11b AC3 (plan Q4, F1): the citations hook gives what a reply may cite,
// from the full output: the same " > " path the model sees and the verbatim
// chunk text. The model view does not change.
describe("search_faq citations (US-11b)", () => {
  const tool = toolOf(fakeData());

  it("F15: one citation per hit, with the joined path and the verbatim text", async () => {
    const output = await call(tool, { query: "returns" });
    expect(tool.citations).toBeDefined();
    expect(tool.citations?.(output)).toEqual([
      {
        chunkId: RETURNS.id,
        sectionPath: "Tickets > Returning a ticket",
        quote: RETURNS.text,
      },
      {
        chunkId: CLOAKROOM.id,
        sectionPath: "Visiting the theatre > Cloakroom",
        quote: CLOAKROOM.text,
      },
    ]);
    const view = tool.forModel!.view(output) as {
      results: Array<{ id: string; sectionPath: string; text: string }>;
    };
    expect(
      tool.citations?.(output).map((c) => [c.chunkId, c.sectionPath, c.quote]),
    ).toEqual(view.results.map((r) => [r.id, r.sectionPath, r.text]));
  });

  it("F15: no hits give no citations", async () => {
    const empty = toolOf(fakeData([]));
    const output = await call(empty, { query: "bar" });
    expect(empty.citations?.(output)).toEqual([]);
  });

  it("F15: the model view is unchanged", async () => {
    const output = await call(tool, { query: "returns" });
    expect(tool.forModel!.view(output)).toEqual({
      results: [
        {
          id: RETURNS.id,
          sectionPath: "Tickets > Returning a ticket",
          text: RETURNS.text,
        },
        {
          id: CLOAKROOM.id,
          sectionPath: "Visiting the theatre > Cloakroom",
          text: CLOAKROOM.text,
        },
      ],
    });
  });
});

// Decision log "Bot mistakes of the eval baseline" (5) (SPEC §6.4 item 2):
// the fixed note the core appends after the results when there are citable
// chunks. Key phrases only.
describe("search_faq result note", () => {
  const tool = toolOf(fakeData());
  const note = (tool.resultNote ?? "").toLowerCase();

  it("FN1: declares the note: the disclaimer once, in the reply language, on a non-English reply that relies on the results", () => {
    expect(tool.resultNote).toBeDefined();
    expect(note).toMatch(
      /in a language other than english and relies on these results, end it with the disclaimer[^.]*written in the reply language, unless one of your earlier replies in this conversation already has it, in any language/,
    );
    expect(note).not.toMatch(/[0-9]/);
  });

  it("FN2: none in an English reply or in one that says the rules do not cover the question", () => {
    expect(note).toMatch(
      /no disclaimer in an english reply or in a reply that says the house rules do not cover the question/,
    );
  });

  it("FN3: does not repeat the English wording of the disclaimer", () => {
    expect(tool.resultNote).toBeDefined();
    for (const words of [
      "officially supported",
      "imprecise",
      "english source",
      "important conditions",
    ]) {
      expect(note, words).not.toContain(words);
    }
  });

  // Decision log "Bot mistakes: first runs after the fix" (3).
  it("FN4: never in English in a reply in another language", () => {
    expect(note).toContain(
      "never write the disclaimer in english in a reply in another language.",
    );
  });
});
