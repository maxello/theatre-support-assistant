import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { planSeed, type UserKey } from "@/db/seed/plan";
import type { PrismaClient } from "@/generated/prisma/client";
import { handleGetMyTicket, handleListMyTickets } from "./my-tickets-handlers";
import { getRequestSession, signIn, type PersonaChoice } from "./session";

// US-2: data isolation for GET /api/me/tickets and GET /api/me/tickets/:id
// (SPEC §5.6, §8.1), against theatre_test seeded from a fixed `now`. The
// handlers get real Requests with session cookies from signIn, and the clock
// is injected. Expected tickets come from the seed plan, ids from the DB.
// The reverse direction (a customer token is no operator session) is also
// covered by readSession in session.db.test.ts ("customer and operator
// sessions are independent").

const HOUR = 60 * 60 * 1000;
const NOW = new Date("2027-01-13T12:00:00Z");
const LATER = new Date(NOW.getTime() + HOUR);

const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;

const NO_STORE = "private, no-store";
const NOT_FOUND = '{"error":"Not found"}';
const UNAUTHORIZED = '{"error":"Unauthorized"}';
const SERVER_ERROR = '{"error":"Something went wrong"}';

const SECTION_ORDER = ["studio", "stalls", "balcony"];

type Jar = Record<string, string>;

interface Ticket {
  id: string;
  status: "valid" | "returned";
  event: {
    id: string;
    title: string;
    startsAt: string;
    genre: string;
    status: "scheduled" | "cancelled";
  };
  hall: { key: string; name: string };
  seat: {
    section: string;
    row: number;
    number: number;
    priceZone: string;
    pricePence: number;
  };
}

const visitorsSeen = new Set<string>();

function getRequest(path: string, jar: Jar = {}): NextRequest {
  const cookie = Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  return new NextRequest(`${ORIGIN}${path}`, {
    method: "GET",
    headers: cookie ? { cookie } : {},
  });
}

// A fresh browser signed in as `persona` at `now`: its cookies.
async function signInAs(persona: PersonaChoice, now: Date = NOW): Promise<Jar> {
  const jar: Jar = {};
  const response = NextResponse.json({});
  await signIn(getRequest("/api/demo-login"), response, persona, {
    db: getDb(),
    now,
  });
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const eq = pair.indexOf("=");
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1);
    jar[name] = value;
    if (name === "demo_visitor_id") visitorsSeen.add(value);
  }
  return jar;
}

const list = (jar: Jar, now: Date = NOW, db: PrismaClient = getDb()) =>
  handleListMyTickets(getRequest("/api/me/tickets", jar), { db, now });

const byId = (
  jar: Jar,
  id: string,
  now: Date = NOW,
  db: PrismaClient = getDb(),
) =>
  handleGetMyTicket(
    getRequest(`/api/me/tickets/${encodeURIComponent(id)}`, jar),
    id,
    { db, now },
  );

// The client with every eventTicket query routed through `onQuery`.
function withTicketQueries(
  onQuery: (method: string, run: () => unknown) => unknown,
): PrismaClient {
  const db = getDb();
  return new Proxy(db, {
    get(target, prop) {
      const value = Reflect.get(target, prop);
      if (prop === "eventTicket") {
        return new Proxy(value, {
          get(delegate, method) {
            const fn = Reflect.get(delegate, method);
            if (typeof fn !== "function") return fn;
            return (...args: unknown[]) =>
              onQuery(String(method), () => fn.apply(delegate, args));
          },
        });
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

// The persona's tickets as the API should return them, built from the seed
// plan for NOW, with ids looked up in the DB; ordered by start time, then
// seat section, row and number, then id (Decision: US-2 step 1, Q5).
async function expectedTickets(userKey: UserKey): Promise<Ticket[]> {
  const plan = planSeed(NOW);
  const db = getDb();
  const tickets: Ticket[] = [];
  for (const planned of plan.tickets.filter((t) => t.userKey === userKey)) {
    const event = plan.events.find(
      (e) => e.stableKey === planned.eventStableKey,
    )!;
    const hall = plan.halls.find((h) => h.key === event.hallKey)!;
    const seat = hall.seats.find(
      (s) =>
        s.section === planned.seat.section &&
        s.row === planned.seat.row &&
        s.number === planned.seat.number,
    )!;
    const row = await db.eventTicket.findFirstOrThrow({
      where: {
        status: planned.status,
        user: { personaKey: userKey },
        event: { stableKey: event.stableKey },
        seat: {
          hall: { key: hall.key },
          section: seat.section,
          row: seat.row,
          number: seat.number,
        },
      },
    });
    tickets.push({
      id: row.id,
      status: planned.status,
      event: {
        id: row.eventId,
        title: event.title,
        startsAt: event.startsAt.toISOString(),
        genre: event.genre,
        status: event.status,
      },
      hall: { key: hall.key, name: hall.name },
      seat: {
        section: seat.section,
        row: seat.row,
        number: seat.number,
        priceZone: seat.priceZone,
        pricePence: seat.price,
      },
    });
  }
  return tickets.sort(
    (x, y) =>
      x.event.startsAt.localeCompare(y.event.startsAt) ||
      SECTION_ORDER.indexOf(x.seat.section) -
        SECTION_ORDER.indexOf(y.seat.section) ||
      x.seat.row - y.seat.row ||
      x.seat.number - y.seat.number ||
      x.id.localeCompare(y.id),
  );
}

async function ticketIdsOf(personaKeys: UserKey[]): Promise<string[]> {
  const rows = await getDb().eventTicket.findMany({
    where: { user: { personaKey: { in: personaKeys } } },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

function expectNoStore(response: NextResponse): void {
  expect(response.headers.get("cache-control")).toBe(NO_STORE);
}

let jarA: Jar;
let ticketsA: Ticket[];
let ticketsB: Ticket[];

beforeAll(async () => {
  await applySeed(getDb(), NOW);
  jarA = await signInAs("a");
  ticketsA = await expectedTickets("a");
  ticketsB = await expectedTickets("b");
  // The seed gives A two tickets and B one; the tests below rely on it.
  expect(ticketsA).toHaveLength(2);
  expect(ticketsB).toHaveLength(1);
}, TIMEOUT);

afterAll(async () => {
  const db = getDb();
  await db.demoVisitor.deleteMany({ where: { id: { in: [...visitorsSeen] } } });
  expect(
    await db.session.count({ where: { visitorId: { in: [...visitorsSeen] } } }),
  ).toBe(0);
}, TIMEOUT);

describe("GET /api/me/tickets", () => {
  it(
    "returns A's tickets from the seed plan, in order, with event, hall and seat",
    async () => {
      const response = await list(jarA);
      expect(response.status).toBe(200);
      expectNoStore(response);
      expect(await response.json()).toEqual({ tickets: ticketsA });
    },
    TIMEOUT,
  );

  it(
    "returns no ticket of B, C or the filler to A",
    async () => {
      const response = await list(jarA);
      expect(response.status).toBe(200);
      expectNoStore(response);
      const { tickets } = (await response.json()) as { tickets: Ticket[] };
      const ids = tickets.map((t) => t.id);

      const own = await ticketIdsOf(["a"]);
      const others = await ticketIdsOf(["b", "c", "filler"]);
      expect(others.length).toBeGreaterThan(0);
      expect([...ids].sort()).toEqual([...own].sort());
      expect(ids.filter((id) => others.includes(id))).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "returns B's returned ticket with status returned",
    async () => {
      const response = await list(await signInAs("b"));
      expect(response.status).toBe(200);
      expectNoStore(response);
      expect(await response.json()).toEqual({ tickets: ticketsB });
      expect(ticketsB[0].status).toBe("returned");
    },
    TIMEOUT,
  );

  it(
    "returns an empty list to C",
    async () => {
      const response = await list(await signInAs("c"));
      expect(response.status).toBe(200);
      expectNoStore(response);
      expect(await response.json()).toEqual({ tickets: [] });
    },
    TIMEOUT,
  );
});

describe("GET /api/me/tickets/:id", () => {
  it(
    "returns A's own ticket",
    async () => {
      for (const ticket of ticketsA) {
        const response = await byId(jarA, ticket.id);
        expect(response.status).toBe(200);
        expectNoStore(response);
        expect(await response.json()).toEqual({ ticket });
      }
    },
    TIMEOUT,
  );

  it(
    "gives the same 404 for B's ticket, an unused UUID and malformed ids",
    async () => {
      const ids = [
        ["B's ticket", ticketsB[0].id],
        ["an unused UUID", randomUUID()],
        ["a malformed id", "not-a-uuid"],
        ["an SQL fragment", "1' OR '1'='1"],
      ];
      for (const [label, id] of ids) {
        const response = await byId(jarA, id);
        expect(
          {
            status: response.status,
            body: await response.text(),
            contentType: response.headers.get("content-type"),
            cacheControl: response.headers.get("cache-control"),
          },
          label,
        ).toEqual({
          status: 404,
          body: NOT_FOUND,
          contentType: "application/json",
          cacheControl: NO_STORE,
        });
      }
    },
    TIMEOUT,
  );

  it(
    "does not query tickets for a malformed id",
    async () => {
      const calls: string[] = [];
      const db = withTicketQueries((method, run) => {
        calls.push(method);
        return run();
      });

      // Control: a well-formed id does reach the ticket query.
      const unused = await byId(jarA, randomUUID(), NOW, db);
      expect(unused.status).toBe(404);
      expect(calls.length).toBeGreaterThan(0);

      calls.length = 0;
      const malformed = await byId(jarA, "not-a-uuid", NOW, db);
      expect(malformed.status).toBe(404);
      expectNoStore(malformed);
      expect(calls).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "checks the session before the id: no session and a malformed id is 401",
    async () => {
      const response = await byId({}, "not-a-uuid");
      expect(response.status).toBe(401);
      expectNoStore(response);
      expect(await response.text()).toBe(UNAUTHORIZED);
    },
    TIMEOUT,
  );
});

describe("both routes need a live customer session", () => {
  const routes = [
    ["the list", (jar: Jar, now: Date) => list(jar, now)],
    // A's own ticket id: a well-formed id, so only the session decides.
    ["one ticket", (jar: Jar, now: Date) => byId(jar, ticketsA[0].id, now)],
  ] as const;

  const sessions: [string, () => Promise<{ jar: Jar; now: Date }>][] = [
    ["no cookie", async () => ({ jar: {}, now: NOW })],
    [
      "only an operator session",
      async () => ({ jar: await signInAs("operator"), now: NOW }),
    ],
    [
      "an operator token sent as sess_customer",
      async () => {
        const operator = await signInAs("operator");
        return { jar: { sess_customer: operator.sess_operator }, now: NOW };
      },
    ],
    [
      "an unknown token",
      async () => ({ jar: { sess_customer: "x".repeat(43) }, now: NOW }),
    ],
    [
      "an expired customer session",
      async () => ({ jar: await signInAs("a", NOW), now: LATER }),
    ],
  ];

  for (const [routeLabel, call] of routes) {
    it.each(sessions)(
      `${routeLabel}: %s gets 401`,
      async (_label, makeSession) => {
        const { jar, now } = await makeSession();
        const response = await call(jar, now);
        expect(response.status).toBe(401);
        expectNoStore(response);
        expect(await response.text()).toBe(UNAUTHORIZED);
      },
      TIMEOUT,
    );
  }
});

describe("errors and logs", () => {
  it(
    "a database failure gives a generic 500 and logs no ids or tokens",
    async () => {
      const ownId = ticketsA[0].id;
      const userId = (
        await getDb().user.findUniqueOrThrow({ where: { personaKey: "a" } })
      ).id;
      // The error message carries the ticket id; it must not be logged.
      const db = withTicketQueries(() => {
        throw Object.assign(new Error(`query failed for ${ownId}`), {
          code: "P2010",
        });
      });
      const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        for (const response of [
          await list(jarA, NOW, db),
          await byId(jarA, ownId, NOW, db),
        ]) {
          expect(response.status).toBe(500);
          expectNoStore(response);
          expect(await response.text()).toBe(SERVER_ERROR);
        }
        expect(errorLog).toHaveBeenCalled();
        const logged = JSON.stringify(errorLog.mock.calls);
        for (const secret of [
          ownId,
          userId,
          jarA.sess_customer,
          jarA.demo_visitor_id,
        ]) {
          expect(logged).not.toContain(secret);
        }
      } finally {
        errorLog.mockRestore();
      }
    },
    TIMEOUT,
  );

  it(
    "nothing is logged for 200, 401 and 404",
    async () => {
      const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const statuses = [
          (await list(jarA)).status,
          (await byId(jarA, ticketsA[0].id)).status,
          (await list({})).status,
          (await byId({}, ticketsA[0].id)).status,
          (await byId(jarA, ticketsB[0].id)).status,
          (await byId(jarA, "not-a-uuid")).status,
        ];
        expect(statuses).toEqual([200, 200, 401, 401, 404, 404]);
        expect(errorLog).not.toHaveBeenCalled();
      } finally {
        errorLog.mockRestore();
      }
    },
    TIMEOUT,
  );
});

describe("getRequestSession", () => {
  it(
    "returns the session for its own role only",
    async () => {
      const jar = await signInAs("a");
      const deps = { db: getDb(), now: NOW };
      const request = () => getRequest("/", jar);
      expect(jar.sess_operator).toBeUndefined();

      expect(await getRequestSession(request(), "operator", deps)).toBeNull();
      const userId = (
        await getDb().user.findUniqueOrThrow({ where: { personaKey: "a" } })
      ).id;
      expect(
        await getRequestSession(request(), "customer", deps),
      ).toMatchObject({
        role: "customer",
        userId,
        visitorId: jar.demo_visitor_id,
      });
    },
    TIMEOUT,
  );
});

// US-8a follow-up (Decision log "Own seat view"): the tool's view and zone
// label never reach the ticket APIs; their bodies stay as they were.
describe("the ticket APIs do not carry seat views", () => {
  it(
    "A-OSV: no view or zone label in the list or one ticket",
    async () => {
      const listed = await list(jarA);
      expect(listed.status).toBe(200);
      const one = await byId(jarA, ticketsA[0].id);
      expect(one.status).toBe(200);
      for (const body of [await listed.text(), await one.text()]) {
        expect(body).not.toMatch(/"view"|viewDescription|zoneLabel/);
        expect(body).not.toContain("close to the stage");
        expect(body).not.toContain("full view of the stage");
      }
    },
    TIMEOUT,
  );
});
