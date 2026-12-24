// The scheduling of polling, shared by the chat (handoff-poller.ts) and the
// operator panel (operator-poller.ts): SPEC §5.6; Decision log "US-17c
// scope" (8). It knows no URL and no response shape. No React; timers,
// clock and visibility are injected, so the unit tests run with fake timers.
//
// - One poll at a time: the next one is scheduled when the last one ends,
//   every POLL_INTERVAL_MS, and only while the tab is visible.
// - It stops on the outcome `stop`, and after POLL_IDLE_MS without a
//   `changed` one: errors count toward the idle time.
// - The tab becoming visible again resumes it after the idle stop; start()
//   and nudge() resume it after any stop. All restart the idle window.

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

export interface PollEnvironment {
  timers: PollTimers;
  now: () => number;
  visibility: PollVisibility;
}

// `stale`: the response was dropped. `stop`: stop polling until start() or
// nudge().
export type PollOutcome = "changed" | "unchanged" | "error" | "stop" | "stale";

export interface PollSchedulerDeps extends PollEnvironment {
  // One poll. `isCurrent` turns false when start() begins a new generation
  // or on dispose(): the poll then drops its response and returns `stale`.
  poll: (isCurrent: () => boolean) => Promise<PollOutcome>;
  // False: nothing to poll now. The tick does nothing and schedules nothing;
  // start() or nudge() goes on.
  ready: () => boolean;
  // The wait after a stale poll.
  staleMs?: number;
  intervalMs?: number;
  idleMs?: number;
}

export interface PollScheduler {
  // Starts, or starts again, with a new generation and a new idle window.
  start(options: { immediate: boolean }): void;
  // Resumes at once with a new idle window, in the same generation: a poll
  // in flight stays valid.
  nudge(): void;
  dispose(): void;
}

// The browser's timers, clock and Page Visibility API.
export const browserPolling: PollEnvironment = {
  timers: {
    setTimeout: (callback, ms) => window.setTimeout(callback, ms),
    clearTimeout: (handle) => window.clearTimeout(handle as number),
  },
  now: () => Date.now(),
  visibility: {
    isVisible: () => document.visibilityState === "visible",
    subscribe(listener) {
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
  },
};

export function createPollScheduler(deps: PollSchedulerDeps): PollScheduler {
  const intervalMs = deps.intervalMs ?? POLL_INTERVAL_MS;
  const idleMs = deps.idleMs ?? POLL_IDLE_MS;
  const staleMs = deps.staleMs ?? 0;

  let active = false;
  // Only an idle stop resumes on visibility.
  let stoppedIdle = false;
  let disposed = false;
  let inFlight = false;
  let timer: unknown = null;
  let lastChange = 0;
  let generation = 0;
  let unsubscribe: (() => void) | null = null;

  const clear = () => {
    if (timer !== null) deps.timers.clearTimeout(timer);
    timer = null;
  };

  const canPoll = () =>
    active && !disposed && !inFlight && deps.visibility.isVisible();

  const schedule = (ms: number) => {
    clear();
    if (!canPoll()) return;
    timer = deps.timers.setTimeout(() => {
      timer = null;
      void tick();
    }, ms);
  };

  const stop = (idle: boolean) => {
    active = false;
    stoppedIdle = idle;
    clear();
  };

  // Active again with a new idle window.
  const resume = () => {
    active = true;
    stoppedIdle = false;
    lastChange = deps.now();
  };

  async function tick(): Promise<void> {
    if (!canPoll() || !deps.ready()) return;
    const polledIn = generation;
    inFlight = true;
    let outcome: PollOutcome;
    try {
      outcome = await deps.poll(() => !disposed && polledIn === generation);
    } finally {
      inFlight = false;
    }
    if (disposed || !active) return;
    if (outcome === "stale") {
      schedule(staleMs);
      return;
    }
    if (outcome === "stop") {
      stop(false);
      return;
    }
    if (outcome === "changed") lastChange = deps.now();
    if (deps.now() - lastChange >= idleMs) {
      stop(true);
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
    if (!active && !stoppedIdle) return;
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
      generation += 1;
      resume();
      // A poll in flight belongs to the old generation: it is dropped when
      // it ends and the next follows after `staleMs`. Otherwise (re)schedule,
      // so a second start never doubles the polls.
      if (!inFlight) schedule(immediate ? 0 : intervalMs);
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
