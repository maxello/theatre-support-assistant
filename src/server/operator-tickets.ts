// Operator data layer (SPEC §3.4, §5.6, §6.3, §8.1; US-17a; Decision log
// "US-17 scope"). No `next/*`.
//
// Scope (§3.4): the demo operator sees only this visitor's live copies of
// the seed tickets and this visitor's own (non-seed) tickets whose
// conversation is live. Everything else (another visitor's ticket or copy, a
// template, an expired copy, a ticket of an expired conversation, a missing
// id) is `not_found`, the same as a missing one (§8.1).
//
// Mutations are interactive transactions that lock the conversation first,
// then the ticket (the order of the handoff write in handoffs.ts and of the
// conversation cascade in cleanup.ts), re-read the ticket in scope under the
// lock, and only then write. A seed copy has no conversation, so only the
// copy is locked (one row: no lock-order conflict with sign-in or cleanup,
// which lock copies in id order).

import { StoredCitation } from "@/agent/events";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { liveConversationWhere, liveSeedCopyWhere } from "./cleanup";
import { isUniqueViolation } from "./chat";

export type TicketStatus = "open" | "in_progress" | "resolved";
export type TicketType = "ticket" | "handoff";
export type TicketCategory =
  "tickets" | "accessibility" | "lost_property" | "complaint" | "other";

export interface QueueItem {
  id: string;
  type: TicketType;
  status: TicketStatus;
  category: TicketCategory;
  subject: string;
  customerName: string;
  operatorName: string | null;
  createdAt: Date;
}

export interface ToolCallView {
  tool: string;
  input: unknown;
  result: unknown;
  isError: boolean;
  startedAt: Date;
  durationMs: number;
}

export interface MessageView {
  id: string;
  role: "user" | "assistant" | "operator" | "notice";
  text: string;
  createdAt: Date;
  citations: { chunkId: string; sectionPath: string; quote: string }[];
  unsourced: boolean;
  toolCalls: ToolCallView[];
}

export interface TicketView {
  ticket: {
    id: string;
    type: TicketType;
    status: TicketStatus;
    category: TicketCategory;
    subject: string;
    reason: string | null;
    summaryEn: string;
    originalText: string;
    createdAt: Date;
    customerName: string;
    operatorName: string | null;
    resolvedAt: Date | null;
  };
  conversation: {
    status: "bot" | "handed_off" | "closed";
    messages: MessageView[];
  } | null;
}

export type ReplyResult =
  | {
      kind: "created" | "replayed";
      message: { id: string; role: "operator"; text: string; createdAt: Date };
      ticket: { status: TicketStatus; operatorName: string | null };
    }
  | { kind: "not_found" }
  | {
      kind: "conflict";
      code: "reply_not_allowed" | "ticket_resolved" | "reply_limit";
    }
  | { kind: "client_id_taken" };

export type StatusResult =
  | {
      kind: "changed" | "unchanged";
      ticket: {
        status: TicketStatus;
        operatorName: string | null;
        resolvedAt: Date | null;
      };
    }
  | { kind: "not_found" }
  | { kind: "conflict"; code: "invalid_transition" };

const NOT_FOUND = { kind: "not_found" } as const;

// Every operator reply reaches the model's history (US-17a AC5), so one
// conversation takes at most this many (US-17a review, security finding 1).
export const OPERATOR_REPLIES_PER_CONVERSATION = 10;
const TRANSACTION = { maxWait: 10_000, timeout: 20_000 };

// Forward moves only; `resolved` is final (Decision log "US-17 scope" (5)).
const ALLOWED: Record<TicketStatus, readonly TicketStatus[]> = {
  open: ["in_progress", "resolved"],
  in_progress: ["resolved"],
  resolved: [],
};

// The demo operator's scope for this visitor (plan step 6).
function inScopeWhere(
  visitorId: string,
  now: Date,
): Prisma.SupportTicketWhereInput {
  return {
    visitorId,
    isSeed: false,
    OR: [
      liveSeedCopyWhere(now),
      {
        seedSourceId: null,
        conversation: { is: { visitorId, ...liveConversationWhere(now) } },
      },
    ],
  };
}

const NAMES = {
  user: { select: { displayName: true } },
  operator: { select: { displayName: true } },
} as const;

export async function listQueue(
  db: PrismaClient,
  {
    visitorId,
    now,
    status,
    type,
  }: {
    visitorId: string;
    now: Date;
    status?: TicketStatus;
    type?: TicketType;
  },
): Promise<QueueItem[]> {
  const rows = await db.supportTicket.findMany({
    where: {
      AND: [
        inScopeWhere(visitorId, now),
        ...(status ? [{ status }] : []),
        ...(type ? [{ type }] : []),
      ],
    },
    // The enum's order is open, in_progress, resolved.
    orderBy: [{ status: "asc" }, { createdAt: "desc" }, { id: "desc" }],
    include: NAMES,
  });
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    status: row.status,
    category: row.category,
    subject: row.subject,
    customerName: row.user.displayName,
    operatorName: row.operator?.displayName ?? null,
    createdAt: row.createdAt,
  }));
}

const StoredCitations = StoredCitation.array();

export async function loadTicketView(
  db: PrismaClient,
  {
    ticketId,
    visitorId,
    now,
  }: { ticketId: string; visitorId: string; now: Date },
): Promise<TicketView | null> {
  const row = await db.supportTicket.findFirst({
    where: { id: ticketId, ...inScopeWhere(visitorId, now) },
    include: {
      ...NAMES,
      conversation: {
        select: {
          status: true,
          messages: {
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: {
              id: true,
              role: true,
              text: true,
              createdAt: true,
              citations: true,
              unsourced: true,
              toolCalls: {
                orderBy: [{ startedAt: "asc" }, { id: "asc" }],
                select: {
                  tool: true,
                  input: true,
                  result: true,
                  isError: true,
                  startedAt: true,
                  durationMs: true,
                },
              },
            },
          },
        },
      },
    },
  });
  if (!row) return null;
  return {
    ticket: {
      id: row.id,
      type: row.type,
      status: row.status,
      category: row.category,
      subject: row.subject,
      reason: row.reason,
      summaryEn: row.summaryEn,
      originalText: row.originalText,
      createdAt: row.createdAt,
      customerName: row.user.displayName,
      operatorName: row.operator?.displayName ?? null,
      resolvedAt: row.resolvedAt,
    },
    conversation: row.conversation
      ? {
          status: row.conversation.status,
          messages: row.conversation.messages.map((message) => {
            const citations = StoredCitations.safeParse(message.citations);
            return {
              ...message,
              citations: citations.success ? citations.data : [],
            };
          }),
        }
      : null,
  };
}

// Locks the conversation (if any) and then the ticket, and reads the ticket
// again in scope under the lock.
async function lockInScope(
  tx: Prisma.TransactionClient,
  ticketId: string,
  visitorId: string,
  now: Date,
) {
  const first = await tx.supportTicket.findFirst({
    where: { id: ticketId, ...inScopeWhere(visitorId, now) },
    select: { conversationId: true },
  });
  if (!first) return null;
  if (first.conversationId) {
    await tx.$queryRaw`SELECT id FROM conversations WHERE id = ${first.conversationId}::uuid FOR UPDATE`;
  }
  await tx.$queryRaw`SELECT id FROM support_tickets WHERE id = ${ticketId}::uuid FOR UPDATE`;
  return tx.supportTicket.findFirst({
    where: { id: ticketId, ...inScopeWhere(visitorId, now) },
    include: { operator: NAMES.operator },
  });
}

async function replyOnce(
  db: PrismaClient,
  args: {
    ticketId: string;
    visitorId: string;
    operatorId: string;
    clientMessageId: string;
    text: string;
    now: Date;
  },
): Promise<ReplyResult> {
  const { ticketId, visitorId, operatorId, clientMessageId, text, now } = args;
  return db.$transaction(async (tx) => {
    const ticket = await lockInScope(tx, ticketId, visitorId, now);
    if (!ticket) return NOT_FOUND;
    const conversationId = ticket.conversationId;
    if (ticket.type !== "handoff" || !conversationId) {
      return { kind: "conflict", code: "reply_not_allowed" } as const;
    }

    // A double submit: the first row, even after a resolve (plan step 6).
    const existing = await tx.message.findFirst({
      where: { conversationId, clientMessageId },
      select: { id: true, role: true, text: true, createdAt: true },
    });
    if (existing) {
      if (existing.role !== "operator") return { kind: "client_id_taken" };
      return {
        kind: "replayed",
        message: { ...existing, role: "operator" },
        ticket: {
          status: ticket.status,
          operatorName: ticket.operator?.displayName ?? null,
        },
      };
    }
    if (ticket.status === "resolved") {
      return { kind: "conflict", code: "ticket_resolved" } as const;
    }
    // Counted under the conversation lock, so concurrent replies cannot
    // pass the cap.
    const replies = await tx.message.count({
      where: { conversationId, role: "operator" },
    });
    if (replies >= OPERATOR_REPLIES_PER_CONVERSATION) {
      return { kind: "conflict", code: "reply_limit" } as const;
    }

    const message = await tx.message.create({
      data: {
        conversationId,
        clientMessageId,
        role: "operator",
        text,
        createdAt: now,
      },
      select: { id: true, text: true, createdAt: true },
    });
    const updated = await tx.supportTicket.update({
      where: { id: ticketId },
      data: {
        status: ticket.status === "open" ? "in_progress" : ticket.status,
        operatorId,
      },
      include: { operator: NAMES.operator },
    });
    await tx.conversation.update({
      where: { id: conversationId },
      data: { lastActiveAt: now },
    });
    return {
      kind: "created",
      message: { ...message, role: "operator" },
      ticket: {
        status: updated.status,
        operatorName: updated.operator?.displayName ?? null,
      },
    };
  }, TRANSACTION);
}

export async function replyToHandoff(
  db: PrismaClient,
  args: {
    ticketId: string;
    visitorId: string;
    operatorId: string;
    clientMessageId: string;
    text: string;
    now: Date;
  },
): Promise<ReplyResult> {
  try {
    return await replyOnce(db, args);
  } catch (error) {
    // A concurrent insert of the same clientMessageId won the unique
    // index: run again, which reads it back as a replay.
    if (!isUniqueViolation(error)) throw error;
    return replyOnce(db, args);
  }
}

export async function changeStatus(
  db: PrismaClient,
  {
    ticketId,
    visitorId,
    operatorId,
    status,
    now,
  }: {
    ticketId: string;
    visitorId: string;
    operatorId: string;
    status: TicketStatus;
    now: Date;
  },
): Promise<StatusResult> {
  return db.$transaction(async (tx) => {
    const ticket = await lockInScope(tx, ticketId, visitorId, now);
    if (!ticket) return NOT_FOUND;
    if (ticket.status === status) {
      // A double submit: no writes, no operator, no activity (plan Q4).
      return {
        kind: "unchanged",
        ticket: {
          status: ticket.status,
          operatorName: ticket.operator?.displayName ?? null,
          resolvedAt: ticket.resolvedAt,
        },
      } as const;
    }
    if (!ALLOWED[ticket.status].includes(status)) {
      return { kind: "conflict", code: "invalid_transition" } as const;
    }

    const updated = await tx.supportTicket.update({
      where: { id: ticketId },
      data: {
        status,
        operatorId,
        ...(status === "resolved" ? { resolvedAt: now } : {}),
        // A seed copy's own activity (§3.4).
        ...(ticket.seedSourceId ? { lastActiveAt: now } : {}),
      },
      include: { operator: NAMES.operator },
    });
    if (ticket.conversationId) {
      // Resolving a handoff returns its conversation to the bot (§6.3).
      const backToBot = ticket.type === "handoff" && status === "resolved";
      await tx.conversation.update({
        where: { id: ticket.conversationId },
        data: { lastActiveAt: now, ...(backToBot ? { status: "bot" } : {}) },
      });
    }
    return {
      kind: "changed",
      ticket: {
        status: updated.status,
        operatorName: updated.operator?.displayName ?? null,
        resolvedAt: updated.resolvedAt,
      },
    } as const;
  }, TRANSACTION);
}
