// GET /api/cron/daily (SPEC §5.7): the daily reseed and cleanup, called by
// Vercel Cron and the manual GitHub Actions fallback.
// - Auth first, before any DB access: `Authorization: Bearer <CRON_SECRET>`,
//   compared in constant time (both sides hashed, so lengths always match).
//   An unset or empty secret refuses every request.
// - Then the client, the seed and the cleanup; the seed and the cleanup run
//   independently, so a failure in one does not skip the other.
// - Any failure: generic 500, logged by label with the error's name and code
//   only. Success: counts only. Every response is `no-store`.

import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { applySeed, SeedSummary } from "@/db/seed/apply";
import type { PrismaClient } from "@/generated/prisma/client";
import type { cleanupExpired, CleanupSummary } from "./cleanup";
import { logError } from "./log";

export interface CronDeps {
  getDb: () => PrismaClient;
  now: Date;
  secret: string | undefined;
  seed: typeof applySeed;
  cleanup: typeof cleanupExpired;
}

const ROUTE = "cron-daily";

const json = (body: unknown, status: number) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });

const unauthorized = () => json({ error: "Unauthorized" }, 401);
const serverError = () => json({ error: "Something went wrong" }, 500);

const digest = (value: string) => createHash("sha256").update(value).digest();

function isAuthorized(request: NextRequest, secret: string | undefined) {
  if (!secret) return false;
  const header = request.headers.get("authorization") ?? "";
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}

export async function handleDailyCron(
  request: NextRequest,
  deps: CronDeps,
): Promise<NextResponse> {
  if (!isAuthorized(request, deps.secret)) return unauthorized();

  let db: PrismaClient;
  try {
    db = deps.getDb();
  } catch (error) {
    logError(`${ROUTE}:client`, error);
    return serverError();
  }

  let seed: SeedSummary | undefined;
  try {
    seed = await deps.seed(db, deps.now);
  } catch (error) {
    logError(`${ROUTE}:seed`, error);
  }

  let cleanup: CleanupSummary | undefined;
  try {
    cleanup = await deps.cleanup(db, deps.now);
  } catch (error) {
    logError(`${ROUTE}:cleanup`, error);
  }

  if (!seed || !cleanup) return serverError();
  return json({ seed, cleanup }, 200);
}
