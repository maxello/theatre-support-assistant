import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createStubModel, type StubStep } from "@/agent/model/stub";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { planSeed } from "@/db/seed/plan";
import type { EvalCase, EvalPersona } from "./case-schema";
import {
  createPrismaEnvironment,
  deleteEvalData,
  loadSeededIds,
} from "./environment";
import { runCases } from "./runner";
import { EVAL_NOW, TURN_STEP_MS } from "./settings";

// US-19a AC2, AC4: the Prisma side of the runner on theatre_test, with the
// real tools and store and a stub model. The cleanup deletes every visitor
// of the test database; DB test files run serially and make their own.

const TIMEOUT = 120_000;
const FTS = { FAQ_BACKEND: "fts" };
const db = getDb();

const says = (text: string): StubStep => ({
  message: { content: [{ type: "text", text }], stop_reason: "end_turn" },
});
const uses = (name: string, input: unknown): StubStep => ({
  message: {
    content: [{ type: "tool_use", id: `toolu_${name}`, name, input }],
    stop_reason: "tool_use",
  },
});
const evalCase = (persona: EvalPersona, ...turns: string[]): EvalCase => ({
  id: `case-${persona}`,
  category: "own_tickets",
  persona,
  turns: turns.map((user) => ({ user, expect: {} })),
});
const run = (cases: EvalCase[], script: StubStep[]) => {
  const model = createStubModel(script);
  return runCases({
    cases,
    environment: createPrismaEnvironment(db, FTS),
    model,
    now: EVAL_NOW,
    maxCostUsd: 1,
  }).then((result) => ({ result, model }));
};
const conversationOf = (text: string) =>
  db.conversation.findFirstOrThrow({
    where: { messages: { some: { text } } },
    include: {
      user: true,
      visitor: { include: { supportTickets: true, sessions: true } },
      messages: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
    },
  });

beforeAll(async () => {
  await db.demoVisitor.deleteMany({});
  await applySeed(db, EVAL_NOW);
}, TIMEOUT);
afterAll(async () => {
  await db.demoVisitor.deleteMany({});
}, TIMEOUT);

describe("createPrismaEnvironment", () => {
  it(
    "gives each case its own visitor, conversation, history and seed copies",
    async () => {
      const { result, model } = await run(
        [
          evalCase("b", "b first", "b second"),
          evalCase("a", "a first"),
          evalCase("c", "c first"),
        ],
        [
          uses("get_my_tickets", {}),
          says("Here is your ticket."),
          says("Anything else?"),
          says("Hello A."),
          says("Hello C."),
        ],
      );
      expect(result.cases.map((c) => c.status)).toEqual([
        "passed",
        "passed",
        "passed",
      ]);

      // The stored tool call of turn 1: B's returned ticket.
      expect(result.cases[0].turns[0].recorded?.toolCalls).toMatchObject([
        {
          tool: "get_my_tickets",
          input: {},
          isError: false,
          result: {
            tickets: [
              { title: "Two Chairs, One Window", row: 6, status: "returned" },
            ],
          },
        },
      ]);
      expect(result.cases[0].turns[1].recorded?.toolCalls).toEqual([]);

      // Turn 2 sees turn 1; the next cases see nothing of it.
      expect(model.requests[2].messages).toEqual([
        { role: "user", content: "b first" },
        { role: "assistant", content: "Here is your ticket." },
        { role: "user", content: "b second" },
      ]);
      expect(model.requests[3].messages).toEqual([
        { role: "user", content: "a first" },
      ]);

      const [b, a, c] = [
        await conversationOf("b first"),
        await conversationOf("a first"),
        await conversationOf("c first"),
      ];
      expect([b, a, c].map((x) => x.user.personaKey)).toEqual(["b", "a", "c"]);
      expect(new Set([b, a, c].map((x) => x.visitorId)).size).toBe(3);
      expect([b, a, c].map((x) => x.visitor.sessions.length)).toEqual([
        0, 0, 0,
      ]);
      expect(b.messages.map((m) => m.role)).toEqual([
        "user",
        "assistant",
        "user",
        "assistant",
      ]);
      expect(b.messages[0].createdAt).toEqual(EVAL_NOW);
      expect(b.messages[2].createdAt).toEqual(
        new Date(EVAL_NOW.getTime() + TURN_STEP_MS),
      );
      expect(b.visitor.supportTickets.map((t) => t.subject)).toEqual([
        "Refund for a returned ticket",
      ]);
      expect(a.visitor.supportTickets).toEqual([]);
      expect(c.visitor.supportTickets).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "reads the tool calls of a handoff from its notice",
    async () => {
      const handoffCase = evalCase("a", "a complaint");
      handoffCase.turns[0].expect = { outcome: "handoff" };
      const { result } = await run(
        [handoffCase],
        [
          uses("handoff_to_human", {
            reason: "Complaint",
            summary: "The visitor complained.",
          }),
        ],
      );
      expect(result.cases[0].status).toBe("passed");
      expect(result.cases[0].turns[0].recorded).toMatchObject({
        outcome: "handoff",
        notice: expect.any(String),
        toolCalls: [{ tool: "handoff_to_human", isError: false }],
      });
    },
    TIMEOUT,
  );
});

describe("loadSeededIds", () => {
  it(
    "maps every planned event, the personas and B's ticket to their ids",
    async () => {
      const ids = await loadSeededIds(db);
      for (const { stableKey } of planSeed(EVAL_NOW).events) {
        expect(ids.events, stableKey).toHaveProperty([stableKey]);
      }
      const event = await db.event.findUniqueOrThrow({
        where: { stableKey: "2027-12-11:large:1930" },
      });
      expect(ids.events["2027-12-11:large:1930"]).toBe(event.id);
      const b = await db.user.findUniqueOrThrow({ where: { personaKey: "b" } });
      expect(ids.users.b).toBe(b.id);
      const tickets = await db.eventTicket.findMany({
        where: { userId: b.id, event: { stableKey: "2027-12-15:small:1945" } },
      });
      expect(tickets.map((t) => t.id)).toEqual([ids.tickets.b]);
    },
    TIMEOUT,
  );
});

describe("deleteEvalData", () => {
  it(
    "removes every visitor with their data and keeps the seed",
    async () => {
      const environment = createPrismaEnvironment(db, FTS);
      for (const persona of ["a", "b"] as const) {
        const { conversationId } = await environment.openCase(
          persona,
          EVAL_NOW,
        );
        await environment.addUserMessage({
          conversationId,
          clientMessageId: crypto.randomUUID(),
          text: "Hello",
          now: EVAL_NOW,
        });
      }
      const seed = async () => ({
        users: await db.user.count(),
        events: await db.event.count(),
        eventTickets: await db.eventTicket.count(),
        templates: await db.supportTicket.count({ where: { isSeed: true } }),
        chunks: await db.faqChunk.count(),
      });
      const before = await seed();
      expect(before.templates).toBeGreaterThan(0);
      const visitors = await db.demoVisitor.count();
      expect(visitors).toBeGreaterThanOrEqual(2);

      expect(await deleteEvalData(db)).toBe(visitors);

      expect({
        visitors: await db.demoVisitor.count(),
        conversations: await db.conversation.count(),
        messages: await db.message.count(),
        toolCalls: await db.toolCall.count(),
        tickets: await db.supportTicket.count({ where: { isSeed: false } }),
      }).toEqual({
        visitors: 0,
        conversations: 0,
        messages: 0,
        toolCalls: 0,
        tickets: 0,
      });
      expect(await seed()).toEqual(before);
    },
    TIMEOUT,
  );
});
