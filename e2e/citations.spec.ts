import { expect, test, type Page } from "@playwright/test";
import { STUB_FAQ_REPLY, STUB_FAQ_TRIGGER } from "../src/agent/model/stub";

// US-11c Citation block in the chat (SPEC §7.4, §9.1; DESIGN.md §5.13;
// Decision log "Citation block look"; plan E1-E6). The test server runs the
// fixed stub (CHAT_MODEL=stub): the house-rules trigger gets a real
// `search_faq` call with STUB_FAQ_QUERY over the knowledge base loaded into
// theatre_test, then STUB_FAQ_REPLY citing the first result, so the
// citation comes from the real loop, tool, database and stream.
//
// The expected path and quote are hard-coded from kb/tickets.md, section
// "Returning a ticket": they hold only while `search_faq` ranks
// STUB_FAQ_QUERY ("Can I return a ticket I cannot use?") to that chunk
// first. If the knowledge base or the ranking changes, update them here.
//
// chat.spec.ts is not imported (that would register its tests); the few
// locators needed are repeated here.

const PATH = "Tickets · Returning a ticket";
const SPOKEN_PATH = "Tickets, Returning a ticket";
const QUOTE =
  "You can return a ticket up to 48 hours before the performance starts";
const BOLD = "48 hours before the performance starts";

const conversation = (page: Page) =>
  page.getByRole("region", { name: "Conversation", exact: true });
// Message items only: lists inside cards and quotes have list items too.
const messages = (page: Page) =>
  conversation(page)
    .getByRole("list", { name: "Messages", exact: true })
    .getByRole("listitem")
    .filter({ has: page.getByText(/^(You|Box office)$/) });
const reply = (page: Page) => messages(page).last();
const blocks = (page: Page) => reply(page).getByRole("figure");
const composer = (page: Page) =>
  page.getByRole("textbox", { name: "Your message", exact: true });
const sendButton = (page: Page) =>
  page.getByRole("button", { name: "Send", exact: true });
// No role: located by id (e2e skill, "CSS only for what has no role").
const announcer = (page: Page) => page.locator("#chat-announcer");

async function openChatAsEmma(page: Page) {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Sign in as Emma Carter", exact: true })
    .click();
  await expect(page).toHaveURL("/chat");
  await expect(sendButton(page)).toBeEnabled();
}

// Sends the trigger and waits for the end of the turn.
async function askHouseRules(page: Page) {
  await composer(page).fill(STUB_FAQ_TRIGGER);
  await sendButton(page).click();
  await expect(messages(page)).toHaveCount(2);
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");
  await expect(reply(page)).toContainText(STUB_FAQ_REPLY);
}

// One block after the reply text: label, path, then the quote with its
// bold part.
async function expectReturnsBlock(page: Page) {
  await expect(blocks(page)).toHaveCount(1);
  const block = blocks(page).first();
  await expect(block).toHaveAttribute("lang", "en");
  await expect(
    block.getByText("From our house rules", { exact: true }),
  ).toBeVisible();
  await expect(block.getByText(PATH, { exact: true })).toBeVisible();
  const quote = block.getByRole("blockquote");
  await expect(quote).toContainText(QUOTE);
  // `strong` has no locator role in this check; CSS within the quote.
  await expect(quote.locator("strong")).toHaveText(BOLD);
  // The block comes after the reply text in the message.
  const text = reply(page).getByText(STUB_FAQ_REPLY, { exact: true });
  expect(
    await text.evaluate(
      (el, figure) =>
        Boolean(
          el.compareDocumentPosition(figure!) &
          Node.DOCUMENT_POSITION_FOLLOWING,
        ),
      await block.elementHandle(),
    ),
  ).toBe(true);
}

async function expectNoMarkers(page: Page) {
  expect(await page.content()).not.toContain("[[cite:");
  expect(await page.locator("body").innerText()).not.toContain("[[cite:");
}

test("US-11c: a house-rules reply shows its citation block live and after reload", async ({
  page,
}) => {
  await openChatAsEmma(page);
  await askHouseRules(page);
  await expectReturnsBlock(page);
  await expectNoMarkers(page);

  await page.reload();
  await expect(sendButton(page)).toBeEnabled();
  await expect(messages(page)).toHaveCount(2);
  await expect(reply(page)).toContainText(STUB_FAQ_REPLY);
  await expectReturnsBlock(page);
  await expectNoMarkers(page);
});

test("US-11c: ARIA structure of the citation block", async ({ page }) => {
  await openChatAsEmma(page);
  await askHouseRules(page);
  await expect(reply(page)).toMatchAriaSnapshot(`
    - listitem:
      - paragraph: Box office
      - paragraph: ${STUB_FAQ_REPLY}
      - figure /From our house rules\\s*Tickets · Returning a ticket/:
        - blockquote
  `);
});

test("US-11c: the announcer reads the reply and the section path, never the quote", async ({
  page,
}) => {
  await openChatAsEmma(page);
  await askHouseRules(page);
  await expect(announcer(page)).toHaveText(
    `${STUB_FAQ_REPLY} From our house rules: ${SPOKEN_PATH}.`,
  );
  await expect(announcer(page)).not.toContainText(BOLD);
});

test("US-11c: the block fits 320px and takes no focus", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openChatAsEmma(page);
  await askHouseRules(page);
  await expect(blocks(page)).toHaveCount(1);

  expect(
    await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth <= root.clientWidth;
    }),
  ).toBe(true);
  expect(
    await conversation(page).evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  const focus = await blocks(page)
    .first()
    .evaluate((figure) => ({
      own: (figure as HTMLElement).tabIndex,
      inside: [...figure.querySelectorAll<HTMLElement>("*")].filter(
        (el) => el.tabIndex >= 0,
      ).length,
    }));
  expect(focus).toEqual({ own: -1, inside: 0 });
});
