import { createHmac, randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { NextRequest, NextResponse } from "next/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { createFixedStubModel, createStubModel } from "@/agent/model/stub";
import type { ChatModel } from "@/agent/model/types";
import { runAgent, type AgentResult } from "@/agent/run-agent";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { handleDemoLogin } from "./auth-handlers";
import {
  createChatDeps,
  handleChat,
  type ChatDeps,
  type RunAgentFn,
} from "./chat-handlers";
import { cleanupDaily } from "./cleanup";
import { cleanupUsageCounters } from "./limits/counters";
import { DEV_IP_HASH_SECRET } from "./limits/ip";
import { createRequestLimits } from "./limits/limits";
import { signIn, type PersonaChoice } from "./session";

// US-9a: demo limits through the route handlers with the real wiring
// (sessions, Prisma data layer, usage_counters, the real runAgent with the
// stub model) on theatre_test (SPEC §4, §8.3; Decision log "Limit
// enforcement", "Model cost accounting", "IP hashing", "Chat body cap", "US-9a
// plan review"). Limit values and the IP secret are injected per test through
// `env`; usage_counters is cleared before each test. Without VERCEL_ENV the
// IP key is the HMAC of `x-forwarded-for` (or `unknown`) with the dev secret.
// Sign-ins and requests get a later `now` each (one minute per call, all on
// NOW's UTC day), so stored user and assistant messages stay in order. After
// each test, unless the test allows it: console.error was not called, and
// every turn that ran saved an assistant reply.

const NOW = new Date("2027-01-13T12:00:00Z");
const DAY = new Date("2027-01-13T00:00:00Z");
const NEXT_DAY = new Date("2027-01-14T00:00:00Z");
const MINUTE = 60 * 1000;
const ORIGIN = "http://localhost:3000";
const TIMEOUT = 120_000;
const NO_STORE = "private, no-store";
const CAP = 16 * 1024;
const IP = "203.0.113.7";
const OTHER_IP = "198.51.100.23";

type Env = Record<string, string | undefined>;
type Jar = Record<string, string>;

const hmac = (secret: string, value: string) =>
  createHmac("sha256", secret).update(value).digest("hex");
const ipKey = (ip: string) => hmac(DEV_IP_HASH_SECRET, ip);

const visitorsSeen = new Set<string>();

let minute = 0;
// The next instant of the file's clock: NOW + 1 min per call.
const tick = () => new Date(NOW.getTime() + ++minute * MINUTE);

// The response streams of this test's turns that ran (runAgent was called).
const turnsRun: string[] = [];
let errorLogsAllowed = false;
let missingRepliesAllowed = false;
// For a test whose path logs an error on purpose.
const allowErrorLogs = () => {
  errorLogsAllowed = true;
};
// For a test whose turns end without a saved reply on purpose.
const allowMissingReplies = () => {
  missingRepliesAllowed = true;
};

function cookieHeader(jar: Jar): string {
  return Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

function readCookies(response: NextResponse, jar: Jar = {}): Jar {
  const next: Jar = { ...jar };
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const eq = pair.indexOf("=");
    next[pair.slice(0, eq).trim()] = pair.slice(eq + 1);
  }
  if (next.demo_visitor_id) visitorsSeen.add(next.demo_visitor_id);
  return next;
}

// A browser signed in as `persona` at `now` (not through the login route,
// so it is not counted as a demo login).
async function signInAs(
  persona: PersonaChoice = "a",
  now: Date = tick(),
): Promise<Jar> {
  const response = NextResponse.json({});
  await signIn(
    new NextRequest(`${ORIGIN}/api/demo-login`, { method: "POST" }),
    response,
    persona,
    { db: getDb(), now },
  );
  return readCookies(response);
}

const visitorOf = (jar: Jar) => jar.demo_visitor_id;

interface SendOptions {
  now?: Date;
  env?: Env;
  ip?: string | null;
  conversationId?: string | null;
  clientMessageId?: string;
  text?: string;
  // Replaces the JSON body.
  rawBody?: BodyInit;
  model?: ChatModel;
  deps?: Partial<ChatDeps>;
}

// One chat request through the real wiring; reads the whole response and
// waits for the background turn. `runAgent` spies on the runner in use
// (deps.runAgent if given, else the real one).
async function send(jar: Jar, options: SendOptions = {}) {
  const tasks: Promise<void>[] = [];
  const spy = vi.fn<RunAgentFn>(options.deps?.runAgent ?? runAgent);
  const deps: ChatDeps = {
    ...createChatDeps({
      db: getDb(),
      now: options.now ?? tick(),
      model: options.model ?? createFixedStubModel(),
      runInBackground: (task) => {
        tasks.push(task);
      },
      env: options.env ?? {},
    }),
    ...options.deps,
    runAgent: spy,
  };
  const headers: Record<string, string> = {
    origin: ORIGIN,
    "content-type": "application/json",
  };
  const ip = options.ip === undefined ? IP : options.ip;
  if (ip !== null) headers["x-forwarded-for"] = ip;
  const cookie = cookieHeader(jar);
  if (cookie) headers.cookie = cookie;
  const clientMessageId = options.clientMessageId ?? randomUUID();
  const body =
    options.rawBody ??
    JSON.stringify({
      conversationId:
        options.conversationId === undefined ? null : options.conversationId,
      clientMessageId,
      text: options.text ?? "Hello there",
    });
  const response = await handleChat(
    new NextRequest(`${ORIGIN}/api/chat`, {
      method: "POST",
      headers,
      body,
      duplex: "half",
    } as ConstructorParameters<typeof NextRequest>[1]),
    deps,
  );
  const raw = await response.text();
  await Promise.all(tasks);
  if (spy.mock.calls.length > 0) turnsRun.push(raw);
  return {
    response,
    raw,
    json: () => JSON.parse(raw) as unknown,
    runAgent: spy,
    clientMessageId,
    conversationId: response.headers.get("x-conversation-id"),
  };
}

async function login(
  persona: string,
  options: { ip?: string; env?: Env; now?: Date; origin?: string | null } = {},
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-forwarded-for": options.ip ?? IP,
  };
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  if (origin !== null) headers.origin = origin;
  const response = await handleDemoLogin(
    new NextRequest(`${ORIGIN}/api/demo-login`, {
      method: "POST",
      headers,
      body: JSON.stringify({ persona }),
    }),
    {
      db: getDb(),
      now: options.now ?? NOW,
      limits: createRequestLimits(getDb(), options.env ?? {}),
      lazyCleanup: { run: async () => {}, runInBackground: () => {} },
    },
  );
  readCookies(response);
  return response;
}

const rows = () =>
  getDb().usageCounter.findMany({
    orderBy: [{ windowDate: "asc" }, { scope: "asc" }, { key: "asc" }],
  });

const counter = (
  scope: "visitor" | "ip" | "global",
  key: string,
  windowDate: Date = DAY,
) =>
  getDb().usageCounter.findUnique({
    where: { scope_key_windowDate: { scope, key, windowDate } },
  });

const messagesOf = async (
  scope: "visitor" | "ip" | "global",
  key: string,
  windowDate: Date = DAY,
) => (await counter(scope, key, windowDate))?.messages ?? 0;

const countByClientId = (clientMessageId: string) =>
  getDb().message.count({ where: { clientMessageId } });

function expectNotice(
  result: { response: Response; raw: string },
  kind: string,
) {
  expect(result.response.status).toBe(429);
  expect(result.response.headers.get("cache-control")).toBe(NO_STORE);
  expect(JSON.parse(result.raw)).toEqual({
    notice: { kind, text: expect.stringMatching(/\S/) },
  });
}

let consoleWarn: MockInstance<typeof console.warn>;
let consoleError: MockInstance<typeof console.error>;

// The turn's stream ends with `done`, and its message is a stored
// assistant reply.
async function expectReplySaved(raw: string) {
  const events = raw
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { type: string; messageId?: string });
  const done = events.find((event) => event.type === "done");
  expect(done, "the turn ended with done").toBeDefined();
  const message = await getDb().message.findUnique({
    where: { id: done!.messageId! },
  });
  expect(message?.role).toBe("assistant");
}

function expectLogsClean(...secrets: string[]) {
  for (const call of [...consoleWarn.mock.calls, ...consoleError.mock.calls]) {
    for (const secret of secrets) {
      expect(inspect(call, { depth: 10 })).not.toContain(secret);
    }
  }
}

beforeAll(async () => {
  await applySeed(getDb(), NOW);
}, TIMEOUT);

beforeEach(async () => {
  turnsRun.length = 0;
  errorLogsAllowed = false;
  missingRepliesAllowed = false;
  await getDb().usageCounter.deleteMany();
  consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  try {
    if (!errorLogsAllowed) expect(consoleError).not.toHaveBeenCalled();
    if (!missingRepliesAllowed) {
      for (const raw of turnsRun) await expectReplySaved(raw);
    }
  } finally {
    vi.restoreAllMocks();
  }
});

afterAll(async () => {
  await getDb().usageCounter.deleteMany();
  await getDb().demoVisitor.deleteMany({
    where: { id: { in: [...visitorsSeen] } },
  });
}, TIMEOUT);

describe("visitor limit (AC4)", () => {
  it(
    "lets the 20th message through and answers the 21st with 429 visitor",
    async () => {
      const jar = await signInAs();
      let conversationId: string | null = null;
      for (let i = 1; i <= 20; i += 1) {
        const result = await send(jar, { conversationId });
        expect(result.response.status, `message ${i}`).toBe(200);
        conversationId = result.conversationId;
      }
      const over = await send(jar, {
        conversationId,
        text: "One more, please",
      });

      expectNotice(over, "visitor");
      expect(over.runAgent).not.toHaveBeenCalled();
      expect(await countByClientId(over.clientMessageId)).toBe(0);
      expect(await messagesOf("visitor", visitorOf(jar))).toBe(20);
      expect(await messagesOf("ip", ipKey(IP))).toBe(20);
      expect(await messagesOf("global", "global")).toBe(20);
      expect(consoleWarn).toHaveBeenCalledWith("chat limit hit", {
        kind: "visitor",
      });
      expectLogsClean("One more, please", IP);
    },
    TIMEOUT,
  );
});

describe("IP limit (AC4)", () => {
  it(
    "counts two visitors on one IP together",
    async () => {
      const env = { DEMO_MESSAGES_PER_IP: "3" };
      const first = await signInAs("a");
      const second = await signInAs("b");
      for (let i = 0; i < 2; i += 1) {
        expect((await send(first, { env })).response.status).toBe(200);
      }
      expect((await send(second, { env })).response.status).toBe(200);
      const over = await send(second, { env });

      expectNotice(over, "ip");
      expect(await messagesOf("ip", ipKey(IP))).toBe(3);
      expect(await messagesOf("visitor", visitorOf(second))).toBe(1);
      // Another IP is not affected.
      expect((await send(second, { env, ip: OTHER_IP })).response.status).toBe(
        200,
      );
      expect(consoleWarn).toHaveBeenCalledWith("chat limit hit", {
        kind: "ip",
      });
    },
    TIMEOUT,
  );
});

describe("login limit (AC10)", () => {
  it(
    "lets 30 logins per IP through, both roles, and answers the 31st with 429 login",
    async () => {
      // Not counted: a foreign Origin (403) and a bad body (400).
      expect((await login("a", { origin: null })).status).toBe(403);
      expect((await login("z")).status).toBe(400);

      for (let i = 1; i <= 30; i += 1) {
        const persona = i % 3 === 0 ? "operator" : "a";
        expect((await login(persona)).status, `login ${i}`).toBe(200);
      }
      const over = await login("operator");

      expect(over.status).toBe(429);
      expect(over.headers.get("cache-control")).toBe(NO_STORE);
      expect(await over.json()).toEqual({
        notice: { kind: "login", text: expect.stringMatching(/\S/) },
      });
      expect(over.headers.getSetCookie()).toEqual([]);
      expect((await counter("ip", ipKey(IP)))?.logins).toBe(30);
      expect((await counter("ip", ipKey(IP)))?.messages).toBe(0);
      // Another IP is not affected.
      expect((await login("a", { ip: OTHER_IP })).status).toBe(200);
      expect(consoleWarn).toHaveBeenCalledWith("demo-login limit hit", {
        kind: "login",
      });
      expectLogsClean(IP);
    },
    TIMEOUT,
  );

  it(
    "uses DEMO_LOGINS_PER_IP",
    async () => {
      const env = { DEMO_LOGINS_PER_IP: "2" };
      expect((await login("a", { env })).status).toBe(200);
      expect((await login("b", { env })).status).toBe(200);
      expect((await login("c", { env })).status).toBe(429);
    },
    TIMEOUT,
  );
});

describe("length limit (AC3)", () => {
  it(
    "answers 1001 characters with 429 length and lets 1000 through",
    async () => {
      const jar = await signInAs();
      const long = await send(jar, { text: "a".repeat(1001) });
      expectNotice(long, "length");
      expect(await countByClientId(long.clientMessageId)).toBe(0);
      expect(await rows()).toEqual([]);

      const fits = await send(jar, { text: "a".repeat(1000) });
      expect(fits.response.status).toBe(200);
      expect(await messagesOf("visitor", visitorOf(jar))).toBe(1);
    },
    TIMEOUT,
  );
});

describe("daily budget (AC6)", () => {
  const setCost = (costUsdMicros: number) =>
    getDb().usageCounter.create({
      data: { scope: "global", key: "global", windowDate: DAY, costUsdMicros },
    });

  it(
    "answers 429 budget when today's cost reached the budget",
    async () => {
      await setCost(150_000);
      const jar = await signInAs();
      const result = await send(jar);

      expectNotice(result, "budget");
      expect(result.runAgent).not.toHaveBeenCalled();
      expect(await countByClientId(result.clientMessageId)).toBe(0);
      expect(await messagesOf("visitor", visitorOf(jar))).toBe(0);
      expect(await messagesOf("ip", ipKey(IP))).toBe(0);
      expect(await messagesOf("global", "global")).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "lets a message through one micro-dollar below the budget",
    async () => {
      await setCost(149_999);
      const result = await send(await signInAs());
      expect(result.response.status).toBe(200);
    },
    TIMEOUT,
  );

  it(
    "uses DEMO_DAILY_BUDGET_USD",
    async () => {
      await setCost(10);
      const jar = await signInAs();
      const env = { DEMO_DAILY_BUDGET_USD: "0.00001" };
      expectNotice(await send(jar, { env }), "budget");
    },
    TIMEOUT,
  );

  it(
    "skips the budget in a handed-off conversation but counts visitor and IP",
    async () => {
      // A handed-off conversation gets no bot reply.
      allowMissingReplies();
      await setCost(150_000);
      const jar = await signInAs();
      const user = await getDb().user.findUniqueOrThrow({
        where: { personaKey: "a" },
      });
      const conversation = await getDb().conversation.create({
        data: {
          userId: user.id,
          visitorId: visitorOf(jar),
          status: "handed_off",
          createdAt: NOW,
          lastActiveAt: NOW,
        },
      });
      const result = await send(jar, { conversationId: conversation.id });

      expect(result.response.status).toBe(200);
      expect(await messagesOf("visitor", visitorOf(jar))).toBe(1);
      expect(await messagesOf("ip", ipKey(IP))).toBe(1);
      expect(await messagesOf("global", "global")).toBe(0);
    },
    TIMEOUT,
  );
});

describe("body cap (AC3)", () => {
  it(
    "answers a body over 16 KiB with a generic 413",
    async () => {
      const jar = await signInAs();
      const result = await send(jar, {
        rawBody: JSON.stringify({
          conversationId: null,
          clientMessageId: randomUUID(),
          text: "a".repeat(CAP),
        }),
      });
      expect(result.response.status).toBe(413);
      expect(result.response.headers.get("cache-control")).toBe(NO_STORE);
      expect(result.json()).toEqual({ error: "Request too large" });
      expect(await rows()).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "answers a chunked body without Content-Length over 16 KiB with 413",
    async () => {
      const jar = await signInAs();
      const chunk = new TextEncoder().encode("x".repeat(4096));
      let sent = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent < 5) {
            controller.enqueue(chunk);
            sent += 1;
          } else {
            controller.close();
          }
        },
      });
      const result = await send(jar, { rawBody: stream });
      expect(result.response.status).toBe(413);
      expect(result.json()).toEqual({ error: "Request too large" });
    },
    TIMEOUT,
  );
});

describe("check order (AC3)", () => {
  it(
    "answers 401 for no session with an oversized body",
    async () => {
      const result = await send({}, { rawBody: "x".repeat(CAP + 1) });
      expect(result.response.status).toBe(401);
    },
    TIMEOUT,
  );

  it(
    "answers 413 for an oversized body from a visitor over the limit",
    async () => {
      const env = { DEMO_MESSAGES_PER_VISITOR: "1" };
      const jar = await signInAs();
      expect((await send(jar, { env })).response.status).toBe(200);
      expectNotice(await send(jar, { env }), "visitor");

      const result = await send(jar, { env, rawBody: "x".repeat(CAP + 1) });
      expect(result.response.status).toBe(413);
    },
    TIMEOUT,
  );
});

describe("counting (AC4)", () => {
  it(
    "counts nothing for rejected requests",
    async () => {
      const jar = await signInAs();
      expect((await send({})).response.status).toBe(401);
      expect(
        (await send(jar, { rawBody: "x".repeat(CAP + 1) })).response.status,
      ).toBe(413);
      expect((await send(jar, { rawBody: "{}" })).response.status).toBe(400);
      expect(
        (await send(jar, { conversationId: randomUUID() })).response.status,
      ).toBe(404);
      expect(
        (await send(jar, { text: "a".repeat(1001) })).response.status,
      ).toBe(429);
      expect(await rows()).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "does not count a message rejected by the visitor limit against the IP",
    async () => {
      const env = { DEMO_MESSAGES_PER_VISITOR: "1" };
      const jar = await signInAs();
      expect((await send(jar, { env })).response.status).toBe(200);
      expectNotice(await send(jar, { env }), "visitor");
      expect(await messagesOf("visitor", visitorOf(jar))).toBe(1);
      expect(await messagesOf("ip", ipKey(IP))).toBe(1);
      expect(await messagesOf("global", "global")).toBe(1);
    },
    TIMEOUT,
  );

  it(
    "does not count the replay of a saved reply",
    async () => {
      const jar = await signInAs();
      const first = await send(jar);
      expect(first.response.status).toBe(200);
      const replay = await send(jar, {
        conversationId: first.conversationId,
        clientMessageId: first.clientMessageId,
      });
      expect(replay.response.status).toBe(200);
      expect(replay.runAgent).not.toHaveBeenCalled();
      expect(await messagesOf("visitor", visitorOf(jar))).toBe(1);
      expect(await messagesOf("ip", ipKey(IP))).toBe(1);
    },
    TIMEOUT,
  );

  it(
    "counts a Try again that runs the model again",
    async () => {
      // The first turn fails on purpose; the retry's reply is checked below.
      allowMissingReplies();
      const jar = await signInAs();
      const failing = vi.fn<RunAgentFn>(
        async (_args, deps): Promise<AgentResult> => {
          deps.emit({ type: "error", message: "Sorry" });
          return {
            outcome: "error",
            messageId: null,
            usage: {
              inputTokens: 0,
              cachedInputTokens: 0,
              cacheCreationInputTokens: 0,
              outputTokens: 0,
            },
          };
        },
      );
      const first = await send(jar, { deps: { runAgent: failing } });
      expect(first.response.status).toBe(200);
      expect(await countByClientId(first.clientMessageId)).toBe(0);

      const retry = await send(jar, {
        conversationId: first.conversationId,
        clientMessageId: first.clientMessageId,
      });
      expect(retry.response.status).toBe(200);
      expect(retry.runAgent).toHaveBeenCalledTimes(1);
      await expectReplySaved(retry.raw);
      expect(await messagesOf("visitor", visitorOf(jar))).toBe(2);
    },
    TIMEOUT,
  );

  it(
    "lets exactly the limit through under concurrent requests",
    async () => {
      const env = { DEMO_MESSAGES_PER_VISITOR: "4" };
      const jar = await signInAs();
      const first = await send(jar, { env });
      expect(first.response.status).toBe(200);

      // One conversation per request: the parallel requests race only on
      // the counters, not on one conversation's history.
      const user = await getDb().user.findUniqueOrThrow({
        where: { personaKey: "a" },
      });
      const at = tick();
      const conversations = await Promise.all(
        Array.from({ length: 6 }, () =>
          getDb().conversation.create({
            data: {
              userId: user.id,
              visitorId: visitorOf(jar),
              status: "bot",
              createdAt: at,
              lastActiveAt: at,
            },
          }),
        ),
      );
      const results = await Promise.all(
        conversations.map((conversation) =>
          send(jar, { env, conversationId: conversation.id }),
        ),
      );
      const statuses = results.map((result) => result.response.status).sort();
      expect(statuses).toEqual([200, 200, 200, 429, 429, 429]);
      expect(await messagesOf("visitor", visitorOf(jar))).toBe(4);
      expect(await messagesOf("ip", ipKey(IP))).toBe(4);
      expect(
        await getDb().message.count({
          where: {
            conversationId: { in: conversations.map(({ id }) => id) },
            role: "user",
          },
        }),
      ).toBe(3);
    },
    TIMEOUT,
  );
});

describe("UTC day windows (AC2)", () => {
  it(
    "starts a new window at midnight UTC",
    async () => {
      const env = { DEMO_MESSAGES_PER_VISITOR: "1" };
      const evening = new Date("2027-01-13T23:59:00Z");
      const jar = await signInAs("a", evening);
      expect(
        (await send(jar, { env, now: new Date("2027-01-13T23:59:30Z") }))
          .response.status,
      ).toBe(200);
      expectNotice(
        await send(jar, { env, now: new Date("2027-01-13T23:59:59.999Z") }),
        "visitor",
      );
      expect((await send(jar, { env, now: NEXT_DAY })).response.status).toBe(
        200,
      );
      expect(await messagesOf("visitor", visitorOf(jar), DAY)).toBe(1);
      expect(await messagesOf("visitor", visitorOf(jar), NEXT_DAY)).toBe(1);
    },
    TIMEOUT,
  );
});

describe("cost accounting (AC7, AC8)", () => {
  it(
    "adds the tokens and the cost of a turn to today's global row",
    async () => {
      const model = createStubModel([
        {
          message: {
            content: [{ type: "text", text: "Good evening.", citations: null }],
            stop_reason: "end_turn",
            usage: {
              input_tokens: 3000,
              cache_read_input_tokens: 4000,
              cache_creation_input_tokens: 1000,
              output_tokens: 500,
            },
          },
        },
      ]);
      const result = await send(await signInAs(), { model });
      expect(result.response.status).toBe(200);
      expect(await counter("global", "global")).toMatchObject({
        messages: 1,
        inputTokens: 3000,
        cachedInputTokens: 4000,
        cacheCreationInputTokens: 1000,
        outputTokens: 500,
        costUsdMicros: 715,
      });
    },
    TIMEOUT,
  );

  it(
    "records a call that failed mid-stream (the turn ends in the fallback)",
    async () => {
      // The core logs the model error (name and code only).
      allowErrorLogs();
      const model = createStubModel([
        {
          error: new Error("connection reset"),
          usage: { input_tokens: 2000, output_tokens: 100 },
        },
      ]);
      const result = await send(await signInAs(), { model });
      expect(result.response.status).toBe(200);
      expect(await counter("global", "global")).toMatchObject({
        inputTokens: 2000,
        outputTokens: 100,
        costUsdMicros: 250,
      });
    },
    TIMEOUT,
  );

  it(
    "keeps adding to the row over several turns",
    async () => {
      const turn = () =>
        createStubModel([
          {
            message: {
              content: [{ type: "text", text: "Hi.", citations: null }],
              stop_reason: "end_turn",
              usage: { input_tokens: 1000, output_tokens: 100 },
            },
          },
        ]);
      const jar = await signInAs();
      await send(jar, { model: turn() });
      await send(jar, { model: turn() });
      expect(await counter("global", "global")).toMatchObject({
        messages: 2,
        inputTokens: 2000,
        outputTokens: 200,
        costUsdMicros: 300,
      });
    },
    TIMEOUT,
  );
});

describe("IP hashing (AC9)", () => {
  it(
    "stores the IP only as HMAC-SHA256 with IP_HASH_SECRET",
    async () => {
      const env = { VERCEL_ENV: "preview", IP_HASH_SECRET: "s3cret-for-test" };
      const result = await send(await signInAs(), { env, ip: OTHER_IP });
      expect(result.response.status).toBe(200);
      expect(await messagesOf("ip", hmac("s3cret-for-test", OTHER_IP))).toBe(1);
      const all = await rows();
      expect(all.length).toBeGreaterThan(0);
      expect(JSON.stringify(all)).not.toContain(OTHER_IP);
    },
    TIMEOUT,
  );

  it(
    "answers a generic 500 on Vercel without the secret, counting nothing",
    async () => {
      allowErrorLogs();
      const jar = await signInAs();
      const result = await send(jar, {
        env: { VERCEL_ENV: "production" },
        text: "My secret question",
      });
      expect(result.response.status).toBe(500);
      expect(result.json()).toEqual({ error: "Something went wrong" });
      expect(result.runAgent).not.toHaveBeenCalled();
      expect(await countByClientId(result.clientMessageId)).toBe(0);
      expect(await rows()).toEqual([]);
      expect(consoleError).toHaveBeenCalled();
      expectLogsClean("My secret question", IP);
    },
    TIMEOUT,
  );

  it(
    "answers a generic 500 to a login on Vercel without the secret",
    async () => {
      allowErrorLogs();
      const response = await login("a", { env: { VERCEL_ENV: "production" } });
      expect(response.status).toBe(500);
      expect(await rows()).toEqual([]);
    },
    TIMEOUT,
  );
});

describe("cleanup (AC11)", () => {
  const daysBefore = (days: number) =>
    new Date(DAY.getTime() - days * 24 * 60 * 60 * 1000);

  it(
    "deletes rows older than 7 days and keeps the rest",
    async () => {
      for (const days of [8, 7, 0]) {
        await getDb().usageCounter.create({
          data: { scope: "ip", key: `k${days}`, windowDate: daysBefore(days) },
        });
      }
      expect(await cleanupUsageCounters(getDb(), NOW)).toBe(1);
      expect((await rows()).map((row) => row.key).sort()).toEqual(["k0", "k7"]);
    },
    TIMEOUT,
  );

  it(
    "runs in the daily cleanup and reports its count",
    async () => {
      await getDb().usageCounter.create({
        data: { scope: "global", key: "global", windowDate: daysBefore(30) },
      });
      expect(await cleanupDaily(getDb(), NOW)).toMatchObject({
        usageCounters: 1,
      });
      expect(await rows()).toEqual([]);
    },
    TIMEOUT,
  );
});
