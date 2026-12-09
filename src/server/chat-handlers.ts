// POST /api/chat (SPEC §5.5, §5.6, §6.3, §8.1, §8.4).
// Order: same origin (403), customer session (401), body (400),
// conversation by (id, userId, visitorId) (404); then the user message under
// the unique (conversation_id, client_message_id), and the turn streamed as
// NDJSON. Every response is `private, no-store`.

import { NextResponse, type NextRequest } from "next/server";
import { AgentEventSchema, type AgentEvent } from "@/agent/events";
import { ERROR_MESSAGE } from "@/agent/fallbacks";
import type { HistoryMessage } from "@/agent/history";
import type {
  AgentResult,
  RunAgentArgs,
  RunAgentDeps,
} from "@/agent/run-agent";
import type { ChatModel } from "@/agent/model/types";
import { createPrismaStore, type ConversationStore } from "@/agent/store";
import { runAgent } from "@/agent/run-agent";
import { createMyTicketsTools } from "@/agent/tools/my-tickets";
import { createPlaybillTools } from "@/agent/tools/playbill";
import type { AnyAgentTool } from "@/agent/tools/registry";
import { createSeatInfoTools } from "@/agent/tools/seat-info";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  ChatBody,
  createChatData,
  type ChatConversation,
  type ChatData,
} from "./chat";
import { logError } from "./log";
import { isSameOrigin } from "./origin";
import { createMyTicketsData } from "./my-tickets";
import { createPlaybillData } from "./playbill";
import { createSeatInfoData } from "./seats";
import { getRequestSession, type CurrentSession } from "./session";

export const HANDED_OFF_NOTICE =
  "I've passed this to our duty manager. They'll reply here shortly.";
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
  // The agent's tools (US-6a: the playbill tools).
  tools: readonly AnyAgentTool[];
  runAgent: RunAgentFn;
  // Keeps the turn alive after the response (after() in the route).
  runInBackground: (task: Promise<void>) => void;
}

// The real wiring, used by the route and the DB tests.
export function createChatDeps({
  db,
  now,
  model,
  runInBackground,
}: {
  db: PrismaClient;
  now: Date;
  model: ChatModel;
  runInBackground: (task: Promise<void>) => void;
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
    ],
    runAgent,
    runInBackground,
  };
}

const ROUTE = "chat";
const NO_STORE = "private, no-store";

const json = (body: unknown, status: number) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": NO_STORE } });

async function readJson(request: NextRequest): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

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

const notice = (): AgentEvent => ({ type: "notice", text: HANDED_OFF_NOTICE });

export async function handleChat(
  request: NextRequest,
  deps: ChatDeps,
): Promise<Response> {
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);

  let session: CurrentSession | null;
  let conversation: ChatConversation | null;
  let body: ChatBody;
  let inserted: { messageId: string } | null;
  let messages: HistoryMessage[];
  try {
    session = await deps.session(request);
    if (!session) return json({ error: "Unauthorized" }, 401);

    const parsed = ChatBody.safeParse(await readJson(request));
    if (!parsed.success) return json({ error: "Invalid request" }, 400);
    body = parsed.data;

    conversation = body.conversationId
      ? await deps.data.findOwnConversation({
          id: body.conversationId,
          userId: session.userId,
          visitorId: session.visitorId,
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

    // A repeated clientMessageId: replay the saved reply, repeat the
    // handed-off notice, or 409 while the reply is not saved yet.
    if (!inserted) {
      const reply = await deps.data.findReply({
        conversationId: conversation.id,
        clientMessageId: body.clientMessageId,
      });
      if (reply) {
        return fixedResponse(
          [
            { type: "text_delta", text: reply.text },
            // Cards after the text, as in the live turn (plan D6).
            ...(reply.cards ?? []).map((card): AgentEvent => ({
              type: "card",
              ...card,
            })),
            { type: "done", messageId: reply.id, unsourced: reply.unsourced },
          ],
          conversation.id,
        );
      }
      if (conversation.status === "handed_off") {
        return fixedResponse([notice()], conversation.id);
      }
      return json({ error: PENDING_REPLY_ERROR }, 409);
    }

    // The stored history, ending with the new user message.
    messages = await deps.data.loadHistory(conversation.id);
  } catch (error) {
    logError(ROUTE, error);
    return json({ error: "Something went wrong" }, 500);
  }

  const { stream, write, close } = openEventStream();
  const userId = session.userId;
  const conversationId = conversation.id;
  const userMessageId = inserted.messageId;

  // Removes the user message of a turn that saved no reply, so a retry with
  // the same clientMessageId runs it again (Decision log "Chat retries and
  // edge cases").
  const forgetUserMessage = async () => {
    try {
      await deps.data.deleteUserMessage(userMessageId);
    } catch (error) {
      logError(ROUTE, error);
    }
  };

  // No request signal: the turn runs to its end and is saved even if the
  // client disconnects; runInBackground keeps the function alive for it.
  const turn = (async () => {
    try {
      const result = await deps.runAgent(
        { userId, conversationId, messages, now: deps.now, model: deps.model },
        { store: deps.store, tools: deps.tools, emit: write },
      );
      if (result.outcome === "handed_off") write(notice());
      if (result.outcome === "error") await forgetUserMessage();
    } catch (error) {
      logError(ROUTE, error);
      write({ type: "error", message: ERROR_MESSAGE });
      await forgetUserMessage();
    } finally {
      close();
    }
  })();
  deps.runInBackground(turn);

  return streamResponse(stream, conversationId);
}
