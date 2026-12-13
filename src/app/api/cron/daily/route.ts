import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { cleanupDaily } from "@/server/cleanup";
import { handleDailyCron } from "@/server/cron-handlers";

// Only GET is exported; Next.js answers HEAD by running GET (auth applies)
// and other methods with 405 (SPEC §5.7).
export async function GET(request: NextRequest) {
  return handleDailyCron(request, {
    getDb,
    now: new Date(),
    secret: process.env.CRON_SECRET,
    seed: applySeed,
    // Expired session data and old usage_counters rows (US-9a).
    cleanup: cleanupDaily,
  });
}
