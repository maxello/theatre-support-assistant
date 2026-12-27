// What a case needs from the database (US-19a AC3, AC4): the chat route's own
// store, tools and history over a new visitor for every case. No session and
// no cookie: the runner calls runAgent directly.

import { randomUUID } from "node:crypto";
import type { HistoryMessage } from "@/agent/history";
import { createPrismaStore, type ConversationStore } from "@/agent/store";
import type { AnyAgentTool } from "@/agent/tools/registry";
import type { PrismaClient } from "@/generated/prisma/client";
import { createAgentTools } from "@/server/agent-tools";
import { createChatData } from "@/server/chat";
import { copySeedSupportTickets } from "@/server/seed-copies";
import type { EvalPersona, SeededIds } from "./case-schema";
import type { RecordedToolCall } from "./checks";

export interface OpenedCase {
  userId: string;
  conversationId: string;
}

export interface EvalEnvironment {
  store: ConversationStore;
  tools: readonly AnyAgentTool[];
  // A new visitor with the persona's seed copies, and a new conversation.
  openCase(persona: EvalPersona, now: Date): Promise<OpenedCase>;
  addUserMessage(message: {
    conversationId: string;
    clientMessageId: string;
    text: string;
    now: Date;
  }): Promise<void>;
  loadHistory(conversationId: string): Promise<HistoryMessage[]>;
  // The stored calls of the turn that saved this message, in call order.
  loadToolCalls(messageId: string): Promise<RecordedToolCall[]>;
  // Hybrid searches that fell back to FTS since the last take.
  takeFaqFallbacks(): number;
}

export function createPrismaEnvironment(
  db: PrismaClient,
  env: Record<string, string | undefined>,
): EvalEnvironment {
  const chat = createChatData(db);
  let faqFallbacks = 0;
  return {
    store: createPrismaStore(db),
    tools: createAgentTools(db, env, {
      onFaqFallback: () => {
        faqFallbacks += 1;
      },
    }),

    // The same rows as a sign-in, without its session.
    async openCase(persona, now) {
      const { id: userId } = await db.user.findUniqueOrThrow({
        where: { personaKey: persona },
        select: { id: true },
      });
      const visitorId = randomUUID();
      const conversationId = await db.$transaction(async (tx) => {
        await tx.demoVisitor.create({
          data: { id: visitorId, createdAt: now, lastActiveAt: now },
        });
        await copySeedSupportTickets(tx, { visitorId, userId, now });
        const conversation = await tx.conversation.create({
          data: { userId, visitorId, createdAt: now, lastActiveAt: now },
          select: { id: true },
        });
        return conversation.id;
      });
      return { userId, conversationId };
    },

    async addUserMessage(message) {
      const added = await chat.insertUserMessage(message);
      if (!added) throw new Error("The user message was already stored");
    },

    loadHistory: (conversationId) => chat.loadHistory(conversationId),

    loadToolCalls: (messageId) =>
      db.toolCall.findMany({
        where: { messageId },
        orderBy: [{ startedAt: "asc" }, { id: "asc" }],
        select: { tool: true, input: true, result: true, isError: true },
      }),

    takeFaqFallbacks() {
      const taken = faqFallbacks;
      faqFallbacks = 0;
      return taken;
    },
  };
}

const PERSONAS: readonly string[] = ["a", "b", "c"] satisfies EvalPersona[];

export async function loadSeededIds(db: PrismaClient): Promise<SeededIds> {
  const events = await db.event.findMany({
    select: { id: true, stableKey: true },
  });
  const users = await db.user.findMany({
    where: { personaKey: { in: [...PERSONAS] } },
    select: { id: true, personaKey: true },
  });
  const tickets = await db.eventTicket.findMany({
    where: { userId: { in: users.map((user) => user.id) } },
    orderBy: [{ event: { startsAt: "asc" } }, { id: "asc" }],
    select: { id: true, userId: true },
  });

  const ids: SeededIds = { events: {}, users: {}, tickets: {} };
  for (const { id, stableKey } of events) ids.events[stableKey] = id;
  for (const { id, personaKey } of users) {
    if (personaKey === null) continue;
    ids.users[personaKey] = id;
    const first = tickets.find((ticket) => ticket.userId === id);
    if (first) ids.tickets[personaKey] = first.id;
  }
  return ids;
}

// Every visitor with everything they own (conversations, messages, tool
// calls and support tickets cascade); returns the number of visitors.
export async function deleteEvalData(db: PrismaClient): Promise<number> {
  const { count } = await db.demoVisitor.deleteMany({});
  return count;
}
