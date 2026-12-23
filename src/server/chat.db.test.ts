import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AgentEventSchema, type AgentEvent } from "@/agent/events";
import { createStubModel } from "@/agent/model/stub";
import type { ChatModel } from "@/agent/model/types";
import { runAgent } from "@/agent/run-agent";
import { createPrismaStore } from "@/agent/store";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { createChatData } from "./chat";
import { loadLatestConversation } from "./chat-history";
import {
  createChatDeps,
  handleChat,
  type ChatDeps,
  type RunAgentFn,
} from "./chat-handlers";
import { handleGetConversationMessages } from "./conversation-messages-handlers";
import { signIn, type PersonaChoice } from "./session";

// US-5b: POST /api/chat through the real wiring (session cookies, Prisma
// data layer and store, the real runAgent with the scripted stub model) on
// theatre_test seeded from a fixed NOW (SPEC §3.4, §6.3, §8.1; Decision log
// 2026-12-04 "Chat route basics", "Chat idempotency", "Chat retries and edge
// cases", "Conversation scope in the core"). Every request gets a later
// `now` (one minute per tick), so stored user and assistant rows are
// ordered by created_at; the id tie-break has its own test with rows
// inserted directly.

const MINUTE = 60 * 1000;
const NOW = new Date("2027-01-13T12:00:00Z");
const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;

const NO_STORE = "private, no-store";
const PENDING_BODY = {
  error: "Your previous message is still being answered. Please wait a moment.",
};

type Jar = Record<string, string>;

let minute = 0;
// The next instant of the file's clock: NOW + 1 min per call.
const tick = () => new Date(NOW.getTime() + ++minute * MINUTE);

const visitorsSeen = new Set<string>();

function request(
  path: string,
  jar: Jar,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
) {
  const cookie = Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  const headers = new Headers(init.headers);
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(`${ORIGIN}${path}`, { ...init, headers });
}

// A browser signed in as `persona` (a fresh one, or `jar`'s visitor).
async function signInAs(persona: PersonaChoice, jar: Jar = {}): Promise<Jar> {
  const next: Jar = { ...jar };
  const response = NextResponse.json({});
  await signIn(request("/api/demo-login", jar), response, persona, {
    db: getDb(),
    now: tick(),
  });
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const eq = pair.indexOf("=");
    next[pair.slice(0, eq).trim()] = pair.slice(eq + 1);
  }
  visitorsSeen.add(next.demo_visitor_id);
  return next;
}

const replyModel = (text: string): ChatModel =>
  createStubModel([
    {
      message: {
        content: [{ type: "text", text, citations: null }],
        stop_reason: "end_turn",
      },
    },
  ]);

interface SendOptions {
  conversationId?: string | null;
  clientMessageId?: string;
  text?: string;
  model?: ChatModel;
  deps?: Partial<ChatDeps>;
}

// One chat request through the real wiring; reads the whole stream and waits
// for the background turn.
async function send(jar: Jar, options: SendOptions = {}) {
  const tasks: Promise<void>[] = [];
  const spy = vi.fn<RunAgentFn>(runAgent);
  const deps: ChatDeps = {
    ...createChatDeps({
      db: getDb(),
      now: tick(),
      model: options.model ?? replyModel("Good evening."),
      runInBackground: (task) => {
        tasks.push(task);
      },
    }),
    runAgent: spy,
    ...options.deps,
  };
  const clientMessageId = options.clientMessageId ?? randomUUID();
  const response = await handleChat(
    request("/api/chat", jar, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({
        conversationId:
          options.conversationId === undefined ? null : options.conversationId,
        clientMessageId,
        text: options.text ?? "Hello there",
      }),
    }),
    deps,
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
    response,
    raw,
    events,
    runAgent: spy,
    clientMessageId,
    conversationId: response.headers.get("x-conversation-id"),
  };
}

async function userIdOf(persona: string): Promise<string> {
  return (
    await getDb().user.findUniqueOrThrow({ where: { personaKey: persona } })
  ).id;
}

async function createConversation(
  userId: string,
  visitorId: string,
  lastActiveAt: Date,
) {
  return getDb().conversation.create({
    data: {
      userId,
      visitorId,
      status: "bot",
      createdAt: lastActiveAt,
      lastActiveAt,
    },
  });
}

const countByClientId = (clientMessageId: string) =>
  getDb().message.count({ where: { clientMessageId } });

function expectNotFound(result: Awaited<ReturnType<typeof send>>) {
  expect(result.response.status).toBe(404);
  expect(result.response.headers.get("cache-control")).toBe(NO_STORE);
  expect(JSON.parse(result.raw)).toEqual({ error: "Not found" });
  expect(result.runAgent).not.toHaveBeenCalled();
}

beforeAll(async () => {
  await applySeed(getDb(), NOW);
}, TIMEOUT);

afterAll(async () => {
  await getDb().demoVisitor.deleteMany({
    where: { id: { in: [...visitorsSeen] } },
  });
}, TIMEOUT);

describe("session (sess_customer only)", () => {
  it(
    "returns 401 without cookies",
    async () => {
      const result = await send({});
      expect(result.response.status).toBe(401);
      expect(result.response.headers.get("cache-control")).toBe(NO_STORE);
      expect(result.runAgent).not.toHaveBeenCalled();
    },
    TIMEOUT,
  );

  it(
    "returns 401 with only an operator session",
    async () => {
      const jar = await signInAs("operator");
      const result = await send(jar);
      expect(result.response.status).toBe(401);
      expect(result.response.headers.get("cache-control")).toBe(NO_STORE);
      expect(result.runAgent).not.toHaveBeenCalled();
      expect(await countByClientId(result.clientMessageId)).toBe(0);
    },
    TIMEOUT,
  );
});

describe("conversation isolation: the same 404", () => {
  it(
    "for another persona's conversation",
    async () => {
      const james = await signInAs("b");
      const theirs = await createConversation(
        await userIdOf("b"),
        james.demo_visitor_id,
        tick(),
      );
      const emma = await signInAs("a");

      const result = await send(emma, { conversationId: theirs.id });

      expectNotFound(result);
      expect(
        await getDb().message.count({ where: { conversationId: theirs.id } }),
      ).toBe(0);
      expect(await countByClientId(result.clientMessageId)).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "for another persona's conversation started in the same browser",
    async () => {
      const james = await signInAs("b");
      const theirs = await send(james, { model: replyModel("Hello, James.") });
      expect(theirs.response.status).toBe(200);
      const emma = await signInAs("a", james);
      expect(emma.demo_visitor_id).toBe(james.demo_visitor_id);
      const before = await getDb().message.count({
        where: { conversationId: theirs.conversationId! },
      });

      const result = await send(emma, {
        conversationId: theirs.conversationId,
      });

      expectNotFound(result);
      expect(
        await getDb().message.count({
          where: { conversationId: theirs.conversationId! },
        }),
      ).toBe(before);
      expect(await countByClientId(result.clientMessageId)).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "for another visitor's conversation on the same persona",
    async () => {
      const first = await signInAs("a");
      const second = await signInAs("a");
      expect(second.demo_visitor_id).not.toBe(first.demo_visitor_id);
      const own = await send(first);
      expect(own.response.status).toBe(200);
      const before = await getDb().message.count({
        where: { conversationId: own.conversationId! },
      });

      const result = await send(second, {
        conversationId: own.conversationId,
      });

      expectNotFound(result);
      expect(
        await getDb().message.count({
          where: { conversationId: own.conversationId! },
        }),
      ).toBe(before);
      expect(await countByClientId(result.clientMessageId)).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "for a missing conversation id",
    async () => {
      const jar = await signInAs("a");
      const result = await send(jar, { conversationId: randomUUID() });
      expectNotFound(result);
      expect(await countByClientId(result.clientMessageId)).toBe(0);
    },
    TIMEOUT,
  );
});

describe("conversationId null", () => {
  it(
    "uses the session pair's conversation with the latest last_active_at",
    async () => {
      const emma = await signInAs("a");
      const visitorId = emma.demo_visitor_id;
      const emmaId = await userIdOf("a");
      await createConversation(emmaId, visitorId, tick());
      const latest = await createConversation(emmaId, visitorId, tick());
      // Later, but not the pair's: another persona of the same visitor and
      // the same persona of another visitor.
      const withJames = await signInAs("b", emma);
      expect(withJames.demo_visitor_id).toBe(visitorId);
      await createConversation(await userIdOf("b"), visitorId, tick());
      const other = await signInAs("a");
      await createConversation(emmaId, other.demo_visitor_id, tick());
      const emmaAgain = await signInAs("a", withJames);

      const result = await send(emmaAgain);

      expect(result.response.status).toBe(200);
      expect(result.conversationId).toBe(latest.id);
      expect(
        await getDb().message.count({
          where: { clientMessageId: result.clientMessageId },
        }),
      ).toBe(1);
      const saved = await getDb().message.findFirstOrThrow({
        where: { clientMessageId: result.clientMessageId },
      });
      expect(saved.conversationId).toBe(latest.id);
    },
    TIMEOUT,
  );

  it(
    "creates a conversation for the session pair when there is none",
    async () => {
      const emma = await signInAs("a");
      const session = await getDb().session.findFirstOrThrow({
        where: { visitorId: emma.demo_visitor_id, role: "customer" },
      });

      const result = await send(emma);

      expect(result.response.status).toBe(200);
      expect(result.conversationId).toEqual(expect.any(String));
      const created = await getDb().conversation.findUniqueOrThrow({
        where: { id: result.conversationId! },
      });
      expect(created).toMatchObject({
        userId: await userIdOf("a"),
        visitorId: emma.demo_visitor_id,
        createdInSessionId: session.id,
        status: "bot",
      });
      expect(
        await getDb().conversation.count({
          where: { visitorId: emma.demo_visitor_id },
        }),
      ).toBe(1);
    },
    TIMEOUT,
  );
});

describe("saving the user message", () => {
  it(
    "stores the trimmed text and sets the conversation's last_active_at in the same write",
    async () => {
      const emma = await signInAs("a");
      const conversation = await createConversation(
        await userIdOf("a"),
        emma.demo_visitor_id,
        tick(),
      );
      const at = tick();
      const clientMessageId = randomUUID();

      const inserted = await createChatData(getDb()).insertUserMessage({
        conversationId: conversation.id,
        clientMessageId,
        text: "Hello",
        now: at,
      });

      expect(inserted).toEqual({ messageId: expect.any(String) });
      const row = await getDb().message.findUniqueOrThrow({
        where: { id: inserted!.messageId },
      });
      expect(row).toMatchObject({
        conversationId: conversation.id,
        clientMessageId,
        role: "user",
        text: "Hello",
        createdAt: at,
      });
      const after = await getDb().conversation.findUniqueOrThrow({
        where: { id: conversation.id },
      });
      expect(after.lastActiveAt).toEqual(at);
    },
    TIMEOUT,
  );

  it(
    "stores the text trimmed through the route",
    async () => {
      const emma = await signInAs("a");
      const result = await send(emma, { text: "  \n Hello, box office \t " });
      expect(result.response.status).toBe(200);
      const row = await getDb().message.findFirstOrThrow({
        where: { clientMessageId: result.clientMessageId },
      });
      expect(row.text).toBe("Hello, box office");
    },
    TIMEOUT,
  );

  it(
    "passes the stored history in order, ending with the new user message",
    async () => {
      const emma = await signInAs("a");
      const first = await send(emma, {
        text: "First question",
        model: replyModel("First answer"),
      });
      await send(emma, {
        conversationId: first.conversationId,
        text: "Second question",
        model: replyModel("Second answer"),
      });

      const third = await send(emma, {
        conversationId: first.conversationId,
        text: "Third question",
      });

      expect(third.runAgent).toHaveBeenCalledOnce();
      const [args] = third.runAgent.mock.calls[0];
      expect(args.userId).toBe(await userIdOf("a"));
      expect(args.conversationId).toBe(first.conversationId);
      expect(args.messages).toEqual([
        { role: "user", text: "First question", createdAt: expect.any(Date) },
        {
          role: "assistant",
          text: "First answer",
          createdAt: expect.any(Date),
        },
        { role: "user", text: "Second question", createdAt: expect.any(Date) },
        {
          role: "assistant",
          text: "Second answer",
          createdAt: expect.any(Date),
        },
        { role: "user", text: "Third question", createdAt: expect.any(Date) },
      ]);
    },
    TIMEOUT,
  );
});

describe("a repeated clientMessageId", () => {
  it(
    "replays the saved reply without calling the model, keeping one user row",
    async () => {
      const emma = await signInAs("a");
      const first = await send(emma, {
        model: replyModel("Row C, seats 4-5."),
      });
      const done = first.events.at(-1);
      expect(done).toMatchObject({ type: "done" });

      const unusedModel = createStubModel([]);
      const retry = await send(emma, {
        conversationId: first.conversationId,
        clientMessageId: first.clientMessageId,
        model: unusedModel,
      });

      expect(retry.response.status).toBe(200);
      expect(retry.conversationId).toBe(first.conversationId);
      expect(retry.events).toEqual([
        { type: "text_delta", text: "Row C, seats 4-5." },
        done,
      ]);
      expect(retry.runAgent).not.toHaveBeenCalled();
      expect(await countByClientId(first.clientMessageId)).toBe(1);
    },
    TIMEOUT,
  );

  it(
    "replays through conversationId null too",
    async () => {
      const emma = await signInAs("a");
      const first = await send(emma, { model: replyModel("Hello again.") });

      const retry = await send(emma, {
        conversationId: null,
        clientMessageId: first.clientMessageId,
        model: createStubModel([]),
      });

      expect(retry.conversationId).toBe(first.conversationId);
      expect(retry.events).toEqual(first.events.slice(-2));
      expect(retry.runAgent).not.toHaveBeenCalled();
      expect(await countByClientId(first.clientMessageId)).toBe(1);
    },
    TIMEOUT,
  );

  it(
    "gets 409 while no reply is saved, keeping one user row",
    async () => {
      const emma = await signInAs("a");
      const conversation = await createConversation(
        await userIdOf("a"),
        emma.demo_visitor_id,
        tick(),
      );
      const clientMessageId = randomUUID();
      await getDb().message.create({
        data: {
          conversationId: conversation.id,
          clientMessageId,
          role: "user",
          text: "Still thinking?",
          createdAt: tick(),
        },
      });

      const retry = await send(emma, {
        conversationId: conversation.id,
        clientMessageId,
      });

      expect(retry.response.status).toBe(409);
      expect(retry.response.headers.get("cache-control")).toBe(NO_STORE);
      expect(JSON.parse(retry.raw)).toEqual(PENDING_BODY);
      expect(retry.runAgent).not.toHaveBeenCalled();
      expect(await countByClientId(clientMessageId)).toBe(1);
    },
    TIMEOUT,
  );

  it(
    "runs the turn again after a turn that ended in outcome error",
    async () => {
      const emma = await signInAs("a");
      const store = createPrismaStore(getDb());
      const failing = await send(emma, {
        deps: {
          store: {
            findConversation: store.findConversation,
            listLoggedSupportTickets: async () => [],
            listResolvedHandoffTimes: async () => [],
            saveAssistantTurn: async () => {
              throw Object.assign(new Error("connection lost"), {
                code: "P1001",
              });
            },
          },
        },
      });
      expect(failing.events.at(-1)).toMatchObject({ type: "error" });
      expect(await countByClientId(failing.clientMessageId)).toBe(0);

      const retry = await send(emma, {
        conversationId: failing.conversationId,
        clientMessageId: failing.clientMessageId,
        model: replyModel("Here you are."),
      });

      expect(retry.runAgent).toHaveBeenCalledOnce();
      expect(retry.events.at(-1)).toMatchObject({ type: "done" });
      expect(await countByClientId(failing.clientMessageId)).toBe(1);
    },
    TIMEOUT,
  );
});

describe("findReply", () => {
  async function conversationWith(
    rows: Array<{
      role: "user" | "assistant";
      minute: number;
      clientMessageId?: string;
      id?: string;
      text?: string;
    }>,
  ) {
    const emma = await signInAs("a");
    const conversation = await createConversation(
      await userIdOf("a"),
      emma.demo_visitor_id,
      NOW,
    );
    for (const row of rows) {
      await getDb().message.create({
        data: {
          id: row.id,
          conversationId: conversation.id,
          clientMessageId: row.clientMessageId ?? null,
          role: row.role,
          text: row.text ?? `${row.role} at ${row.minute}`,
          createdAt: new Date(NOW.getTime() + row.minute * MINUTE),
        },
      });
    }
    return conversation.id;
  }

  it(
    "returns the first assistant message after the user message and before the next one",
    async () => {
      const u1 = randomUUID();
      const u2 = randomUUID();
      const conversationId = await conversationWith([
        { role: "user", minute: 1, clientMessageId: u1 },
        { role: "assistant", minute: 2, text: "a1" },
        { role: "assistant", minute: 3, text: "a1 later" },
        { role: "user", minute: 4, clientMessageId: u2 },
        { role: "assistant", minute: 5, text: "a2" },
      ]);
      const data = createChatData(getDb());

      expect(
        await data.findReply({ conversationId, clientMessageId: u1 }),
      ).toMatchObject({ text: "a1", unsourced: false });
      expect(
        await data.findReply({ conversationId, clientMessageId: u2 }),
      ).toMatchObject({ text: "a2" });
    },
    TIMEOUT,
  );

  it(
    "returns none when the next user message comes before any reply",
    async () => {
      const u1 = randomUUID();
      const conversationId = await conversationWith([
        { role: "user", minute: 1, clientMessageId: u1 },
        { role: "user", minute: 2, clientMessageId: randomUUID() },
        { role: "assistant", minute: 3, text: "a2" },
      ]);
      expect(
        await createChatData(getDb()).findReply({
          conversationId,
          clientMessageId: u1,
        }),
      ).toBeNull();
    },
    TIMEOUT,
  );

  it(
    "orders rows with the same created_at by id",
    async () => {
      const base = randomUUID().slice(0, -1);
      const low = `${base}0`;
      const high = `${base}f`;
      const base2 = randomUUID().slice(0, -1);
      const after = randomUUID();
      const before = randomUUID();
      // The reply's id sorts after the user message's: it is the reply.
      const replied = await conversationWith([
        { role: "user", minute: 1, clientMessageId: after, id: low },
        { role: "assistant", minute: 1, id: high, text: "same instant" },
      ]);
      // The assistant's id sorts before the user message's: it is earlier.
      const unreplied = await conversationWith([
        {
          role: "user",
          minute: 1,
          clientMessageId: before,
          id: `${base2}f`,
        },
        {
          role: "assistant",
          minute: 1,
          id: `${base2}0`,
        },
      ]);
      const data = createChatData(getDb());

      expect(
        await data.findReply({
          conversationId: replied,
          clientMessageId: after,
        }),
      ).toMatchObject({ id: high, text: "same instant" });
      expect(
        await data.findReply({
          conversationId: unreplied,
          clientMessageId: before,
        }),
      ).toBeNull();
    },
    TIMEOUT,
  );
});

// US-10: every read skips a conversation whose last activity is 1 hour or
// more before `now` (Decision log "US-10 conversation expiry"). The data
// layer is called directly, so no lazy deletion runs; `now` is a tick.
describe("conversation expiry (US-10)", () => {
  const HOUR = 60 * MINUTE;
  const before = (now: Date, ms: number) => new Date(now.getTime() - ms);

  async function sessionIdOf(visitorId: string) {
    const session = await getDb().session.findFirstOrThrow({
      where: { visitorId, role: "customer" },
      select: { id: true },
    });
    return session.id;
  }

  it(
    "findOwnConversation: exactly 1 h old is expired, 1 h - 1 ms is live",
    async () => {
      const emma = await signInAs("a");
      const visitorId = emma.demo_visitor_id;
      const emmaId = await userIdOf("a");
      const now = tick();
      const expired = await createConversation(
        emmaId,
        visitorId,
        before(now, HOUR),
      );
      const live = await createConversation(
        emmaId,
        visitorId,
        before(now, HOUR - 1),
      );
      const data = createChatData(getDb());

      expect(
        await data.findOwnConversation({
          id: expired.id,
          userId: emmaId,
          visitorId,
          now,
        }),
      ).toBeNull();
      expect(
        await data.findOwnConversation({
          id: live.id,
          userId: emmaId,
          visitorId,
          now,
        }),
      ).toEqual({ id: live.id, status: "bot" });
    },
    TIMEOUT,
  );

  it(
    "conversationId null: an expired conversation is neither reused nor revived; a new one is created",
    async () => {
      const emma = await signInAs("a");
      const visitorId = emma.demo_visitor_id;
      const emmaId = await userIdOf("a");
      const now = tick();
      const expired = await createConversation(
        emmaId,
        visitorId,
        before(now, HOUR),
      );
      await getDb().message.create({
        data: {
          conversationId: expired.id,
          clientMessageId: randomUUID(),
          role: "user",
          text: "An old question",
          createdAt: before(now, HOUR),
        },
      });

      const chosen = await createChatData(
        getDb(),
      ).findOrCreateLatestConversation({
        userId: emmaId,
        visitorId,
        sessionId: await sessionIdOf(visitorId),
        now,
      });

      expect(chosen.id).not.toBe(expired.id);
      expect(
        await getDb().conversation.findUniqueOrThrow({
          where: { id: chosen.id },
        }),
      ).toMatchObject({
        userId: emmaId,
        visitorId,
        status: "bot",
        lastActiveAt: now,
      });
      const kept = await getDb().conversation.findUniqueOrThrow({
        where: { id: expired.id },
        include: { messages: true },
      });
      expect(kept.lastActiveAt).toEqual(before(now, HOUR));
      expect(kept.messages.map((message) => message.text)).toEqual([
        "An old question",
      ]);
    },
    TIMEOUT,
  );

  it(
    "conversationId null: a conversation 1 h - 1 ms old is still used",
    async () => {
      const emma = await signInAs("a");
      const visitorId = emma.demo_visitor_id;
      const emmaId = await userIdOf("a");
      const now = tick();
      const live = await createConversation(
        emmaId,
        visitorId,
        before(now, HOUR - 1),
      );

      const chosen = await createChatData(
        getDb(),
      ).findOrCreateLatestConversation({
        userId: emmaId,
        visitorId,
        sessionId: await sessionIdOf(visitorId),
        now,
      });

      expect(chosen).toEqual({ id: live.id, status: "bot" });
      expect(await getDb().conversation.count({ where: { visitorId } })).toBe(
        1,
      );
    },
    TIMEOUT,
  );

  it(
    "a send to an expired conversation id gets the same 404 as a missing one",
    async () => {
      const emma = await signInAs("a");
      // send() runs at a later tick, so the conversation is past the TTL.
      const conversation = await createConversation(
        await userIdOf("a"),
        emma.demo_visitor_id,
        before(tick(), HOUR),
      );

      const result = await send(emma, { conversationId: conversation.id });

      expectNotFound(result);
      expect(await countByClientId(result.clientMessageId)).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "with the real wiring, a chat request deletes another visitor's expired conversation",
    async () => {
      const james = await signInAs("b");
      // send() runs at a later tick, so the conversation is past the TTL.
      const expired = await createConversation(
        await userIdOf("b"),
        james.demo_visitor_id,
        before(tick(), HOUR),
      );
      const emma = await signInAs("a");

      const result = await send(emma);

      expect(result.response.status).toBe(200);
      expect(
        await getDb().conversation.count({ where: { id: expired.id } }),
      ).toBe(0);
      expect(
        await getDb().demoVisitor.count({
          where: { id: james.demo_visitor_id },
        }),
      ).toBe(1);
    },
    TIMEOUT,
  );
});

// ---- US-17a ----------------------------------------------------------------

// Rows of one conversation of Emma, inserted directly at NOW + offset
// minutes, with its handoffs (plan N1, N2, C1-C3). The conversation is live
// for the whole file: its activity is after every tick.
async function handoffHistory(
  rows: Array<
    | {
        role: "user" | "assistant" | "notice" | "operator";
        at: number;
        clientMessageId?: string;
        text?: string;
      }
    | {
        handoff: "open" | "resolved";
        at: number;
        resolvedAt?: number;
      }
  >,
  status: "bot" | "handed_off",
) {
  const emma = await signInAs("a");
  const userId = await userIdOf("a");
  const conversation = await createConversation(
    userId,
    emma.demo_visitor_id,
    new Date(NOW.getTime() + 600 * MINUTE),
  );
  await getDb().conversation.update({
    where: { id: conversation.id },
    data: { status },
  });
  const ids: Record<string, string> = {};
  const atMinute = (m: number) => new Date(NOW.getTime() + m * MINUTE);
  for (const row of rows) {
    if ("handoff" in row) {
      await getDb().supportTicket.create({
        data: {
          userId,
          conversationId: conversation.id,
          visitorId: emma.demo_visitor_id,
          type: "handoff",
          reason: "Complaint",
          category: "other",
          subject: "Complaint",
          summaryEn: "A complaint.",
          originalText: "A complaint.",
          status: row.handoff,
          resolvedAt:
            row.resolvedAt === undefined ? null : atMinute(row.resolvedAt),
          createdAt: atMinute(row.at),
        },
      });
      continue;
    }
    const message = await getDb().message.create({
      data: {
        conversationId: conversation.id,
        clientMessageId: row.clientMessageId ?? null,
        role: row.role,
        text: row.text ?? `${row.role} at ${row.at}`,
        createdAt: atMinute(row.at),
      },
    });
    ids[row.text ?? `${row.role}@${row.at}`] = message.id;
  }
  return { jar: emma, conversationId: conversation.id, ids };
}

describe("findHandoffNotice after a resolve (US-17a AC7)", () => {
  it(
    "N1: a message sent during an earlier handoff does not replay a later handoff's notice",
    async () => {
      const m = randomUUID();
      const { jar, conversationId, ids } = await handoffHistory(
        [
          { role: "user", at: 101, clientMessageId: randomUUID() },
          { handoff: "resolved", at: 101.5, resolvedAt: 105 },
          { role: "notice", at: 102, text: "First notice" },
          { role: "user", at: 103, clientMessageId: m, text: "During H1" },
          { role: "operator", at: 104, clientMessageId: randomUUID() },
          { role: "user", at: 106, clientMessageId: randomUUID() },
          { role: "assistant", at: 107 },
          { role: "user", at: 108, clientMessageId: randomUUID() },
          { handoff: "open", at: 108.5 },
          { role: "notice", at: 109, text: "Second notice" },
        ],
        "handed_off",
      );

      expect(
        await createChatData(getDb()).findHandoffNotice({
          conversationId,
          clientMessageId: m,
        }),
      ).toEqual({ userMessageId: ids["During H1"], notice: null });

      const retry = await send(jar, {
        conversationId,
        clientMessageId: m,
        text: "During H1",
      });
      expect(retry.response.status).toBe(200);
      expect(retry.events).toEqual([
        { type: "done", messageId: ids["During H1"], unsourced: false },
      ]);
      expect(retry.runAgent).not.toHaveBeenCalled();
    },
    TIMEOUT,
  );

  it(
    "N2: a message sent after a resolve, with no reply, still gets the next handoff's notice (two tabs)",
    async () => {
      const m = randomUUID();
      const { conversationId, ids } = await handoffHistory(
        [
          { role: "user", at: 101, clientMessageId: randomUUID() },
          { handoff: "resolved", at: 101.5, resolvedAt: 103 },
          { role: "notice", at: 102, text: "First notice" },
          { role: "user", at: 104, clientMessageId: m, text: "After H1" },
          { role: "user", at: 105, clientMessageId: randomUUID() },
          { handoff: "open", at: 105.5 },
          { role: "notice", at: 106, text: "Second notice" },
        ],
        "handed_off",
      );

      expect(
        await createChatData(getDb()).findHandoffNotice({
          conversationId,
          clientMessageId: m,
        }),
      ).toEqual({ userMessageId: ids["After H1"], notice: "Second notice" });
    },
    TIMEOUT,
  );
});

describe("operator rows and customer client ids (US-17a, plan C1-C3)", () => {
  it(
    "C1: neither the poll nor the page load returns an operator row's client id",
    async () => {
      const operatorClientId = randomUUID();
      const { jar, conversationId } = await handoffHistory(
        [
          { role: "user", at: 101, clientMessageId: randomUUID() },
          { handoff: "open", at: 101.5 },
          { role: "notice", at: 102 },
          {
            role: "operator",
            at: 103,
            clientMessageId: operatorClientId,
            text: "Sam here.",
          },
        ],
        "handed_off",
      );

      const poll = await handleGetConversationMessages(
        request(`/api/conversations/${conversationId}/messages`, jar),
        conversationId,
        { db: getDb(), now: tick() },
      );
      const raw = await poll.text();
      expect(poll.status).toBe(200);
      expect(raw).not.toContain(operatorClientId);
      expect(raw).not.toContain("clientMessageId");

      const page = await loadLatestConversation(getDb(), {
        userId: await userIdOf("a"),
        visitorId: jar.demo_visitor_id,
        now: tick(),
      });
      expect(page?.conversationId).toBe(conversationId);
      const json = JSON.stringify(page);
      expect(json).toContain("Sam here.");
      expect(json).not.toContain(operatorClientId);
      expect(json).not.toContain("clientMessageId");
    },
    TIMEOUT,
  );

  it(
    "C2: findReply and findHandoffNotice match only user rows",
    async () => {
      const operatorClientId = randomUUID();
      const { conversationId } = await handoffHistory(
        [
          { role: "user", at: 101, clientMessageId: randomUUID() },
          { handoff: "open", at: 101.5 },
          { role: "notice", at: 102 },
          { role: "operator", at: 103, clientMessageId: operatorClientId },
          { role: "assistant", at: 104 },
        ],
        "handed_off",
      );
      const data = createChatData(getDb());
      const ids = { conversationId, clientMessageId: operatorClientId };

      expect(await data.findReply(ids)).toBeNull();
      expect(await data.findHandoffNotice(ids)).toBeNull();
    },
    TIMEOUT,
  );

  it(
    "C3: a customer message with an operator row's client id gets 409 and no operator text",
    async () => {
      const operatorClientId = randomUUID();
      const { jar, conversationId } = await handoffHistory(
        [
          { role: "user", at: 101, clientMessageId: randomUUID() },
          { role: "assistant", at: 102 },
          {
            role: "operator",
            at: 103,
            clientMessageId: operatorClientId,
            text: "Operator words.",
          },
        ],
        "bot",
      );

      const result = await send(jar, {
        conversationId,
        clientMessageId: operatorClientId,
      });

      expect(result.response.status).toBe(409);
      expect(JSON.parse(result.raw)).toEqual(PENDING_BODY);
      expect(result.raw).not.toContain("Operator words.");
      expect(result.runAgent).not.toHaveBeenCalled();
    },
    TIMEOUT,
  );
});
