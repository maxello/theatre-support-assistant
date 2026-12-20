// Embedder interface (SPEC §7.3; Decision log "Hybrid retrieval plan";
// US-14a). Server side only: the agent core never sees an embedder.
//
// embedTexts is the only way the search and the reindex call an embedder:
// it checks the config (a model id, a threshold in (0, 1]), makes no call
// for an empty batch, and validates the output: one vector per input, at
// least one dimension, one dimension for the whole batch, finite values, no
// all-zero vector (pgvector's cosine distance with one is NaN). Error
// messages name the rule only, never a text.

import { z } from "zod";

export type EmbedPurpose = "document" | "query";

export interface EmbedOptions {
  // Cancels the request; the embedder then rejects with the signal's reason.
  signal?: AbortSignal;
}

export interface Embedder {
  // The model id stored with every vector (faq_embeddings.model).
  readonly model: string;
  // A vector hit counts only at or above this cosine similarity, in (0, 1].
  readonly threshold: number;
  embed(
    texts: readonly string[],
    purpose: EmbedPurpose,
    options?: EmbedOptions,
  ): Promise<number[][]>;
}

export class EmbedderConfigError extends Error {
  name = "EmbedderConfigError";
}

export class EmbedderOutputError extends Error {
  name = "EmbedderOutputError";
}

const EmbedderConfig = z.object({
  model: z.string().min(1).max(200),
  // z.number() rejects NaN and infinite values.
  threshold: z.number().gt(0).lte(1),
});

const Vector = z
  .array(z.number())
  .min(1)
  .refine((vector) => vector.some((value) => value !== 0), {
    message: "all-zero vector",
  });

function issueSummary(error: z.ZodError): string {
  const issue = error.issues[0];
  const where = issue.path.length > 0 ? issue.path.join(".") : "(root)";
  return `${where}: ${issue.code}`;
}

export function assertEmbedderConfig(embedder: Embedder): void {
  const parsed = EmbedderConfig.safeParse({
    model: embedder.model,
    threshold: embedder.threshold,
  });
  if (!parsed.success) {
    throw new EmbedderConfigError(
      `invalid embedder config: ${issueSummary(parsed.error)}`,
    );
  }
}

export async function embedTexts(
  embedder: Embedder,
  texts: readonly string[],
  purpose: EmbedPurpose,
  options?: EmbedOptions,
): Promise<number[][]> {
  assertEmbedderConfig(embedder);
  if (texts.length === 0) return [];

  const output: unknown = options
    ? await embedder.embed(texts, purpose, options)
    : await embedder.embed(texts, purpose);
  const parsed = z
    .array(Vector)
    .length(texts.length)
    .refine((vectors) => vectors.every((v) => v.length === vectors[0].length), {
      message: "mixed dimensions",
    })
    .safeParse(output);
  if (!parsed.success) {
    throw new EmbedderOutputError(
      `invalid embedder output: ${issueSummary(parsed.error)}`,
    );
  }
  return parsed.data;
}

// pgvector's text form, sent as a parameter and cast with ::vector.
export function toVectorLiteral(vector: readonly number[]): string {
  return `[${vector.map(String).join(",")}]`;
}
