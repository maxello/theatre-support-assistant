import { expect, test, type Locator, type Page } from "./fixtures";
import {
  STUB_TICKETS_LEAD_IN,
  STUB_TICKETS_TRIGGER,
} from "../src/agent/model/stub";
import {
  cardDayLabel,
  priceLabel,
  timeLabel,
  zoneLabel,
} from "../src/agent/tools/labels";
import type { PlanSeat } from "../src/db/seed/halls";
import { planSeed } from "../src/db/seed/plan";
import { CHAT_ERROR } from "../src/ui/chat-controller";

// US-7c Static seat map in the chat (SPEC §9.1, §9.2 item 3; DESIGN.md
// §5.8; Decision log "Seat map on phones", "US-7c details"). The test
// server runs the fixed stub (CHAT_MODEL=stub): STUB_TICKETS_TRIGGER gets a
// real `get_my_tickets` call over theatre_test, so persona A's two tickets
// for one performance come with one seat map card from the real loop, tool
// and database. Expectations come from the seed plan for E2E_SEED_NOW.
//
// US-8b Interactive seat map (DESIGN.md §5.8; Decision log "US-8b details"):
// selecting seats against the real seat route, the keyboard, the details
// panel and its states.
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
  hallKey: string;
  // Rows of the whole hall, nearest the stage first.
  rows: PlanSeat[][];
  // Persona A's two seats, side by side, left one first.
  yours: [ExpectedSeat, ExpectedSeat];
  // The other seats, by their state.
  available: ExpectedSeat[];
  sold: ExpectedSeat[];
  farSeat: ExpectedSeat;
}

interface ExpectedSeat {
  seat: PlanSeat;
  name: string;
  // The seat route's path.
  path: string;
  // The details panel's labels and values, in order.
  facts: [string, string][];
}

const STATE_WORDS = {
  available: { name: "available", status: "Available" },
  sold: { name: "sold", status: "Sold" },
  yours: { name: "your seat", status: "Your seat" },
} as const;

function expectedSeat(
  hallKey: string,
  seat: PlanSeat,
  state: keyof typeof STATE_WORDS,
): ExpectedSeat {
  const section = SECTION[seat.section];
  return {
    seat,
    name: `${section}, row ${seat.row}, seat ${seat.number}${seat.isWheelchair ? ", wheelchair space" : ""}, ${STATE_WORDS[state].name}`,
    path: `/api/halls/${hallKey}/seats/${seat.section}/${seat.row}/${seat.number}`,
    facts: [
      ["Section", section],
      ["Row", String(seat.row)],
      ["Seat", String(seat.number)],
      ["Status", STATE_WORDS[state].status],
      ["Zone", zoneLabel(seat.priceZone)!],
      ["Price", priceLabel(seat.price)],
      ["Access", seat.isWheelchair ? "Wheelchair space" : "Standard seat"],
      ["View", seat.viewDescription],
    ],
  };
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
  const soldSeats = plan.tickets
    .filter(
      (t) =>
        t.eventStableKey === event.stableKey &&
        t.status === "valid" &&
        t.userKey !== "a",
    )
    .map((t) => t.seat);
  const stateOf = (s: PlanSeat): keyof typeof STATE_WORDS =>
    seats.includes(s)
      ? "yours"
      : soldSeats.some(
            (o) =>
              o.section === s.section &&
              o.row === s.row &&
              o.number === s.number,
          )
        ? "sold"
        : "available";
  const inState = (state: keyof typeof STATE_WORDS) =>
    hall.seats
      .filter((s) => stateOf(s) === state)
      .map((s) => expectedSeat(hall.key, s, state));
  const [left, right] = seats.map((s) => expectedSeat(hall.key, s, "yours"));
  if (seats.length !== 2 || right.seat.number !== left.seat.number + 1) {
    throw new Error("Persona A should have two seats side by side");
  }
  const rows = hall.layout.sections.flatMap(({ section }) => {
    const own = hall.seats.filter((s) => s.section === section);
    return [...new Set(own.map((s) => s.row))]
      .sort((a, b) => a - b)
      .map((row) => own.filter((s) => s.row === row));
  });
  return {
    hallKey: hall.key,
    rows,
    yours: [left, right],
    available: inState("available"),
    sold: inState("sold"),
    farSeat: expectedSeat(hall.key, far, stateOf(far)),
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
// A seat, as a control or (cut by the crop's edge) an image: so "no such
// seat" covers both.
const seat = (page: Page, m: ExpectedMap, name: string | RegExp) => {
  const options = {
    name,
    ...(typeof name === "string" ? { exact: true } : {}),
  };
  const card = mapCard(page, m);
  return card.getByRole("button", options).or(card.getByRole("img", options));
};
// The details panel has no role (e2e skill, "CSS only for what has no role").
const panel = (card: Locator) => card.locator(".seat-details");
const pressed = (card: Locator) => card.getByRole("button", { pressed: true });
const closeButton = (card: Locator) =>
  card.getByRole("button", { name: "Close", exact: true });
const tryAgain = (card: Locator) =>
  card.getByRole("button", { name: "Try again", exact: true });

const HINT = "Select a seat to see its view and price.";
const LOADING = "Looking up this seat.";
const NOT_FOUND = "We couldn't find that seat.";

// The panel shows this seat's facts, and it is the one selected seat.
async function expectDetails(card: Locator, s: ExpectedSeat) {
  await expect(panel(card).locator("dt")).toHaveText(
    s.facts.map(([label]) => label),
  );
  await expect(panel(card).locator("dd")).toHaveText(
    s.facts.map(([, value]) => value),
  );
  await expect(pressed(card)).toHaveCount(1);
  await expect(pressed(card)).toHaveAccessibleName(s.name);
}

async function expectNoDetails(card: Locator) {
  await expect(panel(card)).toHaveText(HINT);
  await expect(pressed(card)).toHaveCount(0);
}

// Holds the seat's response until `release`, which then waits for it to
// arrive and for the page to have drawn twice, so a wrong update would show.
// It does not wait for the request to finish: the app never reads the body
// of a stale response, so Chromium does not report it as finished.
async function holdSeat(page: Page, s: ExpectedSeat) {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  await page.route(`**${s.path}`, async (route) => {
    await gate;
    await route.continue();
  });
  return async () => {
    const arrived = page.waitForResponse((r) => r.url().endsWith(s.path));
    open();
    await arrived;
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
  };
}

async function expectNoSidewaysScroll(page: Page) {
  expect(
    await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth <= root.clientWidth;
    }),
  ).toBe(true);
  expect(
    await conversation(page).evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
}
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
    /^Selected$/i,
    /^Keyboard focus$/i,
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
${m.gold.map((name) => `        - button "${name}"`).join("\n")}
      - list:
        - listitem: Available
        - listitem: Sold
        - listitem: Your seat
        - listitem: Wheelchair space
        - listitem: Selected
        - listitem: Keyboard focus
  `);
});

test("US-8b: the map is one tab stop between the log and the composer", async ({
  page,
}) => {
  const m = expectedMap();
  const [left, right] = m.yours;
  await openChatAs(page, "Emma Carter");

  await composer(page).focus();
  await page.keyboard.type(STUB_TICKETS_TRIGGER);
  await page.keyboard.press("Enter");
  await expect(mapCard(page, m)).toBeVisible();
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");
  await expect(composer(page)).toBeFocused();

  // One stop, the customer's first seat, both ways. "Expand map" (US-8c) is
  // the stop before it.
  const expand = mapCard(page, m).getByRole("button", {
    name: "Expand map",
    exact: true,
  });
  await page.keyboard.press("Shift+Tab");
  await expect(seat(page, m, left.name)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(expand).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(conversation(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(expand).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(seat(page, m, left.name)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(composer(page)).toBeFocused();

  // The seat reached by an arrow becomes the stop.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("ArrowRight");
  await expect(seat(page, m, right.name)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(expand).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(seat(page, m, right.name)).toBeFocused();

  // So does a clicked seat.
  const clicked = m.available[0];
  await seat(page, m, clicked.name).click();
  await expect(seat(page, m, clicked.name)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(expand).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(seat(page, m, clicked.name)).toBeFocused();
});

test("US-8b: clicking a seat shows its details", async ({ page }) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const card = mapCard(page, m);
  await expectNoDetails(card);

  for (const s of [m.available[0], m.sold[0], m.yours[0], m.farSeat]) {
    await seat(page, m, s.name).click();
    await expectDetails(card, s);
    await expect(seat(page, m, s.name)).toBeFocused();
  }

  // The selected seat again: the details stay.
  await seat(page, m, m.farSeat.name).click();
  await expectDetails(card, m.farSeat);

  // "Close" with the mouse.
  await closeButton(card).click();
  await expectNoDetails(card);
  await expect(seat(page, m, m.farSeat.name)).toBeFocused();
});

test("US-8b: a seat is found, selected and closed from the keyboard alone", async ({
  page,
}) => {
  const m = expectedMap();
  const [left, right] = m.yours;
  await openChatAs(page, "Emma Carter");
  await composer(page).focus();
  await page.keyboard.type(STUB_TICKETS_TRIGGER);
  await page.keyboard.press("Enter");
  const card = mapCard(page, m);
  await expect(card).toBeVisible();
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");

  await page.keyboard.press("Shift+Tab");
  await expect(seat(page, m, left.name)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(seat(page, m, right.name)).toBeFocused();

  // One row up (or down, from the first row), and nothing is selected yet.
  const { section, row } = right.seat;
  await page.keyboard.press(row > 1 ? "ArrowUp" : "ArrowDown");
  await expect(card.locator(":focus")).toHaveAccessibleName(
    new RegExp(`^${SECTION[section]}, row ${row > 1 ? row - 1 : 2}, seat `),
  );
  await expectNoDetails(card);
  // Back to the customer's row, by way of the map's one tab stop.
  await seat(page, m, left.name).focus();

  // Enter selects; focus stays; an arrow moves focus only.
  await page.keyboard.press("Enter");
  await expectDetails(card, left);
  await expect(seat(page, m, left.name)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(seat(page, m, right.name)).toBeFocused();
  await expectDetails(card, left);

  // Escape in the map closes and goes back to the selected seat.
  await page.keyboard.press("Escape");
  await expectNoDetails(card);
  await expect(seat(page, m, left.name)).toBeFocused();

  // Space selects; "Close" is the next stop after the map.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Space");
  await expectDetails(card, right);
  await expect(seat(page, m, right.name)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(closeButton(card)).toBeFocused();
  await page.keyboard.press("Enter");
  await expectNoDetails(card);
  await expect(seat(page, m, right.name)).toBeFocused();

  // Escape in the panel.
  await page.keyboard.press("Enter");
  await expectDetails(card, right);
  await page.keyboard.press("Tab");
  await expect(closeButton(card)).toBeFocused();
  await page.keyboard.press("Escape");
  await expectNoDetails(card);
  await expect(seat(page, m, right.name)).toBeFocused();
});

test("US-8b: the map's keys do not scroll the log, and a focused seat is in view", async ({
  page,
}) => {
  const m = expectedMap();
  const [left] = m.yours;
  // A log shorter than the map.
  await page.setViewportSize({ width: 1024, height: 600 });
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const card = mapCard(page, m);
  const focused = card.locator(":focus");
  const scrollTop = () => conversation(page).evaluate((el) => el.scrollTop);

  // Every key the page saw, and whether its default was prevented.
  await page.evaluate(() => {
    const seen: [string, boolean][] = [];
    (window as unknown as { seenKeys: typeof seen }).seenKeys = seen;
    window.addEventListener("keydown", (event) =>
      seen.push([event.key, event.defaultPrevented]),
    );
  });
  const seenKeys = () =>
    page.evaluate(() =>
      (window as unknown as { seenKeys: [string, boolean][] }).seenKeys.splice(
        0,
      ),
    );

  await composer(page).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(seat(page, m, left.name)).toBeFocused();
  await seenKeys();

  // Up to the first row, then down to the last: focus moves one row a key,
  // and the focused seat is always in view.
  const rowName = (row: PlanSeat[]) =>
    new RegExp(`^${SECTION[row[0].section]}, row ${row[0].row}, seat `);
  const start = m.rows.findIndex(
    (row) =>
      row[0].section === left.seat.section && row[0].row === left.seat.row,
  );
  for (let i = start - 1; i >= 0; i--) {
    await page.keyboard.press("ArrowUp");
    await expect(focused).toHaveAccessibleName(rowName(m.rows[i]));
    await expect(focused).toBeInViewport();
  }

  // At the edge, and when selecting, focus does not move: nothing scrolls.
  const expectStill = async (key: string) => {
    const name = await focused.getAttribute("aria-label");
    const before = await scrollTop();
    expect(name).toMatch(rowName(m.rows[0]));
    await page.keyboard.press(key);
    await expect(focused).toHaveAccessibleName(name!);
    expect(await scrollTop()).toBe(before);
  };
  await expectStill("ArrowUp");
  await expectStill("Space");
  await expect(pressed(card)).toHaveCount(1);
  await expectStill("Enter");

  for (const row of m.rows.slice(1)) {
    await page.keyboard.press("ArrowDown");
    await expect(focused).toHaveAccessibleName(rowName(row));
    await expect(focused).toBeInViewport();
  }
  await page.keyboard.press("ArrowDown");
  await expect(focused).toHaveAccessibleName(rowName(m.rows.at(-1)!));

  const keys = await seenKeys();
  expect(keys.map(([key]) => key)).toEqual([
    ...Array<string>(start + 1).fill("ArrowUp"),
    " ",
    "Enter",
    ...Array<string>(m.rows.length).fill("ArrowDown"),
  ]);
  expect(keys.filter(([, prevented]) => !prevented)).toEqual([]);
});

test("US-8b: rings show the focused and the selected seat", async ({
  page,
}) => {
  const m = expectedMap();
  const [left, right] = m.yours;
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const focusRing = (s: ExpectedSeat) =>
    seat(page, m, s.name).locator(".seat-focus-ring");
  const selectedRing = (s: ExpectedSeat) =>
    seat(page, m, s.name).locator(".seat-selected-ring");

  // A theme colour as computed styles give it: "rgb(r, g, b)".
  const colour = async (token: string) => {
    const hex = await page.evaluate(
      (name) =>
        getComputedStyle(document.documentElement).getPropertyValue(name),
      token,
    );
    expect(hex.trim()).toMatch(/^#[0-9a-f]{6}$/i);
    const [r, g, b] = hex
      .trim()
      .slice(1)
      .match(/../g)!
      .map((part) => parseInt(part, 16));
    return `rgb(${r}, ${g}, ${b})`;
  };
  const paper = await colour("--color-paper");
  const gold = await colour("--color-gold");
  const expectShown = async (ring: Locator, stroke: string) => {
    await expect(ring).toHaveCount(1);
    await expect(ring).not.toHaveCSS("display", "none");
    await expect(ring).toHaveCSS("stroke", stroke);
    await expect(ring).toHaveCSS("stroke-width", "2px");
    await expect(ring).toHaveCSS("fill", "none");
  };

  // The legend always shows both rings, with no seat focused.
  const legendItem = (text: RegExp) =>
    mapCard(page, m).getByRole("listitem").filter({ hasText: text });
  await expect(mapCard(page, m).locator(":focus")).toHaveCount(0);
  await expectShown(
    legendItem(/^Selected$/i).locator(".seat-selected-ring"),
    gold,
  );
  await expectShown(
    legendItem(/^Keyboard focus$/i).locator(".seat-focus-ring"),
    paper,
  );

  await composer(page).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(seat(page, m, left.name)).toBeFocused();
  await expect(focusRing(left)).toHaveCSS("display", "inline");
  await expectShown(focusRing(left), paper);
  await expect(focusRing(right)).toHaveCSS("display", "none");
  await expect(selectedRing(left)).toHaveCount(0);

  // Selected and focused: both rings.
  await page.keyboard.press("Enter");
  await expect(selectedRing(left)).toHaveCSS("display", "inline");
  await expectShown(selectedRing(left), gold);
  await expect(selectedRing(left)).not.toHaveCSS("stroke-dasharray", "none");
  await expect(focusRing(left)).toHaveCSS("display", "inline");

  // Focus moves on; the selection stays.
  await page.keyboard.press("ArrowRight");
  await expect(focusRing(right)).toHaveCSS("display", "inline");
  await expect(focusRing(left)).toHaveCSS("display", "none");
  await expect(selectedRing(left)).toHaveCSS("display", "inline");
  await expect(selectedRing(right)).toHaveCount(0);
});

test.describe("on a touch phone", () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 740 } });

  test("US-8b: a tap on the crop shows the seat's details", async ({
    page,
  }) => {
    const m = expectedMap();
    await openChatAs(page, "Emma Carter");
    await askForTickets(page);
    const card = mapCard(page, m);
    await expect(card.getByText(CAPTION, { exact: true })).toBeVisible();
    await expectNoDetails(card);

    for (const s of m.yours) {
      await seat(page, m, s.name).tap();
      await expectDetails(card, s);
    }
    await expectNoSidewaysScroll(page);

    // The same at 320px (WCAG 1.4.10).
    await page.setViewportSize({ width: 320, height: 740 });
    await expectDetails(card, m.yours[1]);
    await expectNoSidewaysScroll(page);

    await closeButton(card).tap();
    await expectNoDetails(card);
  });
});

test("US-8b: after a reload nothing is selected and seats still work, with no hydration error", async ({
  page,
}) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const card = mapCard(page, m);
  await seat(page, m, m.yours[0].name).click();
  await expectDetails(card, m.yours[0]);

  // As the 7c reload test: the browser clock differs from the server's.
  await page.clock.setFixedTime(new Date(m.startsAt.getTime() - 3_600_000));
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text()}`);
  });
  await page.reload();
  await expect(sendButton(page)).toBeEnabled();
  await expectNoDetails(card);
  await seat(page, m, m.yours[1].name).click();
  await expectDetails(card, m.yours[1]);
  expect(problems).toEqual([]);
});

test("US-8b: ARIA structure of the seat map card with the details open", async ({
  page,
}) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const [left, right] = m.yours;
  await seat(page, m, left.name).click();
  await expectDetails(mapCard(page, m), left);

  await expect(mapCard(page, m)).toMatchAriaSnapshot(`
    - figure "${m.title}":
      - group "${m.hallName} seat map for ${m.title}":
        - button "${left.name}" [pressed]
        - button "${right.name}" [pressed=false]
${left.facts
  .map(
    ([label, value]) =>
      `      - term: ${label}\n      - definition: ${JSON.stringify(value)}`,
  )
  .join("\n")}
      - button "Close"
      - list:
        - listitem: Available
        - listitem: Sold
        - listitem: Your seat
        - listitem: Wheelchair space
        - listitem: Selected
        - listitem: Keyboard focus
  `);
});

test("US-8b: a slow answer for an earlier seat changes nothing", async ({
  page,
}) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const card = mapCard(page, m);
  const [first, second] = m.available;
  const release = await holdSeat(page, first);

  await seat(page, m, first.name).click();
  await expect(panel(card)).toContainText(LOADING);
  await expect(pressed(card)).toHaveAccessibleName(first.name);

  await seat(page, m, second.name).click();
  await expectDetails(card, second);
  await release();
  await expectDetails(card, second);
});

test("US-8b: an answer that arrives after Close changes nothing", async ({
  page,
}) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const card = mapCard(page, m);
  const release = await holdSeat(page, m.yours[0]);

  await seat(page, m, m.yours[0].name).click();
  await expect(panel(card)).toContainText(LOADING);
  await closeButton(card).click();
  await expectNoDetails(card);
  await expect(seat(page, m, m.yours[0].name)).toBeFocused();
  await release();
  await expectNoDetails(card);
});

test("US-8b: a seat that is not found, and an error with Try again", async ({
  page,
}) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const card = mapCard(page, m);
  const [missing, broken] = m.available;
  await page.route(`**${missing.path}`, (route) =>
    route.fulfill({ status: 404, json: { error: "Not found" } }),
  );
  await page.route(`**${broken.path}`, (route) =>
    route.fulfill({ status: 500, json: { error: "Something went wrong" } }),
  );

  await seat(page, m, missing.name).click();
  await expect(panel(card)).toContainText(NOT_FOUND);
  await expect(closeButton(card)).toBeVisible();
  await expect(tryAgain(card)).toHaveCount(0);

  await seat(page, m, broken.name).click();
  await expect(panel(card)).toContainText(CHAT_ERROR);
  await expect(panel(card)).not.toContainText(NOT_FOUND);
  await expect(tryAgain(card)).toBeVisible();

  // Now the real route answers.
  await page.unroute(`**${broken.path}`);
  await tryAgain(card).click();
  await expectDetails(card, broken);
  await expect(seat(page, m, broken.name)).toBeFocused();
});

test("US-8b: signed out in another tab, selecting a seat goes to the login screen", async ({
  page,
  context,
}) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);

  const other = await context.newPage();
  await other.goto("/");
  const signOut = other.getByRole("button", {
    name: "Sign out (customer)",
    exact: true,
  });
  await signOut.click();
  await expect(signOut).toHaveCount(0);

  await seat(page, m, m.yours[0].name).click();
  await expect(page).toHaveURL("/");
  await expect(
    page.getByRole("button", { name: "Sign in as Emma Carter", exact: true }),
  ).toBeVisible();
});

test("US-8b: two seat maps have independent selections", async ({ page }) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  await composer(page).fill(STUB_TICKETS_TRIGGER);
  await sendButton(page).click();
  await expect(messages(page)).toHaveCount(4);
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");

  const cardOf = (message: number) =>
    messages(page)
      .nth(message)
      .getByRole("figure", { name: m.title, exact: true });
  const pick = (card: Locator, s: ExpectedSeat) =>
    card.getByRole("button", { name: s.name, exact: true }).click();
  const [one, two] = [cardOf(1), cardOf(3)];
  await expectNoDetails(one);
  await pick(one, m.yours[0]);
  await expectDetails(one, m.yours[0]);
  await expectNoDetails(two);
  await pick(two, m.available[0]);
  await expectDetails(two, m.available[0]);
  await expectDetails(one, m.yours[0]);
  await closeButton(one).click();
  await expectNoDetails(one);
  await expectDetails(two, m.available[0]);
});

test("US-8b: the selection survives a change of width, and Close returns focus to the view shown", async ({
  page,
}) => {
  const m = expectedMap();
  const [left, right] = m.yours;
  await page.setViewportSize({ width: 1024, height: 768 });
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const card = mapCard(page, m);

  // A seat that the crop does not draw: the details stay, and Close goes to
  // the crop's tab stop.
  await seat(page, m, m.farSeat.name).click();
  await expectDetails(card, m.farSeat);
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(card.getByText(CAPTION, { exact: true })).toBeVisible();
  await expect(seat(page, m, m.farSeat.name)).toHaveCount(0);
  await expect(panel(card).locator("dd")).toHaveText(
    m.farSeat.facts.map(([, value]) => value),
  );
  await closeButton(card).click();
  await expectNoDetails(card);
  await expect(seat(page, m, left.name)).toBeFocused();

  // A seat in both views.
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(card.getByText(CAPTION, { exact: true })).toBeHidden();
  await seat(page, m, right.name).click();
  await expectDetails(card, right);
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(card.getByText(CAPTION, { exact: true })).toBeVisible();
  await expectDetails(card, right);
  await closeButton(card).click();
  await expectNoDetails(card);
  await expect(seat(page, m, right.name)).toBeFocused();
});

test("US-8b: seats stay at least 24px apart in every view (WCAG 2.5.8)", async ({
  page,
}) => {
  const m = expectedMap();
  await page.setViewportSize({ width: 700, height: 740 });
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const card = mapCard(page, m);
  const caption = card.getByText(CAPTION, { exact: true });

  // The smallest distance between the centres of two seat controls of the
  // map shown now.
  const expectPitch = async (width: number) => {
    const { count, smallest } = await card.evaluate((el) => {
      const svg = [...el.querySelectorAll(".seat-map-svg")].find(
        (s) => s.getClientRects().length > 0,
      );
      const centres = [
        ...(svg?.querySelectorAll('[role="button"] .seat-body') ?? []),
      ].map((body) => {
        const box = body.getBoundingClientRect();
        return [box.x + box.width / 2, box.y + box.height / 2];
      });
      let smallest = Infinity;
      centres.forEach(([x, y], i) => {
        for (const [x2, y2] of centres.slice(i + 1)) {
          smallest = Math.min(smallest, Math.hypot(x - x2, y - y2));
        }
      });
      return { count: centres.length, smallest };
    });
    expect(count).toBeGreaterThan(10);
    expect(smallest, `at ${width}px`).toBeGreaterThanOrEqual(24);
  };

  // The whole hall shows from a 480px map area: the rest of the page's width
  // beside the map is the same at every width here.
  const area = await card
    .locator(".seat-map-area")
    .evaluate((el) => el.getBoundingClientRect().width);
  const wholeFrom = 480 + (700 - area);

  for (const width of [320, 360, wholeFrom - 1]) {
    await page.setViewportSize({ width, height: 740 });
    await expect(caption).toBeVisible();
    await expectPitch(width);
  }
  await page.setViewportSize({ width: wholeFrom, height: 740 });
  await expect(caption).toBeHidden();
  await expectPitch(wholeFrom);
});

for (const width of [360, 1024]) {
  test(`US-8b: at ${width}px the card does not jump while seat details load`, async ({
    page,
  }) => {
    const m = expectedMap();
    await page.setViewportSize({ width, height: 740 });
    await openChatAs(page, "Emma Carter");
    await askForTickets(page);
    const card = mapCard(page, m);
    const bars = panel(card).locator(".seat-fact-bar");
    await expectNoDetails(card);
    await expect(bars).toHaveCount(0);

    // An own seat, then seats of another status: one of another zone, and a
    // sold one. On the phone, from those the crop can select.
    const selectable = async (seats: ExpectedSeat[]) => {
      const found: ExpectedSeat[] = [];
      for (const s of seats) {
        const control = card.getByRole("button", { name: s.name, exact: true });
        if ((await control.count()) === 1) found.push(s);
      }
      return found;
    };
    const own = m.yours[0];
    const otherZone = (await selectable(m.available)).find(
      (s) => s.seat.priceZone !== own.seat.priceZone,
    );
    if (!otherZone) throw new Error("No selectable seat of another zone");
    const sold = (await selectable(m.sold)).slice(0, 1);

    // The panel's height, and where "Close" and each fact's label sit in it.
    const heightOf = () =>
      panel(card).evaluate((el) => el.getBoundingClientRect().height);
    const closeTop = async () => {
      const top = await closeButton(card).evaluate(
        (el) => el.getBoundingClientRect().top,
      );
      const from = await panel(card).evaluate(
        (el) => el.getBoundingClientRect().top,
      );
      return top - from;
    };
    const labelPlaces = () =>
      panel(card).evaluate((el) => {
        const from = el.getBoundingClientRect();
        return [...el.querySelectorAll("dt")].map((dt) => {
          const box = dt.getBoundingClientRect();
          return [
            Math.round(box.left - from.left),
            Math.round(box.top - from.top),
          ];
        });
      });

    let height: number | null = null;
    let places: number[][] | null = null;
    for (const s of [own, otherZone, ...sold]) {
      const release = await holdSeat(page, s);
      await seat(page, m, s.name).click();
      await expect(panel(card)).toContainText(LOADING);
      const loadingHeight = await heightOf();
      const loadingClose = await closeTop();
      const barCount = await bars.count();
      await closeButton(card).focus();

      await release();
      await expectDetails(card, s);
      expect(loadingHeight, `loading ${s.name}`).toBeCloseTo(
        await heightOf(),
        1,
      );
      expect(loadingClose).toBeCloseTo(await closeTop(), 1);
      await expect(closeButton(card)).toBeFocused();
      expect(barCount).toBe(4);
      await expect(bars).toHaveCount(0);

      // The same height and places as the seat before.
      height ??= await heightOf();
      places ??= await labelPlaces();
      expect(await heightOf(), `loaded ${s.name}`).toBeCloseTo(height, 1);
      expect(await labelPlaces()).toEqual(places);
    }
    await expectNoSidewaysScroll(page);
  });
}

test("US-8b: the crop's caption lines up with the card's text", async ({
  page,
}) => {
  const m = expectedMap();
  await page.setViewportSize({ width: 360, height: 740 });
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const card = mapCard(page, m);

  // Where the text itself starts.
  const textStart = (text: Locator) =>
    text.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().left;
    });
  const caption = card.getByText(CAPTION, { exact: true });
  await expect(caption).toBeVisible();
  expect(await textStart(caption)).toBeCloseTo(
    await textStart(card.getByText("Your seats in gold", { exact: true })),
    1,
  );
});

// US-8c "Expand map" (DESIGN.md §5.8 "Expand"; Decision log "US-8c
// details"): the whole hall in a modal dialog, sharing the card's selection.

const expandButton = (card: Locator) =>
  card.getByRole("button", { name: "Expand map", exact: true });
const mapDialog = (page: Page, m: ExpectedMap) =>
  page.getByRole("dialog", { name: m.title, exact: true });
const closeMap = (dialog: Locator) =>
  dialog.getByRole("button", { name: "Close map", exact: true });
const dialogSeat = (dialog: Locator, s: ExpectedSeat) =>
  dialog.getByRole("button", { name: s.name, exact: true });
// No roles: the dialog's scrolling parts (e2e skill, "CSS only for what has
// no role").
const dialogFrame = (dialog: Locator) => dialog.locator(".seat-map-frame");
const mapArea = (dialog: Locator) => dialog.locator(".seat-map-scroll");
const detailsArea = (dialog: Locator) => dialog.locator(".seat-map-details");

// Opens a card's map with the mouse.
async function expandMap(page: Page, m: ExpectedMap, card = mapCard(page, m)) {
  await expect(expandButton(card)).toBeVisible();
  await expandButton(card).click();
  const dialog = mapDialog(page, m);
  await expect(dialog).toBeVisible();
  await expect(page.locator("dialog")).toHaveCount(1);
  return dialog;
}

// The dialog leaves the accessibility tree as soon as it closes, but the
// <dialog> element (with its own details panel, inside the card) stays in the
// DOM until its queued "close" event has run. The seat map's is the page's
// only <dialog>.
async function expectMapClosed(page: Page, m: ExpectedMap) {
  await expect(mapDialog(page, m)).toHaveCount(0);
  await expect(page.locator("dialog")).toHaveCount(0);
}

const boxOf = (locator: Locator) =>
  locator.evaluate((el) => {
    const { left, top, right, bottom, width, height } =
      el.getBoundingClientRect();
    return { left, top, right, bottom, width, height };
  });

const scrollOf = (locator: Locator) =>
  locator.evaluate((el) => ({
    left: el.scrollLeft,
    top: el.scrollTop,
    maxLeft: el.scrollWidth - el.clientWidth,
    maxTop: el.scrollHeight - el.clientHeight,
  }));

// The whole of a seat's ring is inside the visible part of the map area.
async function expectRingInMap(
  s: Locator,
  ring: ".seat-selected-ring" | ".seat-focus-ring",
) {
  await expect(s.locator(ring)).toHaveCount(1);
  await expect
    .poll(
      () =>
        s.locator(ring).evaluate((el) => {
          const box = el.getBoundingClientRect();
          const map = el.closest(".seat-map-scroll")!;
          const area = map.getBoundingClientRect();
          const left = area.left + map.clientLeft;
          const top = area.top + map.clientTop;
          // The smallest distance to an edge; below 0 the ring is cut.
          return box.width === 0
            ? -Infinity
            : Math.min(
                box.left - left,
                box.top - top,
                left + map.clientWidth - box.right,
                top + map.clientHeight - box.bottom,
              );
        }),
      { message: `${ring} inside the map` },
    )
    .toBeGreaterThanOrEqual(0);
}

// The map is scrolled so that the middle of these seats is in the middle of
// the map area, as far as it scrolls.
async function expectCentredOn(dialog: Locator, seats: ExpectedSeat[]) {
  const boxes = [];
  for (const s of seats) {
    boxes.push(await boxOf(dialogSeat(dialog, s).locator(".seat-body")));
  }
  const area = await boxOf(mapArea(dialog));
  const at = await scrollOf(mapArea(dialog));
  const x =
    (Math.min(...boxes.map((b) => b.left)) +
      Math.max(...boxes.map((b) => b.right))) /
      2 -
    area.left +
    at.left;
  const y =
    (Math.min(...boxes.map((b) => b.top)) +
      Math.max(...boxes.map((b) => b.bottom))) /
      2 -
    area.top +
    at.top;
  const clamp = (v: number, max: number) => Math.max(0, Math.min(v, max));
  const left = clamp(x - area.width / 2, at.maxLeft);
  const top = clamp(y - area.height / 2, at.maxTop);
  expect(Math.abs(at.left - left), "sideways").toBeLessThanOrEqual(2);
  expect(Math.abs(at.top - top), "up and down").toBeLessThanOrEqual(2);
}

// An expected seat by its accessible name.
const byName = (m: ExpectedMap, name: string | null) => {
  const found = [...m.yours, ...m.available, ...m.sold].find(
    (s) => s.name === name,
  );
  if (!found) throw new Error(`No expected seat named ${name}`);
  return found;
};

test("US-8c: Expand map opens the whole hall; Close map closes it and gives focus back", async ({
  page,
}) => {
  const m = expectedMap();
  await page.setViewportSize({ width: 360, height: 640 });
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const card = mapCard(page, m);
  // The card shows the crop, without the furthest seat.
  await expect(seat(page, m, m.far)).toHaveCount(0);
  await expectMapClosed(page, m);

  let dialog = await expandMap(page, m);
  await expect(closeMap(dialog)).toBeFocused();
  await expect(dialog).toContainText(m.hallName, { ignoreCase: true });
  await expect(
    dialog.getByRole("heading", { level: 2, name: m.title, exact: true }),
  ).toBeVisible();
  await expect(dialogSeat(dialog, m.farSeat)).toHaveCount(1);
  expect(await dialog.evaluate((el) => el.matches(":modal"))).toBe(true);

  await closeMap(dialog).click();
  await expectMapClosed(page, m);
  await expect(expandButton(card)).toBeFocused();

  // On a wide screen, a click on the (opaque) backdrop does nothing.
  await page.setViewportSize({ width: 1280, height: 800 });
  dialog = await expandMap(page, m);
  const [backdrop, curtain] = await dialog.evaluate((el) => {
    const probe = document.createElement("i");
    probe.style.color = "var(--color-curtain)";
    el.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return [getComputedStyle(el, "::backdrop").backgroundColor, colour];
  });
  expect(backdrop).toBe(curtain);
  await page.mouse.click(8, 400);
  await page.mouse.click(640, 8);
  await expect(dialog).toBeVisible();
  await closeMap(dialog).click();
  await expectMapClosed(page, m);
  await expect(expandButton(card)).toBeFocused();
});

test("US-8c: Escape closes the dialog with the details open, and the selection stays", async ({
  page,
}) => {
  const m = expectedMap();
  const s = m.yours[1];
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const card = mapCard(page, m);

  // From the seat.
  let dialog = await expandMap(page, m);
  await dialogSeat(dialog, s).click();
  await expectDetails(dialog, s);
  await expect(dialogSeat(dialog, s)).toBeFocused();
  await page.keyboard.press("Escape");
  await expectMapClosed(page, m);
  await expect(expandButton(card)).toBeFocused();
  await expectDetails(card, s);

  // From the details panel.
  dialog = await expandMap(page, m);
  await closeButton(dialog).focus();
  await page.keyboard.press("Escape");
  await expectMapClosed(page, m);
  await expect(expandButton(card)).toBeFocused();
  await expectDetails(card, s);
});

test("US-8c: the expanded map works from the keyboard alone", async ({
  page,
}) => {
  const m = expectedMap();
  const [left, right] = m.yours;
  await openChatAs(page, "Emma Carter");
  await composer(page).focus();
  await page.keyboard.type(STUB_TICKETS_TRIGGER);
  await page.keyboard.press("Enter");
  const card = mapCard(page, m);
  await expect(card).toBeVisible();
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");

  // Back from the composer: the map, "Expand map".
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(expandButton(card)).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = mapDialog(page, m);
  await expect(closeMap(dialog)).toBeFocused();

  // The map is one stop, the customer's first seat.
  await page.keyboard.press("Tab");
  await expect(dialogSeat(dialog, left)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(dialogSeat(dialog, right)).toBeFocused();
  await expectNoDetails(dialog);
  await page.keyboard.press("Enter");
  await expectDetails(dialog, right);
  await expect(dialogSeat(dialog, right)).toBeFocused();

  // "Close" in the panel: the details only, and back to the seat.
  await page.keyboard.press("Tab");
  await expect(closeButton(dialog)).toBeFocused();
  await page.keyboard.press("Enter");
  await expectNoDetails(dialog);
  await expect(dialogSeat(dialog, right)).toBeFocused();

  await page.keyboard.press("Space");
  await expectDetails(dialog, right);
  await page.keyboard.press("Shift+Tab");
  await expect(closeMap(dialog)).toBeFocused();
  await page.keyboard.press("Enter");
  await expectMapClosed(page, m);
  await expect(expandButton(card)).toBeFocused();
  await expectDetails(card, right);
  await page.keyboard.press("Tab");
  await expect(seat(page, m, right.name)).toBeFocused();
});

test("US-8c: the card and the dialog share one selection", async ({ page }) => {
  const m = expectedMap();
  const [inCard, inDialog] = [m.yours[0], m.available[0]];
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const card = mapCard(page, m);

  await expect(expandButton(card)).toBeVisible();
  await seat(page, m, inCard.name).click();
  await expectDetails(card, inCard);
  let dialog = await expandMap(page, m);
  await expectDetails(dialog, inCard);
  await dialogSeat(dialog, inDialog).click();
  await expectDetails(dialog, inDialog);
  await closeMap(dialog).click();
  await expectMapClosed(page, m);
  await expectDetails(card, inDialog);

  // "Close" in the panel closes the details, not the dialog.
  dialog = await expandMap(page, m);
  await closeButton(dialog).click();
  await expectNoDetails(dialog);
  await expect(dialog).toBeVisible();
  await expect(dialogSeat(dialog, inDialog)).toBeFocused();
  await closeMap(dialog).click();
  await expectMapClosed(page, m);
  await expectNoDetails(card);
});

test("US-8c: the map opens centred on your seats, or on the selected seat", async ({
  page,
}) => {
  const m = expectedMap();
  await page.setViewportSize({ width: 360, height: 640 });
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);

  let dialog = await expandMap(page, m);
  const atYours = await scrollOf(mapArea(dialog));
  expect(atYours.maxLeft).toBeGreaterThan(100);
  expect(atYours.maxTop).toBeGreaterThan(100);
  await expectCentredOn(dialog, m.yours);

  // The furthest seat: on a phone only the dialog can select it. Opened
  // again after the map has been scrolled away from it.
  await dialogSeat(dialog, m.farSeat).click();
  await expectDetails(dialog, m.farSeat);
  // The user's own panning is left alone.
  const panned = await mapArea(dialog).evaluate(async (el) => {
    el.scrollTo(
      el.scrollLeft > 100 ? 0 : el.scrollWidth,
      el.scrollTop > 100 ? 0 : el.scrollHeight,
    );
    const put = [el.scrollLeft, el.scrollTop];
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    return { put, then: [el.scrollLeft, el.scrollTop] };
  });
  expect(panned.then).toEqual(panned.put);
  await closeMap(dialog).click();
  await expectMapClosed(page, m);
  dialog = await expandMap(page, m);
  await expectCentredOn(dialog, [m.farSeat]);
  await expectRingInMap(dialogSeat(dialog, m.farSeat), ".seat-selected-ring");
  const atFar = await scrollOf(mapArea(dialog));
  expect(
    Math.hypot(atFar.left - atYours.left, atFar.top - atYours.top),
  ).toBeGreaterThan(50);
});

test("US-8c: the selected seat stays in view when the details open on a phone", async ({
  page,
}) => {
  const m = expectedMap();
  await page.setViewportSize({ width: 360, height: 640 });
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const dialog = await expandMap(page, m);

  // The lowest seat wholly in view: the panel will cover its place.
  const name = await mapArea(dialog).evaluate((map) => {
    const area = map.getBoundingClientRect();
    const seen = [...map.querySelectorAll('.seat[role="button"]')]
      .map((el) => ({
        name: el.getAttribute("aria-label"),
        box: el.querySelector(".seat-body")!.getBoundingClientRect(),
      }))
      .filter(
        ({ box }) =>
          box.left > area.left + 30 &&
          box.right < area.right - 30 &&
          box.bottom < area.bottom - 4,
      )
      .sort((a, b) => b.box.bottom - a.box.bottom);
    return seen[0]?.name ?? null;
  });
  const s = byName(m, name);
  const before = await boxOf(mapArea(dialog));
  const seatBefore = await boxOf(dialogSeat(dialog, s).locator(".seat-body"));

  const release = await holdSeat(page, s);
  await dialogSeat(dialog, s).click();
  await expect(panel(dialog)).toContainText(LOADING);
  const after = await boxOf(mapArea(dialog));
  expect(after.height).toBeLessThan(before.height);
  expect(seatBefore.bottom).toBeGreaterThan(after.bottom);
  await expectRingInMap(dialogSeat(dialog, s), ".seat-selected-ring");

  await release();
  await expectDetails(dialog, s);
  await expectRingInMap(dialogSeat(dialog, s), ".seat-selected-ring");
});

test("US-8c: the arrow keys keep the focused seat in view", async ({
  page,
}) => {
  const m = expectedMap();
  const [left] = m.yours;
  await page.setViewportSize({ width: 360, height: 640 });
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const dialog = await expandMap(page, m);
  await page.keyboard.press("Tab");
  await expect(dialogSeat(dialog, left)).toBeFocused();
  const focused = dialog.locator(".seat:focus");
  const expectFocusSeen = () => expectRingInMap(focused, ".seat-focus-ring");
  await expectFocusSeen();

  // Both rings on one seat.
  await page.keyboard.press("Enter");
  await expectDetails(dialog, left);
  await expectFocusSeen();
  await expectRingInMap(focused, ".seat-selected-ring");

  const rowName = (row: PlanSeat[]) =>
    new RegExp(`^${SECTION[row[0].section]}, row ${row[0].row}, seat `);
  const start = m.rows.findIndex(
    (row) =>
      row[0].section === left.seat.section && row[0].row === left.seat.row,
  );
  for (let i = start - 1; i >= 0; i--) {
    await page.keyboard.press("ArrowUp");
    await expect(focused).toHaveAccessibleName(rowName(m.rows[i]));
    await expectFocusSeen();
  }
  for (const row of m.rows.slice(1)) {
    await page.keyboard.press("ArrowDown");
    await expect(focused).toHaveAccessibleName(rowName(row));
    await expectFocusSeen();
  }
  // The last row from end to end.
  const last = m.rows.at(-1)!;
  for (let i = 1; i < last.length; i++) {
    await page.keyboard.press("ArrowLeft");
    await expectFocusSeen();
  }
  await expect(focused).toHaveAccessibleName(/, seat 1, /);
  for (let i = 1; i < last.length; i++) {
    await page.keyboard.press("ArrowRight");
    await expectFocusSeen();
  }
  await expect(focused).toHaveAccessibleName(
    new RegExp(`, seat ${last.length}, `),
  );
});

test("US-8c: the dialog's layout from 320px up", async ({ page }) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  await expect(expandButton(mapCard(page, m))).toBeVisible();
  await seat(page, m, m.yours[0].name).click();
  await expectDetails(mapCard(page, m), m.yours[0]);
  const dialog = await expandMap(page, m);

  for (const width of [320, 360, 767, 768, 815, 816, 1280, 1400]) {
    const height = 740;
    const at = `at ${width}px`;
    await page.setViewportSize({ width, height });

    // Full screen on a phone; else inset 24px, at most 1240px wide, centred.
    const frame = await boxOf(dialog);
    const inset = width < 768 ? 0 : 24;
    const frameWidth = width < 768 ? width : Math.min(width - 48, 1240);
    expect(frame.width, at).toBeCloseTo(frameWidth, 0);
    expect(frame.height, at).toBeCloseTo(height - 2 * inset, 0);
    expect(frame.left, at).toBeCloseTo((width - frameWidth) / 2, 0);
    expect(frame.top, at).toBeCloseTo(inset, 0);

    // Only the map scrolls sideways.
    const wide = (l: Locator) =>
      l.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(await wide(page.locator("html")), at).toBeLessThanOrEqual(0);
    expect(await wide(dialog), at).toBeLessThanOrEqual(0);
    expect(await wide(dialogFrame(dialog)), at).toBeLessThanOrEqual(0);
    expect(await wide(detailsArea(dialog)), at).toBeLessThanOrEqual(0);

    // 1.4px per unit, both ways; the map scrolls when that does not fit, and
    // is centred when it does.
    const svg = dialog.locator(".seat-map-svg");
    const units = await svg.evaluate((el) => {
      const { width, height } = (el as SVGSVGElement).viewBox.baseVal;
      return { width, height };
    });
    const drawn = await boxOf(svg);
    expect(drawn.width / units.width, at).toBeCloseTo(1.4, 3);
    expect(drawn.height / units.height, at).toBeCloseTo(1.4, 3);
    const area = await boxOf(mapArea(dialog));
    expect((await wide(mapArea(dialog))) > 0, at).toBe(
      drawn.width > area.width,
    );
    if (drawn.width < area.width) {
      expect(drawn.left + drawn.right, at).toBeCloseTo(
        area.left + area.right,
        0,
      );
    }

    // Seats at least 24px apart (WCAG 2.5.8).
    const pitch = await svg.evaluate((el) => {
      const centres = [
        ...el.querySelectorAll('[role="button"] .seat-body'),
      ].map((body) => {
        const box = body.getBoundingClientRect();
        return [box.x + box.width / 2, box.y + box.height / 2];
      });
      let smallest = centres.length > 10 ? Infinity : 0;
      centres.forEach(([x, y], i) => {
        for (const [x2, y2] of centres.slice(i + 1)) {
          smallest = Math.min(smallest, Math.hypot(x - x2, y - y2));
        }
      });
      return smallest;
    });
    expect(pitch, at).toBeGreaterThanOrEqual(24);

    // The details under the map, or beside it in a dialog of 768px.
    const details = await boxOf(detailsArea(dialog));
    if (width < 816) {
      expect(details.top, at).toBeGreaterThanOrEqual(area.bottom - 1);
      expect(details.width, at).toBeCloseTo(frameWidth - 2, 0);
      expect(details.height, at).toBeLessThanOrEqual(0.56 * frame.height + 1);
    } else {
      expect(details.left, at).toBeGreaterThanOrEqual(area.right - 1);
      expect(details.width, at).toBeCloseTo(320, 0);
      expect(details.top, at).toBeCloseTo(area.top, 0);
    }
  }
});

test("US-8c: the details follow the width of their own panel", async ({
  page,
}) => {
  const m = expectedMap();
  await page.setViewportSize({ width: 1280, height: 800 });
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const card = mapCard(page, m);
  await expect(expandButton(card)).toBeVisible();
  await seat(page, m, m.yours[0].name).click();
  await expectDetails(card, m.yours[0]);

  // Whether Status shares a line with Section, as on a wide card.
  const statusBeside = async (inside: Locator) => {
    const term = (text: string) =>
      boxOf(panel(inside).locator("dt").filter({ hasText: text }));
    const [section, status] = [await term("Section"), await term("Status")];
    return Math.abs(section.top - status.top) < 2;
  };
  expect(await statusBeside(card)).toBe(true);

  // A 320px column beside the map, in a wide card and dialog.
  const dialog = await expandMap(page, m);
  expect(await statusBeside(dialog)).toBe(false);
  // Under the map, as wide as the dialog.
  await page.setViewportSize({ width: 700, height: 800 });
  expect(await statusBeside(dialog)).toBe(true);
  await page.setViewportSize({ width: 360, height: 640 });
  expect(await statusBeside(dialog)).toBe(false);
});

// Beside the map (1000px) the content is barely higher than 479px, so the
// threshold itself is checked under the map (360px).
for (const [width, low] of [
  [360, 479],
  [1000, 320],
]) {
  test(`US-8c: in a ${width}x${low} window the whole dialog scrolls`, async ({
    page,
  }) => {
    const m = expectedMap();
    await page.setViewportSize({ width, height: 640 });
    await openChatAs(page, "Emma Carter");
    await askForTickets(page);
    const dialog = await expandMap(page, m);
    await dialogSeat(dialog, m.yours[0]).click();
    await expectDetails(dialog, m.yours[0]);
    const frame = dialogFrame(dialog);

    if (low === 479) {
      await page.setViewportSize({ width, height: 480 });
      expect((await scrollOf(frame)).maxTop).toBe(0);
      await expect(closeMap(dialog)).toBeInViewport({ ratio: 1 });
    }

    await page.setViewportSize({ width, height: low });
    expect((await scrollOf(frame)).maxTop).toBeGreaterThan(0);
    // Neither part is squeezed out.
    expect((await boxOf(mapArea(dialog))).height).toBeGreaterThanOrEqual(
      0.75 * low - 1,
    );
    expect((await scrollOf(detailsArea(dialog))).maxTop).toBe(0);

    // Everything can be reached; the header goes with the rest.
    await frame.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(closeMap(dialog)).not.toBeInViewport({ ratio: 1 });
    await closeButton(dialog).scrollIntoViewIfNeeded();
    await expect(closeButton(dialog)).toBeInViewport({ ratio: 1 });
    await closeButton(dialog).click();
    await expectNoDetails(dialog);
    await closeMap(dialog).scrollIntoViewIfNeeded();
    await expect(closeMap(dialog)).toBeInViewport({ ratio: 1 });
    await closeMap(dialog).click();
    await expectMapClosed(page, m);
  });
}

test("US-8c: in a low window, scrolling past the map's end reaches the details", async ({
  page,
}) => {
  const m = expectedMap();
  await page.setViewportSize({ width: 667, height: 640 });
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const dialog = await expandMap(page, m);
  await dialogSeat(dialog, m.yours[0]).click();
  await expectDetails(dialog, m.yours[0]);
  await page.setViewportSize({ width: 667, height: 360 });
  const frame = dialogFrame(dialog);
  const area = await boxOf(mapArea(dialog));
  await page.mouse.move(area.left + area.width / 2, area.top + 60);

  // How far from its end a part still is, after one more turn of the wheel.
  const leftAfterWheel = (part: Locator) => async () => {
    await page.mouse.wheel(0, 300);
    const { top, maxTop } = await scrollOf(part);
    return maxTop - top;
  };
  expect((await scrollOf(mapArea(dialog))).maxTop).toBeGreaterThan(100);
  expect((await scrollOf(frame)).maxTop).toBeGreaterThan(100);
  await expect
    .poll(leftAfterWheel(mapArea(dialog)), { message: "map to its end" })
    .toBeLessThanOrEqual(1);
  // Spaced out: one burst of wheel events keeps scrolling the same part.
  await expect
    .poll(leftAfterWheel(frame), {
      message: "then the dialog to its end",
      intervals: [1000],
      timeout: 10_000,
    })
    .toBeLessThanOrEqual(1);
  await expect(closeButton(dialog)).toBeInViewport({ ratio: 1 });
});

test("US-8c: a seat that is not found, and an error with Try again, in the dialog", async ({
  page,
}) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const [missing, broken] = m.available;
  await page.route(`**${missing.path}`, (route) =>
    route.fulfill({ status: 404, json: { error: "Not found" } }),
  );
  await page.route(`**${broken.path}`, (route) =>
    route.fulfill({ status: 500, json: { error: "Something went wrong" } }),
  );
  const dialog = await expandMap(page, m);

  await dialogSeat(dialog, missing).click();
  await expect(panel(dialog)).toContainText(NOT_FOUND);
  await expect(closeButton(dialog)).toBeVisible();

  await dialogSeat(dialog, broken).click();
  await expect(panel(dialog)).toContainText(CHAT_ERROR);
  await page.unroute(`**${broken.path}`);
  await tryAgain(dialog).click();
  await expectDetails(dialog, broken);
  await expect(dialogSeat(dialog, broken)).toBeFocused();
});

test("US-8c: signed out in another tab, selecting a seat in the dialog goes to the login screen", async ({
  page,
  context,
}) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const dialog = await expandMap(page, m);

  const other = await context.newPage();
  await other.goto("/");
  const signOut = other.getByRole("button", {
    name: "Sign out (customer)",
    exact: true,
  });
  await signOut.click();
  await expect(signOut).toHaveCount(0);

  await dialogSeat(dialog, m.yours[0]).click();
  await expect(page).toHaveURL("/");
  // Nothing is left over the page: it can be clicked.
  await expectMapClosed(page, m);
  await page
    .getByRole("button", { name: "Sign in as Emma Carter", exact: true })
    .click();
  await expect(page).toHaveURL("/chat");
});

test("US-8c: two seat maps expand with their own selections", async ({
  page,
}) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  await composer(page).fill(STUB_TICKETS_TRIGGER);
  await sendButton(page).click();
  await expect(messages(page)).toHaveCount(4);
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");
  const cardOf = (message: number) =>
    messages(page)
      .nth(message)
      .getByRole("figure", { name: m.title, exact: true });
  const [one, two] = [cardOf(1), cardOf(3)];

  let dialog = await expandMap(page, m, one);
  await dialogSeat(dialog, m.yours[0]).click();
  await expectDetails(dialog, m.yours[0]);
  await page.keyboard.press("Escape");
  await expectMapClosed(page, m);
  await expect(expandButton(one)).toBeFocused();

  dialog = await expandMap(page, m, two);
  await expectNoDetails(dialog);
  await dialogSeat(dialog, m.available[0]).click();
  await expectDetails(dialog, m.available[0]);
  await page.keyboard.press("Escape");
  await expectMapClosed(page, m);
  await expect(expandButton(two)).toBeFocused();

  await expectDetails(one, m.yours[0]);
  await expectDetails(two, m.available[0]);
  dialog = await expandMap(page, m, one);
  await expectDetails(dialog, m.yours[0]);
});

test("US-8c: after a reload the map expands, with no hydration error", async ({
  page,
}) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  await expect(expandButton(mapCard(page, m))).toBeVisible();

  // As the 7c reload test: the browser clock differs from the server's.
  await page.clock.setFixedTime(new Date(m.startsAt.getTime() - 3_600_000));
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text()}`);
  });
  await page.reload();
  await expect(sendButton(page)).toBeEnabled();
  const dialog = await expandMap(page, m);
  await dialogSeat(dialog, m.yours[1]).click();
  await expectDetails(dialog, m.yours[1]);
  await closeMap(dialog).click();
  await expectMapClosed(page, m);
  expect(problems).toEqual([]);
});

test("US-8c: numbers on available and own seats, and no motion", async ({
  page,
}) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const dialog = await expandMap(page, m);

  const colours = await page.evaluate(() => {
    const probe = document.createElement("i");
    document.body.append(probe);
    const of = (token: string) => {
      probe.style.color = `var(${token})`;
      return getComputedStyle(probe).color;
    };
    const found = {
      paper: of("--color-paper"),
      curtain: of("--color-curtain"),
    };
    probe.remove();
    return found;
  });
  const expectNumber = async (s: ExpectedSeat, fill: string) => {
    const number = dialogSeat(dialog, s).locator(".seat-number");
    await expect(number).toHaveText(String(s.seat.number));
    // In units of the hall: 13px as drawn.
    await expect(number).toHaveCSS("font-size", "9.3px");
    await expect(number).toHaveCSS("font-weight", "600");
    await expect(number).toHaveCSS("fill", fill);
    // Centred in the seat.
    const text = await boxOf(number);
    const body = await boxOf(dialogSeat(dialog, s).locator(".seat-body"));
    const off = (a: number, b: number, c: number, d: number) =>
      Math.abs((a + b - c - d) / 2);
    expect(
      off(text.left, text.right, body.left, body.right),
    ).toBeLessThanOrEqual(1.5);
    expect(
      off(text.top, text.bottom, body.top, body.bottom),
    ).toBeLessThanOrEqual(2);
  };
  await expectNumber(m.available[0], colours.paper);
  await expectNumber(m.yours[0], colours.curtain);
  await expect(dialogSeat(dialog, m.yours[0]).locator(".seat-dot")).toHaveCount(
    0,
  );
  await expect(
    dialogSeat(dialog, m.sold[0]).locator(".seat-number"),
  ).toHaveCount(0);

  await expect(dialog).toHaveCSS("transition-duration", "0s");
  await expect(dialog).toHaveCSS("animation-name", "none");
});

test("US-8c: ARIA structure of the open dialog", async ({ page }) => {
  const m = expectedMap();
  const [left, right] = m.yours;
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const dialog = await expandMap(page, m);

  await expect(dialog).toMatchAriaSnapshot(`
    - dialog "${m.title}":
      - paragraph: ${m.hallName}
      - heading "${m.title}" [level=2]
      - button "Close map"
      - group "${m.hallName} seat map for ${m.title}":
        - button "${left.name}" [pressed=false]
        - button "${right.name}" [pressed=false]
      - paragraph: ${HINT}
  `);
  await dialogSeat(dialog, left).click();
  await expectDetails(dialog, left);
  await expect(dialog).toMatchAriaSnapshot(`
    - dialog "${m.title}":
      - group "${m.hallName} seat map for ${m.title}":
        - button "${left.name}" [pressed]
      - term: Section
      - button "Close"
  `);
});

for (const details of ["the hint", "another seat's details"]) {
  test(`US-8c: pressing the visible part of a cut seat selects it, with ${details} shown`, async ({
    page,
  }) => {
    const m = expectedMap();
    await page.setViewportSize({ width: 360, height: 640 });
    await openChatAs(page, "Emma Carter");
    await askForTickets(page);
    const dialog = await expandMap(page, m);
    if (details !== "the hint") {
      await dialogSeat(dialog, m.yours[0]).click();
      await expectDetails(dialog, m.yours[0]);
    }

    // Scroll until an available seat's centre is 4px above the map's bottom
    // edge, its lower part cut; press 2px above that edge.
    const found = await mapArea(dialog).evaluate((map) => {
      const seats = map.querySelectorAll('.seat-available[role="button"]');
      for (const el of seats) {
        const body = el.querySelector(".seat-body")!;
        const area = map.getBoundingClientRect();
        const box = body.getBoundingClientRect();
        map.scrollBy(
          box.left + box.width / 2 - (area.left + area.width / 2),
          box.top + box.height / 2 - (area.bottom - 4),
        );
        const now = body.getBoundingClientRect();
        const x = now.left + now.width / 2;
        const y = now.top + now.height / 2;
        if (
          Math.abs(y - (area.bottom - 4)) < 1 &&
          x > area.left + 30 &&
          x < area.right - 30
        ) {
          return { name: el.getAttribute("aria-label"), x, y: area.bottom - 2 };
        }
      }
      return null;
    });
    if (!found) throw new Error("No seat can be cut by the map's edge");
    const s = byName(m, found.name);

    await page.mouse.move(found.x, found.y);
    await page.mouse.down();
    await expect(dialogSeat(dialog, s)).toBeFocused();
    // Two frames, so a scroll on focus would have moved the seat away.
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await page.mouse.up();
    await expectDetails(dialog, s);
    await expectRingInMap(dialogSeat(dialog, s), ".seat-selected-ring");
  });
}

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

test("US-17b: the seat details' error frame draws both lines inside its box", async ({
  page,
}) => {
  const m = expectedMap();
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  const card = mapCard(page, m);
  const [broken] = m.available;
  await page.route(`**${broken.path}`, (route) =>
    route.fulfill({ status: 500, json: { error: "Something went wrong" } }),
  );
  await seat(page, m, broken.name).click();
  const text = panel(card).getByText(CHAT_ERROR, { exact: true });
  await expect(text).toBeVisible();
  expect(await text.locator("..").evaluate(frameLines)).toEqual(FRAME_INSIDE);
});

// US-20a final polish (plan F3). The show is renamed in the reply, because
// persona A's show depends on the day and only a long word reaches the button.
test("US-20: the dialog's title never runs into 'Close map', which moves under it only when needed", async ({
  page,
}) => {
  const m = { ...expectedMap(), title: "The Cartographer's Daughter" };
  const seedTitle = JSON.stringify(expectedMap().title);
  await page.route("**/api/chat", async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({
      response,
      body: body.replaceAll(seedTitle, JSON.stringify(m.title)),
    });
  });
  await openChatAs(page, "Emma Carter");
  await askForTickets(page);
  await mapCard(page, m)
    .getByRole("button", { name: "Expand map", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: m.title, exact: true });
  await expect(dialog).toBeVisible();

  const boxes = async () => {
    const text = await dialog
      .getByRole("heading", { level: 2 })
      .evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const { left, right, top, bottom } = range.getBoundingClientRect();
        return { left, right, top, bottom };
      });
    const button = (await dialog
      .getByRole("button", { name: "Close map", exact: true })
      .boundingBox())!;
    return { text, button };
  };
  for (const width of [320, 330, 340, 375, 768]) {
    await page.setViewportSize({ width, height: 640 });
    const { text, button } = await boxes();
    const apart =
      text.right <= button.x ||
      text.bottom <= button.y ||
      text.top >= button.y + button.height;
    expect.soft(apart, `apart at ${width}px`).toBe(true);
    // At 340px the title, the gap and the button still do not fit in a row.
    if (width >= 375) {
      expect.soft(button.y, `one row at ${width}px`).toBeLessThan(text.bottom);
    }
  }
});
