import type { Page, Request } from "@playwright/test";

// The requests for the data of /chat (Decision log "Chat browser back"): the
// router's server render of the page, for a navigation or router.refresh().
// Link prefetches send the same `rsc` header but bring no page data, and a
// full page load is a document request; neither counts.
export function isPageData(request: Request): boolean {
  const headers = request.headers();
  return (
    new URL(request.url()).pathname === "/chat" &&
    headers["rsc"] === "1" &&
    headers["next-router-prefetch"] === undefined &&
    headers["next-router-segment-prefetch"] === undefined
  );
}

// Holds every page-data request until `release`, so the loading state can be
// checked without timing.
export async function holdPageData(page: Page) {
  let release = () => {};
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname === "/chat",
    async (route) => {
      if (isPageData(route.request())) await opened;
      await route.continue();
    },
  );
  return { release: () => release() };
}
