// Polling for operator replies (SPEC §5.6; Decision log "US-16b details"
// (8)-(10); plan answers 5, 8, 9, R3). No React; fetch, timers, clock and
// visibility are injected, so the unit tests run with fake timers.
//
// - One poll at a time: the next one is scheduled when the last one ends,
//   every POLL_INTERVAL_MS, and only while the tab is visible.
// - It stops on status `bot` (after passing that result on, with its
//   messages), on 401 or 404 (silently; the next send runs the persona
//   check), and after POLL_IDLE_MS without a change. A change is a new
//   operator message or a new status or ticket id. A network error, a 5xx or
//   an invalid body keeps it going and counts toward the idle time.
// - The tab becoming visible again resumes it after the idle stop, and a
//   send (nudge) resumes it after any stop; both restart the idle window.
// - The cursor is the last operator message received (or the initial one).

import {
  PollResponse,
  type PollResponse as PollResult,
} from "@/server/conversation-messages-schema";

export const POLL_INTERVAL_MS = 4000;
export const POLL_IDLE_MS = 10 * 60 * 1000;

export interface PollVisibility {
  isVisible(): boolean;
  // Calls `listener` on every visibility change; returns the unsubscribe.
  subscribe(listener: () => void): () => void;
}

export interface PollTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface HandoffPollerDeps {
  fetch: typeof fetch;
  // The conversation to poll; null = nothing to poll.
  conversationId: () => string | null;
  // The last operator message the chat shows, or null.
  cursor: () => string | null;
  onResult: (result: PollResult) => void;
  timers: PollTimers;
  now: () => number;
  visibility: PollVisibility;
  intervalMs?: number;
  idleMs?: number;
}

export interface HandoffPoller {
  start(options: { immediate: boolean }): void;
  // A send: resume polling and restart the idle window.
  nudge(): void;
  dispose(): void;
}

type Outcome = "result" | "final" | "error";

export function createHandoffPoller(deps: HandoffPollerDeps): HandoffPoller {
  const intervalMs = deps.intervalMs ?? POLL_INTERVAL_MS;
  const idleMs = deps.idleMs ?? POLL_IDLE_MS;

  let active = false;
  // Why it stopped: only an idle stop resumes on visibility.
  let stopped: "idle" | "final" | null = null;
  let disposed = false;
  let inFlight = false;
  let timer: unknown = null;
  let lastChange = 0;
  let lastKey: string | null = null;
  let lastSeen: string | null = null;
  let unsubscribe: (() => void) | null = null;

  const clear = () => {
    if (timer !== null) deps.timers.clearTimeout(timer);
    timer = null;
  };

  const schedule = (ms: number) => {
    clear();
    if (!active || disposed || inFlight || !deps.visibility.isVisible()) {
      return;
    }
    timer = deps.timers.setTimeout(() => {
      timer = null;
      void tick();
    }, ms);
  };

  const stop = (reason: "idle" | "final") => {
    active = false;
    stopped = reason;
    clear();
  };

  // Active again with a new idle window.
  const resume = () => {
    active = true;
    stopped = null;
    lastChange = deps.now();
  };

  async function pollOnce(id: string): Promise<Outcome> {
    const cursor = lastSeen ?? deps.cursor();
    const url =
      `/api/conversations/${encodeURIComponent(id)}/messages` +
      (cursor ? `?after=${encodeURIComponent(cursor)}` : "");
    let response: Response;
    try {
      response = await deps.fetch(url, { cache: "no-store" });
    } catch {
      return "error";
    }
    if (response.status === 401 || response.status === 404) return "final";
    if (!response.ok) return "error";
    let result: PollResult;
    try {
      const parsed = PollResponse.safeParse(await response.json());
      if (!parsed.success) return "error";
      result = parsed.data;
    } catch {
      return "error";
    }
    if (disposed) return "final";

    const key = `${result.status}|${result.handoffTicketId ?? ""}`;
    if (result.messages.length > 0 || (lastKey !== null && key !== lastKey)) {
      lastChange = deps.now();
    }
    lastKey = key;
    const last = result.messages.at(-1);
    if (last) lastSeen = last.id;
    deps.onResult(result);
    return result.status === "bot" ? "final" : "result";
  }

  async function tick(): Promise<void> {
    if (!active || disposed || inFlight || !deps.visibility.isVisible()) {
      return;
    }
    const id = deps.conversationId();
    if (id === null) return;
    inFlight = true;
    let outcome: Outcome;
    try {
      outcome = await pollOnce(id);
    } finally {
      inFlight = false;
    }
    if (disposed || !active) return;
    if (outcome === "final") {
      stop("final");
      return;
    }
    if (deps.now() - lastChange >= idleMs) {
      stop("idle");
      return;
    }
    schedule(intervalMs);
  }

  const onVisibility = () => {
    if (disposed) return;
    if (!deps.visibility.isVisible()) {
      clear();
      return;
    }
    if (!active && stopped !== "idle") return;
    resume();
    schedule(0);
  };

  const subscribe = () => {
    if (!unsubscribe) unsubscribe = deps.visibility.subscribe(onVisibility);
  };

  return {
    start({ immediate }) {
      if (disposed) return;
      subscribe();
      // Already polling: a second start changes nothing.
      if (active && (timer !== null || inFlight)) return;
      resume();
      schedule(immediate ? 0 : intervalMs);
    },
    nudge() {
      if (disposed) return;
      subscribe();
      resume();
      // A poll in flight is the nudge's poll; the next follows as usual.
      if (!inFlight) schedule(0);
    },
    dispose() {
      disposed = true;
      active = false;
      clear();
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}
