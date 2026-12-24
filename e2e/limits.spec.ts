import { expect, test, type Page } from "@playwright/test";
import { addUsage } from "../src/db/test-global-setup";
import { DEFAULT_LIMITS } from "../src/server/limits/config";
import { noticeText } from "../src/server/limits/notice";

// US-9b limit notices (SPEC §8.3, §9.1; Decision log "Limit hits in the
// chat"; plan E1-E3, D8). Limits are reached with real usage_counters rows
// on theatre_test, never a bypass: a test adds SATURATE to a counter of
// today (UTC, the database clock) and subtracts it in `finally`, so the
// counts earlier specs made are restored. No other test runs against a
// saturated row: Playwright's built-in `-exclusive-` lock runs each test here
// only when no other test is running, these four included. The global setup
// clears usage_counters after an interrupted run. SATURATE is at least any
// valid limit value (the config caps them at 1e9). Known edge: a test that
// straddles midnight UTC may write one day and read the next.

test.describe.configure({ lock: "-exclusive-" });

const SATURATE = 1_000_000_000;
const TODAY = `(now() AT TIME ZONE 'UTC')::date`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The texts do not depend on the limit values.
const VISITOR_TEXT = noticeText("visitor", DEFAULT_LIMITS);
const BUDGET_TEXT = noticeText("budget", DEFAULT_LIMITS);
const LOGIN_TEXT = noticeText("login", DEFAULT_LIMITS);

const sql = (statement: string) => addUsage(process.env, statement);

const conversation = (page: Page) =>
  page.getByRole("region", { name: "Conversation", exact: true });
const messages = (page: Page) =>
  conversation(page)
    .getByRole("list", { name: "Messages", exact: true })
    .getByRole("listitem");
const chipList = (page: Page) =>
  page.getByRole("list", { name: "Suggested questions", exact: true });
const composer = (page: Page) =>
  page.getByRole("textbox", { name: "Your message", exact: true });
const sendButton = (page: Page) =>
  page.getByRole("button", { name: "Send", exact: true });
const tryAgain = (page: Page) =>
  page.getByRole("button", { name: "Try again", exact: true });
const signInButton = (page: Page, displayName: string) =>
  page.getByRole("button", { name: `Sign in as ${displayName}`, exact: true });
// The header's Sign out is enabled once the page has hydrated.
const headerSignOut = (page: Page) =>
  page
    .getByRole("banner")
    .getByRole("button", { name: "Sign out", exact: true });

async function signInAs(page: Page, displayName: string) {
  await signInButton(page, displayName).click();
  await expect(page).toHaveURL("/chat");
  await expect(headerSignOut(page)).toBeEnabled();
}

async function visitorId(page: Page): Promise<string> {
  const cookie = (await page.context().cookies()).find(
    (c) => c.name === "demo_visitor_id",
  );
  if (!cookie || !UUID.test(cookie.value)) {
    throw new Error("No valid visitor cookie");
  }
  return cookie.value;
}

test("US-9b: a visitor limit hit shows the notice and keeps the typed text", async ({
  page,
}) => {
  await page.goto("/");
  await signInAs(page, "Emma Carter");
  await expect(chipList(page)).toBeVisible();
  const visitor = await visitorId(page);
  sql(`INSERT INTO usage_counters (scope, key, window_date, messages)
VALUES ('visitor'::"UsageScope", '${visitor}', ${TODAY}, ${SATURATE})
ON CONFLICT (scope, key, window_date)
DO UPDATE SET messages = usage_counters.messages + ${SATURATE};`);
  try {
    const typed = "Is there a matinee this week?";
    await composer(page).fill(typed);
    await sendButton(page).click();

    const notice = messages(page).first();
    await expect(notice).toContainText("Notice");
    await expect(notice).toContainText(VISITOR_TEXT);
    // The notice is the only entry: the user entry was dropped (checked after
    // the notice, so not while the turn is still pending).
    await expect(messages(page)).toHaveCount(1);
    await expect(conversation(page)).not.toContainText(typed);
    await expect(composer(page)).toHaveValue(typed);
    await expect(composer(page)).toBeEnabled();
    await expect(sendButton(page)).toBeEnabled();
    await expect(tryAgain(page)).toHaveCount(0);
    await expect(
      page.getByRole("status").filter({ hasText: VISITOR_TEXT }),
    ).toHaveCount(1);
  } finally {
    sql(`DELETE FROM usage_counters
WHERE scope = 'visitor'::"UsageScope" AND key = '${visitor}';`);
  }
});

test("US-9b: a spent daily budget closes the chat on load", async ({
  page,
}) => {
  await page.goto("/");
  sql(`INSERT INTO usage_counters (scope, key, window_date, cost_usd_micros)
VALUES ('global'::"UsageScope", 'global', ${TODAY}, ${SATURATE})
ON CONFLICT (scope, key, window_date)
DO UPDATE SET cost_usd_micros = usage_counters.cost_usd_micros + ${SATURATE};`);
  try {
    await signInAs(page, "Emma Carter");

    await expect(conversation(page).getByText(BUDGET_TEXT)).toBeVisible();
    await expect(page.locator("form")).toMatchAriaSnapshot(`
      - textbox "Your message" [disabled]
      - button "Send" [disabled]
    `);
    await expect(composer(page)).toHaveAccessibleDescription(BUDGET_TEXT);
    await expect(sendButton(page)).toHaveAccessibleDescription(BUDGET_TEXT);
    await expect(chipList(page)).toHaveCount(0);
  } finally {
    sql(`UPDATE usage_counters
SET cost_usd_micros = cost_usd_micros - ${SATURATE}
WHERE scope = 'global'::"UsageScope" AND key = 'global'
  AND window_date = ${TODAY} AND cost_usd_micros >= ${SATURATE};`);
  }
});

test("US-9b: a budget limit hit on send closes the chat", async ({ page }) => {
  await page.goto("/");
  await signInAs(page, "Emma Carter");
  await expect(chipList(page)).toBeVisible();
  await expect(composer(page)).toBeEnabled();
  sql(`INSERT INTO usage_counters (scope, key, window_date, cost_usd_micros)
VALUES ('global'::"UsageScope", 'global', ${TODAY}, ${SATURATE})
ON CONFLICT (scope, key, window_date)
DO UPDATE SET cost_usd_micros = usage_counters.cost_usd_micros + ${SATURATE};`);
  try {
    const typed = "Can I bring a coat to my seat?";
    await composer(page).fill(typed);
    await sendButton(page).click();

    await expect(conversation(page).getByText(BUDGET_TEXT)).toBeVisible();
    // The focused textarea was disabled: focus moves to the notice.
    await expect(page.locator("#chat-closed")).toBeFocused();
    await expect(composer(page)).toBeDisabled();
    await expect(sendButton(page)).toBeDisabled();
    await expect(composer(page)).toHaveValue(typed);
    await expect(chipList(page)).toHaveCount(0);
    await expect(tryAgain(page)).toHaveCount(0);
    await expect(
      page.getByRole("status").filter({ hasText: BUDGET_TEXT }),
    ).toHaveCount(1);
    await expect(conversation(page)).not.toContainText(typed);
  } finally {
    sql(`UPDATE usage_counters
SET cost_usd_micros = cost_usd_micros - ${SATURATE}
WHERE scope = 'global'::"UsageScope" AND key = 'global'
  AND window_date = ${TODAY} AND cost_usd_micros >= ${SATURATE};`);
  }
});

test("US-9b: the login limit shows the server's message", async ({ page }) => {
  await page.goto("/");
  // Creates this IP's row of today (its key depends on the server).
  await signInAs(page, "Emma Carter");
  await page.getByRole("link", { name: "Switch persona", exact: true }).click();
  await expect(page).toHaveURL("/");
  await expect(signInButton(page, "James Whitaker")).toBeEnabled();

  sql(`UPDATE usage_counters SET logins = logins + ${SATURATE}
WHERE scope = 'ip'::"UsageScope" AND window_date = ${TODAY};`);
  try {
    await signInButton(page, "James Whitaker").click();
    await expect(page.getByRole("main").getByRole("alert")).toHaveText(
      LOGIN_TEXT,
    );
    await expect(signInButton(page, "James Whitaker")).toBeEnabled();
  } finally {
    sql(`UPDATE usage_counters SET logins = logins - ${SATURATE}
WHERE scope = 'ip'::"UsageScope" AND window_date = ${TODAY}
  AND logins >= ${SATURATE};`);
  }
});
