// GET /api/me/tickets and GET /api/me/tickets/:id (SPEC §5.6, §8.1).
// Order: customer session (401), then the id (404), then the query.
// Another user's ticket, a missing id and a malformed id get the same 404.
// Every response is `private, no-store`; errors are logged without ids.

import { NextResponse, type NextRequest } from "next/server";
import { logError } from "./log";
import { getMyTicket, listMyTickets, TicketIdParam } from "./my-tickets";
import { getRequestSession, type SessionDeps } from "./session";

const ROUTE = "me-tickets";

const json = (body: unknown, status: number) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

const unauthorized = () => json({ error: "Unauthorized" }, 401);
const notFound = () => json({ error: "Not found" }, 404);
const serverError = () => json({ error: "Something went wrong" }, 500);

export async function handleListMyTickets(
  request: NextRequest,
  deps: SessionDeps,
): Promise<NextResponse> {
  try {
    const session = await getRequestSession(request, "customer", deps);
    if (!session) return unauthorized();
    const tickets = await listMyTickets(deps.db, session.userId);
    return json({ tickets }, 200);
  } catch (error) {
    logError(ROUTE, error);
    return serverError();
  }
}

export async function handleGetMyTicket(
  request: NextRequest,
  id: string,
  deps: SessionDeps,
): Promise<NextResponse> {
  try {
    const session = await getRequestSession(request, "customer", deps);
    if (!session) return unauthorized();
    const ticketId = TicketIdParam.safeParse(id);
    if (!ticketId.success) return notFound();
    const ticket = await getMyTicket(deps.db, session.userId, ticketId.data);
    if (!ticket) return notFound();
    return json({ ticket }, 200);
  } catch (error) {
    logError(ROUTE, error);
    return serverError();
  }
}
