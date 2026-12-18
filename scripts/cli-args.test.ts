import { describe, expect, it } from "vitest";
import { CliArgsError, parseCompareArgs, parseReindexArgs } from "./cli-args";

// US-14b AC2, AC3 (plan A1, A2): `npm run reindex` selects an embedder only
// with --embedder=ollama (never the stub); without flags it behaves as
// before. `npm run retrieval:compare` takes only --calibrate.

function failure(parse: () => unknown): unknown {
  try {
    parse();
  } catch (error) {
    return error;
  }
  throw new Error("expected a CliArgsError");
}

describe("parseReindexArgs", () => {
  it("A1: no flags select no embedder", () => {
    expect(parseReindexArgs([])).toEqual({ embedder: null });
  });

  it("A1: --embedder=ollama selects Ollama", () => {
    expect(parseReindexArgs(["--embedder=ollama"])).toEqual({
      embedder: "ollama",
    });
  });

  it.each([
    ["the stub", ["--embedder=stub"]],
    ["an empty value", ["--embedder="]],
    ["another value", ["--embedder=openai"]],
    ["no value", ["--embedder"]],
    ["an unknown flag", ["--now=x"]],
    ["a positional argument", ["ollama"]],
  ])("A1: rejects %s", (_label, argv) => {
    expect(failure(() => parseReindexArgs(argv))).toBeInstanceOf(CliArgsError);
  });
});

describe("parseCompareArgs", () => {
  it("A2: no flags: the comparison table only", () => {
    expect(parseCompareArgs([])).toEqual({ calibrate: false });
  });

  it("A2: --calibrate adds the calibration", () => {
    expect(parseCompareArgs(["--calibrate"])).toEqual({ calibrate: true });
  });

  it.each([
    ["an unknown flag", ["--embedder=ollama"]],
    ["a value for --calibrate", ["--calibrate=yes"]],
    ["a positional argument", ["calibrate"]],
  ])("A2: rejects %s", (_label, argv) => {
    expect(failure(() => parseCompareArgs(argv))).toBeInstanceOf(CliArgsError);
  });
});
