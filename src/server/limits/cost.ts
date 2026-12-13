// Model cost (Decision log "Model cost accounting", "US-9a plan review").
// Claude Haiku 5.5 prices from Anthropic's pricing page
// (https://platform.claude.com/docs/en/about-claude/pricing, checked
// 2026-12-13), in nano-dollars per token ($/MTok × 1000):
//   prompts up to 100,000 tokens: input $0.10, 5-minute cache write $0.125,
//   cache hit $0.01, output $0.50;
//   prompts over 100,000 tokens: $0.50, $0.625, $0.05, $2.50.
// A call's prompt length counts all its input tokens (input, cache reads and
// cache writes), and each call is priced on its own. The agent's prompt uses
// 5-minute cache writes (`cache_control: { type: "ephemeral" }`). The turn's
// exact cost is rounded up to whole micro-dollars.

import type { AgentUsage } from "@/agent/run-agent";

interface Prices {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

export const HAIKU_5_5_PRICES: Prices = {
  input: 100,
  cacheRead: 10,
  cacheWrite: 125,
  output: 500,
};

export const HAIKU_5_5_LONG_PROMPT_PRICES: Prices = {
  input: 500,
  cacheRead: 50,
  cacheWrite: 625,
  output: 2500,
};

export const LONG_PROMPT_THRESHOLD = 100_000;

function callNanos(call: AgentUsage): number {
  const prompt =
    call.inputTokens + call.cachedInputTokens + call.cacheCreationInputTokens;
  const prices =
    prompt > LONG_PROMPT_THRESHOLD
      ? HAIKU_5_5_LONG_PROMPT_PRICES
      : HAIKU_5_5_PRICES;
  return (
    call.inputTokens * prices.input +
    call.cachedInputTokens * prices.cacheRead +
    call.cacheCreationInputTokens * prices.cacheWrite +
    call.outputTokens * prices.output
  );
}

export function costMicros(calls: readonly AgentUsage[]): number {
  const nanos = calls.reduce((sum, call) => sum + callNanos(call), 0);
  return Math.ceil(nanos / 1000);
}
