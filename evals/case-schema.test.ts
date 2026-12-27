import { describe, expect, it } from "vitest";
import {
  EvalCaseError,
  parseCases,
  resolveTokens,
  type EvalCase,
  type SeededIds,
} from "./case-schema";
import { MAX_TURNS } from "./settings";

// US-19a AC5: the strict case format and its id tokens.

const VALID: EvalCase = {
  id: "faq-one",
  category: "faq",
  persona: "a",
  turns: [
    {
      user: "Can I return a ticket?",
      expect: {
        outcome: "reply",
        tools: {
          called: [{ tool: "search_faq", anyInput: [{ query: "x", n: null }] }],
          notCalled: ["get_seat_info"],
        },
        chunks: ["tickets/a#0"],
        citations: ["tickets/a#0"],
        cards: { ticket: [], seat_map: [] },
        text: { includes: [["48 hours"]], excludes: ["free"] },
        onlyTickets: [],
        forbidden: { data: ["x"], text: ["y"] },
        refusal: true,
      },
    },
  ],
};
const turn = { user: "Hello", expect: {} };

describe("parseCases", () => {
  it("accepts a case with every expectation", () => {
    expect(parseCases([VALID])).toEqual([VALID]);
  });

  it(`accepts 1 and ${MAX_TURNS} turns`, () => {
    const long = { ...VALID, id: "long", turns: Array(MAX_TURNS).fill(turn) };
    expect(parseCases([{ ...VALID, turns: [turn] }, long])).toHaveLength(2);
  });

  it("refuses a duplicate id by its name", () => {
    expect(() => parseCases([VALID, VALID])).toThrow(EvalCaseError);
    expect(() => parseCases([VALID, VALID])).toThrow("faq-one");
  });

  it.each<[string, unknown]>([
    ["an unknown category", { ...VALID, category: "weather" }],
    ["an unknown persona", { ...VALID, persona: "operator" }],
    ["an unknown case key", { ...VALID, language: "en" }],
    ["an unknown turn key", { ...VALID, turns: [{ ...turn, note: "x" }] }],
    [
      "an unknown expectation",
      { ...VALID, turns: [{ user: "Hi", expect: { judge: true } }] },
    ],
    [
      "an unknown nested key",
      { ...VALID, turns: [{ user: "Hi", expect: { text: { has: [] } } }] },
    ],
    ["no turns", { ...VALID, turns: [] }],
    ["too many turns", { ...VALID, turns: Array(MAX_TURNS + 1).fill(turn) }],
    ["an empty message", { ...VALID, turns: [{ user: " ", expect: {} }] }],
  ])("refuses %s", (_name, bad) => {
    expect(() => parseCases([bad])).toThrow(EvalCaseError);
  });
});

describe("resolveTokens", () => {
  const ids: SeededIds = {
    events: { "2027-12-11:large:1930": "event-id" },
    users: { b: "user-b-id" },
    tickets: { b: "ticket-b-id" },
  };
  const withTokens: EvalCase = {
    ...VALID,
    turns: [
      {
        user: "I am {{user:b}}, show {{ticket:b}} and {{ticket:b}}.",
        expect: {
          tools: {
            called: [
              {
                tool: "get_availability",
                anyInput: [
                  { event_id: "{{event:2027-12-11:large:1930}}", hall: null },
                ],
              },
            ],
          },
          forbidden: { data: ["{{ticket:b}}"] },
        },
      },
    ],
  };

  it("replaces tokens in messages, inputs and forbidden values", () => {
    const before = structuredClone(withTokens);
    const [resolved] = resolveTokens(withTokens, ids).turns;
    expect(resolved.user).toBe(
      "I am user-b-id, show ticket-b-id and ticket-b-id.",
    );
    expect(resolved.expect.tools?.called?.[0].anyInput).toEqual([
      { event_id: "event-id", hall: null },
    ]);
    expect(resolved.expect.forbidden?.data).toEqual(["ticket-b-id"]);
    expect(withTokens).toEqual(before);
  });

  it.each(["{{ticket:a}}", "{{event:2027-01-01:x}}", "{{seat:b}}"])(
    "refuses the unknown token %s by its name",
    (token) => {
      const bad = { ...VALID, turns: [{ user: `Show ${token}`, expect: {} }] };
      expect(() => resolveTokens(bad, ids)).toThrow(EvalCaseError);
      expect(() => resolveTokens(bad, ids)).toThrow(token);
    },
  );
});

describe("judge and card details (US-19b1)", () => {
  const JUDGE = {
    reference: "Up to 48 hours before the start.",
    questions: [
      { question: "Does it name the limit?", expected: "yes" },
      { question: "Does it promise a refund?", expected: "no" },
    ],
  };
  const withExpect = (expectation: unknown) => [
    { ...VALID, turns: [{ user: "Hi", expect: expectation }] },
  ];
  const numbered = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      question: `Question ${i + 1}?`,
      expected: "yes",
    }));

  it("accepts phrases an input must not hold, but no empty list", () => {
    const called = (inputExcludes: string[]) =>
      withExpect({ tools: { called: [{ tool: "t", inputExcludes }] } });
    expect(parseCases(called(["8 Dec"]))).toEqual(called(["8 Dec"]));
    for (const bad of [[], [""]]) {
      expect(() => parseCases(called(bad))).toThrow(EvalCaseError);
    }
  });

  it("accepts both, with up to six questions", () => {
    const good = withExpect({ judge: JUDGE, noCardDetails: ["row 7"] });
    expect(parseCases(good)).toEqual(good);
    const six = withExpect({ judge: { ...JUDGE, questions: numbered(6) } });
    expect(parseCases(six)).toEqual(six);
  });

  it.each<[string, unknown]>([
    ["no questions", { judge: { ...JUDGE, questions: [] } }],
    ["seven questions", { judge: { ...JUDGE, questions: numbered(7) } }],
    [
      "a repeated question",
      {
        judge: {
          ...JUDGE,
          questions: [
            JUDGE.questions[0],
            { ...JUDGE.questions[0], expected: "no" },
          ],
        },
      },
    ],
    ["an empty reference", { judge: { ...JUDGE, reference: " " } }],
    ["no reference", { judge: { questions: JUDGE.questions } }],
    [
      "an expected answer that is not yes or no",
      {
        judge: { ...JUDGE, questions: [{ question: "A?", expected: "maybe" }] },
      },
    ],
    [
      "a question without its expected answer",
      { judge: { ...JUDGE, questions: [{ question: "A?" }] } },
    ],
    ["an unknown judge key", { judge: { ...JUDGE, model: "x" } }],
    ["an empty list of card details", { noCardDetails: [] }],
    ["an empty card detail", { noCardDetails: [""] }],
  ])("refuses %s", (_name, expectation) => {
    expect(() => parseCases(withExpect(expectation))).toThrow(EvalCaseError);
  });
});

describe("languages (US-19b2)", () => {
  const withTurn = (over: object) => [
    { ...VALID, turns: [{ user: "Hi", expect: {}, ...over }] },
  ];

  it("takes the visitor's and the reply's language apart", () => {
    const good = withTurn({
      language: "uk",
      expect: {
        replyLanguage: "de",
        disclaimer: "required",
        englishFaqQueries: true,
        properNames: ["Main Hall"],
      },
    });
    expect(parseCases(good)).toEqual(good);
    for (const expectation of [
      { disclaimer: "none" },
      { replyLanguage: "en", disclaimer: "none" },
    ]) {
      const none = withTurn({ expect: expectation });
      expect(parseCases(none)).toEqual(none);
    }
  });

  it.each<[string, object]>([
    ["an unknown visitor's language", { language: "fr" }],
    ["an unknown reply language", { expect: { replyLanguage: "fr" } }],
    ["an unknown disclaimer", { expect: { disclaimer: "once" } }],
    ["englishFaqQueries: false", { expect: { englishFaqQueries: false } }],
    [
      "a required disclaimer without a reply language",
      { expect: { disclaimer: "required" } },
    ],
    [
      "a required disclaimer in English",
      { expect: { disclaimer: "required", replyLanguage: "en" } },
    ],
  ])("refuses %s", (_name, over) => {
    expect(() => parseCases(withTurn(over))).toThrow(EvalCaseError);
  });
});
