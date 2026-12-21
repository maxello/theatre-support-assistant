import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { handleGetOperatorTicket } from "@/server/operator-handlers";

// One ticket with its conversation and tool-call log (SPEC §5.6; US-17a).
export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/operator/tickets/[id]">,
) {
  const { id } = await ctx.params;
  return handleGetOperatorTicket(request, id, {
    db: getDb(),
    now: new Date(),
  });
}
