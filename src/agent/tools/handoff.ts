// handoff_to_human (SPEC §6.1-§6.3, §8.1; US-16a; Decision log "US-16
// scope"; plan R1, R2): passes the conversation to the duty manager, and the
// bot stops replying. The model gives only an English reason and summary.
// The user, the conversation, the visitor's message, the text streamed so far
// and the turn's tool calls come from the turn (ToolContext), never from the
// model. Data access is injected (`HandoffData`, implemented in
// src/server/handoffs.ts), which writes the whole turn in one transaction.
// A success ends the turn (`endsTurn`): the core emits the stored notice.
// The model and `tool_calls` see only `{ handedOff: true }`.

import { z } from "zod";
import type { CardEvent, StoredCitation } from "../events";
import type { ToolCallRecord } from "../store";
import { defineTool, ToolResultError, type AnyAgentTool } from "./registry";

export const HANDOFF_TO_HUMAN = "handoff_to_human";
// Stored as a `notice` message and shown to the visitor (Decision log
// "US-16 scope" (3)): no promise of a time or a channel.
export const HANDOFF_NOTICE =
  "I've passed this to our duty manager. Their reply will appear here.";
export const REASON_MAX = 120;
export const SUMMARY_MAX = 1000;

export const HandoffInput = z.strictObject({
  reason: z.string().trim().min(1).max(REASON_MAX),
  summary: z
    .string()
    .trim()
    .min(1)
    .max(SUMMARY_MAX)
    .describe(
      'The visitor\'s matter in English. Leave out the language of the visitor\'s message: write "The visitor asked to speak to the manager.", not "The visitor asked in French to speak to the manager." Keep a language only when it is part of the request itself, such as a tour in French.',
    ),
});

// The full output, for the core; the model gets HandoffModelView.
export const HandoffOutput = z.strictObject({
  handedOff: z.literal(true),
  noticeId: z.uuid(),
  notice: z.string().min(1),
  replyId: z.uuid().nullable(),
});

export const HandoffModelView = z.strictObject({ handedOff: z.literal(true) });
const MODEL_VIEW = { handedOff: true } as const;

// What, when, when not and formats (SPEC §6.2). No dates: part of the cached
// prefix.
const HANDOFF_DESCRIPTION = `Passes the conversation to the theatre's duty manager, a person, who will reply in this chat. After it succeeds the assistant stops replying, and the visitor sees a fixed notice. Use it at once when the visitor makes a complaint or asks to talk to a person, a human or the manager, and when they agreed to your offer to pass the conversation on. Do not use it for a question the house rules do not cover, a request for money back, compensation or an exception, lost property, or a message to pass on to the staff: use create_support_ticket for those. Do not use it for questions your other tools can answer. It does not book, refund, change or decide anything. Parameters: reason is a short title in English, at most ${REASON_MAX} characters; summary is a summary of the visitor's matter in English, at most ${SUMMARY_MAX} characters, with the facts the visitor gave in this conversation and nothing invented. Keep the visitor's own relative time words, such as "yesterday's show", and never turn them into dates. Never say which language the visitor writes in; keep a language the visitor names as part of the request, such as a tour in French. The visitor's own message is stored automatically. Write no text with the call. After an error nothing was passed on.`;

export interface NewHandoff {
  userId: string;
  conversationId: string;
  reason: string;
  summaryEn: string;
  originalText: string;
  // The fixed notice to store (HANDOFF_NOTICE).
  notice: string;
  // The text streamed before the call, with its cards and citations; null
  // when there was none.
  reply: {
    text: string;
    cards: CardEvent[];
    citations: StoredCitation[];
    unsourced: boolean;
  } | null;
  // Every tool call of the turn, this one included.
  toolCalls: ToolCallRecord[];
  now: Date;
  // When the core reached the call (TurnSoFar.at): the saved reply and the
  // notice sort after the visitor's message, which has `now`.
  at?: Date;
  // Nothing is committed once it is aborted.
  signal: AbortSignal;
}

export interface StoredHandoff {
  noticeId: string;
  notice: string;
  replyId: string | null;
}

export interface HandoffData {
  // The stored notice: a new one, or the existing one when the conversation
  // is already handed off. Null when the user has no such conversation.
  handOff(handoff: NewHandoff): Promise<StoredHandoff | null>;
}

export function createHandoffTools(data: HandoffData): AnyAgentTool[] {
  return [
    defineTool({
      name: HANDOFF_TO_HUMAN,
      description: HANDOFF_DESCRIPTION,
      input: HandoffInput,
      output: HandoffOutput,
      async run({ reason, summary }, { userId, now, signal, turn }) {
        if (!turn?.soFar) throw new Error("No turn data");
        const { soFar } = turn;
        const stored = await data.handOff({
          userId,
          conversationId: turn.conversationId,
          reason,
          summaryEn: summary,
          originalText: turn.userText,
          notice: HANDOFF_NOTICE,
          reply: soFar.text
            ? {
                text: soFar.text,
                cards: soFar.cards,
                citations: soFar.citations,
                unsourced: soFar.unsourced,
              }
            : null,
          toolCalls: soFar.records(MODEL_VIEW),
          now,
          at: soFar.at,
          signal,
        });
        if (!stored) {
          throw new ToolResultError(
            "Not passed on: the conversation was not found.",
          );
        }
        return { handedOff: true as const, ...stored };
      },
      forModel: { schema: HandoffModelView, view: () => MODEL_VIEW },
      endsTurn: ({ noticeId, notice, replyId }) => ({
        noticeId,
        notice,
        replyId,
      }),
    }),
  ];
}
