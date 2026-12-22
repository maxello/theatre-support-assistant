// Operator API bodies, queries and responses (SPEC §5.6; US-17a). Client-safe:
// only `zod`, so the 17b panel validates the same shapes the routes send.
// Responses are strict: they never carry visitor, session, idempotency or
// seed data (plan V4).

import { z } from "zod";

export const TICKET_STATUSES = ["open", "in_progress", "resolved"] as const;
export const TICKET_TYPES = ["ticket", "handoff"] as const;
export const OPERATOR_REPLY_MAX_CHARS = 1000;
// Every operator reply reaches the model's history (US-17a AC5), so one
// conversation takes at most this many (US-17a review, security finding 1).
// Here, not in operator-tickets.ts, so the panel can import it (US-17b).
export const OPERATOR_REPLIES_PER_CONVERSATION = 10;

const Status = z.enum(TICKET_STATUSES);
const Type = z.enum(TICKET_TYPES);
const Category = z.enum([
  "tickets",
  "accessibility",
  "lost_property",
  "complaint",
  "other",
]);
const Instant = z.iso.datetime();

export const TicketId = z.uuid();

// One optional value per filter (an array means a repeated parameter).
export const QueueQuery = z.strictObject({
  status: Status.optional(),
  type: Type.optional(),
});

export const ReplyBody = z.strictObject({
  clientMessageId: z.uuid(),
  text: z.string().trim().min(1).max(OPERATOR_REPLY_MAX_CHARS),
});

// `open` is accepted so that a backward move gets 409, not 400 (plan A9).
export const StatusBody = z.strictObject({ status: Status });

export const QueueItem = z.strictObject({
  id: z.uuid(),
  type: Type,
  status: Status,
  category: Category,
  subject: z.string(),
  customerName: z.string(),
  operatorName: z.string().nullable(),
  createdAt: Instant,
});

export const QueueResponse = z.strictObject({ tickets: z.array(QueueItem) });

const ToolCallView = z.strictObject({
  tool: z.string(),
  input: z.unknown(),
  result: z.unknown(),
  isError: z.boolean(),
  startedAt: Instant,
  durationMs: z.number().int(),
});

const MessageView = z.strictObject({
  id: z.uuid(),
  role: z.enum(["user", "assistant", "operator", "notice"]),
  text: z.string(),
  createdAt: Instant,
  citations: z.array(
    z.strictObject({
      chunkId: z.string(),
      sectionPath: z.string(),
      quote: z.string(),
    }),
  ),
  unsourced: z.boolean(),
  toolCalls: z.array(ToolCallView),
});

export const TicketViewResponse = z.strictObject({
  ticket: z.strictObject({
    id: z.uuid(),
    type: Type,
    status: Status,
    category: Category,
    subject: z.string(),
    reason: z.string().nullable(),
    summaryEn: z.string(),
    originalText: z.string(),
    createdAt: Instant,
    customerName: z.string(),
    operatorName: z.string().nullable(),
    resolvedAt: Instant.nullable(),
  }),
  conversation: z
    .strictObject({
      status: z.enum(["bot", "handed_off", "closed"]),
      messages: z.array(MessageView),
    })
    .nullable(),
});

export const ReplyResponse = z.strictObject({
  message: z.strictObject({
    id: z.uuid(),
    role: z.literal("operator"),
    text: z.string(),
    createdAt: Instant,
  }),
  ticket: z.strictObject({
    status: Status,
    operatorName: z.string().nullable(),
  }),
});

export const StatusResponse = z.strictObject({
  ticket: z.strictObject({
    status: Status,
    operatorName: z.string().nullable(),
    resolvedAt: Instant.nullable(),
  }),
});

export const OPERATOR_CONFLICT_CODES = [
  "reply_not_allowed",
  "ticket_resolved",
  "invalid_transition",
  "reply_limit",
] as const;

export const OperatorError = z.strictObject({
  error: z.string(),
  code: z.enum(OPERATOR_CONFLICT_CODES).optional(),
});
