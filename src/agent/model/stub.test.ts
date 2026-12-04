import { describe, expect, it } from "vitest";
import type { ModelRequest } from "./types";
import { createStubModel } from "./stub";

// US-5a AC8: the scripted stub model used by tests instead of the Claude API
// (SPEC §5.9).

const request = (text: string): ModelRequest => ({
  model: "claude-haiku-5-5",
  max_tokens: 10,
  messages: [{ role: "user", content: text }],
});

const noop = () => {};

describe("createStubModel", () => {
  it("returns the scripted messages in order and streams their text", async () => {
    const model = createStubModel([
      {
        message: {
          content: [
            { type: "thinking", thinking: "", signature: "sig-1" },
            { type: "text", text: "Good ", citations: null },
            { type: "text", text: "evening", citations: null },
          ],
          stop_reason: "end_turn",
          usage: { input_tokens: 5, output_tokens: 2 },
        },
      },
      {
        message: {
          content: [{ type: "text", text: "Second", citations: null }],
          stop_reason: "end_turn",
        },
      },
    ]);
    const deltas: string[] = [];
    const signal = new AbortController().signal;

    const first = await model.stream(request("one"), {
      signal,
      onTextDelta: (text) => deltas.push(text),
    });
    expect(first.stop_reason).toBe("end_turn");
    expect(first.content).toHaveLength(3);
    expect(first.usage.input_tokens).toBe(5);
    expect(first.usage.output_tokens).toBe(2);
    expect(first.usage.cache_read_input_tokens).toBe(0);
    expect(first.usage.cache_creation_input_tokens).toBe(0);
    expect(deltas).toEqual(["Good ", "evening"]);

    const second = await model.stream(request("two"), {
      signal,
      onTextDelta: noop,
    });
    expect(second.content).toEqual([
      { type: "text", text: "Second", citations: null },
    ]);
  });

  it("records a deep copy of each request and its signal", async () => {
    const model = createStubModel([
      {
        message: {
          content: [{ type: "text", text: "ok", citations: null }],
          stop_reason: "end_turn",
        },
      },
    ]);
    const body = request("one");
    const signal = new AbortController().signal;
    await model.stream(body, { signal, onTextDelta: noop });
    body.messages.push({ role: "user", content: "mutated later" });

    expect(model.requests).toHaveLength(1);
    expect(model.requests[0].messages).toEqual([
      { role: "user", content: "one" },
    ]);
    expect(model.signals[0]).toBe(signal);
  });

  it("throws a scripted error after streaming partial text", async () => {
    const model = createStubModel([
      { error: new Error("overloaded"), partialText: "Let me" },
    ]);
    const deltas: string[] = [];
    await expect(
      model.stream(request("one"), {
        signal: new AbortController().signal,
        onTextDelta: (text) => deltas.push(text),
      }),
    ).rejects.toThrow("overloaded");
    expect(deltas).toEqual(["Let me"]);
  });

  it("hangs until its signal aborts, then rejects", async () => {
    const model = createStubModel([{ hang: true }]);
    const controller = new AbortController();
    const pending = model.stream(request("one"), {
      signal: controller.signal,
      onTextDelta: noop,
    });
    let settled = false;
    pending.then(
      () => (settled = true),
      () => (settled = true),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);

    controller.abort();
    await expect(pending).rejects.toBe(controller.signal.reason);
    expect(controller.signal.reason).toMatchObject({ name: "AbortError" });
  });

  it("fails clearly when the script runs out", async () => {
    const model = createStubModel([]);
    await expect(
      model.stream(request("one"), {
        signal: new AbortController().signal,
        onTextDelta: noop,
      }),
    ).rejects.toThrow(/script/i);
  });
});
