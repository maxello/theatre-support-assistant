import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AgentEventSchema, type AgentEvent } from "@/agent/events";
import { createStubModel, type StubModel } from "@/agent/model/stub";
import { runAgent } from "@/agent/run-agent";
import { getDb } from "@/db/client";
import { chunkKb, readKbFiles } from "@/db/kb/files";
import type { KbChunk } from "@/db/kb/chunk";
import { applySeed } from "@/db/seed/apply";
import {
  createChatDeps,
  handleChat,
  type ChatDeps,
  type RunAgentFn,
} from "./chat-handlers";
import { loadLatestConversation } from "./chat-history";
import { signIn } from "./session";

// US-11b AC3-AC6 (SPEC §5.5, §7.4; Decision log "US-11b details"; plan Q6,
// D1-D5): POST /api/chat through the real wiring with the real search_faq
// on theatre_test (the knowledge base loaded by the global setup). A
// scripted stub model searches, then cites; the citation comes from the
// search result, is stored with the message, replayed on a retry and
// restored with the conversation; the model never sees a marker again.

const MINUTE = 60 * 1000;
const NOW = new Date("2027-03-26T10:00:00Z");
const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;
const QUERY = "Can I return a ticket I cannot use?";
const ANSWER = "You can return a ticket up to 48 hours before.";

type Jar = Record<string, string>;

let minute = 0;
const tick = () => new Date(NOW.getTime() + ++minute * MINUTE);
const visitorsSeen = new Set<string>();
let personaA = "";
let returns: KbChunk;

function request(
  path: string,
  jar: Jar,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
) {
  const cookie = Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  const headers = new Headers(init.headers);
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(`${ORIGIN}${path}`, { ...init, headers });
}

async function signInAsA(): Promise<Jar> {
  const jar: Jar = {};
  const response = NextResponse.json({});
  await signIn(request("/api/demo-login", {}), response, "a", {
    db: getDb(),
    now: tick(),
  });
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const eq = pair.indexOf("=");
    jar[pair.slice(0, eq).trim()] = pair.slice(eq + 1);
  }
  visitorsSeen.add(jar.demo_visitor_id);
  return jar;
}

// Searches the real index, then answers citing `id` with a marker split
// across two deltas.
const citingModel = (id: string): StubModel =>
  createStubModel([
    {
      message: {
        content: [
          {
            type: "tool_use",
            id: "tu_faq",
            name: "search_faq",
            input: { query: QUERY },
          },
        ],
        stop_reason: "tool_use",
      },
    },
    {
      message: {
        content: [
          {
            type: "text",
            text: `${ANSWER} [[cite:${id.slice(0, 5)}`,
            citations: null,
          },
          { type: "text", text: `${id.slice(5)}]]`, citations: null },
        ],
        stop_reason: "end_turn",
      },
    },
  ]);

const replyModel = (text: string): StubModel =>
  createStubModel([
    {
      message: {
        content: [{ type: "text", text, citations: null }],
        stop_reason: "end_turn",
      },
    },
  ]);

async function send(
  jar: Jar,
  options: { clientMessageId?: string; model: StubModel; text?: string },
) {
  const tasks: Promise<void>[] = [];
  const spy = vi.fn<RunAgentFn>(runAgent);
  const deps: ChatDeps = {
    ...createChatDeps({
      db: getDb(),
      now: tick(),
      model: options.model,
      runInBackground: (task) => {
        tasks.push(task);
      },
    }),
    runAgent: spy,
  };
  const clientMessageId = options.clientMessageId ?? randomUUID();
  const response = await handleChat(
    request("/api/chat", jar, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: null,
        clientMessageId,
        text: options.text ?? "Can I return my ticket?",
      }),
    }),
    deps,
  );
  const raw = await response.text();
  await Promise.all(tasks);
  expect(response.status).toBe(200);
  const events: AgentEvent[] = raw
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => AgentEventSchema.parse(JSON.parse(line)));
  return { events, runAgent: spy, clientMessageId };
}

const citationsOf = (events: AgentEvent[]) =>
  events.filter((event) => event.type === "citation");
const doneOf = (events: AgentEvent[]) => {
  const done = events.at(-1);
  expect(done?.type).toBe("done");
  return done as Extract<AgentEvent, { type: "done" }>;
};
const textOf = (events: AgentEvent[]) =>
  events
    .filter((event) => event.type === "text_delta")
    .map((event) => (event.type === "text_delta" ? event.text : ""))
    .join("");

const expectedCitation = () => ({
  chunkId: returns.id,
  sectionPath: returns.sectionPath.join(" > "),
  quote: returns.text,
});

beforeAll(async () => {
  await applySeed(getDb(), NOW);
  personaA = (
    await getDb().user.findUniqueOrThrow({
      where: { personaKey: "a" },
      select: { id: true },
    })
  ).id;
  const chunk = chunkKb(readKbFiles()).find((c) =>
    c.id.startsWith("tickets/returning-a-ticket#"),
  );
  expect(chunk).toBeDefined();
  returns = chunk!;
}, TIMEOUT);

afterAll(async () => {
  await getDb().demoVisitor.deleteMany({
    where: { id: { in: [...visitorsSeen] } },
  });
}, TIMEOUT);

describe("citations through POST /api/chat (US-11b)", () => {
  it(
    "D1: streams the stripped text, the citation from the search, then done, and stores them",
    async () => {
      const jar = await signInAsA();
      const { events } = await send(jar, { model: citingModel(returns.id) });

      expect(events).toContainEqual({
        type: "tool_finished",
        tool: "search_faq",
        status: "ok",
      });
      for (const event of events) {
        if (event.type === "text_delta") {
          expect(event.text).not.toContain("[[cite:");
        }
      }
      expect(textOf(events)).toBe(ANSWER);
      expect(events.slice(-2)).toEqual([
        { type: "citation", ...expectedCitation() },
        expect.objectContaining({ type: "done", unsourced: false }),
      ]);

      const stored = await getDb().message.findUniqueOrThrow({
        where: { id: doneOf(events).messageId },
        select: { text: true, citations: true, unsourced: true },
      });
      expect(stored).toEqual({
        text: ANSWER,
        citations: [expectedCitation()],
        unsourced: false,
      });
    },
    TIMEOUT,
  );

  it(
    "D2: replays the text, the citations and done on a retry, without running the turn",
    async () => {
      const jar = await signInAsA();
      const first = await send(jar, { model: citingModel(returns.id) });
      expect(citationsOf(first.events)).toHaveLength(1);

      const retry = await send(jar, {
        clientMessageId: first.clientMessageId,
        model: createStubModel([]),
      });

      expect(retry.runAgent).not.toHaveBeenCalled();
      expect(retry.events).toEqual([
        { type: "text_delta", text: ANSWER },
        ...citationsOf(first.events),
        doneOf(first.events),
      ]);
    },
    TIMEOUT,
  );

  it(
    "D3: drops invalid stored citations with one log and still replays the text",
    async () => {
      const jar = await signInAsA();
      const first = await send(jar, { model: citingModel(returns.id) });
      const done = doneOf(first.events);
      await getDb().message.update({
        where: { id: done.messageId },
        data: {
          citations: [
            { chunkId: "x#0", sectionPath: "Hidden path", quote: "" },
          ],
        },
      });

      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      try {
        const retry = await send(jar, {
          clientMessageId: first.clientMessageId,
          model: createStubModel([]),
        });

        expect(retry.runAgent).not.toHaveBeenCalled();
        expect(retry.events).toEqual([
          { type: "text_delta", text: ANSWER },
          done,
        ]);
        expect(consoleError).toHaveBeenCalledOnce();
        const logged = JSON.stringify(consoleError.mock.calls);
        expect(logged).not.toContain(ANSWER);
        expect(logged).not.toContain("Hidden path");
      } finally {
        consoleError.mockRestore();
      }
    },
    TIMEOUT,
  );

  it(
    "D4: an unknown id is stored and replayed as unsourced, without citations",
    async () => {
      const jar = await signInAsA();
      const first = await send(jar, {
        model: citingModel("tickets/made-up-section#9"),
      });

      expect(textOf(first.events)).toBe(ANSWER);
      expect(citationsOf(first.events)).toEqual([]);
      expect(doneOf(first.events).unsourced).toBe(true);
      const stored = await getDb().message.findUniqueOrThrow({
        where: { id: doneOf(first.events).messageId },
        select: { citations: true, unsourced: true },
      });
      expect(stored).toEqual({ citations: null, unsourced: true });

      const retry = await send(jar, {
        clientMessageId: first.clientMessageId,
        model: createStubModel([]),
      });
      expect(retry.events).toEqual([
        { type: "text_delta", text: ANSWER },
        doneOf(first.events),
      ]);
    },
    TIMEOUT,
  );

  it(
    "D5: the next turn sends the stored text without markers; the page restores the citations",
    async () => {
      const jar = await signInAsA();
      const first = await send(jar, { model: citingModel(returns.id) });
      const replyId = doneOf(first.events).messageId;

      const next = replyModel("You are welcome.");
      await send(jar, { model: next, text: "Thanks!" });

      expect(next.requests).toHaveLength(1);
      const sent = JSON.stringify(next.requests[0].messages);
      expect(sent).toContain(ANSWER);
      expect(sent).not.toContain("[[cite:");
      expect(sent).not.toContain(returns.id);

      const history = await loadLatestConversation(getDb(), {
        userId: personaA,
        visitorId: jar.demo_visitor_id,
        now: tick(),
      });
      expect(history?.messages.find((m) => m.id === replyId)).toEqual({
        id: replyId,
        role: "assistant",
        text: ANSWER,
        citations: [expectedCitation()],
      });
    },
    TIMEOUT,
  );
});
