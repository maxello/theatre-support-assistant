---
name: e2e
description: "Playwright e2e conventions for this project (test database, personas and visitors, stub model, navigation, locators, accessibility checks, proving assertions can fail, which specs to run). Use when writing or changing a spec or helper in e2e/, changing playwright.config.ts, or debugging an e2e failure. Not for unit tests, DB tests (*.db.test.ts, npm run test:db), or app code changes that don't touch an e2e test."
user-invocable: false
---

# E2E (Playwright)

Reference specs:
- `e2e/persona-login.spec.ts`: expectations read from the seed plan (`planSeed(new Date(process.env.E2E_SEED_NOW))`), signing in through the persona cards and the operator button.
- `e2e/chat.spec.ts`: waiting on a streamed reply (the end of a turn, not its first text), holding `/api/chat` with `page.route` to observe the busy state without timing, `page.route` answers for errors and notices, two pages in one context (tab mismatch, sign-out in another tab), and the accessibility checks (ARIA snapshots, keyboard-only flow, the chat live regions, reflow at 320px, reduced motion).
- `e2e/limits.spec.ts`: reaching a demo limit with real `usage_counters` rows on `theatre_test` (no bypass): add a saturating count to a counter of today through `addUsage` (`src/db/test-global-setup.ts`) and subtract it in `finally`, so other specs never run against a saturated row.

When a spec becomes a good example of another convention below (two visitors, operator and customer in one browser, waiting on a streamed reply, accessibility checks), name it here.

## Imports

- Specs import `test` and `expect` from `./fixtures` (`e2e/fixtures.ts`), never from `"@playwright/test"`; type-only imports in helpers are fine. Its automatic fixture fails a test when the browser reports a Content-Security-Policy violation (SPEC §8.4), and a spec that imports from `"@playwright/test"` silently loses that check.
- The fixture covers every page and popup of the test's own `context`, not a context opened with `browser.newContext()`.
- A test that causes a violation on purpose checks `cspViolations` and empties it (`e2e/security-headers.spec.ts`).

## Environment

- e2e and `test:db` run only against the Neon branch `test`, database `theatre_test` (SPEC §5.9).
- Test env file: `.env.test` (git-ignored) with `DATABASE_URL` (pooled, runtime client) and `DATABASE_URL_UNPOOLED` (direct, Prisma CLI), both for `theatre_test`.
- Loader and guard: `src/db/test-env.ts`. `prepareTestDatabaseEnv()` loads the file (its values override the shell; a missing file is an error) and throws unless both URLs target `theatre_test`. Its messages name only the variable and the reason.
- Before tests, migrations are applied with `prisma migrate deploy` over the direct URL, guarding the exact env passed to the child process: see `src/db/test-global-setup.ts` (used by `test:db`). `prisma.config.ts` loads `.env` with `process.loadEnvFile`, which does not override variables that are already set, so the child keeps the test values.
- e2e uses the same guard and migrate step: `playwright.config.ts` calls `prepareTestDatabaseEnv()` before the server starts (the `webServer` inherits the test URLs), and `e2e/global-setup.ts` migrates `theatre_test` (`migrateTestDatabase`), seeds it and sets `E2E_SEED_NOW`.
- Never read the env files; if a guard throws, report its message. Keep env file names out of commands and commit messages: `block-env-access` matches command text.
- The Prisma CLI needs the Neon **direct** URL (`DATABASE_URL_UNPOOLED`), not `-pooler`: `migrate deploy` takes an advisory lock that hangs through PgBouncer (`P1002`).

## Server and model

- `webServer` runs `next build` and `next start` on port 3100 and never reuses a server: the production build is what users get (cookies, static pages, error pages). Don't switch to `next dev`.
- With no specs, Playwright doesn't start `webServer`, so a green `npm run e2e` on an empty `e2e/` builds nothing.
- `next build` type-checks spec files too: in a red phase add the stubs the plan names, so tests fail on assertions, not on "build failed".
- The test server uses the **stub model**: `CHAT_MODEL=stub` selects it (`src/server/chat-model.ts`, refused with `VERCEL_ENV=production`; SPEC §5.9). `playwright.config.ts` sets it in the `webServer` env. Specs never call the real Claude API, and nothing adds a bypass for limits, sessions or authorization: the stub replaces only the model.
- Parallel (`workers: 6`, `fullyParallel: true`), tests of one file included: a test changes only its own visitor's rows. A spec that must change shared rows (`e2e/limits.spec.ts`) declares `test.describe.configure({ lock: "-exclusive-" })` at file level, so its tests run only when no other test is running. On a slow network: `npm run e2e -- --workers=1`. Don't change the workers in a spec task.
- Never run alongside `npm run test:db`: both use the `test` branch, and one reseed wipes the other's data mid-run.

## Personas, visitors and data

- The global setup seeds the `test` branch with the real time captured once per run (the server runs on the real clock and has no clock override) and passes that instant to the specs. Read dates, event titles and seat labels from the seed's data or helpers (see `e2e/persona-login.spec.ts`), never as calendar dates written into the spec (CLAUDE.md: no fixed calendar dates).
- Sign in the way a visitor does: the persona card or "Sign in as operator" on the login screen, which calls the real `POST /api/demo-login`. No cookie injection and no direct session inserts.
- Each Playwright browser context is a new **visitor** (`demo_visitor_id`). Conversations and non-seed support tickets belong to (persona, visitor), so a fresh context gives a test clean data. Tests must not depend on order or on each other.
- One visitor with a customer and the operator signed in at once (SPEC §3.4) = two pages in the **same** context. Two visitors = `browser.newContext()` for the second, closed in `afterEach`/`finally`.
- Isolation checks (another persona's or visitor's data): check "nothing leaked or changed" from the owner's side, and use the same 404 / "not found" result for someone else's id as for a missing one.

## Navigation and waiting

- Reach pages as a user does, through links and buttons after one `page.goto` for the first load. Use `page.goto` only when the URL is the point (deep link such as `/operator?ticket=<id>`, a foreign or missing id, the first load); `page.reload()` only to check persistence.
- No `waitForTimeout`: wait on a visible result (URL, message, card, button state).
- Streamed replies: wait for the end of the reply (the element or state the UI shows on `done`), not for the first text chunk.
- Operator replies arrive by polling (~4 s, only while the tab is visible): wait with an `expect` timeout longer than the poll interval, never with a sleep.

## Locators

- `getByRole` with `{ exact: true }` for fixed names: substring matching hits neighbours ("Sign in" matches "Sign in as operator"). Generated unique names can stay non-exact.
- `exact` matches the whole accessible name or text: check the rendered text first, or the locator matches nothing.
- Scope to `main`, a named `region` or a `dialog` when the name also appears elsewhere (header vs page, chat vs card).
- Seat map: seats are labelled SVG elements (SPEC §9.1); find them by role and accessible name, not by coordinates or CSS.
- Text with `aria-hidden` parts: match accessible text (`toMatchAriaSnapshot`, `toHaveAccessibleDescription`), not `textContent`.
- CSS `locator()` only for what has no role.

## Accessibility checks

SPEC §5.9, Decision log "Accessibility target": WCAG 2.2 AA is checked here, with no extra package (no axe).
- `toMatchAriaSnapshot` for the key structure of each new screen or card: roles, names, states (`[expanded]`, `[pressed]`, `[disabled]`, `[checked]`). Keep snapshots partial (the structure the story owns) and free of seed-dependent text: dates, titles and halls come from the seed plan or as a regex, so a reseed doesn't break them.
- Keyboard-only flow for each screen's main action: drive it with `page.keyboard` (Tab, Enter, Space, arrows, Escape), assert the focus position with `toBeFocused()` after each step, no mouse. Wait for hydration before the first key.
- Chat live region (frontend-design skill, "Chat"): while streaming, the announcer is empty and the message log has `aria-busy="true"`; after `done`, the announcer holds the full reply and the log is no longer busy; the announcer never holds partial text.
- Never catch a transient state (streaming, `aria-busy`) by timing. If the stub streams too fast to observe it, the story's plan names a deterministic way to hold it, and raises it for review (no bypass flags, no test-only headers). Otherwise assert only the states after `done`.
- These assertions follow "Proving the test" like any other: each must fail once (e.g. remove a label, drop `aria-busy`, fill the announcer per delta, lose focus after sending).

## Proving the test

- A test green on its first run proves nothing until it fails: break the code, or write the wrong implementation it guards against, and report a table "breakage → which tests failed, on which assertion".
- Prove every assertion can fail, not only the first: a test that fails early never reaches later checks. Break one thing at a time until each assertion has failed once.
- Negative assertions (`toHaveCount(0)`, `not.toBeVisible`, `not.toBeFocused`) pass for free when the locator is wrong or the page isn't ready: pair each with a positive check of the same locator elsewhere in the test.
- `not.toBeFocused()` passes before hydration: wait for hydration first.
- Name tests after what they cover: `US-n: <criterion>`.

## Running

- While working, run only the changed specs: `npm run e2e -- e2e/<name>.spec.ts` (or `--grep`). Every run builds the app, so batch changes. Traces are kept only on failure (`--trace on` for a green run).
- The full suite runs once, in `/open-pr`; don't also run it in the working session.
