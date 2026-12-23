import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { cleanupExpired } from "@/server/cleanup";
import { createPrismaStore } from "./store";

// US-5a AC9, AC10: conversation tables, the core's persistence and the delete
// rules, on theatre_test with a fixed `now`. The file creates its own
// visitors (and one user) and removes them at the end; conversations,
// messages and tool calls cascade with their visitor.

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date("2027-02-10T12:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
const TIMEOUT = 120_000;

const UNIQUE_VIOLATION = { code: "P2002" };
const FOREIGN_KEY_VIOLATION = { code: "P2003" };

const visitorsCreated: string[] = [];
const usersCreated: string[] = [];
let personaId = "";
let otherPersonaId = "";

async function createVisitor(lastActiveAt = at(-HOUR)): Promise<string> {
  const id = randomUUID();
  await getDb().demoVisitor.create({
    data: { id, createdAt: lastActiveAt, lastActiveAt },
  });
  visitorsCreated.push(id);
  return id;
}

async function createSession(visitorId: string, userId: string) {
  return getDb().session.create({
    data: {
      tokenHash: randomBytes(32).toString("hex"),
      visitorId,
      userId,
      role: "customer",
      createdAt: at(-HOUR),
      lastActiveAt: at(-HOUR),
      expiresAt: at(HOUR),
    },
  });
}

async function createConversation(
  options: {
    userId?: string;
    visitorId?: string;
    sessionId?: string | null;
    status?: "bot" | "handed_off" | "closed";
  } = {},
) {
  const visitorId = options.visitorId ?? (await createVisitor());
  return getDb().conversation.create({
    data: {
      userId: options.userId ?? personaId,
      visitorId,
      createdInSessionId: options.sessionId ?? null,
      status: options.status ?? "bot",
      createdAt: at(-30 * MINUTE),
      lastActiveAt: at(-30 * MINUTE),
    },
  });
}

async function addUserMessage(conversationId: string, clientMessageId: string) {
  return getDb().message.create({
    data: {
      conversationId,
      clientMessageId,
      role: "user",
      text: "Hello",
      createdAt: at(-MINUTE),
    },
  });
}

beforeAll(async () => {
  const db = getDb();
  await applySeed(db, NOW);
  personaId = (await db.user.findUniqueOrThrow({ where: { personaKey: "a" } }))
    .id;
  otherPersonaId = (
    await db.user.findUniqueOrThrow({ where: { personaKey: "b" } })
  ).id;
}, TIMEOUT);

afterAll(async () => {
  const db = getDb();
  await db.demoVisitor.deleteMany({ where: { id: { in: visitorsCreated } } });
  await db.conversation.deleteMany({ where: { userId: { in: usersCreated } } });
  await db.user.deleteMany({ where: { id: { in: usersCreated } } });
}, TIMEOUT);

describe("createPrismaStore", () => {
  it("finds a conversation by id and its owner only", async () => {
    const store = createPrismaStore(getDb());
    const conversation = await createConversation({ status: "handed_off" });

    expect(await store.findConversation(conversation.id, personaId)).toEqual({
      id: conversation.id,
      status: "handed_off",
    });
    expect(
      await store.findConversation(conversation.id, otherPersonaId),
    ).toBeNull();
    expect(await store.findConversation(randomUUID(), personaId)).toBeNull();
  });

  it("saves the assistant message with its tool calls and marks activity", async () => {
    const db = getDb();
    const store = createPrismaStore(db);
    const conversation = await createConversation();
    const createdAt = at(1_500);

    const { messageId } = await store.saveAssistantTurn({
      conversationId: conversation.id,
      text: "You have two tickets.",
      createdAt,
      toolCalls: [
        {
          tool: "echo_tool",
          input: { word: "hi" },
          result: { echo: "hi" },
          isError: false,
          startedAt: at(200),
          durationMs: 250,
        },
        {
          tool: "throwing_tool",
          input: {},
          result: null,
          isError: true,
          startedAt: at(450),
          durationMs: 40,
        },
      ],
    });

    const message = await db.message.findUniqueOrThrow({
      where: { id: messageId },
      include: { toolCalls: { orderBy: { startedAt: "asc" } } },
    });
    expect(message).toMatchObject({
      conversationId: conversation.id,
      clientMessageId: null,
      role: "assistant",
      text: "You have two tickets.",
      citations: null,
      unsourced: false,
      createdAt,
    });
    expect(
      message.toolCalls.map(
        ({ tool, input, result, isError, startedAt, durationMs }) => ({
          tool,
          input,
          result,
          isError,
          startedAt,
          durationMs,
        }),
      ),
    ).toEqual([
      {
        tool: "echo_tool",
        input: { word: "hi" },
        result: { echo: "hi" },
        isError: false,
        startedAt: at(200),
        durationMs: 250,
      },
      {
        tool: "throwing_tool",
        input: {},
        result: null,
        isError: true,
        startedAt: at(450),
        durationMs: 40,
      },
    ]);
    const updated = await db.conversation.findUniqueOrThrow({
      where: { id: conversation.id },
    });
    expect(updated.lastActiveAt).toEqual(createdAt);
  });

  it("saves nothing when the conversation does not exist", async () => {
    const store = createPrismaStore(getDb());
    const conversationId = randomUUID();
    await expect(
      store.saveAssistantTurn({
        conversationId,
        text: "x",
        createdAt: NOW,
        toolCalls: [
          {
            tool: "echo_tool",
            input: {},
            result: null,
            isError: true,
            startedAt: NOW,
            durationMs: 1,
          },
        ],
      }),
    ).rejects.toThrow();
    expect(await getDb().message.count({ where: { conversationId } })).toBe(0);
  });
});

// Decision log "Resolve marker in the history".
describe("listResolvedHandoffTimes", () => {
  const addTicket = (
    conversation: { id: string; visitorId: string },
    type: "ticket" | "handoff",
    status: "open" | "in_progress" | "resolved",
    resolvedAt: Date | null = null,
  ) =>
    getDb().supportTicket.create({
      data: {
        userId: personaId,
        conversationId: conversation.id,
        visitorId: conversation.visitorId,
        type,
        status,
        category: "other",
        subject: "Subject",
        summaryEn: "Summary",
        originalText: "Text",
        createdAt: NOW,
        resolvedAt,
      },
    });

  it("ST1: the resolve times of this conversation's and user's resolved handoffs only, oldest first", async () => {
    const store = createPrismaStore(getDb());
    const conversation = await createConversation();
    const other = await createConversation();
    // Inserted newest first.
    await addTicket(conversation, "handoff", "resolved", at(20 * MINUTE));
    await addTicket(conversation, "handoff", "resolved", at(10 * MINUTE));
    await addTicket(conversation, "ticket", "resolved", at(15 * MINUTE));
    await addTicket(conversation, "ticket", "open");
    const unresolved = await addTicket(conversation, "handoff", "open");
    await addTicket(other, "handoff", "resolved", at(5 * MINUTE));

    const expected = [at(10 * MINUTE), at(20 * MINUTE)];
    expect(
      await store.listResolvedHandoffTimes(conversation.id, personaId),
    ).toEqual(expected);
    await getDb().supportTicket.update({
      where: { id: unresolved.id },
      data: { status: "in_progress" },
    });
    expect(
      await store.listResolvedHandoffTimes(conversation.id, personaId),
    ).toEqual(expected);
    expect(await store.listResolvedHandoffTimes(other.id, personaId)).toEqual([
      at(5 * MINUTE),
    ]);
    expect(
      await store.listResolvedHandoffTimes(conversation.id, otherPersonaId),
    ).toEqual([]);
  });
});

describe("messages.client_message_id", () => {
  it("is unique per conversation", async () => {
    const conversation = await createConversation();
    const clientMessageId = randomUUID();
    await addUserMessage(conversation.id, clientMessageId);
    await expect(
      addUserMessage(conversation.id, clientMessageId),
    ).rejects.toMatchObject(UNIQUE_VIOLATION);
  });

  it("may repeat in another conversation", async () => {
    const clientMessageId = randomUUID();
    await addUserMessage((await createConversation()).id, clientMessageId);
    await expect(
      addUserMessage((await createConversation()).id, clientMessageId),
    ).resolves.toBeTruthy();
  });

  it("may be null on several messages of one conversation", async () => {
    const store = createPrismaStore(getDb());
    const conversation = await createConversation();
    const turn = {
      conversationId: conversation.id,
      text: "Reply",
      createdAt: NOW,
      toolCalls: [],
    };
    await store.saveAssistantTurn(turn);
    await store.saveAssistantTurn(turn);
    expect(
      await getDb().message.count({
        where: { conversationId: conversation.id, clientMessageId: null },
      }),
    ).toBe(2);
  });
});

describe("delete rules", () => {
  it("keeps the conversation when its session is deleted", async () => {
    const db = getDb();
    const visitorId = await createVisitor();
    const session = await createSession(visitorId, personaId);
    const conversation = await createConversation({
      visitorId,
      sessionId: session.id,
    });

    await db.session.delete({ where: { id: session.id } });

    const after = await db.conversation.findUnique({
      where: { id: conversation.id },
    });
    expect(after).not.toBeNull();
    expect(after?.createdInSessionId).toBeNull();
  });

  it("deletes tool calls with their message", async () => {
    const db = getDb();
    const store = createPrismaStore(db);
    const conversation = await createConversation();
    const { messageId } = await store.saveAssistantTurn({
      conversationId: conversation.id,
      text: "x",
      createdAt: NOW,
      toolCalls: [
        {
          tool: "echo_tool",
          input: {},
          result: {},
          isError: false,
          startedAt: NOW,
          durationMs: 1,
        },
      ],
    });

    await db.message.delete({ where: { id: messageId } });
    expect(await db.toolCall.count({ where: { messageId } })).toBe(0);
  });

  it("removes a stale visitor's conversations, messages and tool calls in the cleanup", async () => {
    const db = getDb();
    const store = createPrismaStore(db);
    const visitorId = await createVisitor(at(-31 * DAY));
    const conversation = await createConversation({ visitorId });
    await addUserMessage(conversation.id, randomUUID());
    const { messageId } = await store.saveAssistantTurn({
      conversationId: conversation.id,
      text: "x",
      createdAt: at(-31 * DAY),
      toolCalls: [
        {
          tool: "echo_tool",
          input: {},
          result: {},
          isError: false,
          startedAt: at(-31 * DAY),
          durationMs: 1,
        },
      ],
    });

    await cleanupExpired(db, NOW);

    expect(await db.demoVisitor.count({ where: { id: visitorId } })).toBe(0);
    expect(
      await db.conversation.count({ where: { id: conversation.id } }),
    ).toBe(0);
    expect(
      await db.message.count({ where: { conversationId: conversation.id } }),
    ).toBe(0);
    expect(await db.toolCall.count({ where: { messageId } })).toBe(0);
  });

  it("does not delete a user who has a conversation", async () => {
    const db = getDb();
    const user = await db.user.create({
      data: { role: "customer", displayName: `us5a-${randomUUID()}` },
    });
    usersCreated.push(user.id);
    await createConversation({ userId: user.id });

    await expect(
      db.user.delete({ where: { id: user.id } }),
    ).rejects.toMatchObject(FOREIGN_KEY_VIOLATION);
  });
});

describe("seed over conversation data", () => {
  it(
    "reseeds without touching conversations, messages or tool calls",
    async () => {
      const db = getDb();
      const store = createPrismaStore(db);
      const conversation = await createConversation();
      await addUserMessage(conversation.id, randomUUID());
      const { messageId } = await store.saveAssistantTurn({
        conversationId: conversation.id,
        text: "x",
        createdAt: NOW,
        toolCalls: [
          {
            tool: "echo_tool",
            input: {},
            result: {},
            isError: false,
            startedAt: NOW,
            durationMs: 1,
          },
        ],
      });

      await applySeed(db, at(DAY));
      await applySeed(db, NOW);

      expect(
        await db.conversation.count({ where: { id: conversation.id } }),
      ).toBe(1);
      expect(
        await db.message.count({ where: { conversationId: conversation.id } }),
      ).toBe(2);
      expect(await db.toolCall.count({ where: { messageId } })).toBe(1);
    },
    TIMEOUT,
  );
});

// US-11b AC5 (plan T1, T2): the reply's citations, in event order, and its
// unsourced flag; no citations are stored as null.
describe("createPrismaStore: citations (US-11b)", () => {
  const CITATIONS = [
    {
      chunkId: "visiting/cloakroom#0",
      sectionPath: "Visiting the theatre > Cloakroom",
      quote: "The cloakroom is in the foyer.\n\n- Coats\n- Umbrellas",
    },
    {
      chunkId: "tickets/returning-a-ticket#0",
      sectionPath: "Tickets > Returning a ticket",
      quote: "You can return a ticket up to **48 hours before**.",
    },
  ];

  it(
    "T1: saves the citations in order and the unsourced flag",
    async () => {
      const db = getDb();
      const conversation = await createConversation();
      const { messageId } = await createPrismaStore(db).saveAssistantTurn({
        conversationId: conversation.id,
        text: "Coats go in the foyer.",
        createdAt: at(1_000),
        toolCalls: [],
        citations: CITATIONS,
        unsourced: true,
      });

      const message = await db.message.findUniqueOrThrow({
        where: { id: messageId },
        select: { citations: true, unsourced: true },
      });
      expect(message).toEqual({ citations: CITATIONS, unsourced: true });
    },
    TIMEOUT,
  );

  it(
    "T2: stores no citations as null and no flag as false",
    async () => {
      const db = getDb();
      const conversation = await createConversation();
      const { messageId } = await createPrismaStore(db).saveAssistantTurn({
        conversationId: conversation.id,
        text: "Nothing to cite.",
        createdAt: at(1_000),
        toolCalls: [],
        citations: [],
        unsourced: false,
      });

      const message = await db.message.findUniqueOrThrow({
        where: { id: messageId },
        select: { citations: true, unsourced: true },
      });
      expect(message).toEqual({ citations: null, unsourced: false });
    },
    TIMEOUT,
  );
});
