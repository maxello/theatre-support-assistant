import Anthropic, { AnthropicError } from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { createStubModel } from "@/agent/model/stub";
import type { ChatModel, ModelRequest } from "@/agent/model/types";
import { isRepeatingError, recordApiErrors } from "./api-errors";

// US-19a, plan review change 1: an API failure is recorded as its name and
// status, never its message, and reaches runAgent unchanged.

const SECRET = "secret detail zz-81";
const REQUEST: ModelRequest = {
  model: "claude-haiku-5-5",
  max_tokens: 10,
  messages: [{ role: "user", content: "Hello" }],
};
const http = (status: number) =>
  Anthropic.APIError.generate(
    status,
    { type: "error", error: { type: "x", message: SECRET } },
    SECRET,
    new Headers(),
  );

async function fail(error: Error, signal = new AbortController().signal) {
  const recording = recordApiErrors(createStubModel([{ error }]));
  const thrown = await recording.model
    .stream(REQUEST, { signal, onTextDelta: () => {} })
    .catch((caught: unknown) => caught);
  expect(thrown).toBe(error);
  return recording;
}

describe("recordApiErrors", () => {
  it.each([
    [400, "BadRequestError"],
    [401, "AuthenticationError"],
    [402, "PaymentRequiredError"],
    [403, "PermissionDeniedError"],
    [404, "NotFoundError"],
    [429, "RateLimitError"],
    [500, "InternalServerError"],
    [529, "OverloadedError"],
  ])("records HTTP %i as %s", async (status, name) => {
    const record = (await fail(http(status))).take();
    expect(record).toEqual({ name, status });
    expect(JSON.stringify(record)).not.toContain(SECRET);
  });

  it("records a network failure and a stream error without a status", async () => {
    const network = new Anthropic.APIConnectionError({ message: SECRET });
    expect((await fail(network)).take()).toEqual({
      name: "APIConnectionError",
      status: null,
    });
    const stream = new Anthropic.APIError(
      undefined,
      undefined,
      SECRET,
      undefined,
    );
    expect((await fail(stream)).take()).toEqual({
      name: "APIError",
      status: null,
    });
  });

  it("does not record an error after the call was aborted", async () => {
    const recording = await fail(
      new Anthropic.APIUserAbortError(),
      AbortSignal.abort(),
    );
    expect(recording.take()).toBeNull();
  });

  it("does not record an error that is not the SDK's", async () => {
    expect((await fail(new TypeError("a bug"))).take()).toBeNull();
  });

  describe("an error of our own callback", () => {
    // As the SDK's stream does: a callback's error comes back as a bare
    // AnthropicError, like a dropped connection.
    const wrapping: ChatModel = {
      async stream(_request, { onTextDelta, onUsage }) {
        try {
          onUsage?.({} as Parameters<NonNullable<typeof onUsage>>[0]);
          onTextDelta("Hello");
        } catch {
          throw new AnthropicError("wrapped");
        }
        throw new AnthropicError("dropped");
      },
    };
    const bug = () => {
      throw new TypeError("a bug");
    };
    const call = (
      { model }: ReturnType<typeof recordApiErrors>,
      callbacks: { onTextDelta?: () => void; onUsage?: () => void },
    ) =>
      model
        .stream(REQUEST, {
          signal: new AbortController().signal,
          onTextDelta: () => {},
          ...callbacks,
        })
        .catch((error: unknown) => (error as Error).message);

    it.each([
      ["onTextDelta", { onTextDelta: bug }],
      ["onUsage", { onUsage: bug }],
    ])("%s: is not recorded, and the next call is", async (_name, broken) => {
      const recording = recordApiErrors(wrapping);
      expect(await call(recording, broken)).toBe("wrapped");
      expect(recording.take()).toBeNull();
      expect(await call(recording, {})).toBe("dropped");
      expect(recording.take()).toEqual({
        name: "AnthropicError",
        status: null,
      });
    });

    it("a bare AnthropicError without one is recorded", async () => {
      const recording = recordApiErrors(wrapping);
      expect(await call(recording, { onUsage: () => {} })).toBe("dropped");
      expect(recording.take()).toEqual({
        name: "AnthropicError",
        status: null,
      });
    });
  });

  it("keeps the first error until it is taken, once", async () => {
    const recording = recordApiErrors(
      createStubModel([{ error: http(429) }, { error: http(500) }]),
    );
    for (let i = 0; i < 2; i += 1) {
      await recording.model
        .stream(REQUEST, {
          signal: new AbortController().signal,
          onTextDelta: () => {},
        })
        .catch(() => {});
    }
    expect(recording.take()).toEqual({ name: "RateLimitError", status: 429 });
    expect(recording.take()).toBeNull();
  });

  it("passes a normal call through", async () => {
    const stub = createStubModel([
      {
        message: {
          content: [{ type: "text", text: "Hello" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 5 },
        },
      },
    ]);
    const recording = recordApiErrors(stub);
    const seen: unknown[] = [];
    const message = await recording.model.stream(REQUEST, {
      signal: new AbortController().signal,
      onTextDelta: (text) => seen.push(text),
      onUsage: (usage) => seen.push(usage.input_tokens),
    });
    expect(message.stop_reason).toBe("end_turn");
    expect(seen).toEqual([5, "Hello"]);
    expect(stub.requests).toEqual([REQUEST]);
    expect(recording.take()).toBeNull();
  });
});

describe("isRepeatingError", () => {
  it.each([400, 401, 402, 403, 404])("%i would repeat", (status) => {
    expect(isRepeatingError({ name: "x", status })).toBe(true);
  });
  it.each([408, 409, 429, 500, 529, null])("%s may pass", (status) => {
    expect(isRepeatingError({ name: "x", status })).toBe(false);
  });
});
