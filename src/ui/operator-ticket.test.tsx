import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  MessageView,
  TicketView,
  ToolCallView,
} from "./operator-panel-state";
import {
  OPERATOR_FOCUS_IDS,
  OperatorTicketPane,
  type OperatorTicketPaneProps,
  type TicketPaneState,
} from "./operator-ticket";

// US-17b AC3, AC5, AC6, AC7, AC10 (DESIGN.md §5.15 "Ticket pane"; Decision
// log "Operator panel look", "US-17b details", "US-17b plan answers"):
// server markup of the ticket pane in each state.

const NOW = "2026-07-15T10:00:00.000Z"; // 11:00 in London
const minutesAgo = (n: number) =>
  new Date(new Date(NOW).getTime() - n * 60_000).toISOString();

const call = (overrides: Partial<ToolCallView>): ToolCallView => ({
  tool: "search_faq",
  input: { query: "Can I return a ticket?" },
  result: { results: [{ id: "tickets#returning-0" }] },
  isError: false,
  startedAt: "2026-07-15T09:51:07.000Z", // 10:51:07 in London
  durationMs: 412,
  ...overrides,
});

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

const MESSAGES: MessageView[] = [
  message({
    id: "0193a6f0-0000-7000-8000-0000000000a1",
    role: "user",
    text: "Can I return my ticket?",
    createdAt: "2026-07-15T09:50:00.000Z",
  }),
  message({
    id: "0193a6f0-0000-7000-8000-0000000000a2",
    role: "assistant",
    text: "Yes, up to 48 hours before.",
    createdAt: "2026-07-15T09:51:00.000Z",
    citations: [
      {
        chunkId: "tickets#returning-0",
        sectionPath: "Tickets > Returning a ticket",
        quote: "You can return a ticket up to **48 hours** before.",
      },
    ],
    toolCalls: [call({})],
  }),
  message({
    id: "0193a6f0-0000-7000-8000-0000000000a3",
    role: "assistant",
    text: "Lost property is kept for a month.",
    createdAt: "2026-07-15T09:52:00.000Z",
    unsourced: true,
    toolCalls: [
      call({
        isError: true,
        result: { error: "The search did not finish in time." },
        durationMs: 5000,
      }),
      call({
        tool: "create_support_ticket",
        input: { category: "lost_property" },
        result: { ticket: { status: "open" } },
        durationMs: 140,
      }),
    ],
  }),
  message({
    id: "0193a6f0-0000-7000-8000-0000000000a4",
    role: "user",
    text: "I'd like to talk to a person.",
    createdAt: "2026-07-15T09:53:00.000Z",
  }),
  message({
    id: "0193a6f0-0000-7000-8000-0000000000a5",
    role: "notice",
    text: "I've passed this to our duty manager. Their reply will appear here.",
    createdAt: "2026-07-15T09:54:00.000Z",
    toolCalls: [
      call({
        tool: "handoff_to_human",
        input: { reason: "A person" },
        result: { handedOff: true },
        durationMs: 96,
      }),
    ],
  }),
  message({
    id: "0193a6f0-0000-7000-8000-0000000000a6",
    role: "operator",
    text: "Good evening.\nHow can I help?",
    createdAt: "2026-07-15T09:55:00.000Z",
  }),
];

const view = (
  ticket: Partial<TicketView["ticket"]> = {},
  conversation: TicketView["conversation"] = {
    status: "handed_off",
    messages: MESSAGES,
  },
): TicketView => ({
  ticket: {
    id: "0193a6f0-0000-7000-8000-000000000001",
    type: "handoff",
    status: "open",
    category: "other",
    subject: "A person, please",
    reason: "A person, please",
    summaryEn: "The customer asks to talk to a person.",
    originalText: "I'd like to talk to a person.",
    createdAt: minutesAgo(6),
    customerName: "Emma Carter",
    operatorName: null,
    resolvedAt: null,
    ...ticket,
  },
  conversation,
});

const SEED_COPY = view(
  {
    type: "ticket",
    category: "lost_property",
    subject: "Scarf left in the balcony",
    reason: null,
    customerName: "Box Office Customer",
  },
  null,
);

const noop = () => {};
const render = (
  state: TicketPaneState,
  overrides: Partial<OperatorTicketPaneProps> = {},
) =>
  renderToStaticMarkup(
    <OperatorTicketPane
      state={state}
      now={NOW}
      maxReplies={10}
      loading={false}
      loadFailed={false}
      onRetryLoad={noop}
      onBackToQueue={noop}
      confirming={false}
      actionBusy={false}
      actionError={null}
      onMarkInProgress={noop}
      onResolve={noop}
      onConfirmResolve={noop}
      onCancelResolve={noop}
      draft=""
      onDraftChange={noop}
      sending={false}
      replyError={null}
      replySent={false}
      onSend={noop}
      {...overrides}
    />,
  );
const renderView = (
  v: TicketView,
  overrides: Partial<OperatorTicketPaneProps> = {},
) => render({ kind: "view", view: v }, overrides);

// Visible text: aria-hidden parts dropped, tags removed, entities decoded,
// spaces collapsed.
const text = (html: string | undefined) =>
  (html ?? "")
    .replace(/<([a-z]+)[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/\1>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

const all = (html: string | undefined, tag: string) =>
  (html ?? "").match(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>`, "g")) ??
  [];
const buttonTexts = (html: string) => all(html, "button").map(text);
const byId = (html: string, id: string) =>
  html.match(new RegExp(`<([a-z0-9]+)\\b[^>]*\\bid="${id}"[^>]*>`))?.[0];
// The sentence opens an element with role="status" (only opening tags
// between them), as the §5.10 error recipe does.
const insideStatus = (html: string, sentence: string) => {
  const at = html.indexOf(sentence);
  return /<[a-z]+\b[^>]*role="status"[^>]*>(?:\s*<[a-z][^>]*>)*\s*$/.test(
    html.slice(0, at),
  );
};
const facts = (html: string) => {
  const dl = all(html, "dl")[0] ?? "";
  const dts = all(dl, "dt").map(text);
  const dds = all(dl, "dd").map(text);
  return Object.fromEntries(dts.map((dt, i) => [dt, dds[i]]));
};
// The conversation's messages: the blocks after its h3, one per <li>.
const conversationItems = (html: string) => {
  const start = html.indexOf(">Conversation</h3>");
  return all(html.slice(start), "li").filter((li) =>
    / · \d\d:\d\d/.test(text(li)),
  );
};

describe("ticket head and facts", () => {
  it("labels a handoff's title 'Reason' and a support ticket's 'Subject'; the title is a focus target", () => {
    const handoff = renderView(view());
    const h2 = all(handoff, "h2")[0];
    expect(text(h2)).toBe("A person, please");
    expect(h2).toContain(`id="${OPERATOR_FOCUS_IDS.title}"`);
    expect(h2).toContain('tabindex="-1"');
    expect(text(handoff)).toMatch(/Open Handoff Other Reason A person, please/);

    const ticket = renderView(SEED_COPY);
    expect(text(ticket)).toMatch(
      /Open Support ticket Lost property Subject Scarf left in the balcony/,
    );
    expect(text(ticket)).not.toContain("Reason");
  });

  it("lists Customer, Opened (relative), Operator and Chat", () => {
    expect(facts(renderView(view()))).toEqual({
      Customer: "Emma Carter",
      Opened: "6 minutes ago",
      Operator: "Not taken yet",
      Chat: "Waiting for staff",
    });
    expect(
      facts(
        renderView(view({ status: "in_progress", operatorName: "Sam Reed" })),
      ),
    ).toMatchObject({ Operator: "Sam Reed" });
    expect(facts(renderView(SEED_COPY))).toMatchObject({ Chat: "None" });
    expect(
      facts(renderView(view({}, { status: "bot", messages: MESSAGES }))),
    ).toMatchObject({ Chat: "With the assistant" });
  });

  it("shows the summary and the customer's words as a blockquote", () => {
    const html = renderView(view());
    expect(text(html)).toContain(
      "Summary The customer asks to talk to a person.",
    );
    expect(text(html)).toContain("Customer's words");
    expect(text(all(html, "blockquote")[0])).toBe(
      "I'd like to talk to a person.",
    );
  });

  it("has a 'Queue' back button with a hidden arrow, hidden from lg", () => {
    const html = renderView(view());
    const back = all(html, "button")[0];
    expect(text(back)).toBe("Queue");
    expect(back).toMatch(/<span[^>]*aria-hidden="true"[^>]*>←/);
    expect(back).toMatch(/class="[^"]*\blg:hidden\b/);
    expect(back).toMatch(/class="[^"]*\btext-button\b/);
  });

  // US-17b preview fixes (round 2), U5.
  it("keeps the 'Queue' back button at the start of its line", () => {
    const back = all(renderView(view()), "button")[0];
    expect(text(back)).toBe("Queue");
    expect(back).toMatch(/class="[^"]*\bself-start\b/);
  });
});

describe("status actions", () => {
  it("offers 'Mark in progress' only while open, and 'Resolve'", () => {
    const open = renderView(view());
    expect(buttonTexts(open)).toEqual(
      expect.arrayContaining(["Mark in progress", "Resolve"]),
    );
    expect(byId(open, OPERATOR_FOCUS_IDS.resolve)).toMatch(/^<button\b/);
    const progress = renderView(view({ status: "in_progress" }));
    expect(buttonTexts(progress)).toContain("Resolve");
    expect(buttonTexts(progress)).not.toContain("Mark in progress");
  });

  it("swaps the actions for the confirm step in place", () => {
    const handoff = renderView(view(), { confirming: true });
    expect(text(handoff)).toContain(
      "Resolve this handoff? The conversation goes back to the assistant, and a resolved ticket cannot be reopened.",
    );
    expect(buttonTexts(handoff)).toEqual(
      expect.arrayContaining(["Resolve", "Cancel"]),
    );
    expect(buttonTexts(handoff)).not.toContain("Mark in progress");
    const cancel = byId(handoff, OPERATOR_FOCUS_IDS.cancel) ?? "";
    expect(cancel).toMatch(/^<button\b/);
    expect(cancel).toMatch(/class="[^"]*\btext-button\b/);

    const ticket = renderView(SEED_COPY, { confirming: true });
    expect(text(ticket)).toContain(
      "Resolve this ticket? A resolved ticket cannot be reopened.",
    );
    expect(text(renderView(view()))).not.toContain("Resolve this");
  });

  it("shows who resolved it and when, and no actions", () => {
    const handoff = renderView(
      view(
        {
          status: "resolved",
          operatorName: "Sam Reed",
          resolvedAt: minutesAgo(6),
        },
        { status: "bot", messages: MESSAGES },
      ),
    );
    expect(text(handoff)).toContain(
      "Resolved 6 minutes ago by Sam Reed. The conversation is back with the assistant.",
    );
    expect(buttonTexts(handoff)).not.toContain("Resolve");
    expect(buttonTexts(handoff)).not.toContain("Mark in progress");

    const ticket = renderView({
      ...SEED_COPY,
      ticket: {
        ...SEED_COPY.ticket,
        status: "resolved",
        operatorName: "Sam Reed",
        resolvedAt: minutesAgo(120),
      },
    });
    expect(text(ticket)).toContain("Resolved 2 hours ago by Sam Reed.");
    expect(text(ticket)).not.toContain("back with the assistant");
  });

  it("shows an action error as a status above the actions, which stay", () => {
    const sentence =
      "This ticket has changed. Refresh to see its current state.";
    const html = renderView(view(), { actionError: sentence });
    const status = html.indexOf(sentence);
    expect(status).toBeGreaterThan(-1);
    expect(insideStatus(html, sentence)).toBe(true);
    expect(status).toBeLessThan(html.indexOf(">Mark in progress<"));
    expect(buttonTexts(html)).toContain("Resolve");
    expect(text(renderView(view()))).not.toContain(sentence);
  });

  it("disables the actions while one runs", () => {
    const html = renderView(view(), { actionBusy: true });
    const resolve = byId(html, OPERATOR_FOCUS_IDS.resolve) ?? "";
    expect(resolve).toMatch(/\bdisabled=""/);
  });
});

describe("conversation", () => {
  it("labels each message with its speaker and London time, in stored order", () => {
    const html = renderView(view());
    expect(all(html, "h3").map(text)).toContain("Conversation");
    const items = conversationItems(html).map(
      (li) => text(li).match(/^[A-Za-z ]+ · \d\d:\d\d/)?.[0],
    );
    expect(items).toEqual([
      "Customer · 10:50",
      "Box office · 10:51",
      "Box office · 10:52",
      "Customer · 10:53",
      "Notice to the customer · 10:54",
      "Duty manager · 10:55",
    ]);
  });

  // US-17b preview fixes (round 2, review item 3): label style is Inter;
  // an h3 takes Prata from the base layer unless set (DESIGN.md §5.15).
  it("sets the Conversation heading and the composer's label in Inter", () => {
    const h3s = all(renderView(view()), "h3");
    const conversation = h3s.find((h3) => text(h3) === "Conversation") ?? "";
    const reply = h3s.find((h3) => text(h3) === "Reply to Emma Carter") ?? "";
    expect(conversation).toMatch(/class="[^"]*\bfont-sans\b/);
    expect(reply).toMatch(/class="[^"]*\bfont-sans\b/);
  });

  it("keeps line breaks in message text", () => {
    const html = renderView(view());
    const operator = conversationItems(html)[5];
    expect(operator).toContain("Good evening.\nHow can I help?");
    expect(operator).toMatch(/class="[^"]*\bwhitespace-pre-wrap\b/);
  });

  it("shows citations as 'From our house rules' with the path and the quote", () => {
    const reply = conversationItems(renderView(view()))[1];
    const figure = all(reply, "figure")[0] ?? "";
    expect(figure).toContain('lang="en"');
    expect(text(figure)).toBe(
      "From our house rules Tickets · Returning a ticket You can return a ticket up to 48 hours before.",
    );
    expect(figure).toMatch(/<strong[^>]*>48 hours<\/strong>/);
  });

  // US-17b preview fixes (round 2), U1 (DESIGN.md §5.15 "Conversation").
  it("shows the conversation as the customer saw it: the customer on the right, staff on the left, the notice on the pinstripe", () => {
    const items = conversationItems(renderView(view()));
    const open = (li: string | undefined) =>
      (li ?? "").match(/^<li\b[^>]*>/)?.[0] ?? "";
    for (const customer of [items[0], items[3]]) {
      expect(open(customer)).toMatch(/class="[^"]*\bself-end\b/);
      expect(open(customer)).toMatch(/class="[^"]*\bborder-r\b/);
      expect(open(customer)).toMatch(/class="[^"]*\btext-right\b/);
    }
    for (const staff of [items[1], items[2], items[5]]) {
      expect(open(staff)).toMatch(/class="[^"]*\bself-start\b/);
      expect(open(staff)).not.toMatch(/\bborder-l\b/);
    }
    const notice = items[4] ?? "";
    expect(text(notice)).toMatch(/^Notice to the customer · 10:54 /);
    expect(notice).toMatch(/class="[^"]*\bsurface\b/);
    expect(notice).toMatch(/class="holes\b/);
    expect(open(notice)).not.toMatch(/\bborder-l\b/);
  });

  // US-17b preview fixes (round 2), U2: the chat's citation block, unchanged.
  it("shows citations at the chat's size", () => {
    const reply = conversationItems(renderView(view()))[1];
    const quote = all(all(reply, "figure")[0], "blockquote")[0] ?? "";
    expect(quote).toMatch(/class="[^"]*\btext-body\b/);
    expect(quote).not.toMatch(/\btext-small\b/);
  });

  it("marks only an unsourced reply with the note", () => {
    const items = conversationItems(renderView(view()));
    const note =
      "Unsourced: this reply states a rule with no house-rule quote behind it.";
    expect(text(items[2])).toContain(note);
    expect(text(items[1])).not.toContain(note);
  });

  it("folds tool calls in a closed details under their message", () => {
    const items = conversationItems(renderView(view()));
    const details = all(items[1], "details");
    expect(details).toHaveLength(1);
    expect(details[0]).not.toMatch(/<details\b[^>]*\bopen\b/);
    expect(text(all(details[0], "summary")[0])).toBe("1 tool call: search_faq");
    expect(text(details[0])).toContain("search_faq 412 ms · 10:51:07");
    const pres = all(details[0], "pre");
    expect(pres).toHaveLength(2);
    expect(text(details[0])).toMatch(/Input .* Output/);
    expect(pres[0]).toContain(
      "{\n  &quot;query&quot;: &quot;Can I return a ticket?&quot;\n}",
    );
    expect(all(items[0], "details")).toHaveLength(0);
    // The handoff turn's calls sit under the notice.
    expect(
      text(all(all(items[4], "details")[0] ?? "", "summary")[0] ?? ""),
    ).toBe("1 tool call: handoff_to_human");
  });

  it("marks a failed call with an 'Error' tag and shows its error in place of the output", () => {
    const details =
      all(conversationItems(renderView(view()))[2], "details")[0] ?? "";
    const summary = text(all(details, "summary")[0]);
    expect(summary).toBe(
      "2 tool calls: search_faq, create_support_ticket Error",
    );
    const body = text(details.replace(/<summary\b[\s\S]*?<\/summary>/, ""));
    expect(body).toMatch(
      /^search_faq 5000 ms · 10:51:07 Error Input .* Error .*The search did not finish in time\..* create_support_ticket 140 ms · 10:51:07 Input .* Output /,
    );
  });

  it("shows the no-conversation line for a seed copy", () => {
    const html = renderView(SEED_COPY);
    expect(text(html)).toContain(
      "No conversation: a seed sample, not logged from a chat.",
    );
    expect(text(renderView(view()))).not.toContain("No conversation");
  });
});

describe("reply box", () => {
  const textarea = (html: string) =>
    html.match(/<textarea\b[^>]*>[\s\S]*?<\/textarea>/)?.[0] ?? "";

  it("is shown on an unresolved handoff with a live conversation", () => {
    const html = renderView(view());
    const field = textarea(html);
    expect(field).toContain(`id="${OPERATOR_FOCUS_IDS.reply}"`);
    expect(field).toContain('placeholder="Write as the duty manager"');
    expect(field).toMatch(/maxlength="1000"/i);
    const label = html.match(
      new RegExp(
        `<h3\\b[^>]*>\\s*<label[^>]*for="${OPERATOR_FOCUS_IDS.reply}"[^>]*>([\\s\\S]*?)</label>\\s*</h3>`,
      ),
    );
    expect(text(label?.[1] ?? "")).toBe("Reply to Emma Carter");
    const describedBy = field.match(/aria-describedby="([^"]+)"/)?.[1] ?? "";
    const counter = html.match(
      new RegExp(`<[a-z]+\\b[^>]*id="${describedBy}"[^>]*>([\\s\\S]*?)</`),
    );
    expect(text(counter?.[1] ?? "")).toBe(
      "0 of 1000 characters · 1 of 10 replies",
    );
    expect(buttonTexts(html)).toContain("Send");
    expect(text(html)).not.toContain("Replies go to handoffs only.");
  });

  it("counts the draft's characters and keeps the draft in the field", () => {
    const html = renderView(view(), { draft: "Hello there" });
    expect(textarea(html)).toContain(">Hello there</textarea>");
    expect(text(html)).toContain("11 of 1000 characters · 1 of 10 replies");
  });

  it("keeps Send enabled with an empty draft and disables it while sending", () => {
    const send = (html: string) =>
      all(html, "button").find((b) => text(b) === "Send") ?? "";
    expect(send(renderView(view(), { draft: "  " }))).not.toMatch(
      /\bdisabled=""/,
    );
    expect(send(renderView(view(), { draft: "Hi", sending: true }))).toMatch(
      /\bdisabled=""/,
    );
    expect(send(renderView(view(), { draft: "Hi" }))).not.toMatch(
      /\bdisabled=""/,
    );
  });

  // US-17b preview fixes (round 3), V3 (plan D1).
  it("disables Send until the panel is hydrated, as in the chat", () => {
    const send = (html: string) =>
      all(html, "button").find((b) => text(b) === "Send") ?? "";
    expect(send(renderView(view(), { draft: "Hi" }))).not.toMatch(
      /\bdisabled=""/,
    );
    expect(send(renderView(view(), { draft: "Hi", hydrated: false }))).toMatch(
      /\bdisabled=""/,
    );
  });

  it("is disabled at 10 of 10 with the limit as a note, not an error", () => {
    const replies = Array.from({ length: 10 }, (_, i) =>
      message({
        id: `0193a6f0-0000-7000-8000-0000000001${String(i).padStart(2, "0")}`,
        role: "operator",
        text: `Reply ${i}`,
      }),
    );
    const html = renderView(
      view({}, { status: "handed_off", messages: replies }),
      { draft: "One more" },
    );
    expect(textarea(html)).toMatch(/\bdisabled=""/);
    const send = all(html, "button").find((b) => text(b) === "Send") ?? "";
    expect(send).toMatch(/\bdisabled=""/);
    const sentence =
      "This conversation already has 10 replies, the most the demo allows.";
    expect(text(html)).toContain(sentence);
    expect(text(html)).toContain("10 of 10 replies");
    const at = html.indexOf(sentence);
    expect(html.slice(Math.max(0, at - 200), at)).not.toContain(
      'role="status"',
    );
  });

  it("is not shown elsewhere: 'Replies go to handoffs only.'", () => {
    const note = "Replies go to handoffs only.";
    expect(text(renderView(SEED_COPY))).toContain(note);
    expect(textarea(renderView(SEED_COPY))).toBe("");
    const ticketWithChat = renderView(
      view(
        { type: "ticket", reason: null },
        { status: "bot", messages: MESSAGES },
      ),
    );
    expect(text(ticketWithChat)).toContain(note);
    expect(textarea(ticketWithChat)).toBe("");
    const closed = renderView(
      view({}, { status: "closed", messages: MESSAGES }),
    );
    expect(text(closed)).toContain(note);
    expect(textarea(closed)).toBe("");
  });

  it("is not shown on a resolved ticket", () => {
    const html = renderView(
      view(
        {
          status: "resolved",
          operatorName: "Sam Reed",
          resolvedAt: minutesAgo(1),
        },
        { status: "bot", messages: MESSAGES },
      ),
    );
    // Positive anchor: the resolved line is rendered.
    expect(text(html)).toContain("Resolved 1 minute ago by Sam Reed.");
    expect(textarea(html)).toBe("");
    expect(buttonTexts(html)).not.toContain("Send");
    expect(text(html)).not.toContain("Replies go to handoffs only.");
  });

  // US-17b preview fixes (round 2), U3 (DESIGN.md §5.15 "Composer").
  it("sits in the chat's composer band, pinned to the bottom of the window, with a reply error above the band", () => {
    const sentence = "Something went wrong on our side. Please try again.";
    const html = renderView(view(), {
      draft: "My reply",
      replyError: sentence,
    });
    const field = html.indexOf("<textarea");
    // The last pinstripe band that opens before the field is the composer.
    const bands = [
      ...html
        .slice(0, field)
        .matchAll(/<div\b[^>]*class="([^"]*\bsurface\b[^"]*)"[^>]*>/g),
    ];
    const band = bands.at(-1);
    const classes = (band?.[1] ?? "").split(/\s+/);
    expect(classes).toContain("sticky");
    expect(classes).toContain("bottom-0");
    const bandAt = band?.index ?? -1;
    // Holes on its top edge.
    expect(html.slice(bandAt)).toMatch(
      /^<div\b[^>]*>\s*<div aria-hidden="true" class="holes"/,
    );
    // Round 3: on the page, after the conversation, not in the band.
    const error = html.indexOf(sentence);
    expect(error).toBeGreaterThan(html.lastIndexOf("</ol>"));
    expect(error).toBeLessThan(bandAt);
  });

  // US-17b preview fixes (round 3), V3.
  it("offers 'Try again' on a reply error only when it can be repeated", () => {
    const sentence = "Something went wrong on our side. Please try again.";
    const retryable = renderView(view(), {
      draft: "My reply",
      replyError: sentence,
      onRetryReply: noop,
    });
    expect(buttonTexts(retryable)).toContain("Try again");
    const conflict = renderView(view(), {
      draft: "My reply",
      replyError: "This ticket has changed. Refresh to see its current state.",
    });
    expect(text(conflict)).toContain("This ticket has changed.");
    expect(buttonTexts(conflict)).not.toContain("Try again");
  });

  it("shows no reply error on a ticket without a composer", () => {
    const sentence = "Something went wrong on our side. Please try again.";
    const props = { replyError: sentence, onRetryReply: noop };
    expect(text(renderView(view(), props))).toContain(sentence);
    expect(text(renderView(view({ status: "resolved" }), props))).not.toContain(
      sentence,
    );
  });

  it("shows a reply error as a status above the field; the draft stays", () => {
    const sentence = "Something went wrong on our side. Please try again.";
    const html = renderView(view(), {
      draft: "My reply",
      replyError: sentence,
    });
    const at = html.indexOf(sentence);
    expect(at).toBeGreaterThan(-1);
    expect(insideStatus(html, sentence)).toBe(true);
    expect(at).toBeLessThan(html.indexOf("<textarea"));
    expect(textarea(html)).toContain(">My reply</textarea>");
  });

  // US-17b preview fixes (round 2), U4: the chat's hint group at the end of
  // the conversation (was a pinstripe block above the box).
  it("shows the return hint as a status hint group after the conversation, with 'Back to chat' to /chat", () => {
    const html = renderView(view(), { replySent: true });
    const hint = "Reply sent. Switch back to the customer tab to see it.";
    const at = html.indexOf(hint);
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeGreaterThan(html.lastIndexOf("</ol>"));
    expect(at).toBeLessThan(html.indexOf("<textarea"));
    const block =
      html.match(
        /<div\b[^>]*role="status"[^>]*>(?:(?!<\/div>)[\s\S])*Reply sent[\s\S]*?<\/div>/,
      )?.[0] ?? "";
    expect(block).toMatch(/class="[^"]*\bborder-l\b/);
    expect(block).not.toMatch(/\bsurface\b/);
    expect(block).not.toMatch(/\bfont-display\b/);
    expect(block).toMatch(
      /<a\b[^>]*href="\/chat"[^>]*class="[^"]*\bbutton-link\b[^"]*"[^>]*>Back to chat<\/a>|<a\b[^>]*class="[^"]*\bbutton-link\b[^"]*"[^>]*href="\/chat"[^>]*>Back to chat<\/a>/,
    );
    expect(block).not.toContain('target="_blank"');
    expect(renderView(view())).not.toContain(hint);
  });
});

describe("other views", () => {
  it("shows 'Ticket not found' as the title with the same sentence", () => {
    const html = render({ kind: "not_found" });
    const h2 = all(html, "h2")[0];
    expect(text(h2)).toBe("Ticket not found");
    expect(h2).toContain(`id="${OPERATOR_FOCUS_IDS.title}"`);
    expect(text(html)).toContain(
      "It may have expired, or it was created in another browser.",
    );
    expect(buttonTexts(html)).toEqual(["Queue"]);
  });

  // US-17b preview fixes (round 3), V3 (plan D3).
  it("is blank and aria-busy while another ticket replaces the one on screen", () => {
    const html = render({ kind: "loading" }, { loading: false });
    expect(html).toMatch(/^<[a-z]+\b[^>]*aria-busy="true"/);
    expect(text(html)).toBe("Queue");
    expect(all(html, "h2")).toHaveLength(0);
  });

  it("asks to choose a ticket when none is open", () => {
    const html = render({ kind: "empty" });
    expect(text(html)).toContain("Choose a ticket from the queue.");
    expect(all(html, "h2")).toHaveLength(0);
  });

  it("is aria-busy while a ticket loads and keeps the previous content", () => {
    const html = renderView(view(), { loading: true });
    expect(html).toMatch(/^<[a-z]+\b[^>]*aria-busy="true"/);
    expect(text(html)).toContain("A person, please");
    expect(renderView(view())).toMatch(/^<[a-z]+\b[^>]*aria-busy="false"/);
  });

  it("shows a failed open with 'Try again' and keeps the previous content", () => {
    const html = renderView(view(), { loadFailed: true });
    expect(text(html)).toContain(
      "Something went wrong on our side. Please try again.",
    );
    expect(buttonTexts(html)).toContain("Try again");
    expect(text(html)).toContain("A person, please");
    expect(text(renderView(view()))).not.toContain("Something went wrong");
  });
});

describe("escaping", () => {
  it("renders user, model and tool text as text, never as markup", () => {
    const attack = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const html = renderView(
      view(
        {
          subject: attack,
          summaryEn: attack,
          originalText: attack,
          customerName: attack,
        },
        {
          status: "handed_off",
          messages: [
            message({ role: "user", text: attack }),
            message({
              id: "0193a6f0-0000-7000-8000-0000000000b2",
              role: "assistant",
              text: attack,
              citations: [{ chunkId: "x", sectionPath: attack, quote: attack }],
              toolCalls: [
                call({ tool: attack, input: { q: attack }, result: attack }),
              ],
            }),
          ],
        },
      ),
      { draft: attack },
    );
    expect(html).not.toMatch(/<img\b/);
    expect(html).not.toMatch(/<script\b/);
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain("&lt;script&gt;alert(2)&lt;/script&gt;");
  });
});
