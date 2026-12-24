import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POLL_IDLE_MS, POLL_INTERVAL_MS } from "./handoff-poller";
import {
  readOperatorResponse,
  type OperatorPoll,
  type OperatorResult,
  type QueueRow,
  type TicketView,
} from "./operator-panel-state";
import { createOperatorPoller } from "./operator-poller";

// US-17c (SPEC §5.6; Decision log "US-17c scope"; plan OP1-OP12): the
// panel's poller on the scheduler it shares with the chat, with fake timers,
// the faked clock, a fake visibility source and canned responses that go
// through the panel's real readOperatorResponse.

const MINUTE = 60 * 1000;
const T1 = "0193a6f0-0000-7000-8000-0000000000d1";
const T2 = "0193a6f0-0000-7000-8000-0000000000d2";
const QUEUE = "/api/operator/tickets";
const TICKET = `/api/operator/tickets/${T1}`;
const CREATED = "2027-01-13T11:50:00.000Z";

const row = (patch: Partial<QueueRow> = {}): QueueRow => ({
  id: T1,
  type: "handoff",
  status: "open",
  category: "other",
  subject: "Visitor asked for a person",
  customerName: "Emma Carter",
  operatorName: null,
  createdAt: CREATED,
  ...patch,
});

const view = (patch: Partial<TicketView["ticket"]> = {}): TicketView => ({
  ticket: {
    id: T1,
    type: "handoff",
    status: "open",
    category: "other",
    subject: "Visitor asked for a person",
    reason: "Visitor asked for a person",
    summaryEn: "Asks for a person.",
    originalText: "A person, please.",
    createdAt: CREATED,
    customerName: "Emma Carter",
    operatorName: null,
    resolvedAt: null,
    ...patch,
  },
  conversation: { status: "handed_off", messages: [] },
});

const ok = (body: unknown) => readOperatorResponse(200, body);
const status = (code: number) => readOperatorResponse(code, { error: "x" });
const networkError = () => readOperatorResponse(null, null);
const queueOk = (...tickets: QueueRow[]) =>
  ok({ tickets: tickets.length > 0 ? tickets : [row()] });

function fakeVisibility(visible = true) {
  const listeners = new Set<() => void>();
  return {
    visible,
    listeners,
    isVisible() {
      return this.visible;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: boolean) {
      this.visible = next;
      for (const listener of listeners) listener();
    },
  };
}

type Answer = OperatorResult | Promise<OperatorResult>;

function setup(
  options: {
    open?: string | null;
    queue?: () => Answer;
    ticket?: () => Answer;
    visible?: boolean;
  } = {},
) {
  const answers = {
    queue: options.queue ?? (() => queueOk()),
    ticket: options.ticket ?? (() => ok(view())),
  };
  const shown = {
    queue: [row()] as readonly QueueRow[],
    view: view() as TicketView | null,
  };
  let open = options.open === undefined ? T1 : options.open;
  const request = vi.fn(async (url: string) =>
    url === QUEUE ? answers.queue() : answers.ticket(),
  );
  // As the panel does: what a poll brought is what it shows next.
  const onResult = vi.fn((poll: OperatorPoll) => {
    shown.queue = poll.queue;
    if (poll.ticket.kind === "view") shown.view = poll.ticket.view;
    if (poll.ticket.kind === "not_found") {
      shown.view = null;
      open = null;
    }
  });
  const visibility = fakeVisibility(options.visible ?? true);
  const poller = createOperatorPoller({
    request,
    openTicketId: () => open,
    shown: () => shown,
    onResult,
    timers: {
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (handle) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    now: () => Date.now(),
    visibility,
  });
  const urls = () => request.mock.calls.map(([url]) => url);
  const polls = () => urls().filter((url) => url === QUEUE).length;
  return { poller, request, onResult, visibility, answers, urls, polls };
}

// A response that waits for `release`.
function held() {
  let release!: (result: OperatorResult) => void;
  const answer = new Promise<OperatorResult>((resolve) => {
    release = resolve;
  });
  return { answer, release };
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-13T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("operator poller: schedule (AC1, AC2)", () => {
  it("OP1: the first poll comes after one interval, then one every interval: the queue, then the ticket", async () => {
    const { poller, urls, onResult } = setup();
    poller.start();
    await advance(POLL_INTERVAL_MS - 1);
    expect(urls()).toEqual([]);
    await advance(1);
    expect(urls()).toEqual([QUEUE, TICKET]);
    expect(onResult).toHaveBeenCalledExactlyOnceWith({
      queue: [row()],
      ticket: { kind: "view", view: view() },
    });
    await advance(POLL_INTERVAL_MS);
    expect(urls()).toEqual([QUEUE, TICKET, QUEUE, TICKET]);
    poller.dispose();
  });

  it("OP1: with no open ticket only the queue is polled", async () => {
    const { poller, urls, onResult } = setup({ open: null });
    poller.start();
    await advance(2 * POLL_INTERVAL_MS);
    expect(urls()).toEqual([QUEUE, QUEUE]);
    expect(onResult).toHaveBeenLastCalledWith({
      queue: [row()],
      ticket: { kind: "none" },
    });
    poller.dispose();
  });

  it("OP2: a hidden tab is not polled; visible again it polls at once and keeps the interval", async () => {
    const { poller, polls, visibility } = setup();
    poller.start();
    await advance(POLL_INTERVAL_MS);
    expect(polls()).toBe(1);
    visibility.set(false);
    await advance(5 * POLL_INTERVAL_MS);
    expect(polls()).toBe(1);
    visibility.set(true);
    await advance(0);
    expect(polls()).toBe(2);
    await advance(POLL_INTERVAL_MS);
    expect(polls()).toBe(3);
    poller.dispose();
  });

  it("OP3: 10 minutes without changes stop polling", async () => {
    const { poller, polls } = setup();
    poller.start();
    await advance(POLL_IDLE_MS - POLL_INTERVAL_MS);
    const before = polls();
    expect(before).toBeGreaterThan(100);
    await advance(3 * POLL_INTERVAL_MS);
    const stopped = polls();
    expect(stopped).toBeGreaterThan(before);
    await advance(5 * MINUTE);
    expect(polls()).toBe(stopped);
    poller.dispose();
  });

  it.each([
    ["the queue", { queue: () => queueOk(row({ id: T2 }), row()) }],
    ["the open ticket", { ticket: () => ok(view({ operatorName: "Sam" })) }],
  ])(
    "OP3: a change in %s at 9 minutes moves the stop to 19 minutes",
    async (_name, change) => {
      const { poller, polls, answers } = setup();
      poller.start();
      await advance(9 * MINUTE);
      Object.assign(answers, change);
      await advance(9 * MINUTE);
      const at18 = polls();
      await advance(POLL_INTERVAL_MS);
      expect(polls()).toBe(at18 + 1);
      await advance(MINUTE + 3 * POLL_INTERVAL_MS);
      const stopped = polls();
      await advance(5 * MINUTE);
      expect(polls()).toBe(stopped);
      poller.dispose();
    },
  );

  it("OP4: after the idle stop the tab becoming visible polls at once", async () => {
    const { poller, polls, visibility } = setup();
    poller.start();
    await advance(POLL_IDLE_MS + 3 * POLL_INTERVAL_MS);
    const stopped = polls();
    expect(stopped).toBeGreaterThan(0);
    await advance(MINUTE);
    expect(polls()).toBe(stopped);
    visibility.set(false);
    visibility.set(true);
    await advance(0);
    expect(polls()).toBe(stopped + 1);
    await advance(9 * MINUTE);
    const later = polls();
    await advance(POLL_INTERVAL_MS);
    expect(polls()).toBe(later + 1);
    poller.dispose();
  });

  it("OP4: after the idle stop an operator action resumes polling one interval after it ends", async () => {
    const { poller, polls } = setup();
    poller.start();
    await advance(POLL_IDLE_MS + 3 * POLL_INTERVAL_MS);
    const stopped = polls();
    expect(stopped).toBeGreaterThan(0);
    const end = poller.beginAction();
    await advance(1000);
    end();
    await advance(POLL_INTERVAL_MS - 1);
    expect(polls()).toBe(stopped);
    await advance(1);
    expect(polls()).toBe(stopped + 1);
    // A new window: still polling 9 minutes later.
    await advance(9 * MINUTE);
    const later = polls();
    await advance(POLL_INTERVAL_MS);
    expect(polls()).toBe(later + 1);
    poller.dispose();
  });

  it("OP5: a slow poll is never overlapped", async () => {
    const slow = held();
    const { poller, polls, answers, onResult } = setup({
      queue: () => slow.answer,
    });
    poller.start();
    await advance(5 * POLL_INTERVAL_MS);
    expect(polls()).toBe(1);
    answers.queue = () => queueOk();
    slow.release(queueOk());
    await advance(0);
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(polls()).toBe(1);
    await advance(POLL_INTERVAL_MS);
    expect(polls()).toBe(2);
    poller.dispose();
  });
});

describe("operator poller: dispose (AC2)", () => {
  it("OP6: dispose() stops the timers and the visibility listener", async () => {
    const { poller, polls, visibility } = setup();
    poller.start();
    await advance(POLL_INTERVAL_MS);
    expect(polls()).toBe(1);
    expect(visibility.listeners.size).toBe(1);
    poller.dispose();
    expect(visibility.listeners.size).toBe(0);
    await advance(5 * POLL_INTERVAL_MS);
    expect(polls()).toBe(1);
  });

  it("OP6: a poll in flight at dispose() asks for nothing more and has no result", async () => {
    const slow = held();
    const { poller, urls, onResult } = setup({ queue: () => slow.answer });
    poller.start();
    await advance(POLL_INTERVAL_MS);
    expect(urls()).toEqual([QUEUE]);
    poller.dispose();
    slow.release(queueOk());
    await advance(2 * POLL_INTERVAL_MS);
    expect(urls()).toEqual([QUEUE]);
    expect(onResult).not.toHaveBeenCalled();
  });

  it("OP6: an action that ends after dispose() does not start polling", async () => {
    const { poller, polls } = setup();
    poller.start();
    await advance(POLL_INTERVAL_MS);
    expect(polls()).toBe(1);
    const end = poller.beginAction();
    poller.dispose();
    end();
    await advance(3 * POLL_INTERVAL_MS);
    expect(polls()).toBe(1);
  });
});

describe("operator poller: operator actions win (AC4)", () => {
  it("OP7: an action that starts during the queue request drops the poll, and the ticket is not requested", async () => {
    const slow = held();
    const { poller, urls, answers, onResult } = setup({
      queue: () => slow.answer,
    });
    poller.start();
    await advance(POLL_INTERVAL_MS);
    expect(urls()).toEqual([QUEUE]);
    const end = poller.beginAction();
    slow.release(queueOk());
    await advance(0);
    answers.queue = () => queueOk();
    end();
    await advance(0);
    expect(urls()).toEqual([QUEUE]);
    expect(onResult).not.toHaveBeenCalled();
    await advance(POLL_INTERVAL_MS);
    expect(onResult).toHaveBeenCalledTimes(1);
    poller.dispose();
  });

  it("OP7: an action that starts during the ticket request drops the whole poll, the queue included", async () => {
    const slow = held();
    const { poller, urls, answers, onResult } = setup({
      ticket: () => slow.answer,
    });
    poller.start();
    await advance(POLL_INTERVAL_MS);
    expect(urls()).toEqual([QUEUE, TICKET]);
    const end = poller.beginAction();
    slow.release(ok(view()));
    await advance(0);
    expect(onResult).not.toHaveBeenCalled();
    answers.ticket = () => ok(view());
    end();
    await advance(POLL_INTERVAL_MS);
    expect(onResult).toHaveBeenCalledTimes(1);
    poller.dispose();
  });

  it("OP7: an action that starts and ends within a poll drops it; the next poll comes one interval later", async () => {
    const slow = held();
    const { poller, polls, answers, onResult } = setup({
      ticket: () => slow.answer,
    });
    poller.start();
    await advance(POLL_INTERVAL_MS);
    expect(polls()).toBe(1);
    poller.beginAction()();
    await advance(1000);
    answers.ticket = () => ok(view());
    slow.release(ok(view({ subject: "Old" })));
    await advance(0);
    expect(onResult).not.toHaveBeenCalled();
    await advance(POLL_INTERVAL_MS - 1);
    expect(polls()).toBe(1);
    await advance(1);
    expect(polls()).toBe(2);
    expect(onResult).toHaveBeenCalledExactlyOnceWith({
      queue: [row()],
      ticket: { kind: "view", view: view() },
    });
    poller.dispose();
  });

  it("OP7: a dropped 401 or 404 changes nothing: polling goes on", async () => {
    for (const code of [401, 404]) {
      const slow = held();
      const { poller, polls, answers, onResult } = setup({
        ticket: () => slow.answer,
      });
      poller.start();
      await advance(POLL_INTERVAL_MS);
      poller.beginAction()();
      answers.ticket = () => ok(view());
      slow.release(status(code));
      await advance(POLL_INTERVAL_MS);
      expect(polls()).toBe(2);
      expect(onResult).toHaveBeenCalledTimes(1);
      poller.dispose();
    }
  });

  it("OP8: no poll starts while an action runs, also when the tab becomes visible", async () => {
    const { poller, polls, visibility } = setup();
    poller.start();
    const end = poller.beginAction();
    await advance(3 * POLL_INTERVAL_MS);
    visibility.set(false);
    visibility.set(true);
    await advance(POLL_INTERVAL_MS);
    expect(polls()).toBe(0);
    end();
    await advance(POLL_INTERVAL_MS - 1);
    expect(polls()).toBe(0);
    await advance(1);
    expect(polls()).toBe(1);
    poller.dispose();
  });

  it("OP8: with two overlapping actions polling waits for both", async () => {
    const { poller, polls } = setup();
    poller.start();
    const endFirst = poller.beginAction();
    const endSecond = poller.beginAction();
    endFirst();
    // Ending an action twice counts once.
    endFirst();
    await advance(3 * POLL_INTERVAL_MS);
    expect(polls()).toBe(0);
    endSecond();
    await advance(POLL_INTERVAL_MS);
    expect(polls()).toBe(1);
    poller.dispose();
  });
});

describe("operator poller: errors (AC1, AC10)", () => {
  it.each(["queue", "ticket"] as const)(
    "OP9: a 401 on the %s stops polling with no result; only an action resumes it",
    async (which) => {
      const { poller, polls, answers, onResult, visibility } = setup({
        [which]: () => status(401),
      });
      poller.start();
      await advance(5 * POLL_INTERVAL_MS);
      expect(polls()).toBe(1);
      expect(onResult).not.toHaveBeenCalled();
      visibility.set(false);
      visibility.set(true);
      await advance(POLL_INTERVAL_MS);
      expect(polls()).toBe(1);

      answers.queue = () => queueOk();
      answers.ticket = () => ok(view());
      poller.beginAction()();
      await advance(POLL_INTERVAL_MS);
      expect(polls()).toBe(2);
      expect(onResult).toHaveBeenCalledTimes(1);
      poller.dispose();
    },
  );

  it("OP10: a 404 for the ticket is reported with the queue; then only the queue is polled", async () => {
    const { poller, urls, onResult } = setup({ ticket: () => status(404) });
    poller.start();
    await advance(POLL_INTERVAL_MS);
    expect(onResult).toHaveBeenCalledExactlyOnceWith({
      queue: [row()],
      ticket: { kind: "not_found", id: T1 },
    });
    await advance(2 * POLL_INTERVAL_MS);
    expect(urls()).toEqual([QUEUE, TICKET, QUEUE, QUEUE]);
    poller.dispose();
  });

  it.each([
    ["a network error", networkError],
    ["a 500", () => status(500)],
    ["an unexpected 400", () => status(400)],
    ["an invalid body", () => ok({ tickets: [{ id: "x" }] })],
  ])(
    "OP11: %s on the queue has no result, asks for no ticket and keeps polling",
    async (_name, answer) => {
      const { poller, urls, onResult } = setup({ queue: answer });
      poller.start();
      await advance(3 * POLL_INTERVAL_MS);
      expect(urls()).toEqual([QUEUE, QUEUE, QUEUE]);
      expect(onResult).not.toHaveBeenCalled();
      poller.dispose();
    },
  );

  it.each([
    ["a network error", networkError],
    ["a 503", () => status(503)],
    ["an invalid body", () => ok({ ticket: null })],
  ])(
    "OP12: %s on the ticket still passes the queue on and keeps polling",
    async (_name, answer) => {
      const { poller, polls, onResult } = setup({ ticket: answer });
      poller.start();
      await advance(POLL_INTERVAL_MS);
      expect(onResult).toHaveBeenCalledExactlyOnceWith({
        queue: [row()],
        ticket: { kind: "failed" },
      });
      await advance(POLL_INTERVAL_MS);
      expect(polls()).toBe(2);
      poller.dispose();
    },
  );

  it.each([
    ["the queue", { queue: () => status(503) }],
    ["the ticket", { ticket: () => status(503) }],
  ])(
    "OP3: only errors on %s for 10 minutes stop polling (they count as idle)",
    async (_name, answers) => {
      const { poller, polls } = setup(answers);
      poller.start();
      await advance(POLL_IDLE_MS - POLL_INTERVAL_MS);
      const before = polls();
      expect(before).toBeGreaterThan(100);
      await advance(3 * POLL_INTERVAL_MS);
      const stopped = polls();
      await advance(5 * MINUTE);
      expect(polls()).toBe(stopped);
      poller.dispose();
    },
  );
});
