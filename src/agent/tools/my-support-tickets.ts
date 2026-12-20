// get_my_support_tickets (SPEC §6.1, §6.2, §8.1; US-15b; Decision log
// "US-15b details", "US-15b plan decisions"): the visitor's requests to the
// theatre's staff, with their status. Read only, no parameters: the user and
// the conversation come from the turn (ToolContext), and the data layer
// takes the visitor from the conversation. The output is the model's view:
// no ids, summary, original text or instants. No card.

import { z } from "zod";
import { createdLabel } from "./labels";
import { defineTool, ToolResultError, type AnyAgentTool } from "./registry";
import {
  SUPPORT_TICKET_CATEGORIES,
  type SupportTicketCategory,
} from "./support-tickets";

export const GET_MY_SUPPORT_TICKETS = "get_my_support_tickets";
// At most this many support tickets per call; the rest is counted.
export const MY_SUPPORT_TICKETS_LIMIT = 6;

export const SUPPORT_TICKET_STATUSES = [
  "open",
  "in_progress",
  "resolved",
] as const;
export type SupportTicketStatus = (typeof SUPPORT_TICKET_STATUSES)[number];

export const GetMySupportTicketsInput = z.strictObject({});

export const GetMySupportTicketsOutput = z.strictObject({
  supportTickets: z
    .array(
      z.strictObject({
        subject: z.string().min(1),
        category: z.enum(SUPPORT_TICKET_CATEGORIES),
        status: z.enum(SUPPORT_TICKET_STATUSES),
        createdLabel: z.string().min(1),
      }),
    )
    .max(MY_SUPPORT_TICKETS_LIMIT),
  moreCount: z.number().int().nonnegative(),
});

export interface MySupportTicket {
  subject: string;
  category: SupportTicketCategory;
  status: SupportTicketStatus;
  createdAt: Date;
}

export interface MySupportTicketsData {
  // The live support tickets of the user and of this conversation's visitor,
  // newest first, at most `limit`; `total` counts all of them. Null when the
  // user has no such conversation.
  listMine(args: {
    conversationId: string;
    userId: string;
    now: Date;
    limit: number;
  }): Promise<{ supportTickets: MySupportTicket[]; total: number } | null>;
}

// What, when, when not and formats (SPEC §6.2). No dates: part of the cached
// prefix.
const GET_MY_SUPPORT_TICKETS_DESCRIPTION = `Lists the visitor's own support tickets: requests to the theatre's staff, logged in this chat or earlier. Use it for every question about the visitor's requests to the staff, such as whether something was passed on or what is happening with it, and to check for an existing request before you offer or log a new support ticket. No parameters. Returns at most ${MY_SUPPORT_TICKETS_LIMIT} support tickets, newest first, each with its subject, category (tickets, accessibility, lost_property, complaint or other), status (open: the staff have not started on it; in_progress: they are working on it; resolved: they have closed it) and a created label, plus moreCount, the number of further support tickets. Quote when a request was made only from the created label. The visitor sees no card. Do not use it for theatre tickets, seats or bookings (use get_my_tickets), or to log a request (use create_support_ticket). It does not show what the staff wrote or when they will answer.`;

export function createMySupportTicketsTools(
  data: MySupportTicketsData,
): AnyAgentTool[] {
  return [
    defineTool({
      name: GET_MY_SUPPORT_TICKETS,
      description: GET_MY_SUPPORT_TICKETS_DESCRIPTION,
      input: GetMySupportTicketsInput,
      output: GetMySupportTicketsOutput,
      async run(_input, { userId, now, turn }) {
        if (!turn) throw new Error("No turn data");
        const mine = await data.listMine({
          conversationId: turn.conversationId,
          userId,
          now,
          limit: MY_SUPPORT_TICKETS_LIMIT,
        });
        if (!mine) {
          throw new ToolResultError("The conversation was not found.");
        }
        return {
          supportTickets: mine.supportTickets.map((ticket) => ({
            subject: ticket.subject,
            category: ticket.category,
            status: ticket.status,
            createdLabel: createdLabel(ticket.createdAt, now),
          })),
          moreCount: Math.max(0, mine.total - mine.supportTickets.length),
        };
      },
    }),
  ];
}
