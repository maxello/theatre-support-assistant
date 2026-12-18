import { describe, expect, it } from "vitest";
import {
  bestSimilarities,
  calibrateThreshold,
  evaluateThreshold,
  formatBestSimilarityTable,
  formatModeTable,
  formatSweepTable,
  meanReciprocalRank,
  recallAtK,
  refusalRate,
  sweep,
  type SimilarityRow,
} from "./retrieval-metrics";

// US-14b AC6, AC7 (plan M1-M9): recall by the reindex check rule, MRR,
// off-domain refusal rate, the threshold sweep and calibration by Decision
// log "US-14b scope" (3) and the tech lead's step-1 answer 4, and the
// printed tables (ids only).

describe("recallAtK (the check rule)", () => {
  const results = [
    { expectedIds: ["a"], rankedIds: ["a", "b"] }, // all found
    { expectedIds: ["a", "b"], rankedIds: ["a", "c"] }, // one of two
    { expectedIds: ["a"], rankedIds: ["b"] }, // none found
    { expectedIds: ["a"], rankedIds: [] }, // empty result
    { expectedIds: ["a"], rankedIds: ["b", "c", "a"] }, // beyond k
  ];

  it("M1: a question counts only if every expected id is in its top k", () => {
    expect(recallAtK(results, 2)).toEqual({ hits: 1, total: 5, rate: 0.2 });
  });

  it("M1: with both expected ids in the top k the question counts", () => {
    expect(
      recallAtK([{ expectedIds: ["a", "b"], rankedIds: ["b", "a"] }], 2),
    ).toEqual({ hits: 1, total: 1, rate: 1 });
  });

  it("M1: the result is cut to k", () => {
    expect(recallAtK([results[4]], 3)).toEqual({ hits: 1, total: 1, rate: 1 });
  });
});

describe("meanReciprocalRank", () => {
  it("M2: 1/rank of the first expected id in the top k, 0 otherwise; order taken as given", () => {
    const mrr = meanReciprocalRank(
      [
        { expectedIds: ["a"], rankedIds: ["a", "b"] }, // 1
        // b and a may tie: the order is already resolved, never re-sorted.
        { expectedIds: ["a"], rankedIds: ["b", "a"] }, // 1/2
        { expectedIds: ["a"], rankedIds: ["b", "c", "a"] }, // beyond k: 0
        { expectedIds: ["a"], rankedIds: [] }, // 0
        { expectedIds: ["x", "y"], rankedIds: ["y", "x"] }, // the earlier: 1
      ],
      2,
    );
    expect(mrr).toBeCloseTo(0.5, 12);
  });

  it("M2: no expected id found gives 0", () => {
    expect(
      meanReciprocalRank([{ expectedIds: ["a"], rankedIds: ["b", "c"] }], 4),
    ).toBe(0);
  });
});

describe("refusalRate", () => {
  it("M3: the share of off-domain questions with no hits; one hit is not a refusal", () => {
    expect(refusalRate([[], ["x"], []])).toEqual({
      hits: 2,
      total: 3,
      rate: 2 / 3,
    });
  });
});

describe("empty inputs", () => {
  it("M4: no questions give null", () => {
    expect(recallAtK([], 4)).toBeNull();
    expect(meanReciprocalRank([], 4)).toBeNull();
    expect(refusalRate([])).toBeNull();
  });
});

// k = 2. Pairs: (p1, a), (p2, c), (p2, d), (p3, f): 4. c is third in p2's
// ranking, so it never counts. Off-domain bests: 0.65 and 0.55.
const K = 2;
const ROWS: SimilarityRow[] = [
  {
    id: "para-p-1",
    kind: "paraphrase",
    expectedIds: ["a"],
    similarities: [
      { id: "a", similarity: 0.9 },
      { id: "b", similarity: 0.5 },
    ],
  },
  {
    id: "para-p-2",
    kind: "paraphrase",
    expectedIds: ["c", "d"],
    similarities: [
      { id: "d", similarity: 0.8 },
      { id: "e", similarity: 0.79 },
      { id: "c", similarity: 0.7 },
    ],
  },
  {
    id: "para-p-3",
    kind: "paraphrase",
    expectedIds: ["f"],
    similarities: [
      { id: "f", similarity: 0.6 },
      { id: "a", similarity: 0.4 },
    ],
  },
  {
    id: "off-o-1",
    kind: "off-domain",
    similarities: [
      { id: "x", similarity: 0.65 },
      { id: "y", similarity: 0.3 },
    ],
  },
  {
    id: "off-o-2",
    kind: "off-domain",
    similarities: [{ id: "z", similarity: 0.55 }],
  },
];
// FTS refuses both off-domain questions unless a test says otherwise.
const BOTH = new Set(["off-o-1", "off-o-2"]);
// Only off-o-2 has no FTS hit: off-o-1 is found by FTS.
const ONLY_O2 = new Set(["off-o-2"]);
const row = (
  threshold: number,
  pairsHit: number,
  offRefused: number,
  noFts: { refused: number; total: number } = { refused: offRefused, total: 2 },
) => ({
  threshold,
  pairsHit,
  pairsTotal: 4,
  offRefused,
  offTotal: 2,
  noFtsRefused: noFts.refused,
  noFtsTotal: noFts.total,
});

describe("evaluateThreshold", () => {
  it("M5: a pair at exactly the threshold counts", () => {
    expect(evaluateThreshold(ROWS, K, 0.8, BOTH)).toEqual(row(0.8, 2, 2));
  });

  it("M5: an off-domain best equal to the threshold is not refused", () => {
    expect(evaluateThreshold(ROWS, K, 0.65, BOTH)).toEqual(row(0.65, 2, 1));
  });

  it("M5: a pair beyond rank k never counts", () => {
    expect(evaluateThreshold(ROWS, K, 0.3, BOTH)).toEqual(row(0.3, 3, 0));
  });

  it("M5: refusals are also counted over the off-domain questions FTS refuses", () => {
    // At 0.6 off-o-1 (0.65) passes, off-o-2 (0.55) is refused.
    expect(evaluateThreshold(ROWS, K, 0.6, ONLY_O2)).toEqual(
      row(0.6, 3, 1, { refused: 1, total: 1 }),
    );
    expect(evaluateThreshold(ROWS, K, 0.6, new Set())).toEqual(
      row(0.6, 3, 1, { refused: 0, total: 0 }),
    );
  });
});

describe("sweep", () => {
  it("M7: one row per observed similarity, highest first, with both refusal counts", () => {
    const one = (refused: number) => ({ refused, total: 1 });
    expect(sweep(ROWS, K, ONLY_O2)).toEqual([
      row(0.9, 1, 2, one(1)),
      row(0.8, 2, 2, one(1)),
      row(0.79, 2, 2, one(1)),
      row(0.7, 2, 2, one(1)),
      row(0.65, 2, 1, one(1)),
      row(0.6, 3, 1, one(1)),
      row(0.55, 3, 0, one(0)),
      row(0.5, 3, 0, one(0)),
      row(0.4, 3, 0, one(0)),
      row(0.3, 3, 0, one(0)),
    ]);
  });
});

describe("calibrateThreshold", () => {
  const pairAndOff = (pair: number, off: number): SimilarityRow[] => [
    {
      id: "para-p-1",
      kind: "paraphrase",
      expectedIds: ["a"],
      similarities: [{ id: "a", similarity: pair }],
    },
    {
      id: "off-o-1",
      kind: "off-domain",
      similarities: [{ id: "x", similarity: off }],
    },
  ];
  const O1 = new Set(["off-o-1"]);

  it("M5: the midpoint of the highest off-domain best and the weakest counted pair", () => {
    // FTS refuses both. Valid candidates 0.9, 0.8, 0.79 and 0.7 refuse both
    // off-domain questions; the most pairs (2) is first reached at 0.8,
    // where (p1, a) 0.9 and (p2, d) 0.8 count: L = 0.8. H = 0.65.
    expect(calibrateThreshold(ROWS, K, BOTH)).toEqual({
      ...row(0.725, 2, 2),
      offBest: 0.65,
      offBestId: "off-o-1",
      weakestPair: 0.8,
    });
  });

  it("M5: an off-domain question FTS finds does not set H, even with the highest similarity", () => {
    // Only off-o-2 (0.55) constrains: candidates 0.9 to 0.6 refuse it; the
    // most pairs (3) is at 0.6, where a 0.9, d 0.8 and f 0.6 count: L = 0.6.
    // (0.55 + 0.6) / 2 = 0.575; off-o-1 (0.65) is not refused there.
    expect(calibrateThreshold(ROWS, K, ONLY_O2)).toEqual({
      ...row(0.575, 3, 1, { refused: 1, total: 1 }),
      offBest: 0.55,
      offBestId: "off-o-2",
      weakestPair: 0.6,
    });
  });

  it("M5: null when no candidate above every FTS-refused off-domain best keeps a pair", () => {
    expect(calibrateThreshold(pairAndOff(0.5, 0.9), K, O1)).toBeNull();
  });

  it("M5: null when FTS finds every off-domain question (H is undefined)", () => {
    expect(calibrateThreshold(ROWS, K, new Set())).toBeNull();
  });

  it("M6: the midpoint is rounded to 3 decimals", () => {
    // (0.7 + 0.71234) / 2 = 0.70617.
    expect(calibrateThreshold(pairAndOff(0.71234, 0.7), K, O1)).toEqual({
      threshold: 0.706,
      pairsHit: 1,
      pairsTotal: 1,
      offRefused: 1,
      offTotal: 1,
      noFtsRefused: 1,
      noFtsTotal: 1,
      offBest: 0.7,
      offBestId: "off-o-1",
      weakestPair: 0.71234,
    });
  });

  it("M6: null when the gap is too small for 3 decimals", () => {
    // (0.7121 + 0.7124) / 2 = 0.71225 rounds to 0.712, at or below the
    // off-domain best 0.7121: it would not refuse that question.
    expect(calibrateThreshold(pairAndOff(0.7124, 0.7121), K, O1)).toBeNull();
  });
});

describe("bestSimilarities", () => {
  it("M9: the top similarity, the best expected one and the first expected rank", () => {
    expect(
      bestSimilarities([
        ROWS[1],
        ROWS[3],
        {
          id: "para-p-9",
          kind: "paraphrase",
          expectedIds: ["q"],
          similarities: [{ id: "a", similarity: 0.4 }],
        },
        { id: "off-o-9", kind: "off-domain", similarities: [] },
      ]),
    ).toEqual([
      {
        id: "para-p-2",
        kind: "paraphrase",
        best: 0.8,
        bestExpected: 0.8,
        expectedRank: 1,
      },
      {
        id: "off-o-1",
        kind: "off-domain",
        best: 0.65,
        bestExpected: null,
        expectedRank: null,
      },
      {
        id: "para-p-9",
        kind: "paraphrase",
        best: 0.4,
        bestExpected: null,
        expectedRank: null,
      },
      {
        id: "off-o-9",
        kind: "off-domain",
        best: null,
        bestExpected: null,
        expectedRank: null,
      },
    ]);
  });

  it("M9: the expected rank is the first expected id's place in the whole ranking", () => {
    const [best] = bestSimilarities([
      {
        id: "para-p-1",
        kind: "paraphrase",
        expectedIds: ["c"],
        similarities: [
          { id: "a", similarity: 0.9 },
          { id: "b", similarity: 0.8 },
          { id: "c", similarity: 0.7 },
        ],
      },
    ]);
    expect(best).toMatchObject({
      best: 0.9,
      bestExpected: 0.7,
      expectedRank: 3,
    });
  });
});

describe("tables", () => {
  it("M8: the mode table", () => {
    expect(
      formatModeTable(
        [
          {
            mode: "fts",
            recall: { hits: 18, total: 25, rate: 0.72 },
            mrr: 0.64,
            refusal: { hits: 6, total: 10, rate: 0.6 },
          },
          {
            mode: "vector",
            recall: { hits: 20, total: 25, rate: 0.8 },
            mrr: 0.7333,
            refusal: { hits: 10, total: 10, rate: 1 },
          },
          { mode: "hybrid", recall: null, mrr: null, refusal: null },
        ],
        4,
      ),
    ).toBe(
      [
        "mode    recall@4      MRR    off-domain refused",
        "fts     18/25 (0.72)  0.640  6/10 (0.60)",
        "vector  20/25 (0.80)  0.733  10/10 (1.00)",
        "hybrid  –             –      –",
      ].join("\n"),
    );
  });

  it("M8: the sweep table", () => {
    expect(
      formatSweepTable([
        {
          threshold: 0.81234,
          pairsHit: 3,
          pairsTotal: 4,
          offRefused: 2,
          offTotal: 2,
          noFtsRefused: 1,
          noFtsTotal: 1,
        },
        {
          threshold: 0.75,
          pairsHit: 4,
          pairsTotal: 4,
          offRefused: 1,
          offTotal: 2,
          noFtsRefused: 0,
          noFtsTotal: 1,
        },
      ]),
    ).toBe(
      [
        "threshold  pairs hit  off-domain refused  no-FTS off-domain refused",
        "0.8123     3/4        2/2                 1/1",
        "0.7500     4/4        1/2                 0/1",
      ].join("\n"),
    );
  });

  it("M8: the best-similarity table names ids only", () => {
    expect(
      formatBestSimilarityTable([
        {
          id: "para-a-1",
          kind: "paraphrase",
          best: 0.8123,
          bestExpected: 0.8123,
          expectedRank: 1,
        },
        {
          id: "off-x-1",
          kind: "off-domain",
          best: 0.61,
          bestExpected: null,
          expectedRank: null,
        },
      ]),
    ).toBe(
      [
        "id        kind        best    best expected  expected rank",
        "para-a-1  paraphrase  0.8123  0.8123         1",
        "off-x-1   off-domain  0.6100  –              –",
      ].join("\n"),
    );
  });
});
