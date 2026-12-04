// Stored conversation messages → model messages. Earlier turns are sent as
// text only (no tool calls, no thinking blocks), so no thinking block from an
// earlier turn is ever replayed and the history-editing check of preserved
// thinking has nothing to reject. Operator replies and notices are not sent
// to the model in 5a (stage 5 decides). Messages with empty or blank text are
// skipped: the API rejects empty content in earlier turns.

import type { MessageParam } from "@anthropic-ai/sdk/resources/messages";

export interface HistoryMessage {
  role: "user" | "assistant" | "operator" | "notice";
  text: string;
}

export function toModelMessages(
  history: readonly HistoryMessage[],
): MessageParam[] {
  const messages: MessageParam[] = [];
  for (const message of history) {
    if (message.text.trim() === "") continue;
    if (message.role === "user" || message.role === "assistant") {
      messages.push({ role: message.role, content: message.text });
    }
  }
  return messages;
}
