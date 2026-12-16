// The chat page's history (SPEC §3.4, §9.2; Decision log "Chat page
// behaviour", "US-6b details"): the latest conversation of (userId,
// visitorId) with its user and assistant messages and each assistant
// message's stored cards, citations and unsourced flag (US-11b). Never creates a conversation; expired conversations
// are skipped with the injected `now` (US-10). No `next/*`.

import { z } from "zod";
import { StoredCard, StoredCitation, type CardEvent } from "@/agent/events";
import type { PrismaClient } from "@/generated/prisma/client";
import { liveConversationWhere } from "./cleanup";
import { logError } from "./log";

export interface ChatHistoryMessage {
  id: string;
  role: "user" | "assistant";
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

  // Operator and notice rows wait for stage 5 (Decision log "History sent to
  // the model").
  const rows = await db.message.findMany({
    where: {
      conversationId: conversation.id,
      role: { in: ["user", "assistant"] },
    },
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
        role: row.role === "user" ? "user" : "assistant",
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
