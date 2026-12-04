// Stream events (SPEC §5.5): one schema module for the core, the HTTP layer
// (NDJSON) and the UI. No server-only imports. `card` and `citation` are
// produced from tool and database data only (US-6/7/8, US-11), never from
// model text; their payloads are defined by those stories.

import { z } from "zod";

const TextDelta = z
  .object({ type: z.literal("text_delta"), text: z.string().min(1) })
  .strict();

const ToolStarted = z
  .object({ type: z.literal("tool_started"), tool: z.string().min(1) })
  .strict();

const ToolFinished = z
  .object({
    type: z.literal("tool_finished"),
    tool: z.string().min(1),
    status: z.enum(["ok", "error"]),
  })
  .strict();

const Card = z
  .object({
    type: z.literal("card"),
    kind: z.enum(["event", "ticket", "seat_map"]),
    // Card payloads are defined with their tools (US-6/7/8).
    data: z.unknown(),
  })
  .strict();

const Citation = z
  .object({
    type: z.literal("citation"),
    chunkId: z.string().min(1),
    sectionPath: z.string().min(1),
    quote: z.string().min(1),
  })
  .strict();

const Notice = z
  .object({ type: z.literal("notice"), text: z.string().min(1) })
  .strict();

const Done = z
  .object({
    type: z.literal("done"),
    messageId: z.uuid(),
    unsourced: z.boolean(),
  })
  .strict();

const ErrorEvent = z
  .object({ type: z.literal("error"), message: z.string().min(1) })
  .strict();

export const AgentEventSchema = z.discriminatedUnion("type", [
  TextDelta,
  ToolStarted,
  ToolFinished,
  Card,
  Citation,
  Notice,
  Done,
  ErrorEvent,
]);

export type AgentEvent = z.infer<typeof AgentEventSchema>;
