import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentEventSchema, type AgentEvent } from "@/agent/events";
import {
  createStubModel,
  STUB_HANDOFF_TRIGGER,
  type StubModel,
  type StubStep,
} from "@/agent/model/stub";
import { RESOLVED_HANDOFF_MARKER } from "@/agent/history";
import { HANDOFF_NOTICE } from "@/agent/tools/handoff";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { createChatDeps, handleChat } from "./chat-handlers";
import { handleGetConversationMessages } from "./conversation-messages-handlers";
import { handleOperatorReply, handleOperatorStatus } from "./operator-handlers";
import { signIn, type PersonaChoice } from "./session";

// US-17a AC5 and the story's "the bot then sees the operator replies as
// labelled history" (SPEC §5.3, §6.3 steps 5-6; Decision log "US-17 scope"
// (3), (5); plan I1): a handoff through POST /api/chat, an operator reply
// and a resolve through the operator handlers, then the next chat message
// is answered by the (stub) model, whose input holds the labelled reply.

const MINUTE = 60 * 1000;
const NOW = new Date("2027-11-10T12:00:00Z");
const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;

type Jar = Record<string, string>;

let minute = 0;
const tick = () => new Date(NOW.getTime() + ++minute * MINUTE);
const visitorsSeen = new Set<string>();

beforeAll(async () => {
  await applySeed(getDb(), NOW);
}, TIMEOUT);

afterAll(async () => {
  await getDb().demoVisitor.deleteMany({
    where: { id: { in: [...visitorsSeen] } },
  });
}, TIMEOUT);

function request(
  path: string,
  jar: Jar,
  init: { method?: string; body?: string } = {},
) {
  const headers = new Headers({ origin: ORIGIN });
  const cookie = Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  if (cookie) headers.set("cookie", cookie);
  if (init.body !== undefined) headers.set("content-type", "application/json");
  return new NextRequest(`${ORIGIN}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body,
  });
}

async function login(persona: PersonaChoice, jar: Jar = {}): Promise<Jar> {
  const response = NextResponse.json({});
  await signIn(request("/api/demo-login", jar), response, persona, {
    db: getDb(),
    now: tick(),
  });
  const next = { ...jar };
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const eq = pair.indexOf("=");
    next[pair.slice(0, eq).trim()] = pair.slice(eq + 1);
  }
  visitorsSeen.add(next.demo_visitor_id);
  return next;
}

const step = (content: unknown[], stop_reason: string): StubStep => ({
  message: { content, stop_reason },
});
const textBlock = (text: string) => ({ type: "text", text, citations: null });

async function send(
  jar: Jar,
  model: StubModel,
  text: string,
  conversationId: string | null,
  now = tick(),
) {
  const tasks: Promise<void>[] = [];
  const response = await handleChat(
    request("/api/chat", jar, {
      method: "POST",
      body: JSON.stringify({
        conversationId,
        clientMessageId: randomUUID(),
        text,
      }),
    }),
    createChatDeps({
      db: getDb(),
      now,
      model,
      runInBackground: (task) => {
        tasks.push(task);
      },
    }),
  );
  const raw = await response.text();
  await Promise.all(tasks);
  const events: AgentEvent[] = raw
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => AgentEventSchema.parse(JSON.parse(line)));
  return {
    status: response.status,
    events,
    conversationId: response.headers.get("x-conversation-id"),
  };
}

async function poll(jar: Jar, conversationId: string) {
  const response = await handleGetConversationMessages(
    request(`/api/conversations/${conversationId}/messages`, jar),
    conversationId,
    { db: getDb(), now: tick() },
  );
  expect(response.status).toBe(200);
  return response.json();
}

describe("operator reply and resolve through the chat (US-17a AC5)", () => {
  it(
    "I1: after a resolve the next message gets a bot reply, and the model sees the labelled operator reply",
    async () => {
      const customer = await login("a");
      const operator = await login("operator", customer);
      const OPERATOR_TEXT = "Sam here. I've spoken to the usher; I'm sorry.";

      // 1. The handoff.
      const handoff = await send(
        customer,
        createStubModel([
          step(
            [
              {
                type: "tool_use",
                id: "tu_h",
                name: "handoff_to_human",
                input: {
                  reason: "Complaint about an usher",
                  summary: "The visitor says an usher was rude.",
                },
              },
            ],
            "tool_use",
          ),
        ]),
        STUB_HANDOFF_TRIGGER,
        null,
      );
      expect(handoff.status).toBe(200);
      const conversationId = handoff.conversationId!;
      const waiting = await poll(customer, conversationId);
      expect(waiting.status).toBe("handed_off");
      const ticketId: string = waiting.handoffTicketId;
      expect(ticketId).toEqual(expect.any(String));

      // 2. The operator's reply.
      const replied = await handleOperatorReply(
        request(`/api/operator/tickets/${ticketId}/reply`, operator, {
          method: "POST",
          body: JSON.stringify({
            clientMessageId: randomUUID(),
            text: OPERATOR_TEXT,
          }),
        }),
        ticketId,
        { db: getDb(), now: tick() },
      );
      expect(replied.status).toBe(201);

      // 3. The customer's poll shows it.
      const shown = await poll(customer, conversationId);
      expect(shown.messages.map((m: { text: string }) => m.text)).toEqual([
        OPERATOR_TEXT,
      ]);

      // 4. The resolve.
      const resolved = await handleOperatorStatus(
        request(`/api/operator/tickets/${ticketId}/status`, operator, {
          method: "POST",
          body: JSON.stringify({ status: "resolved" }),
        }),
        ticketId,
        { db: getDb(), now: tick() },
      );
      expect(resolved.status).toBe(200);

      // 5. The next message gets a bot reply.
      const model = createStubModel([
        step([textBlock("Glad that is sorted.")], "end_turn"),
      ]);
      const next = await send(customer, model, "Thank you.", conversationId);
      expect(next.status).toBe(200);
      expect(next.events).toContainEqual({
        type: "text_delta",
        text: "Glad that is sorted.",
      });
      expect(next.events.some((event) => event.type === "done")).toBe(true);

      // 6. The model saw the labelled reply and no notice.
      expect(model.requests).toHaveLength(1);
      const messages = model.requests[0].messages;
      expect(messages).toContainEqual({
        role: "assistant",
        content: `Duty manager: ${OPERATOR_TEXT}`,
      });
      expect(JSON.stringify(messages)).not.toContain(HANDOFF_NOTICE);
      expect(messages.at(-1)).toEqual({ role: "user", content: "Thank you." });

      // 7. The poll reports the bot again.
      const after = await poll(customer, conversationId);
      expect(after.status).toBe("bot");
      expect(after.handoffTicketId).toBeNull();
    },
    TIMEOUT,
  );
});

// Decision log "Resolved handoffs in the prompt", "Resolve marker in the
// history": the turn after a resolve knows the handoff is resolved and sees
// where it ended, and its system prompt has none of the handoff's or the
// conversation's text.
describe("the turn after a resolve knows the handoff is resolved", () => {
  const REASON = "Complaint about cold foyer";
  const SUMMARY = "The visitor says the foyer was freezing.";
  const COMPLAINT = "I want to complain, the foyer was like an icebox.";
  const OPERATOR_TEXT = "Sam here. The boiler has been repaired.";
  const NEXT = "Hello there, box office.";
  const RESOLVED_LINE =
    "Handoffs to the duty manager already resolved in this conversation: 1. The conversation is back with you, the assistant.";
  const MARKER = {
    role: "assistant",
    content: RESOLVED_HANDOFF_MARKER,
  };

  const systemOf = (model: StubModel) => {
    expect(model.requests).toHaveLength(1);
    return model.requests[0].system as Array<{ text: string }>;
  };

  // A complaint is handed off, optionally answered, and resolved; then the
  // customer's next message gets a bot reply. `requestTime` gives that
  // request's `now` from the time of the resolve.
  async function nextTurnAfterResolve(
    operatorText: string | null,
    requestTime?: (resolvedAt: Date) => Date,
  ) {
    const customer = await login("a");
    const operator = await login("operator", customer);
    const handoffModel = createStubModel([
      step(
        [
          {
            type: "tool_use",
            id: "tu_h",
            name: "handoff_to_human",
            input: { reason: REASON, summary: SUMMARY },
          },
        ],
        "tool_use",
      ),
    ]);
    const handoff = await send(customer, handoffModel, COMPLAINT, null);
    const conversationId = handoff.conversationId!;
    const waiting = await poll(customer, conversationId);
    expect(waiting.status).toBe("handed_off");
    const ticketId: string = waiting.handoffTicketId;

    if (operatorText !== null) {
      const replied = await handleOperatorReply(
        request(`/api/operator/tickets/${ticketId}/reply`, operator, {
          method: "POST",
          body: JSON.stringify({
            clientMessageId: randomUUID(),
            text: operatorText,
          }),
        }),
        ticketId,
        { db: getDb(), now: tick() },
      );
      expect(replied.status).toBe(201);
    }
    const resolvedAt = tick();
    const resolved = await handleOperatorStatus(
      request(`/api/operator/tickets/${ticketId}/status`, operator, {
        method: "POST",
        body: JSON.stringify({ status: "resolved" }),
      }),
      ticketId,
      { db: getDb(), now: resolvedAt },
    );
    expect(resolved.status).toBe(200);

    const model = createStubModel([
      step([textBlock("Good to hear from you.")], "end_turn"),
    ]);
    const next = await send(
      customer,
      model,
      NEXT,
      conversationId,
      requestTime?.(resolvedAt),
    );
    expect(next.events.at(-1)?.type).toBe("done");
    return { handoffModel, model, customer, conversationId };
  }

  function expectOnlyTheFact(handoffModel: StubModel, model: StubModel) {
    expect(systemOf(handoffModel)[1].text).not.toContain("already resolved");
    const system = systemOf(model);
    expect(system).toHaveLength(2);
    const [dateLine, ...facts] = system[1].text.split("\n");
    expect(dateLine).toMatch(/^Current date and time at the theatre: /);
    expect(facts).toEqual([RESOLVED_LINE]);
    for (const text of [REASON, SUMMARY, COMPLAINT, OPERATOR_TEXT, NEXT]) {
      expect(JSON.stringify(system)).not.toContain(text);
    }
  }

  it(
    "I2: with an operator reply",
    async () => {
      const { handoffModel, model } = await nextTurnAfterResolve(OPERATOR_TEXT);
      expectOnlyTheFact(handoffModel, model);
      expect(model.requests[0].messages).toEqual([
        { role: "user", content: COMPLAINT },
        { role: "assistant", content: `Duty manager: ${OPERATOR_TEXT}` },
        MARKER,
        { role: "user", content: NEXT },
      ]);
    },
    TIMEOUT,
  );

  it(
    "I3: without a reply, the marker separates the complaint from the next message",
    async () => {
      const { handoffModel, model } = await nextTurnAfterResolve(null);
      expectOnlyTheFact(handoffModel, model);
      expect(model.requests[0].messages).toEqual([
        { role: "user", content: COMPLAINT },
        MARKER,
        { role: "user", content: NEXT },
      ]);
    },
    TIMEOUT,
  );

  it(
    "I4: a request taken just before the resolve that runs as bot has the marker before its message, also on the next turn",
    async () => {
      const { handoffModel, model, customer, conversationId } =
        await nextTurnAfterResolve(
          null,
          (resolvedAt) => new Date(resolvedAt.getTime() - 1),
        );
      expectOnlyTheFact(handoffModel, model);
      const marked = [
        { role: "user", content: COMPLAINT },
        MARKER,
        { role: "user", content: NEXT },
      ];
      expect(model.requests[0].messages).toEqual(marked);

      const later = createStubModel([
        step([textBlock("You're welcome.")], "end_turn"),
      ]);
      await send(customer, later, "Thank you.", conversationId);
      expect(later.requests[0].messages).toEqual([
        ...marked,
        { role: "assistant", content: "Good to hear from you." },
        { role: "user", content: "Thank you." },
      ]);
    },
    TIMEOUT,
  );
});
