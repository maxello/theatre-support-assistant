// GET /api/me (SPEC §3.4, §5.6): the current customer persona and operator
// status for this browser, read only through the session module.
// `private, no-store` on every response.

import { NextResponse, type NextRequest } from "next/server";
import { logError } from "./log";
import { getRequestSession, type SessionDeps } from "./session";

const json = (body: unknown, status: number) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

export async function handleMe(
  request: NextRequest,
  deps: SessionDeps,
): Promise<Response> {
  try {
    const customer = await getRequestSession(request, "customer", deps);
    const operator = await getRequestSession(request, "operator", deps);
    return json(
      {
        customer: customer
          ? {
              personaKey: customer.personaKey,
              displayName: customer.displayName,
            }
          : null,
        operator: operator !== null,
      },
      200,
    );
  } catch (error) {
    logError("me", error);
    return json({ error: "Something went wrong" }, 500);
  }
}
