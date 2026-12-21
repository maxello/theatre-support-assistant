// Operator route handlers (SPEC §5.6, §8.1, §8.4; US-17a; Decision log
// "US-17 scope"). Order, as in the chat route: same origin for mutations
// (403), operator session (401), body over 16 KiB (413), ticket id (404),
// body or query (400), scope (404), conflict (409). Every response is
// `private, no-store`, errors included. Only `sess_operator` is read; the
// operator scope comes from the session's visitor, never from the request.
// No demo limits and no lazy cleanup (Decision log "US-17 scope"; plan
// Q13); the session slides as on any read. Errors are logged by name only,
// never with text, subjects, summaries or ids.

import { NextResponse, type NextRequest } from "next/server";
import { CHAT_BODY_MAX_BYTES, readCappedJson } from "./limits/body";
import { logError } from "./log";
import {
  QueueQuery,
  QueueResponse,
  ReplyBody,
  ReplyResponse,
  StatusBody,
  StatusResponse,
  TicketId,
  TicketViewResponse,
} from "./operator-schema";
import {
  changeStatus,
  listQueue,
  loadTicketView,
  replyToHandoff,
} from "./operator-tickets";
import { isSameOrigin } from "./origin";
import {
  getRequestSession,
  type CurrentSession,
  type SessionDeps,
} from "./session";

const ROUTE = "operator";

const json = (body: unknown, status: number) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

const forbidden = () => json({ error: "Forbidden" }, 403);
const unauthorized = () => json({ error: "Unauthorized" }, 401);
const tooLarge = () => json({ error: "Request too large" }, 413);
const notFound = () => json({ error: "Not found" }, 404);
const badRequest = () => json({ error: "Invalid request" }, 400);
const serverError = () => json({ error: "Something went wrong" }, 500);

const CONFLICT_TEXT = {
  reply_not_allowed:
    "Only an open handoff with a live conversation takes a reply.",
  ticket_resolved: "This ticket is resolved.",
  invalid_transition: "A ticket's status can only move forward.",
  reply_limit: "This conversation has reached the limit of operator replies.",
} as const;
const conflict = (code: keyof typeof CONFLICT_TEXT) =>
  json({ error: CONFLICT_TEXT[code], code }, 409);

// The operator session or a 401 response.
async function operatorSession(
  request: NextRequest,
  deps: SessionDeps,
): Promise<CurrentSession | null> {
  return getRequestSession(request, "operator", deps);
}

// Wraps a handler: any thrown error is a generic 500, logged by name.
async function guarded(run: () => Promise<NextResponse>) {
  try {
    return await run();
  } catch (error) {
    logError(ROUTE, error);
    return serverError();
  }
}

export function handleListOperatorTickets(
  request: NextRequest,
  deps: SessionDeps,
): Promise<NextResponse> {
  return guarded(async () => {
    const session = await operatorSession(request, deps);
    if (!session) return unauthorized();

    const params = request.nextUrl.searchParams;
    const raw: Record<string, string | string[]> = {};
    for (const key of new Set(params.keys())) {
      const values = params.getAll(key);
      raw[key] = values.length === 1 ? values[0] : values;
    }
    const query = QueueQuery.safeParse(raw);
    if (!query.success) return badRequest();

    const tickets = await listQueue(deps.db, {
      visitorId: session.visitorId,
      now: deps.now,
      ...query.data,
    });
    return json(
      QueueResponse.parse(JSON.parse(JSON.stringify({ tickets }))),
      200,
    );
  });
}

export function handleGetOperatorTicket(
  request: NextRequest,
  id: string,
  deps: SessionDeps,
): Promise<NextResponse> {
  return guarded(async () => {
    const session = await operatorSession(request, deps);
    if (!session) return unauthorized();
    const ticketId = TicketId.safeParse(id);
    if (!ticketId.success) return notFound();

    const view = await loadTicketView(deps.db, {
      ticketId: ticketId.data,
      visitorId: session.visitorId,
      now: deps.now,
    });
    if (!view) return notFound();
    return json(
      TicketViewResponse.parse(JSON.parse(JSON.stringify(view))),
      200,
    );
  });
}

// The shared start of both mutations: origin, session, body cap, id.
async function startMutation(
  request: NextRequest,
  id: string,
  deps: SessionDeps,
): Promise<
  | { response: NextResponse }
  | { session: CurrentSession; ticketId: string; body: unknown }
> {
  if (!isSameOrigin(request)) return { response: forbidden() };
  const session = await operatorSession(request, deps);
  if (!session) return { response: unauthorized() };
  const raw = await readCappedJson(request, CHAT_BODY_MAX_BYTES);
  if (raw.tooLarge) return { response: tooLarge() };
  const ticketId = TicketId.safeParse(id);
  if (!ticketId.success) return { response: notFound() };
  return { session, ticketId: ticketId.data, body: raw.value };
}

export function handleOperatorReply(
  request: NextRequest,
  id: string,
  deps: SessionDeps,
): Promise<NextResponse> {
  return guarded(async () => {
    const start = await startMutation(request, id, deps);
    if ("response" in start) return start.response;
    const body = ReplyBody.safeParse(start.body);
    if (!body.success) return badRequest();

    const result = await replyToHandoff(deps.db, {
      ticketId: start.ticketId,
      visitorId: start.session.visitorId,
      operatorId: start.session.userId,
      clientMessageId: body.data.clientMessageId,
      text: body.data.text,
      now: deps.now,
    });
    switch (result.kind) {
      case "not_found":
        return notFound();
      case "conflict":
        return conflict(result.code);
      case "client_id_taken":
        return badRequest();
      case "created":
      case "replayed": {
        const { message, ticket } = result;
        const payload = ReplyResponse.parse(
          JSON.parse(JSON.stringify({ message, ticket })),
        );
        return json(payload, result.kind === "created" ? 201 : 200);
      }
    }
  });
}

export function handleOperatorStatus(
  request: NextRequest,
  id: string,
  deps: SessionDeps,
): Promise<NextResponse> {
  return guarded(async () => {
    const start = await startMutation(request, id, deps);
    if ("response" in start) return start.response;
    const body = StatusBody.safeParse(start.body);
    if (!body.success) return badRequest();

    const result = await changeStatus(deps.db, {
      ticketId: start.ticketId,
      visitorId: start.session.visitorId,
      operatorId: start.session.userId,
      status: body.data.status,
      now: deps.now,
    });
    switch (result.kind) {
      case "not_found":
        return notFound();
      case "conflict":
        return conflict(result.code);
      case "changed":
      case "unchanged":
        return json(
          StatusResponse.parse(
            JSON.parse(JSON.stringify({ ticket: result.ticket })),
          ),
          200,
        );
    }
  });
}
