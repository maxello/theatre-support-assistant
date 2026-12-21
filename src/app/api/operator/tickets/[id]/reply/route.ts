import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { handleOperatorReply } from "@/server/operator-handlers";

// An operator reply to an unresolved handoff (SPEC §5.6, §6.3; US-17a).
export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/operator/tickets/[id]/reply">,
) {
  const { id } = await ctx.params;
  return handleOperatorReply(request, id, { db: getDb(), now: new Date() });
}
