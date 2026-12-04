// Scripted stub model for tests (SPEC §5.9): replaces only the model; the
// loop, limits and persistence run unchanged. Each call takes the next step
// of the script. Requests are recorded as deep copies, with their signals.

import type { Message } from "@anthropic-ai/sdk/resources/messages";
import type { ChatModel, ModelRequest } from "./types";

export interface StubMessage {
  content: unknown[];
  stop_reason: string;
  usage?: Record<string, number | null>;
}

export type StubStep =
  // A response; `delayMs` waits on the timers first (abortable).
  | { message: StubMessage; delayMs?: number }
  // Streams `partialText` (if any), then rejects with `error`.
  | { error: Error; partialText?: string }
  // Never answers; rejects with the signal's reason when it aborts.
  | { hang: true };

export interface StubModel extends ChatModel {
  requests: ModelRequest[];
  signals: AbortSignal[];
}

function waitForAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

export function createStubModel(script: StubStep[]): StubModel {
  const queue = [...script];
  const requests: ModelRequest[] = [];
  const signals: AbortSignal[] = [];
  let count = 0;

  return {
    requests,
    signals,
    async stream(request, { signal, onTextDelta }) {
      requests.push(structuredClone(request));
      signals.push(signal);
      count += 1;
      const step = queue.shift();
      if (!step) {
        throw new Error(`Stub model script ran out at call ${count}`);
      }
      if ("hang" in step) return waitForAbort(signal);
      if ("error" in step) {
        if (step.partialText) onTextDelta(step.partialText);
        throw step.error;
      }
      if (step.delayMs) await delay(step.delayMs, signal);

      const { content, stop_reason, usage } = step.message;
      for (const block of content as Array<{ type: string; text?: string }>) {
        if (block.type === "text" && block.text) onTextDelta(block.text);
      }
      return {
        id: `msg_stub_${count}`,
        type: "message",
        role: "assistant",
        model: request.model,
        content,
        stop_reason,
        stop_sequence: null,
        stop_details: null,
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          ...usage,
        },
      } as unknown as Message;
    },
  };
}

// The fixed reply of the unscripted stub (e2e, CHAT_MODEL=stub). 5c's e2e
// imports it instead of repeating the string.
export const STUB_REPLY = "This is a test reply from the stub model.";

const STUB_REPLY_CHUNKS = [
  "This is a test reply ",
  "from the stub ",
  "model.",
] as const;

// Unscripted stub for e2e (CHAT_MODEL=stub): no state, the same reply in
// three chunks on every call, so it works across any number of requests.
export function createFixedStubModel(): ChatModel {
  return {
    async stream(request, { signal, onTextDelta }) {
      if (signal.aborted) throw signal.reason;
      for (const chunk of STUB_REPLY_CHUNKS) onTextDelta(chunk);
      return {
        id: "msg_stub_fixed",
        type: "message",
        role: "assistant",
        model: request.model,
        content: [{ type: "text", text: STUB_REPLY, citations: null }],
        stop_reason: "end_turn",
        stop_sequence: null,
        stop_details: null,
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      } as unknown as Message;
    },
  };
}
