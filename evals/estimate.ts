// The cost estimate shown before the confirmation (US-19a AC8), worked out
// offline and priced like real calls (costMicros). Tokens are characters / 3,
// a cautious guess; the per-request numbers are assumptions until the first
// real runs show measured ones.

import { STATIC_SYSTEM_PROMPT } from "@/agent/prompt";
import type { AgentUsage } from "@/agent/run-agent";
import { MAX_ITERATIONS, MAX_TOKENS } from "@/agent/settings";
import { toToolDefinitions, type AnyAgentTool } from "@/agent/tools/registry";
import { costMicros } from "@/server/limits/cost";
import { EVALS_DATABASE_NAME } from "./settings";

export interface EstimateInput {
  userTurns: number;
  // Characters of the cached prefix: static prompt and tool definitions.
  prefixChars: number;
  // Characters the reindex may embed; null with the FTS backend.
  embeddingChars: number | null;
}

export interface Estimate {
  minRequests: number;
  maxRequests: number;
  likelyMicros: number;
  highMicros: number;
}

const CHARS_PER_TOKEN = 3;
const LIKELY = { requestsPerTurn: 2.5, input: 1_500, output: 300 };
const HIGH_INPUT = 8_000;
// One search query per request, at most.
const QUERY_TOKENS = 100;
// text-embedding-3-large, $0.13 per million tokens
// (https://developers.openai.com/api/docs/models/text-embedding-3-large,
// checked 2026-12-27), in nano-dollars per token.
const EMBEDDING_NANOS = 130;

const call = (over: Partial<AgentUsage>): AgentUsage => ({
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationInputTokens: 0,
  outputTokens: 0,
  ...over,
});

export function estimateRun({
  userTurns,
  prefixChars,
  embeddingChars,
}: EstimateInput): Estimate {
  const prefix = Math.ceil(prefixChars / CHARS_PER_TOKEN);
  const maxRequests = userTurns * MAX_ITERATIONS;
  const likelyRequests = Math.ceil(userTurns * LIKELY.requestsPerTurn);

  // One cache write, then reads.
  const likely = Array.from({ length: likelyRequests }, (_, i) =>
    call({
      ...(i === 0
        ? { cacheCreationInputTokens: prefix }
        : { cachedInputTokens: prefix }),
      inputTokens: LIKELY.input,
      outputTokens: LIKELY.output,
    }),
  );
  // No cache hit at all, and every reply as long as allowed.
  const high = Array.from({ length: maxRequests }, () =>
    call({
      cacheCreationInputTokens: prefix,
      inputTokens: HIGH_INPUT,
      outputTokens: MAX_TOKENS,
    }),
  );
  const embeddings = (requests: number) =>
    embeddingChars === null
      ? 0
      : Math.ceil(
          ((embeddingChars / CHARS_PER_TOKEN + requests * QUERY_TOKENS) *
            EMBEDDING_NANOS) /
            1000,
        );
  return {
    minRequests: userTurns,
    maxRequests,
    likelyMicros: costMicros(likely) + embeddings(likelyRequests),
    highMicros: costMicros(high) + embeddings(maxRequests),
  };
}

// Two decimals, or four below a cent.
export const formatUsd = (micros: number): string => {
  const usd = micros / 1_000_000;
  return `$${usd.toFixed(usd > 0 && usd < 0.01 ? 4 : 2)}`;
};

export const formatEstimate = (
  estimate: Estimate,
  run: {
    cases: number;
    userTurns: number;
    maxCostUsd: number;
    model: string;
    faqBackend: string;
  },
): string =>
  [
    `Evals: ${run.cases} cases, ${run.userTurns} user turns, model ${run.model}, FAQ backend ${run.faqBackend}.`,
    `Requests: ${estimate.minRequests} to ${estimate.maxRequests}.`,
    `Estimated cost: about ${formatUsd(estimate.likelyMicros)}, pessimistic ${formatUsd(estimate.highMicros)}.`,
    `No new case starts once ${formatUsd(Math.round(run.maxCostUsd * 1_000_000))} is spent (--max-cost).`,
    `The database ${EVALS_DATABASE_NAME} will be migrated, cleaned, seeded and reindexed.`,
  ].join("\n");

// Characters of what the estimate prices: the cached prefix as it is sent,
// and what a reindex embeds at most (hybrid only).
export function measureSizes(
  tools: readonly AnyAgentTool[],
  embedded: readonly string[] | null,
): Pick<EstimateInput, "prefixChars" | "embeddingChars"> {
  return {
    prefixChars:
      STATIC_SYSTEM_PROMPT.length +
      JSON.stringify(toToolDefinitions(tools)).length,
    embeddingChars:
      embedded === null
        ? null
        : embedded.reduce((sum, text) => sum + text.length, 0),
  };
}
