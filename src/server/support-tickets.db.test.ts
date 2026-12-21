import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AgentEventSchema, type AgentEvent } from "@/agent/events";
import { createStubModel, type StubModel } from "@/agent/model/stub";
import { createPrismaStore } from "@/agent/store";
import type { NewSupportTicket } from "@/agent/tools/support-tickets";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { createChatDeps, handleChat, type ChatDeps } from "./chat-handlers";
import { cleanupDaily, cleanupLazily } from "./cleanup";
import { signIn } from "./session";
import { createSupportTicketsData } from "./support-tickets";

// US-15a AC3-AC7, AC10 (SPEC §4, §6.3, §8.1, §8.3; Decision log "US-15
// scope"): support tickets on theatre_test seeded at a fixed NOW: the data
// layer, and create_support_ticket through POST /api/chat with the real
// wiring and a scripted stub model. Cleanup removes every visitor this file
// created (the rest cascades).

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date("2027-05-18T12:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;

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

const ticketsOf = (conversationId: string) =>
  getDb().supportTicket.findMany({
    where: { conversationId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

// ---- the data layer --------------------------------------------------------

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

const newTicket = (
  conversationId: string,
  overrides: Partial<NewSupportTicket> = {},
): NewSupportTicket => ({
  userId: emmaId,
  conversationId,
  clientMessageId: randomUUID(),
  tool: "create_support_ticket",
  ordinal: 1,
  category: "lost_property",
  subject: "Umbrella left behind",
  summaryEn: "The visitor left an umbrella in the cloakroom.",
  originalText: "Ich habe meinen Schirm vergessen.",
  now: NOW,
  signal: new AbortController().signal,
  ...overrides,
});

const create = (ticket: NewSupportTicket) =>
  createSupportTicketsData(getDb()).create(ticket);

describe("support ticket data layer", { timeout: TIMEOUT }, () => {
  it("D1: stores the support ticket for the conversation's user and visitor", async () => {
    const conversation = await createConversation(emmaId);

    expect(await create(newTicket(conversation.id))).toEqual({
      category: "lost_property",
      subject: "Umbrella left behind",
    });

    expect(await ticketsOf(conversation.id)).toEqual([
      {
        id: expect.any(String),
        userId: emmaId,
        conversationId: conversation.id,
        visitorId: conversation.visitorId,
        type: "ticket",
        reason: null,
        category: "lost_property",
        subject: "Umbrella left behind",
        summaryEn: "The visitor left an umbrella in the cloakroom.",
        originalText: "Ich habe meinen Schirm vergessen.",
        status: "open",
        idempotencyKey: expect.stringMatching(/^[0-9a-f]{64}$/),
        isSeed: false,
        seedSourceId: null,
        lastActiveAt: null,
        operatorId: null,
        resolvedAt: null,
        createdAt: NOW,
      },
    ]);
  });

  it("D2: a repeated key with other content keeps and returns the first support ticket", async () => {
    const conversation = await createConversation(emmaId);
    const first = newTicket(conversation.id);
    await create(first);
    const before = await ticketsOf(conversation.id);
    expect(before).toHaveLength(1);

    const repeated = await create({
      ...first,
      category: "complaint",
      subject: "Another subject",
      summaryEn: "Another text.",
      now: at(MINUTE),
    });

    expect(repeated).toEqual({
      category: "lost_property",
      subject: "Umbrella left behind",
    });
    expect(await ticketsOf(conversation.id)).toEqual(before);
  });

  it("D3: concurrent calls with one key give one row and the same result", async () => {
    const conversation = await createConversation(emmaId);
    const base = newTicket(conversation.id);

    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        create({ ...base, subject: `Subject ${i}` }),
      ),
    );

    const rows = await ticketsOf(conversation.id);
    expect(rows).toHaveLength(1);
    for (const result of results) {
      expect(result).toEqual({
        category: "lost_property",
        subject: rows[0].subject,
      });
    }
  });

  it("D4: another persona's or a missing conversation gives null and no row", async () => {
    const conversation = await createConversation(emmaId);
    expect(
      await create(newTicket(conversation.id, { userId: jamesId })),
    ).toBeNull();
    expect(await create(newTicket(randomUUID()))).toBeNull();
    expect(await ticketsOf(conversation.id)).toEqual([]);
  });

  it.each([
    ["the lazy cleanup", cleanupLazily],
    ["the daily cleanup", cleanupDaily],
  ])(
    "D5: %s deletes the support tickets of expired conversations only",
    async (_label, cleanup) => {
      const expired = await createConversation(emmaId, at(-HOUR));
      const live = await createConversation(emmaId, at(-HOUR + 1));
      await create(newTicket(expired.id));
      await create(newTicket(live.id));
      expect(await ticketsOf(expired.id)).toHaveLength(1);

      await cleanup(getDb(), NOW);

      expect(await ticketsOf(expired.id)).toEqual([]);
      expect(await ticketsOf(live.id)).toHaveLength(1);
    },
  );

  it("D6: a support ticket does not block the seed's deletes", async () => {
    const conversation = await createConversation(emmaId);
    await create(newTicket(conversation.id));
    const before = await ticketsOf(conversation.id);
    expect(before).toHaveLength(1);

    const summary = await applySeed(getDb(), at(10 * DAY));

    expect(summary.events.deleted).toBeGreaterThan(0);
    expect(await ticketsOf(conversation.id)).toEqual(before);
  });
});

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

async function signInAsA(): Promise<Jar> {
  const jar: Jar = {};
  const response = NextResponse.json({});
  await signIn(request("/api/demo-login", {}), response, "a", {
    db: getDb(),
    now: tick(),
  });
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const eq = pair.indexOf("=");
    jar[pair.slice(0, eq).trim()] = pair.slice(eq + 1);
  }
  visitorsSeen.add(jar.demo_visitor_id);
  return jar;
}

const TICKET = {
  subject: "Umbrella in the cloakroom",
  text: "The visitor asks staff to keep an umbrella.",
  category: "lost_property",
};
const OTHER_TICKET = {
  subject: "Rude usher",
  text: "The visitor complains about an usher.",
  category: "complaint",
};

const replyStep = (text: string) => ({
  message: {
    content: [{ type: "text", text, citations: null }],
    stop_reason: "end_turn",
  },
});

// Calls create_support_ticket once per input in one response, then replies.
const loggingModel = (...inputs: unknown[]) =>
  createStubModel([
    {
      message: {
        content: inputs.map((input, i) => ({
          type: "tool_use",
          id: `tu_${i + 1}`,
          name: "create_support_ticket",
          input,
        })),
        stop_reason: "tool_use",
      },
    },
    replyStep("Your request is logged."),
  ]);

async function send(
  jar: Jar,
  options: {
    model: StubModel;
    text?: string;
    clientMessageId?: string;
    deps?: Partial<ChatDeps>;
  },
) {
  const tasks: Promise<void>[] = [];
  const clientMessageId = options.clientMessageId ?? randomUUID();
  const response = await handleChat(
    request("/api/chat", jar, {
      body: JSON.stringify({
        conversationId: null,
        clientMessageId,
        text: options.text ?? "Bitte hebt meinen Schirm auf.",
      }),
    }),
    {
      ...createChatDeps({
        db: getDb(),
        now: tick(),
        model: options.model,
        runInBackground: (task) => {
          tasks.push(task);
        },
      }),
      ...options.deps,
    },
  );
  const raw = await response.text();
  await Promise.all(tasks);
  expect(response.status).toBe(200);
  const events: AgentEvent[] = raw
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => AgentEventSchema.parse(JSON.parse(line)));
  return {
    events,
    clientMessageId,
    conversationId: response.headers.get("x-conversation-id")!,
  };
}

// The tool results the model got in its second call.
function toolResults(model: StubModel): unknown[] {
  expect(model.requests.length).toBeGreaterThan(1);
  const content = model.requests[1].messages.at(-1)?.content;
  return (content as Array<{ type: string; content?: string }>)
    .filter((block) => block.type === "tool_result")
    .map((block) => {
      try {
        return JSON.parse(block.content ?? "");
      } catch {
        return block.content;
      }
    });
}

const LOGGED = {
  logged: true,
  category: TICKET.category,
  subject: TICKET.subject,
};

describe(
  "create_support_ticket through POST /api/chat",
  { timeout: TIMEOUT },
  () => {
    it("C1: logs the visitor's request, replies in text, and the bot keeps the conversation", async () => {
      const jar = await signInAsA();
      const model = loggingModel(TICKET);

      const first = await send(jar, { model });

      expect(first.events.map((event) => event.type)).toEqual([
        "tool_started",
        "tool_finished",
        "text_delta",
        "done",
      ]);
      expect(first.events[1]).toEqual({
        type: "tool_finished",
        tool: "create_support_ticket",
        status: "ok",
      });
      expect(toolResults(model)).toEqual([LOGGED]);

      const rows = await ticketsOf(first.conversationId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        userId: emmaId,
        visitorId: jar.demo_visitor_id,
        category: "lost_property",
        subject: TICKET.subject,
        summaryEn: TICKET.text,
        originalText: "Bitte hebt meinen Schirm auf.",
        status: "open",
      });

      const calls = await getDb().toolCall.findMany({
        where: { message: { conversationId: first.conversationId } },
        select: { tool: true, result: true, isError: true },
      });
      expect(calls).toEqual([
        { tool: "create_support_ticket", result: LOGGED, isError: false },
      ]);

      const conversation = await getDb().conversation.findUniqueOrThrow({
        where: { id: first.conversationId },
      });
      expect(conversation.status).toBe("bot");

      const nextModel = createStubModel([replyStep("You're welcome.")]);
      const next = await send(jar, { model: nextModel, text: "Danke" });
      expect(next.conversationId).toBe(first.conversationId);
      expect(nextModel.requests).toHaveLength(1);
      expect(next.events[0]).toEqual({
        type: "text_delta",
        text: "You're welcome.",
      });
    });

    it("C2: two calls in one turn log two support tickets", async () => {
      const jar = await signInAsA();
      const { conversationId } = await send(jar, {
        model: loggingModel(TICKET, OTHER_TICKET),
      });
      const rows = await ticketsOf(conversationId);
      expect(rows.map((row) => row.subject).sort()).toEqual([
        OTHER_TICKET.subject,
        TICKET.subject,
      ]);
    });

    it("C3: a retry after a failed turn keeps the first support ticket, whatever the model sends now", async () => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      try {
        const jar = await signInAsA();
        const failed = await send(jar, {
          model: loggingModel(TICKET),
          deps: {
            store: {
              ...createPrismaStore(getDb()),
              saveAssistantTurn: async () => {
                throw new Error("save failed");
              },
            },
          },
        });
        expect(failed.events.at(-1)?.type).toBe("error");
        expect(
          await getDb().message.count({
            where: { conversationId: failed.conversationId },
          }),
        ).toBe(0);
        const before = await ticketsOf(failed.conversationId);
        expect(before).toHaveLength(1);

        const model = loggingModel(OTHER_TICKET);
        const retry = await send(jar, {
          model,
          clientMessageId: failed.clientMessageId,
        });

        expect(retry.conversationId).toBe(failed.conversationId);
        expect(retry.events.at(-1)?.type).toBe("done");
        expect(toolResults(model)).toEqual([LOGGED]);
        expect(await ticketsOf(failed.conversationId)).toEqual(before);
      } finally {
        consoleError.mockRestore();
      }
    });

    it("C4: two visitors with the same persona get separately owned support tickets", async () => {
      const jars = [await signInAsA(), await signInAsA()];
      const owners = [];
      for (const jar of jars) {
        const { conversationId } = await send(jar, {
          model: loggingModel(TICKET),
        });
        const rows = await ticketsOf(conversationId);
        expect(rows).toHaveLength(1);
        expect(rows[0].userId).toBe(emmaId);
        expect(rows[0].visitorId).toBe(jar.demo_visitor_id);
        owners.push(rows[0].visitorId);
      }
      expect(new Set(owners).size).toBe(2);
    });
  },
);

// ---- the preview fix: what a later turn knows ------------------------------

const secondBlock = (model: StubModel) => {
  expect(model.requests.length).toBeGreaterThan(0);
  return (model.requests[0].system as Array<{ text: string }>)[1].text;
};
const DATE_LINE_ONLY =
  /^Current date and time at the theatre: [^\n]+ \(time zone Europe\/London\)\.$/;

describe(
  "already logged support tickets (US-15a preview)",
  { timeout: TIMEOUT },
  () => {
    it("D7: the store lists the conversation's categories, oldest first, for its user only", async () => {
      const conversation = await createConversation(emmaId);
      const other = await createConversation(emmaId);
      await create(
        newTicket(conversation.id, { category: "lost_property", now: NOW }),
      );
      await create(
        newTicket(conversation.id, { category: "complaint", now: at(MINUTE) }),
      );
      await create(newTicket(other.id, { category: "accessibility" }));

      const store = createPrismaStore(getDb());
      expect(
        await store.listLoggedSupportTickets(conversation.id, emmaId),
      ).toEqual(["lost_property", "complaint"]);
      expect(
        await store.listLoggedSupportTickets(conversation.id, jamesId),
      ).toEqual([]);
    });

    it("C5: the turn after a logged support ticket carries the fact, without any of its text", async () => {
      const jar = await signInAsA();
      const firstModel = loggingModel(TICKET);
      const first = await send(jar, { model: firstModel });
      expect(secondBlock(firstModel)).toMatch(DATE_LINE_ONLY);

      const model = createStubModel([replyStep("Yes, it is logged.")]);
      const second = await send(jar, { model, text: "Did you pass it on?" });

      expect(second.conversationId).toBe(first.conversationId);
      const [dateLine, fact, ...rest] = secondBlock(model).split("\n");
      expect(dateLine).toMatch(DATE_LINE_ONLY);
      expect(fact).toBe(
        "Support tickets already logged in this conversation: 1 (lost_property: 1).",
      );
      expect(rest).toEqual([]);
    });

    it("C6: another conversation's support tickets are not counted", async () => {
      await send(await signInAsA(), { model: loggingModel(TICKET) });

      const model = createStubModel([replyStep("Good evening.")]);
      await send(await signInAsA(), { model, text: "Hello" });

      expect(secondBlock(model)).toMatch(DATE_LINE_ONLY);
    });
  },
);
