// GET /api/conversations/:id/messages (SPEC §5.6, §8.1; Decision log "US-16b
// details" (6), (8), (9)): polling for operator replies.
// Order: customer session (401), then the id and `after` (404, no query),
// then one scoped read (404). Every 404 is the same. Every response is
// `private, no-store`. A poll slides the session (any read does) but takes
// no limits and no lazy cleanup: its deps are only the session's. Errors
// are logged by name only, never with message text or ids.

import { NextResponse, type NextRequest } from "next/server";
import { loadOperatorMessages } from "./conversation-messages";
import { MessagesParams, PollResponse } from "./conversation-messages-schema";
import { logError } from "./log";
import { getRequestSession, type SessionDeps } from "./session";

const ROUTE = "conversation-messages";

const json = (body: unknown, status: number) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

const unauthorized = () => json({ error: "Unauthorized" }, 401);
const notFound = () => json({ error: "Not found" }, 404);
const serverError = () => json({ error: "Something went wrong" }, 500);

export async function handleGetConversationMessages(
  request: NextRequest,
  id: string,
  deps: SessionDeps,
): Promise<NextResponse> {
  try {
    const session = await getRequestSession(request, "customer", deps);
    if (!session) return unauthorized();

    const after = request.nextUrl.searchParams.get("after");
    const params = MessagesParams.safeParse({
      id,
      ...(after === null ? {} : { after }),
    });
    if (!params.success) return notFound();

    const view = await loadOperatorMessages(deps.db, {
      conversationId: params.data.id,
      userId: session.userId,
      visitorId: session.visitorId,
      after: params.data.after,
      now: deps.now,
    });
    if (!view) return notFound();
    return json(PollResponse.parse(view), 200);
  } catch (error) {
    logError(ROUTE, error);
    return serverError();
  }
}
