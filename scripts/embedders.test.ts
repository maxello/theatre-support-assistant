import { describe, expect, it } from "vitest";
import { FaqBackendConfigError } from "@/server/faq-backend";
import { comparisonEmbedder, reindexEmbedder } from "./embedders";

// US-14c AC5, AC6 (plan S1-S5): which embedder `npm run reindex` and
// `npm run retrieval:compare` use.

const OPENAI = "openai/text-embedding-3-large";
const OLLAMA = "ollama/mxbai-embed-large";
const KEY = "sk-test-zz-9f31";

type Env = Record<string, string | undefined>;

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("reindexEmbedder", () => {
  it.each<[string, Env]>([
    ["unset", {}],
    ["empty", { FAQ_BACKEND: "" }],
    ["fts", { FAQ_BACKEND: "fts", OPENAI_API_KEY: KEY }],
  ])("S1: no flag and FAQ_BACKEND %s: no embedder", (_label, env) => {
    expect(reindexEmbedder({ embedder: null }, env)).toBeUndefined();
  });

  it("S2: no flag and hybrid with a key: OpenAI", () => {
    const env = { FAQ_BACKEND: "hybrid", OPENAI_API_KEY: KEY };
    expect(reindexEmbedder({ embedder: null }, env)?.model).toBe(OPENAI);
  });

  it.each<[string, Env]>([
    ["hybrid without a key", { FAQ_BACKEND: "hybrid" }],
    ["an invalid FAQ_BACKEND", { FAQ_BACKEND: "ollama" }],
  ])("S3: no flag and %s: a configuration error", (_label, env) => {
    expect(
      thrown(() => reindexEmbedder({ embedder: null }, env)),
    ).toBeInstanceOf(FaqBackendConfigError);
  });

  it.each<[string, Env]>([
    ["unset", {}],
    ["fts", { FAQ_BACKEND: "fts" }],
    ["hybrid with a key", { FAQ_BACKEND: "hybrid", OPENAI_API_KEY: KEY }],
    ["hybrid without a key", { FAQ_BACKEND: "hybrid" }],
    ["invalid", { FAQ_BACKEND: "other" }],
  ])("S4: --embedder=ollama wins over FAQ_BACKEND %s", (_label, env) => {
    expect(reindexEmbedder({ embedder: "ollama" }, env)?.model).toBe(OLLAMA);
  });
});

describe("comparisonEmbedder", () => {
  it("S5: ollama, with its reindex command, whatever FAQ_BACKEND says", () => {
    const env = { FAQ_BACKEND: "hybrid", OPENAI_API_KEY: KEY };
    const { embedder, reindexCommand } = comparisonEmbedder("ollama", env);
    expect(embedder.model).toBe(OLLAMA);
    expect(reindexCommand).toContain("npm run reindex -- --embedder=ollama");
  });

  it.each<[Env]>([[{}], [{ FAQ_BACKEND: "fts" }]])(
    "S5: openai, with its reindex command, whatever FAQ_BACKEND says (%j)",
    (env) => {
      const { embedder, reindexCommand } = comparisonEmbedder("openai", {
        ...env,
        OPENAI_API_KEY: KEY,
      });
      expect(embedder.model).toBe(OPENAI);
      expect(reindexCommand).toContain("npm run reindex");
      expect(reindexCommand).toContain("FAQ_BACKEND=hybrid");
      expect(reindexCommand).not.toContain("ollama");
    },
  );

  it.each<[Env]>([[{}], [{ OPENAI_API_KEY: "" }]])(
    "S5: openai without a key is a configuration error (%j)",
    (env) => {
      const error = thrown(() => comparisonEmbedder("openai", env));
      expect(error).toBeInstanceOf(FaqBackendConfigError);
      expect((error as Error).message).toContain("OPENAI_API_KEY");
    },
  );
});
