import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentEventSchema, type AgentEvent } from "@/agent/events";
import { createStubModel } from "@/agent/model/stub";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { createChatDeps, handleChat } from "./chat-handlers";
import { signIn, type PersonaChoice } from "./session";
import { createMySupportTicketsData } from "./support-tickets";

// US-15b AC5, AC8 (SPEC §6.1, §8.1; Decision log "US-15b details"):
// get_my_support_tickets on theatre_test seeded at a fixed NOW: the data
// layer, and the tool through POST /api/chat with the real wiring and a
// scripted stub model. Cleanup removes every visitor of this file.

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date("2027-06-16T12:00:00Z"); // Wednesday, 13:00 BST
const at = (ms: number) => new Date(NOW.getTime() + ms);
const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;
const REFUND = "Refund for a returned ticket";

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

async function createVisitor() {
  const id = randomUUID();
  visitorsSeen.add(id);
  await getDb().demoVisitor.create({
    data: { id, createdAt: NOW, lastActiveAt: NOW },
  });
  return id;
}

const createConversation = async (
  userId: string,
  visitorId: string,
  lastActiveAt: Date = NOW,
) =>
  (
    await getDb().conversation.create({
      data: { userId, visitorId, createdAt: lastActiveAt, lastActiveAt },
    })
  ).id;

interface Ticket {
  subject: string;
  createdAt?: Date;
  status?: "open" | "in_progress" | "resolved";
}

const logTicket = (
  owner: { userId: string; visitorId: string; conversationId: string },
  { subject, createdAt = NOW, status = "open" }: Ticket,
) =>
  getDb().supportTicket.create({
    data: {
      ...owner,
      category: "other",
      subject,
      summaryEn: "Summary.",
      originalText: "Original.",
      idempotencyKey: randomUUID(),
      createdAt,
      status,
    },
  });

async function addCopy(visitorId: string, lastActiveAt: Date = NOW) {
  const template = await getDb().supportTicket.findFirst({
    where: { isSeed: true, userId: jamesId },
  });
  expect(template, "James's template").not.toBeNull();
  await getDb().supportTicket.create({
    data: {
      userId: jamesId,
      visitorId,
      category: template!.category,
      subject: template!.subject,
      summaryEn: template!.summaryEn,
      originalText: template!.originalText,
      seedSourceId: template!.id,
      lastActiveAt,
      createdAt: at(-DAY),
    },
  });
}

const listMine = (
  conversationId: string,
  userId: string,
  { now = NOW, limit = 6 } = {},
) =>
  createMySupportTicketsData(getDb()).listMine({
    conversationId,
    userId,
    now,
    limit,
  });

describe("own support tickets: data layer", { timeout: TIMEOUT }, () => {
  it("M1: all live conversations and the live copy, newest first, every status, only the four fields", async () => {
    const visitorId = await createVisitor();
    const current = await createConversation(jamesId, visitorId);
    const other = await createConversation(jamesId, visitorId, at(-HOUR + 1));
    await addCopy(visitorId);
    const james = { userId: jamesId, visitorId };
    await logTicket(
      { ...james, conversationId: other },
      { subject: "Other", createdAt: at(-30 * MINUTE), status: "resolved" },
    );
    await logTicket(
      { ...james, conversationId: current },
      { subject: "Current", createdAt: at(-MINUTE), status: "in_progress" },
    );

    expect(await listMine(current, jamesId)).toEqual({
      supportTickets: [
        {
          subject: "Current",
          category: "other",
          status: "in_progress",
          createdAt: at(-MINUTE),
        },
        {
          subject: "Other",
          category: "other",
          status: "resolved",
          createdAt: at(-30 * MINUTE),
        },
        {
          subject: REFUND,
          category: "tickets",
          status: "open",
          createdAt: at(-DAY),
        },
      ],
      total: 3,
    });
  });

  it("M2: at most the limit, the newest ones; total counts them all", async () => {
    const visitorId = await createVisitor();
    const conversationId = await createConversation(emmaId, visitorId);
    for (let i = 1; i <= 8; i++) {
      await logTicket(
        { userId: emmaId, visitorId, conversationId },
        { subject: `Request ${i}`, createdAt: at(-i * MINUTE) },
      );
    }
    const mine = await listMine(conversationId, emmaId);
    expect(mine?.supportTickets.map((t) => t.subject)).toEqual(
      [1, 2, 3, 4, 5, 6].map((i) => `Request ${i}`),
    );
    expect(mine?.total).toBe(8);
  });

  it("M3: leaves out another visitor's and another persona's support tickets", async () => {
    const mineVisitor = await createVisitor();
    const otherVisitor = await createVisitor();
    const mine = await createConversation(jamesId, mineVisitor);
    await logTicket(
      { userId: jamesId, visitorId: mineVisitor, conversationId: mine },
      { subject: "Mine" },
    );
    // The same persona in another browser.
    await addCopy(otherVisitor);
    await logTicket(
      {
        userId: jamesId,
        visitorId: otherVisitor,
        conversationId: await createConversation(jamesId, otherVisitor),
      },
      { subject: "Another visitor's" },
    );
    // Another persona in the same browser.
    const emmas = await createConversation(emmaId, mineVisitor);
    await logTicket(
      { userId: emmaId, visitorId: mineVisitor, conversationId: emmas },
      { subject: "Emma's" },
    );

    const subjects = async (conversationId: string, userId: string) =>
      (await listMine(conversationId, userId))?.supportTickets.map(
        (t) => t.subject,
      );
    expect(await subjects(mine, jamesId)).toEqual(["Mine"]);
    expect(await subjects(emmas, emmaId)).toEqual(["Emma's"]);
  });

  it("M4: leaves out expired conversations, expired copies and templates", async () => {
    const visitorId = await createVisitor();
    const current = await createConversation(jamesId, visitorId);
    const expired = await createConversation(jamesId, visitorId, at(-HOUR));
    const james = { userId: jamesId, visitorId };
    await logTicket({ ...james, conversationId: current }, { subject: "Live" });
    await logTicket({ ...james, conversationId: expired }, { subject: "Old" });
    await addCopy(visitorId, at(-HOUR));

    const mine = await listMine(current, jamesId);
    expect(mine?.supportTickets.map((t) => t.subject)).toEqual(["Live"]);
    expect(mine?.total).toBe(1);
  });

  it("M5: another persona's or a missing conversation gives null", async () => {
    const visitorId = await createVisitor();
    const conversationId = await createConversation(emmaId, visitorId);
    expect(await listMine(conversationId, emmaId)).toEqual({
      supportTickets: [],
      total: 0,
    });
    expect(await listMine(conversationId, jamesId)).toBeNull();
    expect(await listMine(randomUUID(), emmaId)).toBeNull();
  });
});

// ---- through POST /api/chat ------------------------------------------------

type Jar = Record<string, string>;

const post = (path: string, jar: Jar, body?: unknown) =>
  new NextRequest(`${ORIGIN}${path}`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      cookie: Object.entries(jar)
        .map(([name, value]) => `${name}=${value}`)
        .join("; "),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function login(jar: Jar, persona: PersonaChoice) {
  const response = NextResponse.json({});
  await signIn(post("/api/demo-login", jar), response, persona, {
    db: getDb(),
    now: NOW,
  });
  for (const { name, value } of response.cookies.getAll()) jar[name] = value;
  visitorsSeen.add(jar.demo_visitor_id);
}

// One turn: the model calls the given tool, then replies.
async function turn(
  jar: Jar,
  name: string,
  now: Date,
  input: Record<string, unknown> = {},
) {
  const model = createStubModel([
    {
      message: {
        content: [{ type: "tool_use", id: "tu_1", name, input }],
        stop_reason: "tool_use",
      },
    },
    {
      message: {
        content: [{ type: "text", text: "Here it is.", citations: null }],
        stop_reason: "end_turn",
      },
    },
  ]);
  const tasks: Promise<void>[] = [];
  const response = await handleChat(
    post("/api/chat", jar, {
      conversationId: null,
      clientMessageId: randomUUID(),
      text: "What about my request?",
    }),
    createChatDeps({
      db: getDb(),
      now,
      model,
      runInBackground: (task) => {
        tasks.push(task);
      },
    }),
  );
  const raw = await response.text();
  await Promise.all(tasks);
  expect(response.status).toBe(200);
  const events: AgentEvent[] = raw
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => AgentEventSchema.parse(JSON.parse(line)));
  const content = model.requests[1].messages.at(-1)?.content as Array<{
    type: string;
    content?: string;
    is_error?: boolean;
  }>;
  const results = content.filter((block) => block.type === "tool_result");
  expect(results).toHaveLength(1);
  return {
    events,
    isError: results[0].is_error ?? false,
    result: results[0].content ?? "",
    conversationId: response.headers.get("x-conversation-id")!,
  };
}

const REFUND_VIEW = {
  subject: REFUND,
  category: "tickets",
  status: "open",
  createdLabel: "Yesterday",
};

describe(
  "get_my_support_tickets through POST /api/chat",
  { timeout: TIMEOUT },
  () => {
    it("H1: James gets his copy and a request logged in the chat; the model sees nothing more and there is no card", async () => {
      const jar: Jar = {};
      await login(jar, "b");

      const first = await turn(jar, "get_my_support_tickets", at(MINUTE));
      expect(first.isError).toBe(false);
      expect(JSON.parse(first.result)).toEqual({
        supportTickets: [REFUND_VIEW],
        moreCount: 0,
      });
      expect(first.events.map((event) => event.type)).toEqual([
        "tool_started",
        "tool_finished",
        "text_delta",
        "done",
      ]);

      await turn(jar, "create_support_ticket", at(2 * MINUTE), {
        subject: "Umbrella in the cloakroom",
        text: "The visitor left an umbrella.",
        category: "lost_property",
      });
      const second = await turn(jar, "get_my_support_tickets", at(3 * MINUTE));
      const expected = {
        supportTickets: [
          {
            subject: "Umbrella in the cloakroom",
            category: "lost_property",
            status: "open",
            createdLabel: "Today",
          },
          REFUND_VIEW,
        ],
        moreCount: 0,
      };
      expect(JSON.parse(second.result)).toEqual(expected);

      // The operator's log stores the same view.
      const calls = await getDb().toolCall.findMany({
        where: {
          tool: "get_my_support_tickets",
          message: { conversationId: second.conversationId },
        },
        orderBy: { message: { createdAt: "asc" } },
      });
      expect(calls.map((call) => call.result)).toEqual([
        { supportTickets: [REFUND_VIEW], moreCount: 0 },
        expected,
      ]);
    });

    it("H2: Emma in the same browser sees none of James's; a parameter is refused", async () => {
      const jar: Jar = {};
      await login(jar, "b");
      const james = await turn(jar, "get_my_support_tickets", at(MINUTE));
      expect(james.isError).toBe(false);
      expect(JSON.parse(james.result)).toEqual({
        supportTickets: [REFUND_VIEW],
        moreCount: 0,
      });

      await login(jar, "a");
      const emma = await turn(jar, "get_my_support_tickets", at(2 * MINUTE));
      expect(emma.isError).toBe(false);
      expect(JSON.parse(emma.result)).toEqual({
        supportTickets: [],
        moreCount: 0,
      });

      const asked = await turn(jar, "get_my_support_tickets", at(3 * MINUTE), {
        userId: jamesId,
      });
      expect(asked.isError).toBe(true);
      expect(asked.result).not.toContain(REFUND);
    });
  },
);
