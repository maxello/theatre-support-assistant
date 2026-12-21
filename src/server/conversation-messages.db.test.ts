import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { handleGetConversationMessages } from "./conversation-messages-handlers";
import { PollResponse } from "./conversation-messages-schema";
import { signIn, type PersonaChoice } from "./session";

// US-16b AC1-AC3 (SPEC §5.6, §8.1; Decision log "US-16b details" (6), (8),
// (10); plan P1-P9, answer 11): GET /api/conversations/:id/messages on
// theatre_test seeded from a fixed NOW. Sessions come from the real signIn;
// conversations, messages and support tickets are inserted directly, and a
// resolve is a direct update (no operator API yet). Deleting the visitors
// removes the rest (cascade).

const MINUTE = 60 * 1000;
const NOW = new Date("2027-01-13T12:00:00Z");
const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;
const NO_STORE = "private, no-store";
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);

type Jar = Record<string, string>;

const visitorsSeen = new Set<string>();
let emma: string;
let james: string;

function getRequest(path: string, jar: Jar = {}): NextRequest {
  const cookie = Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  return new NextRequest(`${ORIGIN}${path}`, {
    method: "GET",
    headers: cookie ? { cookie } : {},
  });
}

async function signInAs(persona: PersonaChoice, jar: Jar = {}): Promise<Jar> {
  const next: Jar = { ...jar };
  const response = NextResponse.json({});
  await signIn(getRequest("/api/demo-login", jar), response, persona, {
    db: getDb(),
    now: NOW,
  });
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const eq = pair.indexOf("=");
    next[pair.slice(0, eq).trim()] = pair.slice(eq + 1);
  }
  visitorsSeen.add(next.demo_visitor_id);
  return next;
}

// GET /api/conversations/<id>/messages[?after=<after>] at `now`.
function poll(
  jar: Jar,
  id: string,
  options: { after?: string; now?: Date } = {},
) {
  const query =
    options.after === undefined
      ? ""
      : `?after=${encodeURIComponent(options.after)}`;
  return handleGetConversationMessages(
    getRequest(
      `/api/conversations/${encodeURIComponent(id)}/messages${query}`,
      jar,
    ),
    id,
    { db: getDb(), now: options.now ?? NOW },
  );
}

async function newConversation(
  userId: string,
  visitorId: string,
  options: {
    status?: "bot" | "handed_off" | "closed";
    lastActiveAt?: Date;
  } = {},
) {
  const conversation = await getDb().conversation.create({
    data: {
      userId,
      visitorId,
      status: options.status ?? "handed_off",
      createdAt: at(-30),
      lastActiveAt: options.lastActiveAt ?? at(-1),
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

async function addSupportTicket(
  conversationId: string,
  visitorId: string,
  type: "ticket" | "handoff",
  status: "open" | "in_progress" | "resolved" = "open",
) {
  const ticket = await getDb().supportTicket.create({
    data: {
      userId: emma,
      conversationId,
      visitorId,
      type,
      reason: type === "handoff" ? "Complaint about an usher" : null,
      category: "other",
      subject: "Subject",
      summaryEn: "Summary",
      originalText: "Original",
      status,
      createdAt: at(-20),
    },
    select: { id: true },
  });
  return ticket.id;
}

async function personaId(personaKey: string) {
  const user = await getDb().user.findUniqueOrThrow({
    where: { personaKey },
    select: { id: true },
  });
  return user.id;
}

// Emma signed in with a handed-off conversation of her own.
async function emmaHandedOff() {
  const jar = await signInAs("a");
  const visitor = jar.demo_visitor_id;
  const conversation = await newConversation(emma, visitor);
  const handoff = await addSupportTicket(conversation, visitor, "handoff");
  return { jar, visitor, conversation, handoff };
}

async function okBody(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe(NO_STORE);
  return (await response.json()) as PollResponse;
}

async function shape(response: Response) {
  return {
    status: response.status,
    cacheControl: response.headers.get("cache-control"),
    contentType: response.headers.get("content-type"),
    body: await response.text(),
  };
}

beforeAll(async () => {
  await applySeed(getDb(), NOW);
  emma = await personaId("a");
  james = await personaId("b");
}, TIMEOUT);

afterAll(async () => {
  await getDb().demoVisitor.deleteMany({
    where: { id: { in: [...visitorsSeen] } },
  });
}, TIMEOUT);

describe("GET /api/conversations/:id/messages: session (P1)", () => {
  it(
    "P1: 401 without a customer session, and with only the operator's",
    async () => {
      const { conversation } = await emmaHandedOff();
      const operator = await signInAs("operator");
      const jars: Jar[] = [{}, { sess_operator: operator.sess_operator }];
      for (const jar of jars) {
        const response = await poll(jar, conversation);
        expect(response.status).toBe(401);
        expect(response.headers.get("cache-control")).toBe(NO_STORE);
        expect(await response.json()).toEqual({ error: "Unauthorized" });
      }
    },
    TIMEOUT,
  );
});

describe("GET /api/conversations/:id/messages: not found (P2)", () => {
  it(
    "P2: every case gets the same 404 as a missing conversation",
    async () => {
      const { jar, visitor, conversation } = await emmaHandedOff();
      // The owner's request works, so the 404s below are not a broken setup.
      expect((await poll(jar, conversation)).status).toBe(200);

      const expired = await newConversation(emma, visitor, {
        lastActiveAt: at(-61),
      });
      const otherPersona = await newConversation(james, visitor);
      const otherVisitorJar = await signInAs("a");
      const otherVisitor = await newConversation(
        emma,
        otherVisitorJar.demo_visitor_id,
      );
      const elsewhere = await addMessage(otherVisitor, "operator", "Hi", -2);
      const ownOther = await newConversation(emma, visitor);
      const ownOtherMessage = await addMessage(ownOther, "operator", "Hi", -2);

      const reference = await shape(await poll(jar, randomUUID()));
      expect(reference.status).toBe(404);
      expect(reference.cacheControl).toBe(NO_STORE);
      expect(JSON.parse(reference.body)).toEqual({ error: "Not found" });

      const cases: [string, () => Promise<Response>][] = [
        ["an expired conversation", () => poll(jar, expired)],
        ["another persona's (same visitor)", () => poll(jar, otherPersona)],
        ["another visitor's (same persona)", () => poll(jar, otherVisitor)],
        ["a non-UUID id", () => poll(jar, "not-a-uuid")],
        [
          "after = a message of another visitor's conversation",
          () => poll(jar, conversation, { after: elsewhere }),
        ],
        [
          "after = a message of another own conversation",
          () => poll(jar, conversation, { after: ownOtherMessage }),
        ],
        [
          "after = a missing message id",
          () => poll(jar, conversation, { after: randomUUID() }),
        ],
        ["after = not a UUID", () => poll(jar, conversation, { after: "abc" })],
        ["after = empty", () => poll(jar, conversation, { after: "" })],
      ];
      for (const [name, request] of cases) {
        expect({ name, ...(await shape(await request())) }).toEqual({
          name,
          ...reference,
        });
      }
    },
    TIMEOUT,
  );
});

describe("GET /api/conversations/:id/messages: rows and cursor (P3-P5)", () => {
  it(
    "P3: without after, all operator rows in order; other roles left out",
    async () => {
      const { jar, conversation } = await emmaHandedOff();
      await addMessage(conversation, "user", "I want to complain", -10);
      await addMessage(conversation, "assistant", "I'm sorry.", -9);
      await addMessage(conversation, "notice", "Notice", -8);
      const second = await addMessage(conversation, "operator", "Second", -5);
      const first = await addMessage(conversation, "operator", "First", -6);
      await addMessage(conversation, "user", "Thanks", -4);

      const body = await okBody(await poll(jar, conversation));
      expect(body.messages).toEqual([
        { id: first, text: "First" },
        { id: second, text: "Second" },
      ]);
    },
    TIMEOUT,
  );

  it(
    "P4: after an operator id only later operator rows; after a notice id the operator rows after it",
    async () => {
      const { jar, conversation } = await emmaHandedOff();
      const early = await addMessage(conversation, "operator", "Early", -9);
      const notice = await addMessage(conversation, "notice", "Notice", -8);
      const one = await addMessage(conversation, "operator", "One", -6);
      const user = await addMessage(conversation, "user", "Hm", -5);
      const two = await addMessage(conversation, "operator", "Two", -4);

      expect(
        (await okBody(await poll(jar, conversation, { after: one }))).messages,
      ).toEqual([{ id: two, text: "Two" }]);
      expect(
        (await okBody(await poll(jar, conversation, { after: notice })))
          .messages,
      ).toEqual([
        { id: one, text: "One" },
        { id: two, text: "Two" },
      ]);
      expect(
        (await okBody(await poll(jar, conversation, { after: early })))
          .messages,
      ).toEqual([
        { id: one, text: "One" },
        { id: two, text: "Two" },
      ]);
      expect(
        (await okBody(await poll(jar, conversation, { after: user }))).messages,
      ).toEqual([{ id: two, text: "Two" }]);
      expect(
        (await okBody(await poll(jar, conversation, { after: two }))).messages,
      ).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "P5: rows with the same created_at come in id order, and the cursor splits them",
    async () => {
      const { jar, conversation } = await emmaHandedOff();
      const ids = [randomUUID(), randomUUID(), randomUUID()].sort();
      // Inserted out of order, all at the same instant.
      await addMessage(conversation, "operator", "C", -3, ids[2]);
      await addMessage(conversation, "operator", "A", -3, ids[0]);
      await addMessage(conversation, "operator", "B", -3, ids[1]);

      expect((await okBody(await poll(jar, conversation))).messages).toEqual([
        { id: ids[0], text: "A" },
        { id: ids[1], text: "B" },
        { id: ids[2], text: "C" },
      ]);
      expect(
        (await okBody(await poll(jar, conversation, { after: ids[1] })))
          .messages,
      ).toEqual([{ id: ids[2], text: "C" }]);
    },
    TIMEOUT,
  );
});

describe("GET /api/conversations/:id/messages: status and ticket (P6, P7)", () => {
  it(
    "P6: a handed-off conversation gives the unresolved handoff's id, never a support ticket's",
    async () => {
      const jar = await signInAs("a");
      const visitor = jar.demo_visitor_id;
      const conversation = await newConversation(emma, visitor);
      await addSupportTicket(conversation, visitor, "ticket");
      const handoff = await addSupportTicket(
        conversation,
        visitor,
        "handoff",
        "in_progress",
      );

      const body = await okBody(await poll(jar, conversation));
      expect(body).toEqual({
        status: "handed_off",
        handoffTicketId: handoff,
        messages: [],
      });
    },
    TIMEOUT,
  );

  it(
    "P7: after a resolve the status is bot and the ticket id is null",
    async () => {
      const { jar, conversation, handoff } = await emmaHandedOff();
      const reply = await addMessage(conversation, "operator", "Sorted.", -2);
      expect(
        (await okBody(await poll(jar, conversation))).handoffTicketId,
      ).toBe(handoff);

      await getDb().supportTicket.update({
        where: { id: handoff },
        data: { status: "resolved" },
      });
      await getDb().conversation.update({
        where: { id: conversation },
        data: { status: "bot" },
      });

      expect(await okBody(await poll(jar, conversation))).toEqual({
        status: "bot",
        handoffTicketId: null,
        messages: [{ id: reply, text: "Sorted." }],
      });
    },
    TIMEOUT,
  );
});

describe("GET /api/conversations/:id/messages: side effects and schema (P8, P9)", () => {
  it(
    "P8: a poll keeps last_active_at and the usage counters, starts no cleanup, and slides the session",
    async () => {
      const { jar, visitor, conversation } = await emmaHandedOff();
      const lastActiveAt = at(-1);
      // An expired conversation the lazy cleanup would delete.
      const strangerJar = await signInAs("c");
      const stale = await newConversation(
        await personaId("c"),
        strangerJar.demo_visitor_id,
        { lastActiveAt: at(-120) },
      );
      const counters = () =>
        getDb().usageCounter.findMany({
          orderBy: [{ scope: "asc" }, { key: "asc" }, { windowDate: "asc" }],
        });
      const before = await counters();

      const later = at(5);
      const response = await poll(jar, conversation, { now: later });
      expect(response.status).toBe(200);

      const row = await getDb().conversation.findUniqueOrThrow({
        where: { id: conversation },
        select: { lastActiveAt: true },
      });
      expect(row.lastActiveAt).toEqual(lastActiveAt);
      expect(await counters()).toEqual(before);
      expect(await getDb().conversation.count({ where: { id: stale } })).toBe(
        1,
      );
      const session = await getDb().session.findFirstOrThrow({
        where: { visitorId: visitor, role: "customer" },
        select: { lastActiveAt: true, expiresAt: true },
      });
      expect(session.lastActiveAt).toEqual(later);
      expect(session.expiresAt).toEqual(
        new Date(later.getTime() + 60 * MINUTE),
      );
    },
    TIMEOUT,
  );

  it(
    "P9: the response passes the shared schema, with no-store",
    async () => {
      const { jar, conversation } = await emmaHandedOff();
      await addMessage(conversation, "operator", "Line one\nLine two", -2);
      const body = await okBody(await poll(jar, conversation));
      expect(PollResponse.safeParse(body).success).toBe(true);
      expect(body.messages).toHaveLength(1);
    },
    TIMEOUT,
  );
});
