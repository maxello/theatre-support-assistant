import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { handleMe } from "@/server/me-handlers";

export async function GET(request: NextRequest) {
  return handleMe(request, { db: getDb(), now: new Date() });
}
