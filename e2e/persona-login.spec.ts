import { expect, test, type Locator, type Page } from "./fixtures";
import { planSeed } from "../src/db/seed/plan";
import { addUsage } from "../src/db/test-global-setup";

// US-1 Persona login (SPEC §3.2-§3.4) and US-21b login screen (DESIGN.md
// §5.12; Decision log "Signed-in roles on the login screen", "Login screen
// look", "Login screen details"). The global setup seeds theatre_test with
// the real time of this run (E2E_SEED_NOW); expectations come from the seed
// plan for that instant, never from calendar dates. Relative times ("This
// Saturday, 19:30") are covered by unit tests, not here: they can change
// with the real clock near midnight.

function seedPlan() {
  const seedNow = process.env.E2E_SEED_NOW;
  if (!seedNow) throw new Error("E2E_SEED_NOW is not set by the global setup");
  return planSeed(new Date(seedNow));
}

// The nearest event a persona holds a ticket of the given status for.
function personaShow(personaKey: "a" | "b", status: "valid" | "returned") {
  const plan = seedPlan();
  const keys = new Set(
    plan.tickets
      .filter((t) => t.userKey === personaKey && t.status === status)
      .map((t) => t.eventStableKey),
  );
  const event = plan.events.find((e) => keys.has(e.stableKey));
  if (!event) throw new Error(`No ${status} ticket for persona ${personaKey}`);
  const hall = plan.halls.find((h) => h.key === event.hallKey)!;
  return { title: event.title, hallName: hall.name };
}

const guests = (page: Page) =>
  page.getByRole("region", { name: "Choose a guest", exact: true });

const thingsToAsk = (page: Page) =>
  page.getByRole("region", { name: "Things to ask", exact: true });
const fullFlow = (page: Page) =>
  page.getByRole("region", { name: "Try the full flow", exact: true });

// One ticket stub in the guest grid, by its h3 name.
function guestStub(page: Page, displayName: string) {
  return guests(page)
    .getByRole("listitem")
    .filter({
      has: page.getByRole("heading", { name: displayName, exact: true }),
    });
}

// The header shows "Signed in as" above the persona name, as two elements
// (DESIGN.md §5.11).
async function expectSignedInAs(page: Page, displayName: string) {
  const banner = page.getByRole("banner");
  await expect(banner.getByText("Signed in as", { exact: true })).toBeVisible();
  await expect(banner.getByText(displayName, { exact: true })).toBeVisible();
}

const signInButton = (page: Page, displayName: string) =>
  page.getByRole("button", { name: `Sign in as ${displayName}`, exact: true });
const signInOperatorButton = (page: Page) =>
  page.getByRole("button", { name: "Sign in as operator", exact: true });
const signOutCustomer = (page: Page) =>
  page.getByRole("button", { name: "Sign out (customer)", exact: true });
const signOutOperator = (page: Page) =>
  page.getByRole("button", { name: "Sign out (operator)", exact: true });

async function signInAs(page: Page, displayName: string) {
  const button = signInButton(page, displayName);
  await expect(button).toBeVisible();
  await button.click();
  await expect(page).toHaveURL("/chat");
  await expectSignedInAs(page, displayName);
}

async function signInAsOperator(page: Page) {
  const button = signInOperatorButton(page);
  await expect(button).toBeVisible();
  await button.click();
  await expect(page).toHaveURL("/operator");
  await expect(
    page.getByRole("banner").getByText("Sam Reed", { exact: true }),
  ).toBeVisible();
}

async function backToSignIn(page: Page) {
  await page.goto("/");
  await expect(page).toHaveURL("/");
}

// From /chat (US-5c header).
async function switchPersona(page: Page) {
  await page.getByRole("link", { name: "Switch persona", exact: true }).click();
  await expect(page).toHaveURL("/");
}

// Emma signed in as the customer, Sam Reed as the operator, back on "/".
async function signInBoth(page: Page) {
  await page.goto("/");
  await signInAs(page, "Emma Carter");
  await switchPersona(page);
  await signInAsOperator(page);
  await backToSignIn(page);
}

const continueAs = (page: Page, displayName: string) =>
  page.getByRole("link", { name: `Continue as ${displayName}`, exact: true });
const openOperatorPanel = (page: Page) =>
  page.getByRole("link", { name: "Open operator panel", exact: true });

// Whether focus is inside `main` (the page has nothing else to focus).
const focusInMain = (page: Page) =>
  page.evaluate(
    () =>
      document.querySelector("main")?.contains(document.activeElement) ?? false,
  );

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

// Every action in the guest grid is at least 44px tall (WCAG 2.5.8).
async function expectActionsAtLeast44(page: Page) {
  const actions = guests(page).locator("button, a");
  const count = await actions.count();
  expect(count).toBeGreaterThanOrEqual(4);
  for (let i = 0; i < count; i++) {
    const box = await actions.nth(i).boundingBox();
    expect(box, `action ${i}`).not.toBeNull();
    expect(box!.height, `action ${i}`).toBeGreaterThanOrEqual(44);
  }
}

// The alert sits on its own line below every action of the stub and takes
// the stub's content width (DESIGN.md §5.12 "Action errors"; the stub has
// 18px side padding).
async function expectAlertBelowActions(stub: Locator, actions: Locator[]) {
  const alert = stub.getByRole("alert");
  await expect(alert).toHaveText("Something went wrong. Please try again.");
  const alertBox = (await alert.boundingBox())!;
  for (const action of actions) {
    const box = (await action.boundingBox())!;
    expect(alertBox.y).toBeGreaterThanOrEqual(box.y + box.height);
  }
  const stubBox = (await stub.boundingBox())!;
  expect(alertBox.width).toBeGreaterThanOrEqual(stubBox.width - 36 - 2);
}

test("US-21: the login screen has the §5.12 order and heading outline", async ({
  page,
}) => {
  await page.goto("/");

  await expect(page.getByRole("main")).toMatchAriaSnapshot(`
    - main:
      - paragraph: Good evening
      - heading "The Candlewick Theatre" [level=1]
      - paragraph: "Ask our box office assistant about the playbill, your tickets or house rules. Choose a guest to begin; there is no password."
      - paragraph: All data is fictional. Do not enter personal information.
      - region "Choose a guest":
        - heading "Choose a guest" [level=2]
        - list:
          - listitem:
            - heading "Emma Carter" [level=3]
            - button "Sign in as Emma Carter"
          - listitem:
            - heading "James Whitaker" [level=3]
            - button "Sign in as James Whitaker"
          - listitem:
            - heading "Olivia Bennett" [level=3]
            - button "Sign in as Olivia Bennett"
          - listitem:
            - heading "Sam Reed" [level=3]
            - button "Sign in as operator"
      - region "Things to ask":
        - heading "Things to ask" [level=2]
        - list
      - region "Try the full flow":
        - heading "Try the full flow" [level=2]
        - list
  `);

  // h1, three h2, four h3: nothing else (no "Active sessions", no "Operator").
  await expect(page.getByRole("heading")).toHaveCount(8);
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 2 })).toHaveCount(3);
  await expect(page.getByRole("heading", { level: 3 })).toHaveCount(4);
  await expect(guests(page).getByRole("listitem")).toHaveCount(4);
  await expect(page.getByText("Active sessions")).toHaveCount(0);
});

test("US-21: the stubs show persona data from the seed and the operator stub", async ({
  page,
}) => {
  const a = personaShow("a", "valid");
  const b = personaShow("b", "returned");
  await page.goto("/");

  const emma = guestStub(page, "Emma Carter");
  await expect(emma).toContainText("Customer");
  await expect(emma).toContainText(/(^|\D)2 tickets(?! · next show)/);
  await expect(emma).toContainText(a.title);
  await expect(emma).toContainText(`${a.hallName} · `);
  await expect(emma).not.toContainText("Also");

  const james = guestStub(page, "James Whitaker");
  await expect(james).toContainText("Customer");
  await expect(james).toContainText(/(^|\D)1 returned ticket(?!s)/);
  await expect(james).toContainText(b.title);
  await expect(james).toContainText(`${b.hallName} · `);
  await expect(
    james.getByText("Also 1 open support ticket", { exact: true }),
  ).toBeVisible();

  const olivia = guestStub(page, "Olivia Bennett");
  await expect(olivia).toContainText(/(^|\D)0 tickets/);
  await expect(olivia).toContainText("No upcoming shows.");

  const sam = guestStub(page, "Sam Reed");
  await expect(sam).toContainText("Duty manager");
  await expect(sam).toContainText("Staff");
  await expect(sam).toContainText(
    "Answers the conversations the assistant hands over.",
  );
  await expect(sam).not.toContainText("Customer");

  // The monogram initials are drawn but hidden from assistive technology.
  await expect(emma.getByText("EC", { exact: true })).toBeVisible();
  await expect(sam.getByText("SR", { exact: true })).toBeVisible();
  expect(await emma.ariaSnapshot()).not.toMatch(/\bEC\b/);
  expect(await sam.ariaSnapshot()).not.toMatch(/\bSR\b/);

  // The filler user is never a persona.
  await expect(page.getByText("Box Office Customer")).toHaveCount(0);
});

test("US-15: James's card counts his open support ticket before and after signing in; Emma's and Olivia's have none", async ({
  page,
}) => {
  const line = (displayName: string) =>
    guestStub(page, displayName).getByText(/open support ticket/);
  const expectOnlyJames = async () => {
    await expect(line("James Whitaker")).toHaveText(
      "Also 1 open support ticket",
    );
    for (const name of ["Emma Carter", "Olivia Bennett"]) {
      await expect(guestStub(page, name)).toBeVisible();
      await expect(line(name)).toHaveCount(0);
    }
  };

  // The template's count.
  await page.goto("/");
  await expectOnlyJames();

  // This visitor's own copy.
  await signInAs(page, "James Whitaker");
  await switchPersona(page);
  await expect(continueAs(page, "James Whitaker")).toBeVisible();
  await expectOnlyJames();
});

// The visitor's id, checked before it goes into SQL.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function visitorId(page: Page): Promise<string> {
  const cookie = (await page.context().cookies()).find(
    (c) => c.name === "demo_visitor_id",
  );
  if (!cookie || !UUID.test(cookie.value)) {
    throw new Error("No valid visitor cookie");
  }
  return cookie.value;
}

test("US-15: signed in, James's card counts this visitor's copy, not the template", async ({
  page,
}) => {
  const james = guestStub(page, "James Whitaker");
  const line = james.getByText(/open support ticket/);
  await page.goto("/");
  await signInAs(page, "James Whitaker");
  await switchPersona(page);
  await expect(continueAs(page, "James Whitaker")).toBeVisible();
  await expect(line).toHaveText("Also 1 open support ticket");

  // Resolve this visitor's copy only; the template stays open.
  addUsage(
    process.env,
    `UPDATE support_tickets SET status = 'resolved'::"SupportTicketStatus"
WHERE visitor_id = '${await visitorId(page)}' AND seed_source_id IS NOT NULL;`,
  );
  await page.reload();
  await expect(continueAs(page, "James Whitaker")).toBeVisible();
  await expect(line).toHaveCount(0);

  // Signed out: the template's count again.
  await signOutCustomer(page).click();
  await expect(signInButton(page, "James Whitaker")).toBeVisible();
  await expect(line).toHaveText("Also 1 open support ticket");
});

test("US-21: the signed-in customer's own card offers Continue and Sign out", async ({
  page,
}) => {
  await page.goto("/");
  await expect(continueAs(page, "Emma Carter")).toHaveCount(0);
  await signInAs(page, "Emma Carter");
  await switchPersona(page);

  const emma = guestStub(page, "Emma Carter");
  await expect(emma).toMatchAriaSnapshot(`
    - listitem:
      - heading "Emma Carter" [level=3]
      - paragraph: Signed in
      - link "Continue as Emma Carter"
      - button "Sign out (customer)"
  `);
  await expect(emma.getByText("Customer", { exact: true })).toHaveCount(0);
  await expect(
    guestStub(page, "James Whitaker").getByText("Customer", { exact: true }),
  ).toBeVisible();

  const link = emma.getByRole("link", {
    name: "Continue as Emma Carter",
    exact: true,
  });
  await expect(link).toHaveAttribute("href", "/chat");
  await expect(
    emma.getByRole("button", { name: "Sign out (customer)", exact: true }),
  ).toHaveText("Sign out");

  // No duplicate entry: one Continue link, no sign-in for Emma, the other
  // personas still offer sign-in.
  await expect(page.getByRole("link", { name: /^Continue as / })).toHaveCount(
    1,
  );
  await expect(signInButton(page, "Emma Carter")).toHaveCount(0);
  await expect(signInButton(page, "James Whitaker")).toBeVisible();
  await expect(signInButton(page, "Olivia Bennett")).toBeVisible();
  await expect(signInOperatorButton(page)).toBeVisible();
  await expect(guestStub(page, "Sam Reed")).not.toContainText("Signed in");

  await link.click();
  await expect(page).toHaveURL("/chat");
  await expectSignedInAs(page, "Emma Carter");
});

test("US-21: customer and operator signed in at once, each on its own card", async ({
  page,
}) => {
  await signInBoth(page);

  const emma = guestStub(page, "Emma Carter");
  const sam = guestStub(page, "Sam Reed");
  await expect(emma).toContainText("Signed in");
  await expect(continueAs(page, "Emma Carter")).toBeVisible();

  await expect(sam).toMatchAriaSnapshot(`
    - listitem:
      - heading "Sam Reed" [level=3]
      - paragraph: Signed in
      - link "Open operator panel"
      - button "Sign out (operator)"
  `);
  await expect(sam.getByText("Duty manager", { exact: true })).toHaveCount(0);
  await expect(
    sam.getByRole("link", { name: "Open operator panel", exact: true }),
  ).toHaveAttribute("href", "/operator");
  await expect(
    sam.getByRole("button", { name: "Sign out (operator)", exact: true }),
  ).toHaveText("Sign out");
  await expect(signInOperatorButton(page)).toHaveCount(0);
  await expect(guestStub(page, "James Whitaker")).not.toContainText(
    "Signed in",
  );
});

test("US-1: customer and operator sessions coexist; switching persona replaces the customer", async ({
  page,
}) => {
  await signInBoth(page);

  await expect(continueAs(page, "Emma Carter")).toBeVisible();
  await expect(openOperatorPanel(page)).toBeVisible();

  await signInAs(page, "James Whitaker");
  await switchPersona(page);
  await expect(continueAs(page, "James Whitaker")).toBeVisible();
  await expect(continueAs(page, "Emma Carter")).toHaveCount(0);
  await expect(signInButton(page, "Emma Carter")).toBeVisible();
  await expect(openOperatorPanel(page)).toBeVisible();
});

test("US-1: customer sign-out restores the card and leaves the operator signed in", async ({
  page,
}) => {
  await signInBoth(page);
  await expect(continueAs(page, "Emma Carter")).toBeVisible();

  await signOutCustomer(page).click();
  await expect(continueAs(page, "Emma Carter")).toHaveCount(0);
  await expect(signInButton(page, "Emma Carter")).toBeVisible();
  // Focus moves to the card's new sign-in button.
  await expect(signInButton(page, "Emma Carter")).toBeFocused();
  await expect(
    guestStub(page, "Emma Carter").getByText("Customer", { exact: true }),
  ).toBeVisible();
  await expect(guestStub(page, "Emma Carter")).not.toContainText("Signed in");
  await expect(openOperatorPanel(page)).toBeVisible();

  await openOperatorPanel(page).click();
  await expect(page).toHaveURL("/operator");
  await expect(
    page.getByRole("banner").getByText("Sam Reed", { exact: true }),
  ).toBeVisible();
});

test("US-21: operator sign-out on the login screen moves focus to its sign-in button", async ({
  page,
}) => {
  await signInBoth(page);
  await signOutOperator(page).click();
  await expect(signInOperatorButton(page)).toBeFocused();
  await expect(openOperatorPanel(page)).toHaveCount(0);
  await expect(continueAs(page, "Emma Carter")).toBeVisible();
});

test("US-21: signed out, Tab goes A, B, C, operator and Enter signs in", async ({
  page,
}) => {
  await page.goto("/");
  await expect(signInOperatorButton(page)).toBeEnabled();

  const order = [
    signInButton(page, "Emma Carter"),
    signInButton(page, "James Whitaker"),
    signInButton(page, "Olivia Bennett"),
    signInOperatorButton(page),
  ];
  for (const target of order) {
    await page.keyboard.press("Tab");
    await expect(target).toBeFocused();
  }
  await page.keyboard.press("Tab");
  expect(await focusInMain(page)).toBe(false);

  await page.reload();
  await expect(signInButton(page, "Emma Carter")).toBeEnabled();
  await page.keyboard.press("Tab");
  await expect(signInButton(page, "Emma Carter")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/chat");
  await expectSignedInAs(page, "Emma Carter");
});

test("US-21: signed in, Tab goes main action then Sign out, and Enter signs out", async ({
  page,
}) => {
  await signInBoth(page);
  await expect(signOutOperator(page)).toBeEnabled();

  const order = [
    continueAs(page, "Emma Carter"),
    signOutCustomer(page),
    signInButton(page, "James Whitaker"),
    signInButton(page, "Olivia Bennett"),
    openOperatorPanel(page),
    signOutOperator(page),
  ];
  for (const target of order) {
    await page.keyboard.press("Tab");
    await expect(target).toBeFocused();
  }
  await page.keyboard.press("Tab");
  expect(await focusInMain(page)).toBe(false);

  await page.reload();
  await expect(signOutCustomer(page)).toBeEnabled();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(signOutCustomer(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(signInButton(page, "Emma Carter")).toBeFocused();
  await expect(continueAs(page, "Emma Carter")).toHaveCount(0);
});

test("US-21: no horizontal scroll at 320px and every action is at least 44px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/");
  await expect(guests(page).getByRole("listitem")).toHaveCount(4);
  await expectNoHorizontalScroll(page);
  await expectActionsAtLeast44(page);

  // The longest action: "Continue as James Whitaker".
  await signInAs(page, "James Whitaker");
  await switchPersona(page);
  await signInAsOperator(page);
  await backToSignIn(page);
  await expect(continueAs(page, "James Whitaker")).toBeVisible();
  await expect(openOperatorPanel(page)).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expectActionsAtLeast44(page);
});

test("US-21: a failed sign-in shows the alert below the actions, full width", async ({
  page,
}) => {
  // At 500px the grid has one column (468px < 2×230 + 18), so the stub
  // content (~432px) is wider than the alert's natural width (~270px), and an
  // alert inside the flex-wrap actions row would fail the width check.
  await page.setViewportSize({ width: 500, height: 800 });
  await page.route("/api/demo-login", (route) =>
    route.fulfill({ status: 500, body: "" }),
  );
  await page.goto("/");
  const olivia = guestStub(page, "Olivia Bennett");
  const button = signInButton(page, "Olivia Bennett");
  await button.click();
  await expectAlertBelowActions(olivia, [button]);
  await expect(page).toHaveURL("/");
});

test("US-21: a failed sign-out shows the alert below the actions, full width", async ({
  page,
}) => {
  // At 500px the grid has one column (468px < 2×230 + 18), so the stub
  // content (~432px) is wider than the alert's natural width (~270px), and an
  // alert inside the flex-wrap actions row would fail the width check.
  await page.setViewportSize({ width: 500, height: 800 });
  await page.goto("/");
  await signInAs(page, "Emma Carter");
  await switchPersona(page);
  await page.route("/api/logout", (route) =>
    route.fulfill({ status: 500, body: "" }),
  );

  const emma = guestStub(page, "Emma Carter");
  await signOutCustomer(page).click();
  await expectAlertBelowActions(emma, [
    continueAs(page, "Emma Carter"),
    signOutCustomer(page),
  ]);
  await expect(continueAs(page, "Emma Carter")).toBeVisible();
});

test("US-1: /chat without a customer session redirects to the login screen", async ({
  page,
}) => {
  await page.goto("/chat");
  await expect(page).toHaveURL("/");
  await expect(guests(page)).toBeVisible();
});

test("US-1: /operator without an operator session redirects to the login screen", async ({
  page,
}) => {
  await page.goto("/operator");
  await expect(page).toHaveURL("/");
  await expect(guests(page)).toBeVisible();
});

test("US-1: the disclaimer and the questions to ask are shown", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByText(
      "All data is fictional. Do not enter personal information.",
      {
        exact: true,
      },
    ),
  ).toBeVisible();

  const suggestions = page.getByRole("region", {
    name: "Things to ask",
    exact: true,
  });
  const questions = [
    "What's on this weekend?",
    "Which tickets do I have?",
    "Can I bring a wheelchair to the show?",
    "I want to complain about the staff at yesterday's show.",
  ];
  await expect(suggestions.getByRole("listitem")).toHaveCount(questions.length);
  for (const question of questions) {
    await expect(
      suggestions.getByRole("listitem").filter({ hasText: question }),
    ).toHaveCount(1);
  }
  // Questions are text, not controls.
  await expect(suggestions.getByRole("button")).toHaveCount(0);
  await expect(suggestions.getByRole("link")).toHaveCount(0);
});

// US-18: DESIGN.md §5.12 "Try the full flow", word for word.
const FULL_FLOW_STEPS = [
  "Sign in as any guest and send the complaint from “Things to ask”.",
  "The assistant passes it to the duty manager. Press “Open operator panel” under its notice and reply.",
  "Go back to the chat: your reply appears there.",
];

test("US-18: the full flow block lists its three steps, as text only", async ({
  page,
}) => {
  await page.goto("/");
  const block = fullFlow(page);
  await expect(block).toBeVisible();
  await expect(block.getByRole("list")).toHaveCount(1);
  await expect(block.getByRole("listitem")).toHaveText(
    FULL_FLOW_STEPS.map((step, i) => `${i + 1}. ${step}`),
  );
  await expect(block.getByRole("button")).toHaveCount(0);
  await expect(block.getByRole("link")).toHaveCount(0);
});

// Resizes the window and checks that the page container (`main`) is exactly
// that wide, so the widths below are container widths. Then the boxes of the
// questions and of the full flow block.
async function boxesAtContainerWidth(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await expect
    .poll(async () => (await page.getByRole("main").boundingBox())?.width)
    .toBe(width);
  const ask = (await thingsToAsk(page).boundingBox())!;
  const flow = (await fullFlow(page).boundingBox())!;
  return { ask, flow };
}

function expectWithin1px(actual: number, expected: number, what: string) {
  expect(Math.abs(actual - expected), what).toBeLessThanOrEqual(1);
}

test("US-18: the questions and the full flow block are two columns from a 720px container, stacked below it", async ({
  page,
}) => {
  await page.goto("/");
  await expect(thingsToAsk(page)).toBeVisible();
  await expect(fullFlow(page)).toBeVisible();

  // At the switch: two equal columns, 32px apart, aligned at the top.
  const wide = await boxesAtContainerWidth(page, 720);
  expectWithin1px(wide.flow.y, wide.ask.y, "720px: tops");
  expectWithin1px(wide.flow.width, wide.ask.width, "720px: widths");
  expectWithin1px(
    wide.flow.x - (wide.ask.x + wide.ask.width),
    32,
    "720px: gap between the columns",
  );

  // Just below it, and below 640px: stacked, with the page's gap between
  // blocks (32px, then 26px).
  for (const [width, gap] of [
    [719, 32],
    [600, 26],
  ]) {
    const { ask, flow } = await boxesAtContainerWidth(page, width);
    expectWithin1px(flow.x, ask.x, `${width}px: left edges`);
    expectWithin1px(
      flow.y - (ask.y + ask.height),
      gap,
      `${width}px: gap between the blocks`,
    );
  }

  // At 320px every step wraps: its lines share one left edge, to the right
  // of the number.
  await boxesAtContainerWidth(page, 320);
  for (const [i, step] of FULL_FLOW_STEPS.entries()) {
    const number = fullFlow(page).getByText(`${i + 1}.`, { exact: true });
    const numberBox = (await number.boundingBox())!;
    const lefts = await fullFlow(page)
      .getByText(step, { exact: true })
      .evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return Array.from(range.getClientRects(), (rect) => rect.left);
      });
    expect(lefts.length, `step ${i + 1}: lines`).toBeGreaterThan(1);
    for (const left of lefts) {
      expectWithin1px(left, lefts[0], `step ${i + 1}: left edge of a line`);
    }
    expect(lefts[0], `step ${i + 1}: text after number`).toBeGreaterThanOrEqual(
      numberBox.x + numberBox.width,
    );
  }
});

test("US-1: sign-out on /operator and /chat ends only that role's session", async ({
  page,
}) => {
  await page.goto("/");
  await signInAs(page, "Emma Carter");
  await switchPersona(page);
  await signInAsOperator(page);

  await page
    .getByRole("button", { name: "Sign out (operator)", exact: true })
    .click();
  await expect(page).toHaveURL("/");
  await expect(continueAs(page, "Emma Carter")).toBeVisible();
  await expect(openOperatorPanel(page)).toHaveCount(0);
  await expect(signInOperatorButton(page)).toBeVisible();

  await continueAs(page, "Emma Carter").click();
  await expect(page).toHaveURL("/chat");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL("/");
  await expect(continueAs(page, "Emma Carter")).toHaveCount(0);
  await expect(signInButton(page, "Emma Carter")).toBeVisible();
});

test("US-1: /chat with only an operator session redirects to the login screen", async ({
  page,
}) => {
  await page.goto("/");
  await signInAsOperator(page);

  await page.goto("/chat");
  await expect(page).toHaveURL("/");
  await expect(openOperatorPanel(page)).toBeVisible();
});

test("US-1: /operator with only a customer session redirects to the login screen", async ({
  page,
}) => {
  await page.goto("/");
  await signInAs(page, "Emma Carter");

  await page.goto("/operator");
  await expect(page).toHaveURL("/");
  await expect(continueAs(page, "Emma Carter")).toBeVisible();
});
