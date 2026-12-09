import { expect, test, type Page } from "@playwright/test";
import {
  STUB_TICKETS_LEAD_IN,
  STUB_TICKETS_TRIGGER,
} from "../src/agent/model/stub";
import { cardDayLabel, timeLabel } from "../src/agent/tools/labels";
import { planSeed } from "../src/db/seed/plan";

// US-7c Static seat map in the chat (SPEC §9.1, §9.2 item 3; DESIGN.md
// §5.8; Decision log "Seat map on phones", "US-7c details"). The test
// server runs the fixed stub (CHAT_MODEL=stub): STUB_TICKETS_TRIGGER gets a
// real `get_my_tickets` call over theatre_test, so persona A's two tickets
// for one performance come with one seat map card from the real loop, tool
// and database. Expectations come from the seed plan for E2E_SEED_NOW.
//
// Other specs are not imported (that would register their tests); the few
// locators needed are repeated here.

const SECTION: Record<string, string> = {
  studio: "Studio",
  stalls: "Stalls",
  balcony: "Balcony",
};

interface ExpectedMap {
  title: string;
  hallName: string;
  startsAt: Date;
  // Accessible names of persona A's seats.
  gold: string[];
  // The seat furthest from persona A's seats: drawn only in the whole hall.
  far: RegExp;
  ticketCount: number;
}

function expectedMap(): ExpectedMap {
  const seedNow = process.env.E2E_SEED_NOW;
  if (!seedNow) throw new Error("E2E_SEED_NOW is not set by the global setup");
  const now = new Date(seedNow);
  const plan = planSeed(now);
  const tickets = plan.tickets.filter((t) => {
    const event = plan.events.find((e) => e.stableKey === t.eventStableKey)!;
    return t.userKey === "a" && event.startsAt > now;
  });
  const keys = [...new Set(tickets.map((t) => t.eventStableKey))];
  if (keys.length !== 1 || tickets.some((t) => t.status !== "valid")) {
    throw new Error("Persona A should have valid tickets for one performance");
  }
  const event = plan.events.find((e) => e.stableKey === keys[0])!;
  const hall = plan.halls.find((h) => h.key === event.hallKey)!;
  const seats = tickets
    .map((t) =>
      hall.seats.find(
        (s) =>
          s.section === t.seat.section &&
          s.row === t.seat.row &&
          s.number === t.seat.number,
      )!,
    )
    .sort((a, b) => a.number - b.number);
  const cx = seats.reduce((sum, s) => sum + s.x, 0) / seats.length;
  const cy = seats.reduce((sum, s) => sum + s.y, 0) / seats.length;
  const far = hall.seats.reduce((best, s) =>
    Math.hypot(s.x - cx, s.y - cy) > Math.hypot(best.x - cx, best.y - cy)
      ? s
      : best,
  );
  return {
    title: event.title,
    hallName: hall.name,
    startsAt: event.startsAt,
    gold: seats.map(
      (s) =>
        `${SECTION[s.section]}, row ${s.row}, seat ${s.number}${s.isWheelchair ? ", wheelchair space" : ""}, your seat`,
    ),
    far: new RegExp(
      `^${SECTION[far.section]}, row ${far.row}, seat ${far.number}, (wheelchair space, )?(available|sold)$`,
    ),
    ticketCount: tickets.length,
  };
}

const CAPTION = "Part of the hall around your seats.";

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
const mapCard = (page: Page, m: ExpectedMap) =>
  yourTickets(page).getByRole("figure", { name: m.title, exact: true });
const mapGroup = (page: Page, m: ExpectedMap) =>
  mapCard(page, m).getByRole("group", {
    name: `${m.hallName} seat map for ${m.title}`,
    exact: true,
  });
const seat = (page: Page, m: ExpectedMap, name: string | RegExp) =>
  mapCard(page, m).getByRole("img", {
    name,
    ...(typeof name === "string" ? { exact: true } : {}),
  });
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

// The map card's own parts, checked live and after a reload.
async function expectMapCard(page: Page, m: ExpectedMap) {
  // Stored order: the ticket cards, then the performance's seat map.
  const items = yourTickets(page)
    .getByRole("listitem")
    .filter({
      has: page.locator(":scope > article, :scope > figure"),
    });
  await expect(items).toHaveCount(m.ticketCount + 1);
  for (let i = 0; i < m.ticketCount; i++) {
    await expect(items.nth(i).getByRole("article")).toHaveCount(1);
  }
  await expect(
    items
      .nth(m.ticketCount)
      .getByRole("figure", { name: m.title, exact: true }),
  ).toHaveCount(1);

  const card = mapCard(page, m);
  await expect(card.getByRole("heading", { level: 2 })).toHaveText(m.title);
  await expect(card).toContainText(m.hallName, { ignoreCase: true });
  await expect(card).toContainText(/curtain up/i);
  await expect(card).toContainText(timeLabel(m.startsAt));
  await expect(card).toContainText(
    m.gold.length === 1 ? "Your seat in gold" : "Your seats in gold",
  );
  await expect(card.getByRole("list").getByRole("listitem")).toHaveText([
    /^Available$/i,
    /^Sold$/i,
    /^Your seat$/i,
    /^Wheelchair space$/i,
  ]);
  for (const name of m.gold) await expect(seat(page, m, name)).toHaveCount(1);
}

test("US-7c: the seat map follows persona A's ticket cards, with both gold seats named", async ({
  page,
}) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);

  await expectMapCard(page, m);
  await expect(mapGroup(page, m)).toHaveCount(1);
  for (const name of m.gold) await expect(seat(page, m, name)).toBeVisible();
  // The user's message holds no map.
  await expect(messages(page).first().getByRole("figure")).toHaveCount(0);
  await expect(messages(page).last().getByRole("figure")).toHaveCount(1);
});

test("US-7c: after a reload the same seat map shows in the same place, with no hydration error", async ({
  page,
}) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  await expect(mapCard(page, m)).toBeVisible();

  // As the 7b reload test: only the browser clock moves, to one hour before
  // the show, so a first render worded by the browser clock would not match
  // the server HTML. Errors are collected from just before the reload.
  const browserNow = new Date(m.startsAt.getTime() - 60 * 60 * 1000);
  await page.clock.setFixedTime(browserNow);
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text()}`);
  });

  await page.reload();
  await expect(sendButton(page)).toBeEnabled();
  await expect(messages(page)).toHaveCount(2);
  await expect(messages(page).last()).toContainText(STUB_TICKETS_LEAD_IN);
  await expectMapCard(page, m);
  await expect(mapCard(page, m)).toContainText(
    `${cardDayLabel(m.startsAt, browserNow)} · Curtain up`,
  );
  expect(problems).toEqual([]);
});

test("US-7c: on a 360px phone the map shows the crop around your seats", async ({
  page,
}) => {
  const m = expectedMap();
  await page.setViewportSize({ width: 360, height: 740 });
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);

  const card = mapCard(page, m);
  // The dashed outline marks the cut edges. The crop wrapper has no role
  // (e2e skill, "CSS only for what has no role").
  await expect(card.locator(".seat-map-crop")).toHaveCSS(
    "outline-style",
    "dashed",
  );
  await expect(card.getByText(CAPTION, { exact: true })).toBeVisible();
  // One view in the accessibility tree: the crop, which has the gold seats
  // but not the seat furthest from them.
  await expect(mapGroup(page, m)).toHaveCount(1);
  for (const name of m.gold) await expect(seat(page, m, name)).toBeVisible();
  await expect(seat(page, m, m.far)).toHaveCount(0);

  // No horizontal scroll (WCAG 1.4.10).
  expect(
    await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth <= root.clientWidth;
    }),
  ).toBe(true);
  expect(
    await conversation(page).evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
});

test("US-7c: on a wide screen the map shows the whole hall", async ({
  page,
}) => {
  const m = expectedMap();
  await page.setViewportSize({ width: 1024, height: 768 });
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);

  const card = mapCard(page, m);
  await expect(card).toBeVisible();
  await expect(card.getByText(CAPTION, { exact: true })).toBeHidden();
  await expect(mapGroup(page, m)).toHaveCount(1);
  await expect(seat(page, m, m.far)).toHaveCount(1);
  await expect(seat(page, m, m.far)).toBeVisible();
  for (const name of m.gold) await expect(seat(page, m, name)).toBeVisible();
});

test("US-7c: the reply is announced with the ticket and seat map counts", async ({
  page,
}) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);

  const tickets = m.ticketCount === 1 ? "1 ticket" : `${m.ticketCount} tickets`;
  await expect(announcer(page)).toHaveText(
    `${STUB_TICKETS_LEAD_IN} ${tickets} and a seat map shown.`,
  );
  await expect(announcer(page)).not.toContainText(m.title);
  await expect(announcer(page)).not.toContainText(m.hallName);
});

test("US-7c: ARIA structure of the seat map card", async ({ page }) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);

  await expect(mapCard(page, m)).toMatchAriaSnapshot(`
    - figure "${m.title}":
      - paragraph: /.+/
      - heading "${m.title}" [level=2]
      - paragraph: /.+ · Curtain up/
      - paragraph: /\\d{2}:\\d{2}/
      - paragraph: /Your seats? in gold/
      - group "${m.hallName} seat map for ${m.title}":
${m.gold.map((name) => `        - img "${name}"`).join("\n")}
      - list:
        - listitem: Available
        - listitem: Sold
        - listitem: Your seat
        - listitem: Wheelchair space
  `);
});

test("US-7c: no seat takes keyboard focus", async ({ page }) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");

  await composer(page).focus();
  await page.keyboard.type(STUB_TICKETS_TRIGGER);
  await page.keyboard.press("Enter");
  await expect(mapCard(page, m)).toBeVisible();
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");
  await expect(composer(page)).toBeFocused();

  // Nothing in the cards takes focus: the log, then the composer.
  await composer(page).press("Shift+Tab");
  await expect(conversation(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(composer(page)).toBeFocused();
});
