// Daily cleanup of expired session data (SPEC §3.4, §5.7, §8.3), run by
// GET /api/cron/daily. Takes the client and the clock as arguments.
//
// - Sessions with `expires_at <= now` (the same rule as readSession).
// - Visitors inactive for more than 30 days (the visitor cookie's Max-Age in
//   session.ts) that have no unexpired session; a visitor at exactly 30 days
//   stays. Their sessions cascade.
//
// Two plain deletes, no transaction, sessions first: the visitor delete then
// cascades no further sessions, so `sessions` counts every deleted session.
// A visitor signing in meanwhile gets `last_active_at = now`, so it is not
// old; if its row is already gone, signIn creates a new visitor.

import type { PrismaClient } from "@/generated/prisma/client";
import { cleanupUsageCounters } from "./limits/counters";

const VISITOR_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface CleanupSummary {
  sessions: number;
  visitors: number;
}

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
  usageCounters: number;
}

// The cron's cleanup step (US-9a AC11): expired session data, then
// usage_counters rows older than 7 days.
export async function cleanupDaily(
  db: PrismaClient,
  now: Date,
): Promise<DailyCleanupSummary> {
  const expired = await cleanupExpired(db, now);
  return { ...expired, usageCounters: await cleanupUsageCounters(db, now) };
}
