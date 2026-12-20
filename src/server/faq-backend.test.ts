import { describe, expect, it } from "vitest";
import { FaqBackendConfigError, selectFaqBackend } from "./faq-backend";

// US-14c AC2 (plan B1-B4): FAQ_BACKEND selects FTS (the default) or hybrid
// with OpenAI, and nothing else; errors name the variable, never its value.

const KEY = "sk-test-zz-9f31";

type Env = Record<string, string | undefined>;

// Reading the key is an error.
function withUnreadableKey(env: Env): Env {
  return Object.defineProperty({ ...env }, "OPENAI_API_KEY", {
    enumerable: true,
    get() {
      throw new Error("OPENAI_API_KEY was read");
    },
  });
}

function configError(env: Env): Error {
  let error: unknown;
  try {
    selectFaqBackend(env);
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(FaqBackendConfigError);
  return error as Error;
}

describe("selectFaqBackend", () => {
  it.each<[string, Env]>([
    ["unset", {}],
    ["empty", { FAQ_BACKEND: "" }],
    ["fts", { FAQ_BACKEND: "fts" }],
  ])("B1: %s selects FTS without reading the key", (_label, env) => {
    expect(selectFaqBackend(withUnreadableKey(env))).toEqual({
      backend: "fts",
    });
  });

  it("B2: hybrid with a key always means OpenAI", () => {
    const options = selectFaqBackend({
      FAQ_BACKEND: "hybrid",
      OPENAI_API_KEY: KEY,
      EMBEDDER: "ollama",
      CHAT_MODEL: "stub",
    });
    expect(options).toMatchObject({
      backend: "hybrid",
      embedder: { model: "openai/text-embedding-3-large" },
    });
  });

  it.each(["ollama", "stub", "openai", "vector", "Hybrid", " fts"])(
    "B3: %j is a configuration error that names the variable",
    (value) => {
      const error = configError({ FAQ_BACKEND: value, OPENAI_API_KEY: KEY });
      expect(error.message).toContain("FAQ_BACKEND");
      expect(error.message).not.toContain(KEY);
    },
  );

  it("B3: the error never holds the value", () => {
    const error = configError({ FAQ_BACKEND: "zz-value-77" });
    expect(String(error.stack)).not.toContain("zz-value-77");
  });

  it.each<[string, Env]>([
    ["missing", {}],
    ["empty", { OPENAI_API_KEY: "" }],
  ])("B4: hybrid with a %s key is a configuration error", (_label, env) => {
    const error = configError({ FAQ_BACKEND: "hybrid", ...env });
    expect(error.message).toContain("OPENAI_API_KEY");
  });
});
