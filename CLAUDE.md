# CLAUDE.md

Portfolio project: an AI support assistant for a fictional chamber theatre, with an operator panel.

## Source of truth
- `SPEC.md` is the single source of truth for scope, architecture and decisions. Read the relevant sections before working on a stage.
- Changing a decision: first add a dated row to SPEC Appendix A (Decision log), then update the affected SPEC sections, then the code.
- Never add anything listed in SPEC §2 "Out of scope" (booking, payments, seat holds, multilingual UI/content, theme switcher, WebSocket/SSE).
- If the SPEC does not answer a question, ask. Do not decide silently. Open questions are in SPEC §13.
- `PROGRESS.md` tracks story status. It is updated by the tech-lead session (`/tech-lead`), not by the implementer.

## Stack
- Next.js App Router (never Pages Router) + TypeScript, deployed on Vercel Hobby (serverless).
- Neon Postgres + pgvector. Zod at every boundary. Anthropic TypeScript SDK; demo model Claude Haiku 5.5.
- Scripts (seed, reindex, evals) in TypeScript. No Python.
- Prisma 7 for schema, migrations and DB access. The CLI's connection URL (direct, `DATABASE_URL_UNPOOLED`) lives in `prisma.config.ts`, not in `schema.prisma`. The runtime client is `getDb()` in `src/db/client.ts` (Neon adapter, pooled `DATABASE_URL`); nothing else creates a `PrismaClient`. `postinstall` runs `prisma generate` (output `src/generated/`, git-ignored).
- ESLint (`eslint-config-next`) and Prettier. Vitest (unit, DB tests) and Playwright (e2e); see SPEC §5.9. Line endings are LF (`.gitattributes`).
- Pinned versions; change them only in a dedicated `chore:` task:
  - `next` and `eslint-config-next` exactly `16.4.6`: the 16.5.0 SWC binary is blocked by Windows Smart App Control on the dev machine.
  - `prisma` and `@prisma/client` exactly `7.10.1`: npm's `latest` tag for `prisma` is an 8.0 release candidate.
  - `typescript` `^5`: typescript-eslint (via `eslint-config-next`) does not support 6+.
  - `tailwindcss` and `@tailwindcss/postcss` exactly `4.3.5`: Tailwind's engine (`@tailwindcss/oxide`) is a native binary; check that a new version loads under Windows Smart App Control before upgrading.
- Everything in the repo is in English: code, comments, docs, UI copy, commit messages.

## Hard rules
- `src/agent/` (agent core) must not import `next/*` or the HTTP limits layer. Demo limits live only in the HTTP layer.
- No "disable limits for tests" flags or bypass headers. Evals and tests call `runAgent` directly.
- The user id always comes from the server session, never from tool parameters, the model or the client.
- Customer APIs read only `sess_customer`; operator APIs read only `sess_operator`.
- Not found, never forbidden: someone else's resource gets the same 404 (API) or "not found" (tool) as a missing one.
- The agent never computes dates, sums or availability. Code does. Live data comes only from tools, never from RAG.
- Cards, seat maps and citations are rendered from tool or database data, never from model text.
- Validate tool inputs and outputs with Zod.
- Application logs never contain user message text.
- API keys stay server-side. The browser never calls the model.
- Escape all user text. No `dangerouslySetInnerHTML`. Markdown is rendered without raw HTML.
- No fixed calendar dates in seed data, the knowledge base or docs. Use offsets from `now`, with an injectable clock.
- Prisma migrations are append-only: change `prisma/schema.prisma` and create a new migration; never edit files in `prisma/migrations/` (a hook enforces this). If Prisma reports drift or asks to reset a database, stop and ask.
- Tests never call the real Claude API: they use the stub model. The app must refuse the stub in production.
- Evals run only manually (`npm run evals`). Never add them to CI, hooks or schedules, and never run them (or anything else that calls the paid API) without asking first.
- `proxy.ts` (Next.js 16, formerly middleware) may do optimistic redirects and set security headers (the CSP nonce, SPEC §8.4) only. It is never the security check. Auth, role and limit checks run in route handlers and server code.
- One module is the only source of the current session and `userId`. Do not read session cookies anywhere else.

## Next.js conventions
- Server Components by default; `"use client"` only for state, effects or browser APIs.
- `src/app` holds routes and layouts only. Logic lives in `src/agent`, `src/server`, `src/db` and `src/ui` (SPEC §5.8).
- `redirect()` and `notFound()` throw: keep them outside try/catch.
- Users see generic error messages only. Real errors go to server logs (without message text).
- Files: kebab-case; React components: PascalCase.

## Safety rules
- Never read or edit `.env` files: they hold secrets (`.env.example` is fine).
- Never run destructive database commands (dropping or resetting a database or Neon branch, mass deletes outside the seed and cleanup code) without asking.
- Before installing any new package, stop and ask: name the package, why it's needed, and a no-dependency alternative. Install only after an explicit "yes".
- If unsure about a library API (Next.js, Anthropic SDK, Zod, Prisma), check the docs for the installed version (see `package.json`) before writing code. Don't guess.

## Workflow
- Work one SPEC stage (§11.1) at a time, one user story (§11.2) per task. Start each story in plan mode.
- In a plan, list the assumptions and product decisions you made separately, so they can be confirmed.
- TDD (SPEC §5.9): write the tests first and run them red with `.claude/stop-checks.off` present; stop for test review; then delete the marker and implement until everything passes.
- Stories run through the `/implement-story` skill (the user starts it with the tech lead's task prompt): steps with stops, plan and review reports in `plans/`, review by the `code-reviewer` and `security-reviewer` agents. Review findings are fixed only after the user and the tech lead decide.
- A stage is done when its "Demo after the stage" works and the relevant SPEC §12 criteria hold.
- Keep diffs small: one task, one change, no unrelated refactors.
- Any change beyond what was asked or planned (an extra file, helper, test, removed assertion, a different approach): name it and wait before writing it.
- Don't change existing tests to make them pass. If a test looks wrong, stop and ask.
- Tooling follows the stages: don't add CI, workflows or tools before the stage that needs them. Propose them instead.
- A claim that something works, is covered or is not a defect needs a run, a reproduction or a docs/source check. Otherwise label it as reasoning and offer the check.
- In code review, report only what affects correctness, security or SPEC requirements. Verify library, browser or database behaviour before reporting it, or label it unverified.
- Commits: Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, `test:`, `refactor:`). No `Co-Authored-By` trailers. Commit only when asked.

## PR checks
Contract for the `/open-pr` skill. The skill is in `.claude/skills/open-pr/`; only the user starts it by typing `/open-pr`. Never push or open a PR any other way. Pushes to `main` are blocked; every change goes through a PR.
- Branches: `feat/us-<n>-<slug>` for stories, `fix/…`, `docs/…` or `chore/…` otherwise.
- Blocking marker: `.claude/stop-checks.off` must not exist.
- Always: `npm run lint`, `npm run typecheck`, `npm run format:check`, and `cd D:/Projects/theatre-support-assistant && npm test` (uppercase drive for Vitest).
- If the changes touch `prisma/`, `src/db/`, `src/server/` or `*.db.test.ts`: `cd D:/Projects/theatre-support-assistant && npm run test:db`.
- If the changes touch `src/app/`, `src/ui/` or `e2e/`: `npm run e2e`. Never together with `test:db`.
- Never: `npm run evals`, `npm run reindex` (paid APIs).
- Extra PR body sections:
  - `## Story`: the story id with a link to SPEC §11.2, and its acceptance criteria as a checklist. Tick only the criteria a check above verified; mark the others "manual" or leave them unticked.
  - `## Decisions`: new rows in the SPEC Decision log, if any.

## Commands
Node 26 (`engines.node: 26.x`). A task is done only when lint, typecheck, format check and tests pass.
- `npm run dev`: dev server (local only; e2e never uses it).
- `npm run build` / `npm start`: production build and server.
- `npm run lint`: ESLint (includes the `src/agent/` import boundary).
- `npm run typecheck`: `next typegen && tsc --noEmit` (typegen creates the `LayoutProps`/`PageProps` route types).
- `npm run format` / `npm run format:check`: Prettier write / check (`*.md` is not formatted).
- `npm test`: Vitest unit tests (project `unit`; excludes `*.db.test.ts` and `e2e/`).
- `npm run test:db`: Vitest DB tests (project `db`, `**/*.db.test.ts`, files run serially).
- `npm run e2e`: Playwright, Chromium, 6 workers, tests in parallel (`e2e/limits.spec.ts` runs alone, under Playwright's exclusive lock); builds and starts the app on port 3100. On a slow network: `npm run e2e -- --workers=1`.
- `npm run db:migrate`: `prisma migrate dev` against the Neon `dev` branch (`.env`); creates and applies a new migration after a schema change (`-- --name <change>`).
- `npm run db:migrate:deploy`: `prisma migrate deploy` (applies pending migrations only; deploy-style).
- `npm run test:db` loads `.env.test`, refuses any database but `theatre_test`, and runs `migrate deploy` on it before the tests (`src/db/test-env.ts`, `src/db/test-global-setup.ts`).
- `npm run seed`: runs `scripts/seed.ts` (tsx) against the database in `.env` (Neon `dev`); `-- --now <ISO>` overrides the clock. Deterministic and idempotent for a given `now`.
- `npm run reindex`: runs `scripts/reindex.ts` against the database in `.env`: chunks `kb/*.md`, diffs them against the active FAQ index version by id and `content_hash`, builds a new version, runs the retrieval check of `kb/retrieval-checks.json` and switches and prunes only if it passes; with no changes it writes nothing and only runs the check. A failed check exits 1 and leaves the active index unchanged (US-13). `vercel-build` and the `db`/e2e global setups run it. With `FAQ_BACKEND=hybrid` (needs `OPENAI_API_KEY`; a paid API, ask first) it also writes `openai/text-embedding-3-large` vectors for changed, added and uncovered chunks, and the check ranks with strict hybrid search; a missing key or a provider failure exits 1 and leaves the active index unchanged. `fts` or unset embeds nothing; the test setups force `fts` (US-14c).
- `npm run reindex -- --embedder=ollama`: the same, plus `ollama/mxbai-embed-large` vectors for changed, added and uncovered chunks, and the check ranks with strict hybrid search. Dev only (Neon `dev`), needs a local Ollama with `mxbai-embed-large`; only `ollama` is accepted, any other value or flag exits 1 (US-14b). The flag wins over `FAQ_BACKEND`. Builds and test setups pass no flag.
- `npm run retrieval:compare [-- --embedder=ollama|openai --calibrate]`: runs `scripts/compare-retrieval.ts` against the active index of the database in `.env` with the local Ollama embedder (default) or OpenAI (`--embedder=openai`, needs `OPENAI_API_KEY`; a paid API, ask first): FTS / vector-only / hybrid recall@4, MRR and off-domain refusals on `kb/retrieval-comparison.json`; `--calibrate` adds the threshold sweep and the calibrated threshold. A finished comparison also writes a Markdown and a JSON report to `evals/reports/` (git-ignored; ids and numbers only), also when `--calibrate` finds no valid threshold (exit 1); a run that cannot compare writes none (US-19c). Needs the selected model's vectors for every active chunk (exit 1 otherwise). Manual only: never in CI, builds, hooks or schedules (US-14b).
- `npm run evals [-- --max-cost <usd> --category a,b --ids x,y --effort low|medium]`: runs `evals/run.ts`, the eval cases against the real model on the database `theatre_evals` (`.env.evals`; a paid API, the user starts it in their own terminal). It asks for a typed `yes`, then migrates, cleans, seeds and reindexes that database and writes a Markdown and a JSON report to `evals/reports/` (git-ignored). `--effort` sets the agent's effort only, never the judge's; without it the run uses `EFFORT` from `src/agent/settings.ts`; the confirmation, both reports and their file names state it (US-19c). Exit 0 only when every case ran and passed. `-- --calibrate-judge [--max-cost <usd>]` checks the model judge instead, on the labelled replies of `evals/calibration-set.ts`: also paid and with a typed `yes`, but without the agent and the database, so it refuses `--category`, `--ids` and `--effort`; it writes `*_calibration` reports and exits 0 only when the judge agrees with every label (US-19b1). Manual only: never in CI, builds, hooks or schedules (US-19a).
- The Stop hook runs `typecheck` and `npm test` at the end of a turn in which this session changed the working tree (skipped while `.claude/stop-checks.off` exists). Another session's uncommitted work is part of the same tree, so it can fail these checks too: if a failure is not in your files, report it instead of fixing it.
- Never run `npm run test:db` and `npm run e2e` at the same time: both use the Neon `test` branch.
- The project path starts with a lowercase drive (`d:\`). If Vitest reports "no tests" in every file, run it from the uppercase path (`D:\Projects\theatre-support-assistant`).
