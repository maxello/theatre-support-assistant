import { describe, expect, it } from "vitest";
import { KbChecksError } from "./checks";
import {
  assertComparisonIds,
  ComparisonIdsError,
  COMPARISON_QUESTIONS_FILE,
  parseComparisonQuestions,
  readComparisonQuestions,
  type ComparisonQuestions,
} from "./comparison-questions";
import { chunkKb, readKbFiles } from "./files";

// US-14b AC5 (plan Q1-Q5): the comparison question set's schema, the
// missing-id check by name, and the real kb/retrieval-comparison.json
// against the real knowledge base.

const FILE = "kb/retrieval-comparison.json";

const PARA = {
  id: "para-coat-1",
  kind: "paraphrase",
  question: "Where do I hand in my jacket?",
  expectedIds: ["visiting/cloakroom#0"],
};
const OFF = {
  id: "off-weather-1",
  kind: "off-domain",
  question: "Will it rain tomorrow?",
};

const text = (questions: unknown[]) => JSON.stringify({ questions });

function parseError(input: string): unknown {
  try {
    parseComparisonQuestions(FILE, input);
  } catch (error) {
    return error;
  }
  throw new Error("expected a parse error");
}

describe("parseComparisonQuestions", () => {
  it("Q1: accepts paraphrases with expected ids and off-domain questions without", () => {
    expect(parseComparisonQuestions(FILE, text([PARA, OFF]))).toEqual({
      questions: [PARA, OFF],
    });
  });

  it("Q1: trims the questions", () => {
    const parsed = parseComparisonQuestions(
      FILE,
      text([{ ...PARA, question: "  Where is my coat?  " }, OFF]),
    );
    expect(parsed.questions[0].question).toBe("Where is my coat?");
  });

  it.each<[string, string]>([
    ["invalid JSON", "{ not json"],
    ["no questions key", JSON.stringify({})],
    [
      "an unknown top-level key",
      JSON.stringify({ questions: [PARA, OFF], x: 1 }),
    ],
    ["an unknown kind", text([{ ...PARA, kind: "other" }, OFF])],
    [
      "a paraphrase without expected ids",
      text([{ ...PARA, expectedIds: [] }, OFF]),
    ],
    [
      "a paraphrase with duplicate expected ids",
      text([{ ...PARA, expectedIds: ["a#0", "a#0"] }, OFF]),
    ],
    [
      "an off-domain question with expected ids",
      text([PARA, { ...OFF, expectedIds: ["a#0"] }]),
    ],
    ["a duplicate question id", text([PARA, { ...PARA }, OFF])],
    ["a paraphrase id without para-", text([{ ...PARA, id: "coat-1" }, OFF])],
    ["an off-domain id without off-", text([PARA, { ...OFF, id: "para-x" }])],
    ["an empty question", text([{ ...PARA, question: "   " }, OFF])],
    [
      "a question over 300 characters",
      text([{ ...PARA, question: "a".repeat(301) }, OFF]),
    ],
    ["an unknown question key", text([{ ...PARA, note: "x" }, OFF])],
    ["no off-domain question", text([PARA])],
    ["no paraphrase", text([OFF])],
  ])("Q2: rejects %s, naming the file", (_label, input) => {
    const error = parseError(input);
    expect(error).toBeInstanceOf(KbChecksError);
    expect((error as Error).message.startsWith(`${FILE}: `)).toBe(true);
  });

  it("Q2: a schema error names the path of the bad value", () => {
    const error = parseError(text([PARA, { ...OFF, kind: "other" }]));
    expect((error as Error).message).toContain("questions.1");
  });
});

describe("assertComparisonIds", () => {
  const set: ComparisonQuestions = {
    questions: [
      { ...PARA, kind: "paraphrase", expectedIds: ["a#0", "b#0"] },
      {
        id: "para-x-2",
        kind: "paraphrase",
        question: "Q?",
        expectedIds: ["c#0"],
      },
      { ...OFF, kind: "off-domain" },
    ],
  };

  it("Q3: passes when every expected id is known", () => {
    expect(() =>
      assertComparisonIds(set, new Set(["a#0", "b#0", "c#0"])),
    ).not.toThrow();
  });

  it("Q3: names every question id and missing chunk id", () => {
    let error: unknown;
    try {
      assertComparisonIds(set, new Set(["a#0"]));
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ComparisonIdsError);
    const { missing, message } = error as ComparisonIdsError;
    expect(missing).toEqual([
      { questionId: "para-coat-1", chunkId: "b#0" },
      { questionId: "para-x-2", chunkId: "c#0" },
    ]);
    expect(message).toContain("para-coat-1");
    expect(message).toContain("b#0");
    expect(message).toContain("para-x-2");
    expect(message).toContain("c#0");
    // Ids only, never the question text.
    expect(message).not.toContain(PARA.question);
  });
});

// The KB content test's date patterns (kb-content.test.ts, K2), copied.
const MONTHS =
  "january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec";
const WEEKDAYS =
  "monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun";
const DATE_PATTERNS: [string, RegExp][] = [
  ["a year", /\b(1[89]|2\d)\d{2}\b/],
  [
    "a day before a month",
    new RegExp(`\\b\\d{1,2}(st|nd|rd|th)?\\s+(of\\s+)?(${MONTHS})\\b`, "i"),
  ],
  [
    "a month before a day",
    new RegExp(`\\b(${MONTHS})\\.?\\s+\\d{1,2}(st|nd|rd|th)?\\b`, "i"),
  ],
  [
    "a weekday with a date",
    new RegExp(
      `\\b(${WEEKDAYS})\\b,?\\s+(the\\s+)?\\d{1,2}(st|nd|rd|th)?\\b`,
      "i",
    ),
  ],
  ["a numeric date", /\b\d{1,4}[./-]\d{1,2}[./-]\d{1,4}\b/],
];

describe("the real question set", () => {
  const kbIds = () => new Set(chunkKb(readKbFiles()).map((c) => c.id));

  it("Q4: is the default file and parses", () => {
    expect(COMPARISON_QUESTIONS_FILE).toBe(FILE);
    const set = readComparisonQuestions();
    expect(set.questions.length).toBeGreaterThan(0);
  });

  it("Q4: every expected id is a chunk of the knowledge base", () => {
    expect(() =>
      assertComparisonIds(readComparisonQuestions(), kbIds()),
    ).not.toThrow();
  });

  it("Q4: every ## section chunk is expected by at least two paraphrases; at least eight off-domain questions", () => {
    const { questions } = readComparisonQuestions();
    // The # intro chunks (section path of one part) get no paraphrases.
    const sectionIds = chunkKb(readKbFiles())
      .filter((c) => c.sectionPath.length >= 2)
      .map((c) => c.id);
    expect(sectionIds.length).toBeGreaterThan(0);
    for (const id of sectionIds) {
      const count = questions.filter(
        (q) => q.kind === "paraphrase" && q.expectedIds.includes(id),
      ).length;
      expect(count, id).toBeGreaterThanOrEqual(2);
    }
    expect(
      questions.filter((q) => q.kind === "off-domain").length,
    ).toBeGreaterThanOrEqual(8);
  });

  it.each(DATE_PATTERNS)("Q4: no question contains %s", (_label, pattern) => {
    for (const q of readComparisonQuestions().questions) {
      expect(q.question.match(pattern)?.[0], q.id).toBeUndefined();
    }
  });

  it("Q5: the chunker reads only the .md files, never the question set", () => {
    const sources = readKbFiles("kb").map((f) => f.source);
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.every((s) => s.endsWith(".md"))).toBe(true);
    expect(sources).not.toContain(FILE);
  });
});
