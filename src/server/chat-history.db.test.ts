import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { loadLatestConversation } from "./chat-history";

// US-5c: the chat page's history loader on theatre_test seeded from a fixed
// NOW (SPEC §3.4, §8.1; Decision log "Chat page behaviour"; plan D1-D6).
// Visitors, conversations and messages are inserted directly; deleting the
// visitors removes the rest (cascade).

const MINUTE = 60 * 1000;
const NOW = new Date("2027-01-13T12:00:00Z");
const TIMEOUT = 120_000;
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);

const visitors: string[] = [];
let emma: string;
let james: string;

async function newVisitor() {
  const id = randomUUID();
  await getDb().demoVisitor.create({
    data: { id, createdAt: NOW, lastActiveAt: NOW },
  });
  visitors.push(id);
  return id;
}

async function newConversation(
  userId: string,
  visitorId: string,
  lastActiveMinute: number,
) {
  const conversation = await getDb().conversation.create({
    data: {
      userId,
      visitorId,
      status: "bot",
      createdAt: at(0),
      lastActiveAt: at(lastActiveMinute),
    },
    select: { id: true },
  });
  return conversation.id;
}

async function addMessage(
  conversationId: string,
  role: "user" | "assistant" | "operator" | "notice",
  text: string,
  minute: number,
  id?: string,
) {
  const message = await getDb().message.create({
    data: {
      ...(id ? { id } : {}),
      conversationId,
      role,
      text,
      clientMessageId: role === "user" ? randomUUID() : null,
      createdAt: at(minute),
    },
    select: { id: true },
  });
  return message.id;
}

async function personaId(personaKey: string) {
  const user = await getDb().user.findUniqueOrThrow({
    where: { personaKey },
    select: { id: true },
  });
  return user.id;
}

beforeAll(async () => {
  await applySeed(getDb(), NOW);
  emma = await personaId("a");
  james = await personaId("b");
}, TIMEOUT);

afterAll(async () => {
  await getDb().demoVisitor.deleteMany({ where: { id: { in: visitors } } });
}, TIMEOUT);

describe("loadLatestConversation", () => {
  it(
    "D1: returns null without a conversation and creates none",
    async () => {
      const visitor = await newVisitor();
      const count = () =>
        getDb().conversation.count({ where: { visitorId: visitor } });
      expect(await count()).toBe(0);

      expect(
        await loadLatestConversation(getDb(), {
          userId: emma,
          visitorId: visitor,
        }),
      ).toBeNull();
      expect(await count()).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "D2: returns the pair's conversation with the latest activity",
    async () => {
      const visitor = await newVisitor();
      const older = await newConversation(emma, visitor, 5);
      const latest = await newConversation(emma, visitor, 10);
      await addMessage(older, "user", "Older question", 1);
      await addMessage(latest, "user", "Latest question", 2);

      const history = await loadLatestConversation(getDb(), {
        userId: emma,
        visitorId: visitor,
      });
      expect(history?.conversationId).toBe(latest);
      expect(history?.messages.map((m) => m.text)).toEqual(["Latest question"]);
    },
    TIMEOUT,
  );

  it(
    "D2: returns a conversation that has no messages yet",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(emma, visitor, 1);
      expect(
        await loadLatestConversation(getDb(), {
          userId: emma,
          visitorId: visitor,
        }),
      ).toEqual({ conversationId: conversation, messages: [] });
    },
    TIMEOUT,
  );

  it(
    "D3: orders messages by created_at, then id",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(emma, visitor, 10);
      // Inserted out of order; two rows share created_at and differ by id.
      const third = await addMessage(
        conversation,
        "user",
        "Third",
        3,
        "0193a6f0-0000-7000-8000-00000000d302",
      );
      const second = await addMessage(
        conversation,
        "assistant",
        "Second",
        3,
        "0193a6f0-0000-7000-8000-00000000d301",
      );
      const first = await addMessage(conversation, "user", "First", 1);
      const fourth = await addMessage(conversation, "assistant", "Fourth", 4);

      const history = await loadLatestConversation(getDb(), {
        userId: emma,
        visitorId: visitor,
      });
      expect(history).toEqual({
        conversationId: conversation,
        messages: [
          { id: first, role: "user", text: "First" },
          { id: second, role: "assistant", text: "Second" },
          { id: third, role: "user", text: "Third" },
          { id: fourth, role: "assistant", text: "Fourth" },
        ],
      });
    },
    TIMEOUT,
  );

  it(
    "D4: leaves out operator and notice rows",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(emma, visitor, 10);
      await addMessage(conversation, "user", "Question", 1);
      await addMessage(conversation, "assistant", "Answer", 2);
      await addMessage(conversation, "notice", "A notice", 3);
      await addMessage(conversation, "operator", "An operator reply", 4);

      const history = await loadLatestConversation(getDb(), {
        userId: emma,
        visitorId: visitor,
      });
      expect(history?.messages.map((m) => [m.role, m.text])).toEqual([
        ["user", "Question"],
        ["assistant", "Answer"],
      ]);
    },
    TIMEOUT,
  );

  it(
    "D5: never returns another visitor's conversation on the same persona",
    async () => {
      const owner = await newVisitor();
      const other = await newVisitor();
      const conversation = await newConversation(emma, owner, 10);
      await addMessage(conversation, "user", "Owner's question", 1);

      expect(
        await loadLatestConversation(getDb(), {
          userId: emma,
          visitorId: other,
        }),
      ).toBeNull();
      // The owner still gets it (the same query is not just empty).
      expect(
        (
          await loadLatestConversation(getDb(), {
            userId: emma,
            visitorId: owner,
          })
        )?.conversationId,
      ).toBe(conversation);
    },
    TIMEOUT,
  );

  it(
    "D6: never returns another persona's conversation of the same visitor",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(james, visitor, 10);
      await addMessage(conversation, "user", "James's question", 1);

      expect(
        await loadLatestConversation(getDb(), {
          userId: emma,
          visitorId: visitor,
        }),
      ).toBeNull();
      expect(
        (
          await loadLatestConversation(getDb(), {
            userId: james,
            visitorId: visitor,
          })
        )?.conversationId,
      ).toBe(conversation);
    },
    TIMEOUT,
  );
});
