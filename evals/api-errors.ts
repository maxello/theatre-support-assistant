// API errors of the model calls (Decision log "US-19a plan review").
// runAgent turns a model error into its generic fallback, which would look
// like a wrong answer; this wrapper records the error's name and status,
// never its message, and rethrows it unchanged.

import { AnthropicError, APIError } from "@anthropic-ai/sdk";
import type { ChatModel } from "@/agent/model/types";

export interface ApiErrorRecord {
  name: string;
  // Null for a network failure or an error inside a stream.
  status: number | null;
}

export interface RecordingModel {
  model: ChatModel;
  // The first API error since the last take, or null.
  take(): ApiErrorRecord | null;
}

export function recordApiErrors(model: ChatModel): RecordingModel {
  let first: ApiErrorRecord | null = null;
  return {
    model: {
      async stream(request, options) {
        try {
          return await model.stream(request, options);
        } catch (error) {
          // After an abort the error is runAgent's own deadline, not the API's.
          if (error instanceof AnthropicError && !options.signal.aborted) {
            first ??= {
              // The SDK's classes leave `name` as "Error".
              name: error.constructor.name,
              status: error instanceof APIError ? (error.status ?? null) : null,
            };
          }
          throw error;
        }
      },
    },
    take() {
      const taken = first;
      first = null;
      return taken;
    },
  };
}

// Bad request, key, credit, permission or model: the next case would get the
// same answer.
const REPEATING_STATUSES = new Set<number | null>([400, 401, 402, 403, 404]);

export const isRepeatingError = ({ status }: ApiErrorRecord): boolean =>
  REPEATING_STATUSES.has(status);
