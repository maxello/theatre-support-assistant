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

// US-9a AC8: the adapter reports usage from the stream events, first on
// message_start, then the cumulative values of every message_delta (null
// input fields keep message_start's values), so an aborted or failed call
// still reports what it used. A fake fetch feeds an SSE stream through the
// SDK's own parser; no network call is made.
describe("createAnthropicModel: usage from stream events (US-9a)", () => {
  const KEY = { ANTHROPIC_API_KEY: "sk-ant-test-not-real" };

  const sse = (events: Array<[string, unknown]>) =>
    events
      .map(
        ([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
      )
      .join("");

  const messageStart = (usage: Record<string, number>) =>
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: "msg_test_1",
          type: "message",
          role: "assistant",
          model: "claude-haiku-5-5",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            ...usage,
          },
        },
      },
    ] as [string, unknown];

  const textBlock: Array<[string, unknown]> = [
    [
      "content_block_start",
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "", citations: null },
      },
    ],
    [
      "content_block_delta",
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "Good evening." },
      },
    ],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
  ];

  const messageDelta = (usage: Record<string, number | null>) =>
    [
      "message_delta",
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: {
          input_tokens: null,
          cache_read_input_tokens: null,
          cache_creation_input_tokens: null,
          ...usage,
        },
      },
    ] as [string, unknown];

  const messageStop: [string, unknown] = [
    "message_stop",
    { type: "message_stop" },
  ];

  function fakeFetch(response: () => Response) {
    const calls: string[] = [];
    const fetch = async (input: string | URL | Request) => {
      calls.push(String(input instanceof Request ? input.url : input));
      return response();
    };
    return { fetch, calls };
  }

  const streamResponse = (body: string) => () =>
    new Response(body, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });

  async function callWith(fetch: ReturnType<typeof fakeFetch>["fetch"]) {
    const model = createAnthropicModel(KEY, { fetch });
    const reports: unknown[] = [];
    const deltas: string[] = [];
    const call = model.stream(request, {
      signal: new AbortController().signal,
      onTextDelta: (text) => deltas.push(text),
      onUsage: (usage) => reports.push(structuredClone(usage)),
    });
    return { call, reports, deltas };
  }

  it("reports message_start's usage, then the cumulative message_delta values", async () => {
    const fake = fakeFetch(
      streamResponse(
        sse([
          messageStart({
            input_tokens: 120,
            cache_read_input_tokens: 4000,
            output_tokens: 1,
          }),
          ...textBlock,
          messageDelta({ output_tokens: 7 }),
          messageStop,
        ]),
      ),
    );
    const { call, reports, deltas } = await callWith(fake.fetch);
    const message = await call;

    expect(deltas.join("")).toBe("Good evening.");
    expect(reports[0]).toMatchObject({
      input_tokens: 120,
      cache_read_input_tokens: 4000,
      output_tokens: 1,
    });
    expect(reports.at(-1)).toMatchObject({
      input_tokens: 120,
      cache_read_input_tokens: 4000,
      cache_creation_input_tokens: 0,
      output_tokens: 7,
    });
    expect(message.usage).toMatchObject({
      input_tokens: 120,
      output_tokens: 7,
    });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toContain("/v1/messages");
  });

  it("takes non-null input fields of message_delta as the new totals", async () => {
    const fake = fakeFetch(
      streamResponse(
        sse([
          messageStart({ input_tokens: 120, output_tokens: 1 }),
          ...textBlock,
          messageDelta({
            input_tokens: 130,
            cache_creation_input_tokens: 600,
            output_tokens: 9,
          }),
          messageStop,
        ]),
      ),
    );
    const { call, reports } = await callWith(fake.fetch);
    await call;

    expect(reports.at(-1)).toMatchObject({
      input_tokens: 130,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 600,
      output_tokens: 9,
    });
  });

  it("has reported message_start's usage when the stream fails mid-way", async () => {
    const fake = fakeFetch(
      streamResponse(
        sse([
          messageStart({ input_tokens: 2000, output_tokens: 1 }),
          ...textBlock,
          [
            "error",
            {
              type: "error",
              error: { type: "overloaded_error", message: "Overloaded" },
            },
          ],
        ]),
      ),
    );
    const { call, reports } = await callWith(fake.fetch);

    await expect(call).rejects.toThrow();
    expect(reports.length).toBeGreaterThan(0);
    expect(reports.at(-1)).toMatchObject({
      input_tokens: 2000,
      output_tokens: 1,
    });
  });

  it("reports nothing for a call that fails before message_start", async () => {
    const fake = fakeFetch(
      () =>
        new Response(
          JSON.stringify({
            type: "error",
            error: { type: "invalid_request_error", message: "Bad request" },
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        ),
    );
    const { call, reports } = await callWith(fake.fetch);

    await expect(call).rejects.toThrow();
    expect(reports).toEqual([]);
  });
});
