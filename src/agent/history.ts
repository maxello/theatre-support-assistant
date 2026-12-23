// Stored conversation messages → model messages. Earlier turns are sent as
// text only (no tool calls, no thinking blocks), so no thinking block from an
// earlier turn is ever replayed and the history-editing check of preserved
// thinking has nothing to reject. Operator replies go in as assistant text
// labelled "Duty manager: " and notices are left out (US-17a; Decision log
// "US-17 scope" (3)). Where a handoff was resolved, a fixed assistant line is
// added (Decision log "Resolve marker in the history"): without it the old
// complaint and the visitor's next message can be joined into one turn. It is
// never stored or shown. One entry per stored row: the Messages API joins
// consecutive same-role turns itself. Messages with empty or blank text are
// skipped: the API rejects empty content in earlier turns.

import type { MessageParam } from "@anthropic-ai/sdk/resources/messages";

export interface HistoryMessage {
  role: "user" | "assistant" | "operator" | "notice";
  text: string;
  // When the row was stored; absent for a caller without a database.
  createdAt?: Date;
}

export const DUTY_MANAGER_LABEL = "Duty manager: ";
export const RESOLVED_HANDOFF_MARKER =
  "The duty manager has closed this handoff. The conversation is back with me, the assistant.";

// Where the marker of each resolved handoff goes: the index of the message it
// stands before. Never past the visitor's latest message, which ends the
// history, so the request never ends with an assistant turn.
function markerPositions(
  history: readonly HistoryMessage[],
  resolvedAt: readonly Date[],
): number[] {
  const latest = history.length - 1;
  return resolvedAt.map((time) => {
    const next = history.findIndex(
      ({ createdAt }) => createdAt !== undefined && createdAt > time,
    );
    if (next === -1) return latest;
    // A request can take its `now` just before the resolve and still run as
    // `bot`: its message is then older than the resolve, but its reply (or
    // the notice of a new handoff) is newer. The bot answers only after a
    // resolve, so that message belongs below the marker, and the marker keeps
    // its place on later turns.
    const answersPrevious =
      (history[next].role === "assistant" || history[next].role === "notice") &&
      history[next - 1]?.role === "user";
    return Math.min(answersPrevious ? next - 1 : next, latest);
  });
}

export function toModelMessages(
  history: readonly HistoryMessage[],
  // When the conversation's handoffs were resolved, oldest first.
  resolvedAt: readonly Date[] = [],
): MessageParam[] {
  const markers = markerPositions(history, resolvedAt);
  const messages: MessageParam[] = [];
  for (const [index, message] of history.entries()) {
    for (const position of markers) {
      // Nothing before it: the request must not start with an assistant turn.
      if (position === index && messages.length > 0) {
        messages.push({ role: "assistant", content: RESOLVED_HANDOFF_MARKER });
      }
    }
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
