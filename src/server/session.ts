// The only reader of session cookies and the only source of the current
// session, userId and visitor id (SPEC §3.4). Nothing else reads
// `sess_customer`, `sess_operator` or `demo_visitor_id`.
//
// - One cookie per role, holding a random 32-byte token; only its SHA-256 is
//   stored. No Max-Age: the database decides expiry.
// - Sliding expiry: 1 hour of inactivity; each successful read refreshes it.
// - Signing in replaces the visitor's session of that role (Decision log
//   "One session per visitor and role").
// - The visitor id comes from the session row, never from the cookie.
// - Signing in as persona B or the operator also gives the visitor fresh
//   copies of the seed support tickets (US-15b).

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import type { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db/client";
import type { PrismaClient } from "@/generated/prisma/client";
import { copySeedSupportTickets } from "./seed-copies";

export type SessionRole = "customer" | "operator";
export type PersonaChoice = "a" | "b" | "c" | "operator";

export interface CurrentSession {
  sessionId: string;
  role: SessionRole;
  userId: string;
  visitorId: string;
  displayName: string;
  personaKey: string | null;
}

export interface SessionDeps {
  db: PrismaClient;
  now: Date;
}

const SESSION_COOKIE: Record<SessionRole, string> = {
  customer: "sess_customer",
  operator: "sess_operator",
};
const VISITOR_COOKIE = "demo_visitor_id";

const SESSION_TTL_MS = 60 * 60 * 1000;
const VISITOR_MAX_AGE_S = 30 * 24 * 60 * 60;

const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  path: "/",
} as const;

const PERSONA_ROLE: Record<PersonaChoice, SessionRole> = {
  a: "customer",
  b: "customer",
  c: "customer",
  operator: "operator",
};

// Which seed support tickets a sign-in copies for the visitor (SPEC §3.4).
const SEED_COPIES: Record<PersonaChoice, "none" | "own" | "all"> = {
  a: "none",
  b: "own",
  c: "none",
  operator: "all",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Same tolerance for a Neon cold start as the seed (P2028 seen on `dev`).
const TRANSACTION = { maxWait: 10_000, timeout: 10_000 };

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const expiryFrom = (now: Date) => new Date(now.getTime() + SESSION_TTL_MS);

// The session for `role` behind `token`, or null. An expired session, or a
// token of the other role, is no session. A successful read refreshes it.
export async function readSession(
  db: PrismaClient,
  role: SessionRole,
  token: string | undefined,
  now: Date,
): Promise<CurrentSession | null> {
  if (!token) return null;
  const row = await db.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: { select: { displayName: true, personaKey: true } } },
  });
  if (!row || row.role !== role || row.expiresAt <= now) return null;

  const { count } = await db.session.updateMany({
    where: { id: row.id, expiresAt: { gt: now } },
    data: { lastActiveAt: now, expiresAt: expiryFrom(now) },
  });
  if (count === 0) return null;

  return {
    sessionId: row.id,
    role,
    userId: row.userId,
    visitorId: row.visitorId,
    displayName: row.user.displayName,
    personaKey: row.user.personaKey,
  };
}

// The session of `role` behind this request's cookie for that role, with the
// client and clock injected (route handlers that take SessionDeps).
export async function getRequestSession(
  request: NextRequest,
  role: SessionRole,
  { db, now }: SessionDeps,
): Promise<CurrentSession | null> {
  return readSession(
    db,
    role,
    request.cookies.get(SESSION_COOKIE[role])?.value,
    now,
  );
}

// Creates a session for the seeded user with this persona key and sets its
// cookie (and the visitor cookie for a new visitor) on `response`.
export async function signIn(
  request: NextRequest,
  response: NextResponse,
  persona: PersonaChoice,
  { db, now }: SessionDeps,
): Promise<void> {
  const role = PERSONA_ROLE[persona];
  const user = await db.user.findUnique({ where: { personaKey: persona } });
  if (!user || user.role !== role) {
    throw new Error("No seeded user for this persona key");
  }

  const oldToken = request.cookies.get(SESSION_COOKIE[role])?.value;
  const cookieVisitor = request.cookies.get(VISITOR_COOKIE)?.value;
  const token = randomBytes(32).toString("base64url");

  const { visitorId, isNewVisitor } = await db.$transaction(async (tx) => {
    let known: string | null = null;
    if (cookieVisitor && UUID.test(cookieVisitor)) {
      const { count } = await tx.demoVisitor.updateMany({
        where: { id: cookieVisitor },
        data: { lastActiveAt: now },
      });
      if (count === 1) known = cookieVisitor;
    }
    const visitorId = known ?? randomUUID();
    if (!known) {
      await tx.demoVisitor.create({
        data: { id: visitorId, createdAt: now, lastActiveAt: now },
      });
    }

    await tx.session.deleteMany({
      where: {
        role,
        OR: [
          { visitorId },
          ...(oldToken ? [{ tokenHash: hashToken(oldToken) }] : []),
        ],
      },
    });
    await tx.session.create({
      data: {
        tokenHash: hashToken(token),
        visitorId,
        userId: user.id,
        role,
        createdAt: now,
        lastActiveAt: now,
        expiresAt: expiryFrom(now),
      },
    });
    const copies = SEED_COPIES[persona];
    if (copies !== "none") {
      await copySeedSupportTickets(tx, {
        visitorId,
        ...(copies === "own" ? { userId: user.id } : {}),
        now,
      });
    }
    return { visitorId, isNewVisitor: !known };
  }, TRANSACTION);

  response.cookies.set(SESSION_COOKIE[role], token, COOKIE_OPTIONS);
  if (isNewVisitor) {
    response.cookies.set(VISITOR_COOKIE, visitorId, {
      ...COOKIE_OPTIONS,
      maxAge: VISITOR_MAX_AGE_S,
    });
  }
}

// Ends this role's session (row and cookie). Idempotent; the other role's
// session and the visitor cookie stay.
export async function signOut(
  request: NextRequest,
  response: NextResponse,
  role: SessionRole,
  { db }: SessionDeps,
): Promise<void> {
  const token = request.cookies.get(SESSION_COOKIE[role])?.value;
  if (token) {
    await db.session.deleteMany({
      where: { tokenHash: hashToken(token), role },
    });
  }
  response.cookies.set(SESSION_COOKIE[role], "", {
    ...COOKIE_OPTIONS,
    maxAge: 0,
  });
}

// The current session of `role` for pages and route handlers.
export async function getSession(
  role: SessionRole,
): Promise<CurrentSession | null> {
  const store = await cookies();
  return readSession(
    getDb(),
    role,
    store.get(SESSION_COOKIE[role])?.value,
    new Date(),
  );
}
