import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentEventSchema, type AgentEvent } from "@/agent/events";
import {
  createStubModel,
  type StubModel,
  type StubStep,
} from "@/agent/model/stub";
import { createPrismaStore, type ToolCallRecord } from "@/agent/store";
import { HANDOFF_NOTICE, type NewHandoff } from "@/agent/tools/handoff";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { createChatDeps, handleChat } from "./chat-handlers";
import { cleanupDaily, cleanupLazily } from "./cleanup";
import { createHandoffData } from "./handoffs";
import { signIn, type PersonaChoice } from "./session";
import {
  countUnresolvedSupportTickets,
  createMySupportTicketsData,
} from "./support-tickets";

// US-16a AC1, AC3, AC5, AC6, AC8, AC9 (SPEC §4, §6.3, §8.1, §8.3; Decision
// log "US-16 scope"; plan R2, R3, R5, corrections 1 and 2): handoffs on
// theatre_test seeded at a fixed NOW: the data layer and its transaction,
// the partial unique index, the reads that leave handoffs out, and
// handoff_to_human through POST /api/chat with the real wiring and a
// scripted stub model. Cleanup removes every visitor this file created.

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const NOW = new Date("2027-08-11T12:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;

const REASON = "Complaint about an usher";
const SUMMARY = "The visitor says an usher was rude at the last performance.";
const ORIGINAL = "Ein Platzanweiser war unhöflich, ich will mich beschweren.";

let minute = 0;
const tick = () => at(++minute * MINUTE);
const visitorsSeen = new Set<string>();
let emmaId: string;
let jamesId: string;

beforeAll(async () => {
  const db = getDb();
  await applySeed(db, NOW);
  const idOf = async (personaKey: string) =>
    (await db.user.findUniqueOrThrow({ where: { personaKey } })).id;
  emmaId = await idOf("a");
  jamesId = await idOf("b");
}, TIMEOUT);

afterAll(async () => {
  await getDb().demoVisitor.deleteMany({
    where: { id: { in: [...visitorsSeen] } },
  });
}, TIMEOUT);

// ---- helpers -------------------------------------------------------------

async function createConversation(userId: string, lastActiveAt: Date = NOW) {
  const visitorId = randomUUID();
  visitorsSeen.add(visitorId);
  await getDb().demoVisitor.create({
    data: { id: visitorId, createdAt: lastActiveAt, lastActiveAt },
  });
  const { id } = await getDb().conversation.create({
    data: {
      userId,
      visitorId,
      status: "bot",
      createdAt: lastActiveAt,
      lastActiveAt,
    },
  });
  return { id, visitorId };
}

const record = (
  tool: string,
  overrides: Partial<ToolCallRecord> = {},
): ToolCallRecord => ({
  tool,
  input: { word: tool },
  result: { ok: tool },
  isError: false,
  startedAt: NOW,
  durationMs: 7,
  ...overrides,
});

const newHandoff = (
  conversationId: string,
  overrides: Partial<NewHandoff> = {},
): NewHandoff => ({
  userId: emmaId,
  conversationId,
  reason: REASON,
  summaryEn: SUMMARY,
  originalText: ORIGINAL,
  notice: HANDOFF_NOTICE,
  reply: null,
  toolCalls: [
    record("get_my_tickets"),
    record("handoff_to_human", {
      input: { reason: REASON, summary: SUMMARY },
      result: { handedOff: true },
    }),
  ],
  now: at(30 * MINUTE),
  signal: new AbortController().signal,
  ...overrides,
});

const REPLY = {
  text: "Let me pass this on.",
  cards: [],
  citations: [
    { chunkId: "tickets/returns#0", sectionPath: "Tickets", quote: "Q." },
  ],
  unsourced: true,
};

const handOff = (handoff: NewHandoff, db: PrismaClient = getDb()) =>
  createHandoffData(db).handOff(handoff);

const ticketsOf = (conversationId: string) =>
  getDb().supportTicket.findMany({
    where: { conversationId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

const messagesOf = (conversationId: string) =>
  getDb().message.findMany({
    where: { conversationId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: { toolCalls: { orderBy: [{ startedAt: "asc" }, { id: "asc" }] } },
  });

const statusOf = async (conversationId: string) =>
  (
    await getDb().conversation.findUniqueOrThrow({
      where: { id: conversationId },
    })
  ).status;

// A client whose transactions commit and then throw, like a connection lost
// right after COMMIT (plan R5).
function throwAfterCommit(db: PrismaClient): PrismaClient {
  return new Proxy(db, {
    get(target, prop) {
      if (prop === "$transaction") {
        return async (...args: unknown[]) => {
          await (
            target.$transaction as unknown as (...a: unknown[]) => unknown
          )(...args);
          throw Object.assign(new Error("Connection lost after COMMIT"), {
            code: "P1017",
          });
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

// ---- the data layer --------------------------------------------------------

describe("handoff data layer", { timeout: TIMEOUT }, () => {
  it("HD1: one transaction: the handoff row, the handed-off conversation, the notice and the turn's tool calls on it", async () => {
    const conversation = await createConversation(emmaId);
    const handoff = newHandoff(conversation.id);

    const stored = await handOff(handoff);

    expect(stored).toEqual({
      noticeId: expect.any(String),
      notice: HANDOFF_NOTICE,
      replyId: null,
    });
    const row = await getDb().conversation.findUniqueOrThrow({
      where: { id: conversation.id },
    });
    expect(row).toMatchObject({
      status: "handed_off",
      lastActiveAt: handoff.now,
    });
    expect(await ticketsOf(conversation.id)).toEqual([
      {
        id: expect.any(String),
        userId: emmaId,
        conversationId: conversation.id,
        visitorId: conversation.visitorId,
        type: "handoff",
        reason: REASON,
        category: "other",
        subject: REASON,
        summaryEn: SUMMARY,
        originalText: ORIGINAL,
        status: "open",
        idempotencyKey: null,
        isSeed: false,
        seedSourceId: null,
        lastActiveAt: null,
        operatorId: null,
        resolvedAt: null,
        createdAt: handoff.now,
      },
    ]);
    const messages = await messagesOf(conversation.id);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      id: stored!.noticeId,
      role: "notice",
      text: HANDOFF_NOTICE,
      clientMessageId: null,
    });
    expect(
      messages[0].toolCalls.map((call) => [call.tool, call.result]),
    ).toEqual([
      ["get_my_tickets", { ok: "get_my_tickets" }],
      ["handoff_to_human", { handedOff: true }],
    ]);
  });

  it("HD2: streamed text is saved as the reply right before the notice, with its citations and flag", async () => {
    const conversation = await createConversation(emmaId);

    const stored = await handOff(newHandoff(conversation.id, { reply: REPLY }));

    const messages = await messagesOf(conversation.id);
    expect(messages.map((message) => message.role)).toEqual([
      "assistant",
      "notice",
    ]);
    expect(messages[0]).toMatchObject({
      id: stored!.replyId,
      text: REPLY.text,
      citations: REPLY.citations,
      cards: null,
      unsourced: true,
      toolCalls: [],
    });
    expect(messages[0].createdAt.getTime()).toBeLessThan(
      messages[1].createdAt.getTime(),
    );
    expect(messages[1].id).toBe(stored!.noticeId);
    expect(messages[1].toolCalls).toHaveLength(2);
  });

  it("HD2: the reply and the notice sort after the user message, whatever their ids", async () => {
    const conversation = await createConversation(emmaId);
    const handoff = newHandoff(conversation.id, { reply: REPLY });
    // The largest id at the same instant: if the reply had the user
    // message's time, it would sort before it.
    await getDb().message.create({
      data: {
        id: "ffffffff-ffff-7fff-bfff-ffffffffffff",
        conversationId: conversation.id,
        clientMessageId: randomUUID(),
        role: "user",
        text: ORIGINAL,
        createdAt: handoff.now,
      },
    });

    const stored = await handOff(handoff);

    const messages = await messagesOf(conversation.id);
    expect(messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "notice",
    ]);
    expect(messages[1].id).toBe(stored!.replyId);
    expect(messages[2].id).toBe(stored!.noticeId);
    expect(messages[0].createdAt.getTime()).toBeLessThan(
      messages[1].createdAt.getTime(),
    );
    expect(messages[1].createdAt.getTime()).toBeLessThan(
      messages[2].createdAt.getTime(),
    );
  });

  it("HD3: concurrent calls give one handoff row and one notice; every call gets that notice", async () => {
    const conversation = await createConversation(emmaId);

    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        handOff(newHandoff(conversation.id, { reason: `Reason ${i}` })),
      ),
    );

    expect(await ticketsOf(conversation.id)).toHaveLength(1);
    const notices = (await messagesOf(conversation.id)).filter(
      (message) => message.role === "notice",
    );
    expect(notices).toHaveLength(1);
    for (const result of results) {
      expect(result).toMatchObject({
        noticeId: notices[0].id,
        notice: HANDOFF_NOTICE,
      });
    }
  });

  it("HD4: a repeated call keeps the first row and notice, and puts its tool calls on that notice", async () => {
    const conversation = await createConversation(emmaId);
    const first = await handOff(newHandoff(conversation.id));
    const before = await ticketsOf(conversation.id);

    const again = await handOff(
      newHandoff(conversation.id, {
        reason: "Another reason",
        toolCalls: [record("handoff_to_human")],
      }),
    );

    expect(again).toEqual({ ...first, replyId: null });
    expect(await ticketsOf(conversation.id)).toEqual(before);
    const messages = await messagesOf(conversation.id);
    expect(messages).toHaveLength(1);
    expect(messages[0].toolCalls).toHaveLength(3);
  });

  it("HD5: when the last write fails, nothing is left and the call throws", async () => {
    const conversation = await createConversation(emmaId);

    const error = await handOff(
      newHandoff(conversation.id, {
        reply: REPLY,
        // Postgres refuses NUL in text: the tool_calls insert, the last
        // write, fails in the database itself.
        toolCalls: [
          record("handoff_to_human", { tool: "handoff\u0000to_human" }),
        ],
      }),
    ).then(
      () => null,
      (thrown: unknown) => thrown,
    );

    // A database error, not Prisma's own validation, so the transaction
    // really ran its earlier writes before it was rolled back.
    expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect(error).not.toBeInstanceOf(Prisma.PrismaClientValidationError);
    // P2039: an error the database returned; 22021: Postgres refused the
    // NUL byte (invalid byte sequence).
    expect((error as { code?: string }).code).toBe("P2039");
    expect((error as Error).message).toContain("Code: \`22021\`");

    expect(await statusOf(conversation.id)).toBe("bot");
    expect(await ticketsOf(conversation.id)).toEqual([]);
    expect(await messagesOf(conversation.id)).toEqual([]);
  });

  it("HD5: an aborted call writes nothing and throws", async () => {
    const conversation = await createConversation(emmaId);
    const controller = new AbortController();
    controller.abort(new Error("Tool timed out"));

    await expect(
      handOff(
        newHandoff(conversation.id, {
          reply: REPLY,
          signal: controller.signal,
        }),
      ),
    ).rejects.toThrow();

    expect(await statusOf(conversation.id)).toBe("bot");
    expect(await ticketsOf(conversation.id)).toEqual([]);
    expect(await messagesOf(conversation.id)).toEqual([]);
  });

  it("HD6: a commit followed by a thrown error is a success with the stored notice", async () => {
    const conversation = await createConversation(emmaId);

    const stored = await handOff(
      newHandoff(conversation.id),
      throwAfterCommit(getDb()),
    );

    const [notice] = await messagesOf(conversation.id);
    expect(stored).toEqual({
      noticeId: notice.id,
      notice: HANDOFF_NOTICE,
      replyId: null,
    });
    expect(await statusOf(conversation.id)).toBe("handed_off");
  });

  it("HD6: after a thrown commit of a turn with text, the result names this call's saved reply", async () => {
    const conversation = await createConversation(emmaId);

    const stored = await handOff(
      newHandoff(conversation.id, { reply: REPLY }),
      throwAfterCommit(getDb()),
    );

    const [reply, notice] = await messagesOf(conversation.id);
    expect(reply.role).toBe("assistant");
    expect(stored).toEqual({
      noticeId: notice.id,
      notice: HANDOFF_NOTICE,
      replyId: reply.id,
    });
  });

  it("HD7: another persona's or a missing conversation gives null and writes nothing", async () => {
    const conversation = await createConversation(emmaId);

    expect(
      await handOff(newHandoff(conversation.id, { userId: jamesId })),
    ).toBeNull();
    expect(await handOff(newHandoff(randomUUID()))).toBeNull();

    expect(await statusOf(conversation.id)).toBe("bot");
    expect(await ticketsOf(conversation.id)).toEqual([]);
    expect(await messagesOf(conversation.id)).toEqual([]);
  });

  it.each([
    ["the lazy cleanup", cleanupLazily],
    ["the daily cleanup", cleanupDaily],
  ])(
    "HD8: %s deletes the handoff of an expired conversation with its notice and tool calls",
    async (_label, cleanup) => {
      const expired = await createConversation(emmaId, at(-2 * HOUR));
      const live = await createConversation(emmaId, at(-2 * HOUR));
      await handOff(newHandoff(expired.id, { now: at(-HOUR) }));
      await handOff(newHandoff(live.id, { now: at(-HOUR + MINUTE) }));

      await cleanup(getDb(), NOW);

      expect(await ticketsOf(expired.id)).toEqual([]);
      expect(await messagesOf(expired.id)).toEqual([]);
      expect(await ticketsOf(live.id)).toHaveLength(1);
    },
  );
});

// ---- the partial unique index (AC1) ----------------------------------------

describe(
  "one unresolved handoff per conversation",
  { timeout: TIMEOUT },
  () => {
    const insert = (
      conversation: { id: string; visitorId: string },
      type: "ticket" | "handoff",
      status: "open" | "in_progress" | "resolved" = "open",
    ) =>
      getDb().supportTicket.create({
        data: {
          userId: emmaId,
          conversationId: conversation.id,
          visitorId: conversation.visitorId,
          type,
          reason: type === "handoff" ? REASON : null,
          category: "other",
          subject: REASON,
          summaryEn: SUMMARY,
          originalText: ORIGINAL,
          status,
        },
      });

    it.each(["open", "in_progress"] as const)(
      "IX1: a second unresolved handoff is refused while one is %s",
      async (status) => {
        const conversation = await createConversation(emmaId);
        await insert(conversation, "handoff", status);

        await expect(insert(conversation, "handoff")).rejects.toMatchObject({
          code: "P2002",
        });
        await expect(
          insert(conversation, "handoff", "in_progress"),
        ).rejects.toMatchObject({ code: "P2002" });
      },
    );

    it("IX2: a new handoff is allowed after a resolved one, and resolved ones may pile up", async () => {
      const conversation = await createConversation(emmaId);
      await insert(conversation, "handoff", "resolved");
      await insert(conversation, "handoff", "resolved");

      await expect(insert(conversation, "handoff")).resolves.toBeDefined();
    });

    it("IX3: support tickets are not limited by it", async () => {
      const conversation = await createConversation(emmaId);
      await insert(conversation, "handoff");
      await insert(conversation, "ticket");
      await insert(conversation, "ticket");

      expect(await ticketsOf(conversation.id)).toHaveLength(3);
    });

    it("IX4: existing rows and inserts without a type are support tickets", async () => {
      const conversation = await createConversation(emmaId);
      // Raw SQL with no type or reason, as the deployed code's inserts:
      // Prisma would send its own schema default (plan step 4 finding).
      const id = randomUUID();
      await getDb().$executeRaw`
        INSERT INTO support_tickets
          (id, user_id, conversation_id, visitor_id, category, subject,
           summary_en, original_text)
        VALUES (${id}::uuid, ${emmaId}::uuid, ${conversation.id}::uuid,
          ${conversation.visitorId}::uuid, 'other', 'Umbrella',
          'Umbrella.', 'Umbrella.')`;
      const row = await getDb().supportTicket.findUniqueOrThrow({
        where: { id },
      });
      expect(row).toMatchObject({ type: "ticket", reason: null });
    });
  },
);

// ---- reads that leave handoffs out (AC8) -----------------------------------

describe(
  "handoffs are not support tickets for the visitor",
  { timeout: TIMEOUT },
  () => {
    async function withTicketAndHandoff() {
      const conversation = await createConversation(emmaId);
      await getDb().supportTicket.create({
        data: {
          userId: emmaId,
          conversationId: conversation.id,
          visitorId: conversation.visitorId,
          category: "lost_property",
          subject: "Umbrella",
          summaryEn: "Umbrella.",
          originalText: "Umbrella.",
          idempotencyKey: randomUUID(),
        },
      });
      // Inserted directly, so these tests check only the reads.
      await getDb().supportTicket.create({
        data: {
          userId: emmaId,
          conversationId: conversation.id,
          visitorId: conversation.visitorId,
          type: "handoff",
          reason: REASON,
          category: "other",
          subject: REASON,
          summaryEn: SUMMARY,
          originalText: ORIGINAL,
        },
      });
      return conversation;
    }

    it("RD1: the login card count counts the support ticket only", async () => {
      const conversation = await withTicketAndHandoff();
      expect(
        await countUnresolvedSupportTickets(getDb(), {
          userId: emmaId,
          visitorId: conversation.visitorId,
          now: NOW,
        }),
      ).toBe(1);
    });

    it("RD2: get_my_support_tickets lists the support ticket only", async () => {
      const conversation = await withTicketAndHandoff();
      const mine = await createMySupportTicketsData(getDb()).listMine({
        conversationId: conversation.id,
        userId: emmaId,
        now: NOW,
        limit: 6,
      });
      expect(mine).toEqual({
        supportTickets: [expect.objectContaining({ subject: "Umbrella" })],
        total: 1,
      });
    });

    it("RD3: the logged support tickets line in the prompt has the support ticket only", async () => {
      const conversation = await withTicketAndHandoff();
      expect(
        await createPrismaStore(getDb()).listLoggedSupportTickets(
          conversation.id,
          emmaId,
        ),
      ).toEqual(["lost_property"]);
    });
  },
);

// ---- through POST /api/chat ------------------------------------------------

type Jar = Record<string, string>;

function request(path: string, jar: Jar, init: { body?: string } = {}) {
  const headers = new Headers({
    origin: ORIGIN,
    "content-type": "application/json",
  });
  const cookie = Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(`${ORIGIN}${path}`, {
    method: "POST",
    headers,
    ...init,
  });
}

async function signInAs(persona: PersonaChoice, jar: Jar = {}): Promise<Jar> {
  const response = NextResponse.json({});
  await signIn(request("/api/demo-login", jar), response, persona, {
    db: getDb(),
    now: tick(),
  });
  const next = { ...jar };
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const eq = pair.indexOf("=");
    next[pair.slice(0, eq).trim()] = pair.slice(eq + 1);
  }
  visitorsSeen.add(next.demo_visitor_id);
  return next;
}

const step = (content: unknown[], stop_reason: string): StubStep => ({
  message: { content, stop_reason },
});
const textBlock = (text: string) => ({ type: "text", text, citations: null });
const handoffBlock = {
  type: "tool_use",
  id: "tu_h",
  name: "handoff_to_human",
  input: { reason: REASON, summary: SUMMARY },
};

async function send(
  jar: Jar,
  options: {
    model: StubModel;
    text?: string;
    clientMessageId?: string;
    conversationId?: string | null;
  },
) {
  const tasks: Promise<void>[] = [];
  const clientMessageId = options.clientMessageId ?? randomUUID();
  const response = await handleChat(
    request("/api/chat", jar, {
      body: JSON.stringify({
        conversationId: options.conversationId ?? null,
        clientMessageId,
        text: options.text ?? ORIGINAL,
      }),
    }),
    createChatDeps({
      db: getDb(),
      now: tick(),
      model: options.model,
      runInBackground: (task) => {
        tasks.push(task);
      },
    }),
  );
  const raw = await response.text();
  await Promise.all(tasks);
  const events: AgentEvent[] =
    response.status === 200
      ? raw
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => AgentEventSchema.parse(JSON.parse(line)))
      : [];
  return {
    status: response.status,
    events,
    clientMessageId,
    conversationId: response.headers.get("x-conversation-id"),
  };
}

const withoutToolEvents = (events: AgentEvent[]) =>
  events.filter(
    (event) => event.type !== "tool_started" && event.type !== "tool_finished",
  );

const noModel = () => createStubModel([]);

const visitorMessages = async (visitorId: string) =>
  (
    await getDb().usageCounter.findMany({
      where: { scope: "visitor", key: visitorId },
    })
  ).reduce((sum, row) => sum + row.messages, 0);

describe(
  "handoff_to_human through POST /api/chat",
  { timeout: TIMEOUT },
  () => {
    it("RT1: the handoff turn streams only the notice, after one model call, and stores the handoff", async () => {
      const jar = await signInAs("a");
      const model = createStubModel([step([handoffBlock], "tool_use")]);

      const first = await send(jar, { model });

      expect(first.status).toBe(200);
      expect(withoutToolEvents(first.events)).toEqual([
        { type: "notice", text: HANDOFF_NOTICE },
      ]);
      expect(model.requests).toHaveLength(1);
      const conversationId = first.conversationId!;
      expect(await statusOf(conversationId)).toBe("handed_off");
      expect(await ticketsOf(conversationId)).toEqual([
        expect.objectContaining({
          type: "handoff",
          status: "open",
          reason: REASON,
          summaryEn: SUMMARY,
          originalText: ORIGINAL,
          userId: emmaId,
          visitorId: jar.demo_visitor_id,
        }),
      ]);
      const messages = await messagesOf(conversationId);
      expect(messages.map((message) => message.role)).toEqual([
        "user",
        "notice",
      ]);
      expect(messages[1].toolCalls).toEqual([
        expect.objectContaining({
          tool: "handoff_to_human",
          isError: false,
          result: { handedOff: true },
        }),
      ]);
    });

    it("RT2: a retry of the handoff turn runs no model and replays the notice", async () => {
      const jar = await signInAs("a");
      const first = await send(jar, {
        model: createStubModel([step([handoffBlock], "tool_use")]),
      });
      const model = noModel();

      const retry = await send(jar, {
        model,
        clientMessageId: first.clientMessageId,
        conversationId: first.conversationId,
      });

      expect(retry.events).toEqual([{ type: "notice", text: HANDOFF_NOTICE }]);
      expect(model.requests).toHaveLength(0);
      expect(await ticketsOf(first.conversationId!)).toHaveLength(1);
    });

    it("RT3: a handoff turn with text streams it, done for it, then the notice; its retry does the same", async () => {
      const jar = await signInAs("a");
      const first = await send(jar, {
        model: createStubModel([
          step([textBlock("Let me pass this on."), handoffBlock], "tool_use"),
        ]),
      });

      const [reply] = (await messagesOf(first.conversationId!)).filter(
        (message) => message.role === "assistant",
      );
      expect(reply).toBeDefined();
      const expected: AgentEvent[] = [
        { type: "text_delta", text: "Let me pass this on." },
        { type: "done", messageId: reply.id, unsourced: false },
        { type: "notice", text: HANDOFF_NOTICE },
      ];
      expect(withoutToolEvents(first.events)).toEqual(expected);

      const retry = await send(jar, {
        model: noModel(),
        clientMessageId: first.clientMessageId,
        conversationId: first.conversationId,
      });
      expect(retry.events).toEqual(expected);
    });

    it("RT4: a later message is saved and counted, reaches no model, repeats no notice and ends with done; its retry does the same", async () => {
      const jar = await signInAs("a");
      const first = await send(jar, {
        model: createStubModel([step([handoffBlock], "tool_use")]),
      });
      const conversationId = first.conversationId!;
      const counted = await visitorMessages(jar.demo_visitor_id);
      const model = noModel();

      const later = await send(jar, {
        model,
        text: "Is anyone there?",
        conversationId,
      });

      const saved = await getDb().message.findFirst({
        where: { conversationId, clientMessageId: later.clientMessageId },
      });
      expect(saved).toMatchObject({ role: "user", text: "Is anyone there?" });
      expect(later.events).toEqual([
        { type: "done", messageId: saved!.id, unsourced: false },
      ]);
      expect(model.requests).toHaveLength(0);
      expect(await visitorMessages(jar.demo_visitor_id)).toBe(counted + 1);

      const retry = await send(jar, {
        model,
        text: "Is anyone there?",
        clientMessageId: later.clientMessageId,
        conversationId,
      });
      expect(retry.events).toEqual(later.events);
      expect(model.requests).toHaveLength(0);
      expect(await visitorMessages(jar.demo_visitor_id)).toBe(counted + 1);
      const notices = (await messagesOf(conversationId)).filter(
        (message) => message.role === "notice",
      );
      expect(notices).toHaveLength(1);
    });

    it("RT5: a retry of an answered message from before the handoff gives its reply and done, with no notice", async () => {
      const jar = await signInAs("a");
      const answered = await send(jar, {
        text: "What's on tonight?",
        model: createStubModel([
          step([textBlock("Two shows tonight.")], "end_turn"),
        ]),
      });
      const conversationId = answered.conversationId!;
      await send(jar, {
        conversationId,
        model: createStubModel([step([handoffBlock], "tool_use")]),
      });
      expect(await statusOf(conversationId)).toBe("handed_off");

      const retry = await send(jar, {
        model: noModel(),
        text: "What's on tonight?",
        clientMessageId: answered.clientMessageId,
        conversationId,
      });

      expect(retry.events).toEqual(withoutToolEvents(answered.events));
      expect(retry.events.map((event) => event.type)).toEqual([
        "text_delta",
        "done",
      ]);
    });

    it("RT6: another visitor of the same persona and another persona get the 404 of a missing conversation", async () => {
      const jar = await signInAs("a");
      const first = await send(jar, {
        model: createStubModel([step([handoffBlock], "tool_use")]),
      });
      const conversationId = first.conversationId!;

      const otherVisitor = await signInAs("a");
      const james = await signInAs("b", jar);
      for (const other of [otherVisitor, james]) {
        const model = noModel();
        const result = await send(other, { model, conversationId });
        expect(result.status).toBe(404);
        expect(model.requests).toHaveLength(0);
      }
      expect(
        await getDb().message.count({
          where: { conversationId, role: "user" },
        }),
      ).toBe(1);
      expect(await ticketsOf(conversationId)).toHaveLength(1);
    });
  },
);
