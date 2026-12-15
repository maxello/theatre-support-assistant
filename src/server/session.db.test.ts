import { createHash, randomUUID } from "node:crypto";
import { NextRequest, type NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { handleDemoLogin, handleLogout } from "./auth-handlers";
import { createRequestLimits } from "./limits/limits";
import { readSession, type SessionRole } from "./session";

// US-1: demo login, sessions per role, visitor cookie, logout and the Origin
// check (SPEC §3.2, §3.4, §8.3, §8.4), against theatre_test seeded from a
// fixed `now`. The handlers and readSession get the clock injected.
// Cleanup removes every visitor this file created; sessions cascade.

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const NOW = new Date("2027-01-13T12:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);

const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;

type Jar = Record<string, string>;

const visitorsSeen = new Set<string>();

// US-9a: the real login limiter. This file signs in ~32 times on one day
// from one key, so the login limit is raised (limits are covered in
// limits.db.test.ts).
const loginLimits = () =>
  createRequestLimits(getDb(), { DEMO_LOGINS_PER_IP: "1000" });

function request(
  path: string,
  body: unknown,
  options: { jar?: Jar; origin?: string | null; rawBody?: string } = {},
): NextRequest {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  if (origin !== null) headers.origin = origin;
  const jar = options.jar ?? {};
  const cookie = Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  if (cookie) headers.cookie = cookie;
  return new NextRequest(`${ORIGIN}${path}`, {
    method: "POST",
    headers,
    body: options.rawBody ?? JSON.stringify(body),
  });
}

interface SetCookie {
  name: string;
  value: string;
  attributes: string[];
}

function setCookies(response: NextResponse): SetCookie[] {
  return response.headers.getSetCookie().map((line) => {
    const [pair, ...attributes] = line.split(";").map((part) => part.trim());
    const eq = pair.indexOf("=");
    return {
      name: pair.slice(0, eq),
      value: pair.slice(eq + 1),
      attributes,
    };
  });
}

function setCookie(
  response: NextResponse,
  name: string,
): SetCookie | undefined {
  return setCookies(response).find((cookie) => cookie.name === name);
}

const hasAttribute = (cookie: SetCookie, pattern: RegExp) =>
  cookie.attributes.some((attribute) => pattern.test(attribute));

// Applies the response's cookies to the jar, as a browser would.
function applyCookies(jar: Jar, response: NextResponse): void {
  for (const cookie of setCookies(response)) {
    if (cookie.name === "demo_visitor_id") visitorsSeen.add(cookie.value);
    if (hasAttribute(cookie, /^max-age=0$/i) || cookie.value === "") {
      delete jar[cookie.name];
    } else {
      jar[cookie.name] = cookie.value;
    }
  }
}

async function login(
  jar: Jar,
  persona: string,
  now: Date = NOW,
): Promise<NextResponse> {
  const response = await handleDemoLogin(
    request("/api/demo-login", { persona }, { jar }),
    {
      db: getDb(),
      now,
      limits: loginLimits(),
      lazyCleanup: { run: async () => {}, runInBackground: () => {} },
    },
  );
  applyCookies(jar, response);
  expect(response.status, `login as ${persona}`).toBe(200);
  return response;
}

async function logout(
  jar: Jar,
  role: SessionRole,
  now: Date = NOW,
): Promise<NextResponse> {
  const response = await handleLogout(
    request("/api/logout", { role }, { jar }),
    { db: getDb(), now },
  );
  applyCookies(jar, response);
  return response;
}

const sha256 = (token: string) =>
  createHash("sha256").update(token).digest("hex");

function sessionRow(token: string) {
  return getDb().session.findUnique({ where: { tokenHash: sha256(token) } });
}

async function userIdOf(personaKey: string): Promise<string> {
  const user = await getDb().user.findUniqueOrThrow({ where: { personaKey } });
  return user.id;
}

async function totals() {
  const db = getDb();
  return {
    sessions: await db.session.count(),
    visitors: await db.demoVisitor.count(),
  };
}

beforeAll(async () => {
  await applySeed(getDb(), NOW);
}, TIMEOUT);

afterAll(async () => {
  const db = getDb();
  await db.demoVisitor.deleteMany({ where: { id: { in: [...visitorsSeen] } } });
  expect(
    await db.session.count({ where: { visitorId: { in: [...visitorsSeen] } } }),
  ).toBe(0);
}, TIMEOUT);

describe("demo-login picks the user by persona_key", () => {
  it.each([
    ["a", "sess_customer", "customer"],
    ["b", "sess_customer", "customer"],
    ["c", "sess_customer", "customer"],
    ["operator", "sess_operator", "operator"],
  ] as const)(
    "persona %s gets a %s session for that user",
    async (persona, cookieName, role) => {
      const jar: Jar = {};
      const response = await login(jar, persona);
      expect(response.status).toBe(200);
      expect(jar[cookieName]).toBeDefined();
      const row = await sessionRow(jar[cookieName]);
      expect(row).not.toBeNull();
      expect(row!.userId).toBe(await userIdOf(persona));
      expect(row!.role).toBe(role);
      expect(row!.visitorId).toBe(jar.demo_visitor_id);
    },
    TIMEOUT,
  );

  it.each([
    ["the filler user", { persona: "filler" }],
    ["an unknown key", { persona: "d" }],
    ["an upper-case key", { persona: "A" }],
    ["an extra key", { persona: "a", userId: "x" }],
    ["a missing key", {}],
  ])(
    "rejects %s with 400 and writes nothing",
    async (_label, body) => {
      const before = await totals();
      const response = await handleDemoLogin(request("/api/demo-login", body), {
        db: getDb(),
        now: NOW,
        limits: loginLimits(),
        lazyCleanup: { run: async () => {}, runInBackground: () => {} },
      });
      expect(response.status).toBe(400);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(await totals()).toEqual(before);
    },
    TIMEOUT,
  );

  it(
    "rejects malformed JSON with 400",
    async () => {
      const before = await totals();
      const response = await handleDemoLogin(
        request("/api/demo-login", null, { rawBody: "{persona" }),
        {
          db: getDb(),
          now: NOW,
          limits: loginLimits(),
          lazyCleanup: { run: async () => {}, runInBackground: () => {} },
        },
      );
      expect(response.status).toBe(400);
      expect(await totals()).toEqual(before);
    },
    TIMEOUT,
  );
});

describe("session token", () => {
  it(
    "is a random 32-byte base64url token stored only as its SHA-256",
    async () => {
      const first: Jar = {};
      const second: Jar = {};
      await login(first, "a");
      await login(second, "a");
      const token = first.sess_customer;
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(second.sess_customer).not.toBe(token);

      const row = await sessionRow(token);
      expect(row!.tokenHash).toBe(sha256(token));
      expect(await getDb().session.count({ where: { tokenHash: token } })).toBe(
        0,
      );
      expect(Object.values(row!)).not.toContain(token);
    },
    TIMEOUT,
  );
});

describe("cookie attributes", () => {
  it(
    "session cookies are httpOnly, Secure, Lax, Path=/ with no Max-Age",
    async () => {
      const jar: Jar = {};
      const customer = await login(jar, "a");
      const operator = await login(jar, "operator");
      for (const [response, name] of [
        [customer, "sess_customer"],
        [operator, "sess_operator"],
      ] as const) {
        const cookie = setCookie(response, name);
        expect(cookie, name).toBeDefined();
        expect(hasAttribute(cookie!, /^httponly$/i)).toBe(true);
        expect(hasAttribute(cookie!, /^secure$/i)).toBe(true);
        expect(hasAttribute(cookie!, /^samesite=lax$/i)).toBe(true);
        expect(hasAttribute(cookie!, /^path=\/$/i)).toBe(true);
        expect(hasAttribute(cookie!, /^max-age=/i)).toBe(false);
        expect(hasAttribute(cookie!, /^expires=/i)).toBe(false);
      }
    },
    TIMEOUT,
  );

  it(
    "the visitor cookie is httpOnly, Secure, Lax, Path=/, Max-Age 30 days",
    async () => {
      const response = await login({}, "b");
      const cookie = setCookie(response, "demo_visitor_id");
      expect(cookie).toBeDefined();
      expect(cookie!.value).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      expect(hasAttribute(cookie!, /^httponly$/i)).toBe(true);
      expect(hasAttribute(cookie!, /^secure$/i)).toBe(true);
      expect(hasAttribute(cookie!, /^samesite=lax$/i)).toBe(true);
      expect(hasAttribute(cookie!, /^path=\/$/i)).toBe(true);
      expect(hasAttribute(cookie!, /^max-age=2592000$/i)).toBe(true);
    },
    TIMEOUT,
  );
});

describe("visitor", () => {
  it(
    "is created on the first login and reused afterwards",
    async () => {
      const jar: Jar = {};
      await login(jar, "a");
      const visitorId = jar.demo_visitor_id;
      expect(
        await getDb().demoVisitor.findUnique({ where: { id: visitorId } }),
      ).not.toBeNull();

      const before = await totals();
      const later = at(10 * MINUTE);
      const second = await login(jar, "operator", later);
      expect(second.status).toBe(200);
      expect(setCookie(second, "demo_visitor_id")).toBeUndefined();
      expect((await totals()).visitors).toBe(before.visitors);
      expect((await sessionRow(jar.sess_operator))!.visitorId).toBe(visitorId);

      const visitor = await getDb().demoVisitor.findUniqueOrThrow({
        where: { id: visitorId },
      });
      expect(visitor.lastActiveAt).toEqual(later);
    },
    TIMEOUT,
  );

  it.each([
    ["an unknown id", () => randomUUID()],
    ["a malformed id", () => "not-a-uuid"],
  ])(
    "replaces %s with a new visitor",
    async (_label, makeId) => {
      const stale = makeId();
      const jar: Jar = { demo_visitor_id: stale };
      const response = await login(jar, "c");
      expect(response.status).toBe(200);
      const cookie = setCookie(response, "demo_visitor_id");
      expect(cookie).toBeDefined();
      expect(cookie!.value).not.toBe(stale);
      expect(
        await getDb().demoVisitor.findUnique({ where: { id: cookie!.value } }),
      ).not.toBeNull();
      expect((await sessionRow(jar.sess_customer))!.visitorId).toBe(
        cookie!.value,
      );
    },
    TIMEOUT,
  );
});

describe("replace semantics per role", () => {
  it(
    "another persona replaces the customer session; the operator stays",
    async () => {
      const jar: Jar = {};
      await login(jar, "operator");
      const operatorToken = jar.sess_operator;
      const operatorRow = await sessionRow(operatorToken);

      await login(jar, "a");
      const aToken = jar.sess_customer;
      await login(jar, "b");
      const bToken = jar.sess_customer;

      expect(bToken).not.toBe(aToken);
      expect(await sessionRow(aToken)).toBeNull();
      expect((await sessionRow(bToken))!.userId).toBe(await userIdOf("b"));
      expect(jar.sess_operator).toBe(operatorToken);
      expect(await sessionRow(operatorToken)).toEqual(operatorRow);
    },
    TIMEOUT,
  );

  it(
    "a new operator login replaces the operator session; the customer stays",
    async () => {
      const jar: Jar = {};
      await login(jar, "a");
      const customerToken = jar.sess_customer;
      const customerRow = await sessionRow(customerToken);

      await login(jar, "operator");
      const firstOperator = jar.sess_operator;
      const second = await login(jar, "operator");
      expect(setCookie(second, "sess_customer")).toBeUndefined();

      expect(await sessionRow(firstOperator)).toBeNull();
      expect(await sessionRow(jar.sess_operator)).not.toBeNull();
      expect(jar.sess_customer).toBe(customerToken);
      expect(await sessionRow(customerToken)).toEqual(customerRow);
    },
    TIMEOUT,
  );

  it(
    "keeps one customer session per visitor even without the old cookie",
    async () => {
      const jar: Jar = {};
      await login(jar, "a");
      const visitorId = jar.demo_visitor_id;
      const lost = jar.sess_customer;

      // The browser lost sess_customer but kept the visitor cookie.
      const next: Jar = { demo_visitor_id: visitorId };
      await login(next, "b");

      expect(await sessionRow(lost)).toBeNull();
      const rows = await getDb().session.findMany({
        where: { visitorId, role: "customer" },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0].tokenHash).toBe(sha256(next.sess_customer));
    },
    TIMEOUT,
  );
});

describe("customer and operator sessions are independent", () => {
  it(
    "both exist at once, and each token is valid only for its own role",
    async () => {
      const jar: Jar = {};
      await login(jar, "a");
      await login(jar, "operator");
      const db = getDb();

      const customer = await readSession(
        db,
        "customer",
        jar.sess_customer,
        NOW,
      );
      const operator = await readSession(
        db,
        "operator",
        jar.sess_operator,
        NOW,
      );
      expect(customer).toMatchObject({
        role: "customer",
        userId: await userIdOf("a"),
        visitorId: jar.demo_visitor_id,
        displayName: "Emma Carter",
      });
      expect(operator).toMatchObject({
        role: "operator",
        userId: await userIdOf("operator"),
        visitorId: jar.demo_visitor_id,
        displayName: "Sam Reed",
      });

      expect(
        await readSession(db, "customer", jar.sess_operator, NOW),
      ).toBeNull();
      expect(
        await readSession(db, "operator", jar.sess_customer, NOW),
      ).toBeNull();
    },
    TIMEOUT,
  );

  it(
    "a missing or unknown token is no session",
    async () => {
      // Live sessions of both roles exist, so a fallback to "any session"
      // would be caught whatever ran before.
      const jar: Jar = {};
      await login(jar, "a");
      await login(jar, "operator");
      const db = getDb();
      for (const role of ["customer", "operator"] as const) {
        expect(await readSession(db, role, undefined, NOW), role).toBeNull();
        expect(await readSession(db, role, "nope", NOW), role).toBeNull();
      }
    },
    TIMEOUT,
  );
});

describe("expiry: 1 hour of inactivity, sliding", () => {
  it(
    "each read refreshes the session; a session idle for an hour is none",
    async () => {
      const jar: Jar = {};
      await login(jar, "a", NOW);
      const token = jar.sess_customer;
      const db = getDb();

      const created = await sessionRow(token);
      expect(created!.lastActiveAt).toEqual(NOW);
      expect(created!.expiresAt).toEqual(at(HOUR));

      const firstRead = at(59 * MINUTE);
      expect(
        await readSession(db, "customer", token, firstRead),
      ).not.toBeNull();
      const refreshed = await sessionRow(token);
      expect(refreshed!.lastActiveAt).toEqual(firstRead);
      expect(refreshed!.expiresAt).toEqual(at(59 * MINUTE + HOUR));

      // Past the original expiry, but within an hour of the last read.
      const secondRead = at(2 * 59 * MINUTE);
      expect(
        await readSession(db, "customer", token, secondRead),
      ).not.toBeNull();

      // Exactly one hour after the last read.
      const idle = new Date(secondRead.getTime() + HOUR);
      expect(await readSession(db, "customer", token, idle)).toBeNull();
      const expired = await sessionRow(token);
      expect(expired!.lastActiveAt).toEqual(secondRead);
      expect(expired!.expiresAt).toEqual(idle);
    },
    TIMEOUT,
  );
});

describe("logout", () => {
  it(
    "ends only its role's session and clears only its cookie",
    async () => {
      const jar: Jar = {};
      await login(jar, "a");
      await login(jar, "operator");
      const customerToken = jar.sess_customer;
      const operatorToken = jar.sess_operator;
      const visitorId = jar.demo_visitor_id;

      const response = await logout(jar, "customer");
      expect(response.status).toBe(204);
      const cleared = setCookie(response, "sess_customer");
      expect(cleared).toBeDefined();
      expect(hasAttribute(cleared!, /^max-age=0$/i)).toBe(true);
      expect(hasAttribute(cleared!, /^path=\/$/i)).toBe(true);
      expect(setCookie(response, "sess_operator")).toBeUndefined();
      expect(setCookie(response, "demo_visitor_id")).toBeUndefined();

      expect(await sessionRow(customerToken)).toBeNull();
      expect(await sessionRow(operatorToken)).not.toBeNull();
      expect(
        await getDb().demoVisitor.findUnique({ where: { id: visitorId } }),
      ).not.toBeNull();

      const opResponse = await logout(jar, "operator");
      expect(opResponse.status).toBe(204);
      expect(await sessionRow(operatorToken)).toBeNull();
    },
    TIMEOUT,
  );

  it(
    "is idempotent",
    async () => {
      const jar: Jar = {};
      await login(jar, "b");
      const token = jar.sess_customer;
      expect((await logout(jar, "customer")).status).toBe(204);
      // Cookie already cleared.
      expect((await logout(jar, "customer")).status).toBe(204);
      // A stale token for a deleted row.
      expect((await logout({ sess_customer: token }, "customer")).status).toBe(
        204,
      );
      // No session at all.
      expect((await logout({}, "operator")).status).toBe(204);
    },
    TIMEOUT,
  );

  it(
    "does not end another role's session sent under its cookie name",
    async () => {
      const jar: Jar = {};
      await login(jar, "operator");
      const operatorToken = jar.sess_operator;
      const response = await logout(
        { sess_customer: operatorToken },
        "customer",
      );
      expect(response.status).toBe(204);
      expect(await sessionRow(operatorToken)).not.toBeNull();
    },
    TIMEOUT,
  );

  it.each([
    ["an unknown role", { role: "admin" }],
    ["a missing role", {}],
  ])(
    "rejects %s with 400",
    async (_label, body) => {
      const response = await handleLogout(request("/api/logout", body), {
        db: getDb(),
        now: NOW,
      });
      expect(response.status).toBe(400);
    },
    TIMEOUT,
  );
});

describe("Origin check", () => {
  it.each([
    ["missing", null],
    ["foreign", "https://evil.example"],
    ["cross-scheme", "https://localhost:3000"],
    ["cross-port", "http://localhost:3001"],
    ['"null"', "null"],
  ])(
    "demo-login with Origin %s gets 403 and writes nothing",
    async (_label, origin) => {
      const before = await totals();
      const response = await handleDemoLogin(
        request("/api/demo-login", { persona: "a" }, { origin }),
        {
          db: getDb(),
          now: NOW,
          limits: loginLimits(),
          lazyCleanup: { run: async () => {}, runInBackground: () => {} },
        },
      );
      expect(response.status).toBe(403);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(await totals()).toEqual(before);
    },
    TIMEOUT,
  );

  it.each([
    ["missing", null],
    ["foreign", "https://evil.example"],
  ])(
    "logout with Origin %s gets 403 and keeps the session",
    async (_label, origin) => {
      const jar: Jar = {};
      await login(jar, "a");
      const token = jar.sess_customer;
      const response = await handleLogout(
        request("/api/logout", { role: "customer" }, { jar, origin }),
        { db: getDb(), now: NOW },
      );
      expect(response.status).toBe(403);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(await sessionRow(token)).not.toBeNull();
    },
    TIMEOUT,
  );

  it(
    "the 403 comes before body validation",
    async () => {
      const response = await handleDemoLogin(
        request("/api/demo-login", { persona: "filler" }, { origin: null }),
        {
          db: getDb(),
          now: NOW,
          limits: loginLimits(),
          lazyCleanup: { run: async () => {}, runInBackground: () => {} },
        },
      );
      expect(response.status).toBe(403);
    },
    TIMEOUT,
  );
});
