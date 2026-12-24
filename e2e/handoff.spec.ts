import { randomUUID } from "node:crypto";
import {
  expect,
  test,
  type Page,
  type Request,
  type Response,
} from "@playwright/test";
import { STUB_HANDOFF_TRIGGER } from "../src/agent/model/stub";
import { HANDOFF_NOTICE } from "../src/agent/tools/handoff";
import { runTestSql } from "../src/db/test-global-setup";
import { holdPageData } from "./page-data";

// US-16b (SPEC §3.4, §5.6, §6.3, §9.1; Decision log "US-16b details", "Chat
// live regions"; plan E1-E7). The test server runs the fixed stub model,
// whose STUB_HANDOFF_TRIGGER calls handoff_to_human, so the handoff goes
// through the real loop, tool and database. Operator replies and the
// resolve are written with runTestSql (no operator API until US-17).
// Polling is observed through its responses (page.waitForResponse), never
// by timing; a poll comes every ~4 s, so the waits are longer than that.

const WAITING =
  "No one has replied yet. Your messages are saved for the duty manager.";
const HINT =
  "Demo: no one is on duty here, so you can answer as the operator yourself.";
const LINK_NAME = "Open operator panel (opens in a new tab)";
const POLL_WAIT = { timeout: 15_000 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const POLL_URL = /\/api\/conversations\/([^/?]+)\/messages(\?|$)/;

const conversation = (page: Page) =>
  page.getByRole("region", { name: "Conversation", exact: true });
const messages = (page: Page) =>
  conversation(page)
    .getByRole("list", { name: "Messages", exact: true })
    .getByRole("listitem");
const composer = (page: Page) =>
  page.getByRole("textbox", { name: "Your message", exact: true });
const sendButton = (page: Page) =>
  page.getByRole("button", { name: "Send", exact: true });
const statusWith = (page: Page, text: string) =>
  page.getByRole("status").filter({ hasText: text });
const announcer = (page: Page) => page.locator("#chat-announcer");
const waiting = (page: Page) =>
  conversation(page).getByText(WAITING, { exact: true });
const hint = (page: Page) =>
  conversation(page).getByText(HINT, { exact: true });
const panelLink = (page: Page) =>
  conversation(page).getByRole("link", { name: LINK_NAME, exact: true });

const isPoll = (response: Response) => POLL_URL.test(response.url());

// The next poll response whose body passes `check`.
const nextPoll = (page: Page, check: (body: string) => boolean = () => true) =>
  page.waitForResponse(
    async (response) => isPoll(response) && check(await response.text()),
    POLL_WAIT,
  );

async function openChatAsEmma(page: Page) {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Sign in as Emma Carter", exact: true })
    .click();
  await expect(page).toHaveURL("/chat");
  await expect(sendButton(page)).toBeEnabled();
}

// Sends the handoff trigger and waits for the notice and the first poll;
// returns the conversation id, taken from that poll's URL.
async function handOff(page: Page): Promise<string> {
  const firstPoll = nextPoll(page);
  await composer(page).fill(STUB_HANDOFF_TRIGGER);
  await sendButton(page).click();
  await expect(
    messages(page).filter({ hasText: HANDOFF_NOTICE }),
  ).toBeVisible();
  const response = await firstPoll;
  const id = POLL_URL.exec(response.url())?.[1] ?? "";
  expect(id).toMatch(UUID);
  return id;
}

// An operator reply written straight into theatre_test (checked UUIDs and
// a constant text only). The caller makes the id first, so it can start
// waiting for the poll that carries it before the write.
function insertOperatorReply(
  conversationId: string,
  id: string,
  text: string,
): void {
  expect(conversationId).toMatch(UUID);
  expect(id).toMatch(UUID);
  runTestSql(
    process.env,
    `INSERT INTO messages (id, conversation_id, role, text, created_at)
     VALUES ('${id}', '${conversationId}', 'operator', '${text}', now());`,
  );
}

function resolveHandoff(conversationId: string): void {
  expect(conversationId).toMatch(UUID);
  runTestSql(
    process.env,
    `UPDATE support_tickets SET status = 'resolved'
      WHERE conversation_id = '${conversationId}' AND type = 'handoff';
     UPDATE conversations SET status = 'bot' WHERE id = '${conversationId}';`,
  );
}

test("US-16b: a handoff shows the notice, the waiting message and the demo hint with its link", async ({
  page,
}) => {
  await openChatAsEmma(page);
  await handOff(page);

  await expect(messages(page).last()).toContainText("Notice");
  await expect(waiting(page)).toBeVisible();
  await expect(hint(page)).toBeVisible();
  await expect(panelLink(page)).toHaveAttribute(
    "href",
    /^\/operator\?ticket=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    POLL_WAIT,
  );
  await expect(panelLink(page)).toHaveAttribute("target", "_blank");
  // The group is the end of the log: below the last message.
  const lastBox = await messages(page).last().boundingBox();
  const waitingBox = await waiting(page).boundingBox();
  expect(waitingBox!.y).toBeGreaterThan(lastBox!.y + lastBox!.height - 1);
  // Read out through the statuses, never the announcer.
  await expect(statusWith(page, HANDOFF_NOTICE)).toHaveText(HANDOFF_NOTICE);
  await expect(statusWith(page, WAITING)).toHaveText(WAITING);
  await expect(announcer(page)).toHaveText("");
});

test("US-16b: after a reload the notice, the waiting message and the hint are still shown, and polling restarts", async ({
  page,
}) => {
  await openChatAsEmma(page);
  const conversationId = await handOff(page);
  await expect(panelLink(page)).toBeVisible(POLL_WAIT);
  const href = await panelLink(page).getAttribute("href");

  await page.reload();
  await expect(sendButton(page)).toBeEnabled();
  await expect(
    messages(page).filter({ hasText: HANDOFF_NOTICE }),
  ).toBeVisible();
  await expect(messages(page).first()).toContainText(STUB_HANDOFF_TRIGGER);
  await expect(waiting(page)).toBeVisible();
  await expect(hint(page)).toBeVisible();
  await expect(panelLink(page)).toHaveAttribute("href", href!);
  // Nothing is read out on load.
  await expect(announcer(page)).toHaveText("");

  // Polling starts again on mount: a reply after the reload arrives.
  const text = "Thank you for waiting.";
  const replyId = randomUUID();
  const arrived = nextPoll(page, (body) => body.includes(replyId));
  insertOperatorReply(conversationId, replyId, text);
  await arrived;
  const reply = messages(page).filter({ hasText: text });
  await expect(reply).toBeVisible();
  await expect(reply).toContainText("Duty manager");
  await expect(announcer(page)).toHaveText(`Duty manager: ${text}`);
});

test("US-16b: an operator reply arrives by polling, is announced, ends the waiting message, and a resolve removes the hint", async ({
  page,
}) => {
  await openChatAsEmma(page);
  const conversationId = await handOff(page);
  await expect(waiting(page)).toBeVisible();

  const text = "Good evening, I am sorry to hear that.";
  const replyId = randomUUID();
  const arrived = nextPoll(page, (body) => body.includes(replyId));
  insertOperatorReply(conversationId, replyId, text);
  await arrived;

  const reply = messages(page).filter({ hasText: text });
  await expect(reply).toBeVisible();
  await expect(reply).toContainText("Duty manager");
  await expect(reply).not.toContainText("Box office");
  await expect(announcer(page)).toHaveText(`Duty manager: ${text}`);
  // Shown once, above the group.
  await expect(reply).toHaveCount(1);
  const replyBox = await reply.boundingBox();
  const hintBox = await hint(page).boundingBox();
  expect(hintBox!.y).toBeGreaterThan(replyBox!.y);
  await expect(waiting(page)).toHaveCount(0);
  await expect(statusWith(page, WAITING)).toHaveCount(0);
  await expect(hint(page)).toBeVisible();
  await expect(panelLink(page)).toBeVisible();

  // A later poll does not add the reply again.
  await nextPoll(page);
  await expect(reply).toHaveCount(1);

  const resolved = nextPoll(page, (body) => body.includes('"status":"bot"'));
  resolveHandoff(conversationId);
  await resolved;
  await expect(hint(page)).toHaveCount(0);
  await expect(panelLink(page)).toHaveCount(0);
  await expect(
    messages(page).filter({ hasText: HANDOFF_NOTICE }),
  ).toBeVisible();
  await expect(reply).toBeVisible();
});

test("US-16b: a message sent while handed off stays, gets no reply, and the group stays", async ({
  page,
}) => {
  await openChatAsEmma(page);
  await handOff(page);
  await expect(waiting(page)).toBeVisible();

  await composer(page).fill("Is anyone there?");
  await sendButton(page).click();
  const sent = messages(page).filter({ hasText: "Is anyone there?" });
  await expect(sent).toBeVisible();
  await expect(sendButton(page)).toBeEnabled();
  await expect(composer(page)).toHaveValue("");

  await expect(messages(page)).toHaveCount(3);
  await expect(messages(page).last()).toContainText("Is anyone there?");
  await expect(messages(page).filter({ hasText: "Box office" })).toHaveCount(0);
  await expect(waiting(page)).toBeVisible();
  await expect(hint(page)).toBeVisible();
  const sentBox = await sent.boundingBox();
  const waitingBox = await waiting(page).boundingBox();
  expect(waitingBox!.y).toBeGreaterThan(sentBox!.y);
});

test("US-16b: the group's accessible structure", async ({ page }) => {
  await openChatAsEmma(page);
  await handOff(page);
  await expect(panelLink(page)).toBeVisible(POLL_WAIT);

  // The group has no role of its own: its element is the hint's parent.
  await expect(hint(page).locator("..")).toMatchAriaSnapshot(`
    - paragraph: "${WAITING}"
    - paragraph: "${HINT}"
    - link "${LINK_NAME}"
  `);
});

test("US-16b: the hint's link is reached from the keyboard", async ({
  page,
}) => {
  await openChatAsEmma(page);
  await handOff(page);
  await expect(panelLink(page)).toBeVisible(POLL_WAIT);

  await composer(page).focus();
  await expect(composer(page)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(panelLink(page)).toBeFocused();
  await expect(panelLink(page)).toHaveAttribute("target", "_blank");
  await page.keyboard.press("Tab");
  await expect(composer(page)).toBeFocused();
});

test("US-16b: on a narrow screen the log scrolls so the group's link is in view after a handoff", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await openChatAsEmma(page);
  // One long earlier message makes the log overflow.
  const long = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join("\n");
  await composer(page).fill(long);
  await sendButton(page).click();
  await expect(messages(page)).toHaveCount(2);
  await expect(sendButton(page)).toBeEnabled();

  await handOff(page);
  await expect(panelLink(page)).toBeVisible(POLL_WAIT);
  await expect(panelLink(page)).toBeInViewport();
  // The log really overflows: its first message is out of view.
  await expect(messages(page).first()).not.toBeInViewport();
});

// US-17b preview fixes (round 2), N8: /chat showed two scrollbars on the
// preview, the log's and the page's. Reproduced here with a log that
// overflows and ends with the handoff group's link.
test("US-17b: /chat has one scrollbar: the log scrolls, the page does not", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 400 });
  await openChatAsEmma(page);
  const long = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join("\n");
  await composer(page).fill(long);
  await sendButton(page).click();
  await expect(messages(page)).toHaveCount(2);
  await expect(sendButton(page)).toBeEnabled();
  await handOff(page);
  await expect(panelLink(page)).toBeVisible(POLL_WAIT);

  // The log overflows and scrolls on its own.
  expect(
    await conversation(page).evaluate(
      (el) => el.scrollHeight > el.clientHeight,
    ),
  ).toBe(true);
  // The page itself does not.
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollHeight <=
        document.documentElement.clientHeight,
    ),
  ).toBe(true);
});

// Chat error scroll (Decision log "Chat error scroll"; DESIGN.md §5.11).
const ERROR_TEXT = "Something went wrong on our side. Please try again.";

const pageScroll = (page: Page) =>
  page.evaluate(() => ({
    y: window.scrollY,
    overflows:
      document.documentElement.scrollHeight >
      document.documentElement.clientHeight,
  }));

// The whole error frame is in the visible log, with the log's bottom scroll
// padding (16px) under it, above the composer band (the log's next sibling);
// the log overflows and the page does not scroll. 1px for fractions.
async function expectErrorInView(page: Page) {
  const text = conversation(page).getByText(ERROR_TEXT, { exact: true });
  await expect(text).toBeVisible();
  const spaces = () =>
    text.evaluate((el) => {
      const frame = el.parentElement!.getBoundingClientRect();
      const section = el.closest("section")!;
      const log = section.getBoundingClientRect();
      const band = section.nextElementSibling!.getBoundingClientRect();
      return {
        aboveFrame: frame.top - log.top,
        underFrame: log.bottom - frame.bottom,
        logToBand: band.top - log.bottom,
      };
    });
  await expect
    .poll(async () => (await spaces()).underFrame, {
      message: "space under the error frame in the visible log",
    })
    .toBeGreaterThanOrEqual(15);
  const { aboveFrame, logToBand } = await spaces();
  expect(aboveFrame).toBeGreaterThanOrEqual(0);
  expect(logToBand).toBeGreaterThanOrEqual(-1);
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toBeInViewport({ ratio: 1 });
  expect(
    await conversation(page).evaluate(
      (el) => el.scrollHeight > el.clientHeight,
    ),
  ).toBe(true);
  expect(await pageScroll(page)).toEqual({ y: 0, overflows: false });
}

test("US-16b: in a handed-off conversation the error under the group is scrolled into view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await openChatAsEmma(page);
  // One long earlier message makes the log overflow.
  const long = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join("\n");
  await composer(page).fill(long);
  await sendButton(page).click();
  await expect(messages(page)).toHaveCount(2);
  await expect(sendButton(page)).toBeEnabled();
  await handOff(page);
  await expect(panelLink(page)).toBeVisible(POLL_WAIT);

  await page.route("**/api/chat", (route) =>
    route.fulfill({ status: 500, json: { error: "Something went wrong" } }),
  );
  await composer(page).fill("Is anyone there?");
  await sendButton(page).click();

  await expectErrorInView(page);
  // The error stands below the handoff group.
  const linkBox = await panelLink(page).boundingBox();
  const errorBox = await conversation(page)
    .getByText(ERROR_TEXT, { exact: true })
    .boundingBox();
  expect(errorBox!.y).toBeGreaterThan(linkBox!.y + linkBox!.height);
  await expect(composer(page)).toBeFocused();
});

// Browser back to a handed-off chat (Decision log "Chat browser back").

const noticeEntry = (page: Page) =>
  messages(page).filter({ hasText: HANDOFF_NOTICE });

// To the login screen. The chat is gone, so every poll request recorded from
// here on was sent after browser back.
async function leaveAndRecordPolls(page: Page): Promise<Request[]> {
  await page.getByRole("link", { name: "Switch persona", exact: true }).click();
  await expect(page).toHaveURL("/");
  const polls: Request[] = [];
  page.on("request", (request) => {
    if (POLL_URL.test(request.url())) polls.push(request);
  });
  return polls;
}

// A chat that polls does so at once, so its request goes out before the end
// of this round trip.
async function roundTrip(page: Page) {
  const status = await page.evaluate(async () => {
    const response = await fetch("/api/me", { cache: "no-store" });
    return response.status;
  });
  expect(status).toBe(200);
}

test("US-16b: after browser back a chat handed off since its first load shows the notice, the waiting message and the hint, and polls", async ({
  page,
}) => {
  await openChatAsEmma(page);
  await handOff(page);
  await expect(panelLink(page)).toBeVisible(POLL_WAIT);
  const href = await panelLink(page).getAttribute("href");
  const polls = await leaveAndRecordPolls(page);

  await page.goBack();
  await expect(page).toHaveURL("/chat");
  await expect(noticeEntry(page)).toBeVisible();
  await expect(waiting(page)).toBeVisible();
  await expect(hint(page)).toBeVisible();
  await expect(panelLink(page)).toHaveAttribute("href", href!);
  await expect.poll(() => polls.length, POLL_WAIT).toBeGreaterThan(0);
  expect((await polls[0].response())?.status()).toBe(200);
});

test("US-16b: while a restored handed-off chat loads, nothing of the handoff is shown and no poll is sent", async ({
  page,
}) => {
  await openChatAsEmma(page);
  await handOff(page);
  // The page's payload is now the handed-off conversation.
  await page.reload();
  await expect(noticeEntry(page)).toBeVisible();
  await expect(panelLink(page)).toBeVisible();
  const polls = await leaveAndRecordPolls(page);

  const held = await holdPageData(page);
  await page.goBack();
  await expect(page).toHaveURL("/chat");
  await expect(conversation(page)).toHaveAttribute("aria-busy", "true");
  await expect(noticeEntry(page)).toHaveCount(0);
  await expect(waiting(page)).toHaveCount(0);
  await expect(hint(page)).toHaveCount(0);
  await roundTrip(page);
  expect(polls).toHaveLength(0);
  held.release();

  await expect(noticeEntry(page)).toBeVisible();
  await expect.poll(() => polls.length, POLL_WAIT).toBeGreaterThan(0);
});

test("US-16b: after browser back the chat shows an operator reply and then a resolve that came meanwhile", async ({
  page,
}) => {
  await openChatAsEmma(page);
  const conversationId = await handOff(page);
  const polls = await leaveAndRecordPolls(page);
  const text = "I am looking into it now.";
  insertOperatorReply(conversationId, randomUUID(), text);

  await page.goBack();
  await expect(page).toHaveURL("/chat");
  const reply = messages(page).filter({ hasText: text });
  await expect(reply).toHaveCount(1);
  await expect(reply).toContainText("Duty manager");
  await expect(hint(page)).toBeVisible();
  await expect(waiting(page)).toHaveCount(0);
  // Part of the loaded page: a polled reply would be announced.
  await expect(announcer(page)).toHaveText("");

  await leaveAndRecordPolls(page);
  resolveHandoff(conversationId);
  polls.length = 0;
  await page.goBack();
  await expect(page).toHaveURL("/chat");
  await expect(reply).toHaveCount(1);
  await expect(sendButton(page)).toBeEnabled();
  await expect(hint(page)).toHaveCount(0);
  // Resolved in the loaded page already, not by a poll.
  await roundTrip(page);
  expect(polls).toHaveLength(0);
});
