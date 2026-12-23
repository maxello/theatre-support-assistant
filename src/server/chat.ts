// Chat data access for POST /api/chat (SPEC §3.4, §6.3, §8.1). No `next/*`.
// Conversations are looked up by (id, userId, visitorId) from the session,
// unexpired only (US-10); user messages are idempotent on (conversation_id,
// client_message_id).

import { z } from "zod";
import { StoredCard, StoredCitation, type CardEvent } from "@/agent/events";
import type { HistoryMessage } from "@/agent/history";
import type { PrismaClient } from "@/generated/prisma/client";
import { liveConversationWhere } from "./cleanup";
import { logError } from "./log";

export const ChatBody = z
  .object({
    conversationId: z.uuid().nullable(),
    clientMessageId: z.uuid(),
    text: z.string().trim().min(1).max(4000),
  })
  .strict();

export type ChatBody = z.infer<typeof ChatBody>;

export interface ChatConversation {
  id: string;
  status: "bot" | "handed_off" | "closed";
}

export interface SavedReply {
  id: string;
  text: string;
  unsourced: boolean;
  // Stored cards (US-6a); absent = none.
  cards?: CardEvent[];
  // Stored citations (US-11b); absent = none.
  citations?: StoredCitation[];
}

const StoredCards = z.array(StoredCard);

class InvalidStoredCardsError extends Error {
  name = "InvalidStoredCardsError";
}

const StoredCitations = z.array(StoredCitation);

class InvalidStoredCitationsError extends Error {
  name = "InvalidStoredCitationsError";
}

// messages.cards → cards to replay. Invalid data is logged (no content) and
// dropped, so the text still replays (plan A4).
function parseStoredCards(value: unknown): CardEvent[] {
  if (value === null || value === undefined) return [];
  const parsed = StoredCards.safeParse(value);
  if (parsed.success) return parsed.data;
  logError("chat.cards", new InvalidStoredCardsError());
  return [];
}

// messages.citations → citations to replay (US-11b), as cards: invalid data
// is logged (no content) and dropped, so the text still replays.
function parseStoredCitations(value: unknown): StoredCitation[] {
  if (value === null || value === undefined) return [];
  const parsed = StoredCitations.safeParse(value);
  if (parsed.success) return parsed.data;
  logError("chat.citations", new InvalidStoredCitationsError());
  return [];
}

export interface ChatData {
  findOwnConversation(args: {
    id: string;
    userId: string;
    visitorId: string;
    now: Date;
  }): Promise<ChatConversation | null>;
  findOrCreateLatestConversation(args: {
    userId: string;
    visitorId: string;
    sessionId: string;
    now: Date;
  }): Promise<ChatConversation>;
  // `null` when (conversationId, clientMessageId) already exists.
  insertUserMessage(args: {
    conversationId: string;
    clientMessageId: string;
    text: string;
    now: Date;
  }): Promise<{ messageId: string } | null>;
  findReply(args: {
    conversationId: string;
    clientMessageId: string;
  }): Promise<SavedReply | null>;
  // The handoff notice that answers this user message (US-16a): the first
  // notice after it and before the next user message; with no saved reply
  // and the conversation handed off, the first later notice. Null when
  // there is no such user message.
  findHandoffNotice(args: {
    conversationId: string;
    clientMessageId: string;
  }): Promise<{ userMessageId: string; notice: string | null } | null>;
  loadHistory(conversationId: string): Promise<HistoryMessage[]>;
  deleteUserMessage(messageId: string): Promise<void>;
}

export const isUniqueViolation = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "P2002";

// Messages in conversation order: created_at, then id (uuid v7) for ties.
const IN_ORDER = [{ createdAt: "asc" as const }, { id: "asc" as const }];

export function createChatData(db: PrismaClient): ChatData {
  return {
    // One query on all three and the TTL: another persona's or visitor's
    // conversation, an expired one (US-10) and a missing one look the same
    // (SPEC §8.1).
    async findOwnConversation({ id, userId, visitorId, now }) {
      return db.conversation.findFirst({
        where: { id, userId, visitorId, ...liveConversationWhere(now) },
        select: { id: true, status: true },
      });
    },

    // The pair's unexpired conversation with the latest activity, whatever
    // its status, or a new one; an expired one is never reused (US-10). A
    // race creating two is accepted (Decision log "Chat route basics").
    async findOrCreateLatestConversation({
      userId,
      visitorId,
      sessionId,
      now,
    }) {
      const latest = await db.conversation.findFirst({
        where: { userId, visitorId, ...liveConversationWhere(now) },
        orderBy: [{ lastActiveAt: "desc" }, { id: "desc" }],
        select: { id: true, status: true },
      });
      if (latest) return latest;
      return db.conversation.create({
        data: {
          userId,
          visitorId,
          createdInSessionId: sessionId,
          status: "bot",
          createdAt: now,
          lastActiveAt: now,
        },
        select: { id: true, status: true },
      });
    },

    // The message and the conversation's activity time in one transaction;
    // the unique (conversation_id, client_message_id) detects a repeat.
    async insertUserMessage({ conversationId, clientMessageId, text, now }) {
      try {
        const [message] = await db.$transaction([
          db.message.create({
            data: {
              conversationId,
              clientMessageId,
              role: "user",
              text,
              createdAt: now,
            },
            select: { id: true },
          }),
          db.conversation.update({
            where: { id: conversationId },
            data: { lastActiveAt: now },
          }),
        ]);
        return { messageId: message.id };
      } catch (error) {
        if (isUniqueViolation(error)) return null;
        throw error;
      }
    },

    // The first assistant message after the user message and before the
    // next user message (Decision log "Chat retries and edge cases").
    async findReply({ conversationId, clientMessageId }) {
      const user = await db.message.findFirst({
        where: { conversationId, clientMessageId, role: "user" },
        select: { id: true, createdAt: true },
      });
      if (!user) return null;
      const next = await db.message.findFirst({
        where: {
          conversationId,
          role: { in: ["user", "assistant"] },
          OR: [
            { createdAt: { gt: user.createdAt } },
            { createdAt: user.createdAt, id: { gt: user.id } },
          ],
        },
        orderBy: IN_ORDER,
        select: {
          id: true,
          role: true,
          text: true,
          unsourced: true,
          cards: true,
          citations: true,
        },
      });
      if (next?.role !== "assistant") return null;
      return {
        id: next.id,
        text: next.text,
        unsourced: next.unsourced,
        cards: parseStoredCards(next.cards),
        citations: parseStoredCitations(next.citations),
      };
    },

    // Decision log "US-16 scope"; plan R3, correction 1: the notice of this
    // message's own turn (up to the next user message); a later one only for
    // a message with no saved reply while the conversation is handed off
    // (two tabs, both sent before the handoff).
    async findHandoffNotice({ conversationId, clientMessageId }) {
      const user = await db.message.findFirst({
        where: { conversationId, clientMessageId, role: "user" },
        select: { id: true, createdAt: true },
      });
      if (!user) return null;
      const after = {
        OR: [
          { createdAt: { gt: user.createdAt } },
          { createdAt: user.createdAt, id: { gt: user.id } },
        ],
      };
      const nextUser = await db.message.findFirst({
        where: { conversationId, role: "user", ...after },
        orderBy: IN_ORDER,
        select: { id: true, createdAt: true },
      });
      const before = nextUser
        ? {
            OR: [
              { createdAt: { lt: nextUser.createdAt } },
              { createdAt: nextUser.createdAt, id: { lt: nextUser.id } },
            ],
          }
        : {};
      const turn = await db.message.findMany({
        where: {
          conversationId,
          role: { in: ["assistant", "notice"] },
          AND: [after, before],
        },
        orderBy: IN_ORDER,
        select: { role: true, text: true },
      });
      const own = turn.find((message) => message.role === "notice");
      if (own) return { userMessageId: user.id, notice: own.text };
      if (turn.some((message) => message.role === "assistant")) {
        return { userMessageId: user.id, notice: null };
      }
      const conversation = await db.conversation.findUnique({
        where: { id: conversationId },
        select: { status: true },
      });
      if (conversation?.status !== "handed_off") {
        return { userMessageId: user.id, notice: null };
      }
      // A message sent while an earlier handoff was unresolved never takes a
      // later handoff's notice (US-17a AC7): the handoff it was sent during
      // began before it and was not resolved before it.
      const sentDuringHandoff = await db.supportTicket.count({
        where: {
          conversationId,
          type: "handoff",
          createdAt: { lte: user.createdAt },
          OR: [
            { status: { not: "resolved" } },
            { resolvedAt: { gt: user.createdAt } },
          ],
        },
      });
      if (sentDuringHandoff > 0) {
        return { userMessageId: user.id, notice: null };
      }
      const later = await db.message.findFirst({
        where: { conversationId, role: "notice", ...after },
        orderBy: IN_ORDER,
        select: { text: true },
      });
      return { userMessageId: user.id, notice: later?.text ?? null };
    },

    async loadHistory(conversationId) {
      return db.message.findMany({
        where: { conversationId },
        orderBy: IN_ORDER,
        select: { role: true, text: true, createdAt: true },
      });
    },

    async deleteUserMessage(messageId) {
      await db.message.deleteMany({ where: { id: messageId, role: "user" } });
    },
  };
}
