import { expect, test, type Page } from "@playwright/test";
import {
  STUB_TICKETS_LEAD_IN,
  STUB_TICKETS_TRIGGER,
} from "../src/agent/model/stub";
import { cardDayLabel, priceLabel, timeLabel } from "../src/agent/tools/labels";
import { planSeed, type UserKey } from "../src/db/seed/plan";
import { priceZoneLabel } from "../src/ui/ticket-card-view";

// US-7b Ticket card in the chat (SPEC §9.1, §5.9; Decision log "US-7b
// details"; DESIGN.md §5.1, §5.4, §5.7). The test server runs the fixed stub
// (CHAT_MODEL=stub): STUB_TICKETS_TRIGGER gets a real `get_my_tickets` call
// (no arguments) over theatre_test, then STUB_TICKETS_LEAD_IN, so the cards
// come from the real loop, tool and database. Expected tickets come from the
// seed plan for E2E_SEED_NOW, ordered as `listUpcomingTickets` (start time,
// then seat). Persona A's two tickets share one performance, so the reply
// also carries one seat map card (US-7c, e2e/seat-map.spec.ts).
//
// Other specs are not imported (that would register their tests); the few
// locators needed are repeated here.

interface ExpectedTicket {
  title: string;
  hallName: string;
  startsAt: Date;
  row: number;
  number: number;
  zone: string;
  price: string;
  status: "valid" | "returned";
}

function expectedTickets(userKey: UserKey): ExpectedTicket[] {
  const seedNow = process.env.E2E_SEED_NOW;
  if (!seedNow) throw new Error("E2E_SEED_NOW is not set by the global setup");
  const now = new Date(seedNow);
  const plan = planSeed(now);
  const tickets = plan.tickets
    .filter((t) => t.userKey === userKey)
    .map((t) => {
      const event = plan.events.find((e) => e.stableKey === t.eventStableKey)!;
      const hall = plan.halls.find((h) => h.key === event.hallKey)!;
      const seat = hall.seats.find(
        (s) =>
          s.section === t.seat.section &&
          s.row === t.seat.row &&
          s.number === t.seat.number,
      )!;
      return {
        title: event.title,
        hallName: hall.name,
        startsAt: event.startsAt,
        row: seat.row,
        number: seat.number,
        zone: priceZoneLabel(seat.priceZone),
        price: priceLabel(seat.price),
        status: t.status,
      };
    })
    .filter((t) => t.startsAt > now)
    .sort(
      (a, b) =>
        a.startsAt.getTime() - b.startsAt.getTime() ||
        a.row - b.row ||
        a.number - b.number,
    );
  if (tickets.length === 0) {
    throw new Error(`The seed has no upcoming tickets for persona ${userKey}`);
  }
  return tickets;
}

const conversation = (page: Page) =>
  page.getByRole("region", { name: "Conversation", exact: true });
const messages = (page: Page) =>
  conversation(page)
    .getByRole("list", { name: "Messages", exact: true })
    .getByRole("listitem")
    .filter({ has: page.getByText(/^(You|Box office)$/) });
const yourTickets = (page: Page) =>
  messages(page)
    .last()
    .getByRole("list", { name: "Your tickets", exact: true });
const cards = (page: Page) => yourTickets(page).getByRole("article");
const composer = (page: Page) =>
  page.getByRole("textbox", { name: "Your message", exact: true });
const sendButton = (page: Page) =>
  page.getByRole("button", { name: "Send", exact: true });
// No role: located by id (e2e skill, "CSS only for what has no role").
const announcer = (page: Page) => page.locator("#chat-announcer");

async function openChatAs(page: Page, displayName: string) {
  await page.goto("/");
  await page
    .getByRole("button", { name: `Sign in as ${displayName}`, exact: true })
    .click();
  await expect(page).toHaveURL("/chat");
  await expect(sendButton(page)).toBeEnabled();
}

// Sends the tickets trigger and waits for the end of the turn.
async function askForTickets(page: Page) {
  await composer(page).fill(STUB_TICKETS_TRIGGER);
  await sendButton(page).click();
  await expect(messages(page)).toHaveCount(2);
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");
}

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const countText = (n: number) =>
  n === 1 ? "1 ticket shown." : `${n} tickets shown.`;

test("US-7: the tickets trigger shows persona A's ticket cards under the reply", async ({
  page,
}) => {
  const tickets = expectedTickets("a");
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);

  const reply = messages(page).last();
  await expect(reply).toContainText("Box office");
  await expect(reply).toContainText(STUB_TICKETS_LEAD_IN);
  await expect(cards(page)).toHaveCount(tickets.length);
  await expect(cards(page).getByRole("heading", { level: 2 })).toHaveText(
    tickets.map((t) => t.title),
  );
  for (const [i, t] of tickets.entries()) {
    const card = cards(page).nth(i);
    await expect(card).toHaveAccessibleName(t.title);
    await expect(card).toContainText(t.hallName, { ignoreCase: true });
    await expect(card).toContainText("Admit one");
    await expect(card).toContainText(/curtain up/i);
    await expect(card).toContainText(timeLabel(t.startsAt));
    await expect(card).toContainText("Emma Carter");
    await expect(card).toContainText(/Status\s*Valid/i);
    // The stub as one ordered sequence: labels, then row, seat and price.
    await expect(card).toContainText(
      new RegExp(
        `Row\\s*Seat\\s*${escapeRegExp(t.zone)}\\s*${t.row}\\s*${t.number}\\s*${escapeRegExp(t.price)}`,
        "i",
      ),
    );
    await expect(card).not.toContainText(/returned/i);
    await expect(card.locator("s")).toHaveCount(0);
  }
  // No playbill list; the ticket cards are the reply's only articles (the
  // seat map is a figure, US-7c).
  await expect(
    reply.getByRole("list", { name: "Performances", exact: true }),
  ).toHaveCount(0);
  await expect(reply.getByRole("article")).toHaveCount(tickets.length);
  // The user's message holds no cards.
  await expect(
    messages(page).first().getByRole("list", { name: "Your tickets" }),
  ).toHaveCount(0);
});

test("US-7: after a reload the same ticket cards show under the same message", async ({
  page,
}) => {
  const tickets = expectedTickets("a");
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  await expect(cards(page)).toHaveCount(tickets.length);

  // Plan assumption 6: only the browser clock moves, to one hour before the
  // show, so the client words it "Today"; the server never does (persona A's
  // show starts at least 24h after the seed). A first render worded by the
  // browser clock would not match the server HTML. Errors are collected from
  // just before the reload until the cards are visible.
  const browserNow = new Date(tickets[0].startsAt.getTime() - 60 * 60 * 1000);
  await page.clock.setFixedTime(browserNow);
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text()}`);
  });

  await page.reload();
  await expect(sendButton(page)).toBeEnabled();
  await expect(messages(page)).toHaveCount(2);
  await expect(messages(page).first()).toContainText(STUB_TICKETS_TRIGGER);
  await expect(messages(page).last()).toContainText(STUB_TICKETS_LEAD_IN);
  await expect(cards(page).getByRole("heading", { level: 2 })).toHaveText(
    tickets.map((t) => t.title),
  );
  for (const [i, t] of tickets.entries()) {
    await expect(cards(page).nth(i)).toContainText(
      new RegExp(
        `Row\\s*Seat\\s*${escapeRegExp(t.zone)}\\s*${t.row}\\s*${t.number}\\s*${escapeRegExp(t.price)}`,
        "i",
      ),
    );
  }
  await expect(cards(page).first()).toContainText(
    `${cardDayLabel(tickets[0].startsAt, browserNow)} · Curtain up`,
  );
  expect(problems).toEqual([]);
});

test("US-7: persona B's returned ticket is worded and struck through", async ({
  page,
}) => {
  const [t] = expectedTickets("b");
  expect(t.status).toBe("returned");
  await openChatAs(page, "James Whitaker");
  await askForTickets(page);

  await expect(cards(page)).toHaveCount(1);
  const card = cards(page).first();
  await expect(card).toHaveAccessibleName(t.title);
  await expect(card).toContainText("James Whitaker");
  await expect(card).toContainText(/Status\s*Returned/i);
  await expect(card).not.toContainText(/Status\s*Valid/i);
  await expect(card).toContainText(
    "This ticket has been returned and is no longer valid.",
  );
  // Not colour alone: time, row, seat and price are struck through.
  await expect(card.locator("s")).toHaveText([
    timeLabel(t.startsAt),
    String(t.row),
    String(t.number),
    t.price,
  ]);
  await expect(announcer(page)).toHaveText(
    `${STUB_TICKETS_LEAD_IN} ${countText(1)}`,
  );
});

test("US-7: the reply is announced once with a ticket count, never the cards", async ({
  page,
}) => {
  const tickets = expectedTickets("a");
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);

  // Persona A's tickets share one performance: one seat map (US-7c).
  await expect(announcer(page)).toHaveText(
    `${STUB_TICKETS_LEAD_IN} ${countText(tickets.length).replace(" shown.", " and a seat map shown.")}`,
  );
  await expect(announcer(page)).not.toContainText(tickets[0].title);
  await expect(announcer(page)).not.toContainText("Emma Carter");
});

test("US-7: ARIA structure of a reply with ticket cards", async ({ page }) => {
  const tickets = expectedTickets("a");
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);

  const card = (title: string) => `
          - listitem:
            - article "${title}":
              - paragraph: /.+/
              - paragraph: Admit one
              - heading "${title}" [level=2]
              - paragraph: /.+ · Curtain up/
              - paragraph: /\\d{2}:\\d{2}/`;
  await expect(messages(page).last()).toMatchAriaSnapshot(`
    - listitem:
      - paragraph: Box office
      - paragraph: ${STUB_TICKETS_LEAD_IN}
      - list "Your tickets":${tickets.map((t) => card(t.title)).join("")}
  `);
});

test("US-7: the ticket cards keep the chat usable from the keyboard", async ({
  page,
}) => {
  const tickets = expectedTickets("a");
  await openChatAs(page, "Emma Carter");

  await composer(page).focus();
  await page.keyboard.type(STUB_TICKETS_TRIGGER);
  await page.keyboard.press("Enter");
  await expect(cards(page)).toHaveCount(tickets.length);
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");
  await expect(composer(page)).toBeFocused();

  // Nothing in a ticket card takes focus; the seat map is one stop, on the
  // customer's first seat (US-8b), after its "Expand map" (US-8c): the log,
  // the button, the map, then the composer.
  const expand = page.getByRole("button", { name: "Expand map", exact: true });
  const firstSeat = page.getByRole("button", { name: /, your seat$/ }).first();
  await composer(page).press("Shift+Tab");
  await expect(firstSeat).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(expand).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(conversation(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(expand).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(firstSeat).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(composer(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(sendButton(page)).toBeFocused();
});

test("US-7: at 320px the ticket cards reflow and the header stacks", async ({
  page,
}) => {
  const tickets = expectedTickets("a");
  await page.setViewportSize({ width: 320, height: 640 });
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  await expect(cards(page)).toHaveCount(tickets.length);

  expect(
    await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth <= root.clientWidth;
    }),
  ).toBe(true);
  expect(
    await conversation(page).evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);

  // Narrow card: the when group sits under the title.
  const first = cards(page).first();
  const title = await first.getByRole("heading", { level: 2 }).boundingBox();
  const when = await first.getByText(/Curtain up/i).boundingBox();
  expect(when!.y).toBeGreaterThanOrEqual(title!.y + title!.height - 1);
});

test("US-7: on a wide screen the ticket header has two columns", async ({
  page,
}) => {
  const tickets = expectedTickets("a");
  await page.setViewportSize({ width: 1024, height: 768 });
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  await expect(cards(page)).toHaveCount(tickets.length);

  // Wide card (>= 480px): the hall label and the when label share a line,
  // the when group on the right.
  const first = cards(page).first();
  const hall = await first
    .getByText(tickets[0].hallName, { exact: true })
    .boundingBox();
  const when = await first.getByText(/Curtain up/i).boundingBox();
  expect(Math.abs(when!.y - hall!.y)).toBeLessThanOrEqual(1);
  expect(when!.x).toBeGreaterThan(hall!.x + hall!.width);
});
