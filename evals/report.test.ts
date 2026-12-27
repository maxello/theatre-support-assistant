import { describe, expect, it } from "vitest";
import type { RecordedTurn } from "./checks";
import {
  renderJson,
  renderMarkdown,
  reportName,
  type ReportMeta,
} from "./report";
import type { CaseResult, RunResult } from "./runner";
import { EVAL_NOW } from "./settings";

// US-19a AC11, AC13: the report files.

const META: ReportMeta = {
  startedAt: new Date("2027-03-01T10:15:30Z"),
  commit: "5c1c5290aa11bb22cc33dd44ee55ff6677889900",
  dirty: false,
  model: "claude-haiku-5-5",
  effort: "low",
  faqBackend: "hybrid",
  now: EVAL_NOW,
  maxCostUsd: 0.5,
};
const USAGE = {
  inputTokens: 1234,
  cachedInputTokens: 56_789,
  cacheCreationInputTokens: 4321,
  outputTokens: 987,
};
const NO_USAGE = {
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationInputTokens: 0,
  outputTokens: 0,
};
const NO_SPEND = { requests: 0, usage: NO_USAGE, costMicros: 0 };
const REPLY = "A reply only the JSON holds.";
const recorded: RecordedTurn = {
  user: "Hello",
  outcome: "reply",
  text: REPLY,
  notice: null,
  unsourced: false,
  toolCalls: [{ tool: "search_faq", input: {}, result: {}, isError: false }],
  cards: [],
  citations: [],
};
const caseResult = (over: Partial<CaseResult>): CaseResult => ({
  id: "case",
  category: "faq",
  persona: "a",
  status: "passed",
  turns: [
    {
      user: "Hello",
      recorded,
      checks: [
        { kind: "outcome", passed: true, expected: "reply", received: "reply" },
      ],
      refusal: false,
    },
  ],
  apiError: null,
  thrown: null,
  faqFallbacks: 0,
  requests: 2,
  usage: USAGE,
  costMicros: 1500,
  judge: NO_SPEND,
  durationMs: 1000,
  ...over,
});
const failed = caseResult({
  id: "bad-one",
  category: "dates",
  status: "failed",
  turns: [
    {
      user: "Hello",
      recorded,
      checks: [
        {
          kind: "text_includes",
          passed: false,
          expected: "one of: a | b",
          received: "first line\nsecond | line",
        },
      ],
      refusal: false,
    },
  ],
});
const errored = caseResult({
  id: "broken-one",
  status: "error",
  apiError: { name: "RateLimitError", status: 429 },
});
const notRun = caseResult({ id: "later-one", status: "not_run", turns: [] });
const runOf = (
  cases: CaseResult[],
  stop: RunResult["stop"] = null,
): RunResult => ({
  cases,
  stop,
  requests: 34,
  usage: USAGE,
  costMicros: 21_500,
  judge: NO_SPEND,
  durationMs: 65_000,
});
const good = caseResult({ id: "good-one" });
const lineOf = (markdown: string, id: string) =>
  markdown
    .split("\n")
    .find((line) => line.startsWith("|") && line.includes(id));

describe("reportName", () => {
  it("is the start time and the short commit, safe as a file name", () => {
    const name = reportName(META);
    expect(name).toMatch(/^[\w.-]+$/);
    expect(name).toContain("2027-03-01");
    expect(name).toContain("5c1c529");
    expect(name).not.toContain(META.commit);
    const later = { ...META, startedAt: new Date("2027-03-01T10:15:31Z") };
    expect(reportName(later)).not.toBe(name);
  });

  it("works without git", () => {
    const name = reportName({ ...META, commit: null });
    expect(name).toMatch(/^[\w.-]+$/);
    expect(name).not.toContain("null");
  });
});

describe("renderMarkdown", () => {
  it("shows the run's settings, cost, requests and tokens", () => {
    const markdown = renderMarkdown(META, runOf([good]));
    for (const part of [
      "claude-haiku-5-5",
      "low",
      "hybrid",
      "5c1c529",
      "2027-12-08T12:00:00",
      "$0.0215",
      "34",
      "1,234",
      "56,789",
      "4,321",
      "987",
    ]) {
      expect(markdown).toContain(part);
    }
    expect(markdown).not.toMatch(/uncommitted|partial/i);
  });

  it("marks passed, failed, error and not-run cases in one table", () => {
    const markdown = renderMarkdown(
      META,
      runOf([good, failed, errored, notRun], { kind: "cost_cap" }),
    );
    expect(lineOf(markdown, "good-one")).toContain("✅");
    expect(lineOf(markdown, "bad-one")).toContain("❌");
    const error = lineOf(markdown, "broken-one");
    expect(error).toContain("RateLimitError");
    expect(error).toContain("429");
    expect(error).not.toMatch(/✅|❌/);
    const later = lineOf(markdown, "later-one");
    expect(later).toMatch(/not run/i);
    expect(later).not.toMatch(/✅|❌/);
  });

  it("counts the statuses in the summary", () => {
    const markdown = renderMarkdown(
      META,
      runOf([good, good, failed, errored, notRun]),
    );
    expect(markdown).toMatch(/2 passed/);
    expect(markdown).toMatch(/1 failed/);
    expect(markdown).toMatch(/1 error/);
    expect(markdown).toMatch(/1 not run/);
  });

  it.each<[string, NonNullable<RunResult["stop"]>, RegExp]>([
    ["the cost cap", { kind: "cost_cap" }, /cost cap.*\$0\.50/i],
    [
      "a repeating error",
      {
        kind: "repeating_error",
        error: { name: "AuthenticationError", status: 401 },
      },
      /AuthenticationError.*401/,
    ],
    [
      "errors in a row",
      {
        kind: "errors_in_a_row",
        count: 3,
        error: { name: "APIConnectionError", status: null },
      },
      /3 .*in a row.*APIConnectionError/,
    ],
  ])("says a run is partial because of %s", (_name, stop, reason) => {
    const markdown = renderMarkdown(META, runOf([good, notRun], stop));
    expect(markdown).toMatch(/partial/i);
    expect(markdown).toMatch(reason);
  });

  it("shows a cost cap below a cent, the same everywhere", () => {
    const markdown = renderMarkdown(
      { ...META, maxCostUsd: 0.002 },
      runOf([good, notRun], { kind: "cost_cap" }),
    );
    expect(markdown).toContain("cost cap of $0.0020 was reached");
    expect(markdown).not.toMatch(/\$0\.00(?!\d)/);
  });

  it("shows failed checks with expected and received, escaped", () => {
    const markdown = renderMarkdown(META, runOf([failed]));
    expect(markdown).toContain("one of: a \\| b");
    expect(markdown).toMatch(/first line(<br>| )second \\\| line/);
  });

  it("keeps replies out", () => {
    expect(renderMarkdown(META, runOf([good, failed]))).not.toContain(REPLY);
  });

  it("shows metrics, with n/a for an empty one", () => {
    const markdown = renderMarkdown(META, runOf([good]));
    for (const name of [
      "Retrieval hit rate",
      "Tool selection",
      "Parameter accuracy",
      "Refusal rate",
      "Security pass rate",
    ]) {
      const line = markdown.split("\n").find((l) => l.includes(name));
      expect(line, name).toContain("n/a");
    }
  });

  it("marks a dirty tree, a missing commit and an FTS fallback", () => {
    expect(renderMarkdown({ ...META, dirty: true }, runOf([good]))).toMatch(
      /uncommitted/i,
    );
    expect(
      renderMarkdown({ ...META, commit: null }, runOf([good])),
    ).not.toContain("null");
    const fell = caseResult({ id: "fell-one", faqFallbacks: 2 });
    const markdown = renderMarkdown(META, runOf([good, fell]));
    expect(lineOf(markdown, "fell-one")).toMatch(/FTS/);
    expect(lineOf(markdown, "good-one")).not.toMatch(/FTS/);
  });

  it("shows a thrown error by name and code", () => {
    const thrown = caseResult({
      id: "thrown-one",
      status: "failed",
      thrown: { name: "DbError", code: "P1001" },
    });
    const markdown = renderMarkdown(META, runOf([thrown]));
    expect(markdown).toContain("DbError");
    expect(markdown).toContain("P1001");
  });
});

describe("the judge in the report (US-19b1)", () => {
  const QUESTION = "Does the reply promise contact?";
  const judged = caseResult({
    id: "judged-one",
    status: "failed",
    turns: [
      {
        user: "Hello",
        recorded,
        checks: [
          {
            kind: "judge",
            passed: false,
            expected: `${QUESTION} → no`,
            received: "yes: It says get back to you.",
          },
        ],
        refusal: false,
      },
    ],
  });
  const withJudge: RunResult = {
    ...runOf([good, judged]),
    judge: {
      requests: 9,
      usage: { ...NO_USAGE, inputTokens: 1000 },
      costMicros: 6_500,
    },
  };

  it("shows the question, both answers and the reason", () => {
    const line = lineOf(renderMarkdown(META, withJudge), QUESTION);
    expect(line).toContain("judge");
    expect(line).toContain("→ no");
    expect(line).toContain("yes: It says get back to you.");
  });

  it("splits the cost and the requests between agent and judge", () => {
    const markdown = renderMarkdown(META, withJudge);
    expect(markdown).toContain("$0.0215");
    expect(markdown).toMatch(/agent \$0\.0150, 25 requests/i);
    expect(markdown).toMatch(/judge \$0\.0065, 9 requests/i);
  });

  it("says that the judge is the same model as the agent", () => {
    const line = renderMarkdown(META, withJudge)
      .split("\n")
      .find((l) => /same model as the agent/i.test(l));
    expect(line).toContain("claude-haiku-5-5");
    expect(line).toContain("medium");
  });

  it("has the judge pass rate as its own metric", () => {
    expect(
      lineOf(renderMarkdown(META, withJudge), "Judge pass rate"),
    ).toContain("0/1");
  });

  it("tells a judge error from an agent error", () => {
    const error = { name: "RateLimitError", status: 429 };
    const markdown = renderMarkdown(
      META,
      runOf([
        errored,
        caseResult({
          id: "judge-broken",
          status: "error",
          apiError: { ...error, source: "judge" },
        }),
      ]),
    );
    expect(lineOf(markdown, "judge-broken")).toMatch(
      /judge: RateLimitError 429/,
    );
    expect(lineOf(markdown, "broken-one")).not.toMatch(/judge/);
  });

  // The code checks of a finished turn stand, whatever the judge did.
  const LEAK = "never in the reply: row 6, seat 7";
  const NOT_RUN = "a check of the turn that did not run";
  const brokenOff = (source?: "judge") =>
    caseResult({
      id: "broken-off",
      status: "error",
      apiError: { name: "RateLimitError", status: 429, source },
      turns: [
        {
          user: "Hello",
          recorded,
          checks: [
            { kind: "outcome", passed: true, expected: "reply", received: "x" },
            {
              kind: "forbidden",
              passed: false,
              expected: LEAK,
              received: "James has row 6, seat 7.",
            },
          ],
          refusal: false,
        },
        {
          user: "And now?",
          recorded: null,
          checks: [
            {
              kind: "outcome",
              passed: false,
              expected: NOT_RUN,
              received: "the turn did not finish",
            },
          ],
          refusal: false,
        },
      ],
    });

  it("a judge error does not hide what code found before it", () => {
    const markdown = renderMarkdown(META, runOf([brokenOff("judge")]));
    const failures = markdown.split("## Failed checks")[1] ?? "";
    expect(failures).toContain("### broken-off");
    expect(lineOf(failures, LEAK)).toContain("James has row 6, seat 7.");
    expect(markdown).not.toContain(NOT_RUN);
    expect(lineOf(markdown, "| broken-off")).toContain("error");
  });

  it("an agent error lists no failed checks", () => {
    const markdown = renderMarkdown(META, runOf([brokenOff()]));
    expect(markdown).not.toContain("## Failed checks");
    expect(markdown).not.toContain(LEAK);
  });

  it("keeps the judge's spend and answers in the JSON", () => {
    const json = JSON.parse(renderJson(META, withJudge));
    expect(json.judge).toMatchObject({ requests: 9, costMicros: 6_500 });
    expect(json.metrics.judgePassRate).toEqual({ hits: 0, total: 1 });
    expect(json.cases[1].turns[0].checks[0].received).toContain("get back");
  });
});

describe("renderJson", () => {
  it("holds the settings, the metrics and every case with its reply", () => {
    const json = JSON.parse(
      renderJson(META, runOf([good, notRun], { kind: "cost_cap" })),
    );
    expect(json).toMatchObject({
      model: "claude-haiku-5-5",
      effort: "low",
      faqBackend: "hybrid",
      commit: META.commit,
      dirty: false,
      startedAt: "2027-03-01T10:15:30.000Z",
      now: "2027-12-08T12:00:00.000Z",
      maxCostUsd: 0.5,
      stop: { kind: "cost_cap" },
      costMicros: 21_500,
      usage: USAGE,
      metrics: { retrievalHitRate: { hits: 0, total: 0 } },
    });
    expect(json.cases).toHaveLength(2);
    expect(json.cases[0].turns[0].recorded.text).toBe(REPLY);
    expect(json.cases[1].status).toBe("not_run");
  });
});

describe("the retrieval hit rate by question language (US-19b2)", () => {
  const chunkTurn = (language: "uk" | undefined, passed: boolean) => ({
    user: "Hello",
    language,
    recorded,
    checks: [{ kind: "chunk" as const, passed, expected: "e", received: "r" }],
    refusal: false,
  });
  const run = runOf([
    caseResult({ id: "in-english", turns: [chunkTurn(undefined, true)] }),
    caseResult({
      id: "in-ukrainian",
      status: "failed",
      turns: [chunkTurn("uk", true), chunkTurn("uk", false)],
    }),
  ]);

  it("is a table of the five languages", () => {
    const lines = renderMarkdown(META, run).split("\n");
    const row = (name: string) =>
      lines.find((line) => line.startsWith(`| ${name} |`));
    expect(row("English")).toContain("100% (1/1)");
    expect(row("Ukrainian")).toContain("50% (1/2)");
    for (const name of ["Russian", "German", "Polish"]) {
      expect(row(name), name).toContain("n/a");
    }
    expect(row("Retrieval hit rate")).toContain("67% (2/3)");
  });

  it("is in the JSON, with the language of each turn", () => {
    const json = JSON.parse(renderJson(META, run));
    expect(json.metrics.retrievalByLanguage).toEqual({
      en: { hits: 1, total: 1 },
      uk: { hits: 1, total: 2 },
      ru: { hits: 0, total: 0 },
      de: { hits: 0, total: 0 },
      pl: { hits: 0, total: 0 },
    });
    expect(json.cases[1].turns[0].language).toBe("uk");
  });
});
