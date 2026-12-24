// The page payloads this document has already shown, by their render time
// (`now`); one instance per page. On browser back Next reuses the page's old
// payload, so a page that mounts with a known `now` is restored with old
// data; every load from the server has a new one. Add only in an effect, so
// never on the server (Decision log "Chat browser back" (5)).
export function createShownPayloads() {
  const shown = new Set<string>();
  return {
    has: (now: string) => shown.has(now),
    add: (now: string) => {
      shown.add(now);
    },
  };
}
