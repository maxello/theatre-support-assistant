import { after, type NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { handleDemoLogin } from "@/server/auth-handlers";
import { createLazyCleanup } from "@/server/cleanup";
import { createRequestLimits } from "@/server/limits/limits";

// After a successful login, expired conversations and sessions are deleted
// in the background with after() (US-10).
export async function POST(request: NextRequest) {
  const db = getDb();
  const now = new Date();
  return handleDemoLogin(request, {
    db,
    now,
    limits: createRequestLimits(db),
    lazyCleanup: createLazyCleanup(db, now, (task) => after(() => task)),
  });
}
