import { describe, expect, it } from "vitest";
import {
  applyReply,
  applyStatusToQueue,
  categoryLabel,
  chatFact,
  confirmText,
  counterText,
  editDraft,
  filterQueue,
  isReplayOfOtherText,
  messageLabel,
  newDraft,
  operatorErrorText,
  pollAnnouncement,
  pollChanged,
  prettyJson,
  queueCountText,
  canRetryReply,
  readOperatorResponse,
  ticketFromSearch,
  replyBox,
  resolvedText,
  statusLabel,
  toolCallsSummary,
  typeLabel,
  type MessageView,
  type OperatorPoll,
  type QueueRow,
  type TicketView,
  type ToolCallView,
} from "./operator-panel-state";

// US-17b AC4, AC5, AC6, AC7 (Decision log "US-17b details", "US-17b plan
// answers"; DESIGN.md §5.15): the panel's rules as pure functions.

const NOW = "2026-07-15T10:00:00.000Z";
const minutesAgo = (n: number) =>
  new Date(new Date(NOW).getTime() - n * 60_000).toISOString();

const row = (overrides: Partial<QueueRow>): QueueRow => ({
  id: "0193a6f0-0000-7000-8000-000000000001",
  type: "ticket",
  status: "open",
  category: "other",
  subject: "A subject",
  customerName: "Emma Carter",
  operatorName: null,
  createdAt: minutesAgo(5),
  ...overrides,
});

const QUEUE: QueueRow[] = [
  row({ id: "0193a6f0-0000-7000-8000-000000000001", type: "handoff" }),
  row({ id: "0193a6f0-0000-7000-8000-000000000002", type: "ticket" }),
  row({
    id: "0193a6f0-0000-7000-8000-000000000003",
    type: "ticket",
    status: "in_progress",
  }),
  row({
    id: "0193a6f0-0000-7000-8000-000000000004",
    type: "handoff",
    status: "resolved",
  }),
];

const message = (overrides: Partial<MessageView>): MessageView => ({
  id: "0193a6f0-0000-7000-8000-0000000000a1",
  role: "user",
  text: "Hello",
  createdAt: minutesAgo(10),
  citations: [],
  unsourced: false,
  toolCalls: [],
  ...overrides,
});

const view = (
  ticket: Partial<TicketView["ticket"]>,
  conversation: TicketView["conversation"] = {
    status: "handed_off",
    messages: [message({})],
  },
): TicketView => ({
  ticket: {
    id: "0193a6f0-0000-7000-8000-000000000001",
    type: "handoff",
    status: "open",
    category: "other",
    subject: "I'd like to talk to a person",
    reason: "I'd like to talk to a person",
    summaryEn: "The customer asks for a person.",
    originalText: "I'd like to talk to a person.",
    createdAt: minutesAgo(6),
    customerName: "Emma Carter",
    operatorName: null,
    resolvedAt: null,
    ...ticket,
  },
  conversation,
});

const operatorReplies = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    message({
      id: `0193a6f0-0000-7000-8000-0000000001${String(i).padStart(2, "0")}`,
      role: "operator",
      text: `Reply ${i}`,
    }),
  );

const call = (overrides: Partial<ToolCallView>): ToolCallView => ({
  tool: "search_faq",
  input: { query: "returns" },
  result: { results: [] },
  isError: false,
  startedAt: minutesAgo(9),
  durationMs: 412,
  ...overrides,
});

describe("queue filters and count", () => {
  it("keeps the API's order and filters by status and type", () => {
    expect(filterQueue(QUEUE, { status: "all", type: "all" })).toEqual(QUEUE);
    expect(
      filterQueue(QUEUE, { status: "open", type: "all" }).map((t) => t.id),
    ).toEqual([QUEUE[0].id, QUEUE[1].id]);
    expect(
      filterQueue(QUEUE, { status: "all", type: "handoff" }).map((t) => t.id),
    ).toEqual([QUEUE[0].id, QUEUE[3].id]);
    expect(filterQueue(QUEUE, { status: "resolved", type: "ticket" })).toEqual(
      [],
    );
  });

  it("words the count as '· N of M'", () => {
    expect(queueCountText(2, 4)).toBe("· 2 of 4");
    expect(queueCountText(0, 0)).toBe("· 0 of 0");
  });
});

describe("labels", () => {
  it("names statuses, types and categories in words", () => {
    expect(statusLabel("open")).toBe("Open");
    expect(statusLabel("in_progress")).toBe("In progress");
    expect(statusLabel("resolved")).toBe("Resolved");
    expect(typeLabel("handoff")).toBe("Handoff");
    expect(typeLabel("ticket")).toBe("Support ticket");
    expect(categoryLabel("tickets")).toBe("Tickets");
    expect(categoryLabel("accessibility")).toBe("Accessibility");
    expect(categoryLabel("lost_property")).toBe("Lost property");
    expect(categoryLabel("complaint")).toBe("Complaint");
    expect(categoryLabel("other")).toBe("Other");
  });

  it("labels each speaker (Decision log 'US-17b details' (6))", () => {
    expect(messageLabel("user")).toBe("Customer");
    expect(messageLabel("assistant")).toBe("Box office");
    expect(messageLabel("operator")).toBe("Duty manager");
    expect(messageLabel("notice")).toBe("Notice to the customer");
  });
});

describe("chatFact", () => {
  it("follows the conversation's status; a seed copy or closed chat is 'None'", () => {
    expect(chatFact(view({}))).toBe("Waiting for staff");
    expect(chatFact(view({}, { status: "bot", messages: [] }))).toBe(
      "With the assistant",
    );
    expect(chatFact(view({}, { status: "closed", messages: [] }))).toBe("None");
    expect(chatFact(view({ type: "ticket" }, null))).toBe("None");
  });
});

describe("replyBox", () => {
  it("shows only on an unresolved handoff with a live, not closed conversation", () => {
    expect(replyBox(view({}), 10).shown).toBe(true);
    expect(replyBox(view({ status: "in_progress" }), 10).shown).toBe(true);
    expect(replyBox(view({ status: "resolved" }), 10).shown).toBe(false);
    expect(replyBox(view({ type: "ticket" }), 10).shown).toBe(false);
    expect(replyBox(view({}, null), 10).shown).toBe(false);
    expect(
      replyBox(view({}, { status: "closed", messages: [] }), 10).shown,
    ).toBe(false);
  });

  it("counts operator replies and is at the limit at 10 of 10", () => {
    const nine = view(
      {},
      {
        status: "handed_off",
        messages: [message({}), ...operatorReplies(9)],
      },
    );
    expect(replyBox(nine, 10)).toEqual({
      shown: true,
      replies: 9,
      atLimit: false,
    });
    const ten = view(
      {},
      {
        status: "handed_off",
        messages: [message({}), ...operatorReplies(10)],
      },
    );
    expect(replyBox(ten, 10)).toEqual({
      shown: true,
      replies: 10,
      atLimit: true,
    });
  });
});

describe("counterText", () => {
  it("shows characters of 1000 and replies of the cap", () => {
    expect(counterText(0, 0, 10)).toBe(
      "0 of 1000 characters · 0 of 10 replies",
    );
    expect(counterText(12, 3, 10)).toBe(
      "12 of 1000 characters · 3 of 10 replies",
    );
  });
});

describe("tool calls", () => {
  it("summarises the count and names, singular and plural, with an error flag", () => {
    expect(toolCallsSummary([call({})])).toEqual({
      text: "1 tool call: search_faq",
      hasError: false,
    });
    expect(
      toolCallsSummary([
        call({ isError: true }),
        call({ tool: "create_support_ticket" }),
      ]),
    ).toEqual({
      text: "2 tool calls: search_faq, create_support_ticket",
      hasError: true,
    });
  });

  it("pretty-prints JSON with two spaces", () => {
    expect(prettyJson({ query: "returns", top: [1] })).toBe(
      '{\n  "query": "returns",\n  "top": [\n    1\n  ]\n}',
    );
    expect(prettyJson(null)).toBe("null");
  });
});

describe("resolve wording", () => {
  it("has its own confirm sentence for a handoff and a support ticket", () => {
    expect(confirmText("handoff")).toBe(
      "Resolve this handoff? The conversation goes back to the assistant, and a resolved ticket cannot be reopened.",
    );
    expect(confirmText("ticket")).toBe(
      "Resolve this ticket? A resolved ticket cannot be reopened.",
    );
  });

  it("says who resolved it and when; a handoff adds that the chat is back with the assistant", () => {
    expect(
      resolvedText(
        { type: "ticket", resolvedAt: minutesAgo(6), operatorName: "Sam Reed" },
        NOW,
      ),
    ).toBe("Resolved 6 minutes ago by Sam Reed.");
    expect(
      resolvedText(
        {
          type: "handoff",
          resolvedAt: minutesAgo(0),
          operatorName: "Sam Reed",
        },
        NOW,
      ),
    ).toBe(
      "Resolved just now by Sam Reed. The conversation is back with the assistant.",
    );
  });
});

describe("readOperatorResponse", () => {
  it("is ok for 200 and 201, with the body", () => {
    expect(readOperatorResponse(200, { a: 1 })).toEqual({
      kind: "ok",
      body: { a: 1 },
    });
    expect(readOperatorResponse(201, { a: 2 })).toEqual({
      kind: "ok",
      body: { a: 2 },
    });
  });

  it("classifies 401, 404 and 409 with each known code", () => {
    expect(readOperatorResponse(401, { error: "Unauthorized" })).toEqual({
      kind: "unauthorized",
    });
    expect(readOperatorResponse(404, { error: "Not found" })).toEqual({
      kind: "not_found",
    });
    for (const code of [
      "reply_not_allowed",
      "ticket_resolved",
      "invalid_transition",
      "reply_limit",
    ] as const) {
      expect(readOperatorResponse(409, { error: "x", code })).toEqual({
        kind: "conflict",
        code,
      });
    }
  });

  it("is retryable on a network error or 5xx, and failed otherwise", () => {
    expect(readOperatorResponse(null, null)).toEqual({ kind: "retryable" });
    expect(readOperatorResponse(500, { error: "x" })).toEqual({
      kind: "retryable",
    });
    expect(readOperatorResponse(503, null)).toEqual({ kind: "retryable" });
    expect(readOperatorResponse(400, { error: "x" })).toEqual({
      kind: "failed",
    });
    expect(readOperatorResponse(409, { error: "x", code: "other" })).toEqual({
      kind: "failed",
    });
    expect(readOperatorResponse(409, "not json")).toEqual({ kind: "failed" });
  });
});

describe("operatorErrorText", () => {
  it("words each error as 'US-17b details' (4)", () => {
    expect(operatorErrorText({ kind: "conflict", code: "reply_limit" })).toBe(
      "This conversation already has 10 replies, the most the demo allows.",
    );
    for (const code of [
      "reply_not_allowed",
      "ticket_resolved",
      "invalid_transition",
    ] as const) {
      expect(operatorErrorText({ kind: "conflict", code })).toBe(
        "This ticket has changed. Refresh to see its current state.",
      );
    }
    expect(operatorErrorText({ kind: "retryable" })).toBe(
      "Something went wrong on our side. Please try again.",
    );
    expect(operatorErrorText({ kind: "failed" })).toBe(
      "Something went wrong on our side. Please try again.",
    );
  });

  it("has no sentence where the panel does something else, or on success", () => {
    expect(operatorErrorText({ kind: "unauthorized" })).toBeNull();
    expect(operatorErrorText({ kind: "not_found" })).toBeNull();
    expect(operatorErrorText({ kind: "ok", body: {} })).toBeNull();
  });
});

// US-17b preview fixes (round 3), V2: "Try again" for the generic failure only.
describe("canRetryReply", () => {
  it("offers a retry for a network error, a 5xx, another 4xx and an unreadable success", () => {
    expect(canRetryReply({ kind: "retryable" })).toBe(true);
    expect(canRetryReply({ kind: "failed" })).toBe(true);
    expect(canRetryReply({ kind: "ok", body: "not a reply" })).toBe(true);
  });

  it("offers none for a 409", () => {
    // Positive anchor.
    expect(canRetryReply({ kind: "retryable" })).toBe(true);
    for (const code of [
      "reply_not_allowed",
      "ticket_resolved",
      "invalid_transition",
      "reply_limit",
    ] as const) {
      expect(canRetryReply({ kind: "conflict", code })).toBe(false);
    }
  });
});

// US-17b preview fixes (round 3), V1.
describe("ticketFromSearch", () => {
  const id = "0193a6f0-0000-7000-8000-000000000001";

  it("reads the ticket the URL names", () => {
    expect(ticketFromSearch(`?ticket=${id}`)).toEqual({ kind: "id", id });
    expect(ticketFromSearch(`?a=1&ticket=${id}`)).toEqual({ kind: "id", id });
  });

  it("says none without the parameter", () => {
    expect(ticketFromSearch("")).toEqual({ kind: "none" });
    expect(ticketFromSearch("?a=1")).toEqual({ kind: "none" });
  });

  it("calls an empty, invalid or repeated value malformed, as the server does", () => {
    for (const search of [
      "?ticket=",
      "?ticket=not-a-ticket",
      `?ticket=${id}&ticket=${id}`,
    ]) {
      expect(ticketFromSearch(search)).toEqual({ kind: "malformed" });
    }
  });
});

describe("draft", () => {
  it("keeps one clientMessageId per draft while it is edited", () => {
    const draft = newDraft("0193a6f0-0000-7000-8000-0000000000d1");
    expect(draft).toEqual({
      text: "",
      clientMessageId: "0193a6f0-0000-7000-8000-0000000000d1",
    });
    const edited = editDraft(editDraft(draft, "Hello"), "Hello there");
    expect(edited).toEqual({
      text: "Hello there",
      clientMessageId: "0193a6f0-0000-7000-8000-0000000000d1",
    });
  });
});

describe("applyReply", () => {
  const reply = {
    message: {
      id: "0193a6f0-0000-7000-8000-0000000000f1",
      role: "operator" as const,
      text: "Good evening.",
      createdAt: minutesAgo(0),
    },
    ticket: { status: "in_progress" as const, operatorName: "Sam Reed" },
  };

  it("appends the reply and takes status and operator from the response", () => {
    const next = applyReply(view({}), reply);
    const messages = next.conversation!.messages;
    expect(messages).toHaveLength(2);
    expect(messages[1]).toEqual({
      id: reply.message.id,
      role: "operator",
      text: "Good evening.",
      createdAt: reply.message.createdAt,
      citations: [],
      unsourced: false,
      toolCalls: [],
    });
    expect(next.ticket.status).toBe("in_progress");
    expect(next.ticket.operatorName).toBe("Sam Reed");
  });

  it("adds a replayed reply only once", () => {
    const once = applyReply(view({}), reply);
    const twice = applyReply(once, reply);
    expect(twice.conversation!.messages).toHaveLength(2);
  });
});

describe("isReplayOfOtherText", () => {
  const stored = (text: string) => ({
    message: {
      id: "0193a6f0-0000-7000-8000-0000000000f1",
      role: "operator" as const,
      text,
      createdAt: minutesAgo(0),
    },
    ticket: { status: "in_progress" as const, operatorName: "Sam Reed" },
  });

  it("is true when the stored reply has another text", () => {
    expect(isReplayOfOtherText(stored("First."), "Second.")).toBe(true);
    expect(isReplayOfOtherText(stored("First."), "  Second.\n")).toBe(true);
    expect(isReplayOfOtherText(stored("First."), "First. And more.")).toBe(
      true,
    );
  });

  it("is false for the same text, also with whitespace around it", () => {
    expect(isReplayOfOtherText(stored("First."), "First.")).toBe(false);
    expect(isReplayOfOtherText(stored("First."), " \n First.\t\n")).toBe(false);
  });

  it("compares whitespace inside the text", () => {
    expect(isReplayOfOtherText(stored("One\ntwo"), "One two")).toBe(true);
    expect(isReplayOfOtherText(stored("One\ntwo"), "One\ntwo\n")).toBe(false);
  });
});

describe("applyStatusToQueue", () => {
  it("updates only that row's status and operator, keeping the order", () => {
    const next = applyStatusToQueue(QUEUE, QUEUE[1].id, {
      status: "resolved",
      operatorName: "Sam Reed",
    });
    expect(next.map((t) => t.id)).toEqual(QUEUE.map((t) => t.id));
    expect(next[1]).toEqual({
      ...QUEUE[1],
      status: "resolved",
      operatorName: "Sam Reed",
    });
    expect(next[0]).toEqual(QUEUE[0]);
  });
});

// US-17c (Decision log "US-17c scope"): what counts as a change, and what a
// poll announces.
describe("polling: what counts as a change", () => {
  const shownView = view({});
  const poll = (patch: Partial<OperatorPoll> = {}): OperatorPoll => ({
    queue: structuredClone(QUEUE),
    ticket: { kind: "view", view: structuredClone(shownView) },
    ...patch,
  });
  const shown = { queue: QUEUE, view: shownView };
  const viewPoll = (changed: TicketView) =>
    poll({ ticket: { kind: "view", view: changed } });

  it("equal data is no change", () => {
    expect(pollChanged(shown, poll())).toBe(false);
    expect(
      pollChanged(
        { queue: QUEUE, view: null },
        poll({ ticket: { kind: "none" } }),
      ),
    ).toBe(false);
  });

  it("a new row, a gone row, another order or another status is a change", () => {
    const changes: QueueRow[][] = [
      [row({ id: "0193a6f0-0000-7000-8000-000000000009" }), ...QUEUE],
      QUEUE.slice(1),
      [...QUEUE].reverse(),
      [{ ...QUEUE[0], status: "in_progress" }, ...QUEUE.slice(1)],
    ];
    for (const queue of changes) {
      expect(pollChanged(shown, poll({ queue }))).toBe(true);
    }
  });

  it("a new message, ticket status or conversation status in the open ticket is a change", () => {
    const messages = [
      message({}),
      message({ id: "0193a6f0-0000-7000-8000-0000000000a2" }),
    ];
    for (const changed of [
      view({}, { status: "handed_off", messages }),
      view({ status: "resolved" }),
      view({}, { status: "bot", messages: [message({})] }),
    ]) {
      expect(pollChanged(shown, viewPoll(changed))).toBe(true);
    }
  });

  it("a ticket that is not found, or that loads into an empty column, is a change", () => {
    expect(
      pollChanged(
        shown,
        poll({ ticket: { kind: "not_found", id: shownView.ticket.id } }),
      ),
    ).toBe(true);
    expect(pollChanged({ queue: QUEUE, view: null }, poll())).toBe(true);
  });

  it("a failed ticket request is no change by itself; the queue still counts", () => {
    const failed = { ticket: { kind: "failed" } } as const;
    expect(pollChanged(shown, poll(failed))).toBe(false);
    expect(pollChanged(shown, poll({ ...failed, queue: QUEUE.slice(1) }))).toBe(
      true,
    );
  });
});

describe("polling: announcements", () => {
  const id = (n: number) => `0193a6f0-0000-7000-8000-0000000002${n}0`;
  const withMessages = (...messages: MessageView[]) =>
    view({}, { status: "handed_off", messages: [message({}), ...messages] });
  const shownView = withMessages();
  const seen = new Set(QUEUE.map((t) => t.id));
  const NEW_MESSAGE = "New message from Emma Carter.";
  const NEW_TICKET = "New ticket in the queue.";
  const newRow = row({ id: id(9) });
  const announce = (
    polled: TicketView,
    queue: QueueRow[] = QUEUE,
    from: TicketView | null = shownView,
  ) =>
    pollAnnouncement(
      from,
      { queue, ticket: { kind: "view", view: polled } },
      seen,
    );

  it("a new customer message is announced with the name, once for several", () => {
    expect(announce(withMessages(message({ id: id(1) })))).toBe(NEW_MESSAGE);
    expect(
      announce(withMessages(message({ id: id(1) }), message({ id: id(2) }))),
    ).toBe(NEW_MESSAGE);
  });

  it("nothing for a known message or for operator, assistant and notice rows", () => {
    expect(announce(shownView)).toBe("");
    for (const role of ["operator", "assistant", "notice"] as const) {
      expect(announce(withMessages(message({ id: id(1), role })))).toBe("");
    }
  });

  it("nothing for a ticket the column did not show yet", () => {
    const polled = withMessages(message({ id: id(1) }));
    expect(announce(polled, QUEUE, null)).toBe("");
    const other = view({ id: id(8) });
    expect(announce(polled, QUEUE, other)).toBe("");
  });

  it("a ticket id not seen before is announced, once for several", () => {
    expect(announce(shownView, [newRow, ...QUEUE])).toBe(NEW_TICKET);
    expect(announce(shownView, [newRow, row({ id: id(7) }), ...QUEUE])).toBe(
      NEW_TICKET,
    );
  });

  it("a seen ticket is not announced, also when it was gone from the queue", () => {
    expect(announce(shownView, QUEUE)).toBe("");
    expect(announce(shownView, [QUEUE[0]])).toBe("");
  });

  it("a message and a ticket in one poll announce both", () => {
    expect(
      announce(withMessages(message({ id: id(1) })), [newRow, ...QUEUE]),
    ).toBe(`${NEW_MESSAGE} ${NEW_TICKET}`);
  });

  it("the queue is announced without a ticket, with a failed and with a missing one", () => {
    for (const ticket of [
      { kind: "none" },
      { kind: "failed" },
      { kind: "not_found", id: shownView.ticket.id },
    ] as const) {
      expect(
        pollAnnouncement(shownView, { queue: [newRow], ticket }, seen),
      ).toBe(NEW_TICKET);
    }
  });
});
