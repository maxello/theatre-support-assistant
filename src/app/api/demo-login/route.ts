import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { handleDemoLogin } from "@/server/auth-handlers";
import { createRequestLimits } from "@/server/limits/limits";

export async function POST(request: NextRequest) {
  const db = getDb();
  return handleDemoLogin(request, {
    db,
    now: new Date(),
    limits: createRequestLimits(db),
  });
}
