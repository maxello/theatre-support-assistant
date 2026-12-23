import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../events";
import { buildSystem } from "../prompt";
import { runAgent } from "../run-agent";
import type { ConversationStore } from "../store";
import {
  createPlaybillTools,
  type PlaybillData,
  type PlaybillEventRow,
} from "../tools/playbill";
import { createFaqTools } from "../tools/faq";
import {
  createHandoffTools,
  HANDOFF_NOTICE,
  HandoffInput,
  type HandoffData,
} from "../tools/handoff";
import type { ChatModel, ModelRequest } from "./types";
import {
  createFixedStubModel,
  createStubModel,
  STUB_FAQ_QUERY,
  STUB_FAQ_REPLY,
  STUB_FAQ_TRIGGER,
  STUB_HANDOFF_INPUT,
  STUB_HANDOFF_TRIGGER,
  STUB_LEAD_IN,
  STUB_REPLY,
  STUB_TICKETS_LEAD_IN,
  STUB_TICKETS_TRIGGER,
  STUB_TRIGGER,
} from "./stub";

// US-5a AC8: the scripted stub model used by tests instead of the Claude API
// (SPEC §5.9).

const request = (text: string): ModelRequest => ({
  model: "claude-haiku-5-5",
  max_tokens: 10,
  messages: [{ role: "user", content: text }],
});

const noop = () => {};

describe("createStubModel", () => {
  it("returns the scripted messages in order and streams their text", async () => {
    const model = createStubModel([
      {
        message: {
          content: [
            { type: "thinking", thinking: "", signature: "sig-1" },
            { type: "text", text: "Good ", citations: null },
            { type: "text", text: "evening", citations: null },
          ],
          stop_reason: "end_turn",
          usage: { input_tokens: 5, output_tokens: 2 },
        },
      },
      {
        message: {
          content: [{ type: "text", text: "Second", citations: null }],
          stop_reason: "end_turn",
        },
      },
    ]);
    const deltas: string[] = [];
    const signal = new AbortController().signal;

    const first = await model.stream(request("one"), {
      signal,
      onTextDelta: (text) => deltas.push(text),
    });
    expect(first.stop_reason).toBe("end_turn");
    expect(first.content).toHaveLength(3);
    expect(first.usage.input_tokens).toBe(5);
    expect(first.usage.output_tokens).toBe(2);
    expect(first.usage.cache_read_input_tokens).toBe(0);
    expect(first.usage.cache_creation_input_tokens).toBe(0);
    expect(deltas).toEqual(["Good ", "evening"]);

    const second = await model.stream(request("two"), {
      signal,
      onTextDelta: noop,
    });
    expect(second.content).toEqual([
      { type: "text", text: "Second", citations: null },
    ]);
  });

  it("records a deep copy of each request and its signal", async () => {
    const model = createStubModel([
      {
        message: {
          content: [{ type: "text", text: "ok", citations: null }],
          stop_reason: "end_turn",
        },
      },
    ]);
    const body = request("one");
    const signal = new AbortController().signal;
    await model.stream(body, { signal, onTextDelta: noop });
    body.messages.push({ role: "user", content: "mutated later" });

    expect(model.requests).toHaveLength(1);
    expect(model.requests[0].messages).toEqual([
      { role: "user", content: "one" },
    ]);
    expect(model.signals[0]).toBe(signal);
  });

  it("throws a scripted error after streaming partial text", async () => {
    const model = createStubModel([
      { error: new Error("overloaded"), partialText: "Let me" },
    ]);
    const deltas: string[] = [];
    await expect(
      model.stream(request("one"), {
        signal: new AbortController().signal,
        onTextDelta: (text) => deltas.push(text),
      }),
    ).rejects.toThrow("overloaded");
    expect(deltas).toEqual(["Let me"]);
  });

  it("hangs until its signal aborts, then rejects", async () => {
    const model = createStubModel([{ hang: true }]);
    const controller = new AbortController();
    const pending = model.stream(request("one"), {
      signal: controller.signal,
      onTextDelta: noop,
    });
    let settled = false;
    pending.then(
      () => (settled = true),
      () => (settled = true),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);

    controller.abort();
    await expect(pending).rejects.toBe(controller.signal.reason);
    expect(controller.signal.reason).toMatchObject({ name: "AbortError" });
  });

  it("fails clearly when the script runs out", async () => {
    const model = createStubModel([]);
    await expect(
      model.stream(request("one"), {
        signal: new AbortController().signal,
        onTextDelta: noop,
      }),
    ).rejects.toThrow(/script/i);
  });
});

// US-5b AC8: the unscripted stub selected by CHAT_MODEL=stub for e2e
// (Decision log "Model selection"): a fixed reply in several chunks, usable
// across any number of requests.
describe("createFixedStubModel", () => {
  it("is the agreed fixed reply", () => {
    expect(STUB_REPLY).toBe("This is a test reply from the stub model.");
  });

  it("streams the fixed reply in 3 non-empty chunks and ends the turn, on every call", async () => {
    const model = createFixedStubModel();
    for (let call = 0; call < 5; call += 1) {
      const deltas: string[] = [];
      const message = await model.stream(request(`call ${call}`), {
        signal: new AbortController().signal,
        onTextDelta: (text) => deltas.push(text),
      });
      expect(deltas).toHaveLength(3);
      expect(deltas.every((delta) => delta.length > 0)).toBe(true);
      expect(deltas.join("")).toBe(STUB_REPLY);
      expect(message.stop_reason).toBe("end_turn");
      expect(message.content).toEqual([
        expect.objectContaining({ type: "text", text: STUB_REPLY }),
      ]);
    }
  });

  it("rejects when its signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      createFixedStubModel().stream(request("one"), {
        signal: controller.signal,
        onTextDelta: noop,
      }),
    ).rejects.toBe(controller.signal.reason);
  });

  it("gives a full reply through runAgent", async () => {
    const conversationId = randomUUID();
    const messageId = randomUUID();
    const saved: string[] = [];
    const store: ConversationStore = {
      async findConversation(id) {
        return { id, status: "bot" };
      },
      async listLoggedSupportTickets() {
        return [];
      },
      listResolvedHandoffTimes: async () => [],
      async saveAssistantTurn(turn) {
        saved.push(turn.text);
        return { messageId };
      },
    };
    const events: AgentEvent[] = [];

    const result = await runAgent(
      {
        userId: randomUUID(),
        conversationId,
        messages: [{ role: "user", text: "Hello" }],
        now: new Date("2027-01-13T12:00:00Z"),
        model: createFixedStubModel(),
      },
      { store, tools: [], emit: (event) => events.push(event) },
    );

    expect(result.outcome).toBe("reply");
    expect(saved).toEqual([STUB_REPLY]);
    expect(
      events
        .filter((event) => event.type === "text_delta")
        .map((event) => event.text)
        .join(""),
    ).toBe(STUB_REPLY);
    expect(events.at(-1)).toEqual({
      type: "done",
      messageId,
      unsourced: false,
    });
  });
});

// US-6b AC7 (plan S1-S6; Decision log "US-6b details"): the fixed stub
// answers one trigger question with a `search_events` call whose range comes
// from the request's current date (the system line from buildSystem), then
// a short lead-in; every other message keeps the fixed reply. Stateless:
// the step is read from the request's last message.
describe("createFixedStubModel: the playbill trigger", () => {
  const SEARCH_TOOL_USE_ID = "toolu_stub_search";

  const triggerRequest = (
    now: Date,
    text: string = STUB_TRIGGER,
  ): ModelRequest => ({
    model: "claude-haiku-5-5",
    max_tokens: 10,
    system: buildSystem(now),
    messages: [{ role: "user", content: text }],
  });

  async function call(model: ChatModel, body: ModelRequest) {
    const deltas: string[] = [];
    const message = await model.stream(body, {
      signal: new AbortController().signal,
      onTextDelta: (text) => deltas.push(text),
    });
    return { message, deltas };
  }

  it("S1: the trigger is the agreed question", () => {
    expect(STUB_TRIGGER).toBe("What's on in the next few days?");
    expect(STUB_LEAD_IN.length).toBeGreaterThan(0);
    expect(STUB_LEAD_IN).not.toBe(STUB_REPLY);
  });

  it("S1: the trigger gets a search_events call for tomorrow to tomorrow + 6", async () => {
    // Wed 13 Jan 2027, 12:00 GMT.
    const now = new Date("2027-01-13T12:00:00Z");
    const { message, deltas } = await call(
      createFixedStubModel(),
      triggerRequest(now),
    );
    expect(deltas).toEqual([]);
    expect(message.stop_reason).toBe("tool_use");
    expect(message.content).toEqual([
      expect.objectContaining({
        type: "tool_use",
        name: "search_events",
        input: { date_from: "2027-01-14", date_to: "2027-01-20" },
      }),
    ]);
  });

  it("S1: matches the trigger after trimming, in any case", async () => {
    const now = new Date("2027-01-13T12:00:00Z");
    const { message } = await call(
      createFixedStubModel(),
      triggerRequest(now, `  ${STUB_TRIGGER.toUpperCase()}  `),
    );
    expect(message.stop_reason).toBe("tool_use");
  });

  it("S1: matches the trigger in a text block as well as a string", async () => {
    const now = new Date("2027-01-13T12:00:00Z");
    const { message } = await call(createFixedStubModel(), {
      ...triggerRequest(now),
      messages: [
        { role: "user", content: [{ type: "text", text: STUB_TRIGGER }] },
      ],
    });
    expect(message.stop_reason).toBe("tool_use");
  });

  it("S2: the range starts from the London day in summer time", async () => {
    // 23:30 UTC on 30 June is 00:30 on Thursday 1 July in London.
    const { message } = await call(
      createFixedStubModel(),
      triggerRequest(new Date("2027-06-30T23:30:00Z")),
    );
    expect(message.content).toEqual([
      expect.objectContaining({
        input: { date_from: "2027-07-02", date_to: "2027-07-08" },
      }),
    ]);
  });

  it("S2: the range starts from the London day in winter time, across a year end", async () => {
    // 23:30 UTC on 30 December is still 30 December in London (GMT).
    const { message } = await call(
      createFixedStubModel(),
      triggerRequest(new Date("2027-12-30T23:30:00Z")),
    );
    expect(message.content).toEqual([
      expect.objectContaining({
        input: { date_from: "2027-12-31", date_to: "2028-01-06" },
      }),
    ]);
  });

  it("S3: after a tool result it streams the lead-in and ends the turn", async () => {
    const now = new Date("2027-01-13T12:00:00Z");
    const { message, deltas } = await call(createFixedStubModel(), {
      ...triggerRequest(now),
      messages: [
        { role: "user", content: STUB_TRIGGER },
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: SEARCH_TOOL_USE_ID,
              name: "search_events",
              input: { date_from: "2027-01-14", date_to: "2027-01-20" },
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: SEARCH_TOOL_USE_ID,
              content: "{}",
            },
          ],
        },
      ],
    });
    expect(deltas.join("")).toBe(STUB_LEAD_IN);
    expect(message.stop_reason).toBe("end_turn");
    expect(message.content).toEqual([
      expect.objectContaining({ type: "text", text: STUB_LEAD_IN }),
    ]);
  });

  it("S4: other messages keep the fixed reply, even after an earlier trigger", async () => {
    const now = new Date("2027-01-13T12:00:00Z");
    const model = createFixedStubModel();
    const other = await call(model, triggerRequest(now, "What's on tonight?"));
    expect(other.deltas.join("")).toBe(STUB_REPLY);
    expect(other.message.stop_reason).toBe("end_turn");

    const later = await call(model, {
      ...triggerRequest(now),
      messages: [
        { role: "user", content: STUB_TRIGGER },
        { role: "assistant", content: STUB_LEAD_IN },
        { role: "user", content: "Thank you" },
      ],
    });
    expect(later.deltas.join("")).toBe(STUB_REPLY);
  });

  it("S5: a trigger without the current date line fails loudly", async () => {
    await expect(
      call(createFixedStubModel(), {
        ...triggerRequest(new Date("2027-01-13T12:00:00Z")),
        system: "No date here.",
      }),
    ).rejects.toThrow(/current date/i);
  });

  it("S6: drives the real loop and playbill tools to a lead-in and event cards", async () => {
    const now = new Date("2027-01-13T12:00:00Z");
    const rows: PlaybillEventRow[] = [
      {
        id: "0193a0b2-0000-7000-8000-0000000000e1",
        title: "The Lantern Keeper",
        genre: "drama",
        hall: { key: "large", name: "Main Hall" },
        description: "A lighthouse keeper and a stranded sailor.",
        startsAt: new Date("2027-01-14T19:30:00Z"),
        priceFromPence: 2500,
      },
      {
        id: "0193a0b2-0000-7000-8000-0000000000e2",
        title: "Small Hours",
        genre: "new writing",
        hall: { key: "small", name: "Studio" },
        description: "A night-shift radio host.",
        startsAt: new Date("2027-01-16T15:00:00Z"),
        priceFromPence: 2250,
      },
    ];
    const searches: Parameters<PlaybillData["searchEvents"]>[0][] = [];
    const data: PlaybillData = {
      async searchEvents(args) {
        searches.push(args);
        return { events: rows, total: rows.length };
      },
      async findAvailability() {
        return null;
      },
    };
    const messageId = randomUUID();
    const saved: string[] = [];
    const store: ConversationStore = {
      async findConversation(id) {
        return { id, status: "bot" };
      },
      async listLoggedSupportTickets() {
        return [];
      },
      listResolvedHandoffTimes: async () => [],
      async saveAssistantTurn(turn) {
        saved.push(turn.text);
        return { messageId };
      },
    };
    const events: AgentEvent[] = [];

    const result = await runAgent(
      {
        userId: randomUUID(),
        conversationId: randomUUID(),
        messages: [{ role: "user", text: STUB_TRIGGER }],
        now,
        model: createFixedStubModel(),
      },
      {
        store,
        tools: createPlaybillTools(data),
        emit: (event) => events.push(event),
        clock: () => 0,
      },
    );

    expect(result.outcome).toBe("reply");
    expect(saved).toEqual([STUB_LEAD_IN]);
    // London 00:00 of 14 January to 00:00 after 20 January.
    expect(searches).toHaveLength(1);
    expect(searches[0].from.toISOString()).toBe("2027-01-14T00:00:00.000Z");
    expect(searches[0].to.toISOString()).toBe("2027-01-21T00:00:00.000Z");
    const cards = events.filter((event) => event.type === "card");
    expect(
      cards.map((event) =>
        event.kind === "event" ? event.data.title : event.kind,
      ),
    ).toEqual(["The Lantern Keeper", "Small Hours"]);
    expect(events.at(-1)).toEqual({
      type: "done",
      messageId,
      unsourced: false,
    });
  });
});

// US-7b AC10 (plan S7-S9; Decision log "US-7b details"): a second trigger
// gets a `get_my_tickets` call with no arguments, and the lead-in after a
// tool result follows the name of the tool the stub called.
describe("createFixedStubModel: the tickets trigger", () => {
  const TICKETS_TOOL_USE_ID = "toolu_stub_tickets";

  // No system prompt: the tickets call needs no current date.
  const ticketsRequest = (
    content: ModelRequest["messages"][number]["content"] = STUB_TICKETS_TRIGGER,
  ): ModelRequest => ({
    model: "claude-haiku-5-5",
    max_tokens: 10,
    messages: [{ role: "user", content }],
  });

  async function call(model: ChatModel, body: ModelRequest) {
    const deltas: string[] = [];
    const message = await model.stream(body, {
      signal: new AbortController().signal,
      onTextDelta: (text) => deltas.push(text),
    });
    return { message, deltas };
  }

  it("S7: the tickets trigger and lead-in are the agreed words", () => {
    expect(STUB_TICKETS_TRIGGER).toBe("What are my tickets?");
    expect(STUB_TICKETS_LEAD_IN).toBe("Here are your tickets.");
  });

  it("S8: the tickets trigger gets one get_my_tickets call with no arguments", async () => {
    const { message, deltas } = await call(
      createFixedStubModel(),
      ticketsRequest(),
    );
    expect(deltas).toEqual([]);
    expect(message.stop_reason).toBe("tool_use");
    expect(message.content).toEqual([
      expect.objectContaining({
        type: "tool_use",
        name: "get_my_tickets",
        input: {},
      }),
    ]);
  });

  it("S8: matches the tickets trigger trimmed, in any case, in a text block", async () => {
    const model = createFixedStubModel();
    const shouted = await call(
      model,
      ticketsRequest(`  ${STUB_TICKETS_TRIGGER.toUpperCase()}  `),
    );
    expect(shouted.message.stop_reason).toBe("tool_use");
    const block = await call(
      model,
      ticketsRequest([{ type: "text", text: STUB_TICKETS_TRIGGER }]),
    );
    expect(block.message.stop_reason).toBe("tool_use");
    expect(block.message.content).toEqual([
      expect.objectContaining({ name: "get_my_tickets" }),
    ]);
  });

  it("S9: after a get_my_tickets result it streams the tickets lead-in in chunks", async () => {
    const { message, deltas } = await call(createFixedStubModel(), {
      model: "claude-haiku-5-5",
      max_tokens: 10,
      messages: [
        { role: "user", content: STUB_TICKETS_TRIGGER },
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: TICKETS_TOOL_USE_ID,
              name: "get_my_tickets",
              input: {},
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: TICKETS_TOOL_USE_ID,
              content: "{}",
            },
          ],
        },
      ],
    });
    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.every((d) => d.length > 0)).toBe(true);
    expect(deltas.join("")).toBe(STUB_TICKETS_LEAD_IN);
    expect(message.stop_reason).toBe("end_turn");
    expect(message.content).toEqual([
      expect.objectContaining({ type: "text", text: STUB_TICKETS_LEAD_IN }),
    ]);
  });
});

// US-9a AC8: the scripted stub reports usage through onUsage like the
// Anthropic adapter (message_start, then message_delta), so tests can model a
// call that was aborted or failed after message_start.
describe("createStubModel: usage reports (US-9a)", () => {
  const FULL_USAGE = {
    input_tokens: 120,
    output_tokens: 7,
    cache_read_input_tokens: 4000,
    cache_creation_input_tokens: 0,
  };

  it("reports a message step's usage before it returns", async () => {
    const model = createStubModel([
      {
        message: {
          content: [{ type: "text", text: "Hi", citations: null }],
          stop_reason: "end_turn",
          usage: {
            input_tokens: 120,
            output_tokens: 7,
            cache_read_input_tokens: 4000,
          },
        },
      },
    ]);
    const reports: unknown[] = [];
    const message = await model.stream(request("one"), {
      signal: new AbortController().signal,
      onTextDelta: noop,
      onUsage: (usage) => reports.push(structuredClone(usage)),
    });
    expect(reports.length).toBeGreaterThan(0);
    expect(reports.at(-1)).toMatchObject(FULL_USAGE);
    expect(message.usage).toMatchObject(FULL_USAGE);
  });

  it("reports an error step's usage before it rejects", async () => {
    const model = createStubModel([
      {
        error: new Error("connection reset"),
        partialText: "Let me",
        usage: { input_tokens: 2000, output_tokens: 40 },
      },
    ]);
    const reports: unknown[] = [];
    const call = model.stream(request("one"), {
      signal: new AbortController().signal,
      onTextDelta: noop,
      onUsage: (usage) => reports.push(structuredClone(usage)),
    });
    await expect(call).rejects.toThrow("connection reset");
    expect(reports.at(-1)).toMatchObject({
      input_tokens: 2000,
      output_tokens: 40,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    });
  });

  it("reports nothing for an error step without usage (failed before message_start)", async () => {
    const model = createStubModel([{ error: new Error("overloaded") }]);
    const reports: unknown[] = [];
    await expect(
      model.stream(request("one"), {
        signal: new AbortController().signal,
        onTextDelta: noop,
        onUsage: (usage) => reports.push(usage),
      }),
    ).rejects.toThrow("overloaded");
    expect(reports).toEqual([]);
  });

  it("reports a hang step's usage, then waits for the abort", async () => {
    const model = createStubModel([
      { hang: true, usage: { input_tokens: 1200, output_tokens: 3 } },
    ]);
    const controller = new AbortController();
    const reports: unknown[] = [];
    const call = model.stream(request("one"), {
      signal: controller.signal,
      onTextDelta: noop,
      onUsage: (usage) => reports.push(structuredClone(usage)),
    });
    await vi.waitFor(() => expect(reports).toHaveLength(1));
    expect(reports[0]).toMatchObject({ input_tokens: 1200, output_tokens: 3 });
    controller.abort(new Error("stop"));
    await expect(call).rejects.toThrow("stop");
  });

  it("reports nothing for a hang step without usage", async () => {
    const model = createStubModel([{ hang: true }]);
    const controller = new AbortController();
    const reports: unknown[] = [];
    const call = model.stream(request("one"), {
      signal: controller.signal,
      onTextDelta: noop,
      onUsage: (usage) => reports.push(usage),
    });
    controller.abort(new Error("stop"));
    await expect(call).rejects.toThrow("stop");
    expect(reports).toEqual([]);
  });
});

// US-11b AC7 (plan Q10, S10-S14): a third trigger gets a search_faq call
// with a fixed query; after its result the reply cites the first result's
// id with a marker split across two deltas (for 11c's e2e).
describe("createFixedStubModel: the house-rules trigger (US-11b)", () => {
  const FAQ_TOOL_USE_ID = "toolu_stub_faq";
  const FIRST_ID = "tickets/returning-a-ticket#0";

  const faqRequest = (
    content: ModelRequest["messages"][number]["content"] = STUB_FAQ_TRIGGER,
  ): ModelRequest => ({
    model: "claude-haiku-5-5",
    max_tokens: 10,
    messages: [{ role: "user", content }],
  });

  // The request after a search_faq call with this tool result.
  const afterSearch = (
    result: { content: string; is_error?: boolean },
    tool = "search_faq",
  ): ModelRequest => ({
    model: "claude-haiku-5-5",
    max_tokens: 10,
    messages: [
      { role: "user", content: STUB_FAQ_TRIGGER },
      {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: FAQ_TOOL_USE_ID,
            name: tool,
            input: { query: STUB_FAQ_QUERY },
          },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: FAQ_TOOL_USE_ID, ...result },
        ],
      },
    ],
  });

  const viewOf = (ids: string[]) =>
    JSON.stringify({
      results: ids.map((id) => ({
        id,
        sectionPath: "Tickets > Returning a ticket",
        text: "You can return a ticket.",
      })),
    });

  async function call(model: ChatModel, body: ModelRequest) {
    const deltas: string[] = [];
    const message = await model.stream(body, {
      signal: new AbortController().signal,
      onTextDelta: (text) => deltas.push(text),
    });
    return { message, deltas };
  }

  it("S10: the trigger, query and reply are the agreed words", () => {
    expect(STUB_FAQ_TRIGGER).toBe("What are the house rules on returns?");
    expect(STUB_FAQ_QUERY).toBe("Can I return a ticket I cannot use?");
    expect(STUB_FAQ_REPLY).toBe(
      "Here is what the house rules say about returns.",
    );
  });

  it.each([
    ["as written", STUB_FAQ_TRIGGER],
    ["trimmed, in any case", `  ${STUB_FAQ_TRIGGER.toUpperCase()} `],
  ])(
    "S11: the trigger %s gets one search_faq call with the fixed query",
    async (_label, text) => {
      for (const content of [text, [{ type: "text" as const, text }]]) {
        const { message, deltas } = await call(
          createFixedStubModel(),
          faqRequest(content),
        );
        expect(deltas).toEqual([]);
        expect(message.stop_reason).toBe("tool_use");
        expect(message.content).toEqual([
          {
            type: "tool_use",
            id: FAQ_TOOL_USE_ID,
            name: "search_faq",
            input: { query: STUB_FAQ_QUERY },
          },
        ]);
      }
    },
  );

  it("S12: after results it cites the first id with a marker split across two deltas", async () => {
    const { message, deltas } = await call(
      createFixedStubModel(),
      afterSearch({ content: viewOf([FIRST_ID, "visiting/cloakroom#0"]) }),
    );
    expect(deltas).toEqual([`${STUB_FAQ_REPLY} [[cite:`, `${FIRST_ID}]]`]);
    expect(message.stop_reason).toBe("end_turn");
    expect(message.content).toEqual([
      expect.objectContaining({
        type: "text",
        text: `${STUB_FAQ_REPLY} [[cite:${FIRST_ID}]]`,
      }),
    ]);
  });

  it.each([
    ["an empty result", { content: viewOf([]) }],
    ["an error result", { content: "The tool failed.", is_error: true }],
  ])("S13: after %s it replies without a marker", async (_label, result) => {
    const { message, deltas } = await call(
      createFixedStubModel(),
      afterSearch(result),
    );
    expect(deltas.join("")).toBe(STUB_FAQ_REPLY);
    expect(message.content).toEqual([
      expect.objectContaining({ type: "text", text: STUB_FAQ_REPLY }),
    ]);
  });

  it("S13: the playbill lead-in after search_events is unchanged", async () => {
    const { deltas } = await call(
      createFixedStubModel(),
      afterSearch({ content: "{}" }, "search_events"),
    );
    expect(deltas.join("")).toBe(STUB_LEAD_IN);
  });

  it("S14: drives the real loop and search_faq to one citation", async () => {
    const hit = {
      id: FIRST_ID,
      sectionPath: ["Tickets", "Returning a ticket"],
      text: "You can return a ticket up to **48 hours before the performance starts**.",
      source: "kb/tickets.md",
      contentHash: "a".repeat(64),
    };
    const queries: string[] = [];
    const messageId = randomUUID();
    const saved: string[] = [];
    const store: ConversationStore = {
      async findConversation(id) {
        return { id, status: "bot" };
      },
      async listLoggedSupportTickets() {
        return [];
      },
      listResolvedHandoffTimes: async () => [],
      async saveAssistantTurn(turn) {
        saved.push(turn.text);
        return { messageId };
      },
    };
    const events: AgentEvent[] = [];

    const result = await runAgent(
      {
        userId: randomUUID(),
        conversationId: randomUUID(),
        messages: [{ role: "user", text: STUB_FAQ_TRIGGER }],
        now: new Date("2027-01-13T12:00:00Z"),
        model: createFixedStubModel(),
      },
      {
        store,
        tools: createFaqTools({
          async search(query) {
            queries.push(query);
            return [hit];
          },
        }),
        emit: (event) => events.push(event),
        clock: () => 0,
      },
    );

    expect(result.outcome).toBe("reply");
    expect(queries).toHaveLength(1);
    expect(saved).toEqual([STUB_FAQ_REPLY]);
    const deltas = events.filter((event) => event.type === "text_delta");
    expect(deltas.map((event) => event.text).join("")).toBe(STUB_FAQ_REPLY);
    for (const event of deltas) expect(event.text).not.toContain("[[cite:");
    expect(events.filter((event) => event.type === "citation")).toEqual([
      {
        type: "citation",
        chunkId: FIRST_ID,
        sectionPath: "Tickets > Returning a ticket",
        quote: hit.text,
      },
    ]);
    expect(events.at(-1)).toEqual({
      type: "done",
      messageId,
      unsourced: false,
    });
  });
});

// US-16b (plan SH1, SH2; answer 2): the handoff trigger gets one
// handoff_to_human call with the fixed English input and no text, so e2e
// reaches the notice over the real loop and tool.
describe("createFixedStubModel: the handoff trigger", () => {
  const handoffRequest = (
    text: string = STUB_HANDOFF_TRIGGER,
  ): ModelRequest => ({
    model: "claude-haiku-5-5",
    max_tokens: 10,
    system: buildSystem(new Date("2027-01-13T12:00:00Z")),
    messages: [{ role: "user", content: text }],
  });

  it("SH1: the trigger is the agreed sentence", () => {
    expect(STUB_HANDOFF_TRIGGER).toBe("I'd like to talk to a person.");
  });

  it("SH1: the trigger gets one handoff_to_human call with the fixed input and no text", async () => {
    const deltas: string[] = [];
    const message = await createFixedStubModel().stream(handoffRequest(), {
      signal: new AbortController().signal,
      onTextDelta: (text) => deltas.push(text),
    });
    expect(deltas).toEqual([]);
    expect(message.stop_reason).toBe("tool_use");
    expect(message.content).toEqual([
      expect.objectContaining({
        type: "tool_use",
        name: "handoff_to_human",
        input: STUB_HANDOFF_INPUT,
      }),
    ]);
    expect(HandoffInput.safeParse(STUB_HANDOFF_INPUT).success).toBe(true);
    expect(STUB_HANDOFF_INPUT).toEqual({
      reason: "Visitor asked for a person",
      summary: "The visitor asked to talk to a person.",
    });
  });

  it("SH1: matches the trigger after trimming, in any case", async () => {
    const message = await createFixedStubModel().stream(
      handoffRequest("  I'D LIKE TO TALK TO A PERSON.  "),
      { signal: new AbortController().signal, onTextDelta: noop },
    );
    expect(message.stop_reason).toBe("tool_use");
  });

  it("SH2: through runAgent the turn ends after the call with the notice and one model call", async () => {
    const conversationId = randomUUID();
    const noticeId = randomUUID();
    const requests: ModelRequest[] = [];
    const fixed = createFixedStubModel();
    const model: ChatModel = {
      stream(request, options) {
        requests.push(request);
        return fixed.stream(request, options);
      },
    };
    const handOff = vi.fn<HandoffData["handOff"]>(async (handoff) => ({
      noticeId,
      notice: handoff.notice,
      replyId: null,
    }));
    const store: ConversationStore = {
      async findConversation(id) {
        return { id, status: "bot" };
      },
      async listLoggedSupportTickets() {
        return [];
      },
      listResolvedHandoffTimes: async () => [],
      async saveAssistantTurn() {
        throw new Error("Nothing is saved by the core after a handoff");
      },
    };
    const events: AgentEvent[] = [];

    const result = await runAgent(
      {
        userId: randomUUID(),
        conversationId,
        messages: [{ role: "user", text: STUB_HANDOFF_TRIGGER }],
        now: new Date("2027-01-13T12:00:00Z"),
        model,
      },
      {
        store,
        tools: createHandoffTools({ handOff }),
        emit: (event) => events.push(event),
      },
    );

    expect(requests).toHaveLength(1);
    expect(result).toMatchObject({ outcome: "handoff", messageId: noticeId });
    expect(handOff).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: STUB_HANDOFF_INPUT.reason,
        summaryEn: STUB_HANDOFF_INPUT.summary,
        reply: null,
      }),
    );
    expect(events.at(-1)).toEqual({ type: "notice", text: HANDOFF_NOTICE });
    expect(events.some((event) => event.type === "text_delta")).toBe(false);
  });
});
