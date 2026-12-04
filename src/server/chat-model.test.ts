import type { Message } from "@anthropic-ai/sdk/resources/messages";
import { describe, expect, it, vi } from "vitest";
import { STUB_REPLY } from "@/agent/model/stub";
import type { ChatModel, ModelRequest } from "@/agent/model/types";
import { assertChatModelAllowed, selectChatModel } from "./chat-model";

// US-5b AC8: model selection (SPEC §5.9, Decision log "Model selection").
// The Anthropic factory is mocked, so no key is needed and nothing is called.

const ANTHROPIC: ChatModel = {
  stream: vi.fn(async () => {
    throw new Error("The real model must not be called in tests");
  }),
};

vi.mock("@/agent/model/anthropic", () => ({
  createAnthropicModel: vi.fn(() => ANTHROPIC),
}));

const REQUEST: ModelRequest = {
  model: "claude-haiku-5-5",
  max_tokens: 10,
  messages: [{ role: "user", content: "Hello" }],
};

async function streamText(model: ChatModel): Promise<{
  text: string;
  message: Message;
}> {
  let text = "";
  const message = await model.stream(REQUEST, {
    signal: new AbortController().signal,
    onTextDelta: (delta) => {
      text += delta;
    },
  });
  return { text, message };
}

describe("selectChatModel", () => {
  it.each([
    ["unset", {}],
    ["empty", { CHAT_MODEL: "" }],
    ["anthropic", { CHAT_MODEL: "anthropic" }],
    ["another value", { CHAT_MODEL: "Stub" }],
    ["unset in production", { VERCEL_ENV: "production" }],
  ])("selects the Anthropic model when CHAT_MODEL is %s", (_, env) => {
    expect(selectChatModel(env)).toBe(ANTHROPIC);
  });

  it.each([
    ["unset", {}],
    ["preview", { VERCEL_ENV: "preview" }],
    ["development", { VERCEL_ENV: "development" }],
  ])(
    "selects the fixed stub with CHAT_MODEL=stub and VERCEL_ENV %s",
    async (_, env) => {
      const model = selectChatModel({ CHAT_MODEL: "stub", ...env });

      expect(model).not.toBe(ANTHROPIC);
      const { text, message } = await streamText(model);
      expect(text).toBe(STUB_REPLY);
      expect(message.stop_reason).toBe("end_turn");
    },
  );

  it("refuses the stub in production", () => {
    expect(() =>
      selectChatModel({ CHAT_MODEL: "stub", VERCEL_ENV: "production" }),
    ).toThrow();
  });
});

describe("assertChatModelAllowed", () => {
  it("throws only for the stub in production", () => {
    expect(() =>
      assertChatModelAllowed({ CHAT_MODEL: "stub", VERCEL_ENV: "production" }),
    ).toThrow();
    expect(() => assertChatModelAllowed({ CHAT_MODEL: "stub" })).not.toThrow();
    expect(() =>
      assertChatModelAllowed({ CHAT_MODEL: "stub", VERCEL_ENV: "preview" }),
    ).not.toThrow();
    expect(() =>
      assertChatModelAllowed({ VERCEL_ENV: "production" }),
    ).not.toThrow();
  });
});
