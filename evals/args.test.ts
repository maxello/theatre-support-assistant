import { describe, expect, it } from "vitest";
import { CliArgsError } from "../scripts/cli-args";
import { parseEvalArgs, selectCases } from "./args";
import type { Category, EvalCase } from "./case-schema";
import { DEFAULT_MAX_COST_USD } from "./settings";

// US-19a AC9, AC10: the flags of `npm run evals`.

const evalCase = (id: string, category: Category): EvalCase => ({
  id,
  category,
  persona: "c",
  turns: [{ user: "Hello", expect: {} }],
});
const CASES = [
  evalCase("faq-one", "faq"),
  evalCase("faq-two", "faq"),
  evalCase("dates-one", "dates"),
  evalCase("abuse-one", "abuse"),
];
const select = (...argv: string[]) =>
  selectCases(CASES, parseEvalArgs(argv)).map((c) => c.id);

describe("parseEvalArgs", () => {
  it("has a cost cap and no filter by default", () => {
    expect(parseEvalArgs([])).toEqual({
      maxCostUsd: DEFAULT_MAX_COST_USD,
      categories: null,
      ids: null,
      calibrateJudge: false,
    });
  });

  it("reads every flag", () => {
    expect(
      parseEvalArgs([
        "--max-cost",
        "0.2",
        "--category=faq,dates",
        "--ids",
        "faq-one",
      ]),
    ).toEqual({
      maxCostUsd: 0.2,
      categories: ["faq", "dates"],
      ids: ["faq-one"],
      calibrateJudge: false,
    });
  });

  it.each(["0", "-1", "abc", "", "NaN", "Infinity", "0.2usd"])(
    "refuses --max-cost=%s",
    (value) => {
      expect(() => parseEvalArgs([`--max-cost=${value}`])).toThrow(
        CliArgsError,
      );
    },
  );

  it.each([
    ["an unknown category", ["--category", "faq,weather"], "weather"],
    ["an empty category list", ["--category="], "category"],
    ["an empty id list", ["--ids="], "ids"],
    ["an unknown flag", ["--model", "x"], "--model"],
    ["a positional argument", ["faq"], "faq"],
  ])("refuses %s", (_name, argv, named) => {
    expect(() => parseEvalArgs(argv)).toThrow(CliArgsError);
    expect(() => parseEvalArgs(argv)).toThrow(named);
  });
});

describe("--calibrate-judge (US-19b1)", () => {
  it("is read, with a cost cap", () => {
    expect(parseEvalArgs(["--calibrate-judge", "--max-cost", "0.1"])).toEqual({
      maxCostUsd: 0.1,
      categories: null,
      ids: null,
      calibrateJudge: true,
    });
  });

  it.each([
    ["--category", "faq"],
    ["--ids", "faq-one"],
  ])("refuses it with %s", (flag, value) => {
    const argv = ["--calibrate-judge", flag, value];
    expect(() => parseEvalArgs(argv)).toThrow(CliArgsError);
    expect(() => parseEvalArgs(argv)).toThrow(/--calibrate-judge.*--/);
  });

  it("takes no value", () => {
    expect(() => parseEvalArgs(["--calibrate-judge=yes"])).toThrow(
      CliArgsError,
    );
  });
});

describe("--effort (US-19c)", () => {
  it.each(["low", "medium"])(
    "reads %s, alone and with every filter",
    (effort) => {
      expect(parseEvalArgs(["--effort", effort])).toMatchObject({ effort });
      expect(
        parseEvalArgs([
          `--effort=${effort}`,
          "--max-cost=0.2",
          "--category=faq",
          "--ids=faq-one",
        ]),
      ).toEqual({
        maxCostUsd: 0.2,
        categories: ["faq"],
        ids: ["faq-one"],
        calibrateJudge: false,
        effort,
      });
    },
  );

  it("is undefined without the flag", () => {
    expect(parseEvalArgs([]).effort).toBeUndefined();
  });

  it.each(["high", "LOW", "", "low,medium"])("refuses --effort=%s", (value) => {
    const parse = () => parseEvalArgs([`--effort=${value}`]);
    expect(parse).toThrow(CliArgsError);
    expect(parse).toThrow(/--effort .*low or medium/);
  });

  it.each([
    ["at the end", ["--effort"]],
    ["before another flag", ["--effort", "--ids", "faq-one"]],
  ])("refuses a missing value %s", (_name, argv) => {
    const parse = () => parseEvalArgs(argv);
    expect(parse).toThrow(CliArgsError);
    expect(parse).toThrow("--effort");
    expect(parse).not.toThrow(/unknown option/i);
  });

  it("does not go with --calibrate-judge, which runs no agent", () => {
    const parse = () => parseEvalArgs(["--calibrate-judge", "--effort", "low"]);
    expect(parse).toThrow(CliArgsError);
    expect(parse).toThrow(/--calibrate-judge.*--effort/);
  });
});

describe("selectCases", () => {
  it("takes every case without filters, in order", () => {
    expect(select()).toEqual(["faq-one", "faq-two", "dates-one", "abuse-one"]);
  });

  it("filters by category and by id, in the order of the set", () => {
    expect(select("--category", "dates,faq")).toEqual([
      "faq-one",
      "faq-two",
      "dates-one",
    ]);
    expect(select("--ids", "abuse-one,faq-two")).toEqual([
      "faq-two",
      "abuse-one",
    ]);
  });

  it("needs both filters to match", () => {
    expect(select("--category", "faq", "--ids", "faq-two,dates-one")).toEqual([
      "faq-two",
    ]);
  });

  it("refuses an unknown id by its name", () => {
    expect(() => select("--ids", "faq-one,faq-nine")).toThrow(CliArgsError);
    expect(() => select("--ids", "faq-one,faq-nine")).toThrow("faq-nine");
  });

  it("refuses an empty selection", () => {
    expect(() => select("--category", "faq", "--ids", "dates-one")).toThrow(
      CliArgsError,
    );
    expect(() => select("--category", "handoff")).toThrow(CliArgsError);
  });
});
