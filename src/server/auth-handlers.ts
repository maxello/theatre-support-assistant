// POST /api/demo-login and POST /api/logout (SPEC §3.2, §3.4, §5.6, §8.4).
// Order: same-origin check (403), body (400), then for demo login the IP's
// login limit (429 with a notice; US-9a), then the session change; after a
// successful login, expired data is deleted in the background (US-10).
// Errors are logged without the request body.

import { NextResponse, type NextRequest } from "next/server";
import { DemoLoginBody, LogoutBody } from "./auth-schemas";
import { scheduleLazyCleanup, type LazyCleanup } from "./cleanup";
import type { RequestLimits } from "./limits/limits";
import { LIMIT_HEADERS, LIMIT_STATUS, limitNotice } from "./limits/notice";
import { logError, logLimitHit } from "./log";
import { isSameOrigin } from "./origin";
import { signIn, signOut, type SessionDeps } from "./session";

const ROUTE = "demo-login";

const errorResponse = (status: number, error: string) =>
  NextResponse.json({ error }, { status });

async function readJson(request: NextRequest): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

export interface DemoLoginDeps extends SessionDeps {
  // Demo limits (US-9a).
  limits: RequestLimits;
  // Lazy deletion of expired data (US-10).
  lazyCleanup: LazyCleanup;
}

export async function handleDemoLogin(
  request: NextRequest,
  deps: DemoLoginDeps,
): Promise<NextResponse> {
  if (!isSameOrigin(request)) return errorResponse(403, "Forbidden");
  const body = DemoLoginBody.safeParse(await readJson(request));
  if (!body.success) return errorResponse(400, "Invalid request");

  const response = NextResponse.json({ ok: true });
  try {
    // US-9a: every login that passed the checks above counts against the
    // IP's daily login limit, for both roles.
    const config = deps.limits.config();
    const admission = await deps.limits.counters.admitLogin({
      ipKey: deps.limits.ipKey(request),
      now: deps.now,
      config,
    });
    if (!admission.ok) {
      logLimitHit(ROUTE, admission.kind);
      return NextResponse.json(limitNotice(admission.kind, config), {
        status: LIMIT_STATUS,
        headers: LIMIT_HEADERS,
      });
    }
    await signIn(request, response, body.data.persona, deps);
    // US-10: after a successful login, expired data is deleted in the
    // background.
    scheduleLazyCleanup(ROUTE, deps.lazyCleanup);
  } catch (error) {
    logError(ROUTE, error);
    return errorResponse(500, "Something went wrong");
  }
  return response;
}

export async function handleLogout(
  request: NextRequest,
  deps: SessionDeps,
): Promise<NextResponse> {
  if (!isSameOrigin(request)) return errorResponse(403, "Forbidden");
  const body = LogoutBody.safeParse(await readJson(request));
  if (!body.success) return errorResponse(400, "Invalid request");

  const response = new NextResponse(null, { status: 204 });
  try {
    await signOut(request, response, body.data.role, deps);
  } catch (error) {
    logError("logout", error);
    return errorResponse(500, "Something went wrong");
  }
  return response;
}
