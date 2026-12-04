// The chat page's history (SPEC §3.4, §9.2; Decision log "Chat page
// behaviour"): the latest conversation of (userId, visitorId) with its user
// and assistant messages. Never creates a conversation; no TTL filter until
// US-10. No `next/*`.

import type { PrismaClient } from "@/generated/prisma/client";

export interface ChatHistoryMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
}

export interface ChatHistory {
  conversationId: string;
  messages: ChatHistoryMessage[];
}

export async function loadLatestConversation(
  db: PrismaClient,
  { userId, visitorId }: { userId: string; visitorId: string },
): Promise<ChatHistory | null> {
  // The same choice as the route's `conversationId: null` (chat.ts), so the
  // page shows the conversation a first send would continue.
  const conversation = await db.conversation.findFirst({
    where: { userId, visitorId },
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
    select: { id: true, role: true, text: true },
  });
  return {
    conversationId: conversation.id,
    messages: rows.map((row) => ({
      id: row.id,
      role: row.role === "user" ? "user" : "assistant",
      text: row.text,
    })),
  };
}
