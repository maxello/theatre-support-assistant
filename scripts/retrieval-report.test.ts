import { describe, expect, it } from "vitest";
import { reportName } from "../evals/report";
import {
  renderRetrievalJson,
  renderRetrievalMarkdown,
  retrievalReportName,
  type RetrievalReport,
} from "./retrieval-report";

// US-19c AC4: the report files of `npm run retrieval:compare`.

const BASE: RetrievalReport = {
  startedAt: new Date("2027-03-01T10:15:30Z"),
  commit: "5c1c5290aa11bb22cc33dd44ee55ff6677889900",
  dirty: false,
  embedder: "ollama",
  indexVersion: 17,
  model: "ollama/mxbai-embed-large",
  threshold: 0.587,
  topK: 4,
  modes: [
    {
      mode: "fts",
      recall: { hits: 13, total: 27, rate: 13 / 27 },
      mrr: 0.4321,
      refusal: { hits: 7, total: 14, rate: 0.5 },
    },
    {
      mode: "vector",
      recall: { hits: 24, total: 27, rate: 24 / 27 },
      mrr: 0.8123,
      refusal: { hits: 11, total: 14, rate: 11 / 14 },
    },
    {
      mode: "hybrid",
      recall: { hits: 25, total: 27, rate: 25 / 27 },
      mrr: 0.8456,
      refusal: { hits: 6, total: 14, rate: 6 / 14 },
    },
  ],
  calibration: null,
};
const CALIBRATION: NonNullable<RetrievalReport["calibration"]> = {
  result: {
    threshold: 0.601,
    pairsHit: 22,
    pairsTotal: 28,
    offRefused: 10,
    offTotal: 14,
    noFtsRefused: 7,
    noFtsTotal: 7,
    offBest: 0.5712,
    offBestId: "off-weather-1",
    weakestPair: 0.6308,
  },
  ftsFound: ["off-pizza-1"],
  ftsRefused: ["off-weather-1", "off-tax-1"],
  sweep: [
    {
      threshold: 0.6308,
      pairsHit: 22,
      pairsTotal: 28,
      offRefused: 10,
      offTotal: 14,
      noFtsRefused: 7,
      noFtsTotal: 7,
    },
  ],
  bestSimilarities: [
    {
      id: "para-late-1",
      kind: "paraphrase",
      best: 0.7411,
      bestExpected: 0.7322,
      expectedRank: 2,
    },
  ],
};
const calibrated = (
  over: Partial<typeof CALIBRATION> = {},
): RetrievalReport => ({
  ...BASE,
  calibration: { ...CALIBRATION, ...over },
});
// An empty text fails on an assertion, not on a parse error.
function jsonOf(report: RetrievalReport) {
  const json = renderRetrievalJson(report);
  expect(json).toMatch(/^\{[\s\S]*\}\n$/);
  return JSON.parse(json);
}
const lineOf = (markdown: string, start: string) =>
  markdown.split("\n").find((line) => line.startsWith(start));

describe("retrievalReportName", () => {
  it("is a safe file name with the time, the commit and the embedder", () => {
    const name = retrievalReportName(BASE);
    expect(name).toMatch(/^[\w.-]+$/);
    for (const part of ["2027-03-01T10-15-30Z", "5c1c529", "ollama"]) {
      expect(name).toContain(part);
    }
  });

  it("collides neither with the other embedder nor with an eval report", () => {
    const names = [
      retrievalReportName(BASE),
      retrievalReportName({ ...BASE, embedder: "openai" }),
      reportName(BASE),
      `${reportName(BASE)}_low`,
      `${reportName(BASE)}_medium`,
      `${reportName(BASE)}_calibration`,
    ];
    expect(new Set(names).size).toBe(names.length);
    const later = new Date("2027-03-01T10:15:31Z");
    expect(retrievalReportName({ ...BASE, startedAt: later })).not.toBe(
      names[0],
    );
  });

  it("works without git", () => {
    const name = retrievalReportName({ ...BASE, commit: null });
    expect(name).toMatch(/^[\w.-]+$/);
    expect(name).not.toContain("null");
  });
});

describe("the comparison", () => {
  it("Markdown: the settings and one row per mode", () => {
    const markdown = renderRetrievalMarkdown(BASE);
    for (const part of [
      "2027-03-01T10:15:30",
      "Commit: 5c1c529",
      "FAQ index version: 17",
      "ollama/mxbai-embed-large",
      "0.587",
      "recall@4",
      "MRR",
      "Off-domain refused",
    ]) {
      expect(markdown).toContain(part);
    }
    expect(lineOf(markdown, "| fts |")).toBe(
      "| fts | 13/27 (0.48) | 0.432 | 7/14 (0.50) |",
    );
    expect(lineOf(markdown, "| vector |")).toBe(
      "| vector | 24/27 (0.89) | 0.812 | 11/14 (0.79) |",
    );
    expect(lineOf(markdown, "| hybrid |")).toBe(
      "| hybrid | 25/27 (0.93) | 0.846 | 6/14 (0.43) |",
    );
    expect(markdown).not.toMatch(/uncommitted|calibrat/i);
  });

  it("JSON: the same values, unrounded, and no calibration", () => {
    expect(jsonOf(BASE)).toEqual({
      startedAt: "2027-03-01T10:15:30.000Z",
      commit: BASE.commit,
      dirty: false,
      embedder: "ollama",
      indexVersion: 17,
      model: "ollama/mxbai-embed-large",
      threshold: 0.587,
      topK: 4,
      modes: BASE.modes,
      calibration: null,
    });
  });

  it("marks a dirty tree and a missing commit", () => {
    const dirty = { ...BASE, dirty: true };
    expect(renderRetrievalMarkdown(dirty)).toMatch(/uncommitted/i);
    expect(jsonOf(dirty).dirty).toBe(true);
    const markdown = renderRetrievalMarkdown({ ...BASE, commit: null });
    expect(markdown).toContain("Commit: unknown");
    expect(markdown).not.toContain("null");
  });
});

describe("the calibration", () => {
  it("Markdown: the threshold, what it rests on and the question ids", () => {
    const markdown = renderRetrievalMarkdown(calibrated());
    expect(markdown).toContain("## Calibration");
    for (const part of [
      "0.601",
      "0.5712",
      "0.6308",
      // L - H
      "0.0596",
      "22/28",
      "10/14",
      "7/7",
      "off-weather-1",
      "off-pizza-1",
      "off-tax-1",
    ]) {
      expect(markdown).toContain(part);
    }
  });

  it("JSON: the result, the ids, the sweep and the best similarities", () => {
    expect(jsonOf(calibrated()).calibration).toEqual(CALIBRATION);
  });

  it("says when there is no valid threshold", () => {
    const none = calibrated({ result: null });
    const markdown = renderRetrievalMarkdown(none);
    expect(markdown).toContain("## Calibration");
    expect(markdown).toMatch(/no valid threshold/i);
    expect(markdown).toContain("off-pizza-1");
    const { calibration } = jsonOf(none);
    expect(calibration.result).toBeNull();
    expect(calibration.ftsFound).toEqual(["off-pizza-1"]);
  });
});

describe("no text gets in", () => {
  const QUESTION = "zz-question: can I bring my dog?";
  const CHUNK = "zz-chunk: dogs are welcome.";
  // As if a caller passed whole question and chunk rows on.
  const leaky = <T extends object>(value: T): T => ({
    ...value,
    question: QUESTION,
    text: CHUNK,
  });
  const report = leaky<RetrievalReport>({
    ...BASE,
    modes: BASE.modes.map(leaky),
    calibration: leaky({
      ...CALIBRATION,
      result: leaky(CALIBRATION.result!),
      sweep: CALIBRATION.sweep.map(leaky),
      bestSimilarities: CALIBRATION.bestSimilarities.map(leaky),
    }),
  });

  it.each([
    ["Markdown", renderRetrievalMarkdown],
    ["JSON", renderRetrievalJson],
  ])("%s", (_name, render) => {
    const rendered = render(report);
    expect(rendered).toContain("off-weather-1");
    expect(rendered).not.toContain("zz-");
  });
});
