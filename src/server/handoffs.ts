// Handoff data access (SPEC §4, §6.3, §8.1; US-16a; Decision log "US-16
// scope"; plan R2, R5). No `next/*`. The owner is the conversation's (user,
// visitor), read by (id, userId), never a value from the model.
//
// One interactive transaction: the conversation moves to `handed_off`
// (this update takes its row lock, so a concurrent call waits and then
// matches nothing), the handoff row is inserted, the streamed text is saved
// as an assistant message after the visitor's message, then the notice 1 ms
// later with every tool call of the turn. A call that finds the
// conversation already handed off adds no row and no notice: its tool calls
// go on the existing notice. The partial
// unique index (one unresolved handoff per conversation) is the database's
// guard. An aborted signal at the end rolls everything back.
//
// A thrown transaction may still have committed (the connection lost after
// COMMIT). The read-back locks the conversation row, so it waits for a
// COMMIT still in progress: `handed_off` is a success with the stored notice
// and, by its pre-generated id, this call's saved reply. A failed read-back
// is an unknown outcome (ToolOutcomeUnknownError).

import { randomUUID } from "node:crypto";
import type {
  HandoffData,
  NewHandoff,
  StoredHandoff,
} from "@/agent/tools/handoff";
import { ToolOutcomeUnknownError } from "@/agent/tools/registry";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";

const toJson = (value: unknown): Prisma.InputJsonValue =>
  value as Prisma.InputJsonValue;

const toNullableJson = (
  value: unknown,
): Prisma.InputJsonValue | typeof Prisma.DbNull =>
  value === null || value === undefined ? Prisma.DbNull : toJson(value);

const toolCallData = (handoff: NewHandoff) =>
  handoff.toolCalls.map((call) => ({
    tool: call.tool,
    input: toJson(call.input ?? {}),
    result: toNullableJson(call.result),
    isError: call.isError,
    startedAt: call.startedAt,
    durationMs: call.durationMs,
  }));

const NOTICE = { id: true, text: true } as const;
const LATEST = [{ createdAt: "desc" as const }, { id: "desc" as const }];

async function write(
  db: PrismaClient,
  handoff: NewHandoff,
  ids: { noticeId: string; replyId: string | null },
): Promise<StoredHandoff | null> {
  const { conversationId, userId, now } = handoff;
  // The visitor's message has `now`: the reply is later (when the core
  // reached the call, and at least 1 ms after), the notice 1 ms after that,
  // so their order never depends on ids.
  const replyAt = new Date(
    Math.max((handoff.at ?? now).getTime(), now.getTime() + 1),
  );
  const noticeAt = new Date(replyAt.getTime() + 1);
  return db.$transaction(async (tx) => {
    handoff.signal.throwIfAborted();
    const { count } = await tx.conversation.updateMany({
      where: { id: conversationId, userId, status: { not: "handed_off" } },
      data: { status: "handed_off", lastActiveAt: now },
    });

    let existing: { id: string; text: string } | null = null;
    if (count === 1) {
      const { visitorId } = await tx.conversation.findUniqueOrThrow({
        where: { id: conversationId },
        select: { visitorId: true },
      });
      await tx.supportTicket.create({
        data: {
          userId,
          conversationId,
          visitorId,
          type: "handoff",
          reason: handoff.reason,
          // Both NOT NULL; `type` is what marks a handoff (plan R1).
          category: "other",
          subject: handoff.reason,
          summaryEn: handoff.summaryEn,
          originalText: handoff.originalText,
          status: "open",
          createdAt: now,
        },
      });
    } else {
      const conversation = await tx.conversation.findFirst({
        where: { id: conversationId, userId },
        select: { id: true },
      });
      if (!conversation) return null;
      existing = await tx.message.findFirst({
        where: { conversationId, role: "notice" },
        orderBy: LATEST,
        select: NOTICE,
      });
    }

    if (handoff.reply && ids.replyId) {
      const { text, cards, citations, unsourced } = handoff.reply;
      await tx.message.create({
        data: {
          id: ids.replyId,
          conversationId,
          role: "assistant",
          text,
          createdAt: replyAt,
          cards: cards.length ? toJson(cards) : Prisma.DbNull,
          citations: citations.length ? toJson(citations) : Prisma.DbNull,
          unsourced,
        },
      });
    }

    let notice: { id: string; text: string };
    if (existing) {
      await tx.toolCall.createMany({
        data: toolCallData(handoff).map((call) => ({
          ...call,
          messageId: existing.id,
        })),
      });
      notice = existing;
    } else {
      notice = await tx.message.create({
        data: {
          id: ids.noticeId,
          conversationId,
          role: "notice",
          text: handoff.notice,
          createdAt: noticeAt,
          toolCalls: { create: toolCallData(handoff) },
        },
        select: NOTICE,
      });
    }

    // The call may have timed out meanwhile: then nothing is committed.
    handoff.signal.throwIfAborted();
    return { noticeId: notice.id, notice: notice.text, replyId: ids.replyId };
  });
}

// After a thrown transaction: what is actually stored.
async function readBack(
  db: PrismaClient,
  handoff: NewHandoff,
  ids: { noticeId: string; replyId: string | null },
): Promise<StoredHandoff | null> {
  const rows = await db.$queryRaw<{ status: string }[]>`
    SELECT status::text AS status FROM conversations
    WHERE id = ${handoff.conversationId}::uuid
      AND user_id = ${handoff.userId}::uuid
    FOR UPDATE`;
  if (rows[0]?.status !== "handed_off") return null;
  const own = await db.message.findFirst({
    where: { id: ids.noticeId, conversationId: handoff.conversationId },
    select: NOTICE,
  });
  const notice =
    own ??
    (await db.message.findFirst({
      where: { conversationId: handoff.conversationId, role: "notice" },
      orderBy: LATEST,
      select: NOTICE,
    }));
  if (!notice) return null;
  const reply = ids.replyId
    ? await db.message.findFirst({
        where: { id: ids.replyId, conversationId: handoff.conversationId },
        select: { id: true },
      })
    : null;
  return {
    noticeId: notice.id,
    notice: notice.text,
    replyId: reply?.id ?? null,
  };
}

export function createHandoffData(db: PrismaClient): HandoffData {
  return {
    async handOff(handoff) {
      const ids = {
        noticeId: randomUUID(),
        replyId: handoff.reply ? randomUUID() : null,
      };
      try {
        return await write(db, handoff, ids);
      } catch (error) {
        let stored: StoredHandoff | null;
        try {
          stored = await readBack(db, handoff, ids);
        } catch {
          throw new ToolOutcomeUnknownError("Handoff outcome unknown");
        }
        if (stored) return stored;
        throw error;
      }
    },
  };
}
