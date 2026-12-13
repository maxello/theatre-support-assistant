// Anthropic adapter (official SDK, streaming). The API key is read and
// validated on the first call, so importing this module (tests, `next
// build`) needs no key. Errors never include env values.

import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { ANTHROPIC_MAX_RETRIES, ANTHROPIC_TIMEOUT_MS } from "../settings";
import type { ChatModel } from "./types";

const Env = z.object({ ANTHROPIC_API_KEY: z.string().min(1) });

export interface AnthropicModelOptions {
  // Replaces the SDK's fetch (tests feed a fake SSE stream; US-9a). Unset:
  // the SDK default.
  fetch?: (
    input: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>;
}

export function createAnthropicModel(
  env: Record<string, string | undefined> = process.env,
  options: AnthropicModelOptions = {},
): ChatModel {
  let client: Anthropic | undefined;

  function getClient(): Anthropic {
    if (!client) {
      const parsed = Env.safeParse(env);
      if (!parsed.success) {
        throw new Error("ANTHROPIC_API_KEY is missing or empty");
      }
      client = new Anthropic({
        apiKey: parsed.data.ANTHROPIC_API_KEY,
        timeout: ANTHROPIC_TIMEOUT_MS,
        maxRetries: ANTHROPIC_MAX_RETRIES,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });
    }
    return client;
  }

  return {
    async stream(request, { signal, onTextDelta, onUsage }) {
      const stream = getClient().messages.stream(request, { signal });
      stream.on("text", (delta) => onTextDelta(delta));
      // Usage so far (US-9a): the snapshot holds message_start's usage, then
      // the cumulative message_delta values (null input fields keep the
      // start values), so an aborted or failed call still reports it.
      if (onUsage) {
        stream.on("streamEvent", (event, snapshot) => {
          if (
            event.type === "message_start" ||
            event.type === "message_delta"
          ) {
            onUsage({ ...snapshot.usage });
          }
        });
      }
      return stream.finalMessage();
    },
  };
}
