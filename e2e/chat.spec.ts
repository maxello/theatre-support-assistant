import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page, type Request, type Route } from "./fixtures";
import { STUB_REPLY } from "../src/agent/model/stub";
import { holdPageData, isPageData } from "./page-data";

// US-5c Chat page (SPEC §3.4, §5.5, §9.1, §9.2; Decision log "Chat page
// behaviour", "Chat live regions"; DESIGN.md §5.9-§5.11). The test server
// runs the fixed stub model (CHAT_MODEL=stub), which streams STUB_REPLY at
// once. Each test is a fresh browser context, so a new visitor with no
// conversation. A reply has ended when the announcer holds it or the
// assistant entry is in the log.

const ERROR_TEXT = "Something went wrong on our side. Please try again.";
const NOTICE =
  "I've passed this to our duty manager. They'll reply here shortly.";

const conversation = (page: Page) =>
  page.getByRole("region", { name: "Conversation", exact: true });
const messages = (page: Page) =>
  conversation(page)
    .getByRole("list", { name: "Messages", exact: true })
    .getByRole("listitem");
const chips = (page: Page) =>
  page
    .getByRole("list", { name: "Suggested questions", exact: true })
    .getByRole("button");
const composer = (page: Page) =>
  page.getByRole("textbox", { name: "Your message", exact: true });
const sendButton = (page: Page) =>
  page.getByRole("button", { name: "Send", exact: true });
const tryAgain = (page: Page) =>
  page.getByRole("button", { name: "Try again", exact: true });
const switchPersonaLink = (page: Page) =>
  page.getByRole("link", { name: "Switch persona", exact: true });
const signOutButton = (page: Page) =>
  page.getByRole("button", { name: "Sign out", exact: true });
const continueAs = (page: Page, displayName: string) =>
  page.getByRole("link", { name: `Continue as ${displayName}`, exact: true });
const statusWith = (page: Page, text: string) =>
  page.getByRole("status").filter({ hasText: text });
const switchedStatus = (page: Page, displayName: string) =>
  statusWith(page, `You switched to ${displayName} in another tab`);
// No role: located by id (e2e skill, "CSS only for what has no role").
const announcer = (page: Page) => page.locator("#chat-announcer");
const indicator = (page: Page) => page.locator("#chat-indicator");

// From the login screen; waits for the chat to hydrate.
// The header shows "Signed in as" above the persona name, as two elements
// (DESIGN.md §5.11).
async function expectSignedInAs(page: Page, displayName: string) {
  const banner = page.getByRole("banner");
  await expect(banner.getByText("Signed in as", { exact: true })).toBeVisible();
  await expect(banner.getByText(displayName, { exact: true })).toBeVisible();
}

async function signInAs(page: Page, displayName: string) {
  await page
    .getByRole("button", { name: `Sign in as ${displayName}`, exact: true })
    .click();
  await expect(page).toHaveURL("/chat");
  await expectSignedInAs(page, displayName);
  await expect(sendButton(page)).toBeEnabled();
}

async function openChatAs(page: Page, displayName: string) {
  await page.goto("/");
  await signInAs(page, displayName);
}

async function switchPersona(page: Page) {
  await switchPersonaLink(page).click();
  await expect(page).toHaveURL("/");
}

// Types and sends with the Send button; waits for the reply's entry.
async function sendAndWait(page: Page, text: string) {
  const before = await messages(page).count();
  await composer(page).fill(text);
  await sendButton(page).click();
  await expect(messages(page)).toHaveCount(before + 2);
  await expect(messages(page).last()).toContainText(STUB_REPLY);
  // The turn has ended: `done` comes only after the reply is saved.
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");
}

test("US-5: sending shows the message and the streamed reply", async ({
  page,
}) => {
  await openChatAs(page, "Emma Carter");
  await expect(chips(page)).toHaveCount(4);

  await composer(page).fill("Hello there");
  await sendButton(page).click();

  await expect(messages(page)).toHaveCount(2);
  await expect(messages(page).nth(0)).toContainText("You");
  await expect(messages(page).nth(0)).toContainText("Hello there");
  await expect(messages(page).nth(1)).toContainText("Box office");
  await expect(messages(page).nth(1)).toContainText(STUB_REPLY);
  await expect(composer(page)).toHaveValue("");
  await expect(composer(page)).toBeFocused();
  await expect(chips(page)).toHaveCount(0);
});

test("US-5: a chip sends its question", async ({ page }) => {
  await openChatAs(page, "Emma Carter");
  await chips(page).filter({ hasText: "Which tickets do I have?" }).click();

  await expect(messages(page)).toHaveCount(2);
  await expect(messages(page).nth(0)).toContainText("Which tickets do I have?");
  await expect(messages(page).nth(1)).toContainText(STUB_REPLY);
  await expect(chips(page)).toHaveCount(0);
  await expect(composer(page)).toBeFocused();
});

test("US-5: reload and persona switch restore the conversation", async ({
  page,
}) => {
  await openChatAs(page, "Emma Carter");
  await sendAndWait(page, "Remember this, please");

  await page.reload();
  await expect(messages(page)).toHaveCount(2);
  await expect(messages(page).nth(0)).toContainText("Remember this, please");
  await expect(messages(page).nth(1)).toContainText(STUB_REPLY);
  await expect(chips(page)).toHaveCount(0);

  await switchPersona(page);
  await signInAs(page, "James Whitaker");
  await expect(chips(page)).toHaveCount(4);
  await expect(messages(page)).toHaveCount(0);
  await expect(conversation(page)).not.toContainText("Remember this, please");

  await switchPersona(page);
  await signInAs(page, "Emma Carter");
  await expect(messages(page)).toHaveCount(2);
  await expect(messages(page).nth(0)).toContainText("Remember this, please");
});

test("US-5: a tab still showing another persona switches to it", async ({
  page,
  context,
}) => {
  await openChatAs(page, "Emma Carter");
  await sendAndWait(page, "Emma's question");
  await expect(conversation(page)).toContainText("Emma's question");

  const other = await context.newPage();
  await openChatAs(other, "James Whitaker");

  await composer(page).fill("Typed as Emma");
  await sendButton(page).click();

  await expect(switchedStatus(page, "James Whitaker")).toBeVisible();
  await expectSignedInAs(page, "James Whitaker");
  await expect(conversation(page)).not.toContainText("Emma's question");
  await expect(conversation(page)).not.toContainText("Typed as Emma");
  // The status survives the refresh that brought James's page.
  await expect(switchedStatus(page, "James Whitaker")).toBeVisible();

  // The next send, now as James, clears it.
  await sendAndWait(page, "Now as James");
  await expect(switchedStatus(page, "James Whitaker")).toHaveCount(0);
});

test("US-5: signed out in another tab, the chat goes to the login screen", async ({
  page,
  context,
}) => {
  await openChatAs(page, "Emma Carter");
  await sendAndWait(page, "Before the sign-out");

  const other = await context.newPage();
  await other.goto("/");
  await other
    .getByRole("button", { name: "Sign out (customer)", exact: true })
    .click();
  await expect(continueAs(other, "Emma Carter")).toHaveCount(0);

  await composer(page).fill("After the sign-out");
  await sendButton(page).click();
  await expect(page).toHaveURL("/");
  await expect(
    page.getByRole("button", { name: "Sign in as Emma Carter", exact: true }),
  ).toBeVisible();
});

test("US-5: the first message after a switch in another tab is not sent as the other persona", async ({
  page,
  context,
}) => {
  await openChatAs(page, "Emma Carter");
  await expect(chips(page)).toHaveCount(4);

  const other = await context.newPage();
  await openChatAs(other, "James Whitaker");

  await composer(page).fill("Typed as Emma");
  await sendButton(page).click();
  await expect(switchedStatus(page, "James Whitaker")).toBeVisible();
  await expectSignedInAs(page, "James Whitaker");
  await expect(conversation(page)).not.toContainText("Typed as Emma");

  // Nothing was created for James.
  await other.reload();
  await expect(sendButton(other)).toBeEnabled();
  await expect(chips(other)).toHaveCount(4);
  await expect(messages(other)).toHaveCount(0);
  await expect(conversation(other)).not.toContainText("Typed as Emma");
});

test("US-5: the header switches persona and signs out the customer only", async ({
  page,
}) => {
  await openChatAs(page, "Emma Carter");
  await expectSignedInAs(page, "Emma Carter");

  // Switch persona keeps the session.
  await switchPersona(page);
  await expect(continueAs(page, "Emma Carter")).toBeVisible();

  // With the operator also signed in, Sign out ends the customer only.
  await page
    .getByRole("button", { name: "Sign in as operator", exact: true })
    .click();
  await expect(page).toHaveURL("/operator");
  await page.goto("/");
  await continueAs(page, "Emma Carter").click();
  await expect(page).toHaveURL("/chat");
  await expect(signOutButton(page)).toBeEnabled();
  await signOutButton(page).click();

  await expect(page).toHaveURL("/");
  await expect(continueAs(page, "Emma Carter")).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Open operator panel", exact: true }),
  ).toBeVisible();
});

test("US-5: an error offers Try again, which resends the same message", async ({
  page,
}) => {
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/chat", async (route) => {
    bodies.push(route.request().postDataJSON());
    if (bodies.length === 1) {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "Something went wrong" }),
      });
    } else {
      await route.continue();
    }
  });
  await openChatAs(page, "Emma Carter");

  await composer(page).fill("Hello there");
  await sendButton(page).click();
  await expect(statusWith(page, ERROR_TEXT)).toBeVisible();
  await expect(tryAgain(page)).toBeVisible();
  await expect(messages(page)).toHaveCount(1);
  await expect(messages(page).nth(0)).toContainText("Hello there");

  await tryAgain(page).click();
  await expect(messages(page)).toHaveCount(2);
  await expect(messages(page).nth(1)).toContainText(STUB_REPLY);
  await expect(messages(page).filter({ hasText: "Hello there" })).toHaveCount(
    1,
  );
  await expect(statusWith(page, ERROR_TEXT)).toHaveCount(0);
  await expect(tryAgain(page)).toHaveCount(0);
  await expect(composer(page)).toBeFocused();

  expect(bodies).toHaveLength(2);
  expect(bodies[1].clientMessageId).toBe(bodies[0].clientMessageId);
  expect(bodies[1].text).toBe("Hello there");
});

test("US-5: a notice renders as a notice, never through the announcer", async ({
  page,
}) => {
  let calls = 0;
  await page.route("**/api/chat", async (route) => {
    calls += 1;
    if (calls === 1) {
      await route.fulfill({
        status: 200,
        contentType: "application/x-ndjson",
        body: `${JSON.stringify({ type: "notice", text: NOTICE })}\n`,
      });
    } else if (calls === 2) {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "Something went wrong" }),
      });
    } else {
      await route.continue();
    }
  });
  await openChatAs(page, "Emma Carter");

  await composer(page).fill("I want to complain");
  await sendButton(page).click();
  const notice = messages(page).filter({ hasText: NOTICE });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("Notice");
  // Read out by a status that is always on the page, not by the new entry.
  await expect(statusWith(page, NOTICE)).toHaveText(NOTICE);
  await expect(sendButton(page)).toBeEnabled();
  await expect(announcer(page)).toHaveText("");
  await expect(tryAgain(page)).toHaveCount(0);
  await expect(statusWith(page, ERROR_TEXT)).toHaveCount(0);

  // The same locators find an error and a real reply.
  await composer(page).fill("Another message");
  await sendButton(page).click();
  await expect(statusWith(page, ERROR_TEXT)).toBeVisible();
  await tryAgain(page).click();
  await expect(announcer(page)).toHaveText(STUB_REPLY);
});

test("US-5: while a reply is on its way the log is busy and a second send is ignored", async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  // Holds the request before it reaches the server (no timing).
  await page.route("**/api/chat", async (route) => {
    requests += 1;
    await held;
    await route.continue();
  });
  await openChatAs(page, "Emma Carter");
  await expect(chips(page)).toHaveCount(4);
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");

  await composer(page).fill("Hold on");
  await composer(page).press("Enter");

  await expect(conversation(page)).toHaveAttribute("aria-busy", "true");
  await expect(indicator(page)).toHaveText("One moment, please.");
  await expect(announcer(page)).toHaveText("");
  await expect(chips(page)).toHaveCount(0);
  await expect(sendButton(page)).toBeDisabled();
  await expect(composer(page)).toBeFocused();

  // A second Enter during the turn is ignored and keeps its text.
  await composer(page).fill("Second message");
  await composer(page).press("Enter");
  await expect(composer(page)).toHaveValue("Second message");

  release();
  await expect(announcer(page)).toHaveText(STUB_REPLY);
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");
  await expect(indicator(page)).toHaveText("");
  await expect(messages(page)).toHaveCount(2);
  await expect(messages(page).nth(0)).toContainText("Hold on");
  await expect(composer(page)).toHaveValue("Second message");
  expect(requests).toBe(1);
});

test("US-5: the replying flame is still under reduced motion", async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/chat", async (route) => {
    await held;
    await route.continue();
  });
  await openChatAs(page, "Emma Carter");
  await composer(page).fill("Hold on");
  await sendButton(page).click();
  await expect(indicator(page)).toHaveText("One moment, please.");

  // The full stop's dots: three aria-hidden empty spans (DESIGN.md §5.9).
  const dots = indicator(page).locator(".replying-dot");
  await expect(dots).toHaveCount(3);
  for (const dot of await dots.all()) {
    await expect(dot).toHaveAttribute("aria-hidden", "true");
    await expect(dot).toHaveText("");
  }

  const flame = indicator(page).locator("svg");
  const animation = () =>
    flame.evaluate((el) => getComputedStyle(el).animationName);
  const dotAnimations = () =>
    dots.evaluateAll((els) =>
      els.map((el) => getComputedStyle(el).animationName),
    );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(animation).not.toBe("none");
  await expect.poll(dotAnimations).not.toContain("none");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(animation).toBe("none");
  await expect.poll(dotAnimations).toEqual(["none", "none", "none"]);

  release();
  await expect(announcer(page)).toHaveText(STUB_REPLY);
});

test("US-5: ARIA structure of the chat, empty and after a reply", async ({
  page,
}) => {
  await openChatAs(page, "Emma Carter");

  await expect(page.getByRole("banner")).toMatchAriaSnapshot(`
    - banner:
      - paragraph: Signed in as
      - paragraph: Emma Carter
      - link "Switch persona"
      - button "Sign out"
  `);
  await expect(page.getByRole("main")).toMatchAriaSnapshot(`
    - main:
      - heading "Chat with the box office" [level=1]
      - region "Conversation":
        - paragraph: Good evening
        - paragraph: Ask me about the playbill, your tickets or house rules.
        - list "Suggested questions":
          - listitem:
            - button "What's on this weekend?"
          - listitem:
            - button "Which tickets do I have?"
          - listitem:
            - button "Can I bring a wheelchair to the show?"
          - listitem:
            - button "I want to complain about the staff at yesterday's show."
      - textbox "Your message"
      - button "Send"
  `);

  await sendAndWait(page, "Hello there");
  await expect(page.getByRole("main")).toMatchAriaSnapshot(`
    - main:
      - region "Conversation":
        - list "Messages":
          - listitem:
            - paragraph: You
            - paragraph: Hello there
          - listitem:
            - paragraph: Box office
            - paragraph: ${STUB_REPLY}
      - textbox "Your message"
      - button "Send"
  `);
  await expect(chips(page)).toHaveCount(0);
  await expect(sendButton(page)).toBeEnabled();
});

test("US-5: the chat works from the keyboard alone", async ({ page }) => {
  await openChatAs(page, "Emma Carter");

  await page.keyboard.press("Tab");
  await expect(switchPersonaLink(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(signOutButton(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(conversation(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(chips(page).first()).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(messages(page)).toHaveCount(2);
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");
  await expect(messages(page).nth(0)).toContainText("What's on this weekend?");
  await expect(composer(page)).toBeFocused();

  await page.keyboard.type("First line");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Second line");
  await expect(composer(page)).toHaveValue("First line\nSecond line");
  await page.keyboard.press("Enter");

  await expect(messages(page)).toHaveCount(4);
  await expect(messages(page).nth(3)).toContainText(STUB_REPLY);
  const sent = messages(page).nth(2).getByRole("paragraph").last();
  await expect
    .poll(() => sent.evaluate((el) => (el as HTMLElement).innerText))
    .toBe("First line\nSecond line");
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue("");
});

test("US-5: after done the reply is announced once, in full", async ({
  page,
}) => {
  await openChatAs(page, "Emma Carter");
  await sendAndWait(page, "Hello there");

  await expect(announcer(page)).toHaveText(STUB_REPLY);
  await expect(announcer(page)).toHaveAttribute("aria-live", "polite");
  await expect(indicator(page)).toHaveAttribute("aria-live", "polite");
  await expect(indicator(page)).toHaveText("");
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");
  await expect(conversation(page)).not.toHaveAttribute("aria-live", /.*/);
});

test("US-5: no horizontal scroll at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openChatAs(page, "Emma Carter");
  const longWord = "Supercalifragilistic".repeat(10);
  await sendAndWait(page, longWord);
  await expect(messages(page).nth(0)).toContainText(longWord);

  const fits = (el: Element) => el.scrollWidth <= el.clientWidth;
  expect(
    await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth <= root.clientWidth;
    }),
  ).toBe(true);
  expect(await conversation(page).evaluate(fits)).toBe(true);
});

test("US-5: the message field grows with its text up to six lines, then scrolls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openChatAs(page, "Emma Carter");
  const box = composer(page);
  const size = () =>
    box.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        client: el.clientHeight,
        scroll: el.scrollHeight,
        line: parseFloat(style.lineHeight),
        padding: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom),
      };
    });
  const start = (await size()).client;

  // Wraps to a second line: no overflow, so no scrollbar.
  await box.fill("Which tickets do I have for the next show?");
  await expect
    .poll(async () => {
      const { scroll, client } = await size();
      return scroll <= client;
    })
    .toBe(true);

  // Ten lines: the field stops at six lines and scrolls.
  await box.fill(
    Array.from({ length: 10 }, (_, i) => `Line ${i + 1}`).join("\n"),
  );
  await expect
    .poll(async () => {
      const { client, line, padding } = await size();
      return Math.abs(client - (6 * line + padding)) <= 1;
    })
    .toBe(true);
  const full = await size();
  expect(full.scroll).toBeGreaterThan(full.client);

  // After sending, the field is back to its start height.
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await expect.poll(async () => (await size()).client).toBe(start);
});

test("US-5: an auto-scrolled message keeps the top scroll padding under the header", async ({
  page,
}) => {
  // One reply taller than the log: the auto-scroll then aligns its top.
  const longReply = Array.from(
    { length: 40 },
    (_, i) => `Line ${i + 1} of a long reply.`,
  ).join("\n");
  await page.route("**/api/chat", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/x-ndjson",
      body: `${[
        { type: "text_delta", text: longReply },
        { type: "done", messageId: randomUUID(), unsourced: false },
      ]
        .map((event) => JSON.stringify(event))
        .join("\n")}\n`,
    }),
  );
  await page.setViewportSize({ width: 360, height: 480 });
  await openChatAs(page, "Emma Carter");
  await composer(page).fill("Tell me everything, please");
  await sendButton(page).click();
  await expect(messages(page).last()).toContainText("Line 40 of a long reply.");
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");

  const log = conversation(page);
  const padding = await log.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      top: parseFloat(style.scrollPaddingTop),
      bottom: parseFloat(style.scrollPaddingBottom),
    };
  });
  expect(padding.top).toBeGreaterThan(0);
  expect(padding.top).toBe(padding.bottom);

  await expect
    .poll(() => log.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
  const gap = async () => {
    const logBox = await log.boundingBox();
    const messageBox = await messages(page).last().boundingBox();
    return messageBox!.y - logBox!.y;
  };
  await expect.poll(gap).toBeGreaterThanOrEqual(padding.top - 1);
});

// The error frame (DESIGN.md §5.10): both lines inside its box. `reach` is
// how far the outline goes past the box (negative: inside it).
const frameLines = (el: Element) => {
  const style = getComputedStyle(el);
  return {
    border: `${style.borderTopStyle} ${style.borderTopWidth}`,
    outline: `${style.outlineStyle} ${style.outlineWidth}`,
    reach: parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth),
  };
};
const FRAME_INSIDE = { border: "solid 1px", outline: "solid 1px", reach: -4 };

test("US-17b: the chat's error frame draws both lines inside its box", async ({
  page,
}) => {
  await page.route("**/api/chat", (route) =>
    route.fulfill({ status: 500, json: { error: "Something went wrong" } }),
  );
  await openChatAs(page, "Emma Carter");
  await composer(page).fill("Hello there");
  await sendButton(page).click();
  const text = page.getByText(ERROR_TEXT, { exact: true });
  await expect(text).toBeVisible();
  expect(await text.locator("..").evaluate(frameLines)).toEqual(FRAME_INSIDE);
});

// Chat error scroll (Decision log "Chat error scroll"; DESIGN.md §5.11): a
// failed turn scrolls the log so the whole error frame is in view.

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

const ndjson = (...events: object[]) =>
  events.map((event) => `${JSON.stringify(event)}\n`).join("");

const fail = (route: Route) =>
  route.fulfill({ status: 500, json: { error: "Something went wrong" } });

// Answers the sends to /api/chat in order, one handler per send.
async function answerSends(
  page: Page,
  handlers: ((route: Route) => Promise<void>)[],
) {
  let sends = 0;
  await page.route("**/api/chat", (route) => handlers[sends++](route));
}

// A mocked reply longer than the log.
const longReply = (route: Route) =>
  route.fulfill({
    status: 200,
    contentType: "application/x-ndjson",
    body: ndjson(
      {
        type: "text_delta",
        text: Array.from({ length: 40 }, (_, i) => `Line ${i + 1}`).join("\n"),
      },
      { type: "done", messageId: randomUUID(), unsourced: false },
    ),
  });

// A chat longer than the log on a phone; its first send gets longReply.
async function openLongChat(page: Page) {
  await page.setViewportSize({ width: 360, height: 800 });
  await openChatAs(page, "Emma Carter");
  await composer(page).fill("Tell me everything, please");
  await sendButton(page).click();
  await expect(messages(page)).toHaveCount(2);
  await expect(messages(page).last()).toContainText("Line 40");
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");
}

test("US-5: in a long chat the error after a failed send is scrolled into view", async ({
  page,
}) => {
  await answerSends(page, [longReply, fail]);
  await openLongChat(page);
  // The error's status is in the log before there is an error.
  const status = conversation(page).getByRole("status");
  await expect(status).toHaveCount(1);
  await expect(status).toHaveText("");

  await composer(page).fill("Hello there");
  await sendButton(page).click();

  await expectErrorInView(page);
  await expect(status).toContainText(ERROR_TEXT);
  await expect(composer(page)).toBeFocused();
});

test("US-5: the error is scrolled into view again when Try again fails after scrolling up", async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await answerSends(page, [
    longReply,
    fail,
    async (route) => {
      await held;
      await fail(route);
    },
  ]);
  await openLongChat(page);
  await composer(page).fill("Hello there");
  await sendButton(page).click();
  await tryAgain(page).click();

  // The retry is on its way: the error is gone and the visitor scrolls up.
  const log = conversation(page);
  await expect(log).toHaveAttribute("aria-busy", "true");
  await expect(tryAgain(page)).toHaveCount(0);
  await log.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(messages(page).first()).toBeInViewport();
  await expect(messages(page).last()).not.toBeInViewport();

  release();
  await expectErrorInView(page);
  await expect(composer(page)).toBeFocused();
});

test("US-5: the error is scrolled into view when a reply fails while streaming", async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // route.fulfill sends a whole body at once, so the held stream comes from
  // a local server. The partial reply is short: removing a long one would
  // leave the log scrolled to its end, with the error in view by chance.
  const partial = "Let me look that up.";
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    response.write(ndjson({ type: "text_delta", text: partial }));
    void held.then(() =>
      response.end(ndjson({ type: "error", message: "Something went wrong" })),
    );
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  try {
    const { port } = server.address() as AddressInfo;
    await answerSends(page, [
      longReply,
      (route) => route.continue({ url: `http://127.0.0.1:${port}/` }),
    ]);
    await openLongChat(page);
    await composer(page).fill("Hello there");
    await sendButton(page).click();

    // The reply has started streaming.
    await expect(messages(page)).toHaveCount(4);
    await expect(messages(page).last()).toContainText(partial);
    await expect(conversation(page)).toHaveAttribute("aria-busy", "true");

    release();
    await expectErrorInView(page);
    await expect(messages(page)).toHaveCount(3);
    await expect(conversation(page)).not.toContainText(partial);
    await expect(composer(page)).toBeFocused();
  } finally {
    release();
    server.closeAllConnections();
    server.close();
  }
});

test("US-5: in a short chat an error scrolls nothing", async ({ page }) => {
  await answerSends(page, [fail]);
  await openChatAs(page, "Emma Carter");
  await composer(page).fill("Hello there");
  await sendButton(page).click();

  await expect(statusWith(page, ERROR_TEXT)).toBeVisible();
  await expect(tryAgain(page)).toBeInViewport({ ratio: 1 });
  expect(
    await conversation(page).evaluate((el) => ({
      top: el.scrollTop,
      overflows: el.scrollHeight > el.clientHeight,
    })),
  ).toEqual({ top: 0, overflows: false });
  expect(await pageScroll(page)).toEqual({ y: 0, overflows: false });
});

// Chat after browser back (Decision log "Chat browser back"; DESIGN.md §5.11
// "Loading after browser back"). The page was first loaded with an empty
// conversation, so its old payload has no entries unless a test reloads it.

const goodEvening = (page: Page) =>
  conversation(page).getByText("Good evening", { exact: true });

const isChatPost = (request: Request) =>
  request.method() === "POST" &&
  new URL(request.url()).pathname === "/api/chat";

test("US-5: after Switch persona and browser back the chat shows the current conversation and continues it, twice", async ({
  page,
}) => {
  await openChatAs(page, "Emma Carter");
  const firstTurn = page.waitForResponse((r) => isChatPost(r.request()));
  await sendAndWait(page, "First question");
  const conversationId = (await firstTurn).headers()["x-conversation-id"];
  expect(conversationId).toBeTruthy();

  await switchPersona(page);
  await page.goBack();
  await expect(page).toHaveURL("/chat");
  await expect(messages(page)).toHaveCount(2);
  await expect(messages(page).nth(0)).toContainText("First question");
  await expect(messages(page).nth(1)).toContainText(STUB_REPLY);
  await expect(chips(page)).toHaveCount(0);

  const secondTurn = page.waitForRequest(isChatPost);
  await sendAndWait(page, "Second question");
  expect((await secondTurn).postDataJSON().conversationId).toBe(conversationId);

  await switchPersona(page);
  await page.goBack();
  await expect(page).toHaveURL("/chat");
  await expect(messages(page)).toHaveCount(4);
  await expect(messages(page).nth(2)).toContainText("Second question");
});

test("US-5: a first load, a reload and Continue as make no extra page-data request", async ({
  page,
}) => {
  let requests = 0;
  page.on("request", (request) => {
    if (isPageData(request)) requests += 1;
  });
  // A whole turn before each count: a late extra request has gone out by then.
  await openChatAs(page, "Emma Carter");
  await sendAndWait(page, "After signing in");
  expect(requests).toBe(1);

  requests = 0;
  await page.reload();
  await expect(messages(page)).toHaveCount(2);
  await sendAndWait(page, "After a reload");
  expect(requests).toBe(0);

  await switchPersona(page);
  await continueAs(page, "Emma Carter").click();
  await expect(page).toHaveURL("/chat");
  await expect(messages(page)).toHaveCount(4);
  await sendAndWait(page, "After Continue as");
  expect(requests).toBe(1);
});

test("US-5: while the restored chat loads, the log is blank and busy and nothing can be sent", async ({
  page,
}) => {
  await openChatAs(page, "Emma Carter");
  await expect(goodEvening(page)).toBeVisible();
  await expect(chips(page)).toHaveCount(4);
  await sendAndWait(page, "Remember this, please");
  await switchPersona(page);

  const held = await holdPageData(page);
  await page.goBack();
  await expect(page).toHaveURL("/chat");
  await expect(conversation(page)).toHaveAttribute("aria-busy", "true");
  await expect(messages(page)).toHaveCount(0);
  await expect(goodEvening(page)).toHaveCount(0);
  await expect(chips(page)).toHaveCount(0);
  await expect(conversation(page)).toHaveText("");
  await expect(composer(page)).toBeDisabled();
  await expect(sendButton(page)).toBeDisabled();
  held.release();

  await expect(messages(page)).toHaveCount(2);
  await expect(messages(page).nth(0)).toContainText("Remember this, please");
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");
  await expect(composer(page)).toBeEnabled();
  await expect(sendButton(page)).toBeEnabled();
});

test("US-5: browser back after another persona signed in shows that persona's chat, never the old messages", async ({
  page,
  context,
}) => {
  await openChatAs(page, "Emma Carter");
  await sendAndWait(page, "Emma's question");
  // The page's payload now holds Emma's messages.
  await page.reload();
  await expect(conversation(page)).toContainText("Emma's question");
  await switchPersona(page);

  const other = await context.newPage();
  await openChatAs(other, "James Whitaker");
  await sendAndWait(other, "James's question");

  const held = await holdPageData(page);
  await page.goBack();
  await expect(page).toHaveURL("/chat");
  await expect(conversation(page)).toHaveAttribute("aria-busy", "true");
  await expect(conversation(page)).not.toContainText("Emma's question");
  held.release();

  await expect(conversation(page)).toContainText("James's question");
  await expectSignedInAs(page, "James Whitaker");
  await expect(messages(page)).toHaveCount(2);
  await expect(conversation(page)).not.toContainText("Emma's question");
  await expect(switchedStatus(page, "James Whitaker")).toHaveCount(0);
});

test("US-5: browser back without a customer session goes to the login screen", async ({
  page,
  context,
}) => {
  await openChatAs(page, "Emma Carter");
  await sendAndWait(page, "Before the sign-out");
  await switchPersona(page);
  await expect(continueAs(page, "Emma Carter")).toBeVisible();

  const other = await context.newPage();
  await other.goto("/");
  await other
    .getByRole("button", { name: "Sign out (customer)", exact: true })
    .click();
  await expect(continueAs(other, "Emma Carter")).toHaveCount(0);

  await page.goBack();
  // Only the refreshed login screen offers the sign-in: the one the user
  // left still said "Continue as".
  await expect(
    page.getByRole("button", { name: "Sign in as Emma Carter", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL("/");
});

test("US-5: after browser back the log is at its end and focus has not moved", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 480 });
  await openChatAs(page, "Emma Carter");
  await sendAndWait(page, "First question");
  const long = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join("\n");
  await sendAndWait(page, long);
  await switchPersona(page);

  const held = await holdPageData(page);
  await page.goBack();
  await expect(page).toHaveURL("/chat");
  await expect(conversation(page)).toHaveAttribute("aria-busy", "true");
  await switchPersonaLink(page).focus();
  await expect(switchPersonaLink(page)).toBeFocused();
  held.release();

  await expect(messages(page)).toHaveCount(4);
  await expect(messages(page).last()).toBeInViewport({ ratio: 1 });
  await expect(messages(page).first()).not.toBeInViewport();
  await expect(switchPersonaLink(page)).toBeFocused();
});

test("US-5: when the page-data request after browser back fails, a full page load shows the current chat", async ({
  page,
}) => {
  await openChatAs(page, "Emma Carter");
  await sendAndWait(page, "Remember this, please");
  await switchPersona(page);

  // Every page-data request from here on is aborted and counted.
  let aborted = 0;
  let documentsAfterAbort = 0;
  page.on("request", (request) => {
    if (
      aborted > 0 &&
      request.resourceType() === "document" &&
      new URL(request.url()).pathname === "/chat"
    ) {
      documentsAfterAbort += 1;
    }
  });
  await page.route(
    (url) => url.pathname === "/chat",
    async (route) => {
      if (!isPageData(route.request())) return route.continue();
      aborted += 1;
      await route.abort();
    },
  );
  await page.goBack();
  await expect.poll(() => aborted).toBe(1);
  await expect.poll(() => documentsAfterAbort).toBe(1);

  await expect(messages(page)).toHaveCount(2);
  await expect(messages(page).nth(0)).toContainText("Remember this, please");
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");
  await expect(composer(page)).toBeEnabled();
  await expect(sendButton(page)).toBeEnabled();
  expect(aborted).toBe(1);
});

// US-20a final polish (plan F1, F5, F6, F7).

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

const pageFits = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth <=
      document.documentElement.clientWidth,
  );

// 320 x 256 is a 1280 x 1024 window at 400% zoom (WCAG 1.4.10).
test("US-20: in a 320x256 window the log keeps 160px and a focused chip is not covered", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 256 });
  await openChatAs(page, "Emma Carter");
  await expect(chips(page)).toHaveCount(4);

  const log = await conversation(page).boundingBox();
  expect.soft(log!.height).toBeGreaterThanOrEqual(160);

  await signOutButton(page).focus();
  await page.keyboard.press("Tab");
  await expect(conversation(page)).toBeFocused();
  for (const chip of await chips(page).all()) {
    await page.keyboard.press("Tab");
    await expect(chip).toBeFocused();
    expect.soft(await chip.evaluate(uncovered)).toBe(1);
  }
  await page.keyboard.press("Tab");
  await expect(composer(page)).toBeFocused();
  expect.soft(await composer(page).evaluate(uncovered)).toBe(1);
});

test("US-20: the login screen, the chat and the operator panel have their own tab titles", async ({
  page,
}) => {
  await page.goto("/");
  await expect.soft(page).toHaveTitle("Theatre Support Assistant");
  await signInAs(page, "Emma Carter");
  await expect.soft(page).toHaveTitle("Chat · Theatre Support Assistant");
  await switchPersona(page);
  await page
    .getByRole("button", { name: "Sign in as operator", exact: true })
    .click();
  await expect(page).toHaveURL("/operator");
  await expect
    .soft(page)
    .toHaveTitle("Operator panel · Theatre Support Assistant");
});

test("US-20: the message field fits its text again when the window's width changes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 740, height: 700 });
  await openChatAs(page, "Emma Carter");
  // Three lines at 740px, more at 420px, and never more than six.
  await composer(page).fill("Can I bring a coat to my seat? ".repeat(6).trim());
  const size = () =>
    composer(page).evaluate((el) => ({
      client: el.clientHeight,
      hidden: el.scrollHeight - el.clientHeight,
    }));
  const wide = await size();
  expect(wide.hidden).toBeLessThanOrEqual(0);

  await page.setViewportSize({ width: 420, height: 700 });
  await expect.poll(async () => (await size()).hidden).toBeLessThanOrEqual(0);
  expect((await size()).client).toBeGreaterThan(wide.client);

  await page.setViewportSize({ width: 740, height: 700 });
  await expect.poll(async () => (await size()).client).toBe(wide.client);
});

test("US-20: 'Switch persona' and 'Sign out' share a row at every phone width", async ({
  page,
}) => {
  await openChatAs(page, "Emma Carter");
  for (const width of [320, 375, 430, 480]) {
    await page.setViewportSize({ width, height: 740 });
    const link = await switchPersonaLink(page).boundingBox();
    const button = await signOutButton(page).boundingBox();
    const middle = (box: typeof link) => box!.y + box!.height / 2;
    expect
      .soft(Math.abs(middle(link) - middle(button)), `at ${width}px`)
      .toBeLessThanOrEqual(1);
  }
});

test("US-20: at 320px a failed sign-out shows its alert with no horizontal scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route("**/api/logout", (route) =>
    route.fulfill({ status: 500, json: { error: "Something went wrong" } }),
  );
  await openChatAs(page, "Emma Carter");
  await signOutButton(page).click();

  const alert = page.getByRole("banner").getByRole("alert");
  await expect(alert).toHaveText("Something went wrong. Please try again.");
  await expect.soft(alert).toBeInViewport({ ratio: 1 });
  const button = (await signOutButton(page).boundingBox())!;
  const message = (await alert.boundingBox())!;
  expect
    .soft(message.y, "alert below the button")
    .toBeGreaterThanOrEqual(button.y + button.height);
  expect.soft(await pageFits(page), "no horizontal scroll").toBe(true);
});
