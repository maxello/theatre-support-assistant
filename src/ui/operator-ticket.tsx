// The operator's ticket pane (US-17b; DESIGN.md §5.15 "Ticket column"):
// the ticket with its facts, actions, summary, conversation, return hint
// and composer, or the not-found, empty and load-error views. The pane
// flows with the page (no scroll of its own); the composer is the chat's,
// pinned to the bottom of the window (Decision log "US-17b preview fixes").
// Presentational: the panel passes state and handlers. Focus targets have
// fixed ids (OPERATOR_FOCUS_IDS) for the panel's focus moves.

import Link from "next/link";
import { useRef, type Ref } from "react";
import { CHAT_ERROR } from "./chat-controller";
import { Composer } from "./composer";
import { ErrorFrame } from "./error-frame";
import { HintGroup } from "./hint-group";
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
  // Scrolled into view (above the composer) after a send.
  hint: "operator-reply-hint",
  // Scrolled into view (above the composer) after a failed send.
  replyError: "operator-reply-error",
} as const;

const COUNTER_ID = "operator-reply-counter";

export type TicketPaneState =
  | { kind: "empty" }
  // Another ticket than the one on screen before is loading (browser back).
  | { kind: "loading" }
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
  // The composer.
  draft: string;
  onDraftChange: (text: string) => void;
  sending: boolean;
  replyError: string | null;
  replySent: boolean;
  onSend: () => void;
  // Set only for a reply error that can be repeated: "Try again".
  onRetryReply?: () => void;
  // False until the panel hydrates: "Send" waits for it, as in the chat.
  hydrated?: boolean;
  // The composer band, measured by the panel for its scroll padding.
  composerRef?: Ref<HTMLDivElement>;
}

const label = "text-label text-paper-muted uppercase";
// The title takes focus only from code (tabindex -1), with no ring.
const titleClass = "wrap-anywhere focus:outline-none";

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
      {actionError !== null && <ErrorFrame role="status" text={actionError} />}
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

// The chat's composer, only on an unresolved handoff with a live
// conversation; pinned to the bottom of the window (sticky in the article,
// which fills the column).
function Reply({
  view,
  maxReplies,
  draft,
  onDraftChange,
  sending,
  onSend,
  hydrated = true,
  composerRef,
}: Pick<
  OperatorTicketPaneProps,
  | "maxReplies"
  | "draft"
  | "onDraftChange"
  | "sending"
  | "onSend"
  | "hydrated"
  | "composerRef"
> & { view: TicketView }) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const box = replyBox(view, maxReplies);
  // Send stays enabled with an empty draft, as in the chat; the submit guard
  // ignores it.
  const sendDisabled = !hydrated || box.atLimit || sending;
  const canSend = !sendDisabled && draft.trim() !== "";
  return (
    <Composer
      ref={composerRef}
      // Below lg the band spans the window, as in the chat: the negative
      // margins cancel the side padding of main. In a window lower than 480px
      // it is not pinned: with the header band it would cover the ticket.
      className="sticky bottom-0 z-10 mt-auto max-lg:-mx-4 [@media(max-height:479.98px)]:static"
      wide
      inputId={OPERATOR_FOCUS_IDS.reply}
      inputRef={inputRef}
      label={`Reply to ${view.ticket.customerName}`}
      labelVisible
      labelHeading
      placeholder="Write as the duty manager"
      maxLength={1000}
      value={draft}
      onChange={onDraftChange}
      onSubmit={() => {
        if (canSend) onSend();
      }}
      inputDisabled={box.atLimit}
      sendDisabled={sendDisabled}
      describedBy={COUNTER_ID}
      sendId={OPERATOR_FOCUS_IDS.send}
      afterSlot={
        <>
          <p id={COUNTER_ID} className="mt-2 text-small text-paper-muted">
            {counterText(draft.length, box.replies, maxReplies)}
          </p>
          {box.atLimit && (
            <p className="mt-2 text-paper-muted">{REPLY_LIMIT_TEXT}</p>
          )}
        </>
      }
    />
  );
}

function Ticket(props: OperatorTicketPaneProps & { view: TicketView }) {
  const { view, now, maxReplies, replyError, replySent, onRetryReply } = props;
  const { ticket } = view;
  const facts: [string, string][] = [
    ["Customer", ticket.customerName],
    ["Opened", relativeTime(ticket.createdAt, now)],
    ["Operator", ticket.operatorName ?? "Not taken yet"],
    ["Chat", chatFact(view)],
  ];
  const resolved = ticket.status === "resolved";
  const composer = !resolved && replyBox(view, maxReplies).shown;
  return (
    <article className={`flex flex-1 flex-col ${composer ? "" : "pb-6"}`}>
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
      <div className={composer ? "pb-6" : ""}>
        <h3 className={`mt-6 font-sans ${label}`}>Conversation</h3>
        <OperatorConversation conversation={view.conversation} />
        {replySent && (
          <div id={OPERATOR_FOCUS_IDS.hint} className="mt-6 scroll-mb-6">
            <HintGroup role="status">
              <p>Reply sent. Switch back to the customer tab to see it.</p>
              <div>
                <Link href="/chat" className="button-link">
                  Back to chat
                </Link>
              </div>
            </HintGroup>
          </div>
        )}
        {composer && replyError !== null && (
          <div id={OPERATOR_FOCUS_IDS.replyError} className="mt-6 scroll-mb-6">
            <ErrorFrame
              role="status"
              text={replyError}
              onRetry={onRetryReply}
            />
          </div>
        )}
        {!resolved && !composer && (
          <p className="mt-6 border-l border-dashed border-paper-muted pl-3 text-paper-muted">
            Replies go to handoffs only.
          </p>
        )}
      </div>
      {composer && <Reply {...props} />}
    </article>
  );
}

export function OperatorTicketPane(props: OperatorTicketPaneProps) {
  const { state, loading, loadFailed, onRetryLoad, onBackToQueue } = props;
  return (
    <section
      aria-label="Ticket"
      aria-busy={loading || (state.kind === "loading" && !loadFailed)}
      className={`flex min-w-0 flex-1 flex-col ${state.kind === "view" ? "" : "pb-6"}`}
    >
      <button
        type="button"
        className="text-button mb-4 self-start lg:hidden"
        onClick={onBackToQueue}
      >
        <span aria-hidden="true">← </span>Queue
      </button>
      {loadFailed && (
        <div className="mb-5">
          <ErrorFrame
            role="status"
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
