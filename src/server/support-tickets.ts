// Support ticket data access (SPEC §4, §6.3, §8.1; US-15a). No `next/*`. The
// owner is the conversation's (user, visitor), read by (id, userId), never a
// value from the model. The unique idempotency key decides a repeated or
// concurrent call: the first insert wins and the others return its row.
//
// Reads (US-15b) share one condition: the support tickets of this user and
// this visitor, from a live conversation or a live seed copy. Templates have
// no visitor, so they never match; only their number is read, for the login
// screen. Handoffs (US-16a) are rows of their own type and are never
// counted or listed as support tickets.

import { createHash } from "node:crypto";
import type { MySupportTicketsData } from "@/agent/tools/my-support-tickets";
import type { SupportTicketsData } from "@/agent/tools/support-tickets";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { isUniqueViolation } from "./chat";
import { liveConversationWhere, liveSeedCopyWhere } from "./cleanup";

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

const ownLiveWhere = (
  userId: string,
  visitorId: string,
  now: Date,
): Prisma.SupportTicketWhereInput => ({
  userId,
  visitorId,
  type: "ticket",
  OR: [{ conversation: liveConversationWhere(now) }, liveSeedCopyWhere(now)],
});

const UNRESOLVED: Prisma.SupportTicketWhereInput = {
  status: { in: ["open", "in_progress"] },
};

export function createMySupportTicketsData(
  db: PrismaClient,
): MySupportTicketsData {
  return {
    async listMine({ conversationId, userId, now, limit }) {
      const conversation = await db.conversation.findFirst({
        where: { id: conversationId, userId },
        select: { visitorId: true },
      });
      if (!conversation) return null;

      const where = ownLiveWhere(userId, conversation.visitorId, now);
      const [supportTickets, total] = await Promise.all([
        db.supportTicket.findMany({
          where,
          select: {
            subject: true,
            category: true,
            status: true,
            createdAt: true,
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: limit,
        }),
        db.supportTicket.count({ where }),
      ]);
      return { supportTickets, total };
    },
  };
}

// The user's live unresolved support tickets in this visitor's browser.
export function countUnresolvedSupportTickets(
  db: PrismaClient,
  { userId, visitorId, now }: { userId: string; visitorId: string; now: Date },
): Promise<number> {
  return db.supportTicket.count({
    where: { AND: [ownLiveWhere(userId, visitorId, now), UNRESOLVED] },
  });
}

// The number of unresolved templates by user id; never their content.
export async function countUnresolvedTemplates(
  db: PrismaClient,
): Promise<Map<string, number>> {
  const groups = await db.supportTicket.groupBy({
    by: ["userId"],
    where: { isSeed: true, type: "ticket", ...UNRESOLVED },
    _count: { _all: true },
  });
  return new Map(groups.map((group) => [group.userId, group._count._all]));
}
