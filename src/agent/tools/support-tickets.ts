// create_support_ticket (SPEC §6.1-§6.3, §8.1; US-15a; Decision log "US-15
// scope"): logs a request for the theatre's staff; the conversation stays
// with the bot. The model gives only a category and an English subject and
// text. The visitor's own message, the user, the conversation and the
// call's ordinal come from the turn (ToolContext), never from the model.
// Data access is injected (`SupportTicketsData`, implemented in
// src/server/support-tickets.ts), which also makes a repeated call return
// the existing support ticket. No card: the confirmation is text only.

import { z } from "zod";
import { TICKET_LOGGED_FALLBACK } from "../fallbacks";
import { defineTool, ToolResultError, type AnyAgentTool } from "./registry";

export const CREATE_SUPPORT_TICKET = "create_support_ticket";
export const SUBJECT_MAX = 120;
export const TEXT_MAX = 1000;
// Valid calls per turn, by their ordinal.
export const MAX_TICKETS_PER_TURN = 3;

export const SUPPORT_TICKET_CATEGORIES = [
  "tickets",
  "accessibility",
  "lost_property",
  "complaint",
  "other",
] as const;
export type SupportTicketCategory = (typeof SUPPORT_TICKET_CATEGORIES)[number];

export const CreateSupportTicketInput = z.strictObject({
  subject: z.string().trim().min(1).max(SUBJECT_MAX),
  text: z.string().trim().min(1).max(TEXT_MAX),
  category: z.enum(SUPPORT_TICKET_CATEGORIES),
});

// The stored support ticket's content, without its id: the visitor has no
// use for a reference number.
export const CreateSupportTicketOutput = z.strictObject({
  logged: z.literal(true),
  category: z.enum(SUPPORT_TICKET_CATEGORIES),
  subject: z.string().min(1),
});

export interface NewSupportTicket {
  userId: string;
  conversationId: string;
  // With the tool name and the ordinal: the idempotency key (SPEC §6.3).
  clientMessageId: string;
  tool: string;
  ordinal: number;
  category: SupportTicketCategory;
  subject: string;
  summaryEn: string;
  originalText: string;
  now: Date;
  // Nothing is inserted once it is aborted.
  signal: AbortSignal;
}

export interface SupportTicketsData {
  // The stored support ticket: the new one, or the existing one for a
  // repeated key. Null when the user has no such conversation.
  create(
    ticket: NewSupportTicket,
  ): Promise<{ category: SupportTicketCategory; subject: string } | null>;
}

// What, when, when not and formats (SPEC §6.2). No dates: part of the cached
// prefix.
const CREATE_SUPPORT_TICKET_DESCRIPTION = `Logs a support ticket: a request for the theatre's staff to look at later. You keep talking to the visitor. The staff do not answer a support ticket, so never tell the visitor that they will. Use it when the visitor asks to pass something on to the staff or to have someone follow up, or when they agreed to your offer of a support ticket. Do not use it for a complaint or when the visitor asks to talk to a person: use handoff_to_human. Do not use it for questions your other tools can answer, before the visitor agreed to an offer, or to repeat a request that is already logged. It does not book, refund, change or decide anything. Parameters: subject is a short title in English, at most ${SUBJECT_MAX} characters; text is a summary of the request in English, at most ${TEXT_MAX} characters, with the facts the visitor gave in this conversation and nothing invented; category is tickets (bookings, returns, money), accessibility, lost_property, complaint or other. Keep the visitor's own relative time words, such as "yesterday's show", and never turn them into dates. Never say which language the visitor writes in; keep a language the visitor names as part of the request, such as a tour in French. One call per separate request, at most ${MAX_TICKETS_PER_TURN} for one visitor message. The visitor's own message is stored automatically. The result confirms what was logged; after an error nothing is confirmed as logged.`;

export function createSupportTicketTools(
  data: SupportTicketsData,
): AnyAgentTool[] {
  return [
    defineTool({
      name: CREATE_SUPPORT_TICKET,
      description: CREATE_SUPPORT_TICKET_DESCRIPTION,
      input: CreateSupportTicketInput,
      output: CreateSupportTicketOutput,
      async run({ subject, text, category }, { userId, now, signal, turn }) {
        if (!turn) throw new Error("No turn data");
        if (turn.ordinal > MAX_TICKETS_PER_TURN) {
          throw new ToolResultError(
            `Not logged: at most ${MAX_TICKETS_PER_TURN} support tickets can be logged for one message. Those already logged stay logged.`,
          );
        }
        const stored = await data.create({
          userId,
          conversationId: turn.conversationId,
          clientMessageId: turn.clientMessageId,
          tool: CREATE_SUPPORT_TICKET,
          ordinal: turn.ordinal,
          category,
          subject,
          summaryEn: text,
          originalText: turn.userText,
          now,
          signal,
        });
        if (!stored) {
          throw new ToolResultError(
            "Not logged: the conversation was not found.",
          );
        }
        return {
          logged: true as const,
          category: stored.category,
          subject: stored.subject,
        };
      },
      fallbackAfterSuccess: TICKET_LOGGED_FALLBACK,
    }),
  ];
}
