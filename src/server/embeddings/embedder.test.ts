import { describe, expect, it, vi } from "vitest";
import {
  EmbedderConfigError,
  EmbedderOutputError,
  embedTexts,
  type Embedder,
} from "./embedder";

// US-14a AC2 (plan E1-E9, D3): embedTexts validates the embedder's config
// and output: one vector per input, finite values, one dimension per batch,
// at least one dimension, no all-zero vector; threshold in (0, 1]; an empty
// batch makes no call.

const TEXTS = ["first secret text", "second secret text"];

function fake(
  output: number[][] | (() => number[][]),
  config: Partial<Pick<Embedder, "model" | "threshold">> = {},
) {
  const embed = vi.fn(async () =>
    typeof output === "function" ? output() : output,
  );
  const embedder: Embedder = {
    model: config.model ?? "fake",
    threshold: config.threshold ?? 0.5,
    embed,
  };
  return { embedder, embed };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

describe("embedTexts: output validation", () => {
  it.each([
    ["fewer", [[1, 0]]],
    [
      "more",
      [
        [1, 0],
        [0, 1],
        [1, 1],
      ],
    ],
  ])(
    "E1: %s vectors than inputs are rejected with EmbedderOutputError",
    async (_label, output) => {
      const { embedder } = fake(output);
      const error = await rejection(embedTexts(embedder, TEXTS, "document"));
      expect(error).toBeInstanceOf(EmbedderOutputError);
    },
  );

  it.each([
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
  ])("E2: a %s value is rejected", async (_label, value) => {
    const { embedder } = fake([
      [1, 0],
      [value, 1],
    ]);
    const error = await rejection(embedTexts(embedder, TEXTS, "document"));
    expect(error).toBeInstanceOf(EmbedderOutputError);
  });

  it("E3: mixed dimensions in one batch are rejected", async () => {
    const { embedder } = fake([
      [1, 0],
      [1, 0, 0],
    ]);
    const error = await rejection(embedTexts(embedder, TEXTS, "document"));
    expect(error).toBeInstanceOf(EmbedderOutputError);
  });

  it("E4: an empty vector is rejected", async () => {
    const { embedder } = fake([[]]);
    const error = await rejection(embedTexts(embedder, ["one"], "query"));
    expect(error).toBeInstanceOf(EmbedderOutputError);
  });

  it("E5: an all-zero vector is rejected", async () => {
    const { embedder } = fake([
      [1, 0],
      [0, 0],
    ]);
    const error = await rejection(embedTexts(embedder, TEXTS, "document"));
    expect(error).toBeInstanceOf(EmbedderOutputError);
  });

  it("E6: an empty batch returns [] and makes no call", async () => {
    const { embedder, embed } = fake([[1]]);
    expect(await embedTexts(embedder, [], "document")).toEqual([]);
    expect(embed).not.toHaveBeenCalled();
  });

  it("E8: valid output passes unchanged and the purpose is forwarded", async () => {
    const output = [
      [0.5, -1, 1e-7],
      [0, 0, 2],
    ];
    const { embedder, embed } = fake(output);
    expect(await embedTexts(embedder, TEXTS, "query")).toEqual(output);
    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed).toHaveBeenCalledWith(TEXTS, "query");
  });

  it("E10: the caller's signal is forwarded (US-14c)", async () => {
    const { embedder, embed } = fake([[1, 0]]);
    const { signal } = new AbortController();
    await embedTexts(embedder, ["one"], "query", { signal });
    expect(embed).toHaveBeenCalledWith(["one"], "query", { signal });
  });

  it("E9: no error message contains the input texts", async () => {
    const outputs: number[][][] = [
      [[1, 0]],
      [
        [1, 0],
        [Number.NaN, 0],
      ],
      [
        [1, 0],
        [1, 0, 0],
      ],
      [[], []],
      [
        [0, 0],
        [1, 0],
      ],
    ];
    for (const output of outputs) {
      const { embedder } = fake(output);
      const error = await rejection(embedTexts(embedder, TEXTS, "document"));
      expect(error).toBeInstanceOf(EmbedderOutputError);
      expect((error as Error).message).not.toContain("secret");
    }
  });
});

describe("embedTexts: config validation", () => {
  it.each([
    ["0", 0],
    ["-0.1", -0.1],
    ["1.1", 1.1],
    ["NaN", Number.NaN],
  ])("E7: threshold %s is rejected", async (_label, threshold) => {
    const { embedder, embed } = fake([[1]], { threshold });
    const error = await rejection(embedTexts(embedder, ["one"], "query"));
    expect(error).toBeInstanceOf(EmbedderConfigError);
    expect(embed).not.toHaveBeenCalled();
  });

  it("E7: threshold 1 is accepted", async () => {
    const { embedder } = fake([[1]], { threshold: 1 });
    expect(await embedTexts(embedder, ["one"], "query")).toEqual([[1]]);
  });

  it("E7: an empty model id is rejected", async () => {
    const { embedder } = fake([[1]], { model: "" });
    const error = await rejection(embedTexts(embedder, ["one"], "query"));
    expect(error).toBeInstanceOf(EmbedderConfigError);
  });
});
