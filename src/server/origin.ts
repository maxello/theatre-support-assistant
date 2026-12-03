// Same-origin check for mutating routes (SPEC §8.4): the Origin header must
// equal the app's origin as the browser used it, i.e. the request's scheme
// and its Host header. No env variable. `request.nextUrl.origin` is not used:
// under `next start` it carries the server's own hostname, not the Host the
// browser sent (checked in US-1). A request without a Host header (only
// possible outside HTTP/1.1, e.g. in tests) falls back to the URL's host.

import type { NextRequest } from "next/server";

export function isSameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const host = request.headers.get("host") ?? request.nextUrl.host;
  return origin === `${request.nextUrl.protocol}//${host}`;
}
