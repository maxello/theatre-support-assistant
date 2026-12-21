// Stored conversation messages → model messages. Earlier turns are sent as
// text only (no tool calls, no thinking blocks), so no thinking block from an
// earlier turn is ever replayed and the history-editing check of preserved
// thinking has nothing to reject. Operator replies go in as assistant text
// labelled "Duty manager: " and notices are left out (US-17a; Decision log
// "US-17 scope" (3)). One entry per stored row: the Messages API joins
// consecutive same-role turns itself. Messages with empty or blank text are
// skipped: the API rejects empty content in earlier turns.

import type { MessageParam } from "@anthropic-ai/sdk/resources/messages";

export interface HistoryMessage {
  role: "user" | "assistant" | "operator" | "notice";
  text: string;
}

export const DUTY_MANAGER_LABEL = "Duty manager: ";

export function toModelMessages(
  history: readonly HistoryMessage[],
): MessageParam[] {
  const messages: MessageParam[] = [];
  for (const message of history) {
    if (message.text.trim() === "") continue;
    if (message.role === "user" || message.role === "assistant") {
      messages.push({ role: message.role, content: message.text });
    } else if (message.role === "operator") {
      messages.push({
        role: "assistant",
        content: `${DUTY_MANAGER_LABEL}${message.text}`,
      });
    }
  }
  return messages;
}
