import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  handleGetOperatorTicket,
  handleListOperatorTickets,
  handleOperatorReply,
  handleOperatorStatus,
} from "./operator-handlers";
import { signIn, type PersonaChoice } from "./session";

// US-17a AC3, AC8 (SPEC §5.6, §8.1, §8.4; Decision log "US-17 scope"; plan
// H1-H7; PROGRESS stage 1 note "route-level tests with the first operator
// API"): the four operator route handlers with real sessions on
// theatre_test seeded at a fixed NOW.

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const NOW = new Date("2027-10-20T12:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;
const NO_STORE = "private, no-store";
const SCARF = "5eed0000-0000-4000-8000-000000000002";

type Jar = Record<string, string>;

const visitorsSeen = new Set<string>();
let db: PrismaClient;
let emmaId: string;

beforeAll(async () => {
  db = getDb();
  await applySeed(db, at(-2 * HOUR));
  emmaId = (await db.user.findUniqueOrThrow({ where: { personaKey: "a" } })).id;
}, TIMEOUT);

afterAll(async () => {
  await getDb().demoVisitor.deleteMany({
    where: { id: { in: [...visitorsSeen] } },
  });
}, TIMEOUT);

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

async function login(persona: PersonaChoice, jar: Jar = {}): Promise<Jar> {
  const response = NextResponse.json({});
  await signIn(request("/api/demo-login", jar), response, persona, {
    db,
    now: at(-10 * MINUTE),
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

async function copyId(visitorId: string, templateId: string) {
  const copy = await db.supportTicket.findFirst({
    where: { visitorId, seedSourceId: templateId },
  });
  expect(copy, `copy of ${templateId}`).not.toBeNull();
  return copy!.id;
}

// An open handoff of Emma in this visitor's handed-off conversation.
async function openHandoff(visitorId: string) {
  const conversation = await db.conversation.create({
    data: {
      userId: emmaId,
      visitorId,
      status: "handed_off",
      createdAt: at(-30 * MINUTE),
      lastActiveAt: at(-5 * MINUTE),
    },
  });
  const ticket = await db.supportTicket.create({
    data: {
      userId: emmaId,
      visitorId,
      conversationId: conversation.id,
      type: "handoff",
      reason: "Complaint about an usher",
      category: "other",
      subject: "Complaint about an usher",
      summaryEn: "The visitor says an usher was rude.",
      originalText: "An usher was rude to me.",
      status: "open",
      createdAt: at(-20 * MINUTE),
    },
  });
  return ticket.id;
}

const deps = (client: PrismaClient = db) => ({ db: client, now: NOW });

type Call = (
  jar: Jar,
  id: string,
  init?: {
    origin?: string | null;
    body?: string;
    query?: string;
  },
) => Promise<Response>;

const list: Call = (jar, _id, init = {}) =>
  handleListOperatorTickets(
    request(`/api/operator/tickets${init.query ?? ""}`, jar, {
      origin: init.origin,
    }),
    deps(),
  );
const view: Call = (jar, id, init = {}) =>
  handleGetOperatorTicket(
    request(`/api/operator/tickets/${id}`, jar, { origin: init.origin }),
    id,
    deps(),
  );
const replyBody = (text = "Sam here.") =>
  JSON.stringify({ clientMessageId: randomUUID(), text });
const reply: Call = (jar, id, init = {}) =>
  handleOperatorReply(
    request(`/api/operator/tickets/${id}/reply`, jar, {
      method: "POST",
      origin: init.origin,
      body: init.body ?? replyBody(),
    }),
    id,
    deps(),
  );
const status: Call = (jar, id, init = {}) =>
  handleOperatorStatus(
    request(`/api/operator/tickets/${id}/status`, jar, {
      method: "POST",
      origin: init.origin,
      body: init.body ?? JSON.stringify({ status: "in_progress" }),
    }),
    id,
    deps(),
  );

const ROUTES = [
  ["GET /api/operator/tickets", list],
  ["GET /api/operator/tickets/:id", view],
  ["POST /api/operator/tickets/:id/reply", reply],
  ["POST /api/operator/tickets/:id/status", status],
] as const;
const MUTATIONS = [
  ["reply", reply],
  ["status", status],
] as const;

async function expectResponse(
  response: Response,
  code: number,
  body?: unknown,
) {
  expect(response.status).toBe(code);
  expect(response.headers.get("cache-control")).toBe(NO_STORE);
  if (body !== undefined) expect(await response.json()).toEqual(body);
}

describe("operator routes: sessions (US-17a AC3)", { timeout: TIMEOUT }, () => {
  it.each(ROUTES)(
    "H1: %s gets 401 with no cookie and with only a customer session",
    async (_label, call) => {
      const operator = await login("operator");
      const id = await copyId(operator.demo_visitor_id, SCARF);
      const customer = await login("a");

      await expectResponse(await call({}, id), 401, { error: "Unauthorized" });
      await expectResponse(await call(customer, id), 401, {
        error: "Unauthorized",
      });
      // The customer's browser also signed in as the operator: still only
      // sess_customer is sent here.
      const both = await login("operator", await login("a"));
      const customerOnly = { ...both };
      delete customerOnly.sess_operator;
      await expectResponse(await call(customerOnly, id), 401);
    },
  );

  it.each(MUTATIONS)(
    "H2: %s gets 403 for a missing or foreign Origin, before the session check",
    async (_label, call) => {
      const jar = await login("operator");
      const id = await copyId(jar.demo_visitor_id, SCARF);
      for (const origin of [null, "https://evil.example"]) {
        await expectResponse(await call(jar, id, { origin }), 403, {
          error: "Forbidden",
        });
        await expectResponse(await call({}, id, { origin }), 403);
      }
      expect(
        await db.supportTicket.findUniqueOrThrow({ where: { id } }),
      ).toMatchObject({ status: "open", operatorId: null });
    },
  );
});

describe(
  "operator routes: responses (US-17a AC3)",
  { timeout: TIMEOUT },
  () => {
    it("H3: private, no-store on 200, 201, 400, 404, 409, 413 and 500", async () => {
      const jar = await login("operator");
      const visitorId = jar.demo_visitor_id;
      const scarf = await copyId(visitorId, SCARF);
      const handoff = await openHandoff(visitorId);

      await expectResponse(await list(jar, ""), 200);
      await expectResponse(await view(jar, scarf), 200);
      await expectResponse(await reply(jar, handoff), 201);
      await expectResponse(await status(jar, scarf), 200);
      await expectResponse(await list(jar, "", { query: "?status=foo" }), 400);
      await expectResponse(await view(jar, randomUUID()), 404);
      await expectResponse(await reply(jar, scarf), 409);
      await expectResponse(
        await reply(jar, handoff, {
          body: JSON.stringify({
            clientMessageId: randomUUID(),
            text: "x".repeat(17 * 1024),
          }),
        }),
        413,
      );

      const broken = brokenDb(db, new Error("boom"));
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        for (const response of [
          await handleListOperatorTickets(
            request("/api/operator/tickets", jar),
            deps(broken),
          ),
          await handleGetOperatorTicket(
            request(`/api/operator/tickets/${scarf}`, jar),
            scarf,
            deps(broken),
          ),
          await handleOperatorReply(
            request(`/api/operator/tickets/${handoff}/reply`, jar, {
              method: "POST",
              body: replyBody(),
            }),
            handoff,
            deps(broken),
          ),
          await handleOperatorStatus(
            request(`/api/operator/tickets/${scarf}/status`, jar, {
              method: "POST",
              body: JSON.stringify({ status: "resolved" }),
            }),
            scarf,
            deps(broken),
          ),
        ]) {
          await expectResponse(response, 500, {
            error: "Something went wrong",
          });
        }
      } finally {
        spy.mockRestore();
      }
    });

    it("H4: a malformed id gets the same 404 as a missing one, on every ticket route", async () => {
      const jar = await login("operator");
      for (const call of [view, reply, status]) {
        const missing = await call(jar, randomUUID());
        await expectResponse(missing, 404, { error: "Not found" });
        for (const bad of ["not-a-uuid", "1", "5eed0000-0000-4000-8000"]) {
          await expectResponse(await call(jar, bad), 404, {
            error: "Not found",
          });
        }
      }
    });

    it("H5: invalid bodies and filters get 400; a body over 16 KiB gets 413", async () => {
      const jar = await login("operator");
      const visitorId = jar.demo_visitor_id;
      const handoff = await openHandoff(visitorId);
      const scarf = await copyId(visitorId, SCARF);
      const id = randomUUID();

      for (const body of [
        "{not json",
        JSON.stringify({ text: "Hello" }),
        JSON.stringify({ clientMessageId: "nope", text: "Hello" }),
        JSON.stringify({ clientMessageId: id, text: "   " }),
        JSON.stringify({ clientMessageId: id, text: "x".repeat(1001) }),
        JSON.stringify({ clientMessageId: id, text: "Hello", extra: 1 }),
      ]) {
        await expectResponse(await reply(jar, handoff, { body }), 400);
      }
      await expectResponse(
        await reply(jar, handoff, {
          body: JSON.stringify({ clientMessageId: id, text: "x".repeat(1000) }),
        }),
        201,
      );

      for (const body of [
        "{not json",
        JSON.stringify({}),
        JSON.stringify({ status: "closed" }),
        JSON.stringify({ status: "resolved", extra: 1 }),
      ]) {
        await expectResponse(await status(jar, scarf, { body }), 400);
      }
      await expectResponse(
        await status(jar, scarf, {
          body: JSON.stringify({ status: "x".repeat(17 * 1024) }),
        }),
        413,
      );

      for (const query of [
        "?status=foo",
        "?type=foo",
        "?status=open&status=resolved",
      ]) {
        await expectResponse(await list(jar, "", { query }), 400);
      }
      await expectResponse(
        await list(jar, "", { query: "?status=open&type=handoff" }),
        200,
      );
    });

    it("H6: reply 201, then 200 on a replay; 409 bodies carry a code", async () => {
      const jar = await login("operator");
      const visitorId = jar.demo_visitor_id;
      const handoff = await openHandoff(visitorId);
      const body = replyBody("Sam here.");

      const first = await reply(jar, handoff, { body });
      expect(first.status).toBe(201);
      const created = await first.json();
      expect(created).toEqual({
        message: {
          id: expect.any(String),
          role: "operator",
          text: "Sam here.",
          createdAt: NOW.toISOString(),
        },
        ticket: { status: "in_progress", operatorName: "Sam Reed" },
      });
      const repeat = await reply(jar, handoff, { body });
      await expectResponse(repeat, 200, created);

      const scarf = await copyId(visitorId, SCARF);
      const conflict = async (response: Response, code: string) => {
        expect(response.status).toBe(409);
        expect(response.headers.get("cache-control")).toBe(NO_STORE);
        expect(await response.json()).toEqual({
          error: expect.any(String),
          code,
        });
      };
      await conflict(await reply(jar, scarf), "reply_not_allowed");
      await expectResponse(
        await status(jar, handoff, {
          body: JSON.stringify({ status: "resolved" }),
        }),
        200,
      );
      await conflict(await reply(jar, handoff), "ticket_resolved");
      await conflict(
        await status(jar, handoff, {
          body: JSON.stringify({ status: "in_progress" }),
        }),
        "invalid_transition",
      );
    });

    it("H7: a failure logs no reply text, subject, summary or ticket id", async () => {
      const jar = await login("operator");
      const visitorId = jar.demo_visitor_id;
      const handoff = await openHandoff(visitorId);
      const secret = "Secret reply text about Complaint about an usher";
      const broken = brokenDb(
        db,
        new Error(`${secret} ${handoff} The visitor says an usher was rude.`),
      );
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        await handleOperatorReply(
          request(`/api/operator/tickets/${handoff}/reply`, jar, {
            method: "POST",
            body: replyBody(secret),
          }),
          handoff,
          deps(broken),
        );
        await handleGetOperatorTicket(
          request(`/api/operator/tickets/${handoff}`, jar),
          handoff,
          deps(broken),
        );
        expect(spy).toHaveBeenCalled();
        const logged = JSON.stringify(spy.mock.calls);
        for (const text of [
          secret,
          handoff,
          "Complaint about an usher",
          "The visitor says an usher was rude.",
        ]) {
          expect(logged).not.toContain(text);
        }
      } finally {
        spy.mockRestore();
      }
    });
  },
);

// A client whose sessions work but whose ticket reads and writes throw.
function brokenDb(real: PrismaClient, error: Error): PrismaClient {
  return new Proxy(real, {
    get(target, key) {
      if (
        key === "supportTicket" ||
        key === "message" ||
        key === "$transaction" ||
        key === "$queryRaw" ||
        key === "$executeRaw"
      ) {
        return new Proxy(() => {}, {
          get: () => () => {
            throw error;
          },
          apply: () => {
            throw error;
          },
        });
      }
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
