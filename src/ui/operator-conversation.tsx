// The conversation in the operator's ticket pane (US-17b; DESIGN.md §5.15):
// messages with their labels and rules, citations as a programme note (on
// QuoteMarkdown, Decision log "US-17b plan answers" (9)), the unsourced note
// and each message's tool calls folded in a native details. All text is
// React text nodes.

import type { StoredCitation } from "@/agent/events";
import {
  messageLabel,
  prettyJson,
  toolCallsSummary,
  type ConversationView,
  type MessageView,
  type ToolCallView,
} from "./operator-panel-state";
import { londonClock, londonClockSeconds } from "./operator-time";
import { QuoteMarkdown } from "./quote-markdown";
import { displaySectionPath } from "./section-path";

const label = "text-label text-paper-muted uppercase";

// The left rule marks the speaker together with its label.
const RULE: Record<MessageView["role"], string> = {
  user: "border-l border-paper-muted",
  assistant: "",
  operator: "border-l border-gold",
  notice: "border-l border-dashed border-paper-muted",
};

// The §5.13 programme note at the panel's size: the quote in `small`.
function OperatorCitation({ citation }: { citation: StoredCitation }) {
  return (
    <figure lang="en">
      <figcaption className="space-y-2">
        <p className={label}>From our house rules</p>
        <p className="font-display text-body leading-tight text-paper">
          {displaySectionPath(citation.sectionPath)}
        </p>
      </figcaption>
      <blockquote className="mt-2 space-y-2.5 border-l border-paper-muted pl-3.5 text-small text-paper wrap-anywhere">
        <QuoteMarkdown text={citation.quote} />
      </blockquote>
    </figure>
  );
}

function ErrorTag() {
  return (
    <span className="ml-2 inline-block border-3 border-double border-paper px-1.5 text-label text-paper uppercase no-underline">
      Error
    </span>
  );
}

const pre =
  "mt-1.5 border-l border-paper-muted pl-3 font-mono text-small whitespace-pre-wrap wrap-anywhere";

function ToolCalls({ calls }: { calls: readonly ToolCallView[] }) {
  const summary = toolCallsSummary(calls);
  return (
    <details className="mt-2.5">
      <summary className="min-h-11 cursor-pointer py-2.5 text-small underline hover:text-gold">
        {summary.text}
        {summary.hasError && <ErrorTag />}
      </summary>
      <div className="mt-2 space-y-4">
        {calls.map((call, index) => (
          <div key={index}>
            <p>
              <span className="font-semibold wrap-anywhere">{call.tool}</span>{" "}
              <span className="text-small text-paper-muted">
                {`${call.durationMs} ms · ${londonClockSeconds(call.startedAt)}`}
              </span>
              {call.isError && <ErrorTag />}
            </p>
            <p className={`mt-2 ${label}`}>Input</p>
            <pre className={pre}>{prettyJson(call.input)}</pre>
            <p className={`mt-2 ${label}`}>
              {call.isError ? "Error" : "Output"}
            </p>
            <pre className={pre}>{prettyJson(call.result)}</pre>
          </div>
        ))}
      </div>
    </details>
  );
}

export function OperatorConversation({
  conversation,
}: {
  conversation: ConversationView | null;
}) {
  if (!conversation) {
    return (
      <p className="mt-3 text-paper-muted">
        No conversation: a seed sample, not logged from a chat.
      </p>
    );
  }
  return (
    <ol aria-label="Conversation" className="mt-3 space-y-4.5">
      {conversation.messages.map((message) => (
        <li key={message.id} className={`pl-3 ${RULE[message.role]}`}>
          <p className={label}>
            {`${messageLabel(message.role)} · ${londonClock(message.createdAt)}`}
          </p>
          <p className="mt-1 whitespace-pre-wrap wrap-anywhere">
            {message.text}
          </p>
          {message.citations.length > 0 && (
            <div className="mt-2.5 space-y-4.5">
              {message.citations.map((citation, index) => (
                <OperatorCitation key={index} citation={citation} />
              ))}
            </div>
          )}
          {message.role === "assistant" && message.unsourced && (
            <p className="mt-2.5 border border-dashed border-paper-muted px-3 py-2 text-small">
              Unsourced: this reply states a rule with no house-rule quote
              behind it.
            </p>
          )}
          {message.toolCalls.length > 0 && (
            <ToolCalls calls={message.toolCalls} />
          )}
        </li>
      ))}
    </ol>
  );
}
