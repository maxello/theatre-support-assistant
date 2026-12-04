import { NextRequest, NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import type { PrismaClient } from "@/generated/prisma/client";
import { handleMe } from "./me-handlers";
import { signIn, type PersonaChoice } from "./session";

// US-5b AC10: GET /api/me (SPEC §3.4, §5.6; Decision log "Chat route
// basics"): the customer persona and operator status of this browser, read
// through the session module, `private, no-store` on every response.

const NOW = new Date("2027-01-13T12:00:00Z");
const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;
const NO_STORE = "private, no-store";

type Jar = Record<string, string>;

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

const me = (jar: Jar, db: PrismaClient = getDb()) =>
  handleMe(getRequest("/api/me", jar), { db, now: NOW });

async function expectMe(response: Response, body: unknown) {
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe(NO_STORE);
  expect(await response.json()).toEqual(body);
}

beforeAll(async () => {
  await applySeed(getDb(), NOW);
}, TIMEOUT);

afterAll(async () => {
  await getDb().demoVisitor.deleteMany({
    where: { id: { in: [...visitorsSeen] } },
  });
}, TIMEOUT);

describe("GET /api/me", () => {
  it(
    "reports no one without sessions",
    async () => {
      await expectMe(await me({}), { customer: null, operator: false });
    },
    TIMEOUT,
  );

  it(
    "reports the customer persona only",
    async () => {
      const jar = await signInAs("a");
      await expectMe(await me(jar), {
        customer: { personaKey: "a", displayName: "Emma Carter" },
        operator: false,
      });
    },
    TIMEOUT,
  );

  it(
    "reports the operator only",
    async () => {
      const jar = await signInAs("operator");
      await expectMe(await me(jar), { customer: null, operator: true });
    },
    TIMEOUT,
  );

  it(
    "reports both in one browser",
    async () => {
      const customer = await signInAs("b");
      const both = await signInAs("operator", customer);
      expect(both.demo_visitor_id).toBe(customer.demo_visitor_id);
      await expectMe(await me(both), {
        customer: { personaKey: "b", displayName: "James Whitaker" },
        operator: true,
      });
    },
    TIMEOUT,
  );

  it(
    "returns 500 with no-store and no session data when the database fails",
    async () => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const jar = await signInAs("a");
      const broken = new Proxy(getDb(), {
        get(target, prop) {
          if (prop === "session") {
            return {
              findUnique: async () => {
                throw Object.assign(new Error("connection lost"), {
                  code: "P1001",
                });
              },
            };
          }
          const value = Reflect.get(target, prop);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });

      const response = await me(jar, broken);

      expect(response.status).toBe(500);
      expect(response.headers.get("cache-control")).toBe(NO_STORE);
      expect(await response.json()).toEqual({ error: "Something went wrong" });
      consoleError.mockRestore();
    },
    TIMEOUT,
  );
});
