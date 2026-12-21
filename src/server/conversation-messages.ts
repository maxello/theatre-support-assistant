// Operator replies for polling (SPEC §5.6, §8.1; Decision log "US-16b
// details" (6), (8)). No `next/*`. Reads only: it never moves the
// conversation's `last_active_at`, writes no usage counter and starts no
// cleanup.
//
// The conversation is looked up by (id, userId, visitorId) from the session,
// unexpired only, so another persona's or visitor's conversation, an expired
// one and a missing one look the same. The cursor must be a message of this
// conversation (any role); the rows are the operator messages after it by
// (created_at, id).

import type { PrismaClient } from "@/generated/prisma/client";
import { findUnresolvedHandoffId } from "./chat-history";
import { liveConversationWhere } from "./cleanup";
import type { PollResponse } from "./conversation-messages-schema";

const IN_ORDER = [{ createdAt: "asc" as const }, { id: "asc" as const }];

// The poll's view, or null for "not found".
//
// Read order (plan R2): the status first, then the rows, then the ticket id.
// A reply followed by a resolve between two reads must never give
// `status: "bot"` without that reply: the poller would stop on `bot` and the
// reply would be missed until a reload. Read this way, a resolve after the
// status read only gives `handed_off` with the reply (the next poll sees
// `bot`), or a null ticket id while still `handed_off`, which only hides the
// button until then.
export async function loadOperatorMessages(
  db: PrismaClient,
  {
    conversationId,
    userId,
    visitorId,
    after,
    now,
  }: {
    conversationId: string;
    userId: string;
    visitorId: string;
    after: string | undefined;
    now: Date;
  },
): Promise<PollResponse | null> {
  const conversation = await db.conversation.findFirst({
    where: {
      id: conversationId,
      userId,
      visitorId,
      ...liveConversationWhere(now),
    },
    select: { status: true },
  });
  if (!conversation) return null;

  let cursor: { id: string; createdAt: Date } | null = null;
  if (after !== undefined) {
    cursor = await db.message.findFirst({
      where: { id: after, conversationId },
      select: { id: true, createdAt: true },
    });
    if (!cursor) return null;
  }

  const messages = await db.message.findMany({
    where: {
      conversationId,
      role: "operator",
      ...(cursor
        ? {
            OR: [
              { createdAt: { gt: cursor.createdAt } },
              { createdAt: cursor.createdAt, id: { gt: cursor.id } },
            ],
          }
        : {}),
    },
    orderBy: IN_ORDER,
    select: { id: true, text: true },
  });

  return {
    status: conversation.status,
    handoffTicketId: await findUnresolvedHandoffId(db, conversationId),
    messages,
  };
}
