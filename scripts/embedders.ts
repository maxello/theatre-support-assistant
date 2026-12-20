// Which embedder the scripts use (US-14b, US-14c). Ollama is selected only
// by a flag; the test stub never.

import type { Embedder } from "@/server/embeddings/embedder";
import { createOllamaEmbedder } from "@/server/embeddings/ollama";
import { openAiEmbedderFromEnv, selectFaqBackend } from "@/server/faq-backend";
import type { ComparisonEmbedderName, ReindexArgs } from "./cli-args";

type Env = Record<string, string | undefined>;

// `npm run reindex`: an explicit flag wins and FAQ_BACKEND is not read;
// otherwise FAQ_BACKEND decides, as in the app (undefined = FTS only).
export function reindexEmbedder(
  args: ReindexArgs,
  env: Env,
): Embedder | undefined {
  if (args.embedder === "ollama") return createOllamaEmbedder();
  const options = selectFaqBackend(env);
  return options.backend === "hybrid" ? options.embedder : undefined;
}

// `npm run retrieval:compare`: the flag's model, whatever FAQ_BACKEND says,
// with the command that writes its vectors.
export function comparisonEmbedder(
  name: ComparisonEmbedderName,
  env: Env,
): { embedder: Embedder; reindexCommand: string } {
  return name === "openai"
    ? {
        embedder: openAiEmbedderFromEnv(env),
        reindexCommand: "FAQ_BACKEND=hybrid npm run reindex",
      }
    : {
        embedder: createOllamaEmbedder(),
        reindexCommand: "npm run reindex -- --embedder=ollama",
      };
}
