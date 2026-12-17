---
name: implement-story
description: Implementer workflow for one SPEC.md user story, from questions to a plan, red tests, implementation, commit, code and security review and approved fixes, stopping for review after each step. Takes the task prompt written by the tech-lead session.
argument-hint: "[US-N, then the tech-lead task prompt in the next message]"
disable-model-invocation: true
---

# Implement story

Task from the tech lead: $ARGUMENTS

If the task above is empty or only a story id, the prompt itself comes in the next message. Unless it is already here, don't read, search or change anything: say you are waiting for the prompt, and stop. Start at step 1 when it arrives.

Follow CLAUDE.md throughout (hard rules, commands, Conventional Commits, the uppercase-drive note for Vitest). Steps end with **STOP**: wait for my reply before the next step. Between steps I review your output with the tech-lead session; its decisions reach you through me.

**STOP rule:** stop before any change whose result I haven't approved. Name it, say why it's needed, and wait. A rule that explains why it's needed is not approval. Examples:

- a type stub or helper added in the red phase
- a test file other than the planned one
- a design change in green that the plan didn't describe
- an assertion removed or weakened
- an edit to `SPEC.md`, `PROGRESS.md` or another story's code

## Files

Plans and review reports live in `plans/` at the repo root (git-ignored). Create it if it is missing. `<branch>` is the current branch with `/` replaced by `-`:

- plan: `plans/<branch>_plan.md`
- reports: `plans/review-<branch>-code.md`, `plans/review-<branch>-security.md`
- from round 2 on, report names carry the round number: `-code-2.md`, `-security-2.md`, and so on. Never overwrite a report.

## 1. Understand

- If the current branch is `main`, run `git fetch origin main` and create `feat/us-<n>-<slug>` for the story from `origin/main`: the local `main` can lag behind merged PRs.
- Read the SPEC sections the task names, the story in §11.2 and its stage in §11.1, open questions (§13) and the Decision log (Appendix A). Read the existing code the story touches.
- List every ambiguity or conflict with SPEC.md, the task or existing code as questions. Don't decide them, and don't edit SPEC.md: the tech lead records decisions.
- **STOP.**

## 2. Plan

- Plan in plan mode. Plan mode saves its file in `plans/` under a generated name (`plansDirectory` in `.claude/settings.json`); that file is what the tech lead reviews. The plan contains:
  - Tests first: each unit, DB (`*.db.test.ts`) and e2e test, and which acceptance criterion or SPEC requirement it covers.
  - Then the implementation steps, by file.
  - Assumptions and product decisions, listed separately.
- **STOP** for the tech lead's review. Change the plan only as I approve.
- After approval, rename the plan-mode file to the plan file (`plans/<branch>_plan.md`) and add the approved decisions to it.

## 3. Red phase

- Create `.claude/stop-checks.off`.
- Write only the tests, plus the stubs the plan names, so each test fails on an assertion, not on a build or import error.
- Run them and show each failure and why it is the right one. Name any test that is already green.
- For each already-green test, name the specific wrong implementation step 4 will use to prove it can fail. "Remove the feature" isn't enough if the test can still pass that way (e.g. `null` == `null`).
- **STOP** for test review. From here on, don't change a test without asking.

## 4. Implement

- Small steps. After each: `npm run lint`, `npm run typecheck`, `npm test` (plus `npm run test:db` when there are DB tests).
- For each test that was green in step 3: show it fails against the deliberately wrong implementation, then revert.
- If the work needs a file, approach, helper, stub, test or removed assertion that isn't in the plan: **STOP** before writing it.
- Delete `.claude/stop-checks.off` before the final run.
- Compare the diff with the plan and name everything that isn't in it.

## 5. Evidence and commit

- Show the output of `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm test`; `npm run test:db` if there are DB tests; `npm run e2e -- <changed specs>` if the story has UI flows. Never run `test:db` and `e2e` at the same time.
- Commit (Conventional Commits). Running this skill is my request to commit here and in step 7. Don't push or open a PR.
- Add a `## Checks` section to the plan file: the commit hash, and the summary line of each check above (e.g. `Tests 303 passed (303)`, `102 passed`), copied from the output, run on exactly the tree of that commit. The tech lead trusts `test:db` and e2e from it instead of rerunning them.
- Go on to step 6 without stopping.

## 6. Review

- Run `git fetch origin main`, then write the diff outside the repo: `git diff origin/main...HEAD --output="$env:TEMP\review-<branch>.diff"`. Compare with `origin/main`, never the local `main`, which can lag behind merged PRs and pull their changes into the diff.
- Run `code-reviewer` and `security-reviewer` in parallel: one message, two Agent calls. Give each only the diff path, the base (`origin/main...HEAD`) and the story id. Don't explain the change.
- Save both reports verbatim to the report files and show them to me verbatim.
- Don't fix anything yet. You may add your own assessment of a finding, labelled as yours, with its basis: measured, docs-verified or reasoning.
- **STOP.** The tech lead and I decide which findings to fix.

## 7. Fix

- Fix only the findings I approve, one commit each. After each fix, run the tests it changes or that cover the changed code, then the step 5 checks once at the end, and replace the `## Checks` section with the new commit hash and summary lines.
- Run a second review round (step 6) only when I ask for it.
- List every acceptance criterion and plan item that no test covers, as a manual checklist for me.
- **STOP.** When I reply with the checks I did, write them into the plan file under `## Manual checks done`.
- Then tell me to run `/open-pr` with the plan file path (`plans/<branch>_plan.md`).
