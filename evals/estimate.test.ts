import { describe, expect, it } from "vitest";
import { estimateRun, formatEstimate } from "./estimate";

// US-19a AC8: the estimate shown before the confirmation. The expected
// numbers are worked out by hand from the plan's assumptions and the Haiku
// prices (nano-dollars per token: input 100, cache read 10, write 125,
// output 500; OpenAI embeddings 130).

const FTS = { userTurns: 19, prefixChars: 29_250, embeddingChars: null };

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
        maxCostUsd: 0.3,
        model: "claude-haiku-5-5",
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
