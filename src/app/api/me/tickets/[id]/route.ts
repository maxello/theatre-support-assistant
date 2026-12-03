import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { handleGetMyTicket } from "@/server/my-tickets-handlers";

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/me/tickets/[id]">,
) {
  const { id } = await ctx.params;
  return handleGetMyTicket(request, id, { db: getDb(), now: new Date() });
}
