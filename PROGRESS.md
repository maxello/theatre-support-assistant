# Progress

Status of the work against `SPEC.md`. Updated by the tech-lead session after each accepted story.

**Current stage:** 1. Base, API, auth, demo login (scaffold done)
**Next task:** US-3a part 2 (the seed; prompt sent 2026-12-02, branch `feat/us-3a-seed`; review its plan next)
**Stage 1 order:** scaffold → `e2e` skill → US-3a → US-1 → US-2 → US-3b

## Stories

| Story | Title | Stage | Status | Done on |
|---|---|---|---|---|
| US-3a | Always-fresh demo data: schema and seed (part 1: schema, DB client, test guard; part 2: seed) | 1 | in progress (part 1 done 2026-12-02) | |
| US-1 | Persona login | 1 | todo | |
| US-2 | Data isolation | 1 | todo | |
| US-3b | Always-fresh demo data: cron and deploy | 1 | todo | |
| US-4 | Programme-style design system | 1.5 | todo | |
| US-5 | Streaming chat with an agent core | 2 | todo | |
| US-6 | Ask about the playbill | 2 | todo | |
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
- [ ] Vercel project (before US-3b). Vercel supports Node 26.x (checked 2026-12-02).
- [ ] Anthropic Console workspaces `demo` and `evals` with spend limits (before stage 2).
- [x] Open questions needed in stage 1 (SPEC §13): #3, #10, #15 resolved 2026-12-02 (Decision log).
- [x] Stop hook scoped to changes made in the current turn (PR #6, 2026-12-02). Restart running sessions so they pick up the new `UserPromptSubmit` hook.
- [x] CLAUDE.md hygiene after the scaffold: pinned versions, Prisma 7 config, Stop hook behaviour.
- [x] `e2e` skill, adapted from the job-tracker project. Its Environment section is completed in US-3a (test env loader and guard).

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
  - **Part 2** (prompt after part 1 is merged): the seed. A pure, deterministic plan from `now` (unit-tested) applied idempotently to the database (DB-tested); `scripts/seed.ts` and `npm run seed`. Contents: personas A Emma Carter (2 valid adjacent tickets for the nearest show), B James Whitaker (one returned ticket; his open support ticket is stage 5), C Olivia Bennett (no tickets), operator Sam Reed, a filler user; both halls from parametric geometry (§4 "Halls and seat layout"); 30-50 events over a 60-90 day horizon from a repertoire rule over calendar days (same day = same events and `stable_key`), local times in `Europe/London` (test the DST change); 100-200 tickets; prices in pence per zone. Reseed at a later `now` drops past events and their tickets, adds new ones, keeps same-day events and ids, and relinks persona A to the nearest show. Open points for its plan: no date library without asking (check whether `Temporal` is available in Node 26); run the seed script without a new dependency if possible (Node 26 type stripping), otherwise ask before adding `tsx`. Persona descriptions on the login screen are US-1, not part 2.
- For US-3a part 2:
  - Use `getDb()`; DB tests reuse the existing `db` project setup (guard and `migrate deploy`) and must clean up after themselves the way `schema.db.test.ts` does, or reseed `theatre_test` from a fixed `now` (SPEC §5.9).
  - The database does not check that a ticket's seat is in its event's hall: the seed must guarantee it, and a seed test should assert it.
  - The seed relies on the delete rules: deleting past events removes their tickets (cascade); users, halls and seats are restrict.
- For US-1: the seed's filler user is a `customer` with `persona_key = filler`, and the operator has `persona_key = operator`. Persona cards and `POST /api/demo-login` accept only the keys `a`/`b`/`c` for customers (Decision log "Seed user keys").
- Plan-mode plans are saved in `plans/` (`plansDirectory`, 2026-12-02); restart running sessions to pick it up.
- `npm run e2e` with no specs does not start `webServer`, so it builds nothing until the first spec exists.
- `no-restricted-imports` for `src/agent/` does not catch dynamic `import()` or `require()`.
