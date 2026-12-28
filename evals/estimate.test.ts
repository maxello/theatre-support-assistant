import { describe, expect, it } from "vitest";
import { estimateJudge, estimateRun, formatEstimate } from "./estimate";

// US-19a AC8: the estimate shown before the confirmation. The expected
// numbers are worked out by hand from the plan's assumptions and the Haiku
// prices (nano-dollars per token: input 100, cache read 10, write 125,
// output 500; OpenAI embeddings 130).

const FTS = {
  userTurns: 19,
  judgedTurns: 0,
  prefixChars: 29_250,
  embeddingChars: null,
};

describe("estimateRun", () => {
  it("counts 1 to 6 requests per user turn", () => {
    expect(estimateRun(FTS)).toMatchObject({
      minRequests: 19,
      maxRequests: 114,
    });
    expect(estimateRun({ ...FTS, userTurns: 1 })).toMatchObject({
      minRequests: 1,
      maxRequests: 6,
    });
  });

  it("prices the likely and the pessimistic run", () => {
    // 9,750 prefix tokens. Likely: 48 requests, one write, 47 reads:
    // 1,218,750 + 47 × 97,500 + 48 × (150,000 + 150,000) nanos.
    // High: 114 × (9,750 × 125 + 8,000 × 100 + 4,096 × 500) nanos.
    expect(estimateRun(FTS)).toMatchObject({
      likelyMicros: 20_202,
      highMicros: 463_610,
    });
  });

  it("adds embeddings only with hybrid", () => {
    const fts = estimateRun(FTS);
    const hybrid = estimateRun({ ...FTS, embeddingChars: 3_900 });
    // (1,300 + 100 per request) tokens × 130 nanos: 793 and 1,651 micros.
    expect(hybrid.likelyMicros - fts.likelyMicros).toBeGreaterThanOrEqual(793);
    expect(hybrid.likelyMicros - fts.likelyMicros).toBeLessThanOrEqual(794);
    expect(hybrid.highMicros - fts.highMicros).toBeGreaterThanOrEqual(1_651);
    expect(hybrid.highMicros - fts.highMicros).toBeLessThanOrEqual(1_652);
  });
});

describe("the judge in the estimate (US-19b1)", () => {
  it("adds 1 to 2 requests per judged turn, and their price", () => {
    // Likely: 21 × (2,000 × 100 + 600 × 500) nanos on top of 20,201,250.
    // High: 42 × (8,000 × 100 + 4,096 × 500) nanos on top of 463,609,500.
    expect(estimateRun({ ...FTS, judgedTurns: 21 })).toEqual({
      minRequests: 40,
      maxRequests: 156,
      likelyMicros: 30_702,
      highMicros: 583_226,
    });
  });

  it("prices a calibration of 12 replies on its own", () => {
    expect(estimateJudge(12)).toEqual({
      minRequests: 12,
      maxRequests: 24,
      likelyMicros: 6_000,
      highMicros: 68_352,
    });
  });

  it("names the judged turns", () => {
    const text = formatEstimate(estimateRun({ ...FTS, judgedTurns: 7 }), {
      cases: 17,
      userTurns: 19,
      judgedTurns: 7,
      maxCostUsd: 0.5,
      model: "claude-haiku-5-5",
      effort: "low",
      faqBackend: "fts",
    });
    expect(text).toMatch(/7 .*judge/);
  });
});

describe("formatEstimate", () => {
  it("names the cases, requests, costs, cap, model and backend", () => {
    const text = formatEstimate(
      {
        minRequests: 19,
        maxRequests: 114,
        likelyMicros: 20_202,
        highMicros: 463_610,
      },
      {
        cases: 17,
        userTurns: 19,
        judgedTurns: 0,
        maxCostUsd: 0.3,
        model: "claude-haiku-5-5",
        effort: "low",
        faqBackend: "hybrid",
      },
    );
    for (const part of [
      "17",
      "19",
      "114",
      "$0.02",
      "$0.46",
      "$0.30",
      "claude-haiku-5-5",
      "hybrid",
    ]) {
      expect(text).toContain(part);
    }
  });
});

it("the confirmation names the agent's effort (US-19c)", () => {
  const text = formatEstimate(estimateRun({ ...FTS, judgedTurns: 7 }), {
    cases: 17,
    userTurns: 19,
    judgedTurns: 7,
    maxCostUsd: 0.5,
    model: "claude-haiku-5-5",
    effort: "medium",
    faqBackend: "fts",
  });
  expect(text).toContain("effort medium");
});
