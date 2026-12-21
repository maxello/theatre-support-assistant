import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PollResponse } from "@/server/conversation-messages-schema";
import {
  createHandoffPoller,
  POLL_IDLE_MS,
  POLL_INTERVAL_MS,
  type HandoffPollerDeps,
} from "./handoff-poller";

// US-16b AC7 (SPEC §5.6; Decision log "US-16b details" (8)-(10); plan
// HP1-HP9, answers 5, 8, 9, R3): the poller with fake timers, the faked
// clock, a fake visibility source and a fetch mock.

const CONV = "0193a6f0-0000-7000-8000-0000000000c1";
const TICKET = "0193a6f0-0000-7000-8000-0000000000d1";
const OP1 = "0193a6f0-0000-7000-8000-0000000000e1";
const OP2 = "0193a6f0-0000-7000-8000-0000000000e2";
const MINUTE = 60 * 1000;

const result = (patch: Partial<PollResponse> = {}): PollResponse => ({
  status: "handed_off",
  handoffTicketId: TICKET,
  messages: [],
  ...patch,
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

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

function setup(
  options: {
    respond?: (n: number) => Response | Promise<Response>;
    cursor?: string | null;
    conversationId?: string | null;
    visible?: boolean;
  } = {},
) {
  const respond = options.respond ?? (() => json(200, result()));
  let calls = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async () => respond(calls++));
  const onResult = vi.fn<HandoffPollerDeps["onResult"]>();
  const visibility = fakeVisibility(options.visible ?? true);
  const conversationId =
    options.conversationId === undefined ? CONV : options.conversationId;
  const poller = createHandoffPoller({
    fetch,
    conversationId: () => conversationId,
    cursor: () => options.cursor ?? null,
    onResult,
    timers: {
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (handle) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    now: () => Date.now(),
    visibility,
  });
  const url = (n: number) => {
    expect(fetch.mock.calls.length).toBeGreaterThan(n);
    return String(fetch.mock.calls[n][0]);
  };
  return { poller, fetch, onResult, visibility, url };
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-13T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("handoff poller: interval and start (HP1)", () => {
  it("HP1: the constants are ~4 s and 10 minutes", () => {
    expect(POLL_INTERVAL_MS).toBe(4000);
    expect(POLL_IDLE_MS).toBe(10 * MINUTE);
  });

  it("HP1: start({ immediate: true }) polls at once, then every 4000 ms", async () => {
    const { poller, fetch, url } = setup();
    poller.start({ immediate: true });
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(url(0)).toBe(`/api/conversations/${CONV}/messages`);

    await advance(3999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    await advance(4000);
    expect(fetch).toHaveBeenCalledTimes(3);
    poller.dispose();
  });

  it("HP1: start({ immediate: false }) waits one interval first", async () => {
    const { poller, fetch } = setup();
    poller.start({ immediate: false });
    await advance(3999);
    expect(fetch).not.toHaveBeenCalled();
    await advance(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    poller.dispose();
  });

  it("HP1: a second start does not double the polls", async () => {
    const { poller, fetch } = setup();
    poller.start({ immediate: true });
    poller.start({ immediate: true });
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    await advance(4000);
    expect(fetch).toHaveBeenCalledTimes(2);
    poller.dispose();
  });

  it("HP1: without a conversation id nothing is polled", async () => {
    const { poller, fetch } = setup({ conversationId: null });
    poller.start({ immediate: true });
    await advance(3 * POLL_INTERVAL_MS);
    expect(fetch).not.toHaveBeenCalled();
    poller.dispose();
  });

  it("HP1: each poll asks for no-store and passes the result on", async () => {
    const { poller, fetch, onResult } = setup();
    poller.start({ immediate: true });
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1]).toMatchObject({ cache: "no-store" });
    expect(onResult).toHaveBeenCalledWith(result());
    poller.dispose();
  });
});

describe("handoff poller: visibility (HP2)", () => {
  it("HP2: a hidden tab is not polled; visible again it polls at once and keeps the interval", async () => {
    const { poller, fetch, visibility } = setup();
    poller.start({ immediate: true });
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(1);

    visibility.set(false);
    await advance(5 * POLL_INTERVAL_MS);
    expect(fetch).toHaveBeenCalledTimes(1);

    visibility.set(true);
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    await advance(POLL_INTERVAL_MS);
    expect(fetch).toHaveBeenCalledTimes(3);
    poller.dispose();
  });

  it("HP2: started while hidden, it waits for the tab to become visible", async () => {
    const { poller, fetch, visibility } = setup({ visible: false });
    poller.start({ immediate: true });
    await advance(3 * POLL_INTERVAL_MS);
    expect(fetch).not.toHaveBeenCalled();
    visibility.set(true);
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    poller.dispose();
  });

  it("HP2: becoming visible after the 10-minute stop resumes with a new window", async () => {
    const { poller, fetch, visibility } = setup();
    poller.start({ immediate: true });
    await advance(POLL_IDLE_MS + 2 * POLL_INTERVAL_MS);
    const stopped = fetch.mock.calls.length;
    await advance(MINUTE);
    expect(fetch).toHaveBeenCalledTimes(stopped);

    visibility.set(false);
    visibility.set(true);
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(stopped + 1);
    // The window restarted: still polling 9 minutes later.
    await advance(9 * MINUTE);
    const later = fetch.mock.calls.length;
    await advance(POLL_INTERVAL_MS);
    expect(fetch.mock.calls.length).toBe(later + 1);
    poller.dispose();
  });
});

describe("handoff poller: 10 minutes without changes (HP3, HP4)", () => {
  it("HP3: unchanged responses for 10 minutes stop polling", async () => {
    const { poller, fetch } = setup();
    poller.start({ immediate: true });
    await advance(10 * MINUTE - 2 * POLL_INTERVAL_MS);
    const before = fetch.mock.calls.length;
    await advance(POLL_INTERVAL_MS);
    // Still polling just before the 10 minutes.
    expect(fetch.mock.calls.length).toBe(before + 1);

    await advance(3 * POLL_INTERVAL_MS);
    const stopped = fetch.mock.calls.length;
    await advance(5 * MINUTE);
    expect(fetch).toHaveBeenCalledTimes(stopped);
    poller.dispose();
  });

  it.each([
    ["a new operator message", { messages: [{ id: OP1, text: "Hello" }] }],
    ["a status change", { status: "closed" as const }],
    ["a ticket id change", { handoffTicketId: null }],
  ])(
    "HP3: %s at 9 minutes moves the stop to 19 minutes",
    async (_name, change) => {
      const changeAt = Date.now() + 9 * MINUTE;
      // From 9 minutes on: a new message arrives once; a new status or
      // ticket id stays the same in every later poll.
      let sent = false;
      const { poller, fetch } = setup({
        respond: () => {
          if (Date.now() < changeAt) return json(200, result());
          if ("messages" in change) {
            if (sent) return json(200, result());
            sent = true;
          }
          return json(200, result(change));
        },
      });
      poller.start({ immediate: true });
      await advance(18 * MINUTE);
      const at18 = fetch.mock.calls.length;
      await advance(POLL_INTERVAL_MS);
      expect(fetch.mock.calls.length).toBe(at18 + 1);

      await advance(MINUTE + 2 * POLL_INTERVAL_MS);
      const stopped = fetch.mock.calls.length;
      await advance(5 * MINUTE);
      expect(fetch).toHaveBeenCalledTimes(stopped);
      poller.dispose();
    },
  );

  it("HP4: after the 10-minute stop, nudge() (a send) polls at once and restarts the window", async () => {
    const { poller, fetch } = setup();
    poller.start({ immediate: true });
    await advance(POLL_IDLE_MS + 2 * POLL_INTERVAL_MS);
    const stopped = fetch.mock.calls.length;
    await advance(MINUTE);
    expect(fetch).toHaveBeenCalledTimes(stopped);

    poller.nudge();
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(stopped + 1);
    await advance(9 * MINUTE);
    const later = fetch.mock.calls.length;
    await advance(POLL_INTERVAL_MS);
    expect(fetch.mock.calls.length).toBe(later + 1);
    poller.dispose();
  });

  it("HP4: nudge() before start polls at once", async () => {
    const { poller, fetch } = setup();
    poller.nudge();
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    poller.dispose();
  });
});

describe("handoff poller: stops (HP5)", () => {
  it.each([401, 404])(
    "HP5: a %i stops polling silently, without a result",
    async (status) => {
      const { poller, fetch, onResult } = setup({
        respond: () => json(status, { error: "x" }),
      });
      poller.start({ immediate: true });
      await advance(0);
      expect(fetch).toHaveBeenCalledTimes(1);
      await advance(5 * POLL_INTERVAL_MS);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(onResult).not.toHaveBeenCalled();
      poller.dispose();
    },
  );

  it("HP5: status bot is passed on with the messages of the same response, then polling stops (R3)", async () => {
    const back = result({
      status: "bot",
      handoffTicketId: null,
      messages: [{ id: OP1, text: "Sorted, thank you." }],
    });
    const { poller, fetch, onResult } = setup({
      respond: () => json(200, back),
    });
    poller.start({ immediate: true });
    await advance(0);
    expect(onResult).toHaveBeenCalledExactlyOnceWith(back);
    await advance(5 * POLL_INTERVAL_MS);
    expect(fetch).toHaveBeenCalledTimes(1);
    poller.dispose();
  });

  it("HP5: after a 401 stop, nudge() polls again (the next send)", async () => {
    let first = true;
    const { poller, fetch } = setup({
      respond: () => {
        if (first) {
          first = false;
          return json(401, { error: "x" });
        }
        return json(200, result());
      },
    });
    poller.start({ immediate: true });
    await advance(POLL_INTERVAL_MS);
    expect(fetch).toHaveBeenCalledTimes(1);
    poller.nudge();
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    poller.dispose();
  });
});

describe("handoff poller: errors keep it going (HP6)", () => {
  it.each([
    ["a 500", () => json(500, { error: "x" })],
    ["a network error", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["an invalid body", () => json(200, { status: "maybe" })],
    ["a body that is not JSON", () => new Response("<html>", { status: 200 })],
  ])(
    "HP6: %s keeps polling at the same interval, with no result",
    async (_name, respond) => {
      const { poller, fetch, onResult } = setup({ respond });
      poller.start({ immediate: true });
      await advance(0);
      expect(fetch).toHaveBeenCalledTimes(1);
      await advance(POLL_INTERVAL_MS);
      expect(fetch).toHaveBeenCalledTimes(2);
      await advance(POLL_INTERVAL_MS);
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(onResult).not.toHaveBeenCalled();
      poller.dispose();
    },
  );

  it("HP6: only errors for 10 minutes stop it (they count toward the window)", async () => {
    const { poller, fetch } = setup({
      respond: () => json(503, { error: "x" }),
    });
    poller.start({ immediate: true });
    await advance(10 * MINUTE - 2 * POLL_INTERVAL_MS);
    const before = fetch.mock.calls.length;
    await advance(POLL_INTERVAL_MS);
    expect(fetch.mock.calls.length).toBe(before + 1);

    await advance(3 * POLL_INTERVAL_MS);
    const stopped = fetch.mock.calls.length;
    await advance(5 * MINUTE);
    expect(fetch).toHaveBeenCalledTimes(stopped);
    poller.dispose();
  });
});

describe("handoff poller: cursor and overlap (HP7, HP8)", () => {
  it("HP7: the first poll has no after without a cursor; the next one uses the last id received", async () => {
    let n = 0;
    const { poller, url } = setup({
      respond: () =>
        json(
          200,
          n++ === 0
            ? result({
                messages: [
                  { id: OP1, text: "One" },
                  { id: OP2, text: "Two" },
                ],
              })
            : result(),
        ),
    });
    poller.start({ immediate: true });
    await advance(0);
    expect(url(0)).toBe(`/api/conversations/${CONV}/messages`);
    await advance(POLL_INTERVAL_MS);
    expect(url(1)).toBe(`/api/conversations/${CONV}/messages?after=${OP2}`);
    // A poll with no messages keeps the cursor.
    await advance(POLL_INTERVAL_MS);
    expect(url(2)).toBe(`/api/conversations/${CONV}/messages?after=${OP2}`);
    poller.dispose();
  });

  it("HP7: the initial cursor is used for the first poll", async () => {
    const { poller, url } = setup({ cursor: OP1 });
    poller.start({ immediate: true });
    await advance(0);
    expect(url(0)).toBe(`/api/conversations/${CONV}/messages?after=${OP1}`);
    poller.dispose();
  });

  it("HP8: a slow poll is never overlapped; ticks and nudges during it wait", async () => {
    let release!: (response: Response) => void;
    let n = 0;
    const { poller, fetch, onResult } = setup({
      respond: () =>
        n++ === 0
          ? new Promise<Response>((resolve) => {
              release = resolve;
            })
          : json(200, result()),
    });
    poller.start({ immediate: true });
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    await advance(3 * POLL_INTERVAL_MS);
    poller.nudge();
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(1);

    release(json(200, result({ messages: [{ id: OP1, text: "Hello" }] })));
    await advance(0);
    expect(onResult).toHaveBeenCalledTimes(1);
    await advance(POLL_INTERVAL_MS);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String(fetch.mock.calls[1][0])).toContain(`after=${OP1}`);
    poller.dispose();
  });
});

describe("handoff poller: dispose (HP9)", () => {
  it("HP9: dispose() stops the timers and the visibility listener", async () => {
    const { poller, fetch, visibility } = setup();
    poller.start({ immediate: true });
    await advance(0);
    expect(visibility.listeners.size).toBe(1);
    poller.dispose();
    expect(visibility.listeners.size).toBe(0);
    await advance(5 * POLL_INTERVAL_MS);
    visibility.set(true);
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

// Code review finding 1: the cursor belongs to the conversation being
// polled.
describe("handoff poller: cursor per conversation (review 1)", () => {
  it("HP10: a poll of conversation B after A never sends A's cursor", async () => {
    const B = "0193a6f0-0000-7000-8000-0000000000c2";
    let current = CONV;
    let n = 0;
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      json(
        200,
        n++ === 0 ? result({ messages: [{ id: OP1, text: "One" }] }) : result(),
      ),
    );
    const poller = createHandoffPoller({
      fetch,
      conversationId: () => current,
      cursor: () => null,
      onResult: () => {},
      timers: {
        setTimeout: (callback, ms) => setTimeout(callback, ms),
        clearTimeout: (handle) =>
          clearTimeout(handle as ReturnType<typeof setTimeout>),
      },
      now: () => Date.now(),
      visibility: fakeVisibility(),
    });
    poller.start({ immediate: true });
    await advance(0);
    await advance(POLL_INTERVAL_MS);
    expect(String(fetch.mock.calls[1][0])).toBe(
      `/api/conversations/${CONV}/messages?after=${OP1}`,
    );

    current = B;
    await advance(POLL_INTERVAL_MS);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(String(fetch.mock.calls[2][0])).toBe(
      `/api/conversations/${B}/messages`,
    );
    poller.dispose();
  });
});

// Code review finding 2: a response of a poll started before a new handoff
// (start()) is dropped, and a poll of the new generation follows at once.
describe("handoff poller: generations (review 2)", () => {
  it("HP11: a stale bot after start() for a new handoff is dropped; the next poll runs at once and is applied", async () => {
    let release!: (response: Response) => void;
    let n = 0;
    const fresh = result({ messages: [{ id: OP1, text: "Hello" }] });
    const { poller, fetch, onResult } = setup({
      respond: () =>
        n++ === 0
          ? new Promise<Response>((resolve) => {
              release = resolve;
            })
          : json(200, fresh),
    });
    poller.start({ immediate: true });
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(1);

    // A new handoff while the first poll is in flight.
    poller.start({ immediate: true });
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(1);

    release(json(200, result({ status: "bot", handoffTicketId: null })));
    await advance(0);
    expect(onResult).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: "bot" }),
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(onResult).toHaveBeenCalledExactlyOnceWith(fresh);

    // Still polling at the interval.
    await advance(POLL_INTERVAL_MS);
    expect(fetch).toHaveBeenCalledTimes(3);
    poller.dispose();
  });
});

// Code review finding 1, the late-result guard: a response for a
// conversation the chat has left is dropped.
describe("handoff poller: a late result for another conversation (review 1)", () => {
  it("HP12: a late result for A after the chat moved to B is dropped; the next poll is for B at once, without A's cursor", async () => {
    const B = "0193a6f0-0000-7000-8000-0000000000c2";
    let current = CONV;
    let release!: (response: Response) => void;
    let n = 0;
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      n++ === 0
        ? new Promise<Response>((resolve) => {
            release = resolve;
          })
        : json(200, result()),
    );
    const onResult = vi.fn<HandoffPollerDeps["onResult"]>();
    const poller = createHandoffPoller({
      fetch,
      conversationId: () => current,
      cursor: () => null,
      onResult,
      timers: {
        setTimeout: (callback, ms) => setTimeout(callback, ms),
        clearTimeout: (handle) =>
          clearTimeout(handle as ReturnType<typeof setTimeout>),
      },
      now: () => Date.now(),
      visibility: fakeVisibility(),
    });
    poller.start({ immediate: true });
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][0])).toContain(CONV);

    current = B;
    release(json(200, result({ messages: [{ id: OP1, text: "For A" }] })));
    await advance(0);
    expect(onResult).not.toHaveBeenCalledWith(
      expect.objectContaining({ messages: [{ id: OP1, text: "For A" }] }),
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String(fetch.mock.calls[1][0])).toBe(
      `/api/conversations/${B}/messages`,
    );
    expect(onResult).toHaveBeenCalledExactlyOnceWith(result());
    poller.dispose();
  });
});

// Tech lead follow-up to review 1 and 2: a stale response is dropped
// whatever its status.
describe("handoff poller: a stale 404 (review follow-up)", () => {
  it("HP13: a 404 for A in flight after the chat moved to B and start() ran keeps polling, and the next poll is for B", async () => {
    const B = "0193a6f0-0000-7000-8000-0000000000c2";
    let current: string | null = CONV;
    let release!: (response: Response) => void;
    let n = 0;
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      n++ === 0
        ? new Promise<Response>((resolve) => {
            release = resolve;
          })
        : json(200, result()),
    );
    const onResult = vi.fn<HandoffPollerDeps["onResult"]>();
    const poller = createHandoffPoller({
      fetch,
      conversationId: () => current,
      cursor: () => null,
      onResult,
      timers: {
        setTimeout: (callback, ms) => setTimeout(callback, ms),
        clearTimeout: (handle) =>
          clearTimeout(handle as ReturnType<typeof setTimeout>),
      },
      now: () => Date.now(),
      visibility: fakeVisibility(),
    });
    poller.start({ immediate: true });
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(1);

    // A expired: the chat moved to B, and B was handed off.
    current = B;
    poller.start({ immediate: true });
    release(json(404, { error: "Not found" }));
    await advance(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String(fetch.mock.calls[1][0])).toBe(
      `/api/conversations/${B}/messages`,
    );
    expect(onResult).toHaveBeenCalledExactlyOnceWith(result());
    await advance(POLL_INTERVAL_MS);
    expect(fetch).toHaveBeenCalledTimes(3);
    poller.dispose();
  });
});
