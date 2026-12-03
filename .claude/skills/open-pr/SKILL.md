---
name: open-pr
description: "Open or update a pull request for the current branch: run the project's checks, commit, push the branch and create the PR with gh. Project-specific checks come from the project's CLAUDE.md. Never pushes to the default branch or merges."
argument-hint: "[issue number] [plan file path]"
disable-model-invocation: true
allowed-tools: Bash(git branch *) Bash(git status *) Bash(git fetch origin *) Bash(git log *) Bash(git diff *) Bash(git add *) Bash(git commit *) Bash(git push -u origin *) Bash(gh repo view *) Bash(gh issue view *) Bash(gh pr view *) Bash(gh pr create *) Bash(gh pr comment *) Bash(npm run *) Bash(npm test*) Bash(cd * && npm run *) Bash(cd * && npm test*) Read(~/.claude/plans/**) Read(plans/**)
---

# Open a pull request for the current branch

Arguments: $ARGUMENTS (may be empty). A bare number is an issue number; anything else is a plan file path. Both are optional, in any order.

## Current state

- Branch: !`git branch --show-current`
- Default branch: !`gh repo view --json defaultBranchRef -q .defaultBranchRef.name`
- Uncommitted: !`git status --short`
- Existing PR: !`gh pr view --json url,state || true`

Below, `<base>` is the default branch above. First run `git fetch origin <base>`. Then get the commits and changed files with `git log --oneline origin/<base>..HEAD` and `git diff --stat origin/<base>...HEAD`. Always compare with `origin/<base>`, never the local `<base>`: it can lag behind merged PRs and pull their changes into the diff.

Run the whole flow in one turn. Stop only on a failure or a question below; don't stop between steps for approval. Run every command with the Bash tool, never PowerShell: `allowed-tools` lists Bash commands only.

## 0. Project rules

Read the project's `CLAUDE.md`, including its `## PR checks` section if there is one. That section is the project's contract for this skill: which checks to run and when, the directory to run them from, marker files that block a PR, branch naming, and extra PR body sections. Where it disagrees with the defaults below, it wins. Also follow its commit conventions.

## 1. Guard

Stop and tell me if:
- the branch is `<base>` or empty (detached HEAD): ask me to create a branch (use the project's branch naming if it has one);
- a blocking marker named in `## PR checks` exists;
- there is nothing to ship (no uncommitted changes and no commits ahead of `origin/<base>`).

## 2. Issue

If an issue number was given, run `gh issue view <number>` and compare it with the changes. If they don't address the issue, stop and say what is missing.

## 3. Plan file

If a plan file path was given, read it and take its decisions, deviations and known limits for What and Notes. If it disagrees with the diff (something planned is missing, or the diff does something the plan rules out), stop and say where: the plan section and the file. Manual checks listed under `## Manual checks done` in the plan go to `## Verification`, each marked "manual, by me"; `## Notes` lists only the manual checks not done. Without a plan file path, don't search for one.

## 4. Checks

Run the checks from `## PR checks`, each as a separate Bash call, including the conditional ones whose conditions the changes meet. Without that section, run whichever of these `package.json` scripts exist: `lint`, `typecheck`, `format:check`, `test`. Never run a check that calls a paid API.

Before running an npm check, look up its script in `package.json`. If `package.json` or the script does not exist yet (e.g. before the project is scaffolded), don't run it: list it in `## Verification` as "not available (no `<script>` script)" and continue. If none of the checks is available and the changes touch code (not only docs, skills or config), stop and tell me instead.

On any failure of a check that ran: show the output and stop. Nothing is committed or pushed.

## 5. Commit

If there are uncommitted changes: stage the files by name (never `git add -A` or `.`). If a file looks unrelated to the change, or is a secret or local file, stop and ask. Commit with a message in the project's commit convention.

## 6. Push

`git push -u origin <current branch>`, naming the branch explicitly. Never push `<base>`, never `--force`.

## 7. Pull request

If a PR already exists, the push has updated it. Read it with `gh pr view <number> --comments`, then add a comment with `gh pr comment <number> --body-file -`: the commits not yet covered by the description or an earlier comment, what they change, and the checks with their results (same rules as Verification below). Then list the parts of the PR description that are now out of date; don't edit the description. Report the PR URL and stop.

Otherwise run `gh pr create --base <base>`:
- Title: a summary of the branch in the project's commit convention (the commit subject if there is one commit).
- Body sections, plus any extra sections `## PR checks` asks for:
  - `## What`: what changed and why, by area.
  - `## Verification`: the checks run in this session, each with its result and test counts, plus the manual checks from the plan file, each marked "manual, by me". Don't claim any behaviour the checks didn't exercise. If the changes touch only docs, skills or config that no check reads, say so in one line: the checks pass but don't verify the change.
  - `## Notes`: what the change doesn't cover, manual checks still to do, and follow-ups. Omit if none.
- Add `Closes #<number>` if an issue was given.
- No attribution line or trailer (no "Generated with Claude Code", no `Co-Authored-By`).

Never merge. Report the PR URL.
