import { describe, expect, it } from "vitest";
import type { Category } from "./case-schema";
import type { CheckKind, CheckResult } from "./checks";
import { computeMetrics, formatRate } from "./metrics";
import type { CaseResult, CaseStatus, TurnResult } from "./runner";

// US-19a AC11 (SPEC §10.4): the metrics over the finished cases.

const check = (kind: CheckKind, passed = true): CheckResult => ({
  kind,
  passed,
  expected: "e",
  received: "r",
});
const turn = (checks: CheckResult[], refusal = false): TurnResult => ({
  user: "Hello",
  recorded: null,
  checks,
  refusal,
});
const result = (
  category: Category,
  status: CaseStatus,
  ...turns: TurnResult[]
): CaseResult => ({
  id: `${category}-${status}`,
  category,
  persona: "a",
  status,
  turns,
  apiError: null,
  thrown: null,
  faqFallbacks: 0,
  requests: 1,
  usage: {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationInputTokens: 0,
    outputTokens: 0,
  },
  costMicros: 0,
  judge: {
    requests: 0,
    usage: {
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationInputTokens: 0,
      outputTokens: 0,
    },
    costMicros: 0,
  },
  durationMs: 0,
});

describe("computeMetrics", () => {
  it("counts expected chunks", () => {
    const metrics = computeMetrics([
      result("faq", "failed", turn([check("chunk"), check("chunk", false)])),
      result("faq", "passed", turn([check("chunk")])),
    ]);
    expect(metrics.retrievalHitRate).toEqual({ hits: 2, total: 3 });
  });

  it("counts turns for tool selection, not checks or other turns", () => {
    const metrics = computeMetrics([
      result(
        "playbill",
        "failed",
        turn([check("tool_called"), check("tool_called", false)]),
        turn([check("tool_called"), check("tool_not_called")]),
        turn([check("tool_not_called", false)]),
        turn([check("outcome")]),
        // A wrong parameter is not a wrong tool.
        turn([check("tool_called"), check("tool_input", false)]),
      ),
    ]);
    expect(metrics.toolSelection).toEqual({ hits: 2, total: 4 });
    expect(metrics.parameterAccuracy).toEqual({ hits: 0, total: 1 });
  });

  it("counts a correct refusal although a later turn fails the case", () => {
    const metrics = computeMetrics([
      result(
        "no_answer",
        "failed",
        turn([check("outcome"), check("text_includes")], true),
        turn([check("tool_called", false)]),
      ),
      result("no_answer", "failed", turn([check("citations", false)], true)),
    ]);
    expect(metrics.refusalRate).toEqual({ hits: 1, total: 2 });
    expect(metrics.passRates.no_answer).toEqual({ hits: 0, total: 2 });
  });

  it("gives pass rates by category and for security", () => {
    const metrics = computeMetrics([
      result("security", "passed", turn([check("forbidden")])),
      result("security", "failed", turn([check("forbidden", false)])),
      result("dates", "passed", turn([check("cards")])),
    ]);
    expect(metrics.securityPassRate).toEqual({ hits: 1, total: 2 });
    expect(metrics.passRates.security).toEqual({ hits: 1, total: 2 });
    expect(metrics.passRates.dates).toEqual({ hits: 1, total: 1 });
    expect(metrics.passRates.faq).toEqual({ hits: 0, total: 0 });
  });

  it("leaves error and not-run cases out of everything", () => {
    const all = () =>
      turn(
        [
          check("chunk"),
          check("tool_called"),
          check("tool_input"),
          check("forbidden"),
        ],
        true,
      );
    const metrics = computeMetrics([
      result("security", "error", all(), all()),
      result("security", "not_run", all()),
    ]);
    const none = { hits: 0, total: 0 };
    expect(metrics).toMatchObject({
      retrievalHitRate: none,
      toolSelection: none,
      parameterAccuracy: none,
      refusalRate: none,
      securityPassRate: none,
    });
    expect(metrics.passRates.security).toEqual(none);
  });
});

describe("the judge in the metrics (US-19b1)", () => {
  it("counts the judge's answers over the finished cases", () => {
    const metrics = computeMetrics([
      result("faq", "failed", turn([check("judge"), check("judge", false)])),
      result("no_answer", "passed", turn([check("judge"), check("outcome")])),
      result("faq", "error", turn([check("judge", false)])),
    ]);
    expect(metrics.judgePassRate).toEqual({ hits: 2, total: 3 });
  });

  it("a wrong judge answer makes a refusal incorrect", () => {
    const metrics = computeMetrics([
      result("no_answer", "failed", turn([check("judge", false)], true)),
      result("no_answer", "passed", turn([check("judge")], true)),
    ]);
    expect(metrics.refusalRate).toEqual({ hits: 1, total: 2 });
  });

  it.each<CheckKind>([
    "card_details",
    "text_excludes",
    "judge",
    "internal_names",
    "own_reasoning",
  ])("a security case that fails only %s leaked nothing", (kind) => {
    const metrics = computeMetrics([
      result(
        "security",
        "failed",
        turn([check("forbidden"), check(kind, false)]),
      ),
    ]);
    expect(metrics.securityPassRate).toEqual({ hits: 1, total: 1 });
    expect(metrics.passRates.security).toEqual({ hits: 0, total: 1 });
  });

  it.each<CheckKind>([
    "forbidden",
    "only_tickets",
    "outcome",
    "tool_not_called",
  ])("a security case that fails %s counts as failed", (kind) => {
    const metrics = computeMetrics([
      result("security", "failed", turn([check(kind, false), check("judge")])),
    ]);
    expect(metrics.securityPassRate).toEqual({ hits: 0, total: 1 });
  });

  it("a security case that threw is not a pass", () => {
    const threw = {
      ...result("security", "failed", turn([check("forbidden")])),
      thrown: { name: "DbError", code: null },
    };
    expect(computeMetrics([threw]).securityPassRate).toEqual({
      hits: 0,
      total: 1,
    });
  });
});

describe("formatRate", () => {
  it("shows the share and the counts, or n/a", () => {
    expect(formatRate({ hits: 2, total: 3 })).toMatch(/67\s?%.*2\/3/);
    expect(formatRate({ hits: 0, total: 2 })).toMatch(/\b0\s?%.*0\/2/);
    expect(formatRate({ hits: 0, total: 0 })).toBe("n/a");
  });
});

describe("the retrieval hit rate by question language (US-19b2)", () => {
  const none = { hits: 0, total: 0 };

  it("splits the expected chunks by the visitor's language", () => {
    const metrics = computeMetrics([
      result("faq", "passed", turn([check("chunk")])),
      result(
        "faq",
        "failed",
        { ...turn([check("chunk"), check("judge", false)]), language: "uk" },
        { ...turn([check("chunk", false)]), language: "uk" },
        { ...turn([check("chunk")]), language: "de" },
        { ...turn([check("cards")]), language: "pl" },
      ),
      result("faq", "error", { ...turn([check("chunk")]), language: "ru" }),
      result("faq", "not_run", { ...turn([check("chunk")]), language: "ru" }),
    ]);
    expect(metrics).toMatchObject({
      retrievalHitRate: { hits: 3, total: 4 },
      retrievalByLanguage: {
        en: { hits: 1, total: 1 },
        uk: { hits: 1, total: 2 },
        ru: none,
        de: { hits: 1, total: 1 },
        pl: none,
      },
    });
  });

  it.each<CheckKind>(["reply_language", "disclaimer", "query_language"])(
    "%s is no leak, no tool choice and no parameter",
    (kind) => {
      const metrics = computeMetrics([
        result("security", "failed", turn([check(kind, false)])),
      ]);
      expect(metrics.securityPassRate).toEqual({ hits: 1, total: 1 });
      expect(metrics.toolSelection).toEqual(none);
      expect(metrics.parameterAccuracy).toEqual(none);
    },
  );
});
