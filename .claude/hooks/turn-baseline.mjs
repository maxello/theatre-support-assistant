// UserPromptSubmit hook: stores a fingerprint of the working tree (see
// tree-fingerprint.mjs) at the start of every turn, per session, so the Stop
// hook (stop-checks.mjs) can skip its checks when this turn changed nothing.
// Needed because two sessions share one working tree: a turn that edited
// nothing must not be blocked by the other session's unfinished work.
// Never blocks a prompt and prints nothing (stdout would be added to the
// prompt's context): on any error it exits 0 and removes the old baseline, so
// the Stop hook falls back to checking whenever the tree is dirty.
// Known limits (also in stop-checks.mjs):
// - if another session changes the tree during this session's turn, this turn
//   is still checked;
// - if this session changes any file in its turn, the checks run over the whole
//   tree, so another session's unfinished work can still block this turn.

import { rmSync, writeFileSync } from "node:fs";
import {
  baselineFile,
  canonical,
  treeFingerprint,
} from "./tree-fingerprint.mjs";

let file = null;
try {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const { session_id: sessionId = "", cwd } = JSON.parse(input);
  file = baselineFile(sessionId);

  const root = canonical(process.env.CLAUDE_PROJECT_DIR || cwd || "");
  const fingerprint = root ? treeFingerprint(root) : null;
  if (fingerprint) {
    writeFileSync(file, JSON.stringify({ fingerprint }));
  } else {
    rmSync(file, { force: true });
  }
} catch {
  try {
    if (file) rmSync(file, { force: true });
  } catch {
    // Nothing else to do: the Stop hook treats an unreadable baseline as none.
  }
}
process.exit(0);
