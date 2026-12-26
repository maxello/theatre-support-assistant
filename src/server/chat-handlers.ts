// POST /api/chat (SPEC §5.5, §5.6, §6.3, §8.1, §8.3, §8.4).
// Order: same origin (403), customer session (401), body over 16 KiB (413),
// body schema (400), message length (429 `length`), conversation by (id,
// userId, visitorId) (404); then the user message under the unique
// (conversation_id, client_message_id). A repeated id replays its saved reply
// and its handoff notice, or ends a message of a handed-off conversation
// with `done`, or gets 409, with no limit check (US-16a). A new message is
// counted right before the model (budget, visitor, IP: 429 with a notice; no
// budget check in a handed-off conversation); a rejected one is deleted
// again. Then the turn is streamed as NDJSON, and its model usage is added to
// usage_counters when it ends (Decision log "Limit enforcement", "Model cost
// accounting", "Chat body cap", "US-9a plan review"). Every response is
// `private, no-store`. After the session check, expired conversations and
// sessions are deleted in the background (US-10); an expired conversation
// gets the 404 of a missing one.
//
// Handoff (US-16a; plan R2, R3): a handoff turn streams what the core sent
// (its reply, then the notice). A later message in a handed-off conversation
// is saved and counted, reaches no model, and ends with `done` for the user
// message (no notice again), live and on retry; a message sent before
// another tab's handoff gets that notice. After a failed turn the user
// message is kept when a notice answers it, so a retry replays the notice.
// The first read of the conversation decides (Decision log "Message during a
// resolve"): when it says `handed_off`, the budget is not checked and the
// core is never called, even if a resolve commits right after. The core's own
// status check is for a handoff that commits after a first read of `bot`.

import { NextResponse, type NextRequest } from "next/server";
import { AgentEventSchema, type AgentEvent } from "@/agent/events";
import { ERROR_MESSAGE } from "@/agent/fallbacks";
import type { HistoryMessage } from "@/agent/history";
import type {
  AgentResult,
  AgentUsage,
  RunAgentArgs,
  RunAgentDeps,
} from "@/agent/run-agent";
import type { ChatModel } from "@/agent/model/types";
import { createPrismaStore, type ConversationStore } from "@/agent/store";
import { runAgent } from "@/agent/run-agent";
import { createFaqTools } from "@/agent/tools/faq";
import { createMyTicketsTools } from "@/agent/tools/my-tickets";
import { createPlaybillTools } from "@/agent/tools/playbill";
import type { AnyAgentTool } from "@/agent/tools/registry";
import { createSeatInfoTools } from "@/agent/tools/seat-info";
import { createMySupportTicketsTools } from "@/agent/tools/my-support-tickets";
import { createSupportTicketTools } from "@/agent/tools/support-tickets";
import { createHandoffTools } from "@/agent/tools/handoff";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  ChatBody,
  createChatData,
  type ChatConversation,
  type ChatData,
} from "./chat";
import {
  createLazyCleanup,
  scheduleLazyCleanup,
  type LazyCleanup,
} from "./cleanup";
import { CHAT_BODY_MAX_BYTES, readCappedJson } from "./limits/body";
import type { LimitsConfig } from "./limits/config";
import { createRequestLimits, type RequestLimits } from "./limits/limits";
import { limitResponse } from "./limits/notice";
import { logError, logLimitHit } from "./log";
import { createFaqData } from "./faq";
import { createHandoffData } from "./handoffs";
import { selectFaqBackend } from "./faq-backend";
import { isSameOrigin } from "./origin";
import { createMyTicketsData } from "./my-tickets";
import { createPlaybillData } from "./playbill";
import { createSeatInfoData } from "./seats";
import { getRequestSession, type CurrentSession } from "./session";
import {
  createMySupportTicketsData,
  createSupportTicketsData,
} from "./support-tickets";

export const PENDING_REPLY_ERROR =
  "Your previous message is still being answered. Please wait a moment.";

export type RunAgentFn = (
  args: RunAgentArgs,
  deps: RunAgentDeps,
) => Promise<AgentResult>;

export interface ChatDeps {
  now: Date;
  model: ChatModel;
  session: (request: NextRequest) => Promise<CurrentSession | null>;
  data: ChatData;
  store: ConversationStore;
  // The agent's tools (US-6a playbill, US-7a tickets, US-8a seats, US-11a
  // search_faq, US-15a create_support_ticket, US-15b get_my_support_tickets,
  // US-16a handoff_to_human).
  tools: readonly AnyAgentTool[];
  runAgent: RunAgentFn;
  // Keeps the turn alive after the response (after() in the route).
  runInBackground: (task: Promise<void>) => void;
  // Demo limits (US-9a).
  limits: RequestLimits;
  // Lazy deletion of expired data (US-10).
  lazyCleanup: LazyCleanup;
}

// The real wiring, used by the route and the DB tests. Throws on a FAQ
// backend configuration error (US-14c).
export function createChatDeps({
  db,
  now,
  model,
  runInBackground,
  env = process.env,
}: {
  db: PrismaClient;
  now: Date;
  model: ChatModel;
  runInBackground: (task: Promise<void>) => void;
  // Limit values and the IP secret (US-9a), the FAQ backend (US-14c); tests
  // inject their own.
  env?: Record<string, string | undefined>;
}): ChatDeps {
  return {
    now,
    model,
    session: (request) => getRequestSession(request, "customer", { db, now }),
    data: createChatData(db),
    store: createPrismaStore(db),
    tools: [
      ...createPlaybillTools(createPlaybillData(db)),
      ...createMyTicketsTools(createMyTicketsData(db)),
      ...createSeatInfoTools(createSeatInfoData(db)),
      ...createFaqTools(createFaqData(db, selectFaqBackend(env))),
      ...createSupportTicketTools(createSupportTicketsData(db)),
      ...createMySupportTicketsTools(createMySupportTicketsData(db)),
      ...createHandoffTools(createHandoffData(db)),
    ],
    runAgent,
    runInBackground,
    limits: createRequestLimits(db, env),
    lazyCleanup: createLazyCleanup(db, now, runInBackground),
  };
}

const ROUTE = "chat";
const NO_STORE = "private, no-store";

const json = (body: unknown, status: number) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": NO_STORE } });

// An NDJSON event stream. Writes after the client cancels are dropped, so
// the turn keeps running and is saved (Decision log "Client disconnect").
function openEventStream() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let open = true;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      open = false;
    },
  });
  const write = (event: AgentEvent) => {
    const valid = AgentEventSchema.parse(event);
    if (!open) return;
    controller.enqueue(
      encoder.encode(`${JSON.stringify(valid)}
`),
    );
  };
  const close = () => {
    if (!open) return;
    open = false;
    controller.close();
  };
  return { stream, write, close };
}

const streamResponse = (
  stream: ReadableStream<Uint8Array>,
  conversationId: string,
) =>
  new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": NO_STORE,
      "X-Conversation-Id": conversationId,
    },
  });

// A stream of fixed events (replay, notice), closed at once.
function fixedResponse(events: AgentEvent[], conversationId: string) {
  const { stream, write, close } = openEventStream();
  for (const event of events) write(event);
  close();
  return streamResponse(stream, conversationId);
}

const noticeEvent = (text: string): AgentEvent => ({ type: "notice", text });

// How a message of a handed-off conversation ends (US-16a): the notice that
// answers it, or `done` for the saved user message.
const handedOffEvents = (found: {
  userMessageId: string;
  notice: string | null;
}): AgentEvent[] =>
  found.notice
    ? [noticeEvent(found.notice)]
    : [{ type: "done", messageId: found.userMessageId, unsourced: false }];

// The route's entry. Deps that cannot be built (a configuration error) give
// the same generic 500 as any other failure, logged by name only, before the
// request is looked at (US-14c).
export async function handleChatRequest(
  request: NextRequest,
  createDeps: () => ChatDeps,
): Promise<Response> {
  let deps: ChatDeps;
  try {
    deps = createDeps();
  } catch (error) {
    logError(ROUTE, error);
    return json({ error: "Something went wrong" }, 500);
  }
  return handleChat(request, deps);
}

export async function handleChat(
  request: NextRequest,
  deps: ChatDeps,
): Promise<Response> {
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);

  let session: CurrentSession | null;
  let conversation: ChatConversation | null;
  let body: ChatBody;
  let config: LimitsConfig;
  let inserted: { messageId: string } | null;
  try {
    session = await deps.session(request);
    if (!session) return json({ error: "Unauthorized" }, 401);
    // US-10: past the Origin and session checks, expired data is deleted in
    // the background, whatever the outcome below.
    scheduleLazyCleanup(ROUTE, deps.lazyCleanup);

    const raw = await readCappedJson(request, CHAT_BODY_MAX_BYTES);
    if (raw.tooLarge) return json({ error: "Request too large" }, 413);
    const parsed = ChatBody.safeParse(raw.value);
    if (!parsed.success) return json({ error: "Invalid request" }, 400);
    body = parsed.data;

    // A demo limit, so 429 with a notice, not 400; the text is trimmed.
    config = deps.limits.config();
    if (body.text.length > config.maxMessageChars) {
      logLimitHit(ROUTE, "length");
      return limitResponse("length", config);
    }

    conversation = body.conversationId
      ? await deps.data.findOwnConversation({
          id: body.conversationId,
          userId: session.userId,
          visitorId: session.visitorId,
          now: deps.now,
        })
      : await deps.data.findOrCreateLatestConversation({
          userId: session.userId,
          visitorId: session.visitorId,
          sessionId: session.sessionId,
          now: deps.now,
        });
    if (!conversation) return json({ error: "Not found" }, 404);

    inserted = await deps.data.insertUserMessage({
      conversationId: conversation.id,
      clientMessageId: body.clientMessageId,
      text: body.text,
      now: deps.now,
    });

    // A repeated clientMessageId: replay the saved reply and the notice that
    // answers it, end a handed-off message with done, or 409 while the reply
    // is not saved yet.
    if (!inserted) {
      const ids = {
        conversationId: conversation.id,
        clientMessageId: body.clientMessageId,
      };
      const reply = await deps.data.findReply(ids);
      const handoff = await deps.data.findHandoffNotice(ids);
      const tail = handoff?.notice ? [noticeEvent(handoff.notice)] : [];
      if (reply) {
        return fixedResponse(
          [
            { type: "text_delta", text: reply.text },
            // Cards after the text, as in the live turn (plan D6).
            ...(reply.cards ?? []).map((card): AgentEvent => ({
              type: "card",
              ...card,
            })),
            // Then the citations, as in the live turn (US-11b).
            ...(reply.citations ?? []).map((citation): AgentEvent => ({
              type: "citation",
              ...citation,
            })),
            { type: "done", messageId: reply.id, unsourced: reply.unsourced },
            ...tail,
          ],
          conversation.id,
        );
      }
      if (
        handoff &&
        (tail.length > 0 || conversation.status === "handed_off")
      ) {
        return fixedResponse(handedOffEvents(handoff), conversation.id);
      }
      return json({ error: PENDING_REPLY_ERROR }, 409);
    }
  } catch (error) {
    logError(ROUTE, error);
    return json({ error: "Something went wrong" }, 500);
  }

  const userId = session.userId;
  const conversationId = conversation.id;
  const userMessageId = inserted.messageId;

  // Removes the user message of a turn that saved no reply (or was not
  // admitted), so a retry with the same clientMessageId runs it again
  // (Decision log "Chat retries and edge cases").
  const forgetUserMessage = async () => {
    try {
      await deps.data.deleteUserMessage(userMessageId);
    } catch (error) {
      logError(ROUTE, error);
    }
  };
  // After a failed turn (US-16a): kept when a handoff notice answers it, so a
  // retry replays the notice; kept too when that cannot be read.
  const forgetUnansweredMessage = async () => {
    try {
      const found = await deps.data.findHandoffNotice({
        conversationId,
        clientMessageId: body.clientMessageId,
      });
      if (found?.notice) return;
    } catch (error) {
      logError(ROUTE, error);
      return;
    }
    await forgetUserMessage();
  };

  // How this message ends in a handed-off conversation.
  const findHandedOffEvents = async () =>
    handedOffEvents(
      (await deps.data.findHandoffNotice({
        conversationId,
        clientMessageId: body.clientMessageId,
      })) ?? { userMessageId, notice: null },
    );

  // Counted right before the model. A limiter or database failure is a
  // generic 500, never a skipped limit (Decision log "US-9a plan review").
  let messages: HistoryMessage[];
  try {
    const admission = await deps.limits.counters.admitMessage({
      visitorId: session.visitorId,
      ipKey: deps.limits.ipKey(request),
      now: deps.now,
      config,
      checkBudget: conversation.status !== "handed_off",
    });
    if (!admission.ok) {
      await forgetUserMessage();
      logLimitHit(ROUTE, admission.kind);
      return limitResponse(admission.kind, config);
    }

    // The budget was not checked, so the model must not run. The message is
    // kept even when the lookup fails.
    if (conversation.status === "handed_off") {
      let events: AgentEvent[];
      try {
        events = await findHandedOffEvents();
      } catch (error) {
        logError(ROUTE, error);
        events = [{ type: "error", message: ERROR_MESSAGE }];
      }
      return fixedResponse(events, conversationId);
    }

    // The stored history, ending with the new user message.
    messages = await deps.data.loadHistory(conversationId);
  } catch (error) {
    logError(ROUTE, error);
    await forgetUserMessage();
    return json({ error: "Something went wrong" }, 500);
  }

  const { stream, write, close } = openEventStream();
  // Each model call's usage, added to usage_counters when the turn ends.
  const calls: AgentUsage[] = [];
  const recordUsage = async () => {
    try {
      await deps.limits.counters.recordUsage({ now: deps.now, calls });
    } catch (error) {
      logError(ROUTE, error);
    }
  };

  // No request signal: the turn runs to its end and is saved even if the
  // client disconnects; runInBackground keeps the function alive for it.
  const turn = (async () => {
    try {
      const result = await deps.runAgent(
        {
          userId,
          conversationId,
          messages,
          // Stable over retries: the idempotency of tool effects (§6.3).
          clientMessageId: body.clientMessageId,
          now: deps.now,
          model: deps.model,
        },
        {
          store: deps.store,
          tools: deps.tools,
          emit: write,
          onModelUsage: (call) => calls.push(call),
        },
      );
      if (result.outcome === "handed_off") {
        for (const event of await findHandedOffEvents()) write(event);
      }
      if (result.outcome === "error") await forgetUnansweredMessage();
    } catch (error) {
      logError(ROUTE, error);
      write({ type: "error", message: ERROR_MESSAGE });
      await forgetUnansweredMessage();
    } finally {
      close();
      await recordUsage();
    }
  })();
  deps.runInBackground(turn);

  return streamResponse(stream, conversationId);
}
