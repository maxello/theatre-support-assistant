import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { handleDemoLogin } from "@/server/auth-handlers";

export async function POST(request: NextRequest) {
  return handleDemoLogin(request, { db: getDb(), now: new Date() });
}
