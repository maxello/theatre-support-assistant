import { randomUUID } from "node:crypto";
import {
  expect,
  test,
  type BrowserContext,
  type Page,
  type Request,
} from "@playwright/test";
import {
  STUB_HANDOFF_INPUT,
  STUB_HANDOFF_TRIGGER,
} from "../src/agent/model/stub";
import { HANDOFF_NOTICE } from "../src/agent/tools/handoff";
import { SUPPORT_TICKETS } from "../src/db/seed/plan";

// US-17b (SPEC §3.4, §5.6, §8.1, §9.2 screen 4; DESIGN.md §5.15; Decision
// log "Operator panel look", "US-17b details", "US-17b plan answers"; plan
// E1-E9). The test server runs the stub model: STUB_HANDOFF_TRIGGER hands
// the conversation off through the real loop, tool and database. Each
// context is a new visitor; the operator and a customer in one context are
// the same visitor (SPEC §3.4). Seed samples come from the seed plan's
// templates; relative times are matched by pattern, never by date.

const HANDOFF_SUBJECT = STUB_HANDOFF_INPUT.reason;
const BANNER_TEXT =
  "Demo view: you see sample tickets and the ones you created in this browser. A real operator would see the full queue. Conversations are shown as the customer sees them.";
const NOT_FOUND = "Ticket not found";
const NOT_FOUND_TEXT =
  "It may have expired, or it was created in another browser.";
const HINT = "Reply sent. Switch back to the customer tab to see it.";
const WAITING =
  "No one has replied yet. Your messages are saved for the duty manager.";
const DEMO_HINT =
  "Demo: no one is on duty here, so you can answer as the operator yourself.";
const CHAT_ERROR = "Something went wrong on our side. Please try again.";
const SIGN_IN_ERROR = "Something went wrong. Please try again.";
const LOGIN_LIMIT =
  "There have been too many sign-ins from your network today. It resets at midnight UTC.";
const CHANGED = "This ticket has changed. Refresh to see its current state.";
const REPLY_LIMIT =
  "This conversation already has 10 replies, the most the demo allows.";
const RELATIVE = /just now|minutes? ago|hours? ago|yesterday|days ago|on \d/;
// A poll comes every ~4 s, only while the tab is visible.
const POLL_WAIT = { timeout: 15_000 };
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

// The four seed samples in the queue's order: open, in progress, resolved;
// newest first within each (a copy looks created copyAgeHours before the
// sign-in).
const RANK = { open: 0, in_progress: 1, resolved: 2 } as const;
const SEED_ROWS = [...SUPPORT_TICKETS].sort(
  (a, b) => RANK[a.status] - RANK[b.status] || a.copyAgeHours - b.copyAgeHours,
);
const SEED_OPEN_TICKET = SEED_ROWS.find(
  (t) => t.status === "open" && t.userKey === "filler",
)!;

// Locators.
const header = (page: Page) => page.getByRole("banner");
const queue = (page: Page) =>
  page.getByRole("region", { name: "Queue", exact: true });
const pane = (page: Page) =>
  page.getByRole("region", { name: "Ticket", exact: true });
const rows = (page: Page) => queue(page).getByRole("listitem");
const rowFor = (page: Page, subject: string) =>
  queue(page).getByRole("button").filter({ hasText: subject });
const title = (page: Page) => pane(page).getByRole("heading", { level: 2 });
const statusFilter = (page: Page) =>
  queue(page).getByRole("combobox", { name: "Status", exact: true });
const typeFilter = (page: Page) =>
  queue(page).getByRole("combobox", { name: "Type", exact: true });
const refreshButton = (page: Page) =>
  header(page).getByRole("button", { name: "Refresh", exact: true });
const replyField = (page: Page) =>
  pane(page).getByRole("textbox", { name: /^Reply to / });
const sendButton = (page: Page) =>
  pane(page).getByRole("button", { name: "Send", exact: true });
const resolveButton = (page: Page) =>
  pane(page).getByRole("button", { name: "Resolve", exact: true });
const markInProgress = (page: Page) =>
  pane(page).getByRole("button", { name: "Mark in progress", exact: true });
const cancelButton = (page: Page) =>
  pane(page).getByRole("button", { name: "Cancel", exact: true });
const backToQueue = (page: Page) =>
  pane(page).getByRole("button", { name: "Queue", exact: true });
const conversationLog = (page: Page) =>
  pane(page).getByRole("list", { name: "Conversation", exact: true });
// No role: the folded tool calls (CSS only for what has no role).
const details = (page: Page) => pane(page).locator("details");
// No role: the composer band, the pinstripe band around the reply field.
const composer = (page: Page) =>
  pane(page)
    .locator(".surface")
    .filter({ has: page.getByRole("textbox", { name: /^Reply to / }) });
const statusWith = (page: Page, text: string) =>
  page.getByRole("status").filter({ hasText: text });

// Chat locators (US-16b).
const chatLog = (page: Page) =>
  page
    .getByRole("region", { name: "Conversation", exact: true })
    .getByRole("list", { name: "Messages", exact: true })
    .getByRole("listitem");
const panelLink = (page: Page) =>
  page.getByRole("link", {
    name: "Open operator panel (opens in a new tab)",
    exact: true,
  });

// Signs in as a customer from the login screen and hands the chat off.
async function handOffAs(page: Page, displayName: string) {
  await page.goto("/");
  await page
    .getByRole("button", { name: `Sign in as ${displayName}`, exact: true })
    .click();
  await expect(page).toHaveURL("/chat");
  const composer = page.getByRole("textbox", {
    name: "Your message",
    exact: true,
  });
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeEnabled();
  await composer.fill(STUB_HANDOFF_TRIGGER);
  await send.click();
  await expect(chatLog(page).filter({ hasText: HANDOFF_NOTICE })).toBeVisible();
}

// Emma hands off in a new page of `context`; the panel opens from the
// chat's link in a popup of the same context (the same visitor). Returns
// both pages and the handoff's ticket id.
async function handOffAndOpenPanel(context: BrowserContext) {
  const chat = await context.newPage();
  await handOffAs(chat, "Emma Carter");
  await expect(panelLink(chat)).toBeVisible(POLL_WAIT);
  const href = (await panelLink(chat).getAttribute("href")) ?? "";
  const ticketId = UUID.exec(href)?.[0] ?? "";
  expect(ticketId).not.toBe("");
  const popup = chat.waitForEvent("popup");
  await panelLink(chat).click();
  const panel = await popup;
  await expect(title(panel)).toHaveText(HANDOFF_SUBJECT);
  return { chat, panel, ticketId };
}

// The operator from the login screen ("Sign in as operator").
async function openPanel(page: Page) {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Sign in as operator", exact: true })
    .click();
  await expect(page).toHaveURL("/operator");
  await expect(refreshButton(page)).toBeEnabled();
}

const ticketIdFromUrl = (page: Page) =>
  new URL(page.url()).searchParams.get("ticket");

test("US-17b: /operator?ticket= without an operator session signs in once with a POST, then shows that ticket", async ({
  context,
}) => {
  const logins: Request[] = [];
  context.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/demo-login") {
      logins.push(request);
    }
  });
  const { panel, ticketId } = await handOffAndOpenPanel(context);

  expect(ticketIdFromUrl(panel)).toBe(ticketId);
  await expect(
    header(panel).getByText("Operator", { exact: true }),
  ).toBeVisible();
  await expect(
    header(panel).getByText("Sam Reed", { exact: true }),
  ).toBeVisible();
  await expect(refreshButton(panel)).toBeVisible();
  await expect(
    header(panel).getByRole("button", {
      name: "Sign out (operator)",
      exact: true,
    }),
  ).toBeVisible();
  await expect(panel.getByText(BANNER_TEXT, { exact: true })).toBeVisible();
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toHaveAttribute(
    "aria-current",
    "true",
  );
  // Emma's sign-in, then exactly one operator sign-in, both POSTs.
  expect(logins).toHaveLength(2);
  expect(logins.map((r) => r.method())).toEqual(["POST", "POST"]);
  expect(logins.map((r) => JSON.parse(r.postData() ?? "{}"))).toEqual([
    { persona: "a" },
    { persona: "operator" },
  ]);
  // A reload with the session does not sign in again.
  await panel.reload();
  await expect(title(panel)).toHaveText(HANDOFF_SUBJECT);
  expect(logins).toHaveLength(2);
});

test("US-17b: a failed auto sign-in shows the error and a link to the login screen; a login limit shows its text", async ({
  page,
}) => {
  const id = randomUUID();
  await page.route("**/api/demo-login", (route) =>
    route.fulfill({ status: 500, json: { error: "Something went wrong" } }),
  );
  await page.goto(`/operator?ticket=${id}`);
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(
    SIGN_IN_ERROR,
  );
  const link = page.getByRole("link", {
    name: "Go to the login screen",
    exact: true,
  });
  await expect(link).toHaveAttribute("href", "/");
  await expect(queue(page)).toHaveCount(0);

  await page.unroute("**/api/demo-login");
  await page.route("**/api/demo-login", (route) =>
    route.fulfill({
      status: 429,
      json: { notice: { kind: "login", text: LOGIN_LIMIT } },
    }),
  );
  await page.reload();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(
    LOGIN_LIMIT,
  );
  await link.click();
  await expect(page).toHaveURL("/");
});

test("US-17b: /operator without a session and without ?ticket= redirects to the login screen", async ({
  page,
}) => {
  const logins: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/demo-login") {
      logins.push(request.method());
    }
  });
  await page.goto("/operator");
  await expect(page).toHaveURL("/");
  await expect(
    page.getByRole("button", { name: "Sign in as operator", exact: true }),
  ).toBeVisible();
  expect(logins).toEqual([]);
});

test("US-17b: a foreign, a missing and a malformed ticket id show the same 'Ticket not found'", async ({
  browser,
  context,
}) => {
  // Visitor X hands off; Y is another browser.
  const { ticketId: foreignId } = await handOffAndOpenPanel(context);
  const other = await browser.newContext();
  try {
    const page = await other.newPage();
    await openPanel(page);
    // Y's queue has the seed samples, not X's handoff.
    await expect(rows(page)).toHaveCount(SEED_ROWS.length);
    await expect(rowFor(page, HANDOFF_SUBJECT)).toHaveCount(0);

    for (const id of [foreignId, randomUUID(), "not-a-ticket"]) {
      await page.goto(`/operator?ticket=${encodeURIComponent(id)}`);
      await expect(title(page)).toHaveText(NOT_FOUND);
      await expect(pane(page)).toContainText(NOT_FOUND_TEXT);
      await expect(pane(page)).not.toContainText(HANDOFF_SUBJECT);
      await expect(queue(page).locator('[aria-current="true"]')).toHaveCount(0);
    }
  } finally {
    await other.close();
  }
});

test("US-17b: the queue shows the samples in order with their details, and the filters narrow it", async ({
  page,
}) => {
  await openPanel(page);
  await expect(page.getByText(BANNER_TEXT, { exact: true })).toBeVisible();
  await expect(queue(page).getByRole("heading", { level: 2 })).toHaveText(
    `Queue · ${SEED_ROWS.length} of ${SEED_ROWS.length}`,
  );
  await expect(rows(page)).toHaveCount(SEED_ROWS.length);
  for (const [i, seed] of SEED_ROWS.entries()) {
    const row = rows(page).nth(i);
    await expect(row).toContainText(seed.subject);
    await expect(row).toContainText(
      { open: "Open", in_progress: "In progress", resolved: "Resolved" }[
        seed.status
      ],
    );
    await expect(row).toContainText("Support ticket");
    await expect(row).toContainText(RELATIVE);
  }
  await expect(rows(page).first()).toContainText("Box Office Customer");
  // Empty pane from lg.
  await expect(pane(page)).toContainText("Choose a ticket from the queue.");

  await statusFilter(page).selectOption({ label: "Resolved" });
  const resolved = SEED_ROWS.filter((t) => t.status === "resolved");
  await expect(rows(page)).toHaveCount(resolved.length);
  await expect(rows(page).first()).toContainText(resolved[0].subject);
  await expect(queue(page).getByRole("heading", { level: 2 })).toHaveText(
    `Queue · ${resolved.length} of ${SEED_ROWS.length}`,
  );

  await statusFilter(page).selectOption({ label: "All" });
  await typeFilter(page).selectOption({ label: "Handoffs" });
  await expect(rows(page)).toHaveCount(0);
  await expect(queue(page)).toContainText("No tickets match these filters.");
  // The filters stay out of the URL.
  expect(new URL(page.url()).search).toBe("");

  await typeFilter(page).selectOption({ label: "Support tickets" });
  await expect(rows(page)).toHaveCount(SEED_ROWS.length);
});

test("US-17b: opening a ticket marks its row and replaces ?ticket= without a history entry", async ({
  page,
}) => {
  await openPanel(page);
  const length = await page.evaluate(() => history.length);
  const first = SEED_ROWS[0];
  const second = SEED_ROWS[1];

  await rowFor(page, first.subject).click();
  await expect(title(page)).toHaveText(first.subject);
  await expect(rowFor(page, first.subject)).toHaveAttribute(
    "aria-current",
    "true",
  );
  const firstId = ticketIdFromUrl(page);
  expect(firstId).toMatch(UUID);

  await rowFor(page, second.subject).click();
  await expect(title(page)).toHaveText(second.subject);
  await expect(rowFor(page, second.subject)).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(rowFor(page, first.subject)).not.toHaveAttribute(
    "aria-current",
    /.*/,
  );
  expect(ticketIdFromUrl(page)).toMatch(UUID);
  expect(ticketIdFromUrl(page)).not.toBe(firstId);
  expect(await page.evaluate(() => history.length)).toBe(length);

  // A reload keeps the open ticket.
  await page.reload();
  await expect(title(page)).toHaveText(second.subject);
});

test("US-17b: a seed sample shows its facts, summary, words and the no-conversation line", async ({
  page,
}) => {
  await openPanel(page);
  await rowFor(page, SEED_OPEN_TICKET.subject).click();
  await expect(title(page)).toHaveText(SEED_OPEN_TICKET.subject);
  await expect(pane(page)).toContainText("Subject");
  await expect(pane(page)).toContainText(SEED_OPEN_TICKET.summaryEn);
  await expect(pane(page)).toContainText(SEED_OPEN_TICKET.originalText);
  await expect(pane(page).getByRole("term")).toHaveText([
    "Customer",
    "Opened",
    "Operator",
    "Chat",
  ]);
  await expect(pane(page).getByRole("definition")).toHaveText([
    "Box Office Customer",
    RELATIVE,
    "Not taken yet",
    "None",
  ]);
  await expect(pane(page)).toContainText(
    "No conversation: a seed sample, not logged from a chat.",
  );
  await expect(pane(page)).toContainText("Replies go to handoffs only.");
  await expect(replyField(page)).toHaveCount(0);
});

test("US-17b: a handoff shows the conversation with labels and folded tool calls", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await expect(pane(panel)).toContainText("Reason");
  await expect(pane(panel)).toContainText(STUB_HANDOFF_INPUT.summary);
  await expect(pane(panel).getByRole("definition").nth(3)).toHaveText(
    "Waiting for staff",
  );
  const messages = conversationLog(panel).getByRole("listitem");
  await expect(messages).toHaveCount(2);
  await expect(messages.nth(0)).toContainText(/^Customer · \d\d:\d\d/);
  await expect(messages.nth(0)).toContainText(STUB_HANDOFF_TRIGGER);
  await expect(messages.nth(1)).toContainText(
    /^Notice to the customer · \d\d:\d\d/,
  );
  await expect(messages.nth(1)).toContainText(HANDOFF_NOTICE);

  const summary = messages.nth(1).locator("summary");
  await expect(summary).toHaveText("1 tool call: handoff_to_human");
  const details = messages.nth(1).locator("details");
  await expect(details).not.toHaveAttribute("open", /.*/);
  await expect(details.locator("pre").first()).not.toBeVisible();
  await summary.click();
  await expect(details).toHaveAttribute("open", "");
  await expect(details).toContainText(
    /handoff_to_human\s*\d+ ms · \d\d:\d\d:\d\d/,
  );
  await expect(details.locator("pre").first()).toContainText(
    `"reason": "${STUB_HANDOFF_INPUT.reason}"`,
  );
  await expect(details).toContainText("Output");
});

test("US-17b: a reply appears in the conversation with the return hint, and the status and operator update", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  const counter = pane(panel).getByText(/of 1000 characters/);
  await expect(counter).toHaveText("0 of 1000 characters · 0 of 10 replies");
  await replyField(panel).fill("Good evening, I am sorry to hear that.");
  await expect(counter).toHaveText("38 of 1000 characters · 0 of 10 replies");
  await sendButton(panel).click();

  const messages = conversationLog(panel).getByRole("listitem");
  await expect(messages).toHaveCount(3);
  await expect(messages.nth(2)).toContainText(/^Duty manager · \d\d:\d\d/);
  await expect(messages.nth(2)).toContainText(
    "Good evening, I am sorry to hear that.",
  );
  await expect(statusWith(panel, HINT)).toBeVisible();
  const back = pane(panel).getByRole("link", {
    name: "Back to chat",
    exact: true,
  });
  await expect(back).toHaveAttribute("href", "/chat");
  await expect(back).not.toHaveAttribute("target", /.*/);
  await expect(replyField(panel)).toBeFocused();
  await expect(replyField(panel)).toHaveValue("");
  await expect(counter).toHaveText("0 of 1000 characters · 1 of 10 replies");
  await expect(pane(panel).getByRole("definition").nth(2)).toHaveText(
    "Sam Reed",
  );
  await expect(pane(panel)).toContainText("In progress");
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toContainText("In progress");

  await back.click();
  await expect(panel).toHaveURL("/chat");
});

test("US-17b: reply errors keep the draft; a retry reuses the clientMessageId; 401 goes to the login screen", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  const replyUrl = "**/api/operator/tickets/*/reply";
  const draft = "Thank you for waiting.";

  await panel.route(replyUrl, (route) =>
    route.fulfill({
      status: 409,
      json: { error: "x", code: "reply_limit" },
    }),
  );
  await replyField(panel).fill(draft);
  await sendButton(panel).click();
  await expect(statusWith(panel, REPLY_LIMIT)).toBeVisible();
  await expect(replyField(panel)).toHaveValue(draft);
  await panel.unroute(replyUrl);

  await panel.route(replyUrl, (route) =>
    route.fulfill({
      status: 409,
      json: { error: "x", code: "ticket_resolved" },
    }),
  );
  await sendButton(panel).click();
  await expect(statusWith(panel, CHANGED)).toBeVisible();
  await panel.unroute(replyUrl);

  const bodies: { clientMessageId: string; text: string }[] = [];
  let calls = 0;
  await panel.route(replyUrl, async (route) => {
    bodies.push(route.request().postDataJSON());
    calls += 1;
    if (calls === 1) await route.fulfill({ status: 500, json: { error: "x" } });
    else await route.continue();
  });
  await sendButton(panel).click();
  await expect(statusWith(panel, CHAT_ERROR)).toBeVisible();
  await expect(replyField(panel)).toHaveValue(draft);
  await sendButton(panel).click();
  await expect(
    conversationLog(panel).getByRole("listitem").filter({ hasText: draft }),
  ).toHaveCount(1);
  await expect(statusWith(panel, CHAT_ERROR)).toHaveCount(0);
  expect(bodies).toHaveLength(2);
  expect(bodies[0].clientMessageId).toMatch(UUID);
  expect(bodies[1].clientMessageId).toBe(bodies[0].clientMessageId);
  await panel.unroute(replyUrl);

  // The next draft gets a new id.
  const next: string[] = [];
  await panel.route(replyUrl, async (route) => {
    next.push(route.request().postDataJSON().clientMessageId);
    await route.fulfill({ status: 401, json: { error: "Unauthorized" } });
  });
  await replyField(panel).fill("Another reply.");
  await sendButton(panel).click();
  await expect(panel).toHaveURL("/");
  expect(next).toHaveLength(1);
  expect(next[0]).not.toBe(bodies[0].clientMessageId);
});

test("US-17b: the full loop: the chat shows the operator reply by polling, and a resolve ends the waiting state", async ({
  context,
}) => {
  const { chat, panel } = await handOffAndOpenPanel(context);
  await expect(
    chat
      .getByRole("region", { name: "Conversation", exact: true })
      .getByText(WAITING, { exact: true }),
  ).toBeVisible();
  await expect(chat.getByText(DEMO_HINT, { exact: true })).toBeVisible();

  const text = "Good evening, Emma. I am looking into it.";
  await replyField(panel).fill(text);
  await sendButton(panel).click();
  await expect(statusWith(panel, HINT)).toBeVisible();

  await chat.bringToFront();
  const reply = chatLog(chat).filter({ hasText: text });
  await expect(reply).toBeVisible(POLL_WAIT);
  await expect(reply).toContainText("Duty manager");
  await expect(
    chat
      .getByRole("region", { name: "Conversation", exact: true })
      .getByText(WAITING, { exact: true }),
  ).toHaveCount(0);
  await expect(chat.getByText(DEMO_HINT, { exact: true })).toBeVisible();

  await panel.bringToFront();
  await resolveButton(panel).click();
  await expect(pane(panel)).toContainText(
    "Resolve this handoff? The conversation goes back to the assistant, and a resolved ticket cannot be reopened.",
  );
  await resolveButton(panel).click();
  await expect(pane(panel)).toContainText(
    /Resolved just now by Sam Reed\. The conversation is back with the assistant\./,
  );
  await expect(pane(panel).getByRole("definition").nth(3)).toHaveText(
    "With the assistant",
  );
  await expect(replyField(panel)).toHaveCount(0);

  await chat.bringToFront();
  await expect(chat.getByText(DEMO_HINT, { exact: true })).toHaveCount(
    0,
    POLL_WAIT,
  );
  await expect(panelLink(chat)).toHaveCount(0);
  await expect(reply).toBeVisible();
});

test("US-17b: mark in progress, then resolve with the confirm step; focus moves as agreed", async ({
  page,
}) => {
  await openPanel(page);
  await rowFor(page, SEED_OPEN_TICKET.subject).click();
  await expect(title(page)).toHaveText(SEED_OPEN_TICKET.subject);

  await markInProgress(page).click();
  await expect(markInProgress(page)).toHaveCount(0);
  await expect(resolveButton(page)).toBeFocused();
  await expect(pane(page)).toContainText("In progress");
  await expect(pane(page).getByRole("definition").nth(2)).toHaveText(
    "Sam Reed",
  );
  await expect(rowFor(page, SEED_OPEN_TICKET.subject)).toContainText(
    "In progress",
  );

  await resolveButton(page).click();
  await expect(pane(page)).toContainText(
    "Resolve this ticket? A resolved ticket cannot be reopened.",
  );
  await expect(cancelButton(page)).toBeFocused();
  await cancelButton(page).click();
  await expect(cancelButton(page)).toHaveCount(0);
  await expect(resolveButton(page)).toBeFocused();

  await resolveButton(page).click();
  await expect(cancelButton(page)).toBeVisible();
  await resolveButton(page).click();
  await expect(pane(page)).toContainText("Resolved just now by Sam Reed.");
  await expect(pane(page)).not.toContainText("back with the assistant");
  await expect(resolveButton(page)).toHaveCount(0);
  await expect(markInProgress(page)).toHaveCount(0);
  await expect(title(page)).toBeFocused();
  await expect(rowFor(page, SEED_OPEN_TICKET.subject)).toContainText(
    "Resolved",
  );
});

test("US-17b: a failed action shows its error above the actions; a 404 shows 'Ticket not found'", async ({
  page,
}) => {
  await openPanel(page);
  await rowFor(page, SEED_OPEN_TICKET.subject).click();
  const statusUrl = "**/api/operator/tickets/*/status";

  await page.route(statusUrl, (route) =>
    route.fulfill({
      status: 409,
      json: { error: "x", code: "invalid_transition" },
    }),
  );
  await markInProgress(page).click();
  await expect(statusWith(page, CHANGED)).toBeVisible();
  await expect(markInProgress(page)).toBeFocused();
  await expect(resolveButton(page)).toBeVisible();
  await page.unroute(statusUrl);

  await page.route(statusUrl, (route) =>
    route.fulfill({ status: 404, json: { error: "Not found" } }),
  );
  await markInProgress(page).click();
  await expect(title(page)).toHaveText(NOT_FOUND);
  await expect(pane(page)).toContainText(NOT_FOUND_TEXT);
});

test("US-17b: Refresh reloads the queue and shows 'Updated at HH:MM'; a failed refresh or open offers 'Try again'", async ({
  context,
}) => {
  const panel = await context.newPage();
  await openPanel(panel);
  const updated = statusWith(panel, "Updated at");
  await expect(header(panel).getByRole("status")).toHaveText("");
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toHaveCount(0);

  // Another persona of the same visitor hands off in another page.
  const chat = await context.newPage();
  await handOffAs(chat, "Olivia Bennett");

  await panel.bringToFront();
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toHaveCount(0);
  await refreshButton(panel).click();
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toHaveCount(1);
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toContainText("Olivia Bennett");
  await expect(updated).toHaveText(/^Updated at \d\d:\d\d$/);

  // A failed refresh keeps the queue and offers "Try again".
  let failing = true;
  await panel.route("**/api/operator/tickets", (route) =>
    failing
      ? route.fulfill({ status: 500, json: { error: "x" } })
      : route.continue(),
  );
  await refreshButton(panel).click();
  // US-17b preview fixes (round 2), N5: on the page below the band and
  // above the banner, never inside the band.
  const refreshError = panel
    .getByRole("main")
    .getByText(CHAT_ERROR, { exact: true });
  await expect(refreshError).toBeVisible();
  await expect(header(panel).getByText(CHAT_ERROR)).toHaveCount(0);
  const band = await header(panel).boundingBox();
  const errorBox = await refreshError.boundingBox();
  const banner = await panel
    .getByText(BANNER_TEXT, { exact: true })
    .boundingBox();
  expect(errorBox!.y).toBeGreaterThanOrEqual(band!.y + band!.height);
  expect(errorBox!.y + errorBox!.height).toBeLessThanOrEqual(banner!.y);
  await expect(rows(panel)).toHaveCount(SEED_ROWS.length + 1);
  failing = false;
  await panel
    .getByRole("main")
    .getByRole("button", { name: "Try again", exact: true })
    .click();
  await expect(refreshError).toHaveCount(0);
  await panel.unroute("**/api/operator/tickets");

  // A failed open: the error in the pane; "Try again" repeats it.
  let openFails = true;
  await panel.route("**/api/operator/tickets/*", (route) =>
    openFails && route.request().method() === "GET"
      ? route.fulfill({ status: 503, json: { error: "x" } })
      : route.continue(),
  );
  await rowFor(panel, SEED_ROWS[0].subject).click();
  await expect(
    pane(panel).getByText(CHAT_ERROR, { exact: true }),
  ).toBeVisible();
  openFails = false;
  await pane(panel)
    .getByRole("button", { name: "Try again", exact: true })
    .click();
  await expect(title(panel)).toHaveText(SEED_ROWS[0].subject);
  await expect(pane(panel).getByText(CHAT_ERROR, { exact: true })).toHaveCount(
    0,
  );
});

test("US-17b: on a phone the queue and the ticket are two views with a 'Queue' back button", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await openPanel(page);
  await expect(queue(page)).toBeVisible();
  await expect(pane(page)).toBeHidden();

  const subject = SEED_ROWS[1].subject;
  await rowFor(page, subject).click();
  await expect(pane(page)).toBeVisible();
  await expect(queue(page)).toBeHidden();
  await expect(title(page)).toHaveText(subject);
  await expect(title(page)).toBeFocused();
  await expect(title(page)).toBeInViewport();

  await backToQueue(page).click();
  await expect(queue(page)).toBeVisible();
  await expect(pane(page)).toBeHidden();
  await expect(rowFor(page, subject)).toBeFocused();
  await expect(rowFor(page, subject)).toHaveAttribute("aria-current", "true");
});

test("US-17b: no horizontal scroll at 320px in either view", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await panel.setViewportSize({ width: 320, height: 640 });
  const long = "Supercalifragilistic".repeat(10);
  await replyField(panel).fill(long);
  await sendButton(panel).click();
  await expect(
    conversationLog(panel).getByRole("listitem").filter({ hasText: long }),
  ).toHaveCount(1);
  const fits = () =>
    document.documentElement.scrollWidth <=
    document.documentElement.clientWidth;
  await details(panel).first().locator("summary").click();
  expect(await panel.evaluate(fits)).toBe(true);

  await backToQueue(panel).click();
  await expect(queue(panel)).toBeVisible();
  expect(await panel.evaluate(fits)).toBe(true);
});

// US-17b preview fixes (round 2; Decision log "US-17b preview fixes";
// DESIGN.md §5.15): native page scrolling with a sticky header band, the
// queue column sticky from lg, the composer pinned to the bottom of the
// window, Enter to send, the conversation as the customer saw it. N2
// replaces "from lg the queue list and the ticket pane scroll on their own".

const pageScrolls = () =>
  document.documentElement.scrollHeight > document.documentElement.clientHeight;
const scrollToEnd = () =>
  window.scrollTo(0, document.documentElement.scrollHeight);

// Sends `count` multi-line replies by the Send button and waits for each.
async function sendReplies(panel: Page, count: number) {
  const messages = conversationLog(panel).getByRole("listitem");
  for (let i = 0; i < count; i++) {
    const before = await messages.count();
    await replyField(panel).fill(
      Array.from({ length: 6 }, (_, n) => `Reply ${i + 1}, line ${n + 1}`).join(
        "\n",
      ),
    );
    await sendButton(panel).click();
    await expect(messages).toHaveCount(before + 1);
  }
}

test("US-17b: from lg the page scrolls under the sticky header band, and the queue column sticks under it", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await panel.setViewportSize({ width: 1280, height: 600 });
  await expect(backToQueue(panel)).toBeHidden();
  await expect(queue(panel)).toBeVisible();
  await expect(pane(panel)).toBeVisible();
  await sendReplies(panel, 3);
  const overflowY = (el: Element) => getComputedStyle(el).overflowY;
  expect(await queue(panel).getByRole("list").evaluate(overflowY)).toBe("auto");
  expect(await pane(panel).evaluate(overflowY)).toBe("visible");
  // The page scrolls, not the ticket pane.
  expect(await panel.evaluate(pageScrolls)).toBe(true);
  await panel.evaluate(scrollToEnd);
  await expect
    .poll(() => panel.evaluate(() => window.scrollY))
    .toBeGreaterThan(0);
  const band = await header(panel).boundingBox();
  expect(band!.y).toBe(0);
  await expect(
    queue(panel).getByRole("heading", { level: 2 }),
  ).toBeInViewport();
  const column = await queue(panel).boundingBox();
  expect(column!.y).toBeCloseTo(band!.y + band!.height, 0);
  // Review item 4: only the list scrolls, inside a column that ends at or
  // above the window's bottom (the four samples and the handoff overflow
  // it at 600px).
  expect(
    await queue(panel)
      .getByRole("list")
      .evaluate((el) => el.scrollHeight > el.clientHeight),
  ).toBe(true);
  expect(column!.y + column!.height).toBeLessThanOrEqual(600 + 0.5);
});

// Review item 2: a failed Refresh while the page is scrolled down brings
// its error into view under the sticky band; focus stays on Refresh.
test("US-17b: a failed Refresh while scrolled down brings its error into view", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await panel.setViewportSize({ width: 1280, height: 600 });
  await sendReplies(panel, 3);
  await panel.evaluate(scrollToEnd);
  await expect
    .poll(() => panel.evaluate(() => window.scrollY))
    .toBeGreaterThan(0);
  await panel.route("**/api/operator/tickets", (route) =>
    route.fulfill({ status: 500, json: { error: "x" } }),
  );
  await refreshButton(panel).click();
  const error = panel.getByRole("main").getByText(CHAT_ERROR, { exact: true });
  await expect(error).toBeVisible();
  await expect(error).toBeInViewport({ ratio: 1 });
  const band = await header(panel).boundingBox();
  const box = await error.boundingBox();
  expect(box!.y).toBeGreaterThanOrEqual(band!.y + band!.height);
  await expect(refreshButton(panel)).toBeFocused();
});

test("US-17b: on a phone the header band stays at the top while the page scrolls", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await panel.setViewportSize({ width: 360, height: 640 });
  await expect(pane(panel)).toBeVisible();
  expect(await panel.evaluate(pageScrolls)).toBe(true);
  await panel.evaluate(scrollToEnd);
  await expect
    .poll(() => panel.evaluate(() => window.scrollY))
    .toBeGreaterThan(0);
  const band = await header(panel).boundingBox();
  expect(band!.y).toBe(0);
});

test("US-17b: with short content the page fills the window and does not scroll; the composer sits at its bottom", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await panel.setViewportSize({ width: 1280, height: 1400 });
  await expect(replyField(panel)).toBeVisible();
  expect(await panel.evaluate(pageScrolls)).toBe(false);
  const band = await composer(panel).boundingBox();
  expect(band!.y + band!.height).toBeCloseTo(1400, 0);

  // A seed sample (no composer) does not scroll either.
  await rowFor(panel, SEED_ROWS[0].subject).click();
  await expect(title(panel)).toHaveText(SEED_ROWS[0].subject);
  expect(await panel.evaluate(pageScrolls)).toBe(false);
});

test("US-17b: after a send the new reply and the hint sit just above the composer, and focus stays in the field", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await panel.setViewportSize({ width: 1280, height: 600 });
  await sendReplies(panel, 2);
  await panel.evaluate(() => window.scrollTo(0, 0));
  await replyField(panel).fill("The last reply.");
  await sendButton(panel).click();
  const last = conversationLog(panel)
    .getByRole("listitem")
    .filter({ hasText: "The last reply." });
  await expect(last).toHaveCount(1);
  const hint = statusWith(panel, HINT);
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(hint).toBeInViewport({ ratio: 1 });
  await expect(composer(panel)).toBeInViewport({ ratio: 1 });
  const hintBox = await hint.boundingBox();
  const band = await composer(panel).boundingBox();
  expect(hintBox!.y + hintBox!.height).toBeLessThanOrEqual(band!.y);
  await expect(replyField(panel)).toBeFocused();
});

test("US-17b: Enter sends the reply and Shift+Enter adds a line", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await expect(
    header(panel).getByRole("button", {
      name: "Sign out (operator)",
      exact: true,
    }),
  ).toBeEnabled();
  const messages = conversationLog(panel).getByRole("listitem");
  await expect(messages).toHaveCount(2);
  await replyField(panel).focus();
  await panel.keyboard.type("First line");
  await panel.keyboard.press("Shift+Enter");
  await panel.keyboard.type("Second line");
  await expect(replyField(panel)).toHaveValue("First line\nSecond line");
  await expect(messages).toHaveCount(2);
  await panel.keyboard.press("Enter");
  await expect(messages).toHaveCount(3);
  await expect(messages.nth(2)).toContainText("First line\nSecond line");
  await expect(replyField(panel)).toHaveValue("");
  await expect(replyField(panel)).toBeFocused();
});

test("US-17b: on a phone the 'Queue' back button sits at the start of its line", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await openPanel(page);
  await rowFor(page, SEED_ROWS[1].subject).click();
  await expect(backToQueue(page)).toBeVisible();
  const button = await backToQueue(page).boundingBox();
  const paneBox = await pane(page).boundingBox();
  expect(button!.x).toBeCloseTo(paneBox!.x, 0);
  expect(button!.width).toBeLessThan(paneBox!.width / 2);
});

test("US-17b: the conversation reads as the customer saw it: the customer on the right, staff on the left", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await replyField(panel).fill("Good evening.");
  await sendButton(panel).click();
  const messages = conversationLog(panel).getByRole("listitem");
  await expect(messages).toHaveCount(3);
  const list = await conversationLog(panel).boundingBox();
  const customer = await messages.nth(0).boundingBox();
  const staff = await messages.nth(2).boundingBox();
  expect(customer!.x + customer!.width).toBeCloseTo(list!.x + list!.width, 0);
  expect(customer!.x).toBeGreaterThan(list!.x);
  expect(staff!.x).toBeCloseTo(list!.x, 0);
  expect(staff!.x + staff!.width).toBeLessThan(list!.x + list!.width);
  // The notice on the pinstripe, as in the chat.
  await expect(messages.nth(1).locator(".surface")).toHaveCount(1);
});

test("US-17b: the panel's accessible structure", async ({ context }) => {
  const { panel } = await handOffAndOpenPanel(context);
  await expect(panel.getByRole("heading", { level: 1 })).toHaveText(
    "Operator panel",
  );
  await expect(header(panel)).toMatchAriaSnapshot(`
    - banner:
      - paragraph: Operator
      - paragraph: Sam Reed
      - status
      - button "Refresh"
      - button "Sign out (operator)"
  `);
  await expect(queue(panel)).toMatchAriaSnapshot(`
    - region "Queue":
      - heading /Queue · \\d+ of \\d+/ [level=2]
      - combobox "Status"
      - combobox "Type"
      - list:
        - listitem:
          - button /Visitor asked for a person/
  `);
  await expect(
    queue(panel).getByRole("button", { name: /Visitor asked for a person/ }),
  ).toHaveAttribute("aria-current", "true");
  await expect(pane(panel)).toMatchAriaSnapshot(`
    - region "Ticket":
      - article:
        - heading "${HANDOFF_SUBJECT}" [level=2]
        - term: Customer
        - definition: Emma Carter
        - button "Mark in progress"
        - button "Resolve"
        - heading "Conversation" [level=3]
        - list "Conversation"
        - heading "Reply to Emma Carter" [level=3]
        - textbox "Reply to Emma Carter"
        - button "Send" [disabled]
  `);
  await expect(replyField(panel)).toHaveAccessibleDescription(
    "0 of 1000 characters · 0 of 10 replies",
  );
});

test("US-17b: the panel works from the keyboard", async ({ context }) => {
  const { panel } = await handOffAndOpenPanel(context);
  await panel.setViewportSize({ width: 1280, height: 800 });
  await expect(refreshButton(panel)).toBeEnabled();

  await refreshButton(panel).focus();
  await panel.keyboard.press("Tab");
  await expect(
    header(panel).getByRole("button", {
      name: "Sign out (operator)",
      exact: true,
    }),
  ).toBeFocused();
  await panel.keyboard.press("Tab");
  await expect(statusFilter(panel)).toBeFocused();
  await panel.keyboard.press("Tab");
  await expect(typeFilter(panel)).toBeFocused();
  await panel.keyboard.press("Tab");
  // The first row: the newest open ticket, the handoff.
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toBeFocused();
  await panel.keyboard.press("Tab");
  const seedRow = rowFor(panel, SEED_ROWS[0].subject);
  await expect(seedRow).toBeFocused();
  // From lg, opening keeps focus on the row.
  await panel.keyboard.press("Enter");
  await expect(title(panel)).toHaveText(SEED_ROWS[0].subject);
  await expect(seedRow).toBeFocused();
  await expect(seedRow).toHaveAttribute("aria-current", "true");

  // Back to the handoff and on into the ticket pane.
  await panel.keyboard.press("Shift+Tab");
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toBeFocused();
  await panel.keyboard.press("Enter");
  await expect(title(panel)).toHaveText(HANDOFF_SUBJECT);
  await replyField(panel).focus();
  await panel.keyboard.type("Sent from the keyboard.");
  await panel.keyboard.press("Tab");
  await expect(sendButton(panel)).toBeFocused();
  await panel.keyboard.press("Enter");
  await expect(statusWith(panel, HINT)).toBeVisible();
  await expect(replyField(panel)).toBeFocused();
});

// US-17b review (plan file, "Review fixes"): Refresh reloads the open
// ticket, the hint goes with another ticket, stale responses are dropped,
// and a failed open keeps the draft and its clientMessageId.

test("US-17b: Refresh reloads the open ticket's conversation", async ({
  context,
}) => {
  const { chat, panel } = await handOffAndOpenPanel(context);
  const later = "Is anyone there?";
  const messages = conversationLog(panel).getByRole("listitem");
  await expect(messages).toHaveCount(2);

  await chat.bringToFront();
  await chat
    .getByRole("textbox", { name: "Your message", exact: true })
    .fill(later);
  await chat.getByRole("button", { name: "Send", exact: true }).click();
  await expect(chatLog(chat).filter({ hasText: later })).toBeVisible();

  await panel.bringToFront();
  await expect(messages.filter({ hasText: later })).toHaveCount(0);
  await refreshButton(panel).click();
  await expect(statusWith(panel, "Updated at")).toBeVisible();
  await expect(messages.filter({ hasText: later })).toHaveCount(1);
  await expect(messages.last()).toContainText(/^Customer · \d\d:\d\d/);
  await expect(title(panel)).toHaveText(HANDOFF_SUBJECT);
});

test("US-17b: the return hint goes when another ticket is opened", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await replyField(panel).fill("We are looking into it.");
  await sendButton(panel).click();
  await expect(statusWith(panel, HINT)).toBeVisible();

  await rowFor(panel, SEED_ROWS[0].subject).click();
  await expect(title(panel)).toHaveText(SEED_ROWS[0].subject);
  await expect(statusWith(panel, HINT)).toHaveCount(0);
  await rowFor(panel, HANDOFF_SUBJECT).click();
  await expect(title(panel)).toHaveText(HANDOFF_SUBJECT);
  await expect(
    conversationLog(panel)
      .getByRole("listitem")
      .filter({ hasText: "We are looking into it." }),
  ).toHaveCount(1);
  await expect(statusWith(panel, HINT)).toHaveCount(0);
});

test("US-17b: a reply that finishes after another ticket was opened does not replace it", async ({
  context,
}) => {
  const { panel, ticketId } = await handOffAndOpenPanel(context);
  const replyUrl = "**/api/operator/tickets/*/reply";
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await panel.route(replyUrl, async (route) => {
    await held;
    await route.continue();
  });
  const text = "A reply on a slow network.";
  await replyField(panel).fill(text);
  await sendButton(panel).click();

  const other = SEED_ROWS[0].subject;
  await rowFor(panel, other).click();
  await expect(title(panel)).toHaveText(other);
  const otherId = ticketIdFromUrl(panel);
  expect(otherId).not.toBe(ticketId);

  const replied = panel.waitForResponse((response) =>
    response.url().endsWith("/reply"),
  );
  release();
  expect((await replied).status()).toBe(201);
  // Let the panel handle the response before the checks.
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toContainText("In progress");

  await expect(title(panel)).toHaveText(other);
  expect(ticketIdFromUrl(panel)).toBe(otherId);
  await expect(rowFor(panel, other)).toHaveAttribute("aria-current", "true");
  await expect(statusWith(panel, HINT)).toHaveCount(0);
  await expect(replyField(panel)).toHaveCount(0);

  // The reply was stored: it is there when the handoff is opened again.
  await rowFor(panel, HANDOFF_SUBJECT).click();
  await expect(title(panel)).toHaveText(HANDOFF_SUBJECT);
  await expect(
    conversationLog(panel).getByRole("listitem").filter({ hasText: text }),
  ).toHaveCount(1);
});

test("US-17b: a failed open keeps the current draft and its clientMessageId", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  const replyUrl = "**/api/operator/tickets/*/reply";
  const draft = "Reply after two failures.";
  const ids: string[] = [];
  let replyFails = true;
  await panel.route(replyUrl, async (route) => {
    ids.push(route.request().postDataJSON().clientMessageId);
    if (replyFails) await route.fulfill({ status: 503, json: { error: "x" } });
    else await route.continue();
  });
  await replyField(panel).fill(draft);
  await sendButton(panel).click();
  await expect(statusWith(panel, CHAT_ERROR)).toBeVisible();
  await expect(replyField(panel)).toHaveValue(draft);

  await panel.route("**/api/operator/tickets/*", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ status: 503, json: { error: "x" } })
      : route.continue(),
  );
  await rowFor(panel, SEED_ROWS[0].subject).click();
  await expect(
    pane(panel).getByRole("button", { name: "Try again", exact: true }),
  ).toBeVisible();
  await expect(title(panel)).toHaveText(HANDOFF_SUBJECT);
  await expect(replyField(panel)).toHaveValue(draft);
  await panel.unroute("**/api/operator/tickets/*");

  replyFails = false;
  await sendButton(panel).click();
  await expect(
    conversationLog(panel).getByRole("listitem").filter({ hasText: draft }),
  ).toHaveCount(1);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toMatch(UUID);
  expect(ids[1]).toBe(ids[0]);
});
