// The operator panel's polling (SPEC §5.6; Decision log "US-17c scope"): the
// queue, then the open ticket, on the scheduler shared with the chat. No
// React; the request, timers, clock and visibility are injected.
//
// - Operator actions win: beginAction() drops a poll in flight, whatever it
//   returns; no poll starts while an action runs; when the last one ends,
//   polling resumes (after any stop) with a poll one interval later.
// - A 401 stops polling with no result. A failed queue request has no
//   result and asks for no ticket; a failed ticket request passes the queue
//   on. Errors keep polling going.

import { QueueResponse, TicketViewResponse } from "@/server/operator-schema";
import {
  pollChanged,
  type OperatorPoll,
  type OperatorResult,
  type ShownData,
} from "./operator-panel-state";
import {
  createPollScheduler,
  POLL_INTERVAL_MS,
  type PollEnvironment,
  type PollOutcome,
} from "./poll-scheduler";

export const QUEUE_URL = "/api/operator/tickets";
export const ticketUrl = (id: string) =>
  `${QUEUE_URL}/${encodeURIComponent(id)}`;

export interface OperatorPollerDeps extends PollEnvironment {
  // GET a URL of the operator API, classified.
  request: (url: string) => Promise<OperatorResult>;
  // The ticket to poll beside the queue, or null (none, or not found).
  openTicketId: () => string | null;
  // What the panel shows now, to tell a change.
  shown: () => ShownData;
  onResult: (poll: OperatorPoll) => void;
}

export interface OperatorPoller {
  // Starts polling: the first poll comes one interval later.
  start(): void;
  // An operator action begins; call the returned function when it ends.
  beginAction(): () => void;
  dispose(): void;
}

function readTicket(
  id: string,
  result: OperatorResult,
): OperatorPoll["ticket"] {
  if (result.kind === "not_found") return { kind: "not_found", id };
  const parsed =
    result.kind === "ok" ? TicketViewResponse.safeParse(result.body) : null;
  return parsed?.success
    ? { kind: "view", view: parsed.data }
    : { kind: "failed" };
}

export function createOperatorPoller(deps: OperatorPollerDeps): OperatorPoller {
  let running = 0;

  async function poll(isCurrent: () => boolean): Promise<PollOutcome> {
    const queue = await deps.request(QUEUE_URL);
    if (!isCurrent()) return "stale";
    if (queue.kind === "unauthorized") return "stop";
    const parsed =
      queue.kind === "ok" ? QueueResponse.safeParse(queue.body) : null;
    if (!parsed?.success) return "error";

    const id = deps.openTicketId();
    let ticket: OperatorPoll["ticket"] = { kind: "none" };
    if (id !== null) {
      const result = await deps.request(ticketUrl(id));
      if (!isCurrent()) return "stale";
      if (result.kind === "unauthorized") return "stop";
      ticket = readTicket(id, result);
    }
    const polled = { queue: parsed.data.tickets, ticket };
    const changed = pollChanged(deps.shown(), polled);
    deps.onResult(polled);
    return changed ? "changed" : "unchanged";
  }

  const scheduler = createPollScheduler({
    timers: deps.timers,
    now: deps.now,
    visibility: deps.visibility,
    poll,
    ready: () => running === 0,
    staleMs: POLL_INTERVAL_MS,
  });
  const start = () => scheduler.start({ immediate: false });

  return {
    start,
    beginAction() {
      running += 1;
      // A new generation: the response of a poll in flight is dropped.
      start();
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        running -= 1;
        if (running === 0) start();
      };
    },
    dispose: scheduler.dispose,
  };
}
