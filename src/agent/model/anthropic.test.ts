import { describe, expect, it } from "vitest";
import { createAnthropicModel } from "./anthropic";

// US-5a AC8: the Anthropic adapter reads its API key lazily, so importing it
// (tests, `next build`) needs no key. No network call is made here.

const request = {
  model: "claude-haiku-5-5",
  max_tokens: 10,
  messages: [{ role: "user" as const, content: "Hello" }],
};

describe("createAnthropicModel", () => {
  it("can be created without ANTHROPIC_API_KEY", () => {
    expect(() => createAnthropicModel({})).not.toThrow();
  });

  it.each([
    ["missing", {}],
    ["empty", { ANTHROPIC_API_KEY: "" }],
  ])(
    "rejects the first call with a generic error when the key is %s",
    async (_, env) => {
      const model = createAnthropicModel(env);
      const call = model.stream(request, {
        signal: new AbortController().signal,
        onTextDelta: () => {},
      });
      await expect(call).rejects.toThrow("ANTHROPIC_API_KEY");
    },
  );

  it("never echoes other environment values in its error", async () => {
    const model = createAnthropicModel({
      ANTHROPIC_API_KEY: "",
      DATABASE_URL: "postgres://user:hunter2@host/db",
    });
    const error = await model
      .stream(request, {
        signal: new AbortController().signal,
        onTextDelta: () => {},
      })
      .catch((caught: unknown) => caught);
    expect(String(error)).not.toContain("hunter2");
  });
});
