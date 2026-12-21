import { describe, expect, it, vi } from "vitest";
import type {
  AgentEvent,
  CardEvent,
  EventCardData,
  StoredCitation,
} from "@/agent/events";
import { DEFAULT_LIMITS } from "@/server/limits/config";
import { noticeText, type LimitKind } from "@/server/limits/notice";
import {
  announcementFor,
  CHAT_ERROR,
  createChatController,
  handoffGroup,
  isFailed,
  isReplying,
  lastOperatorId,
  showsChips,
  WAITING_MESSAGE,
  type ChatDeps,
  type ChatInitial,
  type ChatMe,
} from "./chat-controller";

// US-5c: the chat's turn logic (SPEC §3.4, §5.5, §6.3, §9.1; Decision log
// "Chat page behaviour", "Chat live regions"; plan U1-U16). fetch and
// /api/me are injected; responses are real Response objects over streams.

const CONV = "0193a6f0-0000-7000-8000-0000000000c1";
const OTHER_CONV = "0193a6f0-0000-7000-8000-0000000000c2";
const MESSAGE_ID = "0193a6f0-0000-7000-8000-0000000000a1";
const EMMA: ChatMe = {
  customer: { personaKey: "a", displayName: "Emma Carter" },
  operator: false,
};
const JAMES: ChatMe = {
  customer: { personaKey: "b", displayName: "James Whitaker" },
  operator: false,
};
const NOBODY: ChatMe = { customer: null, operator: true };

const EMPTY: ChatInitial = { conversationId: null, messages: [] };
const WITH_CONVERSATION: ChatInitial = {
  conversationId: CONV,
  messages: [
    { id: "m1", role: "user", text: "Earlier question" },
    { id: "m2", role: "assistant", text: "Earlier answer" },
  ],
};

const done = (): AgentEvent => ({
  type: "done",
  messageId: MESSAGE_ID,
  unsourced: false,
});
const delta = (text: string): AgentEvent => ({ type: "text_delta", text });

const encoder = new TextEncoder();
const encode = (event: AgentEvent | string) =>
  encoder.encode(
    typeof event === "string" ? event : `${JSON.stringify(event)}\n`,
  );

function streamResponse(
  body: ReadableStream<Uint8Array>,
  conversationId: string | null = CONV,
) {
  const headers: Record<string, string> = {
    "Content-Type": "application/x-ndjson",
  };
  if (conversationId) headers["X-Conversation-Id"] = conversationId;
  return new Response(body, { status: 200, headers });
}

// A finished stream of these events (or raw lines).
function eventsResponse(
  events: (AgentEvent | string)[],
  conversationId: string | null = CONV,
) {
  return streamResponse(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of events) controller.enqueue(encode(event));
        controller.close();
      },
    }),
    conversationId,
  );
}

// A stream the test writes to while the turn runs.
function openResponse(conversationId: string | null = CONV) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    response: streamResponse(body, conversationId),
    push: (event: AgentEvent) => controller.enqueue(encode(event)),
    close: () => controller.close(),
    fail: () => controller.error(new Error("connection reset")),
  };
}

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

function setup(initial: ChatInitial = EMPTY, me: ChatMe = EMMA) {
  let ids = 0;
  const fetch = vi.fn<typeof globalThis.fetch>();
  const deps = {
    fetch,
    getMe: vi.fn<ChatDeps["getMe"]>().mockResolvedValue(me),
    newId: vi.fn(
      () => `0193a6f0-0000-7000-8000-${String(++ids).padStart(12, "0")}`,
    ),
    persona: "a",
    onUnauthorized: vi.fn(),
    onPersonaSwitched: vi.fn(),
  } satisfies ChatDeps;
  const chat = createChatController(initial, deps);
  // The JSON body of the n-th POST /api/chat.
  const body = (n: number) => {
    expect(fetch.mock.calls.length).toBeGreaterThan(n);
    const [, init] = fetch.mock.calls[n];
    return JSON.parse(String(init?.body)) as Record<string, unknown>;
  };
  return { chat, deps, fetch, body };
}

const ID1 = "0193a6f0-0000-7000-8000-000000000001";
const ID2 = "0193a6f0-0000-7000-8000-000000000002";

describe("initial state (U1)", () => {
  it("comes from the server history, without chips", () => {
    const { chat } = setup(WITH_CONVERSATION);
    const state = chat.getState();
    expect(state.conversationId).toBe(CONV);
    expect(state.entries).toEqual([
      { kind: "user", key: "m1", text: "Earlier question" },
      { kind: "assistant", key: "m2", text: "Earlier answer" },
    ]);
    expect(state.turn).toBeNull();
    expect(state.announcement).toBe("");
    expect(showsChips(state)).toBe(false);
  });

  it("shows the chips while there are no messages", () => {
    const { chat } = setup(EMPTY);
    expect(chat.getState().entries).toEqual([]);
    expect(showsChips(chat.getState())).toBe(true);
  });
});

describe("sending (U2-U4)", () => {
  it("U2: posts the message and shows the reply as it streams, unannounced", async () => {
    const { chat, fetch, body } = setup(WITH_CONVERSATION);
    const stream = openResponse();
    fetch.mockResolvedValueOnce(stream.response);
    const listener = vi.fn();
    chat.subscribe(listener);

    const sending = chat.send("  Hello there  ");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("/api/chat");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("content-type")).toBe(
      "application/json",
    );
    expect(body(0)).toEqual({
      conversationId: CONV,
      clientMessageId: ID1,
      text: "Hello there",
    });

    stream.push(delta("Good "));
    await vi.waitFor(() => expect(chat.getState().turn?.reply).toBe("Good "));
    const state = chat.getState();
    expect(isReplying(state)).toBe(true);
    expect(state.announcement).toBe("");
    expect(state.entries.at(-1)).toEqual({
      kind: "user",
      key: ID1,
      text: "Hello there",
    });
    expect(showsChips(state)).toBe(false);
    expect(listener).toHaveBeenCalled();

    stream.push(delta("evening."));
    stream.push(done());
    stream.close();
    await sending;
  });

  it("U3: on done the reply becomes one entry and is announced in full", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([delta("Good "), delta("evening."), done()]),
    );
    await chat.send("Hello");
    const state = chat.getState();
    expect(state.entries.slice(2)).toEqual([
      { kind: "user", key: ID1, text: "Hello" },
      { kind: "assistant", key: expect.any(String), text: "Good evening." },
    ]);
    expect(state.turn).toBeNull();
    expect(isReplying(state)).toBe(false);
    expect(state.announcement).toBe("Good evening.");
  });

  it("U4: keeps the X-Conversation-Id for the next send", async () => {
    const { chat, fetch, body, deps } = setup(EMPTY);
    fetch.mockResolvedValueOnce(
      eventsResponse([delta("One"), done()], OTHER_CONV),
    );
    await chat.send("First");
    expect(body(0).conversationId).toBeNull();
    expect(chat.getState().conversationId).toBe(OTHER_CONV);

    fetch.mockResolvedValueOnce(eventsResponse([delta("Two"), done()]));
    await chat.send("Second");
    expect(body(1).conversationId).toBe(OTHER_CONV);
    // /api/me is checked only before a send without a conversation (U14).
    expect(deps.getMe).toHaveBeenCalledTimes(1);
  });
});

describe("one turn at a time (U5, U6, U16)", () => {
  it("U5: ignores a second send while a reply is streaming", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    const stream = openResponse();
    fetch.mockResolvedValueOnce(stream.response);

    const first = chat.send("First");
    const second = chat.send("Second");
    await second;
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    stream.push(delta("Reply"));
    await vi.waitFor(() => expect(chat.getState().turn?.reply).toBe("Reply"));
    await chat.send("Third");

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(
      chat
        .getState()
        .entries.filter((e) => e.kind === "user")
        .slice(1),
    ).toEqual([{ kind: "user", key: ID1, text: "First" }]);

    stream.push(done());
    stream.close();
    await first;
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("U5: guards the /api/me check of a first message too (a double click)", async () => {
    const { chat, fetch, deps } = setup(EMPTY);
    let answerMe!: (me: ChatMe) => void;
    deps.getMe.mockReturnValueOnce(
      new Promise<ChatMe>((resolve) => {
        answerMe = resolve;
      }),
    );
    fetch.mockResolvedValueOnce(eventsResponse([delta("Answer"), done()]));

    const first = chat.send("First");
    const second = chat.send("Second");
    answerMe(EMMA);
    await Promise.all([first, second]);

    expect(deps.getMe).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(chat.getState().entries.filter((e) => e.kind === "user")).toEqual([
      { kind: "user", key: ID1, text: "First" },
    ]);
  });

  it("U6: sends nothing for whitespace-only text", async () => {
    const { chat, fetch, deps } = setup(EMPTY);
    await chat.send("   \n  ");
    expect(fetch).not.toHaveBeenCalled();
    expect(deps.getMe).not.toHaveBeenCalled();
    expect(chat.getState().entries).toEqual([]);
    expect(chat.getState().turn).toBeNull();
  });

  it("U16: retry without a failed turn does nothing", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    await chat.retry();
    expect(fetch).not.toHaveBeenCalled();

    fetch.mockResolvedValueOnce(eventsResponse([delta("Reply"), done()]));
    await chat.send("Hello");
    await chat.retry();
    expect(fetch).toHaveBeenCalledTimes(1);

    const stream = openResponse();
    fetch.mockResolvedValueOnce(stream.response);
    const sending = chat.send("Again");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await chat.retry();
    expect(fetch).toHaveBeenCalledTimes(2);
    stream.push(done());
    stream.close();
    await sending;
  });
});

describe("failures and Try again (U7-U11)", () => {
  it("U7: an error event drops the partial reply; retry resends the same message", async () => {
    const { chat, fetch, body } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([
        delta("Partial"),
        { type: "error", message: "Server text that is never shown" },
      ]),
    );
    await chat.send("Hello");
    let state = chat.getState();
    expect(isFailed(state)).toBe(true);
    expect(isReplying(state)).toBe(false);
    expect(state.turn?.reply).toBe("");
    expect(state.entries.slice(2)).toEqual([
      { kind: "user", key: ID1, text: "Hello" },
    ]);
    expect(state.announcement).toBe("");
    expect(CHAT_ERROR).toBe(
      "Something went wrong on our side. Please try again.",
    );

    fetch.mockResolvedValueOnce(eventsResponse([delta("Answer"), done()]));
    await chat.retry();
    expect(body(1)).toEqual(body(0));
    expect(body(1)).toEqual({
      conversationId: CONV,
      clientMessageId: ID1,
      text: "Hello",
    });
    state = chat.getState();
    expect(state.turn).toBeNull();
    expect(state.entries.slice(2)).toEqual([
      { kind: "user", key: ID1, text: "Hello" },
      { kind: "assistant", key: expect.any(String), text: "Answer" },
    ]);
  });

  it.each([409, 500, 400])(
    "U8: a %i response fails the turn; retry keeps the clientMessageId",
    async (status) => {
      const { chat, fetch, body } = setup(WITH_CONVERSATION);
      fetch.mockResolvedValueOnce(jsonResponse(status, { error: "x" }));
      await chat.send("Hello");
      expect(isFailed(chat.getState())).toBe(true);

      fetch.mockResolvedValueOnce(eventsResponse([delta("Answer"), done()]));
      await chat.retry();
      expect(body(1).clientMessageId).toBe(ID1);
      expect(body(1).text).toBe("Hello");
      expect(chat.getState().turn).toBeNull();
    },
  );

  it("U9: a network failure fails the turn", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await chat.send("Hello");
    expect(isFailed(chat.getState())).toBe(true);
    expect(chat.getState().entries.at(-1)).toEqual({
      kind: "user",
      key: ID1,
      text: "Hello",
    });
  });

  it("U9: a stream that breaks mid-reply fails the turn and drops the partial text", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    const stream = openResponse();
    fetch.mockResolvedValueOnce(stream.response);
    const sending = chat.send("Hello");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    stream.push(delta("Partial"));
    await vi.waitFor(() => expect(chat.getState().turn?.reply).toBe("Partial"));
    stream.fail();
    await sending;
    expect(isFailed(chat.getState())).toBe(true);
    expect(chat.getState().turn?.reply).toBe("");
    expect(chat.getState().entries.slice(2)).toEqual([
      { kind: "user", key: ID1, text: "Hello" },
    ]);
  });

  it("U10: an invalid line fails the turn without throwing", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([delta("Partial"), "{not json\n", done()]),
    );
    await expect(chat.send("Hello")).resolves.toBeUndefined();
    expect(isFailed(chat.getState())).toBe(true);
    expect(chat.getState().turn?.reply).toBe("");
  });

  it("U11: ignores tool events; keeps the ticket card and the citation", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([
        { type: "tool_started", tool: "search_events" },
        { type: "tool_finished", tool: "search_events", status: "ok" },
        {
          type: "card",
          kind: "ticket",
          data: TICKET_CARD,
        },
        delta("Answer"),
        {
          type: "citation",
          chunkId: "rules-1",
          sectionPath: "Rules",
          quote: "A quote",
        },
        done(),
      ]),
    );
    await chat.send("Hello");
    expect(chat.getState().turn).toBeNull();
    expect(chat.getState().entries.slice(2)).toEqual([
      { kind: "user", key: ID1, text: "Hello" },
      {
        kind: "assistant",
        key: expect.any(String),
        text: "Answer",
        cards: [{ kind: "ticket", data: TICKET_CARD }],
        citations: [
          { chunkId: "rules-1", sectionPath: "Rules", quote: "A quote" },
        ],
      },
    ]);
  });

  it("U11: a stream that ends without done or a notice fails the turn", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(eventsResponse([delta("Partial")]));
    await chat.send("Hello");
    expect(isFailed(chat.getState())).toBe(true);
    expect(chat.getState().turn?.reply).toBe("");
  });

  it("U11: a notice without done ends the turn as a notice, not announced", async () => {
    const notice =
      "I've passed this to our duty manager. They'll reply here shortly.";
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([{ type: "notice", text: notice }]),
    );
    await chat.send("Hello");
    const state = chat.getState();
    expect(state.turn).toBeNull();
    expect(isFailed(state)).toBe(false);
    expect(state.entries.slice(2)).toEqual([
      { kind: "user", key: ID1, text: "Hello" },
      { kind: "notice", key: expect.any(String), text: notice },
    ]);
    expect(state.announcement).toBe("");
  });

  it("U11: a notice after done follows the reply; only the reply is announced", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([
        delta("Answer"),
        done(),
        { type: "notice", text: "A notice" },
      ]),
    );
    await chat.send("Hello");
    const state = chat.getState();
    expect(state.entries.slice(2).map((e) => [e.kind, e.text])).toEqual([
      ["user", "Hello"],
      ["assistant", "Answer"],
      ["notice", "A notice"],
    ]);
    expect(state.announcement).toBe("Answer");
  });
});

describe("session and tab mismatch (U12-U14)", () => {
  it("U12: a 401 goes to the login screen without an error", async () => {
    const { chat, fetch, deps } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(jsonResponse(401, { error: "Unauthorized" }));
    await chat.send("Hello");
    expect(deps.onUnauthorized).toHaveBeenCalledTimes(1);
    expect(deps.getMe).not.toHaveBeenCalled();
    expect(isFailed(chat.getState())).toBe(false);
  });

  it("U13: a 404 with another persona signed in reports the switch and drops the turn", async () => {
    const { chat, fetch, deps } = setup(WITH_CONVERSATION, JAMES);
    fetch.mockResolvedValueOnce(jsonResponse(404, { error: "Not found" }));
    await chat.send("Hello");
    expect(deps.getMe).toHaveBeenCalledTimes(1);
    expect(deps.onPersonaSwitched).toHaveBeenCalledWith("James Whitaker");
    expect(deps.onUnauthorized).not.toHaveBeenCalled();
    const state = chat.getState();
    expect(state.turn).toBeNull();
    expect(state.entries).toEqual(
      createChatController(WITH_CONVERSATION, deps).getState().entries,
    );
  });

  it("U13: a 404 with no customer signed in goes to the login screen", async () => {
    const { chat, fetch, deps } = setup(WITH_CONVERSATION, NOBODY);
    fetch.mockResolvedValueOnce(jsonResponse(404, { error: "Not found" }));
    await chat.send("Hello");
    expect(deps.onUnauthorized).toHaveBeenCalledTimes(1);
    expect(deps.onPersonaSwitched).not.toHaveBeenCalled();
    expect(isFailed(chat.getState())).toBe(false);
  });

  it("U13: a 404 for the same persona forgets the conversation; retry sends null", async () => {
    const { chat, fetch, deps, body } = setup(WITH_CONVERSATION, EMMA);
    fetch.mockResolvedValueOnce(jsonResponse(404, { error: "Not found" }));
    await chat.send("Hello");
    expect(deps.onPersonaSwitched).not.toHaveBeenCalled();
    expect(deps.onUnauthorized).not.toHaveBeenCalled();
    expect(chat.getState().conversationId).toBeNull();
    expect(isFailed(chat.getState())).toBe(true);

    fetch.mockResolvedValueOnce(
      eventsResponse([delta("Answer"), done()], OTHER_CONV),
    );
    await chat.retry();
    expect(body(1)).toEqual({
      conversationId: null,
      clientMessageId: ID1,
      text: "Hello",
    });
    expect(chat.getState().conversationId).toBe(OTHER_CONV);
    expect(chat.getState().turn).toBeNull();
  });

  it("U13: a 404 whose /api/me check fails is a normal error", async () => {
    const { chat, fetch, deps } = setup(WITH_CONVERSATION);
    deps.getMe.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    fetch.mockResolvedValueOnce(jsonResponse(404, { error: "Not found" }));
    await chat.send("Hello");
    expect(isFailed(chat.getState())).toBe(true);
    expect(deps.onPersonaSwitched).not.toHaveBeenCalled();
    expect(deps.onUnauthorized).not.toHaveBeenCalled();
  });

  it("U14: without a conversation, another persona in /api/me stops the send", async () => {
    const { chat, fetch, deps } = setup(EMPTY, JAMES);
    await chat.send("Hello");
    expect(deps.getMe).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(deps.onPersonaSwitched).toHaveBeenCalledWith("James Whitaker");
    expect(chat.getState().entries).toEqual([]);
    expect(chat.getState().turn).toBeNull();
  });

  it("U14: without a conversation and no customer, it goes to the login screen", async () => {
    const { chat, fetch, deps } = setup(EMPTY, NOBODY);
    await chat.send("Hello");
    expect(fetch).not.toHaveBeenCalled();
    expect(deps.onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("U14: without a conversation and the same persona, it sends", async () => {
    const { chat, fetch, deps } = setup(EMPTY, EMMA);
    fetch.mockResolvedValueOnce(eventsResponse([delta("Answer"), done()]));
    await chat.send("Hello");
    expect(deps.getMe).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(deps.onPersonaSwitched).not.toHaveBeenCalled();
    expect(chat.getState().turn).toBeNull();
  });

  it("U14: without a conversation, a failed /api/me check is a normal error", async () => {
    const { chat, fetch, deps } = setup(EMPTY);
    deps.getMe.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await chat.send("Hello");
    expect(fetch).not.toHaveBeenCalled();
    expect(isFailed(chat.getState())).toBe(true);
  });
});

describe("review fixes (U17, U18)", () => {
  it("U17: a notice's text goes to the notice status and is cleared when the next turn starts", async () => {
    const notice =
      "I've passed this to our duty manager. They'll reply here shortly.";
    const { chat, fetch } = setup(WITH_CONVERSATION);
    expect(chat.getState().noticeText).toBe("");
    fetch.mockResolvedValueOnce(
      eventsResponse([{ type: "notice", text: notice }]),
    );
    await chat.send("Hello");
    expect(chat.getState().noticeText).toBe(notice);

    const stream = openResponse();
    fetch.mockResolvedValueOnce(stream.response);
    const sending = chat.send("Again");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(chat.getState().noticeText).toBe("");
    stream.push(delta("Answer"));
    stream.push(done());
    stream.close();
    await sending;
    expect(chat.getState().noticeText).toBe("");
  });

  it("U18: a new send over a failed turn drops the failed user entry", async () => {
    const { chat, fetch, body } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(jsonResponse(500, { error: "x" }));
    await chat.send("First");
    expect(isFailed(chat.getState())).toBe(true);
    expect(chat.getState().entries.slice(2)).toEqual([
      { kind: "user", key: ID1, text: "First" },
    ]);

    fetch.mockResolvedValueOnce(eventsResponse([delta("Answer"), done()]));
    await chat.send("Second");
    expect(body(1).clientMessageId).toBe(ID2);
    expect(body(1).clientMessageId).not.toBe(body(0).clientMessageId);
    expect(chat.getState().turn).toBeNull();
    expect(chat.getState().entries.slice(2)).toEqual([
      { kind: "user", key: ID2, text: "Second" },
      { kind: "assistant", key: expect.any(String), text: "Answer" },
    ]);
  });
});

describe("turn after turn (U15)", () => {
  it("U15: a new turn gets a new clientMessageId and clears the announcement", async () => {
    const { chat, fetch, body } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(eventsResponse([delta("First reply"), done()]));
    await chat.send("First");
    expect(chat.getState().announcement).toBe("First reply");

    const stream = openResponse();
    fetch.mockResolvedValueOnce(stream.response);
    const sending = chat.send("Second");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(chat.getState().announcement).toBe("");
    expect(body(0).clientMessageId).toBe(ID1);
    expect(body(1).clientMessageId).toBe(ID2);

    stream.push(delta("Second reply"));
    stream.push(done());
    stream.close();
    await sending;
    expect(chat.getState().announcement).toBe("Second reply");
  });
});

// ---- US-6b: event cards (plan C1-C8; Decision log "US-6b details") --------

const card = (n: number, title: string): EventCardData => ({
  eventId: `0193a0b2-0000-7000-8000-0000000000e${n}`,
  title,
  genre: "drama",
  hall: { key: "large", name: "Main Hall" },
  description: `About ${title}.`,
  startsAt: "2027-03-27T19:30:00.000Z",
  priceFromPence: 2500,
});
const LANTERN = card(1, "The Lantern Keeper");
const HOURS = card(2, "Small Hours");
const TIDE = card(3, "Low Tide");
const eventCard = (data: EventCardData): AgentEvent => ({
  type: "card",
  kind: "event",
  data,
});
// Valid ticket and seat map payloads (US-7a).
const TICKET_CARD = {
  ticketId: "0193a0b2-0000-7000-8000-0000000000a1",
  status: "valid" as const,
  event: {
    id: "0193a0b2-0000-7000-8000-0000000000e1",
    title: "The Lantern Keeper",
    startsAt: "2027-03-27T19:30:00.000Z",
    genre: "drama",
    status: "scheduled" as const,
  },
  hall: { key: "large", name: "Main Hall" },
  seat: {
    section: "stalls" as const,
    row: 1,
    number: 2,
    priceZone: "Front stalls",
    pricePence: 2500,
  },
  holderName: "Emma Carter",
};
const SEAT_MAP_CARD = {
  event: {
    id: "0193a0b2-0000-7000-8000-0000000000e1",
    title: "The Lantern Keeper",
    startsAt: "2027-03-27T19:30:00.000Z",
  },
  hall: {
    key: "large",
    name: "Main Hall",
    layout: {
      viewBox: { x: 0, y: 0, width: 100, height: 100 },
      stage: {
        points: [
          [0, 0],
          [100, 0],
          [50, 20],
        ] as [number, number][],
      },
      sections: [{ section: "stalls" as const, label: "Stalls", x: 50, y: 90 }],
      aisles: [],
    },
  },
  seats: [
    {
      section: "stalls" as const,
      row: 1,
      number: 2,
      x: 20,
      y: 10,
      angle: 0,
      isWheelchair: false,
      state: "yours" as const,
    },
  ],
};
const ticketCard: AgentEvent = {
  type: "card",
  kind: "ticket",
  data: TICKET_CARD,
};
const seatMapCard: AgentEvent = {
  type: "card",
  kind: "seat_map",
  data: SEAT_MAP_CARD,
};
// A card as the controller keeps it (US-7b): the stored shape, kind and data.
const stored = <K extends CardEvent["kind"]>(
  kind: K,
  data: Extract<CardEvent, { kind: K }>["data"],
) => ({ kind, data });

describe("cards (US-6b)", () => {
  it("C1: event cards attach to the streaming turn in stream order, before done", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    const stream = openResponse();
    fetch.mockResolvedValueOnce(stream.response);
    const sending = chat.send("What's on?");
    stream.push(delta("Here is what's on."));
    stream.push(eventCard(LANTERN));
    stream.push(eventCard(HOURS));
    await vi.waitFor(() =>
      expect(chat.getState().turn?.cards).toEqual([
        stored("event", LANTERN),
        stored("event", HOURS),
      ]),
    );
    expect(chat.getState().entries).toHaveLength(3);
    expect(chat.getState().announcement).toBe("");
    stream.push(done());
    stream.close();
    await sending;
  });

  it("C2: on done the assistant entry carries the cards in order", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([
        delta("Here is what's on."),
        eventCard(LANTERN),
        eventCard(HOURS),
        eventCard(TIDE),
        done(),
      ]),
    );
    await chat.send("What's on?");
    expect(chat.getState().turn).toBeNull();
    expect(chat.getState().entries.slice(2)).toEqual([
      { kind: "user", key: ID1, text: "What's on?" },
      {
        kind: "assistant",
        key: MESSAGE_ID,
        text: "Here is what's on.",
        cards: [
          stored("event", LANTERN),
          stored("event", HOURS),
          stored("event", TIDE),
        ],
      },
    ]);
  });

  it("C3: ticket and seat map cards are kept in stream order; seat maps are counted last", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([
        delta("Answer."),
        ticketCard,
        eventCard(LANTERN),
        seatMapCard,
        done(),
      ]),
    );
    await chat.send("Hello");
    expect(chat.getState().entries.at(-1)).toEqual({
      kind: "assistant",
      key: MESSAGE_ID,
      text: "Answer.",
      cards: [
        stored("ticket", TICKET_CARD),
        stored("event", LANTERN),
        stored("seat_map", SEAT_MAP_CARD),
      ],
    });
    expect(chat.getState().announcement).toBe(
      "Answer. 1 performance, 1 ticket and a seat map shown.",
    );
  });

  it("C4: an error after cards drops them with the reply; Try again starts without cards", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([
        delta("Here is"),
        eventCard(LANTERN),
        { type: "error", message: "Internal details" },
      ]),
    );
    await chat.send("What's on?");
    let state = chat.getState();
    expect(isFailed(state)).toBe(true);
    expect(state.turn?.cards).toEqual([]);
    expect(state.entries.some((e) => "cards" in e)).toBe(false);
    expect(state.announcement).toBe("");

    const stream = openResponse();
    fetch.mockResolvedValueOnce(stream.response);
    const retrying = chat.retry();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(chat.getState().turn?.cards).toEqual([]);
    stream.push(delta("Nothing on."));
    stream.push(done());
    stream.close();
    await retrying;
    state = chat.getState();
    expect(state.entries.at(-1)).toEqual({
      kind: "assistant",
      key: MESSAGE_ID,
      text: "Nothing on.",
    });
  });

  it("C5: a stream that ends after cards without done fails the turn the same way", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([delta("Here is"), eventCard(LANTERN)]),
    );
    await chat.send("What's on?");
    const state = chat.getState();
    expect(isFailed(state)).toBe(true);
    expect(state.turn?.cards).toEqual([]);
    expect(state.entries.some((e) => "cards" in e)).toBe(false);
  });

  it("C6: the announcement is the reply plus a count, never the card contents", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([
        delta("Here is what's on."),
        eventCard(LANTERN),
        eventCard(HOURS),
        eventCard(TIDE),
        done(),
      ]),
    );
    await chat.send("What's on?");
    const announcement = chat.getState().announcement;
    expect(announcement).toBe("Here is what's on. 3 performances shown.");
    for (const title of [LANTERN.title, HOURS.title, TIDE.title]) {
      expect(announcement).not.toContain(title);
    }
  });

  it("C6: announcementFor words 0, 1 and several cards", () => {
    expect(announcementFor("Reply.", 0)).toBe("Reply.");
    expect(announcementFor("Reply.", 1)).toBe("Reply. 1 performance shown.");
    expect(announcementFor("Reply.", 6)).toBe("Reply. 6 performances shown.");
  });

  it("C7: restored history keeps every card of a message in stored order", () => {
    const { chat } = setup({
      conversationId: CONV,
      messages: [
        { id: "m1", role: "user", text: "What's on?" },
        {
          id: "m2",
          role: "assistant",
          text: "Here is what's on.",
          cards: [
            { kind: "event", data: LANTERN },
            { kind: "ticket", data: TICKET_CARD },
            { kind: "event", data: HOURS },
          ],
        },
        { id: "m3", role: "user", text: "Thanks" },
        { id: "m4", role: "assistant", text: "You're welcome." },
      ],
    });
    expect(chat.getState().entries).toEqual([
      { kind: "user", key: "m1", text: "What's on?" },
      {
        kind: "assistant",
        key: "m2",
        text: "Here is what's on.",
        cards: [
          stored("event", LANTERN),
          stored("ticket", TICKET_CARD),
          stored("event", HOURS),
        ],
      },
      { kind: "user", key: "m3", text: "Thanks" },
      { kind: "assistant", key: "m4", text: "You're welcome." },
    ]);
  });

  it("C7: a restored message with only a seat map keeps it in state", () => {
    const { chat } = setup({
      conversationId: CONV,
      messages: [
        {
          id: "m2",
          role: "assistant",
          text: "Your ticket.",
          cards: [{ kind: "seat_map", data: SEAT_MAP_CARD }],
        },
      ],
    });
    expect(chat.getState().entries[0]).toEqual({
      kind: "assistant",
      key: "m2",
      text: "Your ticket.",
      cards: [stored("seat_map", SEAT_MAP_CARD)],
    });
  });

  it("C8: a reply without event cards has no cards key", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(eventsResponse([delta("Answer."), done()]));
    await chat.send("Hello");
    expect(chat.getState().entries.at(-1)).not.toHaveProperty("cards");
    expect(chat.getState().announcement).toBe("Answer.");
  });
});

// ---- US-7b: ticket cards (plan T1-T5; Decision log "US-7b details") ------

const TICKET_2 = {
  ...TICKET_CARD,
  ticketId: "0193a0b2-0000-7000-8000-0000000000a2",
  seat: { ...TICKET_CARD.seat, number: 3 },
};
const ticketCard2: AgentEvent = {
  type: "card",
  kind: "ticket",
  data: TICKET_2,
};

describe("cards (US-7b)", () => {
  it("T1: ticket and seat map cards attach to the streaming turn in stream order", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    const stream = openResponse();
    fetch.mockResolvedValueOnce(stream.response);
    const sending = chat.send("What are my tickets?");
    stream.push(delta("Here are your tickets."));
    stream.push(ticketCard);
    stream.push(ticketCard2);
    stream.push(seatMapCard);
    await vi.waitFor(() =>
      expect(chat.getState().turn?.cards).toEqual([
        stored("ticket", TICKET_CARD),
        stored("ticket", TICKET_2),
        stored("seat_map", SEAT_MAP_CARD),
      ]),
    );
    expect(chat.getState().announcement).toBe("");
    stream.push(done());
    stream.close();
    await sending;
  });

  it("T2: on done the entry carries event, ticket and seat map cards in stream order", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([
        delta("Here you are."),
        eventCard(LANTERN),
        ticketCard,
        seatMapCard,
        ticketCard2,
        done(),
      ]),
    );
    await chat.send("What are my tickets?");
    expect(chat.getState().turn).toBeNull();
    expect(chat.getState().entries.at(-1)).toEqual({
      kind: "assistant",
      key: MESSAGE_ID,
      text: "Here you are.",
      cards: [
        stored("event", LANTERN),
        stored("ticket", TICKET_CARD),
        stored("seat_map", SEAT_MAP_CARD),
        stored("ticket", TICKET_2),
      ],
    });
  });

  it("T3: restored history keeps every kind in stored order, in the live shape", () => {
    const cards = [
      stored("ticket", TICKET_CARD),
      stored("ticket", TICKET_2),
      stored("seat_map", SEAT_MAP_CARD),
      stored("event", HOURS),
    ];
    const { chat } = setup({
      conversationId: CONV,
      messages: [
        { id: "m1", role: "user", text: "What are my tickets?" },
        { id: "m2", role: "assistant", text: "Here you are.", cards },
      ],
    });
    expect(chat.getState().entries[1]).toEqual({
      kind: "assistant",
      key: "m2",
      text: "Here you are.",
      cards,
    });
  });

  it("T4: announcementFor words performances and tickets, performances first", () => {
    expect(announcementFor("Reply.", 0, 1)).toBe("Reply. 1 ticket shown.");
    expect(announcementFor("Reply.", 0, 2)).toBe("Reply. 2 tickets shown.");
    expect(announcementFor("Reply.", 3, 2)).toBe(
      "Reply. 3 performances and 2 tickets shown.",
    );
    expect(announcementFor("Reply.", 1, 1)).toBe(
      "Reply. 1 performance and 1 ticket shown.",
    );
    expect(announcementFor("Reply.", 0, 0)).toBe("Reply.");
  });

  it("T5: a ticket reply announces the ticket and seat map counts, never the cards", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([
        delta("Here are your tickets."),
        ticketCard,
        ticketCard2,
        seatMapCard,
        done(),
      ]),
    );
    await chat.send("What are my tickets?");
    const announcement = chat.getState().announcement;
    expect(announcement).toBe(
      "Here are your tickets. 2 tickets and a seat map shown.",
    );
    expect(announcement).not.toContain(TICKET_CARD.event.title);
    expect(announcement).not.toContain(TICKET_CARD.holderName);
  });

  it("T6: announcementFor counts seat maps after performances and tickets", () => {
    const say = (p: number, t: number, m: number) =>
      announcementFor("Reply.", p, t, m);
    // One kind.
    expect(say(3, 0, 0)).toBe("Reply. 3 performances shown.");
    expect(say(0, 2, 0)).toBe("Reply. 2 tickets shown.");
    // A phrase that starts the sentence with "a seat map" is capitalised.
    expect(say(0, 0, 1)).toBe("Reply. A seat map shown.");
    expect(say(0, 0, 2)).toBe("Reply. 2 seat maps shown.");
    // Two kinds: joined by " and ".
    expect(say(3, 2, 0)).toBe("Reply. 3 performances and 2 tickets shown.");
    expect(say(1, 0, 1)).toBe("Reply. 1 performance and a seat map shown.");
    expect(say(0, 2, 1)).toBe("Reply. 2 tickets and a seat map shown.");
    expect(say(0, 1, 1)).toBe("Reply. 1 ticket and a seat map shown.");
    expect(say(0, 3, 2)).toBe("Reply. 3 tickets and 2 seat maps shown.");
    // Three kinds: ", " then " and ", no Oxford comma.
    expect(say(3, 2, 1)).toBe(
      "Reply. 3 performances, 2 tickets and a seat map shown.",
    );
    expect(say(1, 1, 2)).toBe(
      "Reply. 1 performance, 1 ticket and 2 seat maps shown.",
    );
    // None.
    expect(say(0, 0, 0)).toBe("Reply.");
  });
});

// US-9b: demo limit hits in the chat (SPEC §8.3; Decision log "Limit hits in
// the chat"; plan L1-L9). A limit hit is a 429 with a `LimitNoticeBody`.
describe("limits (US-9b)", () => {
  const limitBody = (kind: LimitKind) => ({
    notice: { kind, text: noticeText(kind, DEFAULT_LIMITS) },
  });

  function limitSetup(initial: ChatInitial = WITH_CONVERSATION) {
    let ids = 0;
    const fetch = vi.fn<typeof globalThis.fetch>();
    const onRestoreText = vi.fn<(text: string) => void>();
    const deps: ChatDeps = {
      fetch,
      getMe: vi.fn<ChatDeps["getMe"]>().mockResolvedValue(EMMA),
      newId: () => `0193a6f0-0000-7000-8000-${String(++ids).padStart(12, "0")}`,
      persona: "a",
      onUnauthorized: vi.fn(),
      onPersonaSwitched: vi.fn(),
      onRestoreText,
    };
    return { chat: createChatController(initial, deps), fetch, onRestoreText };
  }

  it.each(["visitor", "ip", "length"] as const)(
    "L1-L3: a %s limit shows the notice, drops the user entry and restores the text, with no Try again",
    async (kind) => {
      const { chat, fetch, onRestoreText } = limitSetup();
      const text = noticeText(kind, DEFAULT_LIMITS);
      fetch.mockResolvedValueOnce(jsonResponse(429, limitBody(kind)));
      await chat.send("Hello");

      const state = chat.getState();
      expect(state.entries).toHaveLength(3);
      expect(state.entries.slice(2)).toEqual([
        { kind: "notice", key: `${ID1}:limit`, text },
      ]);
      expect(state.turn).toBeNull();
      expect(isFailed(state)).toBe(false);
      expect(isReplying(state)).toBe(false);
      expect(state.noticeText).toBe(text);
      expect(state.closed).toBeNull();
      expect(onRestoreText).toHaveBeenCalledTimes(1);
      expect(onRestoreText).toHaveBeenCalledWith("Hello");
    },
  );

  it("L4: after a limit notice the next send runs and clears the notice status", async () => {
    const { chat, fetch } = limitSetup();
    fetch.mockResolvedValueOnce(jsonResponse(429, limitBody("visitor")));
    await chat.send("Hello");
    expect(chat.getState().noticeText).not.toBe("");

    fetch.mockResolvedValueOnce(eventsResponse([delta("Answer"), done()]));
    await chat.send("Again");
    expect(fetch).toHaveBeenCalledTimes(2);
    const state = chat.getState();
    expect(state.noticeText).toBe("");
    expect(state.closed).toBeNull();
    expect(state.entries.slice(3)).toEqual([
      { kind: "user", key: ID2, text: "Again" },
      { kind: "assistant", key: expect.any(String), text: "Answer" },
    ]);
  });

  it("L5: a budget limit closes the chat: no notice entry, the text restored, later sends ignored", async () => {
    const { chat, fetch, onRestoreText } = limitSetup();
    const text = noticeText("budget", DEFAULT_LIMITS);
    fetch.mockResolvedValueOnce(jsonResponse(429, limitBody("budget")));
    await chat.send("Hello");

    const state = chat.getState();
    expect(state.entries).toEqual(
      WITH_CONVERSATION.messages.map((m) => ({
        kind: m.role,
        key: m.id,
        text: m.text,
      })),
    );
    expect(state.turn).toBeNull();
    expect(isFailed(state)).toBe(false);
    expect(state.closed).toBe(text);
    expect(state.noticeText).toBe(text);
    expect(onRestoreText).toHaveBeenCalledTimes(1);
    expect(onRestoreText).toHaveBeenCalledWith("Hello");

    await chat.send("Another");
    await chat.retry();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(chat.getState().entries).toHaveLength(2);
  });

  it("L6: a chat opened closed hides the chips and sends nothing; the status stays empty", async () => {
    const closedNotice = noticeText("budget", DEFAULT_LIMITS);
    const { chat, fetch } = limitSetup({ ...EMPTY, closedNotice });
    const state = chat.getState();
    expect(state.closed).toBe(closedNotice);
    expect(state.entries).toEqual([]);
    expect(showsChips(state)).toBe(false);
    expect(state.noticeText).toBe("");

    await chat.send("Hello");
    expect(fetch).not.toHaveBeenCalled();
    expect(chat.getState().entries).toEqual([]);
    expect(chat.getState().turn).toBeNull();
  });

  it.each([
    [
      "an unknown kind",
      () => jsonResponse(429, { notice: { kind: "other", text: "x" } }),
    ],
    [
      "an extra key",
      () => jsonResponse(429, { ...limitBody("visitor"), extra: 1 }),
    ],
    [
      "an empty text",
      () => jsonResponse(429, { notice: { kind: "visitor", text: "" } }),
    ],
    [
      "a non-JSON body",
      () => new Response("Too many requests", { status: 429 }),
    ],
  ])("L7: a 429 with %s is a generic failed turn", async (_name, response) => {
    const { chat, fetch, onRestoreText } = limitSetup();
    fetch.mockResolvedValueOnce(response());
    await chat.send("Hello");

    const state = chat.getState();
    expect(isFailed(state)).toBe(true);
    expect(state.entries.slice(2)).toEqual([
      { kind: "user", key: ID1, text: "Hello" },
    ]);
    expect(state.noticeText).toBe("");
    expect(state.closed).toBeNull();
    expect(onRestoreText).not.toHaveBeenCalled();
  });

  it("L8: a 429 login notice in the chat is a generic failed turn", async () => {
    const { chat, fetch, onRestoreText } = limitSetup();
    fetch.mockResolvedValueOnce(jsonResponse(429, limitBody("login")));
    await chat.send("Hello");

    const state = chat.getState();
    expect(isFailed(state)).toBe(true);
    expect(state.entries).toHaveLength(3);
    expect(state.noticeText).toBe("");
    expect(state.closed).toBeNull();
    expect(onRestoreText).not.toHaveBeenCalled();
  });

  it("L9: a limit hit on Try again drops the failed turn the same way", async () => {
    const { chat, fetch, onRestoreText } = limitSetup();
    fetch.mockResolvedValueOnce(
      eventsResponse([{ type: "error", message: "x" }]),
    );
    await chat.send("Hello");
    expect(isFailed(chat.getState())).toBe(true);

    fetch.mockResolvedValueOnce(jsonResponse(429, limitBody("ip")));
    await chat.retry();
    const state = chat.getState();
    expect(state.turn).toBeNull();
    expect(state.entries.slice(2)).toEqual([
      {
        kind: "notice",
        key: `${ID1}:limit`,
        text: noticeText("ip", DEFAULT_LIMITS),
      },
    ]);
    expect(onRestoreText).toHaveBeenCalledWith("Hello");
  });
});

// US-11c: citation blocks (plan CI1-CI7, A-cit1-3; DESIGN.md §5.13; Decision
// log "Citation block look"). Citations are collected like cards: shown as
// they arrive, kept on `done`, dropped with a failed attempt; the announcer
// adds one "From our house rules: <path>." per distinct path, never the
// quote.

const RETURNS: StoredCitation = {
  chunkId: "tickets/returning-a-ticket#0",
  sectionPath: "Tickets > Returning a ticket",
  quote: "You can return a ticket up to **48 hours** before.",
};
const RETURNS_2: StoredCitation = {
  chunkId: "tickets/returning-a-ticket#1",
  sectionPath: "Tickets > Returning a ticket",
  quote: "Tickets cannot be exchanged.",
};
const CLOAKROOM: StoredCitation = {
  chunkId: "visiting/cloakroom#0",
  sectionPath: "Visiting the theatre > Cloakroom",
  quote: "The cloakroom is free.",
};
const citation = (c: StoredCitation): AgentEvent => ({
  type: "citation",
  ...c,
});

describe("citations (US-11c)", () => {
  it("CI1: citations show as they arrive and stay on the entry in event order", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    const stream = openResponse();
    fetch.mockResolvedValueOnce(stream.response);
    const sending = chat.send("Hello");

    stream.push(delta("Answer"));
    stream.push(citation(CLOAKROOM));
    await vi.waitFor(() =>
      expect(chat.getState().turn?.citations).toEqual([CLOAKROOM]),
    );
    stream.push(citation(RETURNS));
    await vi.waitFor(() =>
      expect(chat.getState().turn?.citations).toEqual([CLOAKROOM, RETURNS]),
    );
    expect(chat.getState().announcement).toBe("");
    stream.push(done());
    stream.close();
    await sending;

    expect(chat.getState().turn).toBeNull();
    expect(chat.getState().entries.slice(2)).toEqual([
      { kind: "user", key: ID1, text: "Hello" },
      {
        kind: "assistant",
        key: MESSAGE_ID,
        text: "Answer",
        citations: [CLOAKROOM, RETURNS],
      },
    ]);
  });

  it("CI2: a reply without citation events has no citations key", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(eventsResponse([delta("Answer"), done()]));
    await chat.send("Hello");
    const entry = chat.getState().entries.at(-1);
    expect(entry).toEqual({
      kind: "assistant",
      key: MESSAGE_ID,
      text: "Answer",
    });
    expect(entry && "citations" in entry).toBe(false);
  });

  it("CI3: an error drops the citations; a retry without citations has none", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([
        delta("Answer"),
        citation(RETURNS),
        { type: "error", message: "x" },
      ]),
    );
    await chat.send("Hello");
    expect(isFailed(chat.getState())).toBe(true);
    expect(chat.getState().turn?.citations).toEqual([]);

    const stream = openResponse();
    fetch.mockResolvedValueOnce(stream.response);
    const retrying = chat.retry();
    await vi.waitFor(() => expect(isReplying(chat.getState())).toBe(true));
    expect(chat.getState().turn?.citations).toEqual([]);
    stream.push(delta("Second"));
    stream.push(done());
    stream.close();
    await retrying;

    const entry = chat.getState().entries.at(-1);
    expect(entry).toEqual({
      kind: "assistant",
      key: MESSAGE_ID,
      text: "Second",
    });
    expect(chat.getState().announcement).toBe("Second");
  });

  it.each<[string, (AgentEvent | string)[]]>([
    ["the stream ends without done", [delta("Answer"), citation(RETURNS)]],
    [
      "an invalid line follows",
      [delta("Answer"), citation(RETURNS), "{not json\n", done()],
    ],
  ])("CI4: citations are dropped when %s", async (_name, events) => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(eventsResponse(events));
    await chat.send("Hello");
    expect(isFailed(chat.getState())).toBe(true);
    expect(chat.getState().turn?.citations).toEqual([]);
    expect(chat.getState().entries.slice(2)).toEqual([
      { kind: "user", key: ID1, text: "Hello" },
    ]);
  });

  it("CI5: after done the announcer adds each distinct path, never the quote", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([
        eventCard(LANTERN),
        eventCard(HOURS),
        delta("Answer."),
        citation(RETURNS),
        citation(CLOAKROOM),
        citation(RETURNS_2),
        done(),
      ]),
    );
    await chat.send("Hello");
    const announced = chat.getState().announcement;
    expect(announced).toBe(
      "Answer. 2 performances shown. From our house rules: Tickets, Returning a ticket. From our house rules: Visiting the theatre, Cloakroom.",
    );
    expect(announced).not.toContain("48 hours");
    expect(announced).not.toContain("cloakroom is free");
  });

  it("CI5: with no cards the path sentence follows the reply", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([delta("Answer."), citation(RETURNS), done()]),
    );
    await chat.send("Hello");
    expect(chat.getState().announcement).toBe(
      "Answer. From our house rules: Tickets, Returning a ticket.",
    );
  });

  it("CI6: the announcer stays empty while citations stream", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    const stream = openResponse();
    fetch.mockResolvedValueOnce(stream.response);
    const sending = chat.send("Hello");
    stream.push(delta("Answer."));
    stream.push(citation(RETURNS));
    await vi.waitFor(() =>
      expect(chat.getState().turn?.citations).toHaveLength(1),
    );
    expect(chat.getState().announcement).toBe("");
    stream.push(done());
    stream.close();
    await sending;
    expect(chat.getState().announcement).toContain("From our house rules");
  });

  it("CI7: a restored message keeps its citations in stored order, unannounced", () => {
    const { chat } = setup({
      conversationId: CONV,
      messages: [
        { id: "m1", role: "user", text: "Earlier question" },
        {
          id: "m2",
          role: "assistant",
          text: "Earlier answer",
          citations: [RETURNS, CLOAKROOM],
        },
        { id: "m3", role: "assistant", text: "No sources" },
      ],
    });
    const state = chat.getState();
    expect(state.entries).toEqual([
      { kind: "user", key: "m1", text: "Earlier question" },
      {
        kind: "assistant",
        key: "m2",
        text: "Earlier answer",
        citations: [RETURNS, CLOAKROOM],
      },
      { kind: "assistant", key: "m3", text: "No sources" },
    ]);
    expect(state.announcement).toBe("");
  });

  it("A-cit1: announcementFor adds a path sentence with no cards", () => {
    expect(
      announcementFor("Reply.", 0, 0, 0, ["Tickets > Returning a ticket"]),
    ).toBe("Reply. From our house rules: Tickets, Returning a ticket.");
    expect(announcementFor("Reply.", 0, 0, 0, [])).toBe("Reply.");
  });

  it("A-cit2: announcementFor puts the card sentence before the paths", () => {
    expect(
      announcementFor("Reply.", 0, 1, 1, [
        "Tickets > Returning a ticket",
        "Visiting the theatre > Cloakroom",
      ]),
    ).toBe(
      "Reply. 1 ticket and a seat map shown. From our house rules: Tickets, Returning a ticket. From our house rules: Visiting the theatre, Cloakroom.",
    );
  });

  it("A-cit3: announcementFor says a repeated path once, in order of first citation", () => {
    expect(
      announcementFor("Reply.", 0, 0, 0, [
        "Visiting the theatre > Cloakroom",
        "Tickets > Returning a ticket",
        "Visiting the theatre > Cloakroom",
      ]),
    ).toBe(
      "Reply. From our house rules: Visiting the theatre, Cloakroom. From our house rules: Tickets, Returning a ticket.",
    );
  });
});

// US-16b (plan HC1-HC8; answers 4-7, R1, R3, R4; Decision log "US-16b
// details"): operator replies, the handoff group and the waiting status.
describe("handoff: operator replies and the waiting group (HC1-HC8)", () => {
  const NOTICE =
    "I've passed this to our duty manager. Their reply will appear here.";
  const TICKET = "0193a6f0-0000-7000-8000-0000000000d1";
  const OP1 = "0193a6f0-0000-7000-8000-0000000000e1";
  const OP2 = "0193a6f0-0000-7000-8000-0000000000e2";
  const OP3 = "0193a6f0-0000-7000-8000-0000000000e3";

  const HANDED_OFF: ChatInitial = {
    conversationId: CONV,
    status: "handed_off",
    handoffTicketId: TICKET,
    messages: [
      { id: "m1", role: "user", text: "I want to complain" },
      { id: "m2", role: "notice", text: NOTICE },
    ],
  };

  function setupHandoff(initial: ChatInitial = WITH_CONVERSATION) {
    const base = setup(initial);
    const onHandedOff = vi.fn();
    const onHandOffSend = vi.fn();
    const chat = createChatController(initial, {
      ...base.deps,
      onHandedOff,
      onHandOffSend,
    });
    return { ...base, chat, onHandedOff, onHandOffSend };
  }

  const poll = (
    patch: Partial<
      Parameters<ReturnType<typeof createChatController>["applyPoll"]>[0]
    > = {},
  ) => ({
    status: "handed_off" as const,
    handoffTicketId: TICKET,
    messages: [],
    ...patch,
  });

  it("HC1: a restored conversation keeps notice and operator rows in order, with its status and ticket id", () => {
    const { chat } = setupHandoff({
      ...HANDED_OFF,
      messages: [
        ...HANDED_OFF.messages,
        { id: OP1, role: "operator", text: "Hello, I'm sorry to hear that." },
        { id: "m4", role: "user", text: "Thank you" },
      ],
    });
    const state = chat.getState();
    expect(state.entries).toEqual([
      { kind: "user", key: "m1", text: "I want to complain" },
      { kind: "notice", key: "m2", text: NOTICE },
      { kind: "operator", key: OP1, text: "Hello, I'm sorry to hear that." },
      { kind: "user", key: "m4", text: "Thank you" },
    ]);
    expect(state.status).toBe("handed_off");
    expect(state.handoffTicketId).toBe(TICKET);
    // An operator reply after the latest notice: no waiting message.
    expect(handoffGroup(state)).toEqual({ waiting: false, ticketId: TICKET });
    // Nothing is announced on load.
    expect(state.noticeText).toBe("");
    expect(state.waitingText).toBe("");
    expect(state.announcement).toBe("");
  });

  it("HC1: with no operator reply after the latest notice the group is waiting", () => {
    const { chat } = setupHandoff({
      ...HANDED_OFF,
      messages: [
        { id: "m0", role: "notice", text: NOTICE },
        { id: OP1, role: "operator", text: "First handoff's reply" },
        ...HANDED_OFF.messages,
      ],
    });
    expect(handoffGroup(chat.getState())).toEqual({
      waiting: true,
      ticketId: TICKET,
    });
  });

  it("HC1: no group while the status is bot, closed, or not given", () => {
    for (const status of ["bot", "closed", undefined] as const) {
      const { chat } = setupHandoff({ ...HANDED_OFF, status });
      expect(handoffGroup(chat.getState())).toBeNull();
    }
    expect(setupHandoff(WITH_CONVERSATION).chat.getState().status).toBe("bot");
  });

  it("HC2: a streamed notice hands the chat off: the waiting status, the notice status, the group and one onHandedOff", async () => {
    const { chat, fetch, onHandedOff } = setupHandoff();
    fetch.mockResolvedValueOnce(
      eventsResponse([{ type: "notice", text: NOTICE }]),
    );
    await chat.send("I want to complain");
    const state = chat.getState();
    expect(state.status).toBe("handed_off");
    expect(state.noticeText).toBe(NOTICE);
    expect(state.waitingText).toBe(WAITING_MESSAGE);
    expect(state.announcement).toBe("");
    expect(handoffGroup(state)).toEqual({ waiting: true, ticketId: null });
    expect(onHandedOff).toHaveBeenCalledTimes(1);
  });

  it("HC2: the waiting message is the agreed text", () => {
    expect(WAITING_MESSAGE).toBe(
      "No one has replied yet. Your messages are saved for the duty manager.",
    );
  });

  it("HC2: a reply with a notice after done also hands off; only the reply is announced", async () => {
    const { chat, fetch, onHandedOff } = setupHandoff();
    fetch.mockResolvedValueOnce(
      eventsResponse([
        delta("One moment."),
        done(),
        { type: "notice", text: NOTICE },
      ]),
    );
    await chat.send("I want to complain");
    const state = chat.getState();
    expect(state.announcement).toBe("One moment.");
    expect(state.waitingText).toBe(WAITING_MESSAGE);
    expect(handoffGroup(state)).toEqual({ waiting: true, ticketId: null });
    expect(onHandedOff).toHaveBeenCalledTimes(1);
  });

  it("HC3: a poll appends operator replies in order, announces them once, sets the ticket id and clears the waiting status (R4)", async () => {
    const { chat, fetch } = setupHandoff();
    fetch.mockResolvedValueOnce(
      eventsResponse([{ type: "notice", text: NOTICE }]),
    );
    await chat.send("I want to complain");

    // A poll with no messages: the ticket id arrives, the waiting status stays.
    chat.applyPoll(poll());
    expect(chat.getState().waitingText).toBe(WAITING_MESSAGE);
    expect(chat.getState().announcement).toBe("");
    expect(handoffGroup(chat.getState())).toEqual({
      waiting: true,
      ticketId: TICKET,
    });

    chat.applyPoll(
      poll({
        messages: [
          { id: OP1, text: "Hello." },
          { id: OP2, text: "How can I help?" },
        ],
      }),
    );
    const state = chat.getState();
    expect(state.entries.slice(-2)).toEqual([
      { kind: "operator", key: OP1, text: "Hello." },
      { kind: "operator", key: OP2, text: "How can I help?" },
    ]);
    expect(state.announcement).toBe(
      "Duty manager: Hello. Duty manager: How can I help?",
    );
    expect(state.waitingText).toBe("");
    expect(state.noticeText).toBe(NOTICE);
    expect(handoffGroup(state)).toEqual({ waiting: false, ticketId: TICKET });
  });

  it("HC4: a reply already shown is not added or announced again", () => {
    const { chat } = setupHandoff(HANDED_OFF);
    chat.applyPoll(poll({ messages: [{ id: OP1, text: "Hello." }] }));
    expect(chat.getState().announcement).toBe("Duty manager: Hello.");
    chat.applyPoll(
      poll({
        messages: [
          { id: OP1, text: "Hello." },
          { id: OP2, text: "Anything else?" },
        ],
      }),
    );
    const state = chat.getState();
    expect(state.entries.filter((e) => e.kind === "operator")).toEqual([
      { kind: "operator", key: OP1, text: "Hello." },
      { kind: "operator", key: OP2, text: "Anything else?" },
    ]);
    expect(state.announcement).toBe("Duty manager: Anything else?");

    chat.applyPoll(poll({ messages: [{ id: OP2, text: "Anything else?" }] }));
    expect(chat.getState().entries).toHaveLength(state.entries.length);
  });

  it("HC5: status bot removes the group and keeps the notice and replies", () => {
    const { chat } = setupHandoff(HANDED_OFF);
    chat.applyPoll(poll({ messages: [{ id: OP1, text: "Hello." }] }));
    chat.applyPoll(poll({ status: "bot", handoffTicketId: null }));
    const state = chat.getState();
    expect(state.status).toBe("bot");
    expect(handoffGroup(state)).toBeNull();
    expect(state.entries.map((e) => e.kind)).toEqual([
      "user",
      "notice",
      "operator",
    ]);
  });

  it("HC5: status bot with new messages appends and announces them, then the group goes (R3)", () => {
    const { chat } = setupHandoff(HANDED_OFF);
    chat.applyPoll(
      poll({
        status: "bot",
        handoffTicketId: null,
        messages: [{ id: OP3, text: "All sorted. Goodbye." }],
      }),
    );
    const state = chat.getState();
    expect(state.entries.at(-1)).toEqual({
      kind: "operator",
      key: OP3,
      text: "All sorted. Goodbye.",
    });
    expect(state.announcement).toBe("Duty manager: All sorted. Goodbye.");
    expect(handoffGroup(state)).toBeNull();
  });

  it("HC6: a send while handed off keeps the user entry, adds no assistant entry, keeps the group and calls onHandOffSend", async () => {
    const { chat, fetch, onHandOffSend, onHandedOff } =
      setupHandoff(HANDED_OFF);
    const before = handoffGroup(chat.getState());
    fetch.mockResolvedValueOnce(
      eventsResponse([
        { type: "done", messageId: MESSAGE_ID, unsourced: false },
      ]),
    );
    await chat.send("Is anyone there?");
    const state = chat.getState();
    expect(isFailed(state)).toBe(false);
    expect(state.turn).toBeNull();
    expect(state.entries.at(-1)).toEqual({
      kind: "user",
      key: expect.any(String),
      text: "Is anyone there?",
    });
    expect(state.entries.some((e) => e.kind === "assistant")).toBe(false);
    expect(before).toEqual({ waiting: true, ticketId: TICKET });
    expect(handoffGroup(state)).toEqual(before);
    expect(onHandOffSend).toHaveBeenCalledTimes(1);
    expect(onHandedOff).not.toHaveBeenCalled();
  });

  it("HC6: a send in a bot conversation does not call onHandOffSend", async () => {
    const { chat, fetch, onHandOffSend } = setupHandoff();
    fetch.mockResolvedValueOnce(eventsResponse([delta("Answer"), done()]));
    await chat.send("Hello");
    expect(chat.getState().entries.at(-1)?.kind).toBe("assistant");
    expect(onHandOffSend).not.toHaveBeenCalled();
  });

  it("HC7: a limit notice never hands the chat off", async () => {
    const { chat, fetch, onHandedOff } = setupHandoff();
    fetch.mockResolvedValueOnce(
      jsonResponse(429, {
        notice: {
          kind: "visitor",
          text: noticeText("visitor", DEFAULT_LIMITS),
        },
      }),
    );
    await chat.send("Hello");
    const state = chat.getState();
    expect(state.noticeText).toBe(noticeText("visitor", DEFAULT_LIMITS));
    expect(state.waitingText).toBe("");
    expect(state.status).toBe("bot");
    expect(handoffGroup(state)).toBeNull();
    expect(onHandedOff).not.toHaveBeenCalled();
  });

  it("HC8: lastOperatorId is the last operator entry's key, or null", () => {
    expect(lastOperatorId(setupHandoff(HANDED_OFF).chat.getState())).toBeNull();
    const { chat } = setupHandoff({
      ...HANDED_OFF,
      messages: [
        ...HANDED_OFF.messages,
        { id: OP1, role: "operator", text: "One" },
        { id: "m5", role: "user", text: "Ok" },
      ],
    });
    expect(lastOperatorId(chat.getState())).toBe(OP1);
    chat.applyPoll(poll({ messages: [{ id: OP2, text: "Two" }] }));
    expect(lastOperatorId(chat.getState())).toBe(OP2);
  });
});

// Code review findings 1 and 3 (US-16b).
describe("handoff: review fixes (HC9, HC10)", () => {
  const NOTICE =
    "I've passed this to our duty manager. Their reply will appear here.";
  const TICKET = "0193a6f0-0000-7000-8000-0000000000d1";
  const OP1 = "0193a6f0-0000-7000-8000-0000000000e1";
  const NEW_CONV = "0193a6f0-0000-7000-8000-0000000000c9";
  const REPLIED: ChatInitial = {
    conversationId: CONV,
    status: "handed_off",
    handoffTicketId: TICKET,
    messages: [
      { id: "m1", role: "user", text: "I want to complain" },
      { id: "m2", role: "notice", text: NOTICE },
      { id: OP1, role: "operator", text: "Hello, how can I help?" },
    ],
  };

  it("HC9: after a 404 and a new conversation the cursor restarts at null; the old reply stays shown", async () => {
    const { chat, fetch } = setup(REPLIED);
    expect(lastOperatorId(chat.getState())).toBe(OP1);

    fetch.mockResolvedValueOnce(jsonResponse(404, { error: "Not found" }));
    await chat.send("Are you still there?");
    expect(isFailed(chat.getState())).toBe(true);
    expect(chat.getState().conversationId).toBeNull();
    expect(lastOperatorId(chat.getState())).toBeNull();

    fetch.mockResolvedValueOnce(
      eventsResponse([delta("Answer"), done()], NEW_CONV),
    );
    await chat.retry();
    const state = chat.getState();
    expect(state.conversationId).toBe(NEW_CONV);
    expect(lastOperatorId(state)).toBeNull();
    expect(state.entries).toContainEqual({
      kind: "operator",
      key: OP1,
      text: "Hello, how can I help?",
    });
  });

  it("HC10: a limit notice after an operator reply does not bring the waiting message back", async () => {
    const { chat, fetch } = setup(REPLIED);
    expect(handoffGroup(chat.getState())).toEqual({
      waiting: false,
      ticketId: TICKET,
    });
    fetch.mockResolvedValueOnce(
      jsonResponse(429, {
        notice: {
          kind: "visitor",
          text: noticeText("visitor", DEFAULT_LIMITS),
        },
      }),
    );
    await chat.send("Hello?");
    const state = chat.getState();
    // The limit notice is shown, after the reply.
    expect(state.entries.at(-1)).toMatchObject({
      kind: "notice",
      text: noticeText("visitor", DEFAULT_LIMITS),
    });
    expect(handoffGroup(state)?.waiting).toBe(false);
  });
});
