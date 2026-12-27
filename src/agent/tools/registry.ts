// Tool registry contract (SPEC §6.2). A tool has a Zod input and output
// schema and runs in code with the `userId` and `now` of the runAgent call,
// never values from the model (§8.1). Definitions sent to the model are
// strict, sorted by name (a stable cache prefix), and use only JSON Schema
// that strict tool use supports; numeric and length constraints are dropped
// from the JSON schema and still enforced by Zod.

import type { Tool } from "@anthropic-ai/sdk/resources/messages";
import { z } from "zod";
import type { CardEvent, StoredCitation } from "../events";
import type { ToolCallRecord } from "../store";

// An expected tool failure whose message is safe to show the model, e.g.
// "not found" (SPEC §8.1). The core returns the message as the `is_error`
// result; any other error gives the generic tool error.
export class ToolResultError extends Error {
  name = "ToolResultError";
}

// A tool effect that may or may not have happened (US-16a): the core ends
// the turn with its generic error and claims neither outcome.
export class ToolOutcomeUnknownError extends Error {
  name = "ToolOutcomeUnknownError";
}

// The turn up to a call that ends it (US-16a): given only to an `endsTurn`
// tool. Cards and citations are empty when no text was streamed.
export interface TurnSoFar {
  text: string;
  cards: CardEvent[];
  citations: StoredCitation[];
  unsourced: boolean;
  // When the core reached this call, on the clock of saveAssistantTurn, so
  // what the call saves sorts after the visitor's message. Always set by the
  // core; optional for direct callers.
  at?: Date;
  // Every tool call of the turn so far, in order, then this call as a
  // success with `result`.
  records(result: unknown): ToolCallRecord[];
}

// What a call that ended the turn stored (US-16a).
export interface TurnEnd {
  noticeId: string;
  notice: string;
  // The saved assistant message of the streamed text, if there was text.
  replyId: string | null;
}

// The turn a call belongs to (US-15a), filled by the core, never by the
// model. `ordinal` is the call's 1-based position among this tool's calls of
// the turn whose input was valid.
export interface ToolTurn {
  conversationId: string;
  clientMessageId: string;
  // The visitor's message of this turn, verbatim.
  userText: string;
  ordinal: number;
  // Only for an `endsTurn` tool (US-16a).
  soFar?: TurnSoFar;
}

export interface ToolContext {
  userId: string;
  now: Date;
  // Always set by the core; optional for direct callers of a tool.
  turn?: ToolTurn;
  // Aborted on the per-tool timeout and at the turn deadline.
  signal: AbortSignal;
}

export interface AgentTool<I extends z.ZodType, O extends z.ZodType> {
  name: string;
  // What it does, when to use it, when not to, parameter formats (§6.2).
  description: string;
  input: I;
  output: O;
  run(input: z.output<I>, ctx: ToolContext): Promise<z.input<O>>;
  // Cards built in code from the validated output (SPEC §5.5); emitted and
  // stored by the core with the reply.
  cards?(output: z.output<O>): CardEvent[];
  // Chunks a reply may cite (US-11b), from the validated full output; the
  // core accepts a citation marker only for these.
  citations?(output: z.output<O>): StoredCitation[];
  // What the model gets and `tool_calls` stores instead of the full output
  // (US-7a), validated with `schema`; cards still use the full output.
  forModel?: { schema: z.ZodType; view(output: z.output<O>): unknown };
  // A fixed text the core appends after the tool results when a successful
  // call of this tool produced at least one card or one citable chunk
  // (Decision log "Playbill lead-in reminder", "Bot mistakes of the eval
  // baseline"). Never stored; not part of the tool definition.
  resultNote?: string;
  // A fixed text the core sends instead of any fallback when a call of this
  // tool succeeded in the turn (US-15a): its effect stands, so the visitor
  // must not be asked to send the request again.
  fallbackAfterSuccess?: string;
  // A tool whose success ends the turn with no further model call (US-16a):
  // it runs after the other calls of its response and writes the turn
  // itself; the core emits what it stored.
  endsTurn?(output: z.output<O>): TurnEnd;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyAgentTool = AgentTool<any, any>;

export function defineTool<I extends z.ZodType, O extends z.ZodType>(
  tool: AgentTool<I, O>,
): AgentTool<I, O> {
  return tool;
}

// Keywords strict tool use does not support (Claude API docs, "JSON Schema
// limitations"), plus `$schema`.
const UNSUPPORTED = new Set([
  "$schema",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
]);

type JsonSchema = Record<string, unknown>;

// Walks schema nodes only: property names under `properties` are kept even
// when they look like a keyword.
function toStrictSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(toStrictSchema);
  if (!node || typeof node !== "object") return node;
  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(node as JsonSchema)) {
    if (UNSUPPORTED.has(key)) continue;
    if ((key === "properties" || key === "$defs") && value) {
      out[key] = Object.fromEntries(
        Object.entries(value as JsonSchema).map(([name, child]) => [
          name,
          toStrictSchema(child),
        ]),
      );
    } else if (
      key === "items" ||
      key === "anyOf" ||
      key === "allOf" ||
      key === "oneOf" ||
      key === "prefixItems"
    ) {
      out[key] = toStrictSchema(value);
    } else {
      out[key] = value;
    }
  }
  if (out.type === "object") out.additionalProperties = false;
  return out;
}

export function toToolDefinitions(tools: readonly AnyAgentTool[]): Tool[] {
  const names = new Set<string>();
  for (const tool of tools) {
    if (names.has(tool.name)) {
      throw new Error(`Duplicate tool name: ${tool.name}`);
    }
    names.add(tool.name);
  }
  return [...tools]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      strict: true,
      input_schema: toStrictSchema(
        z.toJSONSchema(tool.input, { io: "input" }),
      ) as Tool["input_schema"],
    }));
}
