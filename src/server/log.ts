// Server error logging (SPEC §8.4): only the route and the error's name and
// code. Never the message, the request, ids, cookies or user text.

export function logError(route: string, error: unknown): void {
  const name = error instanceof Error ? error.name : "UnknownError";
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : undefined;
  console.error(`${route} failed`, { name, code });
}

// A demo limit hit (SPEC §8.4; US-9a AC12): the route and the limit kind
// only. Never message text, ids or IPs.
export function logLimitHit(route: string, kind: string): void {
  console.warn(`${route} limit hit`, { kind });
}
