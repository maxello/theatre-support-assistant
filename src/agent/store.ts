// Conversation persistence used by the core (SPEC §4, §5.3). The core reads
// the conversation by (id, userId) as defence in depth only. Isolation
// between visitors of the same persona (§3.4, §8.1: conversations belong to
// (userId, visitor_id)) is the caller's job and is enforced in 5b before
// runAgent is called. The DB client is injected, so unit tests use an
// in-memory store instead.

import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import type { CardEvent, StoredCitation } from "./events";
import type { SupportTicketCategory } from "./tools/support-tickets";

export interface StoredConversation {
  id: string;
  status: "bot" | "handed_off" | "closed";
}

export interface ToolCallRecord {
  tool: string;
  input: unknown;
  // Validated tool output; null when the call failed.
  result: unknown;
  isError: boolean;
  startedAt: Date;
  durationMs: number;
}

export interface AssistantTurn {
  conversationId: string;
  text: string;
  createdAt: Date;
  toolCalls: ToolCallRecord[];
  // Cards of the reply (US-6a); absent or empty = none (stored as null).
  cards?: CardEvent[];
  // Accepted citations in event order (US-11b); absent or empty = none.
  citations?: StoredCitation[];
  // The reply cites something it may not (US-11b); absent = false.
  unsourced?: boolean;
}

export interface ConversationStore {
  findConversation(
    id: string,
    userId: string,
  ): Promise<StoredConversation | null>;
  // The categories of the support tickets this conversation already has,
  // oldest first (US-15a): never their text. Handoffs are not support
  // tickets (US-16a).
  listLoggedSupportTickets(
    conversationId: string,
    userId: string,
  ): Promise<SupportTicketCategory[]>;
  // When the resolved handoffs of this conversation were resolved, oldest
  // first (Decision log "Resolve marker in the history"): only the times,
  // never their text.
  listResolvedHandoffTimes(
    conversationId: string,
    userId: string,
  ): Promise<Date[]>;
  saveAssistantTurn(turn: AssistantTurn): Promise<{ messageId: string }>;
}

const toJson = (value: unknown): Prisma.InputJsonValue =>
  value as Prisma.InputJsonValue;

const toNullableJson = (
  value: unknown,
): Prisma.InputJsonValue | typeof Prisma.DbNull =>
  value === null || value === undefined ? Prisma.DbNull : toJson(value);

export function createPrismaStore(db: PrismaClient): ConversationStore {
  return {
    async findConversation(id, userId) {
      return db.conversation.findFirst({
        where: { id, userId },
        select: { id: true, status: true },
      });
    },

    async listLoggedSupportTickets(conversationId, userId) {
      const tickets = await db.supportTicket.findMany({
        where: { conversationId, userId, type: "ticket" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { category: true },
      });
      return tickets.map((ticket) => ticket.category);
    },

    async listResolvedHandoffTimes(conversationId, userId) {
      const handoffs = await db.supportTicket.findMany({
        where: { conversationId, userId, type: "handoff", status: "resolved" },
        orderBy: [{ resolvedAt: "asc" }, { id: "asc" }],
        select: { resolvedAt: true },
      });
      // Every resolve sets `resolved_at` (operator-tickets.ts).
      return handoffs.flatMap(({ resolvedAt }) => resolvedAt ?? []);
    },

    // One transaction: the message, its tool calls and the conversation's
    // activity time, so readers never see a half-written turn.
    async saveAssistantTurn(turn) {
      const [message] = await db.$transaction([
        db.message.create({
          data: {
            conversationId: turn.conversationId,
            role: "assistant",
            text: turn.text,
            createdAt: turn.createdAt,
            cards: turn.cards?.length ? toJson(turn.cards) : Prisma.DbNull,
            citations: turn.citations?.length
              ? toJson(turn.citations)
              : Prisma.DbNull,
            unsourced: turn.unsourced ?? false,
            toolCalls: {
              create: turn.toolCalls.map((call) => ({
                tool: call.tool,
                input: toJson(call.input ?? {}),
                result: toNullableJson(call.result),
                isError: call.isError,
                startedAt: call.startedAt,
                durationMs: call.durationMs,
              })),
            },
          },
          select: { id: true },
        }),
        db.conversation.update({
          where: { id: turn.conversationId },
          data: { lastActiveAt: turn.createdAt },
        }),
      ]);
      return { messageId: message.id };
    },
  };
}
