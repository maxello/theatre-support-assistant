import { describe, expect, it } from "vitest";
import type { AgentUsage } from "@/agent/run-agent";
import { costMicros } from "./cost";

// US-9a AC7: cost from API usage with Haiku 5.5 prices (Anthropic pricing
// page, checked 2026-12-13; plan "Verified sources"). Per MTok, prompts up to
// 100,000 tokens: input $0.10, 5-minute cache write $0.125, cache hit $0.01,
// output $0.50; prompts over 100,000 tokens (input + cache reads + cache
// writes, per call): $0.50 / $0.625 / $0.05 / $2.50. The turn's exact cost is
// rounded up to whole micro-dollars (Decision log "US-9a plan review").

const call = (usage: Partial<AgentUsage>): AgentUsage => ({
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationInputTokens: 0,
  outputTokens: 0,
  ...usage,
});

describe("costMicros", () => {
  it("is 0 without calls or tokens", () => {
    expect(costMicros([])).toBe(0);
    expect(costMicros([call({})])).toBe(0);
  });

  it("prices each kind of token", () => {
    // 3000 × 0.1 + 4000 × 0.01 + 1000 × 0.125 + 500 × 0.5 = 715 µ$
    expect(
      costMicros([
        call({
          inputTokens: 3000,
          cachedInputTokens: 4000,
          cacheCreationInputTokens: 1000,
          outputTokens: 500,
        }),
      ]),
    ).toBe(715);
  });

  it.each([
    ["input", { inputTokens: 1_000_000 }, 100_000],
    ["cache read", { cachedInputTokens: 1_000_000 }, 10_000],
    ["cache write", { cacheCreationInputTokens: 1_000_000 }, 125_000],
    ["output", { outputTokens: 1_000_000 }, 500_000],
  ])("prices 1M %s tokens at the per-MTok rate", (_, usage, micros) => {
    // A single 1M-token prompt is over the threshold, so these use one
    // token per call to stay in the base tier.
    const calls = Array.from({ length: 1000 }, () =>
      call(
        Object.fromEntries(
          Object.entries(usage).map(([key, value]) => [key, value / 1000]),
        ),
      ),
    );
    expect(costMicros(calls)).toBe(micros);
  });

  it("rounds the turn up to a whole micro-dollar", () => {
    expect(costMicros([call({ inputTokens: 1 })])).toBe(1);
    expect(costMicros([call({ cachedInputTokens: 1 })])).toBe(1);
    expect(costMicros([call({ inputTokens: 11 })])).toBe(2);
  });

  it("sums the calls before rounding", () => {
    // 5 × 0.1 µ$ = 0.5 µ$ per call; two calls = 1 µ$, not 2.
    expect(
      costMicros([call({ inputTokens: 5 }), call({ inputTokens: 5 })]),
    ).toBe(1);
  });

  it("keeps a prompt of exactly 100,000 tokens in the base tier", () => {
    // 60,000 + 30,000 + 10,000 = 100,000 prompt tokens.
    expect(
      costMicros([
        call({
          inputTokens: 60_000,
          cachedInputTokens: 30_000,
          cacheCreationInputTokens: 10_000,
          outputTokens: 1000,
        }),
      ]),
    ).toBe(6000 + 300 + 1250 + 500);
  });

  it("prices a call whose prompt is over 100,000 tokens at the higher tier", () => {
    // 60,001 + 30,000 + 10,000 = 100,001 prompt tokens: every token of the
    // call, output included, at the long-prompt prices.
    // 60,001 × 0.5 + 30,000 × 0.05 + 10,000 × 0.625 + 1000 × 2.5
    // = 30,000.5 + 1500 + 6250 + 2500 = 40,250.5 → 40,251 µ$
    expect(
      costMicros([
        call({
          inputTokens: 60_001,
          cachedInputTokens: 30_000,
          cacheCreationInputTokens: 10_000,
          outputTokens: 1000,
        }),
      ]),
    ).toBe(40_251);
  });

  it("prices each call by its own prompt length", () => {
    // Together the calls are over 100,000 prompt tokens, each alone is not.
    expect(
      costMicros([
        call({ inputTokens: 60_000 }),
        call({ inputTokens: 60_000 }),
      ]),
    ).toBe(12_000);
  });
});
