// OpenAI embedder for text-embedding-3-large (SPEC §7.3; Decision log
// "US-14c provider: OpenAI"; US-14c): the cloud model behind
// FAQ_BACKEND=hybrid. Server side only; plain fetch, no package.
//
// POST https://api.openai.com/v1/embeddings with { model, input,
// encoding_format: "float" }
// (https://developers.openai.com/api/reference/resources/embeddings/methods/create).
// Documents and queries are sent unchanged, one request per call: the
// knowledge base is far below the limits of 2048 texts and 300,000 tokens.
// The docs do not promise the order of `data`, so vectors are ordered by
// data[].index, and the indexes must be exactly 0..n-1.
//
// One request, no retry, aborted after OPENAI_TIMEOUT_MS or by the caller's
// signal; whichever comes first is the error (the caller's abort rejects
// with the signal's own reason). Errors name the rule, the timeout or the
// HTTP status only and carry no cause and no code: fetch's own messages can
// hold the authorization header.

import { z } from "zod";
import type { Embedder } from "./embedder";

const OPENAI_URL = "https://api.openai.com/v1/embeddings";
const OPENAI_MODEL = "text-embedding-3-large";
// The id stored with the vectors.
export const OPENAI_MODEL_ID = `openai/${OPENAI_MODEL}`;
// Calibrated in US-14c on kb/retrieval-comparison.json by the rule of
// Decision log "US-14b scope" (3): the midpoint of H, the highest best
// similarity of the off-domain questions FTS refuses (0.3795, off-bar-1),
// and L, the weakest counted pair (0.4101), rounded.
export const OPENAI_THRESHOLD = 0.395;
export const OPENAI_DIMENSION = 3072;
// For builds and scripts; the chat's own deadline is shorter (faq.ts). Half
// of the reindex's 30 s lock transaction, which may embed leftovers.
export const OPENAI_TIMEOUT_MS = 15_000;

export class OpenAiEmbedderError extends Error {
  name = "OpenAiEmbedderError";
}

export interface OpenAiEmbedderOptions {
  apiKey: string;
  fetch?: typeof fetch;
}

const EmbeddingsResponse = z.object({
  data: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      embedding: z.array(z.number()).length(OPENAI_DIMENSION),
    }),
  ),
});

// The vectors in input order, or an error for a malformed response.
function parseVectors(body: unknown, count: number): number[][] {
  const parsed = EmbeddingsResponse.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    throw new OpenAiEmbedderError(
      `invalid openai response: ${where}: ${issue.code}`,
    );
  }
  const { data } = parsed.data;
  const byIndex = new Map(data.map((d) => [d.index, d.embedding]));
  const vectors = Array.from({ length: count }, (_, i) => byIndex.get(i));
  if (data.length !== count || vectors.includes(undefined)) {
    throw new OpenAiEmbedderError(
      "invalid openai response: one vector per text index expected",
    );
  }
  return vectors as number[][];
}

export function createOpenAiEmbedder(options: OpenAiEmbedderOptions): Embedder {
  const fetchFn = options.fetch ?? fetch;

  async function request(
    input: readonly string[],
    signal: AbortSignal,
  ): Promise<number[][]> {
    let response: Response;
    try {
      response = await fetchFn(OPENAI_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: OPENAI_MODEL,
          input,
          encoding_format: "float",
        }),
        // Queries derive from visitors' messages: never in Next's cache.
        cache: "no-store",
        signal,
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : "unknown error";
      throw new OpenAiEmbedderError(`openai request failed: ${name}`);
    }
    if (!response.ok) {
      throw new OpenAiEmbedderError(`openai returned HTTP ${response.status}`);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new OpenAiEmbedderError("openai response is not JSON");
    }
    return parseVectors(body, input.length);
  }

  return {
    model: OPENAI_MODEL_ID,
    threshold: OPENAI_THRESHOLD,
    async embed(texts, _purpose, { signal } = {}) {
      if (texts.length === 0) return [];
      signal?.throwIfAborted();

      // Aborted once, by the timeout or the caller; the reason says which.
      const controller = new AbortController();
      const onCallerAbort = () => controller.abort(signal?.reason);
      signal?.addEventListener("abort", onCallerAbort, { once: true });
      const timer = setTimeout(
        () =>
          controller.abort(
            new OpenAiEmbedderError(
              `openai request timed out after ${OPENAI_TIMEOUT_MS} ms`,
            ),
          ),
        OPENAI_TIMEOUT_MS,
      );
      try {
        return await request(texts, controller.signal);
      } catch (error) {
        if (controller.signal.aborted) throw controller.signal.reason;
        throw error;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onCallerAbort);
      }
    },
  };
}
