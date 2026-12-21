// Scripted stub model for tests (SPEC §5.9): replaces only the model; the
// loop, limits and persistence run unchanged. Each call takes the next step
// of the script. Requests are recorded as deep copies, with their signals.

import type { Message, Usage } from "@anthropic-ai/sdk/resources/messages";
import { addDays } from "@/db/seed/london-time";
import type { ChatModel, ModelRequest } from "./types";

export interface StubMessage {
  content: unknown[];
  stop_reason: string;
  usage?: Record<string, number | null>;
}

export type StubStep =
  // A response; `delayMs` waits on the timers first (abortable).
  | { message: StubMessage; delayMs?: number }
  // Streams `partialText` (if any), then rejects with `error`.
  // With `usage`, reports it first (a call that failed after message_start).
  | {
      error: Error;
      partialText?: string;
      usage?: Record<string, number | null>;
    }
  // Never answers; rejects with the signal's reason when it aborts. With
  // `usage`, reports it first.
  | { hang: true; usage?: Record<string, number | null> };

export interface StubModel extends ChatModel {
  requests: ModelRequest[];
  signals: AbortSignal[];
}

function waitForAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

// A step's usage with the zero defaults of a real response.
function fullUsage(usage: Record<string, number | null> = {}): Usage {
  return {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    ...usage,
  } as unknown as Usage;
}

export function createStubModel(script: StubStep[]): StubModel {
  const queue = [...script];
  const requests: ModelRequest[] = [];
  const signals: AbortSignal[] = [];
  let count = 0;

  return {
    requests,
    signals,
    async stream(request, { signal, onTextDelta, onUsage }) {
      requests.push(structuredClone(request));
      signals.push(signal);
      count += 1;
      const step = queue.shift();
      if (!step) {
        throw new Error(`Stub model script ran out at call ${count}`);
      }
      if ("hang" in step) {
        if (step.usage) onUsage?.(fullUsage(step.usage));
        return waitForAbort(signal);
      }
      if ("error" in step) {
        if (step.usage) onUsage?.(fullUsage(step.usage));
        if (step.partialText) onTextDelta(step.partialText);
        throw step.error;
      }
      if (step.delayMs) await delay(step.delayMs, signal);

      const { content, stop_reason, usage } = step.message;
      const messageUsage = fullUsage(usage);
      onUsage?.(messageUsage);
      for (const block of content as Array<{ type: string; text?: string }>) {
        if (block.type === "text" && block.text) onTextDelta(block.text);
      }
      return {
        id: `msg_stub_${count}`,
        type: "message",
        role: "assistant",
        model: request.model,
        content,
        stop_reason,
        stop_sequence: null,
        stop_details: null,
        usage: messageUsage,
      } as unknown as Message;
    },
  };
}

// The fixed reply of the unscripted stub (e2e, CHAT_MODEL=stub). 5c's e2e
// imports it instead of repeating the string.
export const STUB_REPLY = "This is a test reply from the stub model.";

// The e2e playbill trigger and the lead-in after its search (US-6b; Decision
// log "US-6b details"): the trigger gets a search_events call for tomorrow
// to tomorrow + 6 (London), so e2e reaches cards over the real loop, tools
// and database.
export const STUB_TRIGGER = "What's on in the next few days?";
export const STUB_LEAD_IN = "Here is what's on over the next few days.";

// The e2e tickets trigger and the lead-in after its call (US-7b; Decision
// log "US-7b details"): the trigger gets a get_my_tickets call with no
// arguments, so e2e reaches ticket cards over the real loop, tool and
// database.
export const STUB_TICKETS_TRIGGER = "What are my tickets?";
export const STUB_TICKETS_LEAD_IN = "Here are your tickets.";

// The e2e house-rules trigger, its fixed search_faq query and the reply
// after the search (US-11b): the reply cites the first result with a marker
// split across two deltas, so 11c's e2e reaches a citation over the real
// loop, tool and database.
export const STUB_FAQ_TRIGGER = "What are the house rules on returns?";
export const STUB_FAQ_QUERY = "Can I return a ticket I cannot use?";
export const STUB_FAQ_REPLY = "Here is what the house rules say about returns.";

// The e2e handoff trigger and its fixed English input (US-16b; plan
// answer 2): the trigger gets a handoff_to_human call with no text, so 16b's
// e2e reaches the notice over the real loop, tool and database.
export const STUB_HANDOFF_TRIGGER = "I'd like to talk to a person.";
export const STUB_HANDOFF_INPUT = {
  reason: "Visitor asked for a person",
  summary: "The visitor asked to talk to a person.",
} as const;

const STUB_REPLY_CHUNKS = [
  "This is a test reply ",
  "from the stub ",
  "model.",
] as const;

const STUB_LEAD_IN_CHUNKS = ["Here is what's on ", "over the next few days."];

const STUB_TICKETS_LEAD_IN_CHUNKS = ["Here are ", "your tickets."];

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

// The London day of the turn, from the line buildSystem writes after the
// cache breakpoint: "Current date and time at the theatre: Wednesday 13
// January 2027, 12:00 GMT ...". Throws when it is missing, so a changed
// prompt fails the stub's tests and e2e loudly.
function currentDay(request: ModelRequest): string {
  const system =
    typeof request.system === "string"
      ? request.system
      : (request.system ?? []).map((block) => block.text).join("\n");
  const match =
    /Current date and time at the theatre: [A-Za-z]+ (\d{1,2}) ([A-Za-z]+) (\d{4})/.exec(
      system,
    );
  const month = match ? MONTHS.indexOf(match[2]) + 1 : 0;
  if (!match || month === 0) {
    throw new Error("Stub model: no current date in the system prompt");
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${match[3]}-${pad(month)}-${pad(Number(match[1]))}`;
}

type Step =
  | "lead_in"
  | "tickets_lead_in"
  | "faq_reply"
  | "search"
  | "tickets"
  | "faq"
  | "handoff"
  | "fixed";

// The name of the last tool the assistant called in this message, if any.
function lastToolName(message: ModelRequest["messages"][number] | undefined) {
  if (!message || message.role !== "assistant") return undefined;
  if (typeof message.content === "string") return undefined;
  const calls = message.content.filter((block) => block.type === "tool_use");
  return calls.at(-1)?.name;
}

// Read from the last message (and, after a tool result, the call before
// it), so the stub needs no state.
function stepOf(request: ModelRequest): Step {
  const last = request.messages.at(-1);
  if (!last || last.role !== "user") return "fixed";
  const blocks =
    typeof last.content === "string"
      ? [{ type: "text" as const, text: last.content }]
      : last.content;
  if (blocks.some((block) => block.type === "tool_result")) {
    const tool = lastToolName(request.messages.at(-2));
    if (tool === "get_my_tickets") return "tickets_lead_in";
    if (tool === "search_faq") return "faq_reply";
    return "lead_in";
  }
  const text = blocks
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("")
    .trim()
    .toLowerCase();
  if (text === STUB_TRIGGER.toLowerCase()) return "search";
  if (text === STUB_TICKETS_TRIGGER.toLowerCase()) return "tickets";
  if (text === STUB_FAQ_TRIGGER.toLowerCase()) return "faq";
  if (text === STUB_HANDOFF_TRIGGER.toLowerCase()) return "handoff";
  return "fixed";
}

// The first result id of a successful search_faq call in the last message
// (its model view, as JSON), if any.
function firstFaqId(request: ModelRequest): string | undefined {
  const last = request.messages.at(-1);
  if (!last || typeof last.content === "string") return undefined;
  const result = last.content.find((block) => block.type === "tool_result");
  if (result?.type !== "tool_result") return undefined;
  if (result.is_error || typeof result.content !== "string") return undefined;
  try {
    const view = JSON.parse(result.content) as {
      results?: Array<{ id?: unknown }>;
    };
    const id = view.results?.[0]?.id;
    return typeof id === "string" ? id : undefined;
  } catch {
    return undefined;
  }
}

function stubMessage(
  request: ModelRequest,
  content: unknown[],
  stop_reason: string,
): Message {
  return {
    id: "msg_stub_fixed",
    type: "message",
    role: "assistant",
    model: request.model,
    content,
    stop_reason,
    stop_sequence: null,
    stop_details: null,
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
  } as unknown as Message;
}

// Unscripted stub for e2e (CHAT_MODEL=stub): no state. The playbill trigger
// gets a search_events call, the tickets trigger a get_my_tickets call, the
// house-rules trigger a search_faq call (US-11b), the handoff trigger a
// handoff_to_human call with no text (US-16b), a tool result the lead-in
// or reply for the tool called (after search_faq, a citation marker on the
// first result, split across two deltas), and every other message the
// same fixed reply in three chunks, on any number of requests.
export function createFixedStubModel(): ChatModel {
  return {
    async stream(request, { signal, onTextDelta }) {
      if (signal.aborted) throw signal.reason;
      const step = stepOf(request);
      if (step === "search") {
        const tomorrow = addDays(currentDay(request), 1);
        return stubMessage(
          request,
          [
            {
              type: "tool_use",
              id: "toolu_stub_search",
              name: "search_events",
              input: { date_from: tomorrow, date_to: addDays(tomorrow, 6) },
            },
          ],
          "tool_use",
        );
      }
      if (step === "tickets") {
        return stubMessage(
          request,
          [
            {
              type: "tool_use",
              id: "toolu_stub_tickets",
              name: "get_my_tickets",
              input: {},
            },
          ],
          "tool_use",
        );
      }
      if (step === "faq") {
        return stubMessage(
          request,
          [
            {
              type: "tool_use",
              id: "toolu_stub_faq",
              name: "search_faq",
              input: { query: STUB_FAQ_QUERY },
            },
          ],
          "tool_use",
        );
      }
      if (step === "handoff") {
        // No text: a successful handoff ends the turn in the core (US-16a).
        return stubMessage(
          request,
          [
            {
              type: "tool_use",
              id: "toolu_stub_handoff",
              name: "handoff_to_human",
              input: { ...STUB_HANDOFF_INPUT },
            },
          ],
          "tool_use",
        );
      }
      if (step === "faq_reply") {
        const id = firstFaqId(request);
        const chunks = id
          ? [`${STUB_FAQ_REPLY} [[cite:`, `${id}]]`]
          : [STUB_FAQ_REPLY];
        for (const chunk of chunks) onTextDelta(chunk);
        return stubMessage(
          request,
          [{ type: "text", text: chunks.join(""), citations: null }],
          "end_turn",
        );
      }
      const [text, chunks] =
        step === "lead_in"
          ? [STUB_LEAD_IN, STUB_LEAD_IN_CHUNKS]
          : step === "tickets_lead_in"
            ? [STUB_TICKETS_LEAD_IN, STUB_TICKETS_LEAD_IN_CHUNKS]
            : [STUB_REPLY, STUB_REPLY_CHUNKS];
      for (const chunk of chunks) onTextDelta(chunk);
      return stubMessage(
        request,
        [{ type: "text", text, citations: null }],
        "end_turn",
      );
    },
  };
}
