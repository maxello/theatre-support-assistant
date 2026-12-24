// Polling for operator replies (SPEC §5.6; Decision log "US-16b details"
// (8)-(10); plan answers 5, 8, 9, R3): the chat's part. When to poll is the
// shared poll-scheduler.ts; here are the URL, the cursor and what a response
// means. No React; fetch, timers, clock and visibility are injected.
//
// - It stops on status `bot` (after passing that result on, with its
//   messages) and on 401 or 404 (silently; the next send runs the persona
//   check). A network error, a 5xx or an invalid body keeps it going.
// - A change is a new operator message or a new status or ticket id.
// - A new handoff (start) drops the response in flight, so a `bot` read
//   before it never stops polling (review 2). A send (nudge) does not change
//   the status, so it keeps that response.
// - The cursor is the last operator message received (or the chat's), for
//   the conversation being polled only.

import {
  PollResponse,
  type PollResponse as PollResult,
} from "@/server/conversation-messages-schema";
import {
  createPollScheduler,
  type PollEnvironment,
  type PollOutcome,
} from "./poll-scheduler";

export { POLL_IDLE_MS, POLL_INTERVAL_MS } from "./poll-scheduler";

export interface HandoffPollerDeps extends PollEnvironment {
  fetch: typeof fetch;
  // The conversation to poll; null = nothing to poll.
  conversationId: () => string | null;
  // The last operator message the chat shows, or null.
  cursor: () => string | null;
  onResult: (result: PollResult) => void;
  intervalMs?: number;
  idleMs?: number;
}

export interface HandoffPoller {
  start(options: { immediate: boolean }): void;
  // A send: resume polling and restart the idle window.
  nudge(): void;
  dispose(): void;
}

export function createHandoffPoller(deps: HandoffPollerDeps): HandoffPoller {
  let lastKey: string | null = null;
  // The last operator message received, for the conversation it came from.
  let lastSeen: string | null = null;
  let polledFor: string | null = null;

  async function poll(isCurrent: () => boolean): Promise<PollOutcome> {
    const id = deps.conversationId();
    if (id === null) return "stale";
    // A cursor never crosses conversations (review 1).
    if (id !== polledFor) {
      polledFor = id;
      lastSeen = null;
      lastKey = null;
    }
    const cursor = lastSeen ?? deps.cursor();
    const url =
      `/api/conversations/${encodeURIComponent(id)}/messages` +
      (cursor ? `?after=${encodeURIComponent(cursor)}` : "");
    // Also stale when the chat moved to another conversation, or none after
    // a 404, while it was in flight (review 1). A stale response is dropped
    // whatever its status, so a 404 of a conversation the chat has left
    // never stops polling.
    const stale = () => !isCurrent() || deps.conversationId() !== id;
    let response: Response;
    try {
      response = await deps.fetch(url, { cache: "no-store" });
    } catch {
      return stale() ? "stale" : "error";
    }
    if (stale()) return "stale";
    if (response.status === 401 || response.status === 404) return "stop";
    if (!response.ok) return "error";
    let result: PollResult;
    try {
      const parsed = PollResponse.safeParse(await response.json());
      if (!parsed.success) return "error";
      result = parsed.data;
    } catch {
      return "error";
    }
    // Reading the body is another wait: check again.
    if (stale()) return "stale";

    const key = `${result.status}|${result.handoffTicketId ?? ""}`;
    const changed =
      result.messages.length > 0 || (lastKey !== null && key !== lastKey);
    lastKey = key;
    const last = result.messages.at(-1);
    if (last) lastSeen = last.id;
    deps.onResult(result);
    if (result.status === "bot") return "stop";
    return changed ? "changed" : "unchanged";
  }

  return createPollScheduler({
    ...deps,
    poll,
    ready: () => deps.conversationId() !== null,
  });
}
