# Progress

Status of the work against `SPEC.md`. Updated by the tech-lead session after each accepted story.

**Current stage:** 1. Base, API, auth, demo login (not started)
**Next task:** project scaffold (chore), then US-3a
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
- [ ] Project scaffold: Next.js (App Router), TypeScript, ESLint, Prettier, Vitest, Playwright, Prisma, `.editorconfig`; npm scripts `lint`, `typecheck`, `format:check`, `test`, `test:db`, `e2e`; fill in the Commands section of `CLAUDE.md`. The Stop hook starts checking once `typecheck` and `test` scripts exist.
- [x] GitHub repository.
- [ ] Neon project with branch `test` (before US-3a).
- [ ] Vercel project (before US-3b).
- [ ] Anthropic Console workspaces `demo` and `evals` with spend limits (before stage 2).
- [x] Open questions needed in stage 1 (SPEC §13): #3, #10, #15 resolved 2026-12-02 (Decision log).
- [ ] `e2e` skill, adapted from the job-tracker project after the scaffold (before US-3a/US-1).

## Notes for the next session
- SPEC, CLAUDE.md and the user stories are in place. No code yet.
