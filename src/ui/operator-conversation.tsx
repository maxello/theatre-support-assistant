// The conversation in the operator's ticket pane (US-17b; DESIGN.md §5.15
// "Conversation"; Decision log "US-17b preview fixes" (2)): the chat's own
// message parts, as the customer saw them: the customer on the right,
// Box office and Duty manager on the left, a notice on the pinstripe. The
// panel adds the time to each label and, under a message, its tool calls
// (folded in a native details) and the unsourced note. Citations are the
// chat's citation block. All text is React text nodes.

import { ChatNotice } from "./chat-notice";
import { ReplyCitations } from "./citation-block";
import { CustomerMessage, StaffMessage } from "./messages";
import {
  messageLabel,
  prettyJson,
  toolCallsSummary,
  type ConversationView,
  type MessageView,
  type ToolCallView,
} from "./operator-panel-state";
import { londonClock, londonClockSeconds } from "./operator-time";

const label = "text-label text-paper-muted uppercase";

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

// What the panel adds under a message: the unsourced note and tool calls.
function Extras({ message }: { message: MessageView }) {
  return (
    <>
      {message.role === "assistant" && message.unsourced && (
        <p className="mt-2.5 border border-dashed border-paper-muted px-3 py-2 text-small">
          Unsourced: this reply states a rule with no house-rule quote behind
          it.
        </p>
      )}
      {message.toolCalls.length > 0 && <ToolCalls calls={message.toolCalls} />}
    </>
  );
}

function Message({ message }: { message: MessageView }) {
  const time = londonClock(message.createdAt);
  const speaker = messageLabel(message.role);
  if (message.role === "notice") {
    return (
      <li>
        <ChatNotice label={`${speaker} · ${time}`} text={message.text} />
        <Extras message={message} />
      </li>
    );
  }
  if (message.role === "user") {
    return (
      <CustomerMessage label={speaker} time={time} text={message.text}>
        <Extras message={message} />
      </CustomerMessage>
    );
  }
  return (
    <StaffMessage label={speaker} time={time} text={message.text}>
      <ReplyCitations citations={message.citations} />
      <Extras message={message} />
    </StaffMessage>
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
    <ol aria-label="Conversation" className="mt-3 flex flex-col gap-6">
      {conversation.messages.map((message) => (
        <Message key={message.id} message={message} />
      ))}
    </ol>
  );
}
