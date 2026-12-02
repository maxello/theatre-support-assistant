# Progress

Status of the work against `SPEC.md`. Updated by the tech-lead session after each accepted story.

**Current stage:** 1. Base, API, auth, demo login (scaffold done)
**Next task:** US-3a
**Stage 1 order:** scaffold → `e2e` skill → US-3a → US-1 → US-2 → US-3b

## Stories

| Story | Title | Stage | Status | Done on |
|---|---|---|---|---|
| US-3a | Always-fresh demo data: schema and seed | 1 | todo | |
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
- [ ] Database `theatre_test` on the Neon `test` branch (before US-3a; the test guard requires it).
- [ ] Vercel project (before US-3b). Vercel supports Node 26.x (checked 2026-12-02).
- [ ] Anthropic Console workspaces `demo` and `evals` with spend limits (before stage 2).
- [x] Open questions needed in stage 1 (SPEC §13): #3, #10, #15 resolved 2026-12-02 (Decision log).
- [x] Stop hook scoped to changes made in the current turn (PR #6, 2026-12-02). Restart running sessions so they pick up the new `UserPromptSubmit` hook.
- [x] CLAUDE.md hygiene after the scaffold: pinned versions, Prisma 7 config, Stop hook behaviour.
- [x] `e2e` skill, adapted from the job-tracker project. Its Environment section is completed in US-3a (test env loader and guard).

## Notes for the next session
- Scaffold is merged: Next 16.4.6 (pinned exactly: the 16.5.0 SWC binary is blocked by Windows Smart App Control on the dev machine; upgrade later as a separate chore), Node 26, TypeScript 5.9, ESLint 10, Vitest 5 (projects `unit` and `db`), Playwright 1.65, Prisma 7.10.1 (pinned), Zod 4.
- For US-3a:
  - npm 11 does not run Prisma's install scripts (not in `allowScripts`), so `prisma generate` never runs on its own. Decide where the client is generated (a script such as `postinstall`, or `allowScripts`) and how that works on Vercel; `typecheck` will depend on the generated client.
  - `prisma.config.ts` reads `process.env.DATABASE_URL` (optional), so commands that don't connect work without it. `DATABASE_URL` is the Neon direct (non-pooler) URL for the CLI; the pooled runtime URL and the driver adapter are part of US-3a.
  - `npm audit` reports 3 high findings in `effect` through `@prisma/config`. Check whether they reach the runtime client once it exists; downgrading to Prisma 6 is not an option.
- `npm run e2e` with no specs does not start `webServer`, so it builds nothing until the first spec exists.
- `no-restricted-imports` for `src/agent/` does not catch dynamic `import()` or `require()`.
