// The chat page's history (SPEC §3.4, §9.2; Decision log "Chat page
// behaviour", "US-6b details", "US-16b details" (7)): the latest
// conversation of (userId, visitorId) with its user, assistant, notice and
// operator messages in order, and each assistant message's stored cards,
// citations and unsourced flag (US-11b). Never creates a conversation;
// expired conversations are skipped with the injected `now` (US-10). Its
// status and unresolved handoff come from loadHandoffState (US-16b). What is
// sent to the model is built elsewhere and still skips operator and notice
// rows (Decision log "History sent to the model"). No `next/*`.

import { z } from "zod";
import { StoredCard, StoredCitation, type CardEvent } from "@/agent/events";
import type { PrismaClient } from "@/generated/prisma/client";
import { liveConversationWhere } from "./cleanup";
import { logError } from "./log";

export interface ChatHistoryMessage {
  id: string;
  role: "user" | "assistant" | "notice" | "operator";
  text: string;
  // Valid stored cards (US-6b); absent when there are none.
  cards?: CardEvent[];
  // Valid stored citations (US-11b); absent when there are none.
  citations?: StoredCitation[];
  // Present only on a flagged assistant message (US-11b).
  unsourced?: true;
}

export interface ChatHistory {
  conversationId: string;
  messages: ChatHistoryMessage[];
}

// `messages.cards` (Decision log "Cards stored with messages") and, the same
// way, `messages.citations` (US-11b): validated entry by entry, so one bad entry drops only itself. The error is logged by
// name only, never with message or card text (SPEC §8.4).
function validEntries<T>(stored: unknown, schema: z.ZodType<T>): T[] {
  if (stored === null || stored === undefined) return [];
  const entries = z.array(z.unknown()).safeParse(stored);
  if (!entries.success) {
    logError("chat-history", entries.error);
    return [];
  }
  const valid: T[] = [];
  let invalid: z.ZodError | undefined;
  for (const entry of entries.data) {
    const parsed = schema.safeParse(entry);
    if (parsed.success) valid.push(parsed.data);
    else invalid ??= parsed.error;
  }
  if (invalid) logError("chat-history", invalid);
  return valid;
}

export interface HandoffState {
  status: "bot" | "handed_off" | "closed";
  handoffTicketId: string | null;
}

// The id of the conversation's unresolved (open or in_progress) handoff, or
// null (US-16b; SPEC §6.3: at most one, by the partial unique index).
export async function findUnresolvedHandoffId(
  db: PrismaClient,
  conversationId: string,
): Promise<string | null> {
  const handoff = await db.supportTicket.findFirst({
    where: { conversationId, type: "handoff", status: { not: "resolved" } },
    select: { id: true },
  });
  return handoff?.id ?? null;
}

// The chat page's status and handoff ticket id for a conversation the caller
// already read as the session's own (US-16b; Decision log "US-16b details"
// (7)). A conversation gone meanwhile reads as bot with no handoff.
export async function loadHandoffState(
  db: PrismaClient,
  conversationId: string,
): Promise<HandoffState> {
  const conversation = await db.conversation.findUnique({
    where: { id: conversationId },
    select: { status: true },
  });
  return {
    status: conversation?.status ?? "bot",
    handoffTicketId: await findUnresolvedHandoffId(db, conversationId),
  };
}

export async function loadLatestConversation(
  db: PrismaClient,
  { userId, visitorId, now }: { userId: string; visitorId: string; now: Date },
): Promise<ChatHistory | null> {
  // The same choice as the route's `conversationId: null` (chat.ts), so the
  // page shows the conversation a first send would continue.
  const conversation = await db.conversation.findFirst({
    where: { userId, visitorId, ...liveConversationWhere(now) },
    orderBy: [{ lastActiveAt: "desc" }, { id: "desc" }],
    select: { id: true },
  });
  if (!conversation) return null;

  // Every role in order (US-16b): notices and operator replies are shown.
  const rows = await db.message.findMany({
    where: { conversationId: conversation.id },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      role: true,
      text: true,
      cards: true,
      citations: true,
      unsourced: true,
    },
  });
  return {
    conversationId: conversation.id,
    messages: rows.map((row) => {
      const message: ChatHistoryMessage = {
        id: row.id,
        role: row.role,
        text: row.text,
      };
      const cards = validEntries(row.cards, StoredCard);
      if (cards.length > 0) message.cards = cards;
      const citations = validEntries(row.citations, StoredCitation);
      if (citations.length > 0) message.citations = citations;
      // The stored flag stands (plan Q9); present only when set (A1).
      if (row.unsourced) message.unsourced = true;
      return message;
    }),
  };
}
