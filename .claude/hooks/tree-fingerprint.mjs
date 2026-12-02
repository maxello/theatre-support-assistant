// Shared helpers for turn-baseline.mjs (UserPromptSubmit) and stop-checks.mjs
// (Stop). No stdin, no side effects on import.
// treeFingerprint() hashes HEAD, the staged diff, the unstaged diff and the
// content of every untracked, non-ignored file, so it changes whenever the
// working tree changes, including a second edit to an already-modified file.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// Canonical on-disk spelling: fixes d:\ vs D:\ and backslash/slash differences.
export const canonical = (p) => {
  try {
    return realpathSync.native(p);
  } catch {
    return null;
  }
};

const safeId = (sessionId) =>
  String(sessionId).replace(/[^\w-]/g, "_") || "default";

// Same naming scheme as the loop-guard file (claude-stop-checks-<session>.json).
export const baselineFile = (sessionId) =>
  path.join(os.tmpdir(), `claude-stop-baseline-${safeId(sessionId)}.json`);

const git = (root, args, input) => {
  const result = spawnSync("git", args, {
    cwd: root,
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error("git failed");
  return result.stdout;
};

// Returns a hex digest, or null if git fails (no repo, buffer overflow, ...).
export const treeFingerprint = (root) => {
  try {
    const hash = createHash("sha256");
    const part = (label, data) => hash.update(`\0${label}\0`).update(data);

    // An unborn branch has no HEAD; a commit during the turn counts as a change.
    const head = spawnSync("git", ["rev-parse", "--verify", "-q", "HEAD"], {
      cwd: root,
    });
    if (head.error) throw head.error;
    part("head", head.stdout);

    const diff = ["diff", "--binary", "--no-ext-diff", "--no-color"];
    part("staged", git(root, [...diff, "--cached"]));
    part("unstaged", git(root, diff));

    const untracked = git(root, [
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
    ]);
    part("untracked", untracked);
    const names = untracked.toString("utf8").split("\0").filter(Boolean);
    if (names.length > 0) {
      part(
        "untracked-content",
        git(root, ["hash-object", "--stdin-paths"], `${names.join("\n")}\n`),
      );
    }
    return hash.digest("hex");
  } catch {
    return null;
  }
};
