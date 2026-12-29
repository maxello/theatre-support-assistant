import { randomUUID } from "node:crypto";
import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type Request,
  type Route,
} from "./fixtures";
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
  // US-17c: a hidden tab does not poll, so only the operator's actions load.
  await hideTab(panel);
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
  // Divider lines: 24px between the band and the column while scrolled.
  expect(column!.y).toBeCloseTo(band!.y + band!.height + 24, 0);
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
        - button "Send"
  `);
  // The snapshot does not check a state it does not name.
  await expect(sendButton(panel)).toBeEnabled();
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
  // US-17c: a hidden tab does not poll, so only the operator's actions load.
  await hideTab(panel);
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
  // The failed open's and the failed reply's (round 3).
  await expect(
    pane(panel).getByRole("button", { name: "Try again", exact: true }),
  ).toHaveCount(2);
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

// US-17b preview fixes, round 3 (Decision log "US-17b preview fixes, round
// 3"; DESIGN.md §5.10, §5.11, §5.15; plan P1-P10).

const REPLY_URL = "**/api/operator/tickets/*/reply";
const isReply = (request: Request) =>
  new URL(request.url()).pathname.endsWith("/reply");
const backToChat = (page: Page) =>
  pane(page).getByRole("link", { name: "Back to chat", exact: true });

// A gate for page.route handlers: requests wait until `release`.
function gate() {
  let release = () => {};
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { opened, release: () => release() };
}

// Replies on the open handoff and follows "Back to chat" in the same tab.
async function replyAndGoToChat(panel: Page, text: string) {
  await replyField(panel).fill(text);
  await sendButton(panel).click();
  await expect(statusWith(panel, HINT)).toBeVisible();
  await backToChat(panel).click();
  await expect(panel).toHaveURL("/chat");
  await expect(
    chatLog(panel).filter({ hasText: HANDOFF_NOTICE }),
  ).toBeVisible();
}

const replyInLog = (page: Page, text: string) =>
  conversationLog(page).getByRole("listitem").filter({ hasText: text });

// The left and right edges of an element, in whole pixels.
async function edges(locator: Locator) {
  const box = await locator.boundingBox();
  return {
    left: Math.round(box!.x),
    right: Math.round(box!.x + box!.width),
  };
}

test("US-17b: Send stays enabled with an empty field, and an empty or whitespace-only submit does nothing", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  const replies: Request[] = [];
  panel.on("request", (request) => {
    if (isReply(request)) replies.push(request);
  });
  const messages = conversationLog(panel).getByRole("listitem");
  await expect(messages).toHaveCount(2);

  for (const blank of ["", "   "]) {
    await replyField(panel).fill(blank);
    await expect(sendButton(panel)).toBeEnabled();
    await sendButton(panel).click();
    await replyField(panel).press("Enter");
    await expect(replyField(panel)).toHaveValue(blank);
    await expect(sendButton(panel)).toBeEnabled();
  }
  await expect(messages).toHaveCount(2);
  expect(replies).toHaveLength(0);

  // A real reply: one request, and Send is disabled while it runs.
  const held = gate();
  await panel.route(REPLY_URL, async (route) => {
    await held.opened;
    await route.continue();
  });
  await replyField(panel).fill("Good evening.");
  await sendButton(panel).click();
  await expect(sendButton(panel)).toBeDisabled();
  held.release();
  await expect(messages).toHaveCount(3);
  await expect(sendButton(panel)).toBeEnabled();
  expect(replies).toHaveLength(1);
});

test("US-17b: at 1280px the chat and the panel share one 1024px column", async ({
  context,
}) => {
  const { chat, panel } = await handOffAndOpenPanel(context);
  await chat.setViewportSize({ width: 1280, height: 800 });
  await panel.setViewportSize({ width: 1280, height: 800 });
  // 1024px centred in 1280, less 16px of padding on each side.
  const column = { left: 144, right: 1136 };

  await expect(replyField(panel)).toBeVisible();
  expect(
    (await edges(header(panel).getByText("Operator", { exact: true }))).left,
  ).toBe(column.left);
  expect(
    (
      await edges(
        header(panel).getByRole("button", {
          name: "Sign out (operator)",
          exact: true,
        }),
      )
    ).right,
  ).toBe(column.right);
  expect(await edges(panel.getByText(BANNER_TEXT, { exact: true }))).toEqual(
    column,
  );
  expect((await edges(queue(panel))).left).toBe(column.left);
  const ticket = await edges(pane(panel));
  expect(ticket.right).toBe(column.right);
  // The composer fills the ticket column.
  expect(await edges(composer(panel))).toEqual(ticket);

  await chat.bringToFront();
  expect(
    (await edges(header(chat).getByText("Signed in as", { exact: true }))).left,
  ).toBe(column.left);
  expect(
    (
      await edges(
        header(chat).getByRole("button", { name: "Sign out", exact: true }),
      )
    ).right,
  ).toBe(column.right);
  expect(
    await edges(chat.getByRole("list", { name: "Messages", exact: true })),
  ).toEqual(column);
  // No role: the message slot (CSS only for what has no role).
  expect(await edges(chat.locator("form"))).toEqual(column);

  // The "You switched to" notice above the log.
  const other = await context.newPage();
  await other.goto("/");
  await other
    .getByRole("button", { name: "Sign in as James Whitaker", exact: true })
    .click();
  await expect(other).toHaveURL("/chat");
  await chat.bringToFront();
  await chat
    .getByRole("textbox", { name: "Your message", exact: true })
    .fill("Hello");
  await chat.getByRole("button", { name: "Send", exact: true }).click();
  const switched = statusWith(chat, "You switched to James Whitaker");
  await expect(switched).toBeVisible();
  expect(await edges(switched.locator(".surface"))).toEqual(column);
});

test("US-17b: browser back to the panel shows the sent reply without Refresh and does not sign in again", async ({
  context,
}) => {
  const logins: Request[] = [];
  context.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/demo-login") {
      logins.push(request);
    }
  });
  const { panel, ticketId } = await handOffAndOpenPanel(context);
  // Emma's and the operator's.
  expect(logins).toHaveLength(2);
  const text = "I am checking with the front desk.";
  await replyAndGoToChat(panel, text);

  await panel.goBack();
  await expect(title(panel)).toHaveText(HANDOFF_SUBJECT);
  expect(ticketIdFromUrl(panel)).toBe(ticketId);
  await expect(replyInLog(panel, text)).toHaveCount(1);
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toContainText("In progress");
  expect(logins).toHaveLength(2);
});

test("US-17b: browser back shows the ticket in the URL, never the one the page was first loaded with", async ({
  context,
}) => {
  const { panel, ticketId } = await handOffAndOpenPanel(context);
  const first = SEED_ROWS[0].subject;
  await rowFor(panel, first).click();
  await expect(title(panel)).toHaveText(first);
  // The page is now loaded with the seed ticket.
  await panel.reload();
  await expect(title(panel)).toHaveText(first);
  await rowFor(panel, HANDOFF_SUBJECT).click();
  await expect(title(panel)).toHaveText(HANDOFF_SUBJECT);
  const text = "The duty manager is on the way.";
  await replyAndGoToChat(panel, text);

  // Held, so the panel's first view after back can be checked.
  const held = gate();
  await panel.route("**/api/operator/**", async (route) => {
    await held.opened;
    await route.continue();
  });
  await panel.goBack();
  await expect(queue(panel)).toBeVisible();
  expect(ticketIdFromUrl(panel)).toBe(ticketId);
  await expect(title(panel).filter({ hasText: first })).toHaveCount(0);
  await expect(pane(panel)).toHaveAttribute("aria-busy", "true");
  held.release();

  await expect(title(panel)).toHaveText(HANDOFF_SUBJECT);
  await expect(replyInLog(panel, text)).toHaveCount(1);
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toHaveAttribute(
    "aria-current",
    "true",
  );
  expect(ticketIdFromUrl(panel)).toBe(ticketId);
});

test("US-17b: on a phone browser back shows the ticket view of a ticket opened from the queue", async ({
  context,
}) => {
  const chat = await context.newPage();
  await handOffAs(chat, "Emma Carter");
  const panel = await context.newPage();
  await panel.setViewportSize({ width: 360, height: 640 });
  // Loaded without a ticket.
  await openPanel(panel);
  await rowFor(panel, HANDOFF_SUBJECT).click();
  await expect(title(panel)).toHaveText(HANDOFF_SUBJECT);
  const ticketId = ticketIdFromUrl(panel);
  const text = "Please come to the box office.";
  await replyAndGoToChat(panel, text);

  await panel.goBack();
  await expect(title(panel)).toHaveText(HANDOFF_SUBJECT);
  await expect(title(panel)).toBeVisible();
  await expect(queue(panel)).toBeHidden();
  await expect(replyInLog(panel, text)).toHaveCount(1);
  expect(ticketIdFromUrl(panel)).toBe(ticketId);
});

test("US-17b: a first load makes no operator API requests; Refresh makes one for the queue and one for the ticket", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/operator/")) requests.push(pathname);
  });
  // US-17c: a hidden tab does not poll, so only the operator's actions load.
  await page.addInitScript(setVisibility, "hidden" as const);
  await openPanel(page);
  // The open proves the panel is hydrated; only its own request is there.
  await rowFor(page, SEED_ROWS[0].subject).click();
  await expect(title(page)).toHaveText(SEED_ROWS[0].subject);
  const ticketPath = `/api/operator/tickets/${ticketIdFromUrl(page)}`;
  expect(requests).toEqual([ticketPath]);

  requests.length = 0;
  await page.reload();
  expect(await page.evaluate(() => document.visibilityState)).toBe("hidden");
  await expect(title(page)).toHaveText(SEED_ROWS[0].subject);
  await refreshButton(page).click();
  await expect(statusWith(page, "Updated at")).toBeVisible();
  expect(requests).toEqual(["/api/operator/tickets", ticketPath]);
});

test("US-17b: after a send the return hint ends 24px above the composer", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await panel.setViewportSize({ width: 1280, height: 600 });
  await sendReplies(panel, 2);
  await panel.evaluate(() => window.scrollTo(0, 0));
  await replyField(panel).fill("The last reply.");
  await sendButton(panel).click();
  await expect(replyInLog(panel, "The last reply.")).toHaveCount(1);
  const hint = statusWith(panel, HINT);
  await expect(hint).toBeInViewport({ ratio: 1 });
  await expectGapAboveComposer(panel, hint);
});

// The element ends 24px above the composer band (rounding: under 1px).
async function expectGapAboveComposer(panel: Page, locator: Locator) {
  const box = await locator.boundingBox();
  const band = await composer(panel).boundingBox();
  const gap = band!.y - (box!.y + box!.height);
  expect(gap).toBeGreaterThanOrEqual(23);
  expect(gap).toBeLessThanOrEqual(25);
}

test("US-17b: a failed reply shows its error above the composer, and 'Try again' resends it with the same clientMessageId", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await panel.setViewportSize({ width: 1280, height: 600 });
  await sendReplies(panel, 2);
  await expect(statusWith(panel, HINT)).toBeVisible();

  const bodies: { clientMessageId: string; text: string }[] = [];
  await panel.route(REPLY_URL, async (route) => {
    bodies.push(route.request().postDataJSON());
    if (bodies.length === 1) {
      await route.fulfill({ status: 500, json: { error: "x" } });
    } else await route.continue();
  });
  const draft = "Your seats are confirmed.";
  await panel.evaluate(() => window.scrollTo(0, 0));
  await replyField(panel).fill(draft);
  await sendButton(panel).click();

  const error = statusWith(panel, CHAT_ERROR);
  await expect(error).toBeVisible();
  await expect(statusWith(panel, HINT)).toHaveCount(0);
  await expect(composer(panel).getByText(CHAT_ERROR)).toHaveCount(0);
  await expect(sendButton(panel)).toBeFocused();
  await expect(replyField(panel)).toHaveValue(draft);
  const last = await conversationLog(panel)
    .getByRole("listitem")
    .last()
    .boundingBox();
  const box = await error.boundingBox();
  expect(box!.y).toBeGreaterThanOrEqual(last!.y + last!.height);
  await expectGapAboveComposer(panel, error);

  await error.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(replyInLog(panel, draft)).toHaveCount(1);
  await expect(error).toHaveCount(0);
  await expect(statusWith(panel, HINT)).toBeVisible();
  await expect(replyField(panel)).toHaveValue("");
  await expect(replyField(panel)).toBeFocused();
  expect(bodies).toHaveLength(2);
  expect(bodies[0].clientMessageId).toMatch(UUID);
  expect(bodies[1]).toEqual(bodies[0]);
});

test("US-17b: a 409 reply error has no 'Try again'; emptying the draft or a new send removes the error", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  const held = gate();
  let calls = 0;
  await panel.route(REPLY_URL, async (route) => {
    calls += 1;
    if (calls <= 2) {
      await route.fulfill({
        status: 409,
        json: { error: "x", code: "ticket_resolved" },
      });
    } else if (calls === 3) {
      await route.fulfill({ status: 500, json: { error: "x" } });
    } else {
      await held.opened;
      await route.continue();
    }
  });
  const tryAgain = pane(panel).getByRole("button", {
    name: "Try again",
    exact: true,
  });
  await replyField(panel).fill("One moment.");
  await sendButton(panel).click();
  await expect(statusWith(panel, CHANGED)).toBeVisible();
  await expect(tryAgain).toHaveCount(0);
  // An edit keeps it; emptying the field removes it, and only whitespace
  // counts as empty (plan D4).
  await replyField(panel).fill("One");
  await expect(statusWith(panel, CHANGED)).toBeVisible();
  await replyField(panel).fill("");
  await expect(statusWith(panel, CHANGED)).toHaveCount(0);
  await replyField(panel).fill("One moment.");
  await sendButton(panel).click();
  await expect(statusWith(panel, CHANGED)).toBeVisible();
  await replyField(panel).fill("   ");
  await expect(statusWith(panel, CHANGED)).toHaveCount(0);

  await replyField(panel).fill("One moment, please.");
  await sendButton(panel).click();
  await expect(statusWith(panel, CHAT_ERROR)).toBeVisible();
  await expect(tryAgain).toBeVisible();
  await sendButton(panel).click();
  await expect(sendButton(panel)).toBeDisabled();
  await expect(statusWith(panel, CHAT_ERROR)).toHaveCount(0);
  held.release();
  await expect(replyInLog(panel, "One moment, please.")).toHaveCount(1);
});

test("US-17b: from lg the queue column starts level with the ticket and keeps 24px under the band while scrolled", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await panel.setViewportSize({ width: 1280, height: 600 });
  await sendReplies(panel, 3);
  await panel.evaluate(() => window.scrollTo(0, 0));
  const queueAtRest = await queue(panel).boundingBox();
  const paneAtRest = await pane(panel).boundingBox();
  expect(queueAtRest!.y).toBeCloseTo(paneAtRest!.y, 0);

  await panel.evaluate(scrollToEnd);
  await expect
    .poll(() => panel.evaluate(() => window.scrollY))
    .toBeGreaterThan(0);
  const band = await header(panel).boundingBox();
  const heading = await queue(panel)
    .getByRole("heading", { level: 2 })
    .boundingBox();
  expect(heading!.y - (band!.y + band!.height)).toBeCloseTo(24, 0);

  // The list scrolls to its last row, whole and within the window.
  await queue(panel)
    .getByRole("list")
    .evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(rows(panel).last()).toBeInViewport({ ratio: 1 });
});

test("US-17b: responses that arrive after leaving the panel change nothing in the chat", async ({
  context,
}) => {
  const { panel, ticketId } = await handOffAndOpenPanel(context);
  await replyField(panel).fill("Back in a moment.");
  await sendButton(panel).click();
  await expect(backToChat(panel)).toBeVisible();

  // US-17c: a hidden tab does not poll, so only the operator's actions load.
  await hideTab(panel);
  const requests: string[] = [];
  panel.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/operator/")) requests.push(pathname);
  });
  // A whole turn in the chat: a wrong navigation, asynchronous after a late
  // response, has happened by its end. Handed off, a message gets no reply:
  // the turn ends when Send is enabled again.
  const sendInChat = async (text: string) => {
    const send = panel.getByRole("button", { name: "Send", exact: true });
    const turn = response(/^\/api\/chat$/);
    await panel
      .getByRole("textbox", { name: "Your message", exact: true })
      .fill(text);
    await send.click();
    await turn;
    await expect(chatLog(panel).filter({ hasText: text })).toBeVisible();
    await expect(send).toBeEnabled();
  };
  const response = (path: RegExp) =>
    panel
      .waitForResponse((r) => path.test(new URL(r.url()).pathname))
      .then((r) => r.finished());

  // A refresh and an open are running when the operator leaves.
  const first = gate();
  await panel.route("**/api/operator/**", async (route) => {
    await first.opened;
    await route.continue();
  });
  await refreshButton(panel).click();
  await rowFor(panel, SEED_ROWS[0].subject).click();
  await expect.poll(() => requests.length).toBe(2);
  await backToChat(panel).click();
  await expect(panel).toHaveURL("/chat");
  await expect(
    chatLog(panel).filter({ hasText: HANDOFF_NOTICE }),
  ).toBeVisible();
  const answered = Promise.all([
    response(/\/operator\/tickets$/),
    response(/\/operator\/tickets\/.+/),
  ]);
  first.release();
  await answered;
  await sendInChat("Is anyone there?");
  await expect(panel).toHaveURL("/chat");
  // The refresh does not go on to load the ticket.
  expect(requests).toHaveLength(2);
  await panel.unroute("**/api/operator/**");

  // The reload after browser back, left before it is answered with a 401.
  const second = gate();
  await panel.route("**/api/operator/**", async (route) => {
    await second.opened;
    await route.fulfill({ status: 401, json: { error: "Unauthorized" } });
  });
  await panel.goBack();
  await expect(queue(panel)).toBeVisible();
  expect(ticketIdFromUrl(panel)).toBe(ticketId);
  await expect.poll(() => requests.length).toBe(3);
  await panel.goForward();
  await expect(panel).toHaveURL("/chat");
  await expect(
    chatLog(panel).filter({ hasText: HANDOFF_NOTICE }),
  ).toBeVisible();
  const refused = response(/\/operator\/tickets$/);
  second.release();
  await refused;
  await sendInChat("Hello again.");
  await expect(panel).toHaveURL("/chat");
  expect(requests).toHaveLength(3);
});

// US-17b round 3 review (plan file, "Review fixes (round 3)").

const QUEUE_URL = "**/api/operator/tickets";
const tryAgainInPane = (page: Page) =>
  pane(page).getByRole("button", { name: "Try again", exact: true });

test("US-17b: 'Try again' replays a 10th reply that was stored but whose response was lost", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await sendReplies(panel, 9);
  const bodies: { clientMessageId: string; text: string }[] = [];
  await panel.route(REPLY_URL, async (route) => {
    bodies.push(route.request().postDataJSON());
    if (bodies.length === 1) {
      // Stored by the server; the browser sees a failure.
      expect((await route.fetch()).status()).toBe(201);
      await route.fulfill({ status: 500, json: { error: "x" } });
    } else await route.continue();
  });
  const text = "The tenth and last reply.";
  await replyField(panel).fill(text);
  await sendButton(panel).click();
  const error = statusWith(panel, CHAT_ERROR);
  await expect(error).toBeVisible();

  await refreshButton(panel).click();
  await expect(composer(panel)).toContainText("10 of 10 replies");
  await expect(replyInLog(panel, text)).toHaveCount(1);

  await tryAgainInPane(panel).click();
  await expect(error).toHaveCount(0);
  await expect(statusWith(panel, HINT)).toBeVisible();
  await expect(replyInLog(panel, text)).toHaveCount(1);
  expect(bodies).toHaveLength(2);
  expect(bodies[0].clientMessageId).toMatch(UUID);
  expect(bodies[1].clientMessageId).toBe(bodies[0].clientMessageId);
});

test("US-17b: a ticket opened while Refresh waits for the queue stays, and the first ticket is not requested", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await panel.setViewportSize({ width: 1280, height: 800 });
  // US-17c: a hidden tab does not poll, so only the operator's actions load.
  await hideTab(panel);
  const loaded: string[] = [];
  panel.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/operator/tickets/")) loaded.push(pathname);
  });
  const held = gate();
  await panel.route(QUEUE_URL, async (route) => {
    await held.opened;
    await route.continue();
  });
  const queueRequested = panel.waitForRequest(QUEUE_URL);
  await refreshButton(panel).click();
  await queueRequested;
  const other = SEED_ROWS[0].subject;
  await rowFor(panel, other).click();
  await expect(title(panel)).toHaveText(other);
  held.release();

  await expect(statusWith(panel, "Updated at")).toBeVisible();
  await expect(pane(panel)).toHaveAttribute("aria-busy", "false");
  expect(loaded).toEqual([`/api/operator/tickets/${ticketIdFromUrl(panel)}`]);
  await expect(title(panel)).toHaveText(other);
});

test("US-17b: browser back with a failing queue shows the refresh error, and the ticket column its own 'Try again'", async ({
  context,
}) => {
  const { panel, ticketId } = await handOffAndOpenPanel(context);
  const first = SEED_ROWS[0].subject;
  await rowFor(panel, first).click();
  await expect(title(panel)).toHaveText(first);
  // The page is now loaded with the seed ticket.
  await panel.reload();
  await expect(title(panel)).toHaveText(first);
  await rowFor(panel, HANDOFF_SUBJECT).click();
  await expect(title(panel)).toHaveText(HANDOFF_SUBJECT);
  const text = "I will meet you at the door.";
  await replyAndGoToChat(panel, text);

  await panel.route(QUEUE_URL, (route) =>
    route.fulfill({ status: 500, json: { error: "x" } }),
  );
  await panel.goBack();
  // The refresh error comes first on the page, above the banner.
  const errors = statusWith(panel, CHAT_ERROR);
  await expect(errors.first()).toBeVisible();
  await expect(pane(panel)).toHaveAttribute("aria-busy", "false");
  await expect(tryAgainInPane(panel)).toBeVisible();
  await expect(errors).toHaveCount(2);

  await tryAgainInPane(panel).click();
  await expect(title(panel)).toHaveText(HANDOFF_SUBJECT);
  await expect(replyInLog(panel, text)).toHaveCount(1);
  await expect(tryAgainInPane(panel)).toHaveCount(0);
  expect(ticketIdFromUrl(panel)).toBe(ticketId);
});

test("US-17b: a send that fails after the field was emptied shows its error without 'Try again' until something is typed", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  const held = gate();
  await panel.route(REPLY_URL, async (route) => {
    await held.opened;
    await route.fulfill({ status: 500, json: { error: "x" } });
  });
  await replyField(panel).fill("One moment.");
  await sendButton(panel).click();
  await expect(sendButton(panel)).toBeDisabled();
  await replyField(panel).fill("");
  held.release();

  const error = statusWith(panel, CHAT_ERROR);
  await expect(error).toBeVisible();
  await expect(tryAgainInPane(panel)).toHaveCount(0);
  await replyField(panel).fill("One moment, please.");
  await expect(tryAgainInPane(panel)).toBeVisible();
  await expect(error).toBeVisible();
});

test("US-17b: a sign-out answered after leaving the panel does not take the chat to the login screen", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await replyField(panel).fill("Back in a moment.");
  await sendButton(panel).click();
  await expect(backToChat(panel)).toBeVisible();

  const held = gate();
  await panel.route("**/api/logout", async (route) => {
    await held.opened;
    await route.continue();
  });
  const requested = panel.waitForRequest("**/api/logout");
  await header(panel)
    .getByRole("button", { name: "Sign out (operator)", exact: true })
    .click();
  await requested;
  await backToChat(panel).click();
  await expect(panel).toHaveURL("/chat");
  await expect(
    chatLog(panel).filter({ hasText: HANDOFF_NOTICE }),
  ).toBeVisible();
  const answered = panel.waitForResponse("**/api/logout");
  held.release();
  expect((await answered).ok()).toBe(true);

  // A whole turn in the chat: a wrong navigation has happened by its end
  // (handed off, a message gets no reply; Send is enabled again).
  const send = panel.getByRole("button", { name: "Send", exact: true });
  const turn = panel.waitForResponse("**/api/chat");
  await panel
    .getByRole("textbox", { name: "Your message", exact: true })
    .fill("Is anyone there?");
  await send.click();
  await (await turn).finished();
  await expect(
    chatLog(panel).filter({ hasText: "Is anyone there?" }),
  ).toBeVisible();
  await expect(send).toBeEnabled();
  await expect(panel).toHaveURL("/chat");
});

// US-17b divider lines (DESIGN.md §5.15 "Divider lines", "Queue column",
// §5.10 "Error"; Decision log "US-17b divider lines"). The lines have no
// role, so they are found by what is drawn: a solid border in the paper
// colour on exactly one side of an element. Boxes (tags, the composer's
// slot) have four. Positions are relative to the document.

interface DividerLine {
  axis: "horizontal" | "vertical";
  x: number;
  y: number;
  length: number;
  thickness: number;
}

const dividerLines = (page: Page): Promise<DividerLine[]> =>
  page.getByRole("main").evaluate((main) => {
    const PAPER = "rgb(243, 233, 215)";
    const lines: DividerLine[] = [];
    for (const el of [main, ...main.querySelectorAll("*")]) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const style = getComputedStyle(el);
      const drawn = (["top", "right", "bottom", "left"] as const).filter(
        (side) =>
          parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0,
      );
      if (drawn.length !== 1) continue;
      const [side] = drawn;
      if (
        style.getPropertyValue(`border-${side}-color`) !== PAPER ||
        style.getPropertyValue(`border-${side}-style`) !== "solid"
      ) {
        continue;
      }
      const thickness = parseFloat(
        style.getPropertyValue(`border-${side}-width`),
      );
      const horizontal = side === "top" || side === "bottom";
      lines.push({
        axis: horizontal ? "horizontal" : "vertical",
        x: scrollX + (side === "right" ? box.right - thickness : box.left),
        y: scrollY + (side === "bottom" ? box.bottom - thickness : box.top),
        length: horizontal ? box.width : box.height,
        thickness,
      });
    }
    return lines;
  });

// The two lines; fails if there are others or one is missing.
async function bothLines(page: Page) {
  const lines = await dividerLines(page);
  expect(lines.map((line) => line.axis).sort()).toEqual([
    "horizontal",
    "vertical",
  ]);
  return {
    horizontal: lines.find((line) => line.axis === "horizontal")!,
    vertical: lines.find((line) => line.axis === "vertical")!,
  };
}

function expectPx(actual: number, expected: number, what: string) {
  expect(
    Math.abs(actual - expected),
    `${what}: ${actual}px, expected ${expected}px`,
  ).toBeLessThanOrEqual(1);
}

async function boxOf(locator: Locator) {
  return (await locator.boundingBox())!;
}
const bottomOf = (box: { y: number; height: number }) => box.y + box.height;

test("US-17b: at 1280px every gap around the divider lines is 24px, at rest, scrolled and with a refresh error", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await panel.setViewportSize({ width: 1280, height: 600 });
  await sendReplies(panel, 3);
  await panel.evaluate(() => window.scrollTo(0, 0));
  const banner = panel.getByText(BANNER_TEXT, { exact: true });
  const heading = queue(panel).getByRole("heading", { level: 2 });
  const error = statusWith(panel, CHAT_ERROR);

  const expectBannerToColumns = async () => {
    const { horizontal } = await bothLines(panel);
    const below = horizontal.y + horizontal.thickness;
    expectPx(horizontal.y - bottomOf(await boxOf(banner)), 24, "banner-line");
    expectPx((await boxOf(heading)).y - below, 24, "line-queue");
    expectPx((await boxOf(pane(panel))).y - below, 24, "line-ticket");
  };
  const expectSides = async () => {
    const { vertical } = await bothLines(panel);
    const filter = await boxOf(typeFilter(panel));
    const ticket = await boxOf(pane(panel));
    expectPx(vertical.x - (filter.x + filter.width), 24, "queue-line");
    expectPx(
      ticket.x - (vertical.x + vertical.thickness),
      24,
      "vertical line-ticket",
    );
  };
  const band = async () => bottomOf(await boxOf(header(panel)));

  // At rest.
  expect(await panel.evaluate(() => window.scrollY)).toBe(0);
  expectPx((await boxOf(banner)).y - (await band()), 24, "band-banner");
  await expectBannerToColumns();
  await expectSides();

  // Scrolled: the queue column sticks under the band.
  await panel.evaluate(scrollToEnd);
  await expect
    .poll(() => panel.evaluate(() => window.scrollY))
    .toBeGreaterThan(0);
  expectPx((await boxOf(heading)).y - (await band()), 24, "band-queue");
  await expectSides();

  // A failed refresh on the scrolled page: the error stops 24px under the
  // band, not flush with it.
  await panel.route(QUEUE_URL, (route) =>
    route.fulfill({ status: 500, json: { error: "x" } }),
  );
  await refreshButton(panel).click();
  await expect(error).toBeInViewport({ ratio: 1 });
  expectPx((await boxOf(error)).y - (await band()), 24, "band-error");
  expectPx(
    (await boxOf(banner)).y - bottomOf(await boxOf(error)),
    24,
    "error-banner",
  );
  await expectBannerToColumns();
  await expectSides();
});

test("US-17b: at 1280px a line under the banner spans the column and a line between queue and ticket reaches the page's bottom", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  const expectLines = async () => {
    const { horizontal, vertical } = await bothLines(panel);
    expect(horizontal.thickness).toBe(1);
    expect(vertical.thickness).toBe(1);
    expectPx(horizontal.x, 144, "horizontal line's left end");
    expectPx(horizontal.x + horizontal.length, 1136, "its right end");
    expectPx(vertical.y, horizontal.y, "vertical line's top");
    expectPx(
      vertical.y + vertical.length,
      await panel.evaluate(() => document.documentElement.scrollHeight),
      "vertical line's bottom",
    );
  };

  // A short ticket in a tall window: the page's bottom is the window's.
  await panel.setViewportSize({ width: 1280, height: 1400 });
  await expect(replyField(panel)).toBeVisible();
  expect(await panel.evaluate(pageScrolls)).toBe(false);
  await expectLines();

  // A long ticket: the page scrolls.
  await panel.setViewportSize({ width: 1280, height: 600 });
  await sendReplies(panel, 3);
  await panel.evaluate(() => window.scrollTo(0, 0));
  expect(await panel.evaluate(pageScrolls)).toBe(true);
  await expectLines();
});

test("US-17b: below lg there are no divider lines, in either view", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  // From lg they are there, so an empty result below means "no lines".
  await panel.setViewportSize({ width: 1024, height: 768 });
  await bothLines(panel);

  await panel.setViewportSize({ width: 1023, height: 768 });
  await expect(backToQueue(panel)).toBeVisible();
  expect(await dividerLines(panel)).toEqual([]);
  await backToQueue(panel).click();
  await expect(queue(panel)).toBeVisible();
  await expect(rows(panel).first()).toBeVisible();
  expect(await dividerLines(panel)).toEqual([]);
});

test("US-17b: the queue rows have the filters' left and right edges and start 16px below them", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  const expectRowEdges = async (where: string) => {
    const row = await boxOf(rows(panel).first().getByRole("button"));
    const status = await boxOf(statusFilter(panel));
    const type = await boxOf(typeFilter(panel));
    expect(row.x, `${where}: left edge`).toBeCloseTo(status.x, 0);
    expect(row.x + row.width, `${where}: right edge`).toBeCloseTo(
      type.x + type.width,
      0,
    );
    expectPx(row.y - bottomOf(status), 16, `${where}: filters-first row`);
  };
  // From lg the list's own box reaches 5px past the rows on the left (the
  // focus ring) and up to the divider line on the right (a scrollbar).
  const expectListReach = async (where: string) => {
    const list = await boxOf(queue(panel).getByRole("list"));
    const row = await boxOf(rows(panel).first().getByRole("button"));
    const { vertical } = await bothLines(panel);
    expectPx(row.x - list.x, 5, `${where}: list's reach on the left`);
    expectPx(list.x + list.width, vertical.x, `${where}: list's right edge`);
  };
  const listOverflows = () =>
    queue(panel)
      .getByRole("list")
      .evaluate((el) => el.scrollHeight > el.clientHeight);

  await panel.setViewportSize({ width: 1280, height: 1400 });
  await expect(rows(panel)).toHaveCount(SEED_ROWS.length + 1);
  expect(await listOverflows()).toBe(false);
  await expectRowEdges("1280px");
  await expectListReach("1280px");

  await panel.setViewportSize({ width: 1280, height: 600 });
  expect(await listOverflows()).toBe(true);
  await expectRowEdges("1280px, overflowing list");
  await expectListReach("1280px, overflowing list");

  await panel.setViewportSize({ width: 360, height: 640 });
  await backToQueue(panel).click();
  await expect(rows(panel).first()).toBeVisible();
  await expectRowEdges("360px");
});

test("US-17b: the panel's error frame draws both lines inside its box", async ({
  page,
}) => {
  await openPanel(page);
  await page.route(QUEUE_URL, (route) =>
    route.fulfill({ status: 500, json: { error: "x" } }),
  );
  await refreshButton(page).click();
  const text = page.getByRole("main").getByText(CHAT_ERROR, { exact: true });
  await expect(text).toBeVisible();
  expect(await text.locator("..").evaluate(frameLines)).toEqual(FRAME_INSIDE);
});

// The error frame's two lines; `reach` is how far the outline goes past the
// box (negative: inside it).
const frameLines = (el: Element) => {
  const style = getComputedStyle(el);
  return {
    border: `${style.borderTopStyle} ${style.borderTopWidth}`,
    outline: `${style.outlineStyle} ${style.outlineWidth}`,
    reach: parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth),
  };
};
const FRAME_INSIDE = { border: "solid 1px", outline: "solid 1px", reach: -4 };

// Below lg the composer looks like the chat's: a band across the window and
// the slot 16px from its edges; from lg the band fills the ticket column.
test("US-17b: below lg the reply composer spans the window with its slot where the chat's is; from lg it fills the ticket column", async ({
  context,
}) => {
  const { chat, panel } = await handOffAndOpenPanel(context);
  // No role: the forms have no accessible name.
  const slot = composer(panel).locator("form");
  const chatSlot = chat.locator("form").filter({
    has: chat.getByRole("textbox", { name: "Your message", exact: true }),
  });
  const fits = () =>
    document.documentElement.scrollWidth <=
    document.documentElement.clientWidth;
  for (const width of [360, 768, 1023]) {
    await panel.setViewportSize({ width, height: 740 });
    await chat.setViewportSize({ width, height: 740 });
    expect(await edges(composer(panel)), `${width}px: the band`).toEqual({
      left: 0,
      right: width,
    });
    expect(await edges(slot), `${width}px: the slot`).toEqual(
      await edges(chatSlot),
    );
    expect(await panel.evaluate(fits), `${width}px: no sideways scroll`).toBe(
      true,
    );
  }

  await panel.setViewportSize({ width: 1024, height: 740 });
  await expect(queue(panel)).toBeVisible();
  expect(await edges(composer(panel)), "1024px: the band").toEqual(
    await edges(pane(panel)),
  );
  expect(await panel.evaluate(fits), "1024px: no sideways scroll").toBe(true);
});

// US-17c: polling (SPEC §5.6; Decision log "US-17c scope"; DESIGN.md §5.15
// "Polling"; plan E1-E14). No sleeps: a test waits for poll requests, and
// where nothing may happen another tab's polls are the clock.

// Overrides the page's visibility; hidden, the panel does not poll.
const setVisibility = (state: "hidden" | "visible") => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
};
const hideTab = (page: Page) => page.evaluate(setVisibility, "hidden" as const);
const showTab = (page: Page) =>
  page.evaluate(setVisibility, "visible" as const);

const QUEUE_PATH = /^\/api\/operator\/tickets$/;
const TICKET_PATH = /^\/api\/operator\/tickets\/[^/]+$/;
const ANY_OPERATOR_PATH = /^\/api\/operator\//;
const CHAT_POLL_PATH = /^\/api\/conversations\/[^/]+\/messages$/;

// Counts the page's requests to a path from now on.
function watchRequests(page: Page, path: RegExp) {
  let count = 0;
  page.on("request", (request) => {
    if (path.test(new URL(request.url()).pathname)) count += 1;
  });
  return {
    count: () => count,
    // `n` more requests.
    more: async (n: number) => {
      const from = count;
      await expect
        .poll(() => count - from, {
          ...POLL_WAIT,
          message: `${n} more requests to ${path}`,
        })
        .toBeGreaterThanOrEqual(n);
    },
  };
}

// One poll at a time: a second one starts only after the first was handled.
const pollApplied = (page: Page) => watchRequests(page, QUEUE_PATH).more(2);

const headerTime = (page: Page) =>
  header(page).getByText(/^Updated at \d\d:\d\d$/);
const NEW_TICKET = "New ticket in the queue.";
const NEW_MESSAGE = "New message from Emma Carter.";

// Records what is put into a status from now on, polling's sentences only.
async function recordAnnouncements(page: Page) {
  await page.evaluate(() => {
    const said: string[] = [];
    (window as unknown as { said: string[] }).said = said;
    new MutationObserver((records) => {
      for (const { type, target, addedNodes } of records) {
        const element =
          target instanceof Element ? target : target.parentElement;
        if (!element?.closest('[role="status"]')) continue;
        const nodes = type === "characterData" ? [target] : [...addedNodes];
        for (const node of nodes) {
          const text = node.textContent ?? "";
          if (text.startsWith("New ")) said.push(text);
        }
      }
    }).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
  return () =>
    page.evaluate(() => (window as unknown as { said: string[] }).said);
}

// A customer message in a handed-off chat: stored, with no reply.
async function writeInChat(chat: Page, text: string) {
  const send = chat.getByRole("button", { name: "Send", exact: true });
  const turn = chat.waitForResponse("**/api/chat");
  await chat
    .getByRole("textbox", { name: "Your message", exact: true })
    .fill(text);
  await send.click();
  await (await turn).finished();
  await expect(chatLog(chat).filter({ hasText: text })).toBeVisible();
  await expect(send).toBeEnabled();
}

// The same ticket in a second panel tab of the same operator.
async function secondPanel(context: BrowserContext, ticketId: string) {
  const other = await context.newPage();
  await other.goto(`/operator?ticket=${ticketId}`);
  await expect(title(other)).toHaveText(HANDOFF_SUBJECT);
  await expect(refreshButton(other)).toBeEnabled();
  return other;
}

test("US-17c: a new handoff appears first in the queue without Refresh, is announced once, and the filters stay", async ({
  context,
}) => {
  const panel = await context.newPage();
  await openPanel(panel);
  await typeFilter(panel).selectOption({ label: "Handoffs" });
  await expect(rows(panel)).toHaveCount(0);
  const said = await recordAnnouncements(panel);

  const chat = await context.newPage();
  await handOffAs(chat, "Olivia Bennett");
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toHaveCount(1, POLL_WAIT);
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toContainText("Olivia Bennett");
  await expect(typeFilter(panel)).toHaveValue("handoff");
  expect(await said()).toEqual([NEW_TICKET]);
  // A poll moves the visible time and never fills the status.
  await expect(headerTime(panel)).toBeVisible();
  await expect(header(panel).getByRole("status")).toHaveText("");

  await typeFilter(panel).selectOption({ label: "All" });
  await expect(rows(panel)).toHaveCount(SEED_ROWS.length + 1);
  await expect(rows(panel).first()).toContainText(HANDOFF_SUBJECT);

  await refreshButton(panel).click();
  await expect(header(panel).getByRole("status")).toHaveText(
    /^Updated at \d\d:\d\d$/,
  );
  expect(await said()).toEqual([NEW_TICKET]);
});

test("US-17c: customer messages appear in the open ticket, each announced once; the operator's reply and opening a ticket are not", async ({
  context,
}) => {
  const { chat, panel } = await handOffAndOpenPanel(context);
  const said = await recordAnnouncements(panel);
  await replyField(panel).fill("I am on my way.");
  await sendButton(panel).click();
  await expect(replyInLog(panel, "I am on my way.")).toHaveCount(1);

  await writeInChat(chat, "Thank you, I will wait.");
  await expect(replyInLog(panel, "Thank you, I will wait.")).toHaveCount(
    1,
    POLL_WAIT,
  );
  expect(await said()).toEqual([NEW_MESSAGE]);
  // The next poll brings the first message again.
  await writeInChat(chat, "By the main door.");
  await expect(replyInLog(panel, "By the main door.")).toHaveCount(
    1,
    POLL_WAIT,
  );
  expect(await said()).toEqual([NEW_MESSAGE, NEW_MESSAGE]);
  await expect(conversationLog(panel).getByRole("listitem")).toHaveCount(5);

  await rowFor(panel, SEED_ROWS[0].subject).click();
  await expect(title(panel)).toHaveText(SEED_ROWS[0].subject);
  await rowFor(panel, HANDOFF_SUBJECT).click();
  await expect(title(panel)).toHaveText(HANDOFF_SUBJECT);
  expect(await said()).toHaveLength(2);
});

test("US-17c: a ticket resolved in a second tab loses its composer and actions, and focus goes to its title", async ({
  context,
}) => {
  const { panel, ticketId } = await handOffAndOpenPanel(context);
  await replyField(panel).fill("One moment.");
  await expect(replyField(panel)).toBeFocused();
  const other = await secondPanel(context, ticketId);
  await resolveButton(other).click();
  await expect(cancelButton(other)).toBeVisible();
  await resolveButton(other).click();
  await expect(pane(other)).toContainText("Resolved just now by Sam Reed.");

  await expect(replyField(panel)).toHaveCount(0, POLL_WAIT);
  await expect(resolveButton(panel)).toHaveCount(0);
  await expect(markInProgress(panel)).toHaveCount(0);
  await expect(pane(panel)).toContainText(
    /Resolved (just now|1 minute ago) by Sam Reed\. The conversation is back with the assistant\./,
  );
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toContainText("Resolved");
  await expect(title(panel)).toBeFocused();
  expect(ticketIdFromUrl(panel)).toBe(ticketId);
});

// A poll that read the data before an action and is answered after it. Its
// queue response arrives at once; the ticket's is fetched from the server
// now and delivered by `deliver`. From then on later polls wait at their
// queue request, so a wrongly applied old response would stay visible.
async function holdPoll(panel: Page, ticketId: string) {
  const old = gate();
  const end = gate();
  let held = false;
  let delivered = false;
  let waiting = 0;
  await panel.route(QUEUE_URL, async (route) => {
    if (delivered) {
      waiting += 1;
      await end.opened;
    }
    await route.continue();
  });
  await panel.route(`**/api/operator/tickets/${ticketId}`, async (route) => {
    if (held) return route.continue();
    const response = await route.fetch();
    held = true;
    await old.opened;
    await route.fulfill({ response });
  });
  await expect
    .poll(() => held, { ...POLL_WAIT, message: "a poll of the open ticket" })
    .toBe(true);
  return {
    // The next poll's request shows that the old response was handled.
    deliver: async () => {
      delivered = true;
      old.release();
      await expect
        .poll(() => waiting, { ...POLL_WAIT, message: "the next poll" })
        .toBeGreaterThan(0);
    },
    end: async () => {
      end.release();
      await panel.unrouteAll({ behavior: "ignoreErrors" });
    },
  };
}

test("US-17c: a poll answered after a reply does not undo it", async ({
  context,
}) => {
  const { panel, ticketId } = await handOffAndOpenPanel(context);
  const poll = await holdPoll(panel, ticketId);
  const text = "Good evening, I can help.";
  await replyField(panel).fill(text);
  await sendButton(panel).click();
  await expect(replyInLog(panel, text)).toHaveCount(1);
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toContainText("In progress");
  await poll.deliver();
  await expect(replyInLog(panel, text)).toHaveCount(1);
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toContainText("In progress");
  await expect(markInProgress(panel)).toHaveCount(0);
  await expect(statusWith(panel, HINT)).toBeVisible();
  await poll.end();
});

test("US-17c: a poll answered after a status change does not undo it", async ({
  context,
}) => {
  const { panel, ticketId } = await handOffAndOpenPanel(context);
  const poll = await holdPoll(panel, ticketId);
  await markInProgress(panel).click();
  await expect(markInProgress(panel)).toHaveCount(0);
  await poll.deliver();
  await expect(markInProgress(panel)).toHaveCount(0);
  await expect(resolveButton(panel)).toBeVisible();
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toContainText("In progress");
  await poll.end();
});

test("US-17c: a poll answered after another ticket was opened does not bring the first one back", async ({
  context,
}) => {
  const { panel, ticketId } = await handOffAndOpenPanel(context);
  const poll = await holdPoll(panel, ticketId);
  const other = SEED_ROWS[0].subject;
  await rowFor(panel, other).click();
  await expect(title(panel)).toHaveText(other);
  await poll.deliver();
  await expect(title(panel)).toHaveText(other);
  await expect(rowFor(panel, other)).toHaveAttribute("aria-current", "true");
  expect(ticketIdFromUrl(panel)).not.toBe(ticketId);
  await poll.end();
});

test("US-17c: a poll answered after Refresh does not remove what Refresh brought", async ({
  context,
}) => {
  const { chat, panel, ticketId } = await handOffAndOpenPanel(context);
  const poll = await holdPoll(panel, ticketId);
  const text = "Is anyone there?";
  await writeInChat(chat, text);
  await refreshButton(panel).click();
  await expect(replyInLog(panel, text)).toHaveCount(1);
  await poll.deliver();
  await expect(replyInLog(panel, text)).toHaveCount(1);
  await poll.end();
});

test("US-17c: a poll that brings a message keeps the draft, focus, confirm step, tool calls, hint, filter and URL", async ({
  context,
}) => {
  const { chat, panel, ticketId } = await handOffAndOpenPanel(context);
  await replyField(panel).fill("Good evening.");
  await sendButton(panel).click();
  await expect(statusWith(panel, HINT)).toBeVisible();
  await typeFilter(panel).selectOption({ label: "Handoffs" });
  await details(panel).first().locator("summary").click();
  await resolveButton(panel).click();
  await expect(cancelButton(panel)).toBeFocused();
  const draft = "A draft in progress";
  await replyField(panel).fill(draft);
  await expect(replyField(panel)).toBeFocused();

  await writeInChat(chat, "Hello again.");
  await expect(replyInLog(panel, "Hello again.")).toHaveCount(1, POLL_WAIT);
  await expect(replyField(panel)).toHaveValue(draft);
  await expect(replyField(panel)).toBeFocused();
  await expect(cancelButton(panel)).toBeVisible();
  await expect(details(panel).first()).toHaveAttribute("open", "");
  await expect(statusWith(panel, HINT)).toBeVisible();
  await expect(typeFilter(panel)).toHaveValue("handoff");
  await expect(rows(panel)).toHaveCount(1);
  expect(ticketIdFromUrl(panel)).toBe(ticketId);
});

test("US-17c: after a poll a failed reply is resent with the same clientMessageId", async ({
  context,
}) => {
  const { chat, panel } = await handOffAndOpenPanel(context);
  const ids: string[] = [];
  await panel.route(REPLY_URL, async (route) => {
    ids.push(route.request().postDataJSON().clientMessageId);
    if (ids.length === 1) {
      await route.fulfill({ status: 500, json: { error: "x" } });
    } else await route.continue();
  });
  const draft = "Your seats are safe.";
  await replyField(panel).fill(draft);
  await sendButton(panel).click();
  await expect(statusWith(panel, CHAT_ERROR)).toBeVisible();

  await writeInChat(chat, "Hello again.");
  await expect(replyInLog(panel, "Hello again.")).toHaveCount(1, POLL_WAIT);
  await expect(statusWith(panel, CHAT_ERROR)).toBeVisible();
  await expect(replyField(panel)).toHaveValue(draft);
  await tryAgainInPane(panel).click();
  await expect(replyInLog(panel, draft)).toHaveCount(1);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toMatch(UUID);
  expect(ids[1]).toBe(ids[0]);
});

test("US-17c: a focused queue row keeps focus when a change made in a second tab moves it", async ({
  context,
}) => {
  const { panel, ticketId } = await handOffAndOpenPanel(context);
  await expect(rows(panel).first()).toContainText(HANDOFF_SUBJECT);
  await rowFor(panel, HANDOFF_SUBJECT).focus();
  const other = await secondPanel(context, ticketId);
  await markInProgress(other).click();
  await expect(markInProgress(other)).toHaveCount(0);

  await expect(rows(panel).first()).toContainText(
    SEED_ROWS[0].subject,
    POLL_WAIT,
  );
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toContainText("In progress");
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toBeFocused();
});

test("US-17c: scrolled to its end the page stays at its end when a message arrives; scrolled up it does not move", async ({
  context,
}) => {
  const { chat, panel } = await handOffAndOpenPanel(context);
  await panel.setViewportSize({ width: 1280, height: 600 });
  await sendReplies(panel, 2);
  await panel.evaluate(scrollToEnd);
  const scrollY = () => panel.evaluate(() => window.scrollY);
  const toEnd = () =>
    panel.evaluate(
      () =>
        document.documentElement.scrollHeight -
        window.innerHeight -
        window.scrollY,
    );
  await expect.poll(toEnd).toBeLessThanOrEqual(1);
  const before = await scrollY();
  expect(before).toBeGreaterThan(0);

  await writeInChat(chat, "The first message.");
  await expect(replyInLog(panel, "The first message.")).toHaveCount(
    1,
    POLL_WAIT,
  );
  await expect.poll(toEnd).toBeLessThanOrEqual(1);
  expect(await scrollY()).toBeGreaterThan(before);

  await panel.evaluate(() => window.scrollTo(0, 100));
  await expect.poll(scrollY).toBe(100);
  await writeInChat(chat, "The second message.");
  await expect(replyInLog(panel, "The second message.")).toHaveCount(
    1,
    POLL_WAIT,
  );
  expect(await scrollY()).toBe(100);
});

test("US-17c: a running poll shows no busy state, and a failed one shows nothing", async ({
  page,
}) => {
  await openPanel(page);
  await rowFor(page, SEED_ROWS[0].subject).click();
  await expect(title(page)).toHaveText(SEED_ROWS[0].subject);
  const held = gate();
  await page.route(QUEUE_URL, async (route) => {
    await held.opened;
    await route.fulfill({ status: 500, json: { error: "x" } });
  });
  const polls = watchRequests(page, QUEUE_PATH);
  await polls.more(1);
  await expect(refreshButton(page)).toBeEnabled();
  await expect(pane(page)).toHaveAttribute("aria-busy", "false");
  held.release();
  // The next request: the failure was handled.
  await polls.more(1);
  await expect(page.getByText(CHAT_ERROR)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(SEED_ROWS.length);
  await expect(title(page)).toHaveText(SEED_ROWS[0].subject);
});

test("US-17c: a poll whose ticket request fails shows nothing and does not move the time; the next successful poll moves it", async ({
  context,
}) => {
  const { panel, ticketId } = await handOffAndOpenPanel(context);
  const first = gate();
  const second = gate();
  let asked = 0;
  await panel.route(`**/api/operator/tickets/${ticketId}`, async (route) => {
    asked += 1;
    if (asked === 1) {
      await first.opened;
      await route.fulfill({ status: 503, json: { error: "x" } });
    } else {
      await second.opened;
      await route.continue();
    }
  });
  const tickets = watchRequests(panel, TICKET_PATH);
  await tickets.more(1);
  await expect(refreshButton(panel)).toBeEnabled();
  await expect(pane(panel)).toHaveAttribute("aria-busy", "false");
  await expect(headerTime(panel)).toBeVisible();
  const before = await headerTime(panel).innerText();
  const opened = pane(panel).getByRole("definition").nth(1);
  await expect(opened).toHaveText(/just now|1 minute ago/);

  // The page's clock moves on by 5 minutes; its timers keep running.
  const later = new Date(Date.now() + 5 * 60_000);
  await panel.clock.setFixedTime(later);
  first.release();
  // The next poll's ticket request, held: the failure was handled.
  await tickets.more(1);
  await expect(opened).toHaveText(/^[56] minutes ago$/);
  await expect(headerTime(panel)).toHaveText(before);
  await expect(panel.getByText(CHAT_ERROR)).toHaveCount(0);
  await expect(title(panel)).toHaveText(HANDOFF_SUBJECT);
  await expect(conversationLog(panel).getByRole("listitem")).toHaveCount(2);
  await expect(refreshButton(panel)).toBeEnabled();
  await expect(pane(panel)).toHaveAttribute("aria-busy", "false");

  second.release();
  const london = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(later);
  await expect(headerTime(panel)).toHaveText(`Updated at ${london}`);
  await expect(header(panel).getByRole("status")).toHaveText("");
});

test("US-17c: a successful poll removes an earlier refresh error, and focus goes from its button to Refresh", async ({
  page,
}) => {
  await openPanel(page);
  let failing = true;
  await page.route(QUEUE_URL, (route) =>
    failing
      ? route.fulfill({ status: 500, json: { error: "x" } })
      : route.continue(),
  );
  await refreshButton(page).click();
  const tryAgain = page
    .getByRole("main")
    .getByRole("button", { name: "Try again", exact: true });
  await expect(tryAgain).toBeEnabled();
  await tryAgain.focus();
  await expect(tryAgain).toBeFocused();
  failing = false;
  await expect(tryAgain).toHaveCount(0, POLL_WAIT);
  await expect(page.getByText(CHAT_ERROR)).toHaveCount(0);
  await expect(refreshButton(page)).toBeFocused();
  await expect(header(page).getByRole("status")).toHaveText("");
});

test("US-17c: signed out elsewhere, a poll keeps the page and the draft; the next send goes to the login screen", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  const draft = "Do not lose this.";
  await replyField(panel).fill(draft);
  let refused = 0;
  panel.on("response", (response) => {
    if (response.status() === 401) refused += 1;
  });
  const login = await context.newPage();
  await login.goto("/");
  await login
    .getByRole("button", { name: "Sign out (operator)", exact: true })
    .click();
  await expect(
    login.getByRole("button", { name: "Sign in as operator", exact: true }),
  ).toBeVisible();

  await expect
    .poll(() => refused, { ...POLL_WAIT, message: "a poll refused with 401" })
    .toBe(1);
  await expect(panel).toHaveURL(/\/operator\?ticket=/);
  await expect(replyField(panel)).toHaveValue(draft);
  await expect(panel.getByText(CHAT_ERROR)).toHaveCount(0);
  await sendButton(panel).click();
  await expect(panel).toHaveURL("/");
});

test("US-17c: an open ticket that is gone shows 'Ticket not found', and only the queue is polled on", async ({
  page,
}) => {
  await openPanel(page);
  await rowFor(page, SEED_ROWS[0].subject).click();
  await expect(title(page)).toHaveText(SEED_ROWS[0].subject);
  await page.route("**/api/operator/tickets/*", (route) =>
    route.fulfill({ status: 404, json: { error: "Not found" } }),
  );
  const tickets = watchRequests(page, TICKET_PATH);
  await expect(title(page)).toHaveText(NOT_FOUND, POLL_WAIT);
  await expect(pane(page)).toContainText(NOT_FOUND_TEXT);
  await expect(rows(page)).toHaveCount(SEED_ROWS.length);
  await pollApplied(page);
  expect(tickets.count()).toBe(1);
});

test("US-17c: a hidden tab is not polled; visible again it polls at once", async ({
  context,
}) => {
  const panel = await context.newPage();
  await openPanel(panel);
  const clock = await context.newPage();
  await clock.goto("/operator");
  await expect(refreshButton(clock)).toBeEnabled();
  await hideTab(panel);
  const polls = watchRequests(panel, QUEUE_PATH);
  // The other tab polls twice: more than one interval.
  await pollApplied(clock);
  expect(polls.count()).toBe(0);
  await showTab(panel);
  // At once: well before one interval has passed.
  await expect.poll(polls.count, { timeout: 2_000 }).toBeGreaterThan(0);
});

test("US-17c: a ticket that Refresh brought is not announced by later polls", async ({
  context,
}) => {
  const panel = await context.newPage();
  await openPanel(panel);
  await hideTab(panel);
  const said = await recordAnnouncements(panel);
  const chat = await context.newPage();
  await handOffAs(chat, "Olivia Bennett");
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toHaveCount(0);
  await refreshButton(panel).click();
  await expect(rowFor(panel, HANDOFF_SUBJECT)).toHaveCount(1);
  const polls = watchRequests(panel, QUEUE_PATH);
  await showTab(panel);
  await polls.more(2);
  expect(await said()).toEqual([]);
});

test("US-17c: polling ends when the operator leaves the panel", async ({
  context,
}) => {
  const { chat, panel } = await handOffAndOpenPanel(context);
  // It was running.
  await watchRequests(panel, QUEUE_PATH).more(1);
  await replyAndGoToChat(panel, "Back in a moment.");
  const requests = watchRequests(panel, ANY_OPERATOR_PATH);
  // The customer's tab polls twice: more than one interval.
  await watchRequests(chat, CHAT_POLL_PATH).more(2);
  expect(requests.count()).toBe(0);
  await expect(panel).toHaveURL("/chat");
});

test("US-17c: after browser back polling starts only when the reload has ended", async ({
  context,
}) => {
  const { chat, panel } = await handOffAndOpenPanel(context);
  const text = "Back in a moment.";
  await replyAndGoToChat(panel, text);
  const held = gate();
  await panel.route("**/api/operator/**", async (route) => {
    await held.opened;
    await route.continue();
  });
  const requests = watchRequests(panel, ANY_OPERATOR_PATH);
  await panel.goBack();
  await expect(queue(panel)).toBeVisible();
  await expect.poll(requests.count).toBe(1);
  await watchRequests(chat, CHAT_POLL_PATH).more(2);
  expect(requests.count()).toBe(1);
  held.release();
  await expect(replyInLog(panel, text)).toHaveCount(1);
  await watchRequests(panel, QUEUE_PATH).more(1);
});

test("US-17c: on a phone the first poll moves nothing: the header band keeps its height, with Refresh and Sign out in one row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await openPanel(page);
  const layout = async () => ({
    band: (await boxOf(header(page))).height,
    content: (await boxOf(page.getByText(BANNER_TEXT, { exact: true }))).y,
  });
  const before = await layout();
  await pollApplied(page);
  expect(await layout()).toEqual(before);

  const refresh = await boxOf(refreshButton(page));
  const signOut = await boxOf(
    header(page).getByRole("button", {
      name: "Sign out (operator)",
      exact: true,
    }),
  );
  const name = await boxOf(header(page).getByText("Sam Reed", { exact: true }));
  expectPx(
    refresh.y + refresh.height / 2,
    signOut.y + signOut.height / 2,
    "the buttons' middle",
  );
  expect(name.y).toBeLessThan(bottomOf(refresh));
  // The time has its own row below them.
  const time = await boxOf(headerTime(page));
  expect(time.y).toBeGreaterThanOrEqual(bottomOf(refresh));
  expect(time.y).toBeGreaterThanOrEqual(bottomOf(signOut));
});

// US-17c review, security finding 1: a reply is stored but its response is
// lost; the operator then sends another text from the same draft.

// The first reply is stored, but the browser sees a failure. Returns the
// bodies of all reply requests; `answer` handles the later ones, counted
// from 2.
async function loseFirstReplyResponse(
  panel: Page,
  answer: (route: Route, count: number) => Promise<void>,
) {
  const bodies: { clientMessageId: string; text: string }[] = [];
  await panel.route(REPLY_URL, async (route) => {
    bodies.push(route.request().postDataJSON());
    if (bodies.length === 1) {
      expect((await route.fetch()).status()).toBe(201);
      await route.fulfill({ status: 500, json: { error: "x" } });
    } else await answer(route, bodies.length);
  });
  return bodies;
}

test("US-17c: another text sent after a poll showed a reply whose response was lost is sent as a new reply", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  const resend = gate();
  const bodies = await loseFirstReplyResponse(panel, async (route, count) => {
    if (count === 3) await resend.opened;
    await route.continue();
  });
  const first = "Your seats are safe.";
  const second = "The doors open at seven.";
  await replyField(panel).fill(first);
  await sendButton(panel).click();
  await expect(statusWith(panel, CHAT_ERROR)).toBeVisible();
  await expect(replyInLog(panel, first)).toHaveCount(1, POLL_WAIT);

  await replyField(panel).fill(second);
  await sendButton(panel).click();
  // The stored reply came back: the new text goes out again by itself, and
  // nothing says "sent" before that is answered.
  await expect.poll(() => bodies.length).toBe(3);
  await expect(statusWith(panel, HINT)).toHaveCount(0);
  await expect(sendButton(panel)).toBeDisabled();
  await expect(replyField(panel)).toHaveValue(second);
  resend.release();

  await expect(statusWith(panel, HINT)).toBeVisible();
  await expect(replyField(panel)).toHaveValue("");
  await expect(statusWith(panel, CHAT_ERROR)).toHaveCount(0);
  // Also in what the server has.
  await pollApplied(panel);
  await expect(replyInLog(panel, first)).toHaveCount(1);
  await expect(replyInLog(panel, second)).toHaveCount(1);
  expect(bodies.map((b) => b.text)).toEqual([first, second, second]);
  expect(bodies[1].clientMessageId).toBe(bodies[0].clientMessageId);
  expect(bodies[2].clientMessageId).toMatch(UUID);
  expect(bodies[2].clientMessageId).not.toBe(bodies[0].clientMessageId);
});

test("US-17c: when that new reply fails the draft stays, and 'Try again' sends it with the new clientMessageId", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  const bodies = await loseFirstReplyResponse(panel, async (route, count) => {
    if (count === 3) {
      await route.fulfill({ status: 500, json: { error: "x" } });
    } else await route.continue();
  });
  const first = "Your seats are safe.";
  const second = "The doors open at seven.";
  await replyField(panel).fill(first);
  await sendButton(panel).click();
  const error = statusWith(panel, CHAT_ERROR);
  await expect(error).toBeVisible();
  await expect(replyInLog(panel, first)).toHaveCount(1, POLL_WAIT);

  await replyField(panel).fill(second);
  await sendButton(panel).click();
  await expect.poll(() => bodies.length).toBe(3);
  await expect(error).toBeVisible();
  await expect(statusWith(panel, HINT)).toHaveCount(0);
  await expect(replyField(panel)).toHaveValue(second);

  await tryAgainInPane(panel).click();
  await expect(statusWith(panel, HINT)).toBeVisible();
  await expect(replyField(panel)).toHaveValue("");
  await pollApplied(panel);
  await expect(replyInLog(panel, first)).toHaveCount(1);
  await expect(replyInLog(panel, second)).toHaveCount(1);
  expect(bodies.map((b) => b.text)).toEqual([first, second, second, second]);
  expect(bodies[2].clientMessageId).not.toBe(bodies[0].clientMessageId);
  expect(bodies[3].clientMessageId).toBe(bodies[2].clientMessageId);
});

// US-20a final polish (plan F2, F9).

// The share of a grid of points inside the element that hit the element
// itself: 1 when nothing covers it and all of it is in the window.
const uncovered = (el: Element) => {
  const box = el.getBoundingClientRect();
  const steps = [0.1, 0.3, 0.5, 0.7, 0.9];
  const hits = steps.flatMap((x) =>
    steps.map((y) => {
      const hit = document.elementFromPoint(
        box.left + box.width * x,
        box.top + box.height * y,
      );
      return hit !== null && el.contains(hit);
    }),
  );
  return hits.filter(Boolean).length / hits.length;
};

// 320 x 256 is a 1280 x 1024 window at 400% zoom (WCAG 1.4.10, 2.4.11).
test("US-20: in a 320x256 window the bands do not cover the focused actions and tool calls", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await panel.setViewportSize({ width: 320, height: 256 });

  await backToQueue(panel).focus();
  const summary = details(panel).first().locator("summary");
  for (const target of [markInProgress(panel), resolveButton(panel), summary]) {
    await panel.keyboard.press("Tab");
    await expect(target).toBeFocused();
    expect.soft(await target.evaluate(uncovered)).toBe(1);
  }
});

test("US-20: in a 320x400 window with a six-line draft 'Resolve' is not covered", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await panel.setViewportSize({ width: 320, height: 400 });
  await replyField(panel).fill(
    Array.from({ length: 6 }, (_, i) => `Line ${i + 1}`).join("\n"),
  );

  await markInProgress(panel).focus();
  await panel.keyboard.press("Tab");
  await expect(resolveButton(panel)).toBeFocused();
  expect(await resolveButton(panel).evaluate(uncovered)).toBe(1);
});

test("US-20: the bands are pinned in a window 480px high and scroll with the page below that", async ({
  context,
}) => {
  const { chat, panel } = await handOffAndOpenPanel(context);
  const SCROLL = 200;
  const bands = async (height: number) => {
    await panel.setViewportSize({ width: 360, height });
    await panel.evaluate((y) => window.scrollTo(0, y), SCROLL);
    expect(await panel.evaluate(() => window.scrollY)).toBe(SCROLL);
    const band = await header(panel).boundingBox();
    const reply = await composer(panel).boundingBox();
    return { top: band!.y, bottom: reply!.y + reply!.height };
  };
  const pinned = await bands(480);
  expect(Math.abs(pinned.top)).toBeLessThanOrEqual(1);
  expect(Math.abs(pinned.bottom - 480)).toBeLessThanOrEqual(1);

  const low = await bands(479);
  expect.soft(Math.abs(low.top + SCROLL)).toBeLessThanOrEqual(1);
  expect.soft(low.bottom).toBeGreaterThan(480);

  // The page's scroll padding no longer makes room for the bands; the
  // chat and the login screen have none of their own.
  const padding = (page: Page) =>
    page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return [style.scrollPaddingTop, style.scrollPaddingBottom];
    });
  expect.soft(await padding(panel)).toEqual(["16px", "16px"]);
  await chat.setViewportSize({ width: 360, height: 479 });
  expect.soft(await padding(chat)).toEqual(["auto", "auto"]);
  await chat.goto("/");
  await expect(chat.getByRole("heading", { level: 1 })).toBeVisible();
  expect.soft(await padding(chat)).toEqual(["auto", "auto"]);
});

test("US-20: from lg in a low window the queue sticks 24px from the top of the window", async ({
  context,
}) => {
  const { panel } = await handOffAndOpenPanel(context);
  await panel.setViewportSize({ width: 1280, height: 479 });
  await panel.evaluate(() => window.scrollTo(0, 250));
  expect(await panel.evaluate(() => window.scrollY)).toBe(250);
  const box = await queue(panel).boundingBox();
  expect(Math.abs(box!.y - 24)).toBeLessThanOrEqual(1);
});

test("US-20: while the operator is signed in from a ticket link, the page says so visibly", async ({
  page,
}) => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/demo-login", async (route) => {
    await gate;
    await route.continue();
  });
  await page.goto(`/operator?ticket=${randomUUID()}`);
  const sentence = statusWith(page, "Signing in as the operator.");
  await expect(sentence).toHaveCount(1);
  // toBeVisible() also passes for visually hidden text, whose box is 1px.
  const box = await sentence.boundingBox();
  expect.soft(box!.height).toBeGreaterThanOrEqual(16);
  expect.soft(box!.width).toBeGreaterThanOrEqual(100);

  release();
  await expect(title(page)).toHaveText(NOT_FOUND);
  await expect(sentence).toHaveCount(0);
});
