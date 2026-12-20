// Ollama embedder for mxbai-embed-large (SPEC §7.3; Decision log "US-14b
// scope"; US-14b). Dev and comparisons only: the scripts use it, the app
// cannot select it (faq-backend.ts). Server side; plain fetch, no package.
//
// POST <baseUrl>/api/embed with { model, input, truncate: false }
// (https://docs.ollama.com/api/embed: "If false, returns an error" for an
// input over the context window). Queries get the model card's retrieval
// prefix; documents are sent unchanged
// (https://huggingface.co/mixedbread-ai/mxbai-embed-large-v1). At most
// OLLAMA_BATCH_SIZE texts per request, requests one after another, each
// aborted after OLLAMA_TIMEOUT_MS. The response is Zod-parsed: one vector of
// MXBAI_DIMENSION numbers per text. Callers still pass the output through
// embedTexts. Error messages name the rule or the HTTP status only, never a
// text or a response body.

import { z } from "zod";
import type { Embedder } from "./embedder";

export const OLLAMA_MODEL = "mxbai-embed-large";
// The id stored with the vectors; a cloud-hosted copy would get another.
export const MXBAI_MODEL_ID = "ollama/mxbai-embed-large";
// Calibrated in US-14b on kb/retrieval-comparison.json (Decision log
// "US-14b scope" (3)): the midpoint of the highest best similarity of the
// off-domain questions FTS refuses (0.5626) and the weakest counted pair
// (0.5766), rounded. The first calibration, over every off-domain question
// in vector-only ranking, gave 0.65.
export const MXBAI_THRESHOLD = 0.57;
export const MXBAI_QUERY_PREFIX =
  "Represent this sentence for searching relevant passages: ";
export const MXBAI_DIMENSION = 1024;
export const OLLAMA_BATCH_SIZE = 16;
export const OLLAMA_TIMEOUT_MS = 30_000;
export const OLLAMA_DEFAULT_BASE_URL = "http://127.0.0.1:11434";

export class OllamaEmbedderError extends Error {
  name = "OllamaEmbedderError";
}

export interface OllamaEmbedderOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
}

const EmbedResponse = z.object({
  embeddings: z.array(z.array(z.number()).length(MXBAI_DIMENSION)),
});

export function createOllamaEmbedder(
  options: OllamaEmbedderOptions = {},
): Embedder {
  const url = new URL(
    "/api/embed",
    options.baseUrl ?? OLLAMA_DEFAULT_BASE_URL,
  ).toString();
  const fetchFn = options.fetch ?? fetch;

  async function embedBatch(input: string[]): Promise<number[][]> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, OLLAMA_TIMEOUT_MS);
    try {
      let response: Response;
      try {
        response = await fetchFn(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: OLLAMA_MODEL, input, truncate: false }),
          signal: controller.signal,
        });
      } catch (error) {
        if (timedOut) {
          throw new OllamaEmbedderError(
            `ollama request timed out after ${OLLAMA_TIMEOUT_MS} ms`,
          );
        }
        const name = error instanceof Error ? error.name : "unknown error";
        throw new OllamaEmbedderError(`ollama request failed: ${name}`);
      }
      if (!response.ok) {
        throw new OllamaEmbedderError(
          `ollama returned HTTP ${response.status}`,
        );
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new OllamaEmbedderError(
          timedOut
            ? `ollama request timed out after ${OLLAMA_TIMEOUT_MS} ms`
            : "ollama response is not JSON",
        );
      }
      const parsed = EmbedResponse.safeParse(body);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const where = issue.path.length > 0 ? issue.path.join(".") : "(root)";
        throw new OllamaEmbedderError(
          `invalid ollama response: ${where}: ${issue.code}`,
        );
      }
      if (parsed.data.embeddings.length !== input.length) {
        throw new OllamaEmbedderError(
          "invalid ollama response: one vector per text expected",
        );
      }
      return parsed.data.embeddings;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    model: MXBAI_MODEL_ID,
    threshold: MXBAI_THRESHOLD,
    async embed(texts, purpose) {
      const input = texts.map((text) =>
        purpose === "query" ? `${MXBAI_QUERY_PREFIX}${text}` : text,
      );
      const vectors: number[][] = [];
      for (let i = 0; i < input.length; i += OLLAMA_BATCH_SIZE) {
        vectors.push(
          ...(await embedBatch(input.slice(i, i + OLLAMA_BATCH_SIZE))),
        );
      }
      return vectors;
    },
  };
}
