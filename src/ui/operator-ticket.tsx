// The operator's ticket pane (US-17b; DESIGN.md §5.15 "Ticket pane"):
// the ticket with its facts, actions, summary, conversation and reply box,
// or the not-found, empty and load-error views. Presentational: the panel
// passes state and handlers. Focus targets have fixed ids
// (OPERATOR_FOCUS_IDS) for the panel's focus moves.

import Link from "next/link";
import { CHAT_ERROR } from "./chat-controller";
import { OperatorConversation } from "./operator-conversation";
import {
  REPLY_LIMIT_TEXT,
  categoryLabel,
  chatFact,
  confirmText,
  counterText,
  replyBox,
  resolvedText,
  typeLabel,
  type TicketView,
} from "./operator-panel-state";
import { StatusTag } from "./operator-queue";
import { relativeTime } from "./operator-time";

export const OPERATOR_FOCUS_IDS = {
  title: "operator-ticket-title",
  resolve: "operator-resolve",
  cancel: "operator-resolve-cancel",
  reply: "operator-reply",
  // Buttons that lose focus while disabled during their request; focus
  // returns to them after a failure (plan answer 6 (e)).
  markInProgress: "operator-mark-in-progress",
  confirmResolve: "operator-resolve-confirm",
  send: "operator-reply-send",
} as const;

const COUNTER_ID = "operator-reply-counter";

export type TicketPaneState =
  | { kind: "empty" }
  | { kind: "not_found" }
  | { kind: "view"; view: TicketView };

export interface OperatorTicketPaneProps {
  state: TicketPaneState;
  now: string;
  maxReplies: number;
  // A ticket is loading: the pane is aria-busy and keeps its content.
  loading: boolean;
  // Opening a ticket failed (network or 5xx): the error with "Try again".
  loadFailed: boolean;
  onRetryLoad: () => void;
  onBackToQueue: () => void;
  // Status actions.
  confirming: boolean;
  actionBusy: boolean;
  actionError: string | null;
  onMarkInProgress: () => void;
  onResolve: () => void;
  onConfirmResolve: () => void;
  onCancelResolve: () => void;
  // The reply box.
  draft: string;
  onDraftChange: (text: string) => void;
  sending: boolean;
  replyError: string | null;
  replySent: boolean;
  onSend: () => void;
}

const label = "text-label text-paper-muted uppercase";
// The title takes focus only from code (tabindex -1), with no ring.
const titleClass = "wrap-anywhere focus:outline-none";

// The §5.10 error recipe: a double frame, a plain sentence in Inter 600 and,
// when the request can be repeated, "Try again". A status, so it is read
// out.
export function ErrorFrame({
  text,
  onRetry,
  retryDisabled = false,
}: {
  text: string;
  onRetry?: () => void;
  retryDisabled?: boolean;
}) {
  return (
    <div
      role="status"
      className="flex flex-col items-start gap-3 border border-paper-muted p-4 outline-1 outline-offset-3 outline-paper-muted"
    >
      <p className="font-semibold">{text}</p>
      {onRetry && (
        <button type="button" disabled={retryDisabled} onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

function Actions({
  view,
  now,
  confirming,
  actionBusy,
  actionError,
  onMarkInProgress,
  onResolve,
  onConfirmResolve,
  onCancelResolve,
}: Pick<
  OperatorTicketPaneProps,
  | "now"
  | "confirming"
  | "actionBusy"
  | "actionError"
  | "onMarkInProgress"
  | "onResolve"
  | "onConfirmResolve"
  | "onCancelResolve"
> & { view: TicketView }) {
  const { ticket } = view;
  if (ticket.status === "resolved") {
    return (
      <p className="mt-5 border-l border-dashed border-paper-muted pl-3">
        {resolvedText(ticket, now)}
      </p>
    );
  }
  return (
    <div className="mt-5 space-y-3">
      {actionError !== null && <ErrorFrame text={actionError} />}
      {confirming ? (
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
          <p className="w-full">{confirmText(ticket.type)}</p>
          <button
            type="button"
            id={OPERATOR_FOCUS_IDS.confirmResolve}
            disabled={actionBusy}
            onClick={onConfirmResolve}
          >
            Resolve
          </button>
          <button
            type="button"
            id={OPERATOR_FOCUS_IDS.cancel}
            className="text-button"
            disabled={actionBusy}
            onClick={onCancelResolve}
          >
            Cancel
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-3">
          {ticket.status === "open" && (
            <button
              type="button"
              id={OPERATOR_FOCUS_IDS.markInProgress}
              disabled={actionBusy}
              onClick={onMarkInProgress}
            >
              Mark in progress
            </button>
          )}
          <button
            type="button"
            id={OPERATOR_FOCUS_IDS.resolve}
            disabled={actionBusy}
            onClick={onResolve}
          >
            Resolve
          </button>
        </div>
      )}
    </div>
  );
}

function Reply({
  view,
  maxReplies,
  draft,
  onDraftChange,
  sending,
  replyError,
  replySent,
  onSend,
}: Pick<
  OperatorTicketPaneProps,
  | "maxReplies"
  | "draft"
  | "onDraftChange"
  | "sending"
  | "replyError"
  | "replySent"
  | "onSend"
> & { view: TicketView }) {
  if (view.ticket.status === "resolved") return null;
  const box = replyBox(view, maxReplies);
  if (!box.shown) {
    return (
      <p className="mt-6 border-l border-dashed border-paper-muted pl-3 text-paper-muted">
        Replies go to handoffs only.
      </p>
    );
  }
  const canSend = !box.atLimit && !sending && draft.trim() !== "";
  return (
    <form
      className="mt-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend) onSend();
      }}
    >
      {replySent && (
        <div role="status" className="surface mb-4 space-y-3 px-4.5 py-4">
          <p className="font-display text-body">
            Reply sent. Switch back to the customer tab to see it.
          </p>
          <Link href="/chat" className="button-link">
            Back to chat
          </Link>
        </div>
      )}
      <h3 className={label}>
        <label htmlFor={OPERATOR_FOCUS_IDS.reply}>
          {`Reply to ${view.ticket.customerName}`}
        </label>
      </h3>
      {replyError !== null && (
        <div className="mt-2.5">
          <ErrorFrame text={replyError} />
        </div>
      )}
      <div className="mt-2.5 flex items-end gap-2 border border-paper-muted bg-curtain py-1.5 pr-1.5 pl-3 has-[textarea:disabled]:border-dashed has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-3 has-[textarea:focus-visible]:outline-paper">
        <textarea
          id={OPERATOR_FOCUS_IDS.reply}
          rows={3}
          maxLength={1000}
          placeholder="Write as the duty manager"
          aria-describedby={COUNTER_ID}
          value={draft}
          disabled={box.atLimit}
          onChange={(event) => onDraftChange(event.target.value)}
          className="min-w-0 flex-1 resize-none border-0 bg-transparent py-1.5 text-body text-paper placeholder:text-paper-muted focus-visible:outline-none disabled:cursor-not-allowed"
        />
        <button type="submit" id={OPERATOR_FOCUS_IDS.send} disabled={!canSend}>
          Send
        </button>
      </div>
      <p id={COUNTER_ID} className="mt-2 text-small text-paper-muted">
        {counterText(draft.length, box.replies, maxReplies)}
      </p>
      {box.atLimit && (
        <p className="mt-2 text-paper-muted">{REPLY_LIMIT_TEXT}</p>
      )}
    </form>
  );
}

function Ticket(props: OperatorTicketPaneProps & { view: TicketView }) {
  const { view, now } = props;
  const { ticket } = view;
  const facts: [string, string][] = [
    ["Customer", ticket.customerName],
    ["Opened", relativeTime(ticket.createdAt, now)],
    ["Operator", ticket.operatorName ?? "Not taken yet"],
    ["Chat", chatFact(view)],
  ];
  return (
    <article>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-paper-muted">
        <StatusTag status={ticket.status} />
        <span>{typeLabel(ticket.type)}</span>
        <span>{categoryLabel(ticket.category)}</span>
      </p>
      <p className={`mt-3 ${label}`}>
        {ticket.type === "handoff" ? "Reason" : "Subject"}
      </p>
      <h2
        id={OPERATOR_FOCUS_IDS.title}
        tabIndex={-1}
        className={`mt-2.5 ${titleClass}`}
      >
        {ticket.subject}
      </h2>
      <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4">
        {facts.map(([term, value]) => (
          <div key={term} className="min-w-0">
            <dt className={label}>{term}</dt>
            <dd className="mt-2.5 font-semibold wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
      <Actions {...props} />
      <div className="mt-6 space-y-4">
        <div>
          <p className={label}>Summary</p>
          <p className="mt-2.5 wrap-anywhere">{ticket.summaryEn}</p>
        </div>
        <div>
          <p className={label}>Customer&apos;s words</p>
          <blockquote className="mt-2.5 border-l border-paper-muted pl-3.5 whitespace-pre-wrap wrap-anywhere">
            {ticket.originalText}
          </blockquote>
        </div>
      </div>
      <h3 className={`mt-6 ${label}`}>Conversation</h3>
      <OperatorConversation conversation={view.conversation} />
      <Reply {...props} />
    </article>
  );
}

export function OperatorTicketPane(props: OperatorTicketPaneProps) {
  const { state, loading, loadFailed, onRetryLoad, onBackToQueue } = props;
  return (
    <section
      aria-label="Ticket"
      aria-busy={loading}
      className="min-w-0 flex-1 lg:min-h-0 lg:overflow-y-auto lg:pr-4.5"
    >
      <button
        type="button"
        className="text-button mb-4 lg:hidden"
        onClick={onBackToQueue}
      >
        <span aria-hidden="true">← </span>Queue
      </button>
      {loadFailed && (
        <div className="mb-5">
          <ErrorFrame
            text={CHAT_ERROR}
            onRetry={onRetryLoad}
            retryDisabled={loading}
          />
        </div>
      )}
      {state.kind === "empty" && (
        <p className="text-paper-muted">Choose a ticket from the queue.</p>
      )}
      {state.kind === "not_found" && (
        <div>
          <h2
            id={OPERATOR_FOCUS_IDS.title}
            tabIndex={-1}
            className={titleClass}
          >
            Ticket not found
          </h2>
          <p className="mt-3">
            It may have expired, or it was created in another browser.
          </p>
        </div>
      )}
      {state.kind === "view" && <Ticket {...props} view={state.view} />}
    </section>
  );
}
