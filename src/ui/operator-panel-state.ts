// The operator panel's rules (US-17b; DESIGN.md §5.15; Decision log
// "US-17b details", "US-17b plan answers"). Pure functions over the
// operator API shapes, so the rules are unit-tested without a DOM; the
// client component only wires them to state, requests and focus.

import type { z } from "zod";
import {
  OPERATOR_REPLY_MAX_CHARS,
  OperatorError,
  TicketId,
  type QueueItem,
  type ReplyResponse,
  type StatusResponse,
  type TicketViewResponse,
} from "@/server/operator-schema";
import { CHAT_ERROR } from "./chat-controller";
import { relativeTime } from "./operator-time";

export type QueueRow = z.infer<typeof QueueItem>;
export type TicketView = z.infer<typeof TicketViewResponse>;
export type ConversationView = NonNullable<TicketView["conversation"]>;
export type MessageView = ConversationView["messages"][number];
export type ToolCallView = MessageView["toolCalls"][number];
export type TicketStatus = QueueRow["status"];
export type TicketType = QueueRow["type"];
export type TicketCategory = QueueRow["category"];
export type ReplyResult = z.infer<typeof ReplyResponse>;
export type StatusResult = z.infer<typeof StatusResponse>;
export type ConflictCode =
  | "reply_not_allowed"
  | "ticket_resolved"
  | "invalid_transition"
  | "reply_limit";

export interface QueueFilters {
  status: "all" | TicketStatus;
  type: "all" | TicketType;
}

export type OperatorResult =
  | { kind: "ok"; body: unknown }
  | { kind: "not_found" }
  | { kind: "unauthorized" }
  | { kind: "conflict"; code: ConflictCode }
  | { kind: "retryable" }
  | { kind: "failed" };

export interface Draft {
  text: string;
  clientMessageId: string;
}

export const REPLY_LIMIT_TEXT =
  "This conversation already has 10 replies, the most the demo allows.";
export const CHANGED_TEXT =
  "This ticket has changed. Refresh to see its current state.";

export function filterQueue(
  items: readonly QueueRow[],
  filters: QueueFilters,
): QueueRow[] {
  return items.filter(
    (item) =>
      (filters.status === "all" || item.status === filters.status) &&
      (filters.type === "all" || item.type === filters.type),
  );
}

export const queueCountText = (shown: number, total: number): string =>
  `· ${shown} of ${total}`;

const STATUS_LABEL: Record<TicketStatus, string> = {
  open: "Open",
  in_progress: "In progress",
  resolved: "Resolved",
};
const TYPE_LABEL: Record<TicketType, string> = {
  handoff: "Handoff",
  ticket: "Support ticket",
};
const CATEGORY_LABEL: Record<TicketCategory, string> = {
  tickets: "Tickets",
  accessibility: "Accessibility",
  lost_property: "Lost property",
  complaint: "Complaint",
  other: "Other",
};
const MESSAGE_LABEL: Record<MessageView["role"], string> = {
  user: "Customer",
  assistant: "Box office",
  operator: "Duty manager",
  notice: "Notice to the customer",
};

export const statusLabel = (status: TicketStatus) => STATUS_LABEL[status];
export const typeLabel = (type: TicketType) => TYPE_LABEL[type];
export const categoryLabel = (category: TicketCategory) =>
  CATEGORY_LABEL[category];
export const messageLabel = (role: MessageView["role"]) => MESSAGE_LABEL[role];

export function chatFact(view: TicketView): string {
  switch (view.conversation?.status) {
    case "handed_off":
      return "Waiting for staff";
    case "bot":
      return "With the assistant";
    default:
      return "None";
  }
}

// Only an unresolved handoff whose conversation is live and not closed
// takes replies (Decision log "US-17b plan answers" (11)).
export function replyBox(
  view: TicketView,
  maxReplies: number,
): { shown: boolean; replies: number; atLimit: boolean } {
  const { ticket, conversation } = view;
  const replies =
    conversation?.messages.filter((m) => m.role === "operator").length ?? 0;
  const shown =
    ticket.type === "handoff" &&
    ticket.status !== "resolved" &&
    conversation !== null &&
    conversation.status !== "closed";
  return { shown, replies, atLimit: replies >= maxReplies };
}

export const counterText = (
  chars: number,
  replies: number,
  maxReplies: number,
): string =>
  `${chars} of ${OPERATOR_REPLY_MAX_CHARS} characters · ${replies} of ${maxReplies} replies`;

export function toolCallsSummary(calls: readonly ToolCallView[]): {
  text: string;
  hasError: boolean;
} {
  const count =
    calls.length === 1 ? "1 tool call" : `${calls.length} tool calls`;
  return {
    text: `${count}: ${calls.map((c) => c.tool).join(", ")}`,
    hasError: calls.some((c) => c.isError),
  };
}

export const prettyJson = (value: unknown): string =>
  JSON.stringify(value, null, 2) ?? "null";

export const confirmText = (type: TicketType): string =>
  type === "handoff"
    ? "Resolve this handoff? The conversation goes back to the assistant, and a resolved ticket cannot be reopened."
    : "Resolve this ticket? A resolved ticket cannot be reopened.";

export function resolvedText(
  ticket: Pick<TicketView["ticket"], "type" | "resolvedAt" | "operatorName">,
  now: string,
): string {
  const when = ticket.resolvedAt
    ? ` ${relativeTime(ticket.resolvedAt, now)}`
    : "";
  const who = ticket.operatorName ? ` by ${ticket.operatorName}` : "";
  const back =
    ticket.type === "handoff"
      ? " The conversation is back with the assistant."
      : "";
  return `Resolved${when}${who}.${back}`;
}

// `status` is null for a network error (no response).
export function readOperatorResponse(
  status: number | null,
  body: unknown,
): OperatorResult {
  if (status === null || status >= 500) return { kind: "retryable" };
  if (status === 200 || status === 201) return { kind: "ok", body };
  if (status === 401) return { kind: "unauthorized" };
  if (status === 404) return { kind: "not_found" };
  if (status === 409) {
    const parsed = OperatorError.safeParse(body);
    if (parsed.success && parsed.data.code) {
      return { kind: "conflict", code: parsed.data.code };
    }
  }
  return { kind: "failed" };
}

// The error sentence for a failed reply or action, or null when the panel
// does something else instead (401: the login screen; 404: the not-found
// view) or there is no error.
export function operatorErrorText(result: OperatorResult): string | null {
  switch (result.kind) {
    case "ok":
    case "unauthorized":
    case "not_found":
      return null;
    case "conflict":
      return result.code === "reply_limit" ? REPLY_LIMIT_TEXT : CHANGED_TEXT;
    case "retryable":
    case "failed":
      return CHAT_ERROR;
  }
}

// Whether a failed reply offers "Try again" (US-17b preview fixes, round 3):
// the generic failure only, never a 409. Called for a reply that failed, so
// `ok` here is a 200/201 whose body could not be read.
export function canRetryReply(result: OperatorResult): boolean {
  return (
    result.kind === "retryable" ||
    result.kind === "failed" ||
    result.kind === "ok"
  );
}

export type TicketParam =
  { kind: "none" } | { kind: "malformed" } | { kind: "id"; id: string };

// The ticket a URL's query names, read as the server page reads it: a
// repeated parameter or anything but a UUID is malformed. Lower case, as the
// API returns ids, so the two compare equal.
export function ticketFromSearch(search: string): TicketParam {
  const values = new URLSearchParams(search).getAll("ticket");
  if (values.length === 0) return { kind: "none" };
  const id = TicketId.safeParse(values.length === 1 ? values[0] : null);
  return id.success
    ? { kind: "id", id: id.data.toLowerCase() }
    : { kind: "malformed" };
}

export const newDraft = (clientMessageId: string): Draft => ({
  text: "",
  clientMessageId,
});

// An edit keeps the id, also after a failed send (plan answer 12).
export const editDraft = (draft: Draft, text: string): Draft => ({
  ...draft,
  text,
});

// Whether a successful reply request brought back another text than the one
// sent: an earlier attempt with the same clientMessageId had been stored, and
// the sent text was not. The server stores a reply trimmed.
export const isReplayOfOtherText = (
  reply: ReplyResult,
  sentText: string,
): boolean => reply.message.text !== sentText.trim();

export function applyReply(view: TicketView, reply: ReplyResult): TicketView {
  const conversation = view.conversation;
  const known = conversation?.messages.some((m) => m.id === reply.message.id);
  return {
    ticket: {
      ...view.ticket,
      status: reply.ticket.status,
      operatorName: reply.ticket.operatorName,
    },
    conversation:
      conversation && !known
        ? {
            ...conversation,
            messages: [
              ...conversation.messages,
              {
                ...reply.message,
                citations: [],
                unsourced: false,
                toolCalls: [],
              },
            ],
          }
        : conversation,
  };
}

export function applyStatusToQueue(
  queue: readonly QueueRow[],
  id: string,
  ticket: Pick<QueueRow, "status" | "operatorName">,
): QueueRow[] {
  return queue.map((row) =>
    row.id === id
      ? { ...row, status: ticket.status, operatorName: ticket.operatorName }
      : row,
  );
}

// Polling (US-17c). What the panel shows, and what one poll brought.
export interface ShownData {
  queue: readonly QueueRow[];
  // The open ticket's view, or null.
  view: TicketView | null;
}

export interface OperatorPoll {
  queue: QueueRow[];
  // `none`: no ticket was asked for. `failed`: the queue loaded, the ticket
  // did not (network, 5xx, invalid body).
  ticket:
    | { kind: "none" }
    | { kind: "view"; view: TicketView }
    | { kind: "not_found"; id: string }
    | { kind: "failed" };
}

// Whether a poll brought anything new: any difference in the queue, its
// order included, or in the open ticket. Restarts the idle window.
export function pollChanged(shown: ShownData, poll: OperatorPoll): boolean {
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  if (!same(shown.queue, poll.queue)) return true;
  if (poll.ticket.kind === "not_found") return true;
  return poll.ticket.kind === "view" && !same(shown.view, poll.ticket.view);
}

// What a poll announces (Decision log "US-17c scope" (5)), or "": a customer
// message the open ticket did not show yet, and a ticket id not seen before.
export function pollAnnouncement(
  shownView: TicketView | null,
  poll: OperatorPoll,
  seenTickets: ReadonlySet<string>,
): string {
  const sentences: string[] = [];
  if (
    poll.ticket.kind === "view" &&
    shownView?.ticket.id === poll.ticket.view.ticket.id
  ) {
    const known = new Set(shownView.conversation?.messages.map((m) => m.id));
    const { ticket, conversation } = poll.ticket.view;
    if (
      conversation?.messages.some((m) => m.role === "user" && !known.has(m.id))
    ) {
      sentences.push(`New message from ${ticket.customerName}.`);
    }
  }
  if (poll.queue.some((row) => !seenTickets.has(row.id))) {
    sentences.push("New ticket in the queue.");
  }
  return sentences.join(" ");
}
