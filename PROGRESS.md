# Progress

Status of the work against `SPEC.md`. Updated by the tech-lead session after each accepted story.

**Current stage:** 2. Chat with tools (stage 1.5 done 2026-12-03; stage 1 pending the US-3b post-merge checks below)
**Next task:** US-6a PR (`/open-pr` on `feat/us-6a-playbill-tools`), then US-6b (event card in the chat, cards in restored history)
**Stage 1 order:** scaffold → `e2e` skill → US-3a → US-1 → US-2 → US-3b

## Stories

| Story | Title | Stage | Status | Done on |
|---|---|---|---|---|
| US-3a | Always-fresh demo data: schema and seed (part 1: schema, DB client, test guard; part 2: seed) | 1 | done | 2026-12-03 |
| US-1 | Persona login | 1 | done | 2026-12-03 |
| US-2 | Data isolation | 1 | done | 2026-12-03 |
| US-3b | Always-fresh demo data: cron and deploy | 1 | done | 2026-12-03 |
| US-4 | Programme-style design system | 1.5 | done | 2026-12-03 |
| US-5 | Streaming chat with an agent core (5a: agent core; 5b: chat route; 5c: chat page) | 2 | done | 2026-12-05 |
| US-6 | Ask about the playbill (6a: tools and cards in the stream; 6b: event card in the chat) | 2 | in progress | |
| US-7 | Ask about my tickets | 2 | todo | |
| US-8 | Explore a seat | 2 | todo | |
| US-9 | Fair demo limits | 3 | todo | |
| US-10 | Conversation data expiry | 3 | todo | |
| US-11 | FAQ answers with verbatim quotes | 4 | todo | |
| US-12 | Questions in other languages | 4 | todo | |
| US-13 | Incremental knowledge-base reindex | 4 | todo | |
| US-14 | Hybrid retrieval | 4 | todo | |
| US-15 | Create a support ticket | 5 | todo | |
| US-16 | Handoff to a human | 5 | todo | |
| US-17 | Operator panel | 5 | todo | |
| US-18 | Guided full-flow demo | 5 | todo | |
| US-19 | Manual eval runner and report | 6 | todo | |
| US-20 | Portfolio README | 7 | todo | |

Statuses: `todo`, `in progress`, `review`, `done`.

## Before stage 1
- [x] Project scaffold (PR #5, 2026-12-02): Next.js (App Router), TypeScript, ESLint, Prettier, Vitest, Playwright, Prisma, `.editorconfig`; npm scripts `lint`, `typecheck`, `format:check`, `test`, `test:db`, `e2e`; fill in the Commands section of `CLAUDE.md`. The Stop hook starts checking once `typecheck` and `test` scripts exist.
- [x] GitHub repository.
- [x] Neon project (Frankfurt) with branches `production`, `dev`, `test` (2026-12-02).
- [x] Database `theatre_test` on the Neon `test` branch (2026-12-02).
- [x] Commit the `AGENTS.md` that `next dev` generates (Next.js agent rules) (PR #14, 2026-12-03).
- [x] Vercel project `theatre-support-assistant` (2026-12-03): Function Region `fra1` and Node.js 26.x set in the dashboard; no integrations; not deployed yet.
- [x] Neon branch `preview` (child of `production`) and Vercel env vars per environment (2026-12-03) (US-3b, Decision log "Deployments and Neon branches"): Production gets `production` URLs and `CRON_SECRET`; Preview gets `preview` URLs. GitHub repository secret `CRON_SECRET` and variable for the production URL (cron fallback). The user sets these up; values never enter the repo or a session.
- [x] Anthropic Console workspaces `theatre-demo` and `theatre-evals` (2026-12-04), Monthly spend limit $1 each, with $5 of credit on the account. Use workspace-scoped keys only (one per place: Vercel production, Vercel preview, local dev, evals); never the default workspace (its spend limit does not cover all usage). Prompt caches are isolated per workspace. Revisit the demo limit before the demo is shared (US-9 adds the daily $1 budget in code, which is above this monthly cap; US-20).
- [ ] When the repository goes public (at the latest with US-20): add a GitHub ruleset for `main` (changes only through a PR, the Vercel deployment status required). Until then the private repo on the free plan has no branch protection or rulesets (API: 403 "Upgrade to GitHub Pro or make this repository public", checked 2026-12-03): the merge button stays enabled while Vercel is still deploying, so merge only after the Vercel preview is green, and nothing on GitHub blocks a direct push to `main`.
- [x] Open questions needed in stage 1 (SPEC §13): #3, #10, #15 resolved 2026-12-02 (Decision log).
- [x] Stop hook scoped to changes made in the current turn (PR #6, 2026-12-02). Restart running sessions so they pick up the new `UserPromptSubmit` hook.
- [x] CLAUDE.md hygiene after the scaffold: pinned versions, Prisma 7 config, Stop hook behaviour.
- [x] `e2e` skill, adapted from the job-tracker project. Its Environment section is completed in US-3a (test env loader and guard).
- [x] `frontend-design` skill (applies `DESIGN.md`) (branch `chore/frontend-design-skill`, 2026-12-04). It triggers on markup and style work in `src/app` and `src/ui`; beyond `DESIGN.md` it bans CSS-in-JS and icon libraries, per-component restyling of the base `button`, `a`, `h1`-`h3`, and arbitrary size values (`w-[10.4px]`): sizes come from the spacing and `--text-*` scales, exact pixels only inside the `DESIGN.md` recipes.

## Notes for the next session
- Scaffold is merged: Next 16.4.6 (pinned exactly: the 16.5.0 SWC binary is blocked by Windows Smart App Control on the dev machine; upgrade later as a separate chore), Node 26, TypeScript 5.9, ESLint 10, Vitest 5 (projects `unit` and `db`), Playwright 1.65, Prisma 7.10.1 (pinned), Zod 4.
- US-3a is split into two tasks under one story id, one branch and PR each:
  - **Part 1** (done 2026-12-02, branch `feat/us-3a-db-foundation`): schema and migration `init_seeded_tables` (applied to `dev` and `theatre_test`); `getDb()` in `src/db/client.ts` (Neon adapter, pooled `DATABASE_URL`); test env loader and guard in `src/db/test-env.ts`, used by the `db` Vitest project (`test-setup.ts`, `test-global-setup.ts` runs `migrate deploy` first); `postinstall: prisma generate`; scripts `db:migrate`, `db:migrate:deploy`. Decisions are in the SPEC Decision log (2026-12-02: Database URLs, Runtime DB client, Partial unique index, Delete rules, Test env file, Prisma client generation). Notes from the review:
    - Two extra FK indexes (`events.hall_id`, `event_tickets.seat_id`) were added without asking; accepted (they serve restrict checks and part 2 queries).
    - The Neon driver ignores `sslmode` (`forceDisablePgSSL: true`); TLS is the `wss://` connection. `sslmode=verify-full` on `DATABASE_URL` stays as an explicit, harmless marker.
    - `sslaccept=strict` on the direct URL works with Neon (proved by `test:db`'s `migrate deploy`). The user confirmed it is set in the dev env file too. Both URLs also carry Neon's default `channel_binding=require`; the CLI accepts it, the Neon driver most likely ignores it over `wss://` (not verified).
    - `process.loadEnvFile` does not override variables that are already set (checked on Node 26.13), so `prisma.config.ts` can't redirect the test `migrate deploy` to `dev`.
    - `effect` (npm audit, 3 high) comes only through the `prisma` CLI (`@prisma/config`); the runtime client and the Neon adapter don't import it. No action.
    - Prisma prints the database host on every `migrate` run; it is not a secret, but keep raw check output out of PRs and issues.
  - **Part 2** (done 2026-12-03, branch `feat/us-3a-seed`): pure plan `planSeed(now)` and `applySeed(db, now)` in `src/db/seed/` (one transaction with `pg_advisory_xact_lock`, structural change detection, owns only keyed users, halls `small`/`large`, their seats, events and those events' tickets; never deletes users or halls); `scripts/seed.ts` and `npm run seed` (`tsx`, `-- --now <ISO>`). Studio 60 seats, Main Hall 100 stalls + 20 balcony; 63-day horizon, 5 shows a week (43-45 events, 132-183 tickets); `HallLayout` Zod contract in `src/db/seed/halls.ts` for US-8. Manual checks on `dev` passed (idempotent; a reseed at a later `now` and back). Review notes:
    - The first `npm run seed` on `dev` failed with P2028 (no transaction within `maxWait` 10 s), most likely a Neon cold start; the retry passed.
    - Review findings fixed: the tamper test also covers user and ticket restore; the script comment states it prints the full error on failure.
    - Not fixed (low): a seat dropped from the plan that still has a ticket on a non-seeded event makes the final seat delete fail and the whole reseed roll back. Only reachable with hand-made inconsistent data.
- For US-1: the seed's filler user is a `customer` with `persona_key = filler`, and the operator has `persona_key = operator`. Persona cards and `POST /api/demo-login` accept only the keys `a`/`b`/`c` for customers (Decision log "Seed user keys").
- US-1 (done 2026-12-03, branch `feat/us-1-persona-login`): tables `demo_visitors` and `sessions` (migration `add_sessions`); `src/server/session.ts` is the only reader of session and visitor cookies (`readSession`, `signIn`, `signOut`, `getSession(role)`); `POST /api/demo-login` and `POST /api/logout` through `src/server/auth-handlers.ts` (Origin 403, then Zod 400); login screen with cards from `loadPersonaCards`; placeholder `/chat` and `/operator`. E2E is wired to `theatre_test` (`e2e/global-setup.ts`: migrate, then seed with the real time passed to specs as `E2E_SEED_NOW`). Review notes:
  - Accepted: two simultaneous logins of one visitor and role can leave an extra, unreachable session row (Decision log "One session per visitor and role").
  - False positive: the e2e seed child loads the dev env file after the guard, but `process.loadEnvFile` keeps variables that are already set (re-checked on Node v26.13.0).
- US-2 (done 2026-12-03, branch `feat/us-2-data-isolation`): `GET /api/me/tickets` and `GET /api/me/tickets/:id` through `src/server/my-tickets-handlers.ts`; the query and the `MyTicket` Zod schema are in `src/server/my-tickets.ts` (`listMyTickets`, `getMyTicket`, `TicketIdParam`); route handlers read the session with `getRequestSession(request, role, deps)` (Decision log "Session in route handlers"); `logError` moved to `src/server/log.ts`. Order: session (401), then the `z.uuid()` id check (404, no query), then one query scoped by `userId` (another user's ticket gets the same 404). `Cache-Control: private, no-store` on every response. Conversation isolation moved to US-5/US-16 (Decision log "US-2 scope"). Review notes:
  - Accepted (low): route files call `getDb()` outside the handler's try/catch (as the US-1 routes do), so a missing `DATABASE_URL` gives Next's default 500 without `no-store` and without `logError`. That response carries no user data.
  - The route files themselves have no automated test (handlers are tested directly); a manual check covered them.
- For US-7:
  - `get_my_tickets` reuses `listMyTickets`/`MyTicket` from `src/server/my-tickets.ts`. Keep that module free of `next/*`: the `src/agent/` lint rule sees only direct imports, not imports reached through it.
  - `startsAt` is a UTC ISO string; London local formatting belongs to the tool output or the UI.
- Daily reseed moves persona A's tickets (accepted limitation, 2026-12-03): the "nearest event at least 24 h after `now`" rule moves Emma's two tickets to the next show at almost every nightly reseed, and a moved ticket is a new row with a new id (tickets are identified by event, seat, user and status). The cron runs at 03:00-04:00 UTC, evening in the Americas, so a visitor can see the dates change between two questions. Not fixed in code (no global quiet hour; "sticky" tickets would show past shows as upcoming). Requirements for later stories:
  - US-5/US-7: the agent calls `get_my_tickets` for every question about tickets and never answers from earlier tool results in the conversation.
  - US-7/US-8: a ticket card or seat map whose ticket no longer exists shows a normal "ticket not found" state, not an error.
  - US-20: the README says demo data refreshes nightly at 03:00 UTC.
- For US-17: the reverse direction (a customer session gets 401 from operator APIs) is so far tested only at the session level (`readSession`, `getRequestSession`); add route-level tests with the first operator API.
- US-3b (done 2026-12-03, branch `feat/us-3b-cron-deploy`, PR #16): `GET /api/cron/daily` through `src/server/cron-handlers.ts` (deps `{ getDb, now, secret, seed, cleanup }`; bearer secret hashed and compared with `timingSafeEqual` before any DB access; seed and cleanup independent; generic 500, `no-store`); `cleanupExpired` in `src/server/cleanup.ts`; `vercel.json` (`fra1`, `buildCommand: npm run vercel-build`, cron `0 3 * * *`); `vercel-build` = `prisma migrate deploy && npm run seed && next build`; `.github/workflows/cron-fallback.yml` (manual, `PRODUCTION_URL` variable, `CRON_SECRET` secret). Decision log rows dated 2026-12-03 from "Deployments and Neon branches" to "Migration compatibility". Notes:
  - The project's first deployment was production, built from the PR branch (Vercel: "The first deployment of a new project is always a production deployment"); it migrated and seeded Neon `production`. Later pushes to PR branches create previews.
  - Checked on production (2026-12-03): login page lists personas from production data; persona and operator sign-in and sign-out over https with no 403 (Decision log "Origin source" holds on Vercel); `/api/me/tickets` returns Emma's 2 tickets; `/api/cron/daily` without or with a wrong secret → 401 with `no-store`; `/api/me/tickets` without a session → 401; functions run in `fra1`.
  - Review findings: "migrations run before `next build`" became the Decision log rule "Migration compatibility"; the cleanup/sign-in race is unreachable (the visitor cookie's Max-Age is set once at creation, so a browser never sends a visitor id older than 30 days); full seed errors in build logs were accepted (build logs are visible only to team members).
  - Accepted: HEAD on `/api/cron/daily` runs GET (auth applies).
- Open US-3b checks (post-merge, not blocking stage 1.5):
  - [x] First preview deployment builds against Neon `preview` (migrate, seed) and its login page lists personas (2026-12-03).
  - [x] Add the GitHub repository variable `PRODUCTION_URL` (`https://theatre-support-assistant.vercel.app`), run the "Cron fallback" workflow → 200 (2026-12-03; a `workflow_dispatch` workflow is listed only once its file is on `main`).
  - [x] A manual run from Vercel's Settings → Cron Jobs ("Run") returned 200 on production (2026-12-05 00:51 local): Vercel sends `CRON_SECRET` correctly. The `[tls-profile] applied 'aws'` log line is the platform's, not ours.
  - [ ] A scheduled cron run (03:00 UTC ±59 min) shows 200 in Vercel logs.
  - [x] Cold start: first request after the `production` compute was idle waited 2.15 s for the server (2.26 s total), well under the seed's `maxWait` (10 s); no change (2026-12-03).
  - [ ] A misconfigured deploy (no `DATABASE_URL`) still fails in the US-1/US-2 route files before the handlers' try/catch (Next's default 500); the cron route handles it. Low; revisit with US-9.
- For stage 5 and later:
  - Foreign keys from `support_tickets` (or any new table) must not block the seed's deletes of events, tickets or seats; the seed never touches session-bound data (SPEC §3.5).
  - `demo_visitor_id` is a bearer credential: whoever holds it acts as that visitor. Never return it from an API or render it on a page (operator panel, US-17).
  - The seed deletes every ticket on a seeded-hall event that is not in its plan, whoever owns it. Any feature that writes `event_tickets` must account for that.
- US-4 (done 2026-12-03, branch `feat/us-4-design-system`): Tailwind CSS 4.3.5 (pinned, `@tailwindcss/postcss`); tokens and type scale in `src/app/globals.css` `@theme` (curtain, crimson, crimson-deep, crimson-light, paper, paper-muted, gold, seat-sold); Prata, Great Vibes and Inter through `next/font` (latin + cyrillic) in the root layout; base layer for the page, headings, links, buttons (including disabled), focus ring, reduced motion; contrast unit test `src/ui/design-tokens.test.ts` (17 pairs, both pinstripe shades); `DESIGN.md`. Decision log rows 2026-12-03 from "US-4 scope" to "Visual direction 2". Notes:
  - Final prototype (private artifact): direction 2, https://claude.ai/artifact/EcQJ6Gk4B1wMYGB4U5Ufvy. Direction 1 (cream programme-paper cards) was explored and rejected: https://claude.ai/artifact/RgGaJVBEUbK3XvrdAn5aR3.
  - The pinstripe surface, perforation and flourish are not in `globals.css` yet (no consumer). The first story with a card (US-6/7/8) adds them from the `DESIGN.md` recipes.
  - Tailwind emits only theme variables that something uses: `--color-crimson-light` is absent from the built CSS until the perforation lands.
  - Prata has lining but no tabular figures: tabular numbers (prices, rows, seats in lists) use Inter (`DESIGN.md` §3).
  - Great Vibes only for fixed short English UI words, never titles, user or model text (§9.1).
  - Rejected during the prototype: paper texture and wear marks (generated noise looks artificial; only a real scan would work), a wine "your seat" (red reads as "taken"), gold bands on cream.
- Plan-mode plans are saved in `plans/` (`plansDirectory`, 2026-12-02); restart running sessions to pick it up.
- US-5a (branch `feat/us-5a-agent-core`; reviewed 2026-12-04): `runAgent` in `src/agent/run-agent.ts` with deps `{ store, tools, emit, clock?, signal? }`, returning `{ outcome: reply | fallback | handed_off | error, messageId, usage }`; settings in `src/agent/settings.ts`; event schemas in `src/agent/events.ts` (shared with the UI, imports only zod); `ConversationStore` and `createPrismaStore` in `src/agent/store.ts`; tool contract `defineTool`/`toToolDefinitions` in `src/agent/tools/registry.ts`; models `createAnthropicModel` and `createStubModel` in `src/agent/model/`; migration `add_conversations` (applied to `dev` and `theatre_test`). Decision log rows dated 2026-12-04 from "US-5 split" to "Event sink failures". Review notes:
  - Fixed after review: an empty reply ends in the generic fallback and blank stored messages are never sent; a throwing event sink no longer loses the turn; tool events only for registered tools. One existing case ("an unknown tool" in the is_error `it.each`) was moved to its own test because the agreed fix removed its tool event.
  - Not fixed: a `tool_use` stop without `tool_use` blocks (only a contract-violating response; ends in the generic fallback after one wasted call); no length limit on history text or UUID check on ids in the core (message length is US-9; ids are validated in 5b, a Prisma error ends in `fail()`).
  - Checked by the tech lead: the `src/agent/` lint boundary rejects `@/server/session`, `../server/session`, `next/server` and `@/server/limits/*` and allows `@/server/log` (ESLint on stdin); `prisma migrate status` on `dev` is up to date.
- US-5b (done 2026-12-04, branch `feat/us-5b-chat-route`, PR #20): `POST /api/chat` (NDJSON stream) through `src/server/chat-handlers.ts`, queries in `src/server/chat.ts`; `GET /api/me` through `src/server/me-handlers.ts`; model selection in `src/server/chat-model.ts` (`CHAT_MODEL=stub` selects the fixed stub `createFixedStubModel`, refused with `VERCEL_ENV=production` there and in `src/instrumentation.ts`). Order: Origin 403, session 401, body 400 (strict Zod, trimmed text 1-4000), conversation by (id, userId, visitorId) 404. A repeated `client_message_id` (P2002) replays the saved reply, gets 409 while none is saved, or repeats the handoff notice; after `outcome: error` the user message is deleted so a retry runs again. The turn runs inside `after()` without the request signal. Review notes:
  - Fixed after review: a DB test for a conversation id from another persona of the same visitor (`8dd12b3`).
  - Deferred to US-9 (security, low): `request.json()` reads and parses the whole body before the 4000-character check, so a multi-MB body costs memory and CPU (no data exposure, no model call). Fix there: read the body as a stream with a byte cap before parsing (proposal: 16 KiB, 413, generic text, `no-store`; order 401, then 413, then 400; `Content-Length` alone misses chunked bodies), plus a Decision log row, since "Chat text validation" calls the 4000 characters a request-size guard. Vercel's own body cap (about 4.5 MB) is unverified.
  - Known and deferred by the Decision log: no TTL filter on conversation reads (US-10); `closed` conversations still get replies (stage 5); no CSP yet (before the public link, §8.4).
- Manual checks moved from 5b, done on the US-5c preview (2026-12-05; `ANTHROPIC_API_KEY` from workspace `theatre-demo` set on Vercel Preview; on Production it was missing after the 5c merge (the chat answered with the generic fallback) until the user added a production key and redeployed (2026-12-05, chat works); `CHAT_MODEL` unset):
  - [x] `after()` keeps the turn alive on Vercel after a client disconnect: the tab was closed while the flame showed; on return the reply was there.
  - [x] The real request is accepted and streams; plain prose, British tone (see the US-6 note for what it said).
  - Moved to US-6 (need tools): thinking blocks passed back within a turn pass the preserved-thinking check; `cache_read_input_tokens > 0` once tools make the prefix at least 512 tokens; strict tools accepted.
- For US-6 (real model on the 5c preview, 2026-12-04, no tools yet; checked against `src/agent/prompt.ts`): asked "What's on this weekend?", it said plainly that it has no listings (as the prompt asks) and named the weekend dates itself ("Saturday 5 and Sunday 6 December", correct for that Friday). The prompt allows that ("Turn relative dates such as 'this weekend' into full dates using the current date"), but it sits uneasily with the hard rule "the agent never computes dates": US-6 decides where resolving a relative date ends and computing begins (e.g. the date range goes only into `search_events`, and the reply quotes dates from tool output). It also sent the visitor to "the theatre's website" or "a call to the box office", although it is the box office, and offered help with "your own booking" (and, on the preview, "check seat availability") before it has those tools: the US-6/US-7 prompt names no channels the demo doesn't have. Cover both in tests or evals.
- For US-18 (login screen, seen 2026-12-05): (1) the signed-in persona shows twice: "Continue as Emma Carter" under "Active sessions" and her card's "Sign in as Emma Carter" button, which only replaces the session with the same one; the active persona's card should offer "Continue" instead of a second block. (2) Persona card descriptions use an absolute date ("Sun 6 Dec, 15:00", `src/server/personas.ts`), while DESIGN.md §10 asks for relative wording ("This Sunday, 15:00"), left from US-1.
- For US-9: usage of a model call that is aborted (deadline, client abort) or fails mid-stream is not counted (`addUsage` runs only on a finished message). Check whether such a stream is billed before the daily budget relies on `result.usage`.
- Accessibility rules in the `frontend-design` and `e2e` skills: done (PR #21, 2026-12-04; Decision log "Accessibility target", "Chat live regions").
- US-5c (done 2026-12-05, branch `feat/us-5c-chat-page`, PR #22): `/chat` Server Component loads the latest conversation of (userId, visitorId) through `loadLatestConversation` in `src/server/chat-history.ts` (user/assistant rows only, creates nothing, no TTL filter); turn logic without React in `src/ui/chat-controller.ts` (one turn at a time with the guard before the first `await`, retry with the same `clientMessageId`, 401 → login, 404 → `/api/me` branches, `/api/me` before a send with `conversationId: null`); NDJSON reader `src/ui/chat-ndjson.ts` (strict `AgentEventSchema`); components `src/ui/chat.tsx`, `chat-screen.tsx`, `chat-notice.tsx`, `replying-indicator.tsx`; `.surface`, `.holes`, `.flame` and the replying dots in `globals.css`; `CHAT_MODEL=stub` in the Playwright `webServer` env. Decision log rows 2026-12-04/05 "Chat page behaviour", "First message persona check", "Chat look", "Chat as a full page", "Replying dots". Review notes:
  - Fixed after review: notices are announced from a `role="status"` that is always in the DOM; a new send over a failed turn drops that turn's user entry; the guard also covers the `/api/me` check (double click on a chip); two flaky waits on a streaming list item now wait for `aria-busy="false"` (`done` comes after the reply is saved).
  - Changed after the user's visual review: header and composer as pinstripe bands with holes, one framed message field with "Send" inside and the focus ring only for the textarea, the field grows to six lines, top scroll padding, the replying dots. Prototype: "Chat screen" section of https://claude.ai/artifact/EcQJ6Gk4B1wMYGB4U5Ufvy (variant B2).
  - Approved test edits: `e2e/persona-login.spec.ts` helpers moved from the US-1 placeholder to the new header; two wrong assertions in the new tests (U9, `sendAndWait`).
  - Accepted: a persona switch between the `/api/me` check and the first POST; restored history has no notice or operator rows until stage 5; no history pagination (20 messages a day and the 1-hour TTL bound it).
  - Post-merge checks:
    - [x] On a phone, on production (2026-12-05): no scrollbar in the message field at the second line; it grows to six lines, then scrolls (does not reproduce in desktop Chromium; local LAN testing fails because session cookies are always `Secure`).
    - [ ] Enter during IME composition does not send (no IME layout available; unverified).
  - The user decided: no CI for now; "Good evening" stays fixed; the chat stays a full page.
- US-6a (reviewed 2026-12-05, branch `feat/us-6a-playbill-tools`): tools `search_events` and `get_availability` in `src/agent/tools/playbill.ts` (Zod input and output, descriptions per §6.2, `createPlaybillTools(data)`); data access `createPlaybillData(db)` in `src/server/playbill.ts` (the `PlaybillData` interface, no `next/*`); labels in `src/agent/tools/labels.ts` (London time, Today/Tomorrow, the year only when it differs; reuses `src/db/seed/london-time.ts`); `ToolResultError` and the optional `cards(output)` hook in the registry; `EventCardData` and `StoredCard`/`CardEvent` in `src/agent/events.ts` (`ticket`/`seat_map` payloads stay `unknown` until US-7/8); migration `add_message_cards` (applied to `dev` and `theatre_test`); `GENRES`/`HALL_KEYS` exported from the seed. Decision log rows 2026-12-05 from "US-6 split" to "US-6a details". Notes:
  - Strict tool schemas: dates use the simple pattern `^[0-9]{4}-[0-9]{2}-[0-9]{2}# Progress

Status of the work against `SPEC.md`. Updated by the tech-lead session after each accepted story.

**Current stage:** 2. Chat with tools (stage 1.5 done 2026-12-03; stage 1 pending the US-3b post-merge checks below)
**Next task:** US-6a PR (`/open-pr` on `feat/us-6a-playbill-tools`), then US-6b (event card in the chat, cards in restored history)
**Stage 1 order:** scaffold → `e2e` skill → US-3a → US-1 → US-2 → US-3b

## Stories

| Story | Title | Stage | Status | Done on |
|---|---|---|---|---|
| US-3a | Always-fresh demo data: schema and seed (part 1: schema, DB client, test guard; part 2: seed) | 1 | done | 2026-12-03 |
| US-1 | Persona login | 1 | done | 2026-12-03 |
| US-2 | Data isolation | 1 | done | 2026-12-03 |
| US-3b | Always-fresh demo data: cron and deploy | 1 | done | 2026-12-03 |
| US-4 | Programme-style design system | 1.5 | done | 2026-12-03 |
| US-5 | Streaming chat with an agent core (5a: agent core; 5b: chat route; 5c: chat page) | 2 | done | 2026-12-05 |
| US-6 | Ask about the playbill (6a: tools and cards in the stream; 6b: event card in the chat) | 2 | in progress | |
| US-7 | Ask about my tickets | 2 | todo | |
| US-8 | Explore a seat | 2 | todo | |
| US-9 | Fair demo limits | 3 | todo | |
| US-10 | Conversation data expiry | 3 | todo | |
| US-11 | FAQ answers with verbatim quotes | 4 | todo | |
| US-12 | Questions in other languages | 4 | todo | |
| US-13 | Incremental knowledge-base reindex | 4 | todo | |
| US-14 | Hybrid retrieval | 4 | todo | |
| US-15 | Create a support ticket | 5 | todo | |
| US-16 | Handoff to a human | 5 | todo | |
| US-17 | Operator panel | 5 | todo | |
| US-18 | Guided full-flow demo | 5 | todo | |
| US-19 | Manual eval runner and report | 6 | todo | |
| US-20 | Portfolio README | 7 | todo | |

Statuses: `todo`, `in progress`, `review`, `done`.

## Before stage 1
- [x] Project scaffold (PR #5, 2026-12-02): Next.js (App Router), TypeScript, ESLint, Prettier, Vitest, Playwright, Prisma, `.editorconfig`; npm scripts `lint`, `typecheck`, `format:check`, `test`, `test:db`, `e2e`; fill in the Commands section of `CLAUDE.md`. The Stop hook starts checking once `typecheck` and `test` scripts exist.
- [x] GitHub repository.
- [x] Neon project (Frankfurt) with branches `production`, `dev`, `test` (2026-12-02).
- [x] Database `theatre_test` on the Neon `test` branch (2026-12-02).
- [x] Commit the `AGENTS.md` that `next dev` generates (Next.js agent rules) (PR #14, 2026-12-03).
- [x] Vercel project `theatre-support-assistant` (2026-12-03): Function Region `fra1` and Node.js 26.x set in the dashboard; no integrations; not deployed yet.
- [x] Neon branch `preview` (child of `production`) and Vercel env vars per environment (2026-12-03) (US-3b, Decision log "Deployments and Neon branches"): Production gets `production` URLs and `CRON_SECRET`; Preview gets `preview` URLs. GitHub repository secret `CRON_SECRET` and variable for the production URL (cron fallback). The user sets these up; values never enter the repo or a session.
- [x] Anthropic Console workspaces `theatre-demo` and `theatre-evals` (2026-12-04), Monthly spend limit $1 each, with $5 of credit on the account. Use workspace-scoped keys only (one per place: Vercel production, Vercel preview, local dev, evals); never the default workspace (its spend limit does not cover all usage). Prompt caches are isolated per workspace. Revisit the demo limit before the demo is shared (US-9 adds the daily $1 budget in code, which is above this monthly cap; US-20).
- [ ] When the repository goes public (at the latest with US-20): add a GitHub ruleset for `main` (changes only through a PR, the Vercel deployment status required). Until then the private repo on the free plan has no branch protection or rulesets (API: 403 "Upgrade to GitHub Pro or make this repository public", checked 2026-12-03): the merge button stays enabled while Vercel is still deploying, so merge only after the Vercel preview is green, and nothing on GitHub blocks a direct push to `main`.
- [x] Open questions needed in stage 1 (SPEC §13): #3, #10, #15 resolved 2026-12-02 (Decision log).
- [x] Stop hook scoped to changes made in the current turn (PR #6, 2026-12-02). Restart running sessions so they pick up the new `UserPromptSubmit` hook.
- [x] CLAUDE.md hygiene after the scaffold: pinned versions, Prisma 7 config, Stop hook behaviour.
- [x] `e2e` skill, adapted from the job-tracker project. Its Environment section is completed in US-3a (test env loader and guard).
- [x] `frontend-design` skill (applies `DESIGN.md`) (branch `chore/frontend-design-skill`, 2026-12-04). It triggers on markup and style work in `src/app` and `src/ui`; beyond `DESIGN.md` it bans CSS-in-JS and icon libraries, per-component restyling of the base `button`, `a`, `h1`-`h3`, and arbitrary size values (`w-[10.4px]`): sizes come from the spacing and `--text-*` scales, exact pixels only inside the `DESIGN.md` recipes.

## Notes for the next session
- Scaffold is merged: Next 16.4.6 (pinned exactly: the 16.5.0 SWC binary is blocked by Windows Smart App Control on the dev machine; upgrade later as a separate chore), Node 26, TypeScript 5.9, ESLint 10, Vitest 5 (projects `unit` and `db`), Playwright 1.65, Prisma 7.10.1 (pinned), Zod 4.
- US-3a is split into two tasks under one story id, one branch and PR each:
  - **Part 1** (done 2026-12-02, branch `feat/us-3a-db-foundation`): schema and migration `init_seeded_tables` (applied to `dev` and `theatre_test`); `getDb()` in `src/db/client.ts` (Neon adapter, pooled `DATABASE_URL`); test env loader and guard in `src/db/test-env.ts`, used by the `db` Vitest project (`test-setup.ts`, `test-global-setup.ts` runs `migrate deploy` first); `postinstall: prisma generate`; scripts `db:migrate`, `db:migrate:deploy`. Decisions are in the SPEC Decision log (2026-12-02: Database URLs, Runtime DB client, Partial unique index, Delete rules, Test env file, Prisma client generation). Notes from the review:
    - Two extra FK indexes (`events.hall_id`, `event_tickets.seat_id`) were added without asking; accepted (they serve restrict checks and part 2 queries).
    - The Neon driver ignores `sslmode` (`forceDisablePgSSL: true`); TLS is the `wss://` connection. `sslmode=verify-full` on `DATABASE_URL` stays as an explicit, harmless marker.
    - `sslaccept=strict` on the direct URL works with Neon (proved by `test:db`'s `migrate deploy`). The user confirmed it is set in the dev env file too. Both URLs also carry Neon's default `channel_binding=require`; the CLI accepts it, the Neon driver most likely ignores it over `wss://` (not verified).
    - `process.loadEnvFile` does not override variables that are already set (checked on Node 26.13), so `prisma.config.ts` can't redirect the test `migrate deploy` to `dev`.
    - `effect` (npm audit, 3 high) comes only through the `prisma` CLI (`@prisma/config`); the runtime client and the Neon adapter don't import it. No action.
    - Prisma prints the database host on every `migrate` run; it is not a secret, but keep raw check output out of PRs and issues.
  - **Part 2** (done 2026-12-03, branch `feat/us-3a-seed`): pure plan `planSeed(now)` and `applySeed(db, now)` in `src/db/seed/` (one transaction with `pg_advisory_xact_lock`, structural change detection, owns only keyed users, halls `small`/`large`, their seats, events and those events' tickets; never deletes users or halls); `scripts/seed.ts` and `npm run seed` (`tsx`, `-- --now <ISO>`). Studio 60 seats, Main Hall 100 stalls + 20 balcony; 63-day horizon, 5 shows a week (43-45 events, 132-183 tickets); `HallLayout` Zod contract in `src/db/seed/halls.ts` for US-8. Manual checks on `dev` passed (idempotent; a reseed at a later `now` and back). Review notes:
    - The first `npm run seed` on `dev` failed with P2028 (no transaction within `maxWait` 10 s), most likely a Neon cold start; the retry passed.
    - Review findings fixed: the tamper test also covers user and ticket restore; the script comment states it prints the full error on failure.
    - Not fixed (low): a seat dropped from the plan that still has a ticket on a non-seeded event makes the final seat delete fail and the whole reseed roll back. Only reachable with hand-made inconsistent data.
- For US-1: the seed's filler user is a `customer` with `persona_key = filler`, and the operator has `persona_key = operator`. Persona cards and `POST /api/demo-login` accept only the keys `a`/`b`/`c` for customers (Decision log "Seed user keys").
- US-1 (done 2026-12-03, branch `feat/us-1-persona-login`): tables `demo_visitors` and `sessions` (migration `add_sessions`); `src/server/session.ts` is the only reader of session and visitor cookies (`readSession`, `signIn`, `signOut`, `getSession(role)`); `POST /api/demo-login` and `POST /api/logout` through `src/server/auth-handlers.ts` (Origin 403, then Zod 400); login screen with cards from `loadPersonaCards`; placeholder `/chat` and `/operator`. E2E is wired to `theatre_test` (`e2e/global-setup.ts`: migrate, then seed with the real time passed to specs as `E2E_SEED_NOW`). Review notes:
  - Accepted: two simultaneous logins of one visitor and role can leave an extra, unreachable session row (Decision log "One session per visitor and role").
  - False positive: the e2e seed child loads the dev env file after the guard, but `process.loadEnvFile` keeps variables that are already set (re-checked on Node v26.13.0).
- US-2 (done 2026-12-03, branch `feat/us-2-data-isolation`): `GET /api/me/tickets` and `GET /api/me/tickets/:id` through `src/server/my-tickets-handlers.ts`; the query and the `MyTicket` Zod schema are in `src/server/my-tickets.ts` (`listMyTickets`, `getMyTicket`, `TicketIdParam`); route handlers read the session with `getRequestSession(request, role, deps)` (Decision log "Session in route handlers"); `logError` moved to `src/server/log.ts`. Order: session (401), then the `z.uuid()` id check (404, no query), then one query scoped by `userId` (another user's ticket gets the same 404). `Cache-Control: private, no-store` on every response. Conversation isolation moved to US-5/US-16 (Decision log "US-2 scope"). Review notes:
  - Accepted (low): route files call `getDb()` outside the handler's try/catch (as the US-1 routes do), so a missing `DATABASE_URL` gives Next's default 500 without `no-store` and without `logError`. That response carries no user data.
  - The route files themselves have no automated test (handlers are tested directly); a manual check covered them.
- For US-7:
  - `get_my_tickets` reuses `listMyTickets`/`MyTicket` from `src/server/my-tickets.ts`. Keep that module free of `next/*`: the `src/agent/` lint rule sees only direct imports, not imports reached through it.
  - `startsAt` is a UTC ISO string; London local formatting belongs to the tool output or the UI.
- Daily reseed moves persona A's tickets (accepted limitation, 2026-12-03): the "nearest event at least 24 h after `now`" rule moves Emma's two tickets to the next show at almost every nightly reseed, and a moved ticket is a new row with a new id (tickets are identified by event, seat, user and status). The cron runs at 03:00-04:00 UTC, evening in the Americas, so a visitor can see the dates change between two questions. Not fixed in code (no global quiet hour; "sticky" tickets would show past shows as upcoming). Requirements for later stories:
  - US-5/US-7: the agent calls `get_my_tickets` for every question about tickets and never answers from earlier tool results in the conversation.
  - US-7/US-8: a ticket card or seat map whose ticket no longer exists shows a normal "ticket not found" state, not an error.
  - US-20: the README says demo data refreshes nightly at 03:00 UTC.
- For US-17: the reverse direction (a customer session gets 401 from operator APIs) is so far tested only at the session level (`readSession`, `getRequestSession`); add route-level tests with the first operator API.
- US-3b (done 2026-12-03, branch `feat/us-3b-cron-deploy`, PR #16): `GET /api/cron/daily` through `src/server/cron-handlers.ts` (deps `{ getDb, now, secret, seed, cleanup }`; bearer secret hashed and compared with `timingSafeEqual` before any DB access; seed and cleanup independent; generic 500, `no-store`); `cleanupExpired` in `src/server/cleanup.ts`; `vercel.json` (`fra1`, `buildCommand: npm run vercel-build`, cron `0 3 * * *`); `vercel-build` = `prisma migrate deploy && npm run seed && next build`; `.github/workflows/cron-fallback.yml` (manual, `PRODUCTION_URL` variable, `CRON_SECRET` secret). Decision log rows dated 2026-12-03 from "Deployments and Neon branches" to "Migration compatibility". Notes:
  - The project's first deployment was production, built from the PR branch (Vercel: "The first deployment of a new project is always a production deployment"); it migrated and seeded Neon `production`. Later pushes to PR branches create previews.
  - Checked on production (2026-12-03): login page lists personas from production data; persona and operator sign-in and sign-out over https with no 403 (Decision log "Origin source" holds on Vercel); `/api/me/tickets` returns Emma's 2 tickets; `/api/cron/daily` without or with a wrong secret → 401 with `no-store`; `/api/me/tickets` without a session → 401; functions run in `fra1`.
  - Review findings: "migrations run before `next build`" became the Decision log rule "Migration compatibility"; the cleanup/sign-in race is unreachable (the visitor cookie's Max-Age is set once at creation, so a browser never sends a visitor id older than 30 days); full seed errors in build logs were accepted (build logs are visible only to team members).
  - Accepted: HEAD on `/api/cron/daily` runs GET (auth applies).
- Open US-3b checks (post-merge, not blocking stage 1.5):
  - [x] First preview deployment builds against Neon `preview` (migrate, seed) and its login page lists personas (2026-12-03).
  - [x] Add the GitHub repository variable `PRODUCTION_URL` (`https://theatre-support-assistant.vercel.app`), run the "Cron fallback" workflow → 200 (2026-12-03; a `workflow_dispatch` workflow is listed only once its file is on `main`).
  - [x] A manual run from Vercel's Settings → Cron Jobs ("Run") returned 200 on production (2026-12-05 00:51 local): Vercel sends `CRON_SECRET` correctly. The `[tls-profile] applied 'aws'` log line is the platform's, not ours.
  - [ ] A scheduled cron run (03:00 UTC ±59 min) shows 200 in Vercel logs.
  - [x] Cold start: first request after the `production` compute was idle waited 2.15 s for the server (2.26 s total), well under the seed's `maxWait` (10 s); no change (2026-12-03).
  - [ ] A misconfigured deploy (no `DATABASE_URL`) still fails in the US-1/US-2 route files before the handlers' try/catch (Next's default 500); the cron route handles it. Low; revisit with US-9.
- For stage 5 and later:
  - Foreign keys from `support_tickets` (or any new table) must not block the seed's deletes of events, tickets or seats; the seed never touches session-bound data (SPEC §3.5).
  - `demo_visitor_id` is a bearer credential: whoever holds it acts as that visitor. Never return it from an API or render it on a page (operator panel, US-17).
  - The seed deletes every ticket on a seeded-hall event that is not in its plan, whoever owns it. Any feature that writes `event_tickets` must account for that.
- US-4 (done 2026-12-03, branch `feat/us-4-design-system`): Tailwind CSS 4.3.5 (pinned, `@tailwindcss/postcss`); tokens and type scale in `src/app/globals.css` `@theme` (curtain, crimson, crimson-deep, crimson-light, paper, paper-muted, gold, seat-sold); Prata, Great Vibes and Inter through `next/font` (latin + cyrillic) in the root layout; base layer for the page, headings, links, buttons (including disabled), focus ring, reduced motion; contrast unit test `src/ui/design-tokens.test.ts` (17 pairs, both pinstripe shades); `DESIGN.md`. Decision log rows 2026-12-03 from "US-4 scope" to "Visual direction 2". Notes:
  - Final prototype (private artifact): direction 2, https://claude.ai/artifact/EcQJ6Gk4B1wMYGB4U5Ufvy. Direction 1 (cream programme-paper cards) was explored and rejected: https://claude.ai/artifact/RgGaJVBEUbK3XvrdAn5aR3.
  - The pinstripe surface, perforation and flourish are not in `globals.css` yet (no consumer). The first story with a card (US-6/7/8) adds them from the `DESIGN.md` recipes.
  - Tailwind emits only theme variables that something uses: `--color-crimson-light` is absent from the built CSS until the perforation lands.
  - Prata has lining but no tabular figures: tabular numbers (prices, rows, seats in lists) use Inter (`DESIGN.md` §3).
  - Great Vibes only for fixed short English UI words, never titles, user or model text (§9.1).
  - Rejected during the prototype: paper texture and wear marks (generated noise looks artificial; only a real scan would work), a wine "your seat" (red reads as "taken"), gold bands on cream.
- Plan-mode plans are saved in `plans/` (`plansDirectory`, 2026-12-02); restart running sessions to pick it up.
- US-5a (branch `feat/us-5a-agent-core`; reviewed 2026-12-04): `runAgent` in `src/agent/run-agent.ts` with deps `{ store, tools, emit, clock?, signal? }`, returning `{ outcome: reply | fallback | handed_off | error, messageId, usage }`; settings in `src/agent/settings.ts`; event schemas in `src/agent/events.ts` (shared with the UI, imports only zod); `ConversationStore` and `createPrismaStore` in `src/agent/store.ts`; tool contract `defineTool`/`toToolDefinitions` in `src/agent/tools/registry.ts`; models `createAnthropicModel` and `createStubModel` in `src/agent/model/`; migration `add_conversations` (applied to `dev` and `theatre_test`). Decision log rows dated 2026-12-04 from "US-5 split" to "Event sink failures". Review notes:
  - Fixed after review: an empty reply ends in the generic fallback and blank stored messages are never sent; a throwing event sink no longer loses the turn; tool events only for registered tools. One existing case ("an unknown tool" in the is_error `it.each`) was moved to its own test because the agreed fix removed its tool event.
  - Not fixed: a `tool_use` stop without `tool_use` blocks (only a contract-violating response; ends in the generic fallback after one wasted call); no length limit on history text or UUID check on ids in the core (message length is US-9; ids are validated in 5b, a Prisma error ends in `fail()`).
  - Checked by the tech lead: the `src/agent/` lint boundary rejects `@/server/session`, `../server/session`, `next/server` and `@/server/limits/*` and allows `@/server/log` (ESLint on stdin); `prisma migrate status` on `dev` is up to date.
- US-5b (done 2026-12-04, branch `feat/us-5b-chat-route`, PR #20): `POST /api/chat` (NDJSON stream) through `src/server/chat-handlers.ts`, queries in `src/server/chat.ts`; `GET /api/me` through `src/server/me-handlers.ts`; model selection in `src/server/chat-model.ts` (`CHAT_MODEL=stub` selects the fixed stub `createFixedStubModel`, refused with `VERCEL_ENV=production` there and in `src/instrumentation.ts`). Order: Origin 403, session 401, body 400 (strict Zod, trimmed text 1-4000), conversation by (id, userId, visitorId) 404. A repeated `client_message_id` (P2002) replays the saved reply, gets 409 while none is saved, or repeats the handoff notice; after `outcome: error` the user message is deleted so a retry runs again. The turn runs inside `after()` without the request signal. Review notes:
  - Fixed after review: a DB test for a conversation id from another persona of the same visitor (`8dd12b3`).
  - Deferred to US-9 (security, low): `request.json()` reads and parses the whole body before the 4000-character check, so a multi-MB body costs memory and CPU (no data exposure, no model call). Fix there: read the body as a stream with a byte cap before parsing (proposal: 16 KiB, 413, generic text, `no-store`; order 401, then 413, then 400; `Content-Length` alone misses chunked bodies), plus a Decision log row, since "Chat text validation" calls the 4000 characters a request-size guard. Vercel's own body cap (about 4.5 MB) is unverified.
  - Known and deferred by the Decision log: no TTL filter on conversation reads (US-10); `closed` conversations still get replies (stage 5); no CSP yet (before the public link, §8.4).
- Manual checks moved from 5b, done on the US-5c preview (2026-12-05; `ANTHROPIC_API_KEY` from workspace `theatre-demo` set on Vercel Preview; on Production it was missing after the 5c merge (the chat answered with the generic fallback) until the user added a production key and redeployed (2026-12-05, chat works); `CHAT_MODEL` unset):
  - [x] `after()` keeps the turn alive on Vercel after a client disconnect: the tab was closed while the flame showed; on return the reply was there.
  - [x] The real request is accepted and streams; plain prose, British tone (see the US-6 note for what it said).
  - Moved to US-6 (need tools): thinking blocks passed back within a turn pass the preserved-thinking check; `cache_read_input_tokens > 0` once tools make the prefix at least 512 tokens; strict tools accepted.
- For US-6 (real model on the 5c preview, 2026-12-04, no tools yet; checked against `src/agent/prompt.ts`): asked "What's on this weekend?", it said plainly that it has no listings (as the prompt asks) and named the weekend dates itself ("Saturday 5 and Sunday 6 December", correct for that Friday). The prompt allows that ("Turn relative dates such as 'this weekend' into full dates using the current date"), but it sits uneasily with the hard rule "the agent never computes dates": US-6 decides where resolving a relative date ends and computing begins (e.g. the date range goes only into `search_events`, and the reply quotes dates from tool output). It also sent the visitor to "the theatre's website" or "a call to the box office", although it is the box office, and offered help with "your own booking" (and, on the preview, "check seat availability") before it has those tools: the US-6/US-7 prompt names no channels the demo doesn't have. Cover both in tests or evals.
- For US-18 (login screen, seen 2026-12-05): (1) the signed-in persona shows twice: "Continue as Emma Carter" under "Active sessions" and her card's "Sign in as Emma Carter" button, which only replaces the session with the same one; the active persona's card should offer "Continue" instead of a second block. (2) Persona card descriptions use an absolute date ("Sun 6 Dec, 15:00", `src/server/personas.ts`), while DESIGN.md §10 asks for relative wording ("This Sunday, 15:00"), left from US-1.
- For US-9: usage of a model call that is aborted (deadline, client abort) or fails mid-stream is not counted (`addUsage` runs only on a finished message). Check whether such a stream is billed before the daily budget relies on `result.usage`.
- Accessibility rules in the `frontend-design` and `e2e` skills: done (PR #21, 2026-12-04; Decision log "Accessibility target", "Chat live regions").
- US-5c (done 2026-12-05, branch `feat/us-5c-chat-page`, PR #22): `/chat` Server Component loads the latest conversation of (userId, visitorId) through `loadLatestConversation` in `src/server/chat-history.ts` (user/assistant rows only, creates nothing, no TTL filter); turn logic without React in `src/ui/chat-controller.ts` (one turn at a time with the guard before the first `await`, retry with the same `clientMessageId`, 401 → login, 404 → `/api/me` branches, `/api/me` before a send with `conversationId: null`); NDJSON reader `src/ui/chat-ndjson.ts` (strict `AgentEventSchema`); components `src/ui/chat.tsx`, `chat-screen.tsx`, `chat-notice.tsx`, `replying-indicator.tsx`; `.surface`, `.holes`, `.flame` and the replying dots in `globals.css`; `CHAT_MODEL=stub` in the Playwright `webServer` env. Decision log rows 2026-12-04/05 "Chat page behaviour", "First message persona check", "Chat look", "Chat as a full page", "Replying dots". Review notes:
  - Fixed after review: notices are announced from a `role="status"` that is always in the DOM; a new send over a failed turn drops that turn's user entry; the guard also covers the `/api/me` check (double click on a chip); two flaky waits on a streaming list item now wait for `aria-busy="false"` (`done` comes after the reply is saved).
  - Changed after the user's visual review: header and composer as pinstripe bands with holes, one framed message field with "Send" inside and the focus ring only for the textarea, the field grows to six lines, top scroll padding, the replying dots. Prototype: "Chat screen" section of https://claude.ai/artifact/EcQJ6Gk4B1wMYGB4U5Ufvy (variant B2).
  - Approved test edits: `e2e/persona-login.spec.ts` helpers moved from the US-1 placeholder to the new header; two wrong assertions in the new tests (U9, `sendAndWait`).
  - Accepted: a persona switch between the `/api/me` check and the first POST; restored history has no notice or operator rows until stage 5; no history pagination (20 messages a day and the 1-hour TTL bound it).
  - Post-merge checks:
    - [x] On a phone, on production (2026-12-05): no scrollbar in the message field at the second line; it grows to six lines, then scrolls (does not reproduce in desktop Chromium; local LAN testing fails because session cookies are always `Secure`).
    - [ ] Enter during IME composition does not send (no IME layout available; unverified).
  - The user decided: no CI for now; "Good evening" stays fixed; the chat stays a full page.
 plus a Zod calendar-day refine (`z.iso.date()` emits a complex pattern that strict tool use may reject); `genre` and `hall` are lowercased before the enum (strict tool use does not guarantee enum casing). `z.uuid()` still emits a pattern with a group and an alternation: only the preview check below confirms the API accepts it.
  - Review findings (code, both low), fixed after review (`1ce6421`): the prompt intro offered help with "their own tickets" before `get_my_tickets` exists (the intro is now playbill-only), and the "no channels" prompt test only asserted that the words were present (it now asserts the prohibition, and that "their own tickets" is absent). US-7 adds tickets back to the intro and changes that assertion.
  - Security review: no findings. A tool timeout stops waiting but does not cancel the Prisma query (as before 6a; no security impact).
  - Checked by the tech lead: lint, typecheck, format check, `npm test` and `npm run test:db` (134) pass; the red tests were unchanged after the red review (only the agreed A4 test was added).
  - Manual checks on the PR preview (real model, paid: ask the user first):
    - [ ] "What's on this weekend?": `search_events` with the right ISO days (`tool_calls` row); the reply quotes the tool's labels, names no dates or weekdays of its own, gives a short lead-in and no listing.
    - [ ] Then "How many seats are left for the second one?": `search_events` again, then `get_availability`, and the number is quoted.
    - [ ] No website, phone or desk; no offer of booking or of ticket help.
    - [ ] Strict tools accepted by the API (moved from 5b), including the `uuid` pattern of `event_id`.
    - [ ] A turn with a tool call (thinking blocks passed back within the turn) is accepted (moved from 5b).
    - [ ] Second message of a conversation: `cache_read_input_tokens > 0` (moved from 5b).
    - [ ] The deployed chat page ignores the `card` events (no error, the text shows).
- For US-6b: render the card's `title`, `description`, `genre` and `hall.name` as escaped text (DB data; security review note). "Tomorrow", the time and "£22" are worded at render time from `startsAt` and `priceFromPence` (London time, DESIGN.md §5.6, §10). Restored history needs the cards from `messages.cards` (`loadLatestConversation` does not select them yet). The pinstripe surface, perforation and flourish recipes land with this first card (US-4 note).
- `npm run e2e` with no specs does not start `webServer`, so it builds nothing until the first spec exists.
- E2E run time (2026-12-04): chat + persona-login, 25 tests, 1.3 min plus the `next build` (about 1-2 min, not measured). The real cost per story is proving assertions: every breakage round is a new build. Measure the full suite in `/open-pr` for US-5c and after US-6; if it passes 5 min or proving rounds get slow, a `chore/` task: (1) batch independent breakages into one build (e2e skill rule), (2) a script that runs specs against the existing `.next` when only specs changed, (3) try `workers: 2-3` (tests already use a fresh context = visitor each; parallel runs are unverified). No CI for now (user, 2026-12-04).
- `no-restricted-imports` for `src/agent/` does not catch dynamic `import()` or `require()`.
