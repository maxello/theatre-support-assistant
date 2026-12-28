// Constants of the eval runner (SPEC §10.2; US-19a; Decision log "US-19a
// plan review").

// The fixed clock of every run: a Wednesday noon in London (GMT). "8 January"
// without a year must become the next year, "this weekend" is unambiguous,
// and personas A and B have different shows.
export const EVAL_NOW = new Date("2027-12-08T12:00:00Z");
// User turn n of a case runs at EVAL_NOW + (n - 1) steps: above the turn
// deadline, so the stored history keeps its order.
export const TURN_STEP_MS = 5 * 60 * 1000;
// Keeps a case inside the 1 hour conversation expiry.
export const MAX_TURNS = 10;

// The judge (US-19b1): the agent's model, and now also its effort (Decision log
// "Reply reasoning: effort `medium`"); a setting of its own all the same.
export const JUDGE_EFFORT = "medium" as const;
// Adaptive thinking shares this cap.
export const JUDGE_MAX_TOKENS = 4096;
// One judge request. The SDK's timeout ends when the response starts, so a
// stalled stream would hang the run.
export const JUDGE_TIMEOUT_MS = 60_000;

export const DEFAULT_MAX_COST_USD = 0.5;
// This many cases in a row ending in an error stop the run.
export const MAX_ERRORS_IN_A_ROW = 3;

export const EVALS_ENV_FILE = ".env.evals";
export const EVALS_DATABASE_NAME = "theatre_evals";
// Git-ignored; a chosen report is added with `git add -f`.
export const REPORTS_DIR = "evals/reports";
