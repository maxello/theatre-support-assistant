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
