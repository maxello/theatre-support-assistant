import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "@/agent/events";
import {
  CHAT_ERROR,
  createChatController,
  isFailed,
  isReplying,
  showsChips,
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

  it("U11: ignores card, citation and tool events", async () => {
    const { chat, fetch } = setup(WITH_CONVERSATION);
    fetch.mockResolvedValueOnce(
      eventsResponse([
        { type: "tool_started", tool: "search_events" },
        { type: "tool_finished", tool: "search_events", status: "ok" },
        {
          type: "card",
          kind: "event",
          data: {
            eventId: "0193a0b2-0000-7000-8000-0000000000e1",
            title: "The Lantern Keeper",
            genre: "drama",
            hall: { key: "large", name: "Main Hall" },
            description: "A lighthouse keeper and a stranded sailor.",
            startsAt: "2027-03-27T19:30:00.000Z",
            priceFromPence: 2500,
          },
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
      { kind: "assistant", key: expect.any(String), text: "Answer" },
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
