import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { handleOperatorStatus } from "@/server/operator-handlers";

// A forward status move; resolving a handoff returns its conversation to the
// bot (SPEC §5.6, §6.3; US-17a).
export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/operator/tickets/[id]/status">,
) {
  const { id } = await ctx.params;
  return handleOperatorStatus(request, id, { db: getDb(), now: new Date() });
}
