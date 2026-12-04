// Reads the NDJSON body of POST /api/chat (SPEC §5.5): one JSON event per
// line, each validated with AgentEventSchema. Anything else throws
// ChatStreamError, which the chat turns into its generic error.

import { AgentEventSchema, type AgentEvent } from "@/agent/events";

export class ChatStreamError extends Error {
  constructor(message = "Invalid chat stream") {
    super(message);
    this.name = "ChatStreamError";
  }
}

function parseLine(line: string): AgentEvent {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new ChatStreamError();
  }
  const event = AgentEventSchema.safeParse(value);
  if (!event.success) throw new ChatStreamError();
  return event.data;
}

// Lines may be split anywhere across chunks, multi-byte characters too; the
// last line may have no trailing newline. Blank lines are skipped.
export async function* readChatEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<AgentEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done
        ? decoder.decode()
        : decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = done ? "" : (lines.pop() ?? "");
      for (const line of lines) {
        if (line.trim() !== "") yield parseLine(line);
      }
      if (done) {
        finished = true;
        return;
      }
    }
  } finally {
    // Stopped early (an invalid line, or the caller stopped reading): close
    // the response body instead of leaving it half read.
    if (!finished) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
