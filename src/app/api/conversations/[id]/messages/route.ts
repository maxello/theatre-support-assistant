import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { handleGetConversationMessages } from "@/server/conversation-messages-handlers";

// Polling for operator replies (SPEC §5.6; US-16b). No lazy cleanup and no
// limits here (Decision log "US-16b details" (8)).
export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/conversations/[id]/messages">,
) {
  const { id } = await ctx.params;
  return handleGetConversationMessages(request, id, {
    db: getDb(),
    now: new Date(),
  });
}
