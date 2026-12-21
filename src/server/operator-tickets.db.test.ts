import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HANDOFF_NOTICE } from "@/agent/tools/handoff";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { handleOperatorReply, handleOperatorStatus } from "./operator-handlers";
import {
  changeStatus,
  listQueue,
  loadTicketView,
  replyToHandoff,
} from "./operator-tickets";
import { signIn, type PersonaChoice } from "./session";

// US-17a AC1, AC3, AC4 (SPEC §3.4, §4, §6.3, §8.1; Decision log "US-17
// scope"; plan Q1-Q5, V1-V4, R1-R6, S1-S7): the operator data layer on
// theatre_test seeded at a fixed NOW. Each test takes its own visitor: an
// operator sign-in (which copies the four seed templates) plus rows inserted
// directly. Cleanup removes every visitor of this file (its conversations,
// messages, tool calls and tickets cascade).

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const NOW = new Date("2027-09-15T12:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;
const SIGN_IN_AT = at(-10 * MINUTE);

const TEMPLATE = {
  refund: "5eed0000-0000-4000-8000-000000000001",
  scarf: "5eed0000-0000-4000-8000-000000000002",
  access: "5eed0000-0000-4000-8000-000000000003",
  noise: "5eed0000-0000-4000-8000-000000000004",
} as const;

type Jar = Record<string, string>;
type UserKey = "a" | "b" | "c" | "filler" | "operator";

const visitorsSeen = new Set<string>();
const userIds = {} as Record<UserKey, string>;
let db: PrismaClient;

beforeAll(async () => {
  db = getDb();
  await applySeed(db, at(-2 * HOUR));
  for (const key of ["a", "b", "c", "filler", "operator"] as const) {
    userIds[key] = (
      await db.user.findUniqueOrThrow({ where: { personaKey: key } })
    ).id;
  }
}, TIMEOUT);

afterAll(async () => {
  await getDb().demoVisitor.deleteMany({
    where: { id: { in: [...visitorsSeen] } },
  });
}, TIMEOUT);

// ---- helpers -------------------------------------------------------------

function request(
  path: string,
  jar: Jar,
  init: { method?: string; body?: string; origin?: string | null } = {},
) {
  const headers = new Headers();
  const cookie = Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  if (cookie) headers.set("cookie", cookie);
  if (init.origin !== null) headers.set("origin", init.origin ?? ORIGIN);
  if (init.body !== undefined) headers.set("content-type", "application/json");
  return new NextRequest(`${ORIGIN}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body,
  });
}

async function login(
  persona: PersonaChoice,
  jar: Jar = {},
  now: Date = SIGN_IN_AT,
): Promise<Jar> {
  const response = NextResponse.json({});
  await signIn(request("/api/demo-login", jar), response, persona, {
    db,
    now,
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

// A fresh browser signed in as the operator: its visitor has the four copies.
async function operatorVisitor() {
  const jar = await login("operator");
  return { jar, visitorId: jar.demo_visitor_id };
}

async function copyOf(visitorId: string, templateId: string) {
  const copy = await db.supportTicket.findFirst({
    where: { visitorId, seedSourceId: templateId },
  });
  expect(copy, `copy of ${templateId}`).not.toBeNull();
  return copy!;
}

async function conversation(
  visitorId: string,
  user: UserKey,
  {
    lastActiveAt = at(-5 * MINUTE),
    status = "bot",
  }: { lastActiveAt?: Date; status?: "bot" | "handed_off" } = {},
) {
  const { id } = await db.conversation.create({
    data: {
      userId: userIds[user],
      visitorId,
      status,
      createdAt: at(-40 * MINUTE),
      lastActiveAt,
    },
  });
  return id;
}

async function ticket({
  user,
  visitorId,
  conversationId,
  type = "ticket",
  status = "open",
  createdAt = at(-30 * MINUTE),
  subject = "A request",
  id,
}: {
  user: UserKey;
  visitorId: string;
  conversationId: string;
  type?: "ticket" | "handoff";
  status?: "open" | "in_progress" | "resolved";
  createdAt?: Date;
  subject?: string;
  id?: string;
}) {
  return db.supportTicket.create({
    data: {
      ...(id ? { id } : {}),
      userId: userIds[user],
      visitorId,
      conversationId,
      type,
      reason: type === "handoff" ? subject : null,
      category: type === "handoff" ? "other" : "lost_property",
      subject,
      summaryEn: `Summary of ${subject}.`,
      originalText: `Original text of ${subject}.`,
      status,
      idempotencyKey: type === "ticket" ? randomUUID() : null,
      createdAt,
    },
  });
}

// A handed-off conversation of `user` with its open handoff.
async function handoff(
  visitorId: string,
  user: UserKey = "a",
  options: {
    lastActiveAt?: Date;
    status?: "open" | "in_progress" | "resolved";
  } = {},
) {
  const resolved = options.status === "resolved";
  const conversationId = await conversation(visitorId, user, {
    lastActiveAt: options.lastActiveAt,
    status: resolved ? "bot" : "handed_off",
  });
  const row = await ticket({
    user,
    visitorId,
    conversationId,
    type: "handoff",
    status: options.status ?? "open",
    subject: "Complaint about an usher",
  });
  return { conversationId, ticketId: row.id };
}

const ticketRow = (id: string) =>
  db.supportTicket.findUnique({ where: { id } });
const conversationRow = (id: string) =>
  db.conversation.findUnique({ where: { id } });
const operatorRows = (conversationId: string) =>
  db.message.findMany({ where: { conversationId, role: "operator" } });

// Every out-of-scope case for the operator of visitor X (§8.1).
async function outOfScope(x: string) {
  const { visitorId: y } = await operatorVisitor();
  const foreign = await handoff(y);
  const foreignCopy = await copyOf(y, TEMPLATE.scarf);
  const expiredCopy = await copyOf(x, TEMPLATE.scarf);
  await db.supportTicket.update({
    where: { id: expiredCopy.id },
    data: { lastActiveAt: at(-HOUR) },
  });
  const expiredConversation = await handoff(x, "a", {
    lastActiveAt: at(-HOUR),
  });
  return [
    ["another visitor's ticket", foreign.ticketId],
    ["another visitor's live seed copy", foreignCopy.id],
    ["a template", TEMPLATE.scarf],
    ["an expired copy", expiredCopy.id],
    ["a ticket whose conversation expired", expiredConversation.ticketId],
    ["a missing id", randomUUID()],
  ] as const;
}

// The rows a mutation must not touch, for comparison before and after.
async function snapshot(ticketIds: readonly string[]) {
  const tickets = await db.supportTicket.findMany({
    where: { id: { in: [...ticketIds] } },
    orderBy: { id: "asc" },
  });
  const conversationIds = tickets.flatMap((t) =>
    t.conversationId ? [t.conversationId] : [],
  );
  return {
    tickets,
    conversations: await db.conversation.findMany({
      where: { id: { in: conversationIds } },
      orderBy: { id: "asc" },
    }),
    messages: await db.message.count({
      where: { conversationId: { in: conversationIds } },
    }),
  };
}

const SECRET_KEYS = [
  "visitorId",
  "visitor_id",
  "demoVisitorId",
  "demo_visitor_id",
  "idempotencyKey",
  "seedSourceId",
  "conversationId",
  "clientMessageId",
  "isSeed",
  "lastActiveAt",
];

function expectNoSecrets(value: unknown, visitorId: string) {
  const json = JSON.stringify(value);
  for (const key of SECRET_KEYS) expect(json).not.toContain(`"${key}"`);
  expect(json).not.toContain(visitorId);
}

// ---- queue ---------------------------------------------------------------

describe("listQueue (US-17a AC3)", { timeout: TIMEOUT }, () => {
  it("Q1: this visitor's live seed copies and own tickets of every persona, both types", async () => {
    const { visitorId } = await operatorVisitor();
    const copies = await db.supportTicket.findMany({
      where: { visitorId, seedSourceId: { not: null } },
    });
    expect(copies).toHaveLength(4);
    const own = [
      (await handoff(visitorId, "a")).ticketId,
      (
        await ticket({
          user: "b",
          visitorId,
          conversationId: await conversation(visitorId, "b"),
        })
      ).id,
      (
        await ticket({
          user: "c",
          visitorId,
          conversationId: await conversation(visitorId, "c"),
          status: "in_progress",
        })
      ).id,
    ];

    const queue = await listQueue(db, { visitorId, now: NOW });

    expect(queue.map((item) => item.id).sort()).toEqual(
      [...copies.map((c) => c.id), ...own].sort(),
    );
    expect(new Set(queue.map((item) => item.type))).toEqual(
      new Set(["ticket", "handoff"]),
    );
  });

  it("Q2: nothing of another visitor, no template, no expired copy, no ticket of an expired conversation", async () => {
    const { visitorId } = await operatorVisitor();
    const { visitorId: other } = await operatorVisitor();
    const foreign = await handoff(other);
    const foreignCopy = await copyOf(other, TEMPLATE.scarf);
    const expiredCopy = await copyOf(visitorId, TEMPLATE.scarf);
    await db.supportTicket.update({
      where: { id: expiredCopy.id },
      data: { lastActiveAt: at(-HOUR) },
    });
    const expired = await handoff(visitorId, "a", { lastActiveAt: at(-HOUR) });
    const justLive = await handoff(visitorId, "b", {
      lastActiveAt: at(-HOUR + 1),
    });

    const ids = (await listQueue(db, { visitorId, now: NOW })).map(
      (item) => item.id,
    );

    expect(ids).not.toContain(foreign.ticketId);
    expect(ids).not.toContain(foreignCopy.id);
    for (const template of Object.values(TEMPLATE)) {
      expect(ids).not.toContain(template);
    }
    expect(ids).not.toContain(expiredCopy.id);
    expect(ids).not.toContain(expired.ticketId);
    expect(ids).toContain(justLive.ticketId);
    expect(ids).toHaveLength(3 + 1);
  });

  it("Q3: filters by status, by type and by both", async () => {
    const { visitorId } = await operatorVisitor();
    const open = await handoff(visitorId, "a");
    const inProgress = await handoff(visitorId, "b", { status: "in_progress" });
    const all = await listQueue(db, { visitorId, now: NOW });

    const byStatus = await listQueue(db, {
      visitorId,
      now: NOW,
      status: "open",
    });
    expect(byStatus.length).toBeGreaterThan(0);
    expect(byStatus.every((item) => item.status === "open")).toBe(true);
    expect(byStatus.map((item) => item.id).sort()).toEqual(
      all
        .filter((item) => item.status === "open")
        .map((item) => item.id)
        .sort(),
    );

    const byType = await listQueue(db, {
      visitorId,
      now: NOW,
      type: "handoff",
    });
    expect(byType.map((item) => item.id).sort()).toEqual(
      [open.ticketId, inProgress.ticketId].sort(),
    );

    const both = await listQueue(db, {
      visitorId,
      now: NOW,
      status: "in_progress",
      type: "handoff",
    });
    expect(both.map((item) => item.id)).toEqual([inProgress.ticketId]);
  });

  it("Q4: open, then in_progress, then resolved; newest first; ties by id descending", async () => {
    const { visitorId } = await operatorVisitor();
    const conversationId = await conversation(visitorId, "c");
    const same = at(-20 * MINUTE);
    const tieLow = await ticket({
      user: "c",
      visitorId,
      conversationId,
      createdAt: same,
      id: "0193a0b2-0000-7000-8000-00000000a001",
    });
    const tieHigh = await ticket({
      user: "c",
      visitorId,
      conversationId,
      createdAt: same,
      id: "0193a0b2-0000-7000-8000-00000000a002",
    });
    const newest = await ticket({
      user: "c",
      visitorId,
      conversationId,
      createdAt: at(-MINUTE),
    });

    const queue = await listQueue(db, { visitorId, now: NOW });

    const rank = { open: 0, in_progress: 1, resolved: 2 } as const;
    const sorted = [...queue].sort(
      (p, q) =>
        rank[p.status] - rank[q.status] ||
        q.createdAt.getTime() - p.createdAt.getTime() ||
        (q.id < p.id ? -1 : q.id > p.id ? 1 : 0),
    );
    expect(queue.map((item) => item.id)).toEqual(sorted.map((item) => item.id));
    expect(queue.map((item) => item.status)).toEqual([
      "open",
      "open",
      "open",
      "open",
      "open",
      "in_progress",
      "resolved",
    ]);
    const openIds = queue.map((item) => item.id);
    expect(openIds.indexOf(newest.id)).toBeLessThan(
      openIds.indexOf(tieHigh.id),
    );
    expect(openIds.indexOf(tieHigh.id)).toBe(openIds.indexOf(tieLow.id) - 1);
  });

  it("Q5: an item has exactly the queue fields, with names from users", async () => {
    const { visitorId } = await operatorVisitor();
    const queue = await listQueue(db, { visitorId, now: NOW });
    for (const item of queue) {
      expect(Object.keys(item).sort()).toEqual([
        "category",
        "createdAt",
        "customerName",
        "id",
        "operatorName",
        "status",
        "subject",
        "type",
      ]);
    }
    const access = await copyOf(visitorId, TEMPLATE.access);
    expect(queue.find((item) => item.id === access.id)).toEqual({
      id: access.id,
      type: "ticket",
      status: "in_progress",
      category: "accessibility",
      subject: access.subject,
      customerName: "Box Office Customer",
      operatorName: "Sam Reed",
      createdAt: access.createdAt,
    });
  });
});

// ---- ticket view ---------------------------------------------------------

describe("loadTicketView (US-17a AC3)", { timeout: TIMEOUT }, () => {
  it("V1: a handoff with a live conversation: ticket fields, every role in order, citations, unsourced and tool calls", async () => {
    const { visitorId } = await operatorVisitor();
    const { conversationId, ticketId } = await handoff(visitorId, "a");
    const citation = {
      chunkId: "returns-1",
      sectionPath: "Tickets > Returns",
      quote: "Tickets can be returned up to 48 hours before the performance.",
    };
    const user = await db.message.create({
      data: {
        conversationId,
        clientMessageId: randomUUID(),
        role: "user",
        text: "The usher was rude.",
        createdAt: at(-20 * MINUTE),
      },
    });
    const assistant = await db.message.create({
      data: {
        conversationId,
        role: "assistant",
        text: "I'm sorry to hear that.",
        citations: [citation],
        createdAt: at(-19 * MINUTE),
      },
    });
    await db.toolCall.create({
      data: {
        messageId: assistant.id,
        tool: "search_faq",
        input: { query: "staff conduct" },
        result: { hits: [] },
        isError: false,
        startedAt: at(-19 * MINUTE - 500),
        durationMs: 12,
      },
    });
    const notice = await db.message.create({
      data: {
        conversationId,
        role: "notice",
        text: HANDOFF_NOTICE,
        createdAt: at(-18 * MINUTE),
      },
    });
    await db.toolCall.create({
      data: {
        messageId: notice.id,
        tool: "handoff_to_human",
        input: { reason: "Complaint about an usher" },
        result: Prisma.DbNull,
        isError: true,
        startedAt: at(-18 * MINUTE - 100),
        durationMs: 3,
      },
    });
    const operator = await db.message.create({
      data: {
        conversationId,
        clientMessageId: randomUUID(),
        role: "operator",
        text: "Sam here.",
        createdAt: at(-17 * MINUTE),
      },
    });
    const unsourced = await db.message.create({
      data: {
        conversationId,
        role: "assistant",
        text: "An unsourced reply.",
        unsourced: true,
        createdAt: at(-16 * MINUTE),
      },
    });
    const row = (await ticketRow(ticketId))!;

    const view = await loadTicketView(db, { ticketId, visitorId, now: NOW });

    const message = (
      m: { id: string; role: string; text: string; createdAt: Date },
      extra: object = {},
    ) => ({
      id: m.id,
      role: m.role,
      text: m.text,
      createdAt: m.createdAt,
      citations: [],
      unsourced: false,
      toolCalls: [],
      ...extra,
    });
    expect(view).toEqual({
      ticket: {
        id: ticketId,
        type: "handoff",
        status: "open",
        category: "other",
        subject: "Complaint about an usher",
        reason: "Complaint about an usher",
        summaryEn: row.summaryEn,
        originalText: row.originalText,
        createdAt: row.createdAt,
        customerName: "Emma Carter",
        operatorName: null,
        resolvedAt: null,
      },
      conversation: {
        status: "handed_off",
        messages: [
          message(user),
          message(assistant, {
            citations: [citation],
            toolCalls: [
              {
                tool: "search_faq",
                input: { query: "staff conduct" },
                result: { hits: [] },
                isError: false,
                startedAt: at(-19 * MINUTE - 500),
                durationMs: 12,
              },
            ],
          }),
          message(notice, {
            toolCalls: [
              {
                tool: "handoff_to_human",
                input: { reason: "Complaint about an usher" },
                result: null,
                isError: true,
                startedAt: at(-18 * MINUTE - 100),
                durationMs: 3,
              },
            ],
          }),
          message(operator),
          message(unsourced, { unsourced: true }),
        ],
      },
    });
  });

  it("V2: a seed copy has no conversation; names come from the users", async () => {
    const { visitorId } = await operatorVisitor();
    // The resolved sample's copy is resolved 26 h before the sign-in.
    const resolvedCopyAt = new Date(SIGN_IN_AT.getTime() - 26 * HOUR);
    const cases = [
      [TEMPLATE.refund, "James Whitaker", null, null],
      [TEMPLATE.scarf, "Box Office Customer", null, null],
      [TEMPLATE.access, "Box Office Customer", "Sam Reed", null],
      [TEMPLATE.noise, "Box Office Customer", "Sam Reed", resolvedCopyAt],
    ] as const;
    for (const [template, customerName, operatorName, resolvedAt] of cases) {
      const copy = await copyOf(visitorId, template);
      const view = await loadTicketView(db, {
        ticketId: copy.id,
        visitorId,
        now: NOW,
      });
      expect(view).toEqual({
        ticket: {
          id: copy.id,
          type: "ticket",
          status: copy.status,
          category: copy.category,
          subject: copy.subject,
          reason: null,
          summaryEn: copy.summaryEn,
          originalText: copy.originalText,
          createdAt: copy.createdAt,
          customerName,
          operatorName,
          resolvedAt,
        },
        conversation: null,
      });
    }
  });

  it("V3: every out-of-scope ticket reads as missing", async () => {
    const { visitorId } = await operatorVisitor();
    for (const [label, ticketId] of await outOfScope(visitorId)) {
      expect(
        await loadTicketView(db, { ticketId, visitorId, now: NOW }),
        label,
      ).toBeNull();
    }
  });

  it("V4: the queue and the views carry no visitor, key, seed or session data", async () => {
    const { visitorId } = await operatorVisitor();
    const { conversationId, ticketId } = await handoff(visitorId, "a");
    await db.message.create({
      data: {
        conversationId,
        clientMessageId: randomUUID(),
        role: "user",
        text: "Hello",
        createdAt: at(-20 * MINUTE),
      },
    });
    await ticket({ user: "a", visitorId, conversationId });

    const queue = await listQueue(db, { visitorId, now: NOW });
    expect(queue.length).toBeGreaterThan(0);
    expectNoSecrets(queue, visitorId);
    for (const item of queue) {
      const view = await loadTicketView(db, {
        ticketId: item.id,
        visitorId,
        now: NOW,
      });
      expect(view).not.toBeNull();
      expectNoSecrets(view, visitorId);
    }
    expectNoSecrets(
      await loadTicketView(db, { ticketId, visitorId, now: NOW }),
      visitorId,
    );
  });
});

// ---- reply ---------------------------------------------------------------

// A client whose interactive transactions fail on the first update of a
// ticket or a conversation, i.e. after the message insert (plan R1).
function failingAfterInsert(real: PrismaClient): PrismaClient {
  const failUpdates = <T extends object>(delegate: T): T =>
    new Proxy(delegate, {
      get(target, key) {
        if (key === "update" || key === "updateMany") {
          return () => {
            throw new Error("Injected failure");
          };
        }
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  const wrapTx = (tx: object) =>
    new Proxy(tx, {
      get(target, key) {
        const value = Reflect.get(target, key);
        if (key === "supportTicket" || key === "conversation") {
          return failUpdates(value as object);
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return new Proxy(real, {
    get(target, key) {
      if (key === "$transaction") {
        return (fn: (tx: object) => Promise<unknown>, options?: object) =>
          target.$transaction((tx) => fn(wrapTx(tx)), options);
      }
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

const reply = (
  ticketId: string,
  visitorId: string,
  overrides: {
    text?: string;
    clientMessageId?: string;
    client?: PrismaClient;
  } = {},
) =>
  replyToHandoff(overrides.client ?? db, {
    ticketId,
    visitorId,
    operatorId: userIds.operator,
    clientMessageId: overrides.clientMessageId ?? randomUUID(),
    text: overrides.text ?? "I'm sorry to hear that. I'll look into it.",
    now: NOW,
  });

describe("replyToHandoff (US-17a AC3, AC4)", { timeout: TIMEOUT }, () => {
  it("R1: an open handoff: one operator row, in_progress, operator_id, conversation activity, in one transaction", async () => {
    const { visitorId } = await operatorVisitor();
    const { conversationId, ticketId } = await handoff(visitorId, "a");
    const clientMessageId = randomUUID();

    await expect(
      reply(ticketId, visitorId, {
        clientMessageId,
        client: failingAfterInsert(db),
      }),
    ).rejects.toThrow("Injected failure");
    expect(await operatorRows(conversationId)).toEqual([]);
    expect((await ticketRow(ticketId))!.status).toBe("open");

    const result = await reply(ticketId, visitorId, {
      clientMessageId,
      text: "Sam here.",
    });

    const rows = await operatorRows(conversationId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      role: "operator",
      text: "Sam here.",
      clientMessageId,
      createdAt: NOW,
    });
    expect(result).toEqual({
      kind: "created",
      message: {
        id: rows[0].id,
        role: "operator",
        text: "Sam here.",
        createdAt: NOW,
      },
      ticket: { status: "in_progress", operatorName: "Sam Reed" },
    });
    expect(await ticketRow(ticketId)).toMatchObject({
      status: "in_progress",
      operatorId: userIds.operator,
      resolvedAt: null,
    });
    expect(await conversationRow(conversationId)).toMatchObject({
      status: "handed_off",
      lastActiveAt: NOW,
    });
  });

  it("R2: an in_progress handoff takes a reply and keeps its status", async () => {
    const { visitorId } = await operatorVisitor();
    const { conversationId, ticketId } = await handoff(visitorId, "a", {
      status: "in_progress",
    });

    const result = await reply(ticketId, visitorId);

    expect(result.kind).toBe("created");
    expect(await operatorRows(conversationId)).toHaveLength(1);
    expect(await ticketRow(ticketId)).toMatchObject({
      status: "in_progress",
      operatorId: userIds.operator,
    });
  });

  it("R3: a support ticket and a seed copy cannot take a reply; a resolved handoff is resolved; nothing written", async () => {
    const { visitorId } = await operatorVisitor();
    const supportConversation = await conversation(visitorId, "b");
    const support = await ticket({
      user: "b",
      visitorId,
      conversationId: supportConversation,
    });
    const copy = await copyOf(visitorId, TEMPLATE.scarf);
    const resolved = await handoff(visitorId, "c", { status: "resolved" });
    const before = await snapshot([support.id, copy.id, resolved.ticketId]);

    expect(await reply(support.id, visitorId)).toEqual({
      kind: "conflict",
      code: "reply_not_allowed",
    });
    expect(await reply(copy.id, visitorId)).toEqual({
      kind: "conflict",
      code: "reply_not_allowed",
    });
    expect(await reply(resolved.ticketId, visitorId)).toEqual({
      kind: "conflict",
      code: "ticket_resolved",
    });
    expect(await snapshot([support.id, copy.id, resolved.ticketId])).toEqual(
      before,
    );
  });

  it("R4: the same clientMessageId twice, and twice at once, gives one row; the repeat replays it", async () => {
    const { visitorId } = await operatorVisitor();
    const { conversationId, ticketId } = await handoff(visitorId, "a");
    const clientMessageId = randomUUID();

    const first = await reply(ticketId, visitorId, {
      clientMessageId,
      text: "First text.",
    });
    const repeat = await reply(ticketId, visitorId, {
      clientMessageId,
      text: "Other text.",
    });

    expect(first.kind).toBe("created");
    expect(repeat).toEqual({ ...first, kind: "replayed" });
    expect(await operatorRows(conversationId)).toHaveLength(1);

    const other = await handoff(visitorId, "b");
    const sameId = randomUUID();
    const both = await Promise.all([
      reply(other.ticketId, visitorId, { clientMessageId: sameId }),
      reply(other.ticketId, visitorId, { clientMessageId: sameId }),
    ]);
    expect(both.map((r) => r.kind).sort()).toEqual(["created", "replayed"]);
    expect(await operatorRows(other.conversationId)).toHaveLength(1);
  });

  it("R5: a clientMessageId of a customer message in that conversation is refused; nothing written", async () => {
    const { visitorId } = await operatorVisitor();
    const { conversationId, ticketId } = await handoff(visitorId, "a");
    const clientMessageId = randomUUID();
    await db.message.create({
      data: {
        conversationId,
        clientMessageId,
        role: "user",
        text: "Hello?",
        createdAt: at(-MINUTE),
      },
    });
    const before = await snapshot([ticketId]);

    expect(await reply(ticketId, visitorId, { clientMessageId })).toEqual({
      kind: "client_id_taken",
    });
    expect(await snapshot([ticketId])).toEqual(before);
  });

  it("R6: every out-of-scope ticket is not found, the handler's 404 is the missing one's, and nothing is written", async () => {
    const { jar, visitorId } = await operatorVisitor();
    const cases = await outOfScope(visitorId);
    const ids = cases.map(([, id]) => id);
    const before = await snapshot(ids);
    const body = JSON.stringify({
      clientMessageId: randomUUID(),
      text: "Hello",
    });
    const bodies: string[] = [];

    for (const [label, ticketId] of cases) {
      expect(await reply(ticketId, visitorId), label).toEqual({
        kind: "not_found",
      });
      const response = await handleOperatorReply(
        request(`/api/operator/tickets/${ticketId}/reply`, jar, {
          method: "POST",
          body,
        }),
        ticketId,
        { db, now: NOW },
      );
      expect(response.status, label).toBe(404);
      bodies.push(await response.text());
    }

    expect(new Set(bodies).size).toBe(1);
    expect(JSON.parse(bodies[0])).toEqual({ error: "Not found" });
    expect(await snapshot(ids)).toEqual(before);
  });

  // US-17a review, security finding 1: every operator reply reaches the
  // model's history, so a conversation takes at most 10.
  it("R7: the 10th reply succeeds, the 11th is 409 reply_limit with no writes, a replay after the cap is 200", async () => {
    const { jar, visitorId } = await operatorVisitor();
    const { conversationId, ticketId } = await handoff(visitorId, "a");
    const ids = Array.from({ length: 10 }, () => randomUUID());

    for (const [index, clientMessageId] of ids.entries()) {
      expect(
        (await reply(ticketId, visitorId, { clientMessageId })).kind,
        `reply ${index + 1}`,
      ).toBe("created");
    }
    expect(await operatorRows(conversationId)).toHaveLength(10);
    const before = await snapshot([ticketId]);

    expect(await reply(ticketId, visitorId)).toEqual({
      kind: "conflict",
      code: "reply_limit",
    });
    const response = await handleOperatorReply(
      request(`/api/operator/tickets/${ticketId}/reply`, jar, {
        method: "POST",
        body: JSON.stringify({
          clientMessageId: randomUUID(),
          text: "One more.",
        }),
      }),
      ticketId,
      { db, now: NOW },
    );
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({
      error: expect.any(String),
      code: "reply_limit",
    });
    expect(await snapshot([ticketId])).toEqual(before);

    expect(
      (await reply(ticketId, visitorId, { clientMessageId: ids[9] })).kind,
    ).toBe("replayed");
    const replay = await handleOperatorReply(
      request(`/api/operator/tickets/${ticketId}/reply`, jar, {
        method: "POST",
        body: JSON.stringify({ clientMessageId: ids[0], text: "Any text." }),
      }),
      ticketId,
      { db, now: NOW },
    );
    expect(replay.status).toBe(200);
    expect(await snapshot([ticketId])).toEqual(before);
  });
});

// ---- status --------------------------------------------------------------

const setStatus = (
  ticketId: string,
  visitorId: string,
  status: "open" | "in_progress" | "resolved",
) =>
  changeStatus(db, {
    ticketId,
    visitorId,
    operatorId: userIds.operator,
    status,
    now: NOW,
  });

describe("changeStatus (US-17a AC3, AC4)", { timeout: TIMEOUT }, () => {
  it("S1: open → in_progress, open → resolved and in_progress → resolved set operator_id; resolved sets resolved_at", async () => {
    const { visitorId } = await operatorVisitor();
    const support = await ticket({
      user: "b",
      visitorId,
      conversationId: await conversation(visitorId, "b"),
    });
    const scarf = await copyOf(visitorId, TEMPLATE.scarf);
    const access = await copyOf(visitorId, TEMPLATE.access);
    await db.supportTicket.update({
      where: { id: access.id },
      data: { operatorId: null },
    });

    expect(await setStatus(support.id, visitorId, "in_progress")).toEqual({
      kind: "changed",
      ticket: {
        status: "in_progress",
        operatorName: "Sam Reed",
        resolvedAt: null,
      },
    });
    expect(await ticketRow(support.id)).toMatchObject({
      status: "in_progress",
      operatorId: userIds.operator,
      resolvedAt: null,
    });

    for (const id of [scarf.id, access.id]) {
      expect(await setStatus(id, visitorId, "resolved")).toEqual({
        kind: "changed",
        ticket: {
          status: "resolved",
          operatorName: "Sam Reed",
          resolvedAt: NOW,
        },
      });
      expect(await ticketRow(id)).toMatchObject({
        status: "resolved",
        operatorId: userIds.operator,
        resolvedAt: NOW,
      });
    }
  });

  it("S2: backward moves and moves out of resolved are invalid; nothing written", async () => {
    const { visitorId } = await operatorVisitor();
    const access = await copyOf(visitorId, TEMPLATE.access);
    const noise = await copyOf(visitorId, TEMPLATE.noise);
    const before = await snapshot([access.id, noise.id]);

    const conflict = { kind: "conflict", code: "invalid_transition" };
    expect(await setStatus(access.id, visitorId, "open")).toEqual(conflict);
    expect(await setStatus(noise.id, visitorId, "in_progress")).toEqual(
      conflict,
    );
    expect(await setStatus(noise.id, visitorId, "open")).toEqual(conflict);
    expect(await snapshot([access.id, noise.id])).toEqual(before);
  });

  it("S3: the same status is a no-op with no writes", async () => {
    const { visitorId } = await operatorVisitor();
    const scarf = await copyOf(visitorId, TEMPLATE.scarf);
    const noise = await copyOf(visitorId, TEMPLATE.noise);
    const conversationId = await conversation(visitorId, "b");
    const support = await ticket({ user: "b", visitorId, conversationId });
    const before = await snapshot([scarf.id, noise.id, support.id]);

    expect(await setStatus(scarf.id, visitorId, "open")).toEqual({
      kind: "unchanged",
      ticket: { status: "open", operatorName: null, resolvedAt: null },
    });
    expect(await setStatus(noise.id, visitorId, "resolved")).toMatchObject({
      kind: "unchanged",
      ticket: { status: "resolved", operatorName: "Sam Reed" },
    });
    expect((await setStatus(support.id, visitorId, "open")).kind).toBe(
      "unchanged",
    );
    expect(await snapshot([scarf.id, noise.id, support.id])).toEqual(before);
  });

  it("S4: resolving a handoff returns its conversation to bot, and a new handoff is then allowed", async () => {
    const { visitorId } = await operatorVisitor();
    const { conversationId, ticketId } = await handoff(visitorId, "a");

    expect((await setStatus(ticketId, visitorId, "resolved")).kind).toBe(
      "changed",
    );

    expect(await conversationRow(conversationId)).toMatchObject({
      status: "bot",
      lastActiveAt: NOW,
    });
    expect(await ticketRow(ticketId)).toMatchObject({
      status: "resolved",
      resolvedAt: NOW,
      operatorId: userIds.operator,
    });
    const next = await ticket({
      user: "a",
      visitorId,
      conversationId,
      type: "handoff",
      subject: "A second complaint",
    });
    expect(next.status).toBe("open");
  });

  it("S5: a status action moves a seed copy's and a live conversation's last_active_at", async () => {
    const { visitorId } = await operatorVisitor();
    const scarf = await copyOf(visitorId, TEMPLATE.scarf);
    expect(scarf.lastActiveAt).toEqual(SIGN_IN_AT);
    const conversationId = await conversation(visitorId, "b");
    const support = await ticket({ user: "b", visitorId, conversationId });

    await setStatus(scarf.id, visitorId, "in_progress");
    await setStatus(support.id, visitorId, "resolved");

    expect((await ticketRow(scarf.id))!.lastActiveAt).toEqual(NOW);
    expect((await ticketRow(support.id))!.lastActiveAt).toBeNull();
    expect((await conversationRow(conversationId))!.lastActiveAt).toEqual(NOW);
  });

  it("S6: resolving a support ticket leaves its conversation's status", async () => {
    const { visitorId } = await operatorVisitor();
    const { conversationId } = await handoff(visitorId, "a");
    const support = await ticket({ user: "a", visitorId, conversationId });

    await setStatus(support.id, visitorId, "resolved");

    expect((await conversationRow(conversationId))!.status).toBe("handed_off");
  });

  it("S7: every out-of-scope ticket is not found, the handler's 404 is the missing one's, and nothing is written", async () => {
    const { jar, visitorId } = await operatorVisitor();
    const cases = await outOfScope(visitorId);
    const ids = cases.map(([, id]) => id);
    const before = await snapshot(ids);
    const bodies: string[] = [];

    for (const [label, ticketId] of cases) {
      expect(await setStatus(ticketId, visitorId, "resolved"), label).toEqual({
        kind: "not_found",
      });
      const response = await handleOperatorStatus(
        request(`/api/operator/tickets/${ticketId}/status`, jar, {
          method: "POST",
          body: JSON.stringify({ status: "resolved" }),
        }),
        ticketId,
        { db, now: NOW },
      );
      expect(response.status, label).toBe(404);
      bodies.push(await response.text());
    }

    expect(new Set(bodies).size).toBe(1);
    expect(JSON.parse(bodies[0])).toEqual({ error: "Not found" });
    expect(await snapshot(ids)).toEqual(before);
  });
});
