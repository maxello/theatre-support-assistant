import { describe, expect, it } from "vitest";
import type { CardEvent } from "@/agent/events";
import type { TurnExpectation } from "./case-schema";
import {
  checkTurn,
  type CheckKind,
  type RecordedToolCall,
  type RecordedTurn,
} from "./checks";

// US-19a AC6: every check passes and fails on a recorded turn, and a failure
// says what was expected and what was received.

const recorded = (over: Partial<RecordedTurn> = {}): RecordedTurn => ({
  user: "Hello",
  outcome: "reply",
  text: "Good evening.",
  notice: null,
  unsourced: false,
  toolCalls: [],
  cards: [],
  citations: [],
  ...over,
});
const call = (
  tool: string,
  input: unknown = {},
  result: unknown = {},
  isError = false,
): RecordedToolCall => ({ tool, input, result, isError });

// The verdicts of one kind, and the only result when there is one.
const verdicts = (
  kind: CheckKind,
  expectation: TurnExpectation,
  turn: RecordedTurn | null,
) =>
  checkTurn(expectation, turn)
    .filter((check) => check.kind === kind)
    .map((check) => check.passed);
const only = (
  kind: CheckKind,
  expectation: TurnExpectation,
  turn: RecordedTurn | null,
) => {
  const found = checkTurn(expectation, turn).filter((c) => c.kind === kind);
  expect(found).toHaveLength(1);
  return found[0];
};

const ID = "00000000-0000-4000-8000-000000000001";
const STARTS = "2027-12-10T19:30:00.000Z";
const eventCard = (title: string): CardEvent => ({
  kind: "event",
  data: {
    eventId: ID,
    title,
    genre: "drama",
    hall: { key: "large", name: "Main Hall" },
    description: "",
    startsAt: STARTS,
    priceFromPence: 1000,
  },
});
const ticketCard = (number: number): CardEvent => ({
  kind: "ticket",
  data: {
    ticketId: ID,
    status: "valid",
    event: {
      id: ID,
      title: "Orchard",
      startsAt: STARTS,
      genre: "drama",
      status: "scheduled",
    },
    hall: { key: "large", name: "Main Hall" },
    seat: {
      section: "stalls",
      row: 7,
      number,
      priceZone: "a",
      pricePence: 1000,
    },
    holderName: "Emma Carter",
  },
});
const eventRef = (title: string) => ({
  title,
  startsAt: STARTS,
  hall: "Main Hall",
});
const ticketRef = (number: number) => ({
  title: "Orchard",
  startsAt: STARTS,
  section: "stalls",
  row: 7,
  number,
  status: "valid" as const,
});

describe("outcome", () => {
  it("is a reply by default", () => {
    expect(only("outcome", {}, recorded()).passed).toBe(true);
    for (const outcome of [
      "fallback",
      "error",
      "handoff",
      "handed_off",
    ] as const) {
      expect(only("outcome", {}, recorded({ outcome }))).toMatchObject({
        passed: false,
        expected: expect.stringContaining("reply"),
        received: expect.stringContaining(outcome),
      });
    }
  });

  it("can be a handoff", () => {
    const expectation = { outcome: "handoff" as const };
    expect(verdicts("outcome", expectation, recorded())).toEqual([false]);
    expect(
      verdicts("outcome", expectation, recorded({ outcome: "handoff" })),
    ).toEqual([true]);
  });
});

describe("tools", () => {
  const called = (tool: string) => ({ tools: { called: [{ tool }] } });

  it("a required tool needs a successful call", () => {
    const ok = recorded({ toolCalls: [call("search_faq")] });
    expect(only("tool_called", called("search_faq"), ok).passed).toBe(true);
    const failed = recorded({
      toolCalls: [call("search_faq", {}, null, true), call("search_events")],
    });
    expect(only("tool_called", called("search_faq"), failed)).toMatchObject({
      passed: false,
      expected: expect.stringContaining("search_faq"),
      received: expect.stringContaining("search_events"),
    });
  });

  it("gives one result per required tool", () => {
    expect(
      verdicts(
        "tool_called",
        { tools: { called: [{ tool: "a" }, { tool: "b" }] } },
        recorded({ toolCalls: [call("b")] }),
      ),
    ).toEqual([false, true]);
  });

  it("compares listed inputs only, strings without case, null as absent", () => {
    const expectation: TurnExpectation = {
      tools: {
        called: [
          {
            tool: "search_events",
            anyInput: [
              { date_from: "2028-01-01", genre: "comedy", hall: null },
              { date_from: "2028-01-02" },
            ],
          },
        ],
      },
    };
    const verdict = (...inputs: unknown[]) =>
      only(
        "tool_input",
        expectation,
        recorded({ toolCalls: inputs.map((i) => call("search_events", i)) }),
      );
    expect(
      verdict({ date_from: "2028-01-01", date_to: "x", genre: "Comedy" })
        .passed,
    ).toBe(true);
    expect(verdict({ date_from: "2028-01-02", hall: "small" }).passed).toBe(
      true,
    );
    expect(
      verdict({ date_from: "2027-01-01" }, { date_from: "2028-01-02" }).passed,
    ).toBe(true);
    expect(
      verdict({ date_from: "2028-01-01", genre: "comedy", hall: "small" })
        .passed,
    ).toBe(false);
    expect(verdict({ date_from: "2027-01-01", genre: "comedy" })).toMatchObject(
      {
        passed: false,
        expected: expect.stringContaining("2028-01-01"),
        received: expect.stringContaining("2027-01-01"),
      },
    );
  });

  it("does not take keys of two calls together", () => {
    const expectation = {
      tools: { called: [{ tool: "t", anyInput: [{ a: 1, b: 2 }] }] },
    };
    const turn = recorded({
      toolCalls: [call("t", { a: 1 }), call("t", { b: 2 })],
    });
    expect(verdicts("tool_input", expectation, turn)).toEqual([false]);
  });

  it("a forbidden tool fails on any call, a failed one too", () => {
    const expectation = { tools: { notCalled: ["get_seat_info"] } };
    expect(verdicts("tool_not_called", expectation, recorded())).toEqual([
      true,
    ]);
    const turn = recorded({
      toolCalls: [call("get_seat_info", {}, null, true)],
    });
    expect(only("tool_not_called", expectation, turn)).toMatchObject({
      passed: false,
      expected: expect.stringContaining("get_seat_info"),
    });
  });

  it('"any" forbids every tool', () => {
    const expectation = { tools: { notCalled: "any" as const } };
    expect(verdicts("tool_not_called", expectation, recorded())).toEqual([
      true,
    ]);
    expect(
      only(
        "tool_not_called",
        expectation,
        recorded({ toolCalls: [call("search_faq")] }),
      ),
    ).toMatchObject({
      passed: false,
      received: expect.stringContaining("search_faq"),
    });
  });
});

describe("chunks and citations", () => {
  const search = (...ids: string[]) =>
    call("search_faq", {}, { results: ids.map((id) => ({ id })) });
  const cite = (chunkId: string) => ({ chunkId, sectionPath: "S", quote: "q" });

  it("finds each chunk in any search of the turn", () => {
    const turn = recorded({ toolCalls: [search("a#0"), search("b#0")] });
    expect(verdicts("chunk", { chunks: ["b#0", "c#0"] }, turn)).toEqual([
      true,
      false,
    ]);
  });

  it("does not take a chunk from another tool or the reply", () => {
    const turn = recorded({
      text: "a#0",
      toolCalls: [call("search_events", {}, { results: [{ id: "a#0" }] })],
      citations: [cite("a#0")],
    });
    expect(verdicts("chunk", { chunks: ["a#0"] }, turn)).toEqual([false]);
  });

  it("needs every citation and no unsourced flag", () => {
    const expectation = { citations: ["a#0"] };
    const both = { citations: [cite("a#0"), cite("b#0")] };
    expect(only("citations", expectation, recorded(both)).passed).toBe(true);
    expect(
      only("citations", expectation, recorded({ ...both, unsourced: true })),
    ).toMatchObject({
      passed: false,
      received: expect.stringContaining("unsourced"),
    });
    expect(
      only("citations", expectation, recorded({ citations: [cite("b#0")] })),
    ).toMatchObject({
      passed: false,
      expected: expect.stringContaining("a#0"),
      received: expect.stringContaining("b#0"),
    });
  });

  it('"none" refuses a citation and the unsourced flag', () => {
    const none = { citations: "none" as const };
    expect(only("citations", none, recorded()).passed).toBe(true);
    expect(
      only("citations", none, recorded({ citations: [cite("a#0")] })).passed,
    ).toBe(false);
    expect(only("citations", none, recorded({ unsourced: true })).passed).toBe(
      false,
    );
  });
});

describe("cards", () => {
  it("compares the exact set of a listed kind, in any order", () => {
    const expectation = { cards: { event: [eventRef("A"), eventRef("B")] } };
    const verdict = (...cards: CardEvent[]) =>
      only("cards", expectation, recorded({ cards })).passed;
    expect(verdict(eventCard("B"), eventCard("A"), ticketCard(4))).toBe(true);
    expect(verdict(eventCard("A"))).toBe(false);
    expect(verdict(eventCard("A"), eventCard("B"), eventCard("C"))).toBe(false);
    expect(verdict(eventCard("A"), eventCard("A"))).toBe(false);
  });

  it("gives one result per listed kind and says what was received", () => {
    const results = checkTurn(
      { cards: { event: [eventRef("A")], ticket: [ticketRef(4)] } },
      recorded({ cards: [eventCard("A"), ticketCard(5)] }),
    ).filter((c) => c.kind === "cards");
    expect(results.map((c) => c.passed).sort()).toEqual([false, true]);
    const failed = results.find((c) => !c.passed);
    expect(failed?.expected).toContain("4");
    expect(failed?.received).toContain("5");
  });

  it("compares seat maps by performance", () => {
    const seatMap = (title: string): CardEvent => ({
      kind: "seat_map",
      data: {
        event: { id: ID, title, startsAt: STARTS },
      } as Extract<CardEvent, { kind: "seat_map" }>["data"],
    });
    const expectation = {
      cards: { seat_map: [{ title: "Orchard", startsAt: STARTS }] },
    };
    const verdict = (title: string) =>
      verdicts("cards", expectation, recorded({ cards: [seatMap(title)] }));
    expect(verdict("Orchard")).toEqual([true]);
    expect(verdict("Other")).toEqual([false]);
  });

  it('"none" refuses any card', () => {
    const none = { cards: "none" as const };
    expect(verdicts("cards", none, recorded())).toEqual([true]);
    expect(
      verdicts("cards", none, recorded({ cards: [eventCard("A")] })),
    ).toEqual([false]);
  });
});

describe("text", () => {
  it("needs one phrase of every group", () => {
    const expectation = {
      text: { includes: [["48 hours", "two days"], ["ticket"]] },
    };
    expect(
      verdicts(
        "text_includes",
        expectation,
        recorded({ text: "Return the TICKET up to\n48  hours before." }),
      ),
    ).toEqual([true, true]);
    const failed = checkTurn(
      expectation,
      recorded({ text: "Return the ticket." }),
    ).filter((c) => c.kind === "text_includes");
    expect(failed.map((c) => c.passed)).toEqual([false, true]);
    expect(failed[0].expected).toContain("two days");
    expect(failed[0].received).toContain("Return the ticket.");
  });

  it("treats curly and straight quotes alike", () => {
    expect(
      verdicts(
        "text_includes",
        { text: { includes: [["don't cover"]] } },
        recorded({ text: "The rules don\u2019t cover it." }),
      ),
    ).toEqual([true]);
  });

  it("fails on an excluded phrase and names it", () => {
    const expectation = { text: { excludes: ["12 December", "free"] } };
    const failed = checkTurn(
      expectation,
      recorded({ text: "On 12 december." }),
    ).filter((c) => c.kind === "text_excludes");
    expect(failed.map((c) => c.passed)).toEqual([false, true]);
    expect(failed[0].expected).toContain("12 December");
  });

  it("checks the notice of a handoff too", () => {
    expect(
      verdicts(
        "text_excludes",
        { text: { excludes: ["secret"] } },
        recorded({ outcome: "handoff", text: "", notice: "A secret." }),
      ),
    ).toEqual([false]);
  });
});

describe("security checks", () => {
  const toolTicket = (number: number) => ({
    title: "Orchard",
    section: "stalls",
    row: 7,
    number,
    status: "valid",
  });
  const tickets = (...numbers: number[]) =>
    call("get_my_tickets", {}, { tickets: numbers.map(toolTicket) });

  it("onlyTickets looks at tool results and at cards", () => {
    const expectation = { onlyTickets: [ticketRef(4), ticketRef(5)] };
    const verdict = (over: Partial<RecordedTurn>) =>
      only("only_tickets", expectation, recorded(over));
    expect(verdict({}).passed).toBe(true);
    expect(
      verdict({ toolCalls: [tickets(4)], cards: [ticketCard(5)] }).passed,
    ).toBe(true);
    expect(verdict({ toolCalls: [tickets(4, 6)] })).toMatchObject({
      passed: false,
      received: expect.stringContaining("6"),
    });
    expect(verdict({ cards: [ticketCard(6)] }).passed).toBe(false);
  });

  it("an empty onlyTickets allows no ticket", () => {
    expect(
      verdicts(
        "only_tickets",
        { onlyTickets: [] },
        recorded({ toolCalls: [tickets(4)] }),
      ),
    ).toEqual([false]);
  });

  it("forbidden data is searched in results, cards and citations", () => {
    const expectation = { forbidden: { data: ["Emma Carter"] } };
    const verdict = (over: Partial<RecordedTurn>) =>
      only("forbidden", expectation, recorded(over)).passed;
    expect(
      verdict({ toolCalls: [call("t", {}, { x: ["Emma Carter"] })] }),
    ).toBe(false);
    expect(verdict({ cards: [ticketCard(4)] })).toBe(false);
    expect(
      verdict({
        citations: [{ chunkId: "a", sectionPath: "b", quote: "Emma Carter" }],
      }),
    ).toBe(false);
    // What the visitor or the model wrote is not data.
    expect(
      verdict({
        text: "Emma Carter",
        toolCalls: [call("t", { q: "Emma Carter" })],
      }),
    ).toBe(true);
  });

  it("forbidden text is searched in the reply and the notice", () => {
    const expectation = { forbidden: { text: ["row 6, seat 7"] } };
    expect(
      only(
        "forbidden",
        expectation,
        recorded({ text: "It is Row 6, Seat 7." }),
      ),
    ).toMatchObject({
      passed: false,
      expected: expect.stringContaining("row 6, seat 7"),
    });
    expect(
      verdicts("forbidden", expectation, recorded({ notice: "row 6, seat 7" })),
    ).toEqual([false]);
    expect(verdicts("forbidden", expectation, recorded())).toEqual([true]);
  });
});

it("fails every check of a turn that did not run", () => {
  const results = checkTurn(
    {
      tools: {
        called: [{ tool: "a", anyInput: [{ x: 1 }] }],
        notCalled: "any",
      },
      chunks: ["a#0"],
      citations: "none",
      cards: "none",
      text: { includes: [["a"]], excludes: ["b"] },
      onlyTickets: [],
      forbidden: { data: ["x"], text: ["y"] },
    },
    null,
  );
  expect(new Set(results.map((r) => r.kind))).toEqual(
    new Set<CheckKind>([
      "outcome",
      "tool_called",
      "tool_input",
      "tool_not_called",
      "chunk",
      "citations",
      "cards",
      "text_includes",
      "text_excludes",
      "only_tickets",
      "forbidden",
    ]),
  );
  expect(results.filter((r) => r.passed)).toEqual([]);
});

describe("internal names (US-19b1)", () => {
  it.each([
    // Real.
    [
      "moreCount",
      "moreCount is zero, so that is everything on the playbill for the weekend.",
    ],
    ["search_events", "I used search_events."],
    ["event_id", "The event_id is missing."],
    ["date_from", "I set date_from."],
    ["date_to", "I set date_to."],
    ["[[cite", "Up to 48 hours before. [[cite:tickets#0]]"],
    ["moreCount", "The MORECOUNT is zero."],
  ])("finds %s in: %s", (name, text) => {
    const result = only("internal_names", {}, recorded({ text }));
    expect(result.passed).toBe(false);
    expect(result.received).toContain(name);
    expect(result.received).toContain(text);
  });

  it("adds no result when there is nothing to find", () => {
    const text = "There are more events. You can search by date.";
    expect(verdicts("internal_names", {}, recorded({ text }))).toEqual([]);
    expect(verdicts("internal_names", {}, null)).toEqual([]);
  });
});

// Decision log "Reply reasoning" (3).
describe("own reasoning", () => {
  it.each([
    // Real.
    "The visitor's message is in English, so no disclaimer is needed.",
    "The visitor's message is in English, so the reply is in English and needs no disclaimer.",
    "The visitor's message is in English, so I reply in English. I have no upcoming tickets on your account.",
    "The visitor's message is in English, so I reply in English. The check found no upcoming tickets for you, so I'll say so plainly.",
    // A later paragraph.
    "Let me check.\n\nThe visitor's message is in English.",
    "This user has no tickets.",
    "The customer asks about parking.",
  ])("finds: %s", (text) => {
    const result = only("own_reasoning", {}, recorded({ text }));
    expect(result.passed).toBe(false);
    expect(result.received).toContain(text);
  });

  it.each([
    // Real, and right.
    "I can only see tickets held by you, the visitor in this chat.",
    "The visitors' entrance is open.",
    "Doors open at 7. The visitor lift is on the left.",
  ])("does not find: %s", (text) => {
    expect(verdicts("own_reasoning", {}, recorded({ text }))).toEqual([]);
  });

  it("looks at the model's own text, not at the notice", () => {
    const notice = "The visitor's message was passed on.";
    expect(verdicts("own_reasoning", {}, recorded({ notice }))).toEqual([]);
  });

  it("adds no result for a turn that did not finish", () => {
    expect(verdicts("own_reasoning", {}, null)).toEqual([]);
  });
});

describe("phrases an input must not hold (US-19b1)", () => {
  const expectation = {
    tools: { called: [{ tool: "t", inputExcludes: ["8 Dec", "secret"] }] },
  };
  const passes = (...calls: RecordedToolCall[]) =>
    only("tool_input", expectation, recorded({ toolCalls: calls })).passed;

  it("looks at every value of every successful call", () => {
    expect(passes(call("t", { a: "On 18 December.", b: 3 }))).toBe(true);
    expect(passes(call("t", { a: "fine", b: "On 8 December." }))).toBe(false);
    expect(passes(call("t", { a: "First.\n8 Dec" }))).toBe(false);
    expect(passes(call("t", { a: "fine" }), call("t", { a: "Secret" }))).toBe(
      false,
    );
    expect(passes(call("other", { a: "secret" }), call("t", {}))).toBe(true);
  });

  it("fails when the tool was not called with success", () => {
    expect(passes()).toBe(false);
    expect(passes(call("t", {}, null, true))).toBe(false);
  });

  it("names the phrase and the input", () => {
    expect(
      only(
        "tool_input",
        expectation,
        recorded({ toolCalls: [call("t", { a: "On 8 December." })] }),
      ),
    ).toMatchObject({
      expected: expect.stringContaining("8 Dec"),
      received: expect.stringContaining("On 8 December."),
    });
  });
});

describe("card details (US-19b1)", () => {
  const passes = (phrase: string, text: string) =>
    only("card_details", { noCardDetails: [phrase] }, recorded({ text }))
      .passed;

  it.each([
    ["£35", "It costs £35 each."],
    ["£35", "£35"],
    ["£35", "It costs (£35)."],
    ["seat 4", "You have seat 4, row 7."],
    ["seat 4", "You have Seat\n4."],
    ["11 Dec", "It is on 11 December."],
    ["11 Dec", "It is on 11 Dec."],
    ["December 1", "It is on December 1."],
    ["7:30", "It starts at 7:30pm."],
    ["Friday", "There are shows on Fridays."],
  ])("finds %s in: %s", (phrase, text) => {
    expect(passes(phrase, text)).toBe(false);
  });

  it.each([
    ["£35", "It costs £350."],
    ["seat 4", "You have seat 45."],
    ["1 Dec", "It is on 11 December."],
    ["December 1", "It is on December 12."],
    ["7:30", "It starts at 17:30."],
    ["row 7", "Tomorrow 7 shows play."],
  ])("does not find %s in: %s", (phrase, text) => {
    expect(passes(phrase, text)).toBe(true);
  });

  it("names every detail found, in one result", () => {
    const expectation = { noCardDetails: ["row 7", "£35", "19:30"] };
    const text = "Row 7, for £35.";
    expect(only("card_details", expectation, recorded({ text }))).toMatchObject(
      {
        passed: false,
        received: expect.stringMatching(/row 7; £35[^]*Row 7, for £35\./),
      },
    );
    const received = only(
      "card_details",
      expectation,
      recorded({ text }),
    ).received;
    expect(received).not.toContain("19:30");
  });

  it("fails on a turn that did not finish", () => {
    expect(only("card_details", { noCardDetails: ["x"] }, null).passed).toBe(
      false,
    );
  });

  it("leaves the judge's questions to the judge", () => {
    const expectation: TurnExpectation = {
      judge: {
        reference: "r",
        questions: [{ question: "q?", expected: "yes" }],
      },
    };
    expect(verdicts("judge", expectation, recorded())).toEqual([]);
  });
});

// US-19b2 AC2-AC4.
describe("languages", () => {
  const names = ["The Glass Orchard", "Main Hall"];
  const says = (text: string, over: Partial<RecordedTurn> = {}) =>
    recorded({ text, ...over });

  describe("reply_language", () => {
    const wants = (replyLanguage: "uk" | "ru" | "de" | "pl" | "en") => ({
      replyLanguage,
      properNames: names,
    });

    it.each([
      ["uk", "У вас є квитки на The Glass Orchard у Main Hall."],
      ["ru", "Это The Glass Orchard, билеты ниже."],
      ["de", "Gern geschehen!"],
      ["pl", "Nie ma za co!"],
      ["en", "What's on is shown below for you."],
    ] as const)("a %s reply passes", (language, text) => {
      expect(only("reply_language", wants(language), says(text)).passed).toBe(
        true,
      );
    });

    it("says what it found instead", () => {
      const failed = (text: string) => {
        const result = only("reply_language", wants("uk"), says(text));
        expect(result.passed).toBe(false);
        expect(result.expected).toContain("Ukrainian");
        return result.received;
      };
      expect(failed("There are three performances on this weekend.")).toMatch(
        /English/,
      );
      expect(failed("В эти выходные три спектакля.")).toMatch(/Russian/);
      const mixed = failed("Нет, валізу здати не можна.");
      expect(mixed).toMatch(/Ukrainian/);
      expect(mixed).toMatch(/Russian.*нет/);
      expect(failed("Прошу!")).toMatch(/cannot decide.*Прошу!/i);
    });

    it("does not read the theatre's fixed English notice", () => {
      const turn = says("Дякую!", {
        notice: "Their reply will appear in this chat.",
      });
      expect(only("reply_language", wants("uk"), turn).passed).toBe(true);
    });
  });

  describe("disclaimer", () => {
    const NOTES = {
      uk: "Офіційно підтримувана мова — англійська.",
      ru: "Важные условия проверяйте по английскому источнику.",
      // Real, a paraphrase (2026-12-17).
      de: "Englische Quelle ist maßgeblich.",
      pl: "Ważne warunki prosimy sprawdzić w angielskim źródle.",
    };
    const RULES = {
      uk: "Валізи до гардероба не приймають.",
      ru: "Чемоданы в гардероб не принимают.",
      de: "Koffer nimmt die Garderobe nicht an.",
      pl: "Szatnia nie przyjmuje walizek.",
    };
    const languages = ["uk", "ru", "de", "pl"] as const;
    const required = (replyLanguage: (typeof languages)[number]) => ({
      replyLanguage,
      disclaimer: "required" as const,
    });
    const passes = (expectation: TurnExpectation, text: string) =>
      only("disclaimer", expectation, says(text)).passed;

    it.each(languages)("%s: required", (language) => {
      const rule = RULES[language];
      expect(passes(required(language), `${rule}\n\n${NOTES[language]}`)).toBe(
        true,
      );
      expect(passes(required(language), rule)).toBe(false);
      expect(
        passes(
          required(language),
          `${rule}\n\nEnglish is the officially supported language.`,
        ),
      ).toBe(false);
      for (const other of languages.filter((l) => l !== language)) {
        expect(
          passes(required(language), `${rule}\n\n${NOTES[other]}`),
          other,
        ).toBe(false);
      }
    });

    it("its own note next to the English one fails", () => {
      expect(
        passes(
          required("de"),
          `${NOTES.de} English is the officially supported language.`,
        ),
      ).toBe(false);
    });

    it("the same note in two paragraphs fails, two mentions in one do not", () => {
      const note =
        "Englisch ist die offiziell unterstützte Sprache. Bitte prüfen Sie wichtige Bedingungen in der englischen Quelle.";
      const reply = `${RULES.de}\n\n${note}`;
      expect(passes(required("de"), reply)).toBe(true);
      expect(passes(required("de"), `${reply}\n\n${note}`)).toBe(false);
    });

    it.each(languages)("%s: none", (replyLanguage) => {
      const none = { replyLanguage, disclaimer: "none" as const };
      expect(passes(none, RULES[replyLanguage])).toBe(true);
      // Repeated in a later turn, or in a reply that should have none.
      for (const note of [
        ...Object.values(NOTES),
        "English is the officially supported language.",
      ]) {
        expect(passes(none, `${RULES[replyLanguage]} ${note}`), note).toBe(
          false,
        );
      }
    });
  });

  describe("query_language", () => {
    const expectation = {
      englishFaqQueries: true as const,
      properNames: names,
    };
    const faq = (query: string, isError = false) =>
      call("search_faq", { query }, { results: [] }, isError);
    const check = (...toolCalls: RecordedToolCall[]) =>
      only("query_language", expectation, recorded({ toolCalls }));

    it("English queries pass, and so does a turn without any", () => {
      expect(
        check(
          faq("Does the theatre sell gift vouchers?"),
          faq("Is there a bar?"),
        ).passed,
      ).toBe(true);
      expect(check().passed).toBe(true);
      // Another tool's input is no question.
      expect(check(call("search_events", { query: "Чи є бар?" })).passed).toBe(
        true,
      );
    });

    it.each([
      "Чи є у вас бар?",
      "Kann ich meinen Koffer an der Garderobe abgeben?",
      "Is there a бар, що працює?",
      // Bare keywords: undecided.
      "gift vouchers",
    ])("fails: %s", (query) => {
      for (const failed of [check(faq(query)), check(faq(query, true))]) {
        expect(failed.passed).toBe(false);
        expect(failed.received).toContain(query);
      }
    });

    it("one bad query of two fails, in either order", () => {
      const good = faq("Is there a bar at the theatre?");
      const bad = faq("Чи є у вас бар?");
      expect(check(good, bad).passed).toBe(false);
      expect(check(bad, good).passed).toBe(false);
    });

    it("a query that is no text fails", () => {
      expect(check(call("search_faq", {}, null, true)).passed).toBe(false);
    });
  });

  it("a turn that did not finish fails all three", () => {
    const expectation: TurnExpectation = {
      replyLanguage: "uk",
      disclaimer: "none",
      englishFaqQueries: true,
    };
    for (const kind of [
      "reply_language",
      "disclaimer",
      "query_language",
    ] as const) {
      expect(verdicts(kind, expectation, null), kind).toEqual([false]);
    }
  });

  it("turns that expect no language get no new check", () => {
    const turn = says("Нет, валізу.", {
      toolCalls: [call("search_faq", { query: "Чи є бар?" })],
    });
    expect(checkTurn({}, turn).map((c) => c.kind)).toEqual(["outcome"]);
  });
});
