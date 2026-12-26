import { NextResponse, type NextRequest } from "next/server";
import { buildCsp, createNonce } from "@/server/csp";

// Sets the Content-Security-Policy of every HTML page, with a new nonce per
// request (SPEC §8.4, Decision log "Security headers"). Headers only: never a
// security check (CLAUDE.md). The other headers are in next.config.ts.
export function proxy(request: NextRequest) {
  const policy = buildCsp({
    nonce: createNonce(),
    development: process.env.NODE_ENV === "development",
  });

  // Next.js reads the nonce for its scripts from the request's policy.
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = {
  matcher: [
    // Everything but static files and API routes. Prefetches are not skipped:
    // a page prefetched without a policy could be shown without one.
    "/((?!_next/static/|api/).*)",
    // An unknown /api/* URL opened in the browser is the HTML 404 page. The
    // value must match the whole header, hence the wildcards.
    {
      source: "/api/:path*",
      has: [{ type: "header", key: "accept", value: ".*text/html.*" }],
    },
  ],
};
