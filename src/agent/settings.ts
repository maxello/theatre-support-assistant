// Agent settings (SPEC §5.4, §8.3; Decision log "Model settings"). Starting
// values, tuned with evals (§13 #8). The demo limits of the HTTP layer are
// not here (§5.2).

// Model and request.
export const MODEL_ID = "claude-haiku-5-5";
// What a caller of the core may ask for; the chat uses EFFORT (US-19c).
export const EFFORTS = ["low", "medium"] as const;
export type Effort = (typeof EFFORTS)[number];
// Decision log "Reply reasoning: effort `medium`".
export const EFFORT = "medium" as const;
// Adaptive thinking is on by default on Haiku 5.5 and shares this cap.
export const MAX_TOKENS = 4096;

// Limits that are always on in the core (§8.2, §8.3).
export const MAX_ITERATIONS = 6;
export const TOOL_TIMEOUT_MS = 10_000;
// Well below the Vercel Hobby function limit (300 s, §5.7): a killed
// function would save nothing and leave the stream without `done`.
export const TURN_DEADLINE_MS = 120_000;
// After a turn-ending tool call (handoff_to_human) times out, how long the
// core still waits for its real outcome (US-16a).
export const HANDOFF_SETTLE_MS = 5_000;

// Anthropic client: one request may not outlive the turn deadline.
export const ANTHROPIC_TIMEOUT_MS = 45_000;
export const ANTHROPIC_MAX_RETRIES = 1;

// Show times are London local times (§3.5).
export const THEATRE_TIME_ZONE = "Europe/London";
