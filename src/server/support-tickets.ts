// Support ticket data access (SPEC §4, §6.3, §8.1; US-15a). No `next/*`. The
// owner is the conversation's (user, visitor), read by (id, userId), never a
// value from the model. The unique idempotency key decides a repeated or
// concurrent call: the first insert wins and the others return its row.

import { createHash } from "node:crypto";
import type { SupportTicketsData } from "@/agent/tools/support-tickets";
import type { PrismaClient } from "@/generated/prisma/client";
import { isUniqueViolation } from "./chat";

export interface SupportTicketKeyParts {
  conversationId: string;
  clientMessageId: string;
  tool: string;
  ordinal: number;
}

// hash(conversation_id, client_message_id, tool name, ordinal) (SPEC §6.3).
export function supportTicketKey({
  conversationId,
  clientMessageId,
  tool,
  ordinal,
}: SupportTicketKeyParts): string {
  return createHash("sha256")
    .update(JSON.stringify([conversationId, clientMessageId, tool, ordinal]))
    .digest("hex");
}

const STORED = { category: true, subject: true } as const;

export function createSupportTicketsData(db: PrismaClient): SupportTicketsData {
  return {
    async create(ticket) {
      const { conversationId, userId } = ticket;
      const conversation = await db.conversation.findFirst({
        where: { id: conversationId, userId },
        select: { visitorId: true },
      });
      if (!conversation) return null;

      const idempotencyKey = supportTicketKey(ticket);
      // The call may have timed out meanwhile and been reported as failed.
      // An insert already on its way is a known limit.
      ticket.signal.throwIfAborted();
      try {
        return await db.supportTicket.create({
          data: {
            userId,
            conversationId,
            visitorId: conversation.visitorId,
            category: ticket.category,
            subject: ticket.subject,
            summaryEn: ticket.summaryEn,
            originalText: ticket.originalText,
            idempotencyKey,
            createdAt: ticket.now,
          },
          select: STORED,
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        return db.supportTicket.findFirstOrThrow({
          where: { idempotencyKey, conversationId, userId },
          select: STORED,
        });
      }
    },
  };
}
