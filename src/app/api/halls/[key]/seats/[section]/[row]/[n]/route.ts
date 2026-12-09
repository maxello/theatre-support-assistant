import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { handleGetSeat } from "@/server/seat-handlers";

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/halls/[key]/seats/[section]/[row]/[n]">,
) {
  const params = await ctx.params;
  return handleGetSeat(request, params, { db: getDb(), now: new Date() });
}
