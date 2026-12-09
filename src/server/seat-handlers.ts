// GET /api/halls/:key/seats/:section/:row/:n (SPEC §5.6, §8.1; US-8a;
// Decision log "Seat details"). Order: customer session (401), then the
// params (404), then the seat (404). An invalid param, an unknown hall and
// an unknown seat get the same 404. The body is validated before it is
// sent; every response is `private, no-store`; errors are logged without
// request data.

import { NextResponse, type NextRequest } from "next/server";
import { logError } from "./log";
import { getSeatFacts, SeatFacts, SeatParams } from "./seats";
import { getRequestSession, type SessionDeps } from "./session";

const ROUTE = "hall-seat";

export interface SeatPathParams {
  key: string;
  section: string;
  row: string;
  n: string;
}

const json = (body: unknown, status: number) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

const unauthorized = () => json({ error: "Unauthorized" }, 401);
const notFound = () => json({ error: "Not found" }, 404);
const serverError = () => json({ error: "Something went wrong" }, 500);

export async function handleGetSeat(
  request: NextRequest,
  params: SeatPathParams,
  deps: SessionDeps,
): Promise<NextResponse> {
  try {
    const session = await getRequestSession(request, "customer", deps);
    if (!session) return unauthorized();
    const ref = SeatParams.safeParse(params);
    if (!ref.success) return notFound();
    const facts = await getSeatFacts(deps.db, ref.data);
    if (!facts) return notFound();
    return json({ seat: SeatFacts.parse(facts) }, 200);
  } catch (error) {
    logError(ROUTE, error);
    return serverError();
  }
}
