import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { handleListMyTickets } from "@/server/my-tickets-handlers";

export async function GET(request: NextRequest) {
  return handleListMyTickets(request, { db: getDb(), now: new Date() });
}
