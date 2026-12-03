// POST /api/demo-login and POST /api/logout (SPEC §3.2, §3.4, §5.6, §8.4).
// Order: same-origin check (403), body (400), then the session change.
// Errors are logged without the request body.

import { NextResponse, type NextRequest } from "next/server";
import { DemoLoginBody, LogoutBody } from "./auth-schemas";
import { isSameOrigin } from "./origin";
import { signIn, signOut, type SessionDeps } from "./session";

const errorResponse = (status: number, error: string) =>
  NextResponse.json({ error }, { status });

async function readJson(request: NextRequest): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

function logError(route: string, error: unknown): void {
  const name = error instanceof Error ? error.name : "UnknownError";
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : undefined;
  console.error(`${route} failed`, { name, code });
}

export async function handleDemoLogin(
  request: NextRequest,
  deps: SessionDeps,
): Promise<NextResponse> {
  if (!isSameOrigin(request)) return errorResponse(403, "Forbidden");
  const body = DemoLoginBody.safeParse(await readJson(request));
  if (!body.success) return errorResponse(400, "Invalid request");

  const response = NextResponse.json({ ok: true });
  try {
    await signIn(request, response, body.data.persona, deps);
  } catch (error) {
    logError("demo-login", error);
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
