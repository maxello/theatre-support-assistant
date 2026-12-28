// Agent core entry point (SPEC §5.2, §5.3). Plain TypeScript: no Next.js,
// no HTTP demo limits, no session reading. The caller passes an
// authenticated `userId`, the stored history (ending with the new user
// message), the injected clock (`now`) and the model.
//
// Loop: stream the model; on `tool_use` validate each input with Zod, run the
// tool with a timeout, validate the output, and send all results back in one
// user message; repeat up to MAX_ITERATIONS. Within the turn the assistant
// content (thinking blocks included) goes back unchanged. Every bad ending
// (iteration limit, refusal, max_tokens, other stop reasons, model error,
// turn deadline, external abort) streams and saves a fallback text. The
// turn is saved once at the end (message, tool calls, activity time).
// A turn that streams no text ends in the generic fallback too. A failing
// event sink (deps.emit) is logged once and later events are dropped; the
// turn still runs to the end and is saved.
//
// Cards (US-6a): a tool's card hook runs on its validated output; the cards
// of successful calls are saved with a normal reply and emitted after the
// text, right before `done` (none after a fallback). A ToolResultError's
// message goes back to the model as the `is_error` result.
//
// Citations (US-11b; Decision log "US-11b details"): `[[cite:<id>]]`
// markers are stripped from the model text before it is streamed or saved
// (citations.ts; the stripper is flushed after every model call, so a
// marker never spans calls). A tool's citations hook (search_faq) gives the
// chunks a successful call returned; at the end of the turn each cited id is
// looked up among them. Accepted citations are saved with the reply and
// emitted after its cards, right before `done`; any other id, or a broken
// marker, flags the reply `unsourced`. A fallback has neither.
//
// Result notes (Decision log "Playbill lead-in reminder"): a tool may declare
// one fixed note. A tool-results message with a successful call of that tool
// that produced at least one card gets the note once, after the tool_result
// blocks and before the reply language reminder, which stays last. Never
// stored; the system prompt and tool definitions are unchanged.
//
// Turn data (US-15a; SPEC §6.3): a tool with effects gets the conversation,
// the client message id, the visitor's message and the call's ordinal among
// this tool's valid calls, assigned in block order before the calls run in
// parallel. When a call of a tool with `fallbackAfterSuccess` succeeded, that
// text replaces whichever fallback the turn would end in.
//
// Already logged support tickets (Decision log "Logged support tickets in
// the prompt"): the history is text only, so the core reads them once, before
// the first model call, and the system prompt states their count and
// categories for the whole turn. A failed read ends the turn. The same goes
// for the resolved handoffs: one read of their resolve times gives the count
// in the system prompt and the markers in the history (Decision log "Resolved
// handoffs in the prompt", "Resolve marker in the history").
//
// Handoff (US-16a; plan R2, R4, R5): a tool with `endsTurn` runs alone,
// after the other calls of its response, and only its first valid call; a
// further valid one gets an error result. It gets the turn so far (text,
// cards, citations, every tool call) and writes the turn itself. Its success
// ends the turn: no further model call, fallback or saveAssistantTurn; with
// text, the cards, citations and `done` of the saved reply come first, then
// the stored notice. At its timeout it is not reported as failed: the core
// waits up to HANDOFF_SETTLE_MS for its real outcome, and an outcome still
// unknown then (or a ToolOutcomeUnknownError) ends the turn with `error`.
//
// Logs carry only error names and codes (src/server/log.ts): never message
// text, tool inputs or results.

import type {
  Message,
  MessageParam,
  StopReason,
  ToolResultBlockParam,
  ToolUseBlock,
  Usage,
} from "@anthropic-ai/sdk/resources/messages";
import { z } from "zod";
import { logError } from "@/server/log";
import {
  AgentEventSchema,
  StoredCard,
  StoredCitation,
  type AgentEvent,
  type CardEvent,
} from "./events";
import { createMarkerStripper, resolveCitations } from "./citations";
import { ERROR_MESSAGE, FALLBACK, TOOL_ERROR } from "./fallbacks";
import { toModelMessages, type HistoryMessage } from "./history";
import type { ChatModel, ModelRequest } from "./model/types";
import { buildSystem } from "./prompt";
import {
  EFFORT,
  EFFORTS,
  HANDOFF_SETTLE_MS,
  MAX_ITERATIONS,
  MAX_TOKENS,
  MODEL_ID,
  TOOL_TIMEOUT_MS,
  TURN_DEADLINE_MS,
  type Effort,
} from "./settings";
import type { ConversationStore, ToolCallRecord } from "./store";
import {
  ToolOutcomeUnknownError,
  ToolResultError,
  toToolDefinitions,
  type AnyAgentTool,
  type TurnEnd,
  type TurnSoFar,
} from "./tools/registry";

export interface RunAgentArgs {
  userId: string;
  conversationId: string;
  messages: HistoryMessage[];
  // The user message's id, stable over retries (SPEC §6.3). Without it the
  // core generates one per call: no idempotency between runs.
  clientMessageId?: string;
  now: Date;
  model: ChatModel;
  // Defaults to EFFORT. Only the evals set it (US-19c), never the HTTP layer.
  effort?: Effort;
}

export interface RunAgentDeps {
  store: ConversationStore;
  tools: readonly AnyAgentTool[];
  emit: (event: AgentEvent) => void;
  // Monotonic milliseconds for tool durations; defaults to performance.now.
  clock?: () => number;
  // External abort (e.g. the request's signal in 5b); ends the turn like the
  // deadline.
  signal?: AbortSignal;
  // Each model call's usage, once the call settles (success, abort or error);
  // none for a call that failed before message_start (US-9a).
  onModelUsage?: (usage: AgentUsage) => void;
}

export interface AgentUsage {
  inputTokens: number;
  cachedInputTokens: number;
  cacheCreationInputTokens: number;
  outputTokens: number;
}

// `handoff`: this turn handed the conversation over (US-16a); `handed_off`:
// it already was, so nothing ran.
export type AgentOutcome =
  "reply" | "fallback" | "handoff" | "handed_off" | "error";

export interface AgentResult {
  outcome: AgentOutcome;
  messageId: string | null;
  usage: AgentUsage;
}

const ArgsSchema = z.object({
  userId: z.string().min(1),
  conversationId: z.string().min(1),
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant", "operator", "notice"]),
        text: z.string(),
        createdAt: z.date().optional(),
      }),
    )
    .min(1)
    .refine((messages) => messages.at(-1)?.role === "user", {
      message: "The history must end with a user message",
    }),
  clientMessageId: z.string().min(1).optional(),
  now: z.date(),
  model: z.custom<ChatModel>(
    (model) => typeof (model as ChatModel | null)?.stream === "function",
  ),
  effort: z.enum(EFFORTS).optional(),
});

class TurnAbortedError extends Error {
  name = "TurnAbortedError";
}
class ToolTimeoutError extends Error {
  name = "ToolTimeoutError";
}
class InvalidToolOutputError extends Error {
  name = "InvalidToolOutputError";
}
class InvalidCardsError extends Error {
  name = "InvalidCardsError";
}
class InvalidModelViewError extends Error {
  name = "InvalidModelViewError";
}
class InvalidCitationsError extends Error {
  name = "InvalidCitationsError";
}

interface PreparedCall {
  block: ToolUseBlock;
  // Null: an unknown tool, an invalid input or a refused call.
  valid: { tool: AnyAgentTool; input: unknown; ordinal: number } | null;
  // The error result of a refused valid call (a second turn-ending call).
  refused?: string;
}

// The result of a further valid turn-ending call in one response (US-16a).
const ONLY_ONE_ENDING_CALL =
  "Not run: this tool runs only once for one visitor message.";

// Rejects HANDOFF_SETTLE_MS after the signal aborts: a turn-ending call is
// given that long to settle after its timeout (US-16a).
function rejectAfterSettle(signal: AbortSignal): {
  promise: Promise<never>;
  clear: () => void;
} {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const start = () => {
    timer = setTimeout(
      () => reject(new ToolOutcomeUnknownError("Tool did not settle")),
      HANDOFF_SETTLE_MS,
    );
  };
  let reject!: (error: Error) => void;
  const promise = new Promise<never>((_, r) => {
    reject = r;
  });
  if (signal.aborted) start();
  else signal.addEventListener("abort", start, { once: true });
  return {
    promise,
    clear: () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", start);
    },
  };
}

const StoredCards = z.array(StoredCard);
const StoredCitations = z.array(StoredCitation);

const STOP_FALLBACK: Partial<Record<StopReason, string>> = {
  refusal: FALLBACK.refusal,
  max_tokens: FALLBACK.tooLong,
  model_context_window_exceeded: FALLBACK.tooLong,
};

// Decision log "Reply language reminder" (US-12): one fixed text block after
// the tool_result blocks of every tool-results message (the API wants the
// tool_result blocks first). The same text every time; never stored. It also
// says that the visitor sees everything the model writes, so that no reply
// opens with its reasoning (Decision log "Reply reasoning").
export const REPLY_LANGUAGE_REMINDER =
  "Write any text in the language that the Language rules set, whatever the language of these tool results. The visitor sees everything you write: speak to them directly and start with the answer itself, with no notes before it about the choice of language, these rules or your reasoning.";

function rejectOnAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}

const toAgentUsage = (usage: Usage): AgentUsage => ({
  inputTokens: usage.input_tokens ?? 0,
  cachedInputTokens: usage.cache_read_input_tokens ?? 0,
  cacheCreationInputTokens: usage.cache_creation_input_tokens ?? 0,
  outputTokens: usage.output_tokens ?? 0,
});

function addUsage(total: AgentUsage, call: AgentUsage): void {
  total.inputTokens += call.inputTokens;
  total.cachedInputTokens += call.cachedInputTokens;
  total.cacheCreationInputTokens += call.cacheCreationInputTokens;
  total.outputTokens += call.outputTokens;
}

export async function runAgent(
  args: RunAgentArgs,
  deps: RunAgentDeps,
): Promise<AgentResult> {
  ArgsSchema.parse(args);
  const { userId, conversationId, now, model, effort = EFFORT } = args;
  const clock = deps.clock ?? (() => performance.now());
  const startTick = clock();
  const elapsedNow = () => new Date(now.getTime() + (clock() - startTick));
  let sinkFailed = false;
  const emit = (event: AgentEvent) => {
    const valid = AgentEventSchema.parse(event);
    if (sinkFailed) return;
    try {
      deps.emit(valid);
    } catch (error) {
      sinkFailed = true;
      logError("agent.emit", error);
    }
  };
  const usage: AgentUsage = {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationInputTokens: 0,
    outputTokens: 0,
  };
  // One model call's usage (US-9a): added to the turn sum and reported to the
  // caller once the call settles. A failed reporter is logged, not fatal.
  const settleCall = (callUsage: Usage | null) => {
    if (!callUsage) return;
    const call = toAgentUsage(callUsage);
    addUsage(usage, call);
    try {
      deps.onModelUsage?.(call);
    } catch (error) {
      logError("agent.usage", error);
    }
  };
  const fail = (): AgentResult => {
    emit({ type: "error", message: ERROR_MESSAGE });
    return { outcome: "error", messageId: null, usage };
  };

  // §5.3 step 6. Read by (id, userId) as defence in depth only: isolation
  // between visitors of the same persona (§3.4, §8.1) is the caller's job
  // (5b). Not found = error.
  let conversation;
  try {
    conversation = await deps.store.findConversation(conversationId, userId);
  } catch (error) {
    logError("agent.find-conversation", error);
    return fail();
  }
  if (!conversation) return fail();
  if (conversation.status === "handed_off") {
    return { outcome: "handed_off", messageId: null, usage };
  }

  // Never go on without it: the model would deny a logged support ticket and
  // log it again.
  let loggedTickets;
  try {
    loggedTickets = await deps.store.listLoggedSupportTickets(
      conversationId,
      userId,
    );
  } catch (error) {
    logError("agent.logged-tickets", error);
    return fail();
  }

  // Never go on without it: the model would hand the old complaint off again.
  // Read after the status: a resolve sets both in one transaction, so a
  // conversation seen as `bot` has its resolved handoff counted.
  let resolvedAt;
  try {
    resolvedAt = await deps.store.listResolvedHandoffTimes(
      conversationId,
      userId,
    );
  } catch (error) {
    logError("agent.resolved-handoffs", error);
    return fail();
  }

  // One abort for the whole turn: the deadline or the caller's signal.
  const turn = new AbortController();
  const deadline = setTimeout(
    () => turn.abort(new TurnAbortedError("Turn deadline")),
    TURN_DEADLINE_MS,
  );
  const onExternalAbort = () =>
    turn.abort(new TurnAbortedError("Aborted by the caller"));
  if (deps.signal?.aborted) onExternalAbort();
  deps.signal?.addEventListener("abort", onExternalAbort, { once: true });

  // Streamed text, markers stripped; consecutive iterations (and a fallback)
  // are separated by a blank line once some text was streamed. Leading
  // whitespace of each iteration is dropped; trailing whitespace is held and
  // sent only with real text that follows in the same iteration, so no part
  // starts or ends with whitespace and a whitespace-only iteration adds no
  // join. What is streamed is exactly what is saved.
  let text = "";
  let iterationHasText = false;
  let pendingWs = "";
  const startPart = () => {
    iterationHasText = false;
    pendingWs = "";
  };
  const emitText = (raw: string) => {
    const whole = pendingWs + (iterationHasText ? raw : raw.trimStart());
    const chunk = whole.trimEnd();
    pendingWs = whole.slice(chunk.length);
    if (!chunk) return;
    if (!iterationHasText && text) {
      text += "\n\n";
      emit({ type: "text_delta", text: "\n\n" });
    }
    iterationHasText = true;
    text += chunk;
    emit({ type: "text_delta", text: chunk });
  };
  const stripper = createMarkerStripper();

  const toolsByName = new Map(deps.tools.map((tool) => [tool.name, tool]));
  const toolDefinitions = toToolDefinitions(deps.tools);
  const system = buildSystem(now, loggedTickets, resolvedAt.length);
  const messages: MessageParam[] = toModelMessages(args.messages, resolvedAt);
  const toolCalls: ToolCallRecord[] = [];
  // Cards of successful tool calls, in call order, without duplicates.
  const cards: CardEvent[] = [];
  const cardKeys = new Set<string>();
  // What the reply may cite: chunks returned by successful calls, by id.
  const sources = new Map<string, StoredCitation>();
  // The same for every call of the turn; the schema guarantees the last
  // message is the visitor's.
  const turnData = {
    conversationId,
    clientMessageId: args.clientMessageId ?? crypto.randomUUID(),
    userText: args.messages[args.messages.length - 1].text,
  };
  // Valid calls so far in this turn, by tool name.
  const ordinals = new Map<string, number>();
  // The first successful call's `fallbackAfterSuccess`, if any.
  let fallbackAfterSuccess: string | null = null;

  // Validates the input and gives a valid call its ordinal. Synchronous, so
  // ordinals follow the block order.
  function prepareCall(block: ToolUseBlock): PreparedCall {
    const tool = toolsByName.get(block.name);
    const input = tool?.input.safeParse(block.input);
    if (!tool || !input?.success) return { block, valid: null };
    const ordinal = (ordinals.get(tool.name) ?? 0) + 1;
    ordinals.set(tool.name, ordinal);
    return { block, valid: { tool, input: input.data, ordinal } };
  }

  // The turn so far, for a turn-ending call (US-16a): cards and citations
  // only with text, as a saved reply has them.
  function turnSoFar(
    block: ToolUseBlock,
    startedAt: Date,
    started: number,
  ): TurnSoFar {
    const resolved = text
      ? resolveCitations(stripper.ids, stripper.malformed, sources)
      : { citations: [], unsourced: false };
    const earlier = [...toolCalls];
    return {
      text,
      cards: text ? [...cards] : [],
      citations: resolved.citations,
      unsourced: resolved.unsourced,
      at: startedAt,
      records: (result) => [
        ...earlier,
        {
          tool: block.name,
          input: block.input,
          result,
          isError: false,
          startedAt,
          durationMs: Math.max(0, Math.round(clock() - started)),
        },
      ],
    };
  }

  async function runTool({ block, valid, refused }: PreparedCall): Promise<{
    result: ToolResultBlockParam;
    record: ToolCallRecord;
    cards: CardEvent[];
    sources: StoredCitation[];
    // The tool's result note, when this call succeeded with cards.
    note: string | null;
    // A turn-ending call that succeeded: what it stored, and the turn it
    // was given (US-16a).
    ended?: { end: TurnEnd; soFar: TurnSoFar };
    // A turn-ending call whose outcome is unknown (US-16a).
    unknown?: true;
  }> {
    const startedAt = elapsedNow();
    const started = clock();
    // Tool events only for registered tools: a model-made name never
    // reaches the client.
    const registered = toolsByName.has(block.name);
    const finish = (
      output: unknown,
      error: string | null,
      cards: CardEvent[] = [],
      sources: StoredCitation[] = [],
    ) => {
      if (registered) {
        emit({
          type: "tool_finished",
          tool: block.name,
          status: error ? "error" : "ok",
        });
      }
      return {
        result: error
          ? {
              type: "tool_result" as const,
              tool_use_id: block.id,
              content: error,
              is_error: true,
            }
          : {
              type: "tool_result" as const,
              tool_use_id: block.id,
              content: JSON.stringify(output),
            },
        record: {
          tool: block.name,
          input: block.input,
          result: error ? null : output,
          isError: Boolean(error),
          startedAt,
          durationMs: Math.max(0, Math.round(clock() - started)),
        },
        cards: error ? [] : cards,
        sources: error ? [] : sources,
        // This call's own cards, before the turn-level dedup.
        note:
          !error && cards.length > 0
            ? (toolsByName.get(block.name)?.resultNote ?? null)
            : null,
      };
    };

    if (!valid) return finish(null, refused ?? TOOL_ERROR.invalidInput);
    const { tool, input, ordinal } = valid;
    const soFar = tool.endsTurn ? turnSoFar(block, startedAt, started) : null;

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new ToolTimeoutError("Tool timed out")),
      TOOL_TIMEOUT_MS,
    );
    const onTurnAbort = () => controller.abort(turn.signal.reason);
    if (turn.signal.aborted) onTurnAbort();
    turn.signal.addEventListener("abort", onTurnAbort, { once: true });
    // A turn-ending call is waited for past its abort (US-16a).
    const settle = soFar ? rejectAfterSettle(controller.signal) : null;
    try {
      const raw = await Promise.race([
        tool.run(input, {
          userId,
          now,
          signal: controller.signal,
          turn: { ...turnData, ordinal, ...(soFar ? { soFar } : {}) },
        }),
        settle ? settle.promise : rejectOnAbort(controller.signal),
      ]);
      const output = tool.output.safeParse(raw);
      if (!output.success) {
        logError("agent.tool", new InvalidToolOutputError());
        return finish(null, TOOL_ERROR.failed);
      }
      // Cards from the validated output only (SPEC §5.5).
      const cards = StoredCards.safeParse(tool.cards?.(output.data) ?? []);
      if (!cards.success) {
        logError("agent.tool", new InvalidCardsError());
        return finish(null, TOOL_ERROR.failed);
      }
      // Citable chunks from the validated output only (US-11b).
      const citable = StoredCitations.safeParse(
        tool.citations?.(output.data) ?? [],
      );
      if (!citable.success) {
        logError("agent.tool", new InvalidCitationsError());
        return finish(null, TOOL_ERROR.failed);
      }
      // A turn-ending call that succeeded (US-16a).
      if (soFar && tool.endsTurn) {
        return {
          ...finish(output.data, null),
          ended: { end: tool.endsTurn(output.data), soFar },
        };
      }
      // What the model gets and tool_calls stores (US-7a); without the hook,
      // the full output.
      if (tool.forModel) {
        const view = tool.forModel.schema.safeParse(
          tool.forModel.view(output.data),
        );
        if (!view.success) {
          logError("agent.tool", new InvalidModelViewError());
          return finish(null, TOOL_ERROR.failed);
        }
        return finish(view.data, null, cards.data, citable.data);
      }
      return finish(output.data, null, cards.data, citable.data);
    } catch (error) {
      // An expected outcome with a model-safe message, e.g. "not found".
      if (error instanceof ToolResultError) {
        return finish(null, error.message);
      }
      logError("agent.tool", error);
      if (soFar && error instanceof ToolOutcomeUnknownError) {
        return { ...finish(null, TOOL_ERROR.failed), unknown: true as const };
      }
      return finish(null, TOOL_ERROR.failed);
    } finally {
      settle?.clear();
      clearTimeout(timer);
      turn.signal.removeEventListener("abort", onTurnAbort);
    }
  }

  let fallback: string | null = null;
  // Set when a turn-ending call succeeded (US-16a).
  let ended: { end: TurnEnd; soFar: TurnSoFar } | null = null;
  let unknownOutcome = false;
  try {
    for (let iteration = 1; ; iteration += 1) {
      startPart();
      const request: ModelRequest = {
        model: MODEL_ID,
        max_tokens: MAX_TOKENS,
        thinking: { type: "adaptive" },
        output_config: { effort },
        system,
        ...(toolDefinitions.length > 0 ? { tools: toolDefinitions } : {}),
        messages,
      };

      let message: Message;
      // The call's usage so far: set from message_start on (US-9a).
      let callUsage: Usage | null = null;
      try {
        message = await model.stream(request, {
          signal: turn.signal,
          onTextDelta: (delta) => emitText(stripper.push(delta)),
          onUsage: (snapshot) => {
            callUsage = snapshot;
          },
        });
      } catch (error) {
        settleCall(callUsage);
        logError("agent.model", error);
        fallback = FALLBACK.generic;
        break;
      } finally {
        // A marker never spans model calls (plan Q7).
        emitText(stripper.flush());
      }
      settleCall(message.usage);

      if (message.stop_reason === "end_turn") break;
      if (message.stop_reason !== "tool_use") {
        // Never run tools of a refused or truncated response.
        fallback =
          (message.stop_reason && STOP_FALLBACK[message.stop_reason]) ||
          FALLBACK.generic;
        break;
      }
      if (iteration >= MAX_ITERATIONS) {
        fallback = FALLBACK.iterationLimit;
        break;
      }

      const blocks = message.content.filter(
        (block): block is ToolUseBlock => block.type === "tool_use",
      );
      for (const block of blocks) {
        if (toolsByName.has(block.name)) {
          emit({ type: "tool_started", tool: block.name });
        }
      }
      const prepared = blocks.map(prepareCall);
      // The first valid turn-ending call runs alone, after the others; a
      // further one is refused (US-16a).
      const endIndex = prepared.findIndex((call) => call.valid?.tool.endsTurn);
      for (const [index, call] of prepared.entries()) {
        if (index !== endIndex && call.valid?.tool.endsTurn) {
          prepared[index] = {
            block: call.block,
            valid: null,
            refused: ONLY_ONE_ENDING_CALL,
          };
        }
      }
      const outcomes = new Array<Awaited<ReturnType<typeof runTool>>>(
        blocks.length,
      );
      const merge = (outcome: (typeof outcomes)[number]) => {
        toolCalls.push(outcome.record);
        if (!outcome.record.isError) {
          fallbackAfterSuccess ??=
            toolsByName.get(outcome.record.tool)?.fallbackAfterSuccess ?? null;
        }
        for (const card of outcome.cards) {
          const key = JSON.stringify(card);
          if (cardKeys.has(key)) continue;
          cardKeys.add(key);
          cards.push(card);
        }
        for (const source of outcome.sources) {
          if (!sources.has(source.chunkId)) {
            sources.set(source.chunkId, source);
          }
        }
      };
      const others = await Promise.all(
        prepared.map((call, index) =>
          index === endIndex ? null : runTool(call),
        ),
      );
      for (const [index, outcome] of others.entries()) {
        if (!outcome) continue;
        outcomes[index] = outcome;
        merge(outcome);
      }
      if (endIndex >= 0) {
        const outcome = await runTool(prepared[endIndex]);
        if (outcome.ended) {
          ended = outcome.ended;
          break;
        }
        if (outcome.unknown) {
          unknownOutcome = true;
          break;
        }
        outcomes[endIndex] = outcome;
        merge(outcome);
      }

      if (turn.signal.aborted) {
        fallback = FALLBACK.generic;
        break;
      }
      // One note per tool per message, in first-call order.
      const notes = new Map<string, string>();
      for (const [index, outcome] of outcomes.entries()) {
        const name = blocks[index].name;
        if (outcome.note && !notes.has(name)) notes.set(name, outcome.note);
      }
      messages.push(
        { role: "assistant", content: message.content },
        {
          role: "user",
          content: [
            ...outcomes.map((outcome) => outcome.result),
            ...[...notes.values()].map((note) => ({
              type: "text" as const,
              text: note,
            })),
            { type: "text", text: REPLY_LANGUAGE_REMINDER },
          ],
        },
      );
    }
  } finally {
    clearTimeout(deadline);
    deps.signal?.removeEventListener("abort", onExternalAbort);
  }

  // The turn handed the conversation over (US-16a): it is stored already.
  if (ended) {
    const { end, soFar } = ended;
    if (end.replyId) {
      for (const card of soFar.cards) emit({ type: "card", ...card });
      for (const citation of soFar.citations) {
        emit({ type: "citation", ...citation });
      }
      emit({
        type: "done",
        messageId: end.replyId,
        unsourced: soFar.unsourced,
      });
    }
    emit({ type: "notice", text: end.notice });
    return { outcome: "handoff", messageId: end.noticeId, usage };
  }
  // Neither success nor failure can be claimed (US-16a).
  if (unknownOutcome) return fail();

  // An empty reply (only thinking, or nothing after tool results).
  if (!fallback && text.trim() === "") fallback = FALLBACK.generic;
  // Something was done in this turn: never ask for the same request again.
  if (fallback && fallbackAfterSuccess) fallback = fallbackAfterSuccess;

  if (fallback) {
    startPart();
    emitText(fallback);
  }

  // Cards and citations only with a normal reply: a fallback says something
  // went wrong.
  const replyCards = fallback ? [] : cards;
  const { citations, unsourced } = fallback
    ? { citations: [], unsourced: false }
    : resolveCitations(stripper.ids, stripper.malformed, sources);

  let messageId: string;
  try {
    ({ messageId } = await deps.store.saveAssistantTurn({
      conversationId,
      text,
      createdAt: elapsedNow(),
      toolCalls,
      cards: replyCards,
      citations,
      unsourced,
    }));
  } catch (error) {
    logError("agent.save", error);
    return fail();
  }

  // After the text and before done, as on a replay (plan D6).
  for (const card of replyCards) emit({ type: "card", ...card });
  for (const citation of citations) emit({ type: "citation", ...citation });
  emit({ type: "done", messageId, unsourced });
  return { outcome: fallback ? "fallback" : "reply", messageId, usage };
}
