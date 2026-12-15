import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AgentEventSchema, type AgentEvent } from "@/agent/events";
import { createStubModel } from "@/agent/model/stub";
import type { ChatModel } from "@/agent/model/types";
import { runAgent } from "@/agent/run-agent";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { londonDay } from "@/db/seed/london-time";
import { planSeed } from "@/db/seed/plan";
import {
  createChatDeps,
  handleChat,
  type ChatDeps,
  type RunAgentFn,
} from "./chat-handlers";
import { loadLatestConversation } from "./chat-history";
import { signIn } from "./session";

// US-6a AC4-AC6 (SPEC §5.5, §6.3; Decision log "Playbill cards", "Cards
// stored with messages"; plan D6, A4, A5): POST /api/chat through the real
// wiring with the playbill tools, on theatre_test seeded at a fixed NOW. A
// scripted stub model calls search_events; the cards are streamed after the
// text, stored in messages.cards and replayed on a retry.

const MINUTE = 60 * 1000;
const NOW = new Date("2027-03-26T10:00:00Z"); // Fri 26 Mar, GMT
const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;
const LEAD_IN = "Here is what's on this weekend.";

type Jar = Record<string, string>;

let minute = 0;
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

// Calls search_events for the weekend after NOW, then writes the lead-in.
const searchingModel = (): ChatModel =>
  createStubModel([
    {
      message: {
        content: [
          {
            type: "tool_use",
            id: "tu_1",
            name: "search_events",
            input: { date_from: "2027-03-27", date_to: "2027-03-28" },
          },
        ],
        stop_reason: "tool_use",
      },
    },
    {
      message: {
        content: [{ type: "text", text: LEAD_IN, citations: null }],
        stop_reason: "end_turn",
      },
    },
  ]);

const replyModel = (text: string): ChatModel =>
  createStubModel([
    {
      message: {
        content: [{ type: "text", text, citations: null }],
        stop_reason: "end_turn",
      },
    },
  ]);

async function send(
  jar: Jar,
  options: { clientMessageId?: string; model: ChatModel },
) {
  const tasks: Promise<void>[] = [];
  const spy = vi.fn<RunAgentFn>(runAgent);
  const deps: ChatDeps = {
    ...createChatDeps({
      db: getDb(),
      now: tick(),
      model: options.model,
      runInBackground: (task) => {
        tasks.push(task);
      },
    }),
    runAgent: spy,
  };
  const clientMessageId = options.clientMessageId ?? randomUUID();
  const response = await handleChat(
    request("/api/chat", jar, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: null,
        clientMessageId,
        text: "What's on this weekend?",
      }),
    }),
    deps,
  );
  const raw = await response.text();
  await Promise.all(tasks);
  expect(response.status).toBe(200);
  const events: AgentEvent[] = raw
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => AgentEventSchema.parse(JSON.parse(line)));
  return { events, runAgent: spy, clientMessageId };
}

const cardsOf = (events: AgentEvent[]) =>
  events.filter((event) => event.type === "card");
const doneOf = (events: AgentEvent[]) => {
  const done = events.at(-1);
  expect(done?.type).toBe("done");
  return done as Extract<AgentEvent, { type: "done" }>;
};

// The weekend's seeded event ids, in start order.
let weekendIds: string[] = [];

beforeAll(async () => {
  await applySeed(getDb(), NOW);
  const keys = planSeed(NOW)
    .events.filter((event) => {
      const day = londonDay(event.startsAt);
      return day >= "2027-03-27" && day <= "2027-03-28";
    })
    .map((event) => event.stableKey);
  const rows = await getDb().event.findMany({
    where: { stableKey: { in: keys } },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  weekendIds = rows.map((row) => row.id);
}, TIMEOUT);

afterAll(async () => {
  await getDb().demoVisitor.deleteMany({
    where: { id: { in: [...visitorsSeen] } },
  });
}, TIMEOUT);

describe("cards through POST /api/chat", () => {
  it(
    "streams one event card per found event after the text, and stores them",
    async () => {
      expect(weekendIds.length).toBeGreaterThanOrEqual(2);
      const jar = await signInAsA();

      const { events } = await send(jar, { model: searchingModel() });

      expect(events).toContainEqual({
        type: "tool_finished",
        tool: "search_events",
        status: "ok",
      });
      const cards = cardsOf(events);
      expect(
        cards.map((card) => (card.data as { eventId: string }).eventId),
      ).toEqual(weekendIds);
      for (const card of cards) expect(card.kind).toBe("event");
      // Cards come after the last text and right before done.
      const lastText = events.findLastIndex((e) => e.type === "text_delta");
      expect(events.findIndex((e) => e.type === "card")).toBeGreaterThan(
        lastText,
      );
      expect(events.slice(-cards.length - 1, -1)).toEqual(cards);

      const done = doneOf(events);
      const stored = await getDb().message.findUniqueOrThrow({
        where: { id: done.messageId },
        select: { cards: true, text: true },
      });
      expect(stored.text).toBe(LEAD_IN);
      expect(stored.cards).toEqual(
        cards.map(({ kind, data }) => ({ kind, data })),
      );
    },
    TIMEOUT,
  );

  it(
    "replays the text and the same cards on a retry, without running the turn",
    async () => {
      const jar = await signInAsA();
      const first = await send(jar, { model: searchingModel() });
      expect(cardsOf(first.events).length).toBeGreaterThan(0);

      const retry = await send(jar, {
        clientMessageId: first.clientMessageId,
        model: createStubModel([]),
      });

      expect(retry.runAgent).not.toHaveBeenCalled();
      expect(retry.events).toEqual([
        { type: "text_delta", text: LEAD_IN },
        ...cardsOf(first.events),
        doneOf(first.events),
      ]);
    },
    TIMEOUT,
  );

  it(
    "drops invalid stored cards with one log and still replays the text (plan A4)",
    async () => {
      const jar = await signInAsA();
      const first = await send(jar, { model: searchingModel() });
      expect(cardsOf(first.events).length).toBeGreaterThan(0);
      const done = doneOf(first.events);
      await getDb().message.update({
        where: { id: done.messageId },
        data: { cards: [{ kind: "event", data: { anything: 1 } }] },
      });

      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      try {
        const retry = await send(jar, {
          clientMessageId: first.clientMessageId,
          model: createStubModel([]),
        });

        expect(retry.runAgent).not.toHaveBeenCalled();
        expect(retry.events).toEqual([
          { type: "text_delta", text: LEAD_IN },
          done,
        ]);
        expect(consoleError).toHaveBeenCalledOnce();
        const logged = JSON.stringify(consoleError.mock.calls);
        expect(logged).not.toContain(LEAD_IN);
        expect(logged).not.toContain("anything");
      } finally {
        consoleError.mockRestore();
      }
    },
    TIMEOUT,
  );

  it(
    "stores no cards for a reply without a tool call and replays none",
    async () => {
      const jar = await signInAsA();
      const first = await send(jar, { model: replyModel("Good evening.") });

      const stored = await getDb().message.findUniqueOrThrow({
        where: { id: doneOf(first.events).messageId },
        select: { cards: true },
      });
      expect(stored.cards).toBeNull();

      const retry = await send(jar, {
        clientMessageId: first.clientMessageId,
        model: createStubModel([]),
      });
      expect(cardsOf(retry.events)).toEqual([]);
      expect(retry.events).toEqual([
        { type: "text_delta", text: "Good evening." },
        doneOf(first.events),
      ]);
    },
    TIMEOUT,
  );
});

// US-7a AC5, AC8 (Decision log "US-7 details", "US-7a details"; plan K1,
// K2): get_my_tickets through the real wiring. A scripted stub model calls
// it as persona A; the ticket cards and the seat map are streamed after the
// text, stored, restored by loadLatestConversation, and tool_calls keeps
// only the model view.

const TICKETS_LEAD_IN = "Here are your tickets.";

const ticketsModel = (): ChatModel =>
  createStubModel([
    {
      message: {
        content: [
          { type: "tool_use", id: "tu_1", name: "get_my_tickets", input: {} },
        ],
        stop_reason: "tool_use",
      },
    },
    {
      message: {
        content: [{ type: "text", text: TICKETS_LEAD_IN, citations: null }],
        stop_reason: "end_turn",
      },
    },
  ]);

async function personaAId() {
  const user = await getDb().user.findUniqueOrThrow({
    where: { personaKey: "a" },
    select: { id: true },
  });
  return user.id;
}

describe("ticket cards through POST /api/chat (US-7a)", () => {
  it(
    "K1: streams A's ticket cards and seat map after the text, stores them and restores them",
    async () => {
      const jar = await signInAsA();

      const { events } = await send(jar, { model: ticketsModel() });

      expect(events).toContainEqual({
        type: "tool_finished",
        tool: "get_my_tickets",
        status: "ok",
      });
      const cards = cardsOf(events);
      expect(cards.map((card) => card.kind)).toEqual([
        "ticket",
        "ticket",
        "seat_map",
      ]);
      const lastText = events.findLastIndex((e) => e.type === "text_delta");
      expect(events.findIndex((e) => e.type === "card")).toBeGreaterThan(
        lastText,
      );
      expect(events.slice(-cards.length - 1, -1)).toEqual(cards);

      const done = doneOf(events);
      const stored = await getDb().message.findUniqueOrThrow({
        where: { id: done.messageId },
        select: { cards: true, text: true },
      });
      const expected = cards.map(({ kind, data }) => ({ kind, data }));
      expect(stored.text).toBe(TICKETS_LEAD_IN);
      expect(stored.cards).toEqual(expected);

      const history = await loadLatestConversation(getDb(), {
        userId: await personaAId(),
        visitorId: jar.demo_visitor_id,
        now: NOW,
      });
      expect(history?.messages.at(-1)).toEqual({
        id: done.messageId,
        role: "assistant",
        text: TICKETS_LEAD_IN,
        cards: expected,
      });
    },
    TIMEOUT,
  );

  it(
    "K2: tool_calls stores the model view of get_my_tickets, not the cards' data",
    async () => {
      const jar = await signInAsA();
      const { events } = await send(jar, { model: ticketsModel() });

      const calls = await getDb().toolCall.findMany({
        where: { messageId: doneOf(events).messageId },
        select: { tool: true, result: true, isError: true },
      });
      expect(calls).toHaveLength(1);
      expect(calls[0].tool).toBe("get_my_tickets");
      expect(calls[0].isError).toBe(false);
      const result = calls[0].result as Record<string, unknown>;
      expect(Object.keys(result).sort()).toEqual(["moreCount", "tickets"]);
      expect(result.tickets).toHaveLength(2);
      const json = JSON.stringify(result);
      for (const hidden of ["seats", "layout", "holderName", "Emma Carter"]) {
        expect(json, hidden).not.toContain(hidden);
      }
    },
    TIMEOUT,
  );
});
