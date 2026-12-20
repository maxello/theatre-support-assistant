// FAQ backend selection (SPEC §7.3 #4; Decision log "US-14c scope" (2);
// US-14c), the only place that reads FAQ_BACKEND and OPENAI_API_KEY.
//
// FAQ_BACKEND is "fts" or "hybrid", matched exactly; unset or empty means
// fts. hybrid always means OpenAI: neither Ollama nor the test stub can be
// selected. Any other value, or hybrid without a key, is an error, never a
// silent switch to FTS. Errors name the variable only, never its value. With
// fts the key is not read.

import type { Embedder } from "./embeddings/embedder";
import { createOpenAiEmbedder } from "./embeddings/openai";
import type { FaqDataOptions } from "./faq";

type Env = Record<string, string | undefined>;

export class FaqBackendConfigError extends Error {
  name = "FaqBackendConfigError";
}

// Also used by the retrieval comparison, which takes the model from a flag.
export function openAiEmbedderFromEnv(env: Env): Embedder {
  const apiKey = env.OPENAI_API_KEY;
  if (!apiKey) throw new FaqBackendConfigError("OPENAI_API_KEY is missing");
  return createOpenAiEmbedder({ apiKey });
}

export function selectFaqBackend(env: Env = process.env): FaqDataOptions {
  const backend = env.FAQ_BACKEND;
  if (!backend || backend === "fts") return { backend: "fts" };
  if (backend === "hybrid") {
    return { backend: "hybrid", embedder: openAiEmbedderFromEnv(env) };
  }
  throw new FaqBackendConfigError('FAQ_BACKEND must be "fts" or "hybrid"');
}
