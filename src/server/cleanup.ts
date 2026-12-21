// Expiry and cleanup of session data (SPEC §3.4, §4, §5.7, §8.3). Takes the
// client and the clock as arguments. No `next/*`.
//
// - Conversations expire 1 hour after their last activity:
//   `last_active_at <= now - 1 h`, the same boundary as sessions (Decision
//   log "US-10 conversation expiry"). Every read filters them out with
//   `liveConversationWhere`; messages, tool_calls and support_tickets go
//   with them (cascade).
// - A visitor's copy of a seed support ticket has no conversation and expires
//   by its own `last_active_at`, on the same boundary (US-15b). Templates
//   have no `seed_source_id`, so they never match.
// - Sessions with `expires_at <= now` (the same rule as readSession).
// - Visitors inactive for more than 30 days (the visitor cookie's Max-Age in
//   session.ts) that have no unexpired session; a visitor at exactly 30 days
//   stays. Their sessions and conversations cascade. Visitors are deleted by
//   the daily cron only.
//
// The lazy deletion (`cleanupLazily`) runs in the background after a
// successful demo login and after a chat request with a valid session; the
// daily cron runs `cleanupDaily`. Plain deletes, no transaction. A
// conversation deleted between a route's lookup and its insert ends in the
// generic error (accepted race).

import type { PrismaClient } from "@/generated/prisma/client";
import { cleanupUsageCounters } from "./limits/counters";
import { logError } from "./log";

export const CONVERSATION_TTL_MS = 60 * 60 * 1000;
const VISITOR_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

// A conversation last active at or before this instant is expired.
const conversationExpiry = (now: Date) =>
  new Date(now.getTime() - CONVERSATION_TTL_MS);

// The `where` fragment every conversation read adds: unexpired only.
export function liveConversationWhere(now: Date): {
  lastActiveAt: { gt: Date };
} {
  return { lastActiveAt: { gt: conversationExpiry(now) } };
}

// Every expired conversation, for all visitors; returns the count.
export async function deleteExpiredConversations(
  db: PrismaClient,
  now: Date,
): Promise<number> {
  const { count } = await db.conversation.deleteMany({
    where: { lastActiveAt: { lte: conversationExpiry(now) } },
  });
  return count;
}

// The `where` fragment every read of seed copies adds: unexpired only.
export const liveSeedCopyWhere = (now: Date) => ({
  seedSourceId: { not: null },
  lastActiveAt: { gt: conversationExpiry(now) },
});

export const expiredSeedCopyWhere = (now: Date) => ({
  seedSourceId: { not: null },
  lastActiveAt: { lte: conversationExpiry(now) },
});

// Every expired copy of a seed support ticket, for all visitors; returns the
// count. One statement whose sub-SELECT locks the copies in id order, the
// order signIn locks them in (seed-copies.ts), so the two never deadlock
// (US-17a). PostgreSQL 17 docs: a locking clause in a sub-SELECT locks "the
// rows ... returned to the outer query by the sub-query" (SELECT, "The
// Locking Clause"); under READ COMMITTED a row updated meanwhile has "the
// WHERE clause ... re-evaluated to see if the updated version of the row
// still matches" (§13.2.1), so a copy a sign-in just refreshed is skipped.
export async function deleteExpiredSeedCopies(
  db: PrismaClient,
  now: Date,
): Promise<number> {
  return db.$executeRaw`
    DELETE FROM support_tickets
    WHERE id IN (
      SELECT id FROM support_tickets
      WHERE seed_source_id IS NOT NULL
        AND last_active_at <= ${conversationExpiry(now)}
      ORDER BY id
      FOR UPDATE
    )`;
}

export interface LazyCleanupSummary {
  conversations: number;
  sessions: number;
}

// The lazy deletion: expired conversations, seed copies (not in the summary)
// and sessions of every visitor. Never deletes visitors.
export async function cleanupLazily(
  db: PrismaClient,
  now: Date,
): Promise<LazyCleanupSummary> {
  const conversations = await deleteExpiredConversations(db, now);
  await deleteExpiredSeedCopies(db, now);
  const sessions = await db.session.deleteMany({
    where: { expiresAt: { lte: now } },
  });
  return { conversations, sessions: sessions.count };
}

export interface LazyCleanup {
  run: () => Promise<unknown>;
  // Keeps the deletion alive after the response (after() in the route).
  runInBackground: (task: Promise<void>) => void;
}

// The real wiring: the request's client and clock, and its background hook.
export function createLazyCleanup(
  db: PrismaClient,
  now: Date,
  runInBackground: (task: Promise<void>) => void,
): LazyCleanup {
  return { run: () => cleanupLazily(db, now), runInBackground };
}

// Starts the lazy deletion in the background. A failure is logged by name
// only and never reaches the caller; nothing is logged on success.
export function scheduleLazyCleanup(route: string, lazy: LazyCleanup): void {
  const task = (async () => {
    try {
      await lazy.run();
    } catch (error) {
      logError(`${route}:expiry`, error);
    }
  })();
  lazy.runInBackground(task);
}

export interface CleanupSummary {
  sessions: number;
  visitors: number;
}

// Expired sessions, then stale visitors. Two plain deletes, sessions first:
// the visitor delete then cascades no further sessions, so `sessions` counts
// every deleted session. A visitor signing in meanwhile gets
// `last_active_at = now`, so it is not old; if its row is already gone,
// signIn creates a new visitor.
export async function cleanupExpired(
  db: PrismaClient,
  now: Date,
): Promise<CleanupSummary> {
  const sessions = await db.session.deleteMany({
    where: { expiresAt: { lte: now } },
  });
  const visitors = await db.demoVisitor.deleteMany({
    where: {
      lastActiveAt: { lt: new Date(now.getTime() - VISITOR_MAX_AGE_MS) },
      sessions: { none: { expiresAt: { gt: now } } },
    },
  });
  return { sessions: sessions.count, visitors: visitors.count };
}

export interface DailyCleanupSummary extends CleanupSummary {
  conversations: number;
  supportTicketCopies: number;
  usageCounters: number;
}

// The cron's cleanup step: expired conversations (US-10) and seed copies
// (US-15b) first, so those of a stale visitor are counted before the visitor
// cascade; then expired
// session data, then usage_counters rows older than 7 days (US-9a AC11).
// Sequential: a failure in any step fails the cleanup.
export async function cleanupDaily(
  db: PrismaClient,
  now: Date,
): Promise<DailyCleanupSummary> {
  const conversations = await deleteExpiredConversations(db, now);
  const supportTicketCopies = await deleteExpiredSeedCopies(db, now);
  const expired = await cleanupExpired(db, now);
  return {
    conversations,
    supportTicketCopies,
    ...expired,
    usageCounters: await cleanupUsageCounters(db, now),
  };
}
