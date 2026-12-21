import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { handleListOperatorTickets } from "@/server/operator-handlers";

// The demo operator's queue (SPEC §5.6; US-17a). No limits and no lazy
// cleanup (Decision log "US-17 scope").
export async function GET(request: NextRequest) {
  return handleListOperatorTickets(request, { db: getDb(), now: new Date() });
}
