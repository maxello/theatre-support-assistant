import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { handleLogout } from "@/server/auth-handlers";

export async function POST(request: NextRequest) {
  return handleLogout(request, { db: getDb(), now: new Date() });
}
