import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "./fixtures";
import { STUB_LEAD_IN, STUB_TRIGGER } from "../src/agent/model/stub";
import { cardDayLabel } from "../src/agent/tools/labels";
import { addDays, londonDay } from "../src/db/seed/london-time";
import { planSeed } from "../src/db/seed/plan";

// US-6b Event card in the chat (SPEC §5.5, §9.1, §9.2; Decision log "US-6b
// details"; DESIGN.md §5.1, §5.6). The test server runs the fixed stub
// (CHAT_MODEL=stub): the trigger question gets a real `search_events` call
// for tomorrow..tomorrow+6 (London) over theatre_test, then STUB_LEAD_IN, so
// the cards come from the real loop, tools and database. Expected titles
// come from the seed plan for E2E_SEED_NOW with the same filter as
// `search_events`. Accepted risk (plan decision 9): if London midnight
// passes between the seed and a test, the server's "tomorrow" moves by a day
// and the titles may differ.
//
// chat.spec.ts is not imported (that would register its tests); the few
// locators needed are repeated here.

const SEARCH_LIMIT = 6;

function expectedShows() {
  const seedNow = process.env.E2E_SEED_NOW;
  if (!seedNow) throw new Error("E2E_SEED_NOW is not set by the global setup");
  const now = new Date(seedNow);
  const plan = planSeed(now);
  const from = addDays(londonDay(now), 1);
  const to = addDays(from, 6);
  const shows = plan.events
    .filter((e) => e.status === "scheduled" && e.startsAt > now)
    .filter((e) => {
      const day = londonDay(e.startsAt);
      return day >= from && day <= to;
    })
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
    .slice(0, SEARCH_LIMIT)
    .map((e) => ({
      title: e.title,
      startsAt: e.startsAt,
      hallName: plan.halls.find((h) => h.key === e.hallKey)!.name,
    }));
  // An empty or one-show range would not test the list or its order.
  if (shows.length < 2) {
    throw new Error(
      `The seed has ${shows.length} show(s) from tomorrow to tomorrow + 6; the plan needs at least 2`,
    );
  }
  return shows;
}

const conversation = (page: Page) =>
  page.getByRole("region", { name: "Conversation", exact: true });
const messages = (page: Page) =>
  conversation(page)
    .getByRole("list", { name: "Messages", exact: true })
    .getByRole("listitem")
    .filter({ has: page.getByText(/^(You|Box office)$/) });
const performances = (page: Page) =>
  messages(page)
    .last()
    .getByRole("list", { name: "Performances", exact: true });
const cards = (page: Page) => performances(page).getByRole("article");
const composer = (page: Page) =>
  page.getByRole("textbox", { name: "Your message", exact: true });
const sendButton = (page: Page) =>
  page.getByRole("button", { name: "Send", exact: true });
// No role: located by id (e2e skill, "CSS only for what has no role").
const announcer = (page: Page) => page.locator("#chat-announcer");
const indicator = (page: Page) => page.locator("#chat-indicator");

async function openChatAsEmma(page: Page) {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Sign in as Emma Carter", exact: true })
    .click();
  await expect(page).toHaveURL("/chat");
  await expect(sendButton(page)).toBeEnabled();
}

// Sends the trigger and waits for the end of the turn.
async function askWhatsOn(page: Page) {
  await composer(page).fill(STUB_TRIGGER);
  await sendButton(page).click();
  await expect(messages(page)).toHaveCount(2);
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");
}

const countText = (n: number) =>
  n === 1 ? "1 performance shown." : `${n} performances shown.`;

test("US-6: the trigger question shows the event cards under the reply", async ({
  page,
}) => {
  const shows = expectedShows();
  await openChatAsEmma(page);
  await askWhatsOn(page);

  const reply = messages(page).last();
  await expect(reply).toContainText("Box office");
  await expect(reply).toContainText(STUB_LEAD_IN);
  await expect(cards(page)).toHaveCount(shows.length);
  await expect(cards(page).getByRole("heading", { level: 2 })).toHaveText(
    shows.map((s) => s.title),
  );
  for (const [i, show] of shows.entries()) {
    const card = cards(page).nth(i);
    await expect(card).toHaveAccessibleName(show.title);
    await expect(card).toContainText(show.hallName, { ignoreCase: true });
    await expect(card).toContainText("Now showing");
    await expect(card).toContainText(/curtain up/i);
    await expect(card).toContainText(/seats from/i);
    await expect(card).toContainText(/£\d+(\.\d{2})?/);
    await expect(card).not.toContainText(
      /seats? (free|left|available|remaining)|\d+\s+seats?\b/i,
    );
  }
  // The user's message holds no cards.
  await expect(
    messages(page).first().getByRole("list", { name: "Performances" }),
  ).toHaveCount(0);
});

test("US-6: after a reload the same cards show under the same message", async ({
  page,
}) => {
  const shows = expectedShows();
  await openChatAsEmma(page);
  await askWhatsOn(page);
  await expect(cards(page)).toHaveCount(shows.length);

  // AC3 (plan decision 7): the restored cards hydrate without a mismatch.
  // Only the browser clock moves, to one hour before the first show: the
  // client words that card "Today", the server never does (the search starts
  // tomorrow), so a first render worded by the browser clock would not match
  // the server HTML. Timers keep running (setFixedTime). Errors are
  // collected from just before the reload until the cards are visible.
  const browserNow = new Date(shows[0].startsAt.getTime() - 60 * 60 * 1000);
  await page.clock.setFixedTime(browserNow);
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text()}`);
  });

  await page.reload();
  await expect(sendButton(page)).toBeEnabled();
  await expect(messages(page)).toHaveCount(2);
  await expect(messages(page).first()).toContainText(STUB_TRIGGER);
  await expect(messages(page).last()).toContainText(STUB_LEAD_IN);
  await expect(cards(page).getByRole("heading", { level: 2 })).toHaveText(
    shows.map((s) => s.title),
  );
  // After hydration the cards are worded by the browser clock.
  await expect(cards(page).first()).toContainText(
    `${cardDayLabel(shows[0].startsAt, browserNow)} · Curtain up`,
  );
  expect(problems).toEqual([]);
});

test("US-6: the reply is announced once with a count, never the cards", async ({
  page,
}) => {
  const shows = expectedShows();
  await openChatAsEmma(page);
  await askWhatsOn(page);

  await expect(announcer(page)).toHaveText(
    `${STUB_LEAD_IN} ${countText(shows.length)}`,
  );
  for (const show of shows) {
    await expect(announcer(page)).not.toContainText(show.title);
  }
  await expect(indicator(page)).toHaveText("");
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");
});

test("US-6: ARIA structure of a reply with event cards", async ({ page }) => {
  const shows = expectedShows();
  await openChatAsEmma(page);
  await askWhatsOn(page);

  const card = (title: string) => `
          - listitem:
            - article "${title}":
              - paragraph: /.+ · .+/
              - paragraph: Now showing
              - heading "${title}" [level=2]
              - paragraph: /.+ · Curtain up/
              - paragraph: /\\d{2}:\\d{2}/
              - paragraph: /.*/
              - paragraph: Seats from
              - paragraph: /£\\d+(\\.\\d{2})?/`;
  await expect(messages(page).last()).toMatchAriaSnapshot(`
    - listitem:
      - paragraph: Box office
      - paragraph: ${STUB_LEAD_IN}
      - list "Performances":${shows.map((s) => card(s.title)).join("")}
  `);
});

test("US-6: the cards keep the chat usable from the keyboard", async ({
  page,
}) => {
  const shows = expectedShows();
  await openChatAsEmma(page);

  await composer(page).focus();
  await page.keyboard.type(STUB_TRIGGER);
  await page.keyboard.press("Enter");
  await expect(cards(page)).toHaveCount(shows.length);
  await expect(conversation(page)).toHaveAttribute("aria-busy", "false");
  await expect(composer(page)).toBeFocused();

  // Nothing in a card takes focus: the log, then the composer.
  await composer(page).press("Shift+Tab");
  await expect(conversation(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(composer(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(sendButton(page)).toBeFocused();
});

test("US-6: at 320px the cards reflow and the header stacks", async ({
  page,
}) => {
  const shows = expectedShows();
  await page.setViewportSize({ width: 320, height: 640 });
  await openChatAsEmma(page);
  await askWhatsOn(page);
  await expect(cards(page)).toHaveCount(shows.length);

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

test("US-6: on a wide screen the card header has two columns", async ({
  page,
}) => {
  const shows = expectedShows();
  await page.setViewportSize({ width: 1024, height: 768 });
  await openChatAsEmma(page);
  await askWhatsOn(page);
  await expect(cards(page)).toHaveCount(shows.length);

  // Wide card (>= 480px): the hall label and the when label share a line,
  // the when group on the right.
  const first = cards(page).first();
  const hall = await first.getByText(/ · /).first().boundingBox();
  const when = await first.getByText(/Curtain up/i).boundingBox();
  expect(Math.abs(when!.y - hall!.y)).toBeLessThanOrEqual(1);
  expect(when!.x).toBeGreaterThan(hall!.x + hall!.width);
});

// US-20a final polish (plan F4): the shared card header (DESIGN.md §5.1)
// with the longest day label and a long word in the title. The cards are
// answered here, because the seed's shows are at most a few weeks ahead.
const LONG_TITLE = "The Cartographer's Daughter";

// The last Wednesday of September next year: "Wednesday 2x
// September <year>", the longest label. 18:30 UTC is 19:30 in London.
function longestLabelStart(): Date {
  const start = new Date(
    Date.UTC(new Date().getUTCFullYear() + 1, 8, 30, 18, 30),
  );
  while (start.getUTCDay() !== 3) start.setUTCDate(start.getUTCDate() - 1);
  return start;
}

function longLabelCards() {
  const startsAt = longestLabelStart().toISOString();
  const hall = planSeed(new Date(process.env.E2E_SEED_NOW!)).halls[0];
  const place = { key: hall.key, name: hall.name };
  const [own] = hall.seats;
  const id = randomUUID();
  return {
    event: {
      eventId: id,
      title: LONG_TITLE,
      genre: "Drama",
      hall: place,
      description: "A daughter retraces her father's last map.",
      startsAt,
      priceFromPence: 2200,
    },
    ticket: {
      ticketId: randomUUID(),
      status: "valid",
      event: {
        id,
        title: LONG_TITLE,
        startsAt,
        genre: "Drama",
        status: "scheduled",
      },
      hall: place,
      seat: {
        section: own.section,
        row: own.row,
        number: own.number,
        priceZone: own.priceZone,
        pricePence: 2200,
      },
      holderName: "Emma Carter",
    },
    seat_map: {
      event: { id, title: LONG_TITLE, startsAt },
      hall: { ...place, layout: hall.layout },
      seats: hall.seats.map((s) => ({
        section: s.section,
        row: s.row,
        number: s.number,
        x: s.x,
        y: s.y,
        angle: s.angle,
        isWheelchair: s.isWheelchair,
        state: s === own ? "yours" : "available",
      })),
    },
  };
}

for (const kind of ["event", "ticket", "seat_map"] as const) {
  test(`US-20: on a wide ${kind} card a long day label does not break or push out the title`, async ({
    page,
  }) => {
    await page.route("**/api/chat", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/x-ndjson",
        body: [
          { type: "text_delta", text: "Here it is." },
          { type: "card", kind, data: longLabelCards()[kind] },
          { type: "done", messageId: randomUUID(), unsourced: false },
        ]
          .map((event) => `${JSON.stringify(event)}\n`)
          .join(""),
      }),
    );
    await openChatAsEmma(page);
    await composer(page).fill("Show me");
    await sendButton(page).click();
    const heading = messages(page)
      .last()
      .getByRole("heading", { level: 2, name: LONG_TITLE, exact: true });
    await expect(heading).toBeVisible();

    // Card widths 480, 520, 568, 608 and 672 (its cap). At 480px the event
    // card is still one column: its container query leaves out the card's
    // padding. 520px is its narrowest width with two columns.
    for (const width of [512, 552, 600, 640, 1100]) {
      await page.setViewportSize({ width, height: 800 });
      const header = await heading.evaluate((el) => {
        const text = el.firstChild as Text;
        const rect = (from: number, to: number) => {
          const range = document.createRange();
          range.setStart(text, from);
          range.setEnd(text, to);
          return range;
        };
        // Words drawn on more than one line.
        const broken: string[] = [];
        let at = 0;
        for (const word of text.data.split(" ")) {
          const lines = new Set(
            [...rect(at, at + word.length).getClientRects()].map((r) =>
              Math.round(r.top),
            ),
          );
          if (lines.size > 1) broken.push(word);
          at += word.length + 1;
        }
        const hdr = el.closest(".hdr")!;
        const when = [...hdr.querySelectorAll("p")]
          .find((p) => /curtain up/i.test(p.textContent))!
          .parentElement!.getBoundingClientRect();
        const title = rect(0, text.length).getBoundingClientRect();
        return {
          broken,
          // Beside the when group, or above it (one column).
          clear: title.right <= when.left || title.bottom <= when.top,
          whenRight: when.right,
          hdrRight: hdr.getBoundingClientRect().right,
        };
      });
      expect.soft(header.broken, `broken at ${width}px`).toEqual([]);
      expect.soft(header.clear, `title clear at ${width}px`).toBe(true);
      expect
        .soft(header.whenRight, `label right at ${width}px`)
        .toBeLessThanOrEqual(header.hdrRight + 1);
    }
  });
}
