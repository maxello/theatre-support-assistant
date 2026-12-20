// Deterministic stub embedder: test-only; no factory, env var or script may
// select it (Decision log "Hybrid retrieval plan"; US-14a), and ESLint
// forbids importing it outside test files (US-14c).
//
// A text's vector is [BIAS, n1, n2, …]: one axis per topic, in the order of
// `topics`, holding how many of the text's words (lowercase letter runs)
// are that topic's words. The constant bias axis keeps every vector
// non-zero; a text with no topic word gets only the bias, so it stays far
// from topic texts (and matches other bias-only texts exactly). Tests pick
// the topics, so they decide which texts end up close to each other.

import type { EmbedPurpose, Embedder } from "./embedder";

export interface StubEmbedCall {
  texts: string[];
  purpose: EmbedPurpose;
}

export interface StubEmbedderOptions {
  model?: string;
  threshold?: number;
  // Topic name -> its words. Each topic is one axis.
  topics: Record<string, readonly string[]>;
  // Throw a StubEmbedderError for every call, or only for one purpose.
  fail?: true | EmbedPurpose;
  // Awaited before each call returns (or fails).
  beforeEmbed?: (call: StubEmbedCall) => Promise<void>;
}

export interface StubEmbedder extends Embedder {
  readonly calls: StubEmbedCall[];
}

export class StubEmbedderError extends Error {
  name = "StubEmbedderError";
}

export const STUB_MODEL = "stub";
export const STUB_THRESHOLD = 0.5;
const BIAS = 0.1;

export function createStubEmbedder(options: StubEmbedderOptions): StubEmbedder {
  const topics = Object.values(options.topics).map((words) => new Set(words));
  const calls: StubEmbedCall[] = [];

  const vectorOf = (text: string): number[] => {
    const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
    return [
      BIAS,
      ...topics.map((topic) => words.filter((w) => topic.has(w)).length),
    ];
  };

  return {
    model: options.model ?? STUB_MODEL,
    threshold: options.threshold ?? STUB_THRESHOLD,
    calls,
    async embed(texts, purpose) {
      const call = { texts: [...texts], purpose };
      calls.push(call);
      await options.beforeEmbed?.(call);
      if (options.fail === true || options.fail === purpose) {
        throw new StubEmbedderError("stub embedder failure");
      }
      return texts.map(vectorOf);
    },
  };
}
