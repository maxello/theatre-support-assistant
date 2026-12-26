import {
  expect,
  test,
  type APIResponse,
  type Page,
  type Response,
} from "./fixtures";

// chore/security-headers (SPEC §8.4; Decision log "Security headers"): the
// CSP with a per-request nonce, the other security headers and our own 404
// page. The other specs check that nothing the app does breaks the policy
// (e2e/fixtures.ts).

const UNKNOWN_URL = "/no-such-page";

function expectStaticHeaders(response: Response | APIResponse) {
  const headers = response.headers();
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["x-powered-by"]).toBeUndefined();
}

// The nonce of the response's policy, which must be exactly the strict one.
function expectPolicy(response: Response | APIResponse): string {
  const policy = response.headers()["content-security-policy"] ?? "";
  const nonce = /'nonce-([^']+)'/.exec(policy)?.[1] ?? "";
  expect(policy, "a policy with a nonce").toMatch(/'nonce-[^']{22,}'/);
  expect(policy.split(";").map((d) => d.trim())).toEqual(
    expect.arrayContaining([
      `script-src 'self' 'nonce-${nonce}'`,
      `style-src 'self' 'nonce-${nonce}'`,
      "connect-src 'self'",
      "img-src 'self'",
      "font-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ]),
  );
  expect(policy).not.toContain("unsafe-");
  expect(policy).not.toContain("upgrade-insecure-requests");
  return nonce;
}

// An HTML page: all headers, and the header's nonce on every script tag.
async function expectSecuredPage(response: Response | null) {
  expect(response).not.toBeNull();
  const nonce = expectPolicy(response!);
  expectStaticHeaders(response!);
  const scripts = (await response!.text()).match(/<script\b[^>]*>/g) ?? [];
  expect(
    scripts.filter((tag) => !tag.includes("src=")).length,
    "inline scripts on the page",
  ).toBeGreaterThan(0);
  expect(
    scripts.filter((tag) => !tag.includes(`nonce="${nonce}"`)),
    "scripts without the header's nonce",
  ).toEqual([]);
}

async function signIn(page: Page, button: string, url: string) {
  await page.goto("/");
  await page.getByRole("button", { name: button, exact: true }).click();
  await expect(page).toHaveURL(url);
}

test("H1: the login page has the policy, its nonce and the headers", async ({
  page,
}) => {
  await expectSecuredPage(await page.goto("/"));
});

test("H1: the chat has the policy, its nonce and the headers", async ({
  page,
}) => {
  await signIn(page, "Sign in as Emma Carter", "/chat");
  await expectSecuredPage(await page.goto("/chat"));
  await expect(page).toHaveURL("/chat");
});

test("H1: the operator panel has the policy, its nonce and the headers", async ({
  page,
}) => {
  await signIn(page, "Sign in as operator", "/operator");
  await expectSecuredPage(await page.goto("/operator"));
  await expect(page).toHaveURL("/operator");
});

// "/apiary" only starts like an API route; "/api/nope" is under /api, but the
// browser gets the HTML 404 page there too (plan D1).
for (const url of [UNKNOWN_URL, "/apiary", "/api/nope"]) {
  test(`H2: the 404 page at ${url} has the policy, its nonce and the headers`, async ({
    page,
  }) => {
    const response = await page.goto(url);
    expect(response?.status()).toBe(404);
    await expectSecuredPage(response);
  });
}

for (const url of ["/", UNKNOWN_URL]) {
  test(`H3: two requests for ${url} get different nonces`, async ({
    request,
  }) => {
    const first = expectPolicy(await request.get(url));
    const second = expectPolicy(await request.get(url));
    expect(second).not.toBe(first);
  });
}

// Next's guide skips prefetches; a page prefetched without a policy can be
// shown later without one (plan P4).
test("H4: a prefetched page has the policy too", async ({ request }) => {
  const response = await request.get("/", {
    headers: {
      "next-router-prefetch": "1",
      purpose: "prefetch",
      "sec-purpose": "prefetch",
    },
  });
  expect(response.headers()["content-type"]).toContain("text/html");
  expectPolicy(response);
});

test("H5: an API route has the static headers", async ({ request }) => {
  const response = await request.get("/api/me");
  expect(response.status()).toBe(200);
  expectStaticHeaders(response);
});

test("H5: a static file has the static headers", async ({ request }) => {
  const html = await (await request.get("/")).text();
  const file = /<script[^>]* src="(\/_next\/static\/[^"]+)"/.exec(html)?.[1];
  expect(file, "a script file on the page").toBeDefined();
  const response = await request.get(file!);
  expect(response.status()).toBe(200);
  expectStaticHeaders(response);
});

// Adds an inline script to the page, with the page's own nonce or without
// one, and says whether it ran.
const runsInlineScript = (page: Page, withNonce: boolean) =>
  page.evaluate((useNonce) => {
    const marker = window as unknown as { injected?: boolean };
    delete marker.injected;
    const script = document.createElement("script");
    if (useNonce) {
      script.nonce = document.querySelector("script")?.nonce ?? "";
    }
    script.textContent = "window.injected = true";
    document.body.append(script);
    return marker.injected === true;
  }, withNonce);

test("H6: an injected inline script does not run without the nonce", async ({
  page,
  cspViolations,
}) => {
  await page.goto("/");
  expect(await runsInlineScript(page, false)).toBe(false);
  await expect.poll(() => cspViolations.length).toBe(1);
  expect(cspViolations.splice(0)[0]).toContain("script-src");
  // The same script with the page's nonce runs, and is no violation.
  expect(await runsInlineScript(page, true)).toBe(true);
});

const backLink = (page: Page) =>
  page.getByRole("link", { name: "Back to the start page", exact: true });

test("H7: an unknown URL shows our 404 page", async ({ page }) => {
  const response = await page.goto(UNKNOWN_URL);
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("main")).toMatchAriaSnapshot(`
    - heading "Page not found" [level=1]
    - paragraph: There is nothing at this address.
    - link "Back to the start page"
  `);
  await expect(page).toHaveTitle("Page not found");
});

test("H7: the 404 page's link leads to the start page, from the keyboard", async ({
  page,
}) => {
  await page.goto(UNKNOWN_URL);
  await expect(backLink(page)).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(backLink(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/");
  await expect(
    page.getByRole("heading", { name: "The Candlewick Theatre", level: 1 }),
  ).toBeVisible();
});

test("H7: the 404 page is usable at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(UNKNOWN_URL);
  await expect(backLink(page)).toBeInViewport({ ratio: 1 });
  const box = await backLink(page).boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
});
