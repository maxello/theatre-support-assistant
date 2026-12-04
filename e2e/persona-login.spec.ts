import { expect, test, type Page } from "@playwright/test";
import { planSeed } from "../src/db/seed/plan";

// US-1 Persona login (SPEC §3.2-§3.4). The global setup seeds theatre_test
// with the real time of this run (E2E_SEED_NOW); expectations come from the
// seed plan for that instant, never from calendar dates.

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

const personas = (page: Page) =>
  page.getByRole("region", { name: "Personas", exact: true });

function personaCard(page: Page, displayName: string) {
  return personas(page)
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

async function signInAs(page: Page, displayName: string) {
  const button = page.getByRole("button", {
    name: `Sign in as ${displayName}`,
    exact: true,
  });
  await expect(button).toBeVisible();
  await button.click();
  await expect(page).toHaveURL("/chat");
  await expectSignedInAs(page, displayName);
}

async function signInAsOperator(page: Page) {
  const button = page.getByRole("button", {
    name: "Sign in as operator",
    exact: true,
  });
  await expect(button).toBeVisible();
  await button.click();
  await expect(page).toHaveURL("/operator");
  await expect(page.getByRole("main")).toContainText(
    "Signed in as Sam Reed (operator)",
  );
}

async function backToSignIn(page: Page) {
  await page
    .getByRole("link", { name: "Back to sign-in", exact: true })
    .click();
  await expect(page).toHaveURL("/");
}

// From /chat (US-5c header).
async function switchPersona(page: Page) {
  await page.getByRole("link", { name: "Switch persona", exact: true }).click();
  await expect(page).toHaveURL("/");
}

const continueAs = (page: Page, displayName: string) =>
  page.getByRole("link", { name: `Continue as ${displayName}`, exact: true });
const openOperatorPanel = (page: Page) =>
  page.getByRole("link", { name: "Open operator panel", exact: true });

test("US-1: the login screen lists three generated persona cards and the operator button", async ({
  page,
}) => {
  const a = personaShow("a", "valid");
  const b = personaShow("b", "returned");
  await page.goto("/");

  await expect(personas(page).getByRole("listitem")).toHaveCount(3);

  const emma = personaCard(page, "Emma Carter");
  await expect(emma).toContainText(`2 tickets for ${a.title}`);
  await expect(emma).toContainText(a.hallName);

  const james = personaCard(page, "James Whitaker");
  await expect(james).toContainText(`1 returned ticket for ${b.title}`);
  await expect(james).toContainText(b.hallName);

  await expect(personaCard(page, "Olivia Bennett")).toContainText(
    "No upcoming tickets",
  );

  // The filler user is never a persona.
  await expect(page.getByText("Box Office Customer")).toHaveCount(0);

  await expect(
    page.getByRole("button", { name: "Sign in as operator", exact: true }),
  ).toBeVisible();
});

test("US-1: signing in as a persona opens /chat and / offers Continue", async ({
  page,
}) => {
  await page.goto("/");
  await expect(continueAs(page, "Emma Carter")).toHaveCount(0);
  await signInAs(page, "Emma Carter");

  await switchPersona(page);
  await expect(continueAs(page, "Emma Carter")).toBeVisible();

  await continueAs(page, "Emma Carter").click();
  await expect(page).toHaveURL("/chat");
  await expectSignedInAs(page, "Emma Carter");
});

test("US-1: customer and operator sessions coexist; switching persona replaces the customer", async ({
  page,
}) => {
  await page.goto("/");
  await signInAs(page, "Emma Carter");
  await switchPersona(page);
  await signInAsOperator(page);
  await backToSignIn(page);

  await expect(continueAs(page, "Emma Carter")).toBeVisible();
  await expect(openOperatorPanel(page)).toBeVisible();

  await signInAs(page, "James Whitaker");
  await switchPersona(page);
  await expect(continueAs(page, "James Whitaker")).toBeVisible();
  await expect(continueAs(page, "Emma Carter")).toHaveCount(0);
  await expect(openOperatorPanel(page)).toBeVisible();
});

test("US-1: customer sign-out leaves the operator signed in", async ({
  page,
}) => {
  await page.goto("/");
  await signInAs(page, "Emma Carter");
  await switchPersona(page);
  await signInAsOperator(page);
  await backToSignIn(page);
  await expect(continueAs(page, "Emma Carter")).toBeVisible();

  await page
    .getByRole("button", { name: "Sign out (customer)", exact: true })
    .click();
  await expect(continueAs(page, "Emma Carter")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Sign in as Emma Carter", exact: true }),
  ).toBeVisible();
  await expect(openOperatorPanel(page)).toBeVisible();

  await openOperatorPanel(page).click();
  await expect(page).toHaveURL("/operator");
  await expect(page.getByRole("main")).toContainText(
    "Signed in as Sam Reed (operator)",
  );
});

test("US-1: /chat without a customer session redirects to the login screen", async ({
  page,
}) => {
  await page.goto("/chat");
  await expect(page).toHaveURL("/");
  await expect(personas(page)).toBeVisible();
});

test("US-1: /operator without an operator session redirects to the login screen", async ({
  page,
}) => {
  await page.goto("/operator");
  await expect(page).toHaveURL("/");
  await expect(personas(page)).toBeVisible();
});

test("US-1: the disclaimer and suggested questions are shown", async ({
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
    name: "Suggested questions",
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
});

test("US-1: sign-out on /operator and /chat ends only that role's session", async ({
  page,
}) => {
  await page.goto("/");
  await signInAs(page, "Emma Carter");
  await switchPersona(page);
  await signInAsOperator(page);

  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL("/");
  await expect(continueAs(page, "Emma Carter")).toBeVisible();
  await expect(openOperatorPanel(page)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Sign in as operator", exact: true }),
  ).toBeVisible();

  await continueAs(page, "Emma Carter").click();
  await expect(page).toHaveURL("/chat");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL("/");
  await expect(continueAs(page, "Emma Carter")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Sign in as Emma Carter", exact: true }),
  ).toBeVisible();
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
