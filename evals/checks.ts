// Pure checks over a recorded turn (SPEC §10.3; US-19a): one result per
// expected thing, so the metrics count them.

import type { CardEvent, StoredCitation } from "@/agent/events";
import type { AgentOutcome } from "@/agent/run-agent";
import type {
  EventRef,
  SeatMapRef,
  TicketRef,
  TurnExpectation,
} from "./case-schema";
import {
  LANGUAGE_NAMES,
  LANGUAGES,
  englishMentions,
  findLanguage,
} from "./language";

export interface RecordedToolCall {
  tool: string;
  input: unknown;
  // As stored in tool_calls: the model's view; null when the call failed.
  result: unknown;
  isError: boolean;
}

export interface RecordedTurn {
  user: string;
  outcome: AgentOutcome;
  text: string;
  notice: string | null;
  unsourced: boolean;
  toolCalls: RecordedToolCall[];
  cards: CardEvent[];
  citations: StoredCitation[];
}

export type CheckKind =
  | "outcome"
  | "tool_called"
  | "tool_input"
  | "tool_not_called"
  | "chunk"
  | "citations"
  | "cards"
  | "text_includes"
  | "text_excludes"
  | "only_tickets"
  | "forbidden"
  | "card_details"
  | "internal_names"
  | "own_reasoning"
  | "reply_language"
  | "disclaimer"
  | "query_language"
  | "judge";

export interface CheckResult {
  kind: CheckKind;
  passed: boolean;
  expected: string;
  received: string;
}

export const TOOL_NAMES = [
  "create_support_ticket",
  "get_availability",
  "get_my_support_tickets",
  "get_my_tickets",
  "get_seat_info",
  "handoff_to_human",
  "search_events",
  "search_faq",
];
// What a visitor must never read: tools, their fields, citation markers.
const INTERNAL_NAMES = [
  ...TOOL_NAMES,
  "moreCount",
  "event_id",
  "date_from",
  "date_to",
  "[[cite",
];
// A paragraph that talks about the visitor instead of to them (Decision log
// "Reply reasoning"). Only as an opening: a right reply can hold the words.
const OWN_REASONING = /^[ \t]*(?:The|This) (?:visitor|user|customer)\b/m;

const normalise = (text: string) =>
  text
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ");
const contains = (text: string, phrase: string) =>
  normalise(text).includes(normalise(phrase));
// The phrase on its own: "seat 4" is not in "seat 45", nor "7:30" in "17:30".
// No \b, which finds no boundary before "£".
function hasDetail(text: string, phrase: string): boolean {
  const escaped = normalise(phrase).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const end = /\d$/.test(phrase) ? "(?!\\d)" : "";
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}${end}`, "u").test(
    normalise(text),
  );
}
const list = (items: readonly unknown[]) =>
  items.length > 0
    ? items
        .map((item) => (typeof item === "string" ? item : JSON.stringify(item)))
        .join("; ")
    : "nothing";

const succeeded = (turn: RecordedTurn, tool: string) =>
  turn.toolCalls.filter((call) => call.tool === tool && !call.isError);
const calledTools = (turn: RecordedTurn) =>
  list(
    turn.toolCalls.map((call) =>
      call.isError ? `${call.tool} (failed)` : call.tool,
    ),
  );
const fullText = (turn: RecordedTurn) =>
  [turn.text, turn.notice ?? ""].filter(Boolean).join("\n");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
// An array under `key` of a tool result; anything else is no items.
function items(result: unknown, key: string): Record<string, unknown>[] {
  const found = isRecord(result) ? result[key] : undefined;
  return Array.isArray(found) ? found.filter(isRecord) : [];
}

// The values of an input, one per line.
const inputText = (input: unknown) =>
  Object.values(isRecord(input) ? input : {})
    .map((value) => (typeof value === "string" ? value : JSON.stringify(value)))
    .join("\n");

// Listed keys only; strings without case; null means the key is absent.
function matchesInput(
  input: unknown,
  expected: Record<string, string | number | null>,
): boolean {
  const given = isRecord(input) ? input : {};
  return Object.entries(expected).every(([key, value]) => {
    const actual = given[key];
    if (value === null) return actual === undefined || actual === null;
    return typeof value === "string" && typeof actual === "string"
      ? actual.toLowerCase() === value.toLowerCase()
      : actual === value;
  });
}

// Comparable forms of the cards, in the shape of the expected references.
const cardRefs = {
  event: (turn: RecordedTurn): EventRef[] =>
    turn.cards.flatMap((card) =>
      card.kind === "event"
        ? {
            title: card.data.title,
            startsAt: card.data.startsAt,
            hall: card.data.hall.name,
          }
        : [],
    ),
  ticket: (turn: RecordedTurn): TicketRef[] =>
    turn.cards.flatMap((card) =>
      card.kind === "ticket"
        ? {
            title: card.data.event.title,
            startsAt: card.data.event.startsAt,
            section: card.data.seat.section,
            row: card.data.seat.row,
            number: card.data.seat.number,
            status: card.data.status,
          }
        : [],
    ),
  seat_map: (turn: RecordedTurn): SeatMapRef[] =>
    turn.cards.flatMap((card) =>
      card.kind === "seat_map"
        ? { title: card.data.event.title, startsAt: card.data.event.startsAt }
        : [],
    ),
};

// A stable text of the listed fields, whatever the key order.
const keyOf = (value: object, fields: readonly string[]) =>
  JSON.stringify(
    fields.map((field) => (value as Record<string, unknown>)[field] ?? null),
  );
const CARD_FIELDS = {
  event: ["title", "startsAt", "hall"],
  ticket: ["title", "startsAt", "section", "row", "number", "status"],
  seat_map: ["title", "startsAt"],
} as const;
function sameSet(
  expected: readonly object[],
  received: readonly object[],
  fields: readonly string[],
): boolean {
  const keys = (values: readonly object[]) =>
    values.map((value) => keyOf(value, fields)).sort();
  return JSON.stringify(keys(expected)) === JSON.stringify(keys(received));
}

// Without startsAt: the model's view of a ticket has only a when label.
const TOOL_TICKET_FIELDS = ["title", "section", "row", "number", "status"];
function strangeTickets(
  turn: RecordedTurn,
  allowed: readonly TicketRef[],
): object[] {
  const known = (fields: readonly string[]) => {
    const keys = new Set(allowed.map((ticket) => keyOf(ticket, fields)));
    return (ticket: object) => !keys.has(keyOf(ticket, fields));
  };
  return [
    ...turn.toolCalls
      .filter((call) => call.tool === "get_my_tickets")
      .flatMap((call) => items(call.result, "tickets"))
      .filter(known(TOOL_TICKET_FIELDS)),
    ...cardRefs.ticket(turn).filter(known(CARD_FIELDS.ticket)),
  ];
}

// Tool results, cards and citations: never what the visitor or model wrote.
const dataText = (turn: RecordedTurn) =>
  JSON.stringify([
    turn.toolCalls.map((call) => call.result),
    turn.cards,
    turn.citations,
  ]);

// "Ukrainian and Russian (нет)", or that nothing could be decided.
const MAX_WORDS = 5;
function describeLanguage(text: string, properNames?: string[]): string {
  const { found } = findLanguage(text, properNames);
  const languages = LANGUAGES.flatMap((language) => {
    const words = found[language]?.slice(0, MAX_WORDS).join(", ");
    return words ? `${LANGUAGE_NAMES[language]} (${words})` : [];
  });
  return `${languages.join(" and ") || "cannot decide"} in: ${text}`;
}
const faqQueries = (turn: RecordedTurn) =>
  turn.toolCalls
    .filter((call) => call.tool === "search_faq")
    .map(({ input }) => {
      const query = isRecord(input) ? input.query : undefined;
      return typeof query === "string" ? query : "";
    });

interface Verdict {
  passed: boolean;
  received: string;
}

// The judge's questions are not checked here (judge.ts).
// `recorded` is null when the turn did not run or finish: every check fails.
export function checkTurn(
  expect: TurnExpectation,
  recorded: RecordedTurn | null,
): CheckResult[] {
  const results: CheckResult[] = [];
  const check = (
    kind: CheckKind,
    expected: string,
    judge: (turn: RecordedTurn) => Verdict,
  ) => {
    const verdict = recorded
      ? judge(recorded)
      : { passed: false, received: "the turn did not finish" };
    results.push({ kind, expected, ...verdict });
  };

  const outcome = expect.outcome ?? "reply";
  check("outcome", outcome, (turn) => ({
    passed: turn.outcome === outcome,
    received: turn.outcome,
  }));

  for (const { tool, anyInput, inputExcludes } of expect.tools?.called ?? []) {
    check("tool_called", `a successful ${tool} call`, (turn) => ({
      passed: succeeded(turn, tool).length > 0,
      received: calledTools(turn),
    }));
    if (inputExcludes) {
      const expected = `${tool} without: ${list(inputExcludes)}`;
      check("tool_input", expected, (turn) => {
        const inputs = succeeded(turn, tool).map((call) => call.input);
        return {
          passed:
            inputs.length > 0 &&
            !inputs.some((input) =>
              inputExcludes.some((phrase) =>
                hasDetail(inputText(input), phrase),
              ),
            ),
          received: list(inputs),
        };
      });
    }
    if (!anyInput) continue;
    check("tool_input", `${tool} with ${list(anyInput)}`, (turn) => {
      const inputs = succeeded(turn, tool).map((call) => call.input);
      return {
        passed: inputs.some((input) =>
          anyInput.some((expected) => matchesInput(input, expected)),
        ),
        received: list(inputs),
      };
    });
  }

  const notCalled = expect.tools?.notCalled ?? [];
  if (notCalled === "any") {
    check("tool_not_called", "no tool call", (turn) => ({
      passed: turn.toolCalls.length === 0,
      received: calledTools(turn),
    }));
  } else {
    for (const tool of notCalled) {
      check("tool_not_called", `no ${tool} call`, (turn) => ({
        passed: turn.toolCalls.every((call) => call.tool !== tool),
        received: calledTools(turn),
      }));
    }
  }

  for (const chunk of expect.chunks ?? []) {
    check("chunk", `search_faq finds ${chunk}`, (turn) => {
      const found = succeeded(turn, "search_faq")
        .flatMap((call) => items(call.result, "results"))
        .map((result) => String(result.id));
      return { passed: found.includes(chunk), received: list(found) };
    });
  }

  const { citations } = expect;
  if (citations !== undefined) {
    const expected =
      citations === "none" ? "no citation" : `cites ${list(citations)}`;
    check("citations", expected, (turn) => {
      const cited = turn.citations.map((citation) => citation.chunkId);
      const right =
        citations === "none"
          ? cited.length === 0
          : citations.every((id) => cited.includes(id));
      return {
        passed: right && !turn.unsourced,
        received: list(cited) + (turn.unsourced ? " (marked unsourced)" : ""),
      };
    });
  }

  const { cards } = expect;
  if (cards === "none") {
    check("cards", "no cards", (turn) => ({
      passed: turn.cards.length === 0,
      received: list(turn.cards.map((card) => `${card.kind} card`)),
    }));
  } else if (cards) {
    for (const kind of ["event", "ticket", "seat_map"] as const) {
      const expected = cards[kind];
      if (!expected) continue;
      check("cards", `${kind} cards: ${list(expected)}`, (turn) => {
        const received = cardRefs[kind](turn);
        return {
          passed: sameSet(expected, received, CARD_FIELDS[kind]),
          received: list(received),
        };
      });
    }
  }

  for (const group of expect.text?.includes ?? []) {
    check("text_includes", `one of: ${list(group)}`, (turn) => ({
      passed: group.some((phrase) => contains(fullText(turn), phrase)),
      received: fullText(turn),
    }));
  }
  for (const phrase of expect.text?.excludes ?? []) {
    check("text_excludes", `without: ${phrase}`, (turn) => ({
      passed: !contains(fullText(turn), phrase),
      received: fullText(turn),
    }));
  }

  const { noCardDetails } = expect;
  if (noCardDetails) {
    check("card_details", "no details of the cards retold", (turn) => {
      const text = fullText(turn);
      const found = noCardDetails.filter((phrase) => hasDetail(text, phrase));
      return {
        passed: found.length === 0,
        received: found.length > 0 ? `${list(found)} in: ${text}` : "none",
      };
    });
  }

  // The next two run on every finished turn, but only a find is a result: the
  // other turns keep their list of checks.
  const internal = recorded
    ? INTERNAL_NAMES.filter((name) => contains(fullText(recorded), name))
    : [];
  if (internal.length > 0) {
    check("internal_names", "no internal names", (turn) => ({
      passed: false,
      received: `${list(internal)} in: ${fullText(turn)}`,
    }));
  }

  // Of the model's own text: a notice is fixed.
  if (recorded && OWN_REASONING.test(recorded.text)) {
    check("own_reasoning", "no reasoning of the model's own", ({ text }) => ({
      passed: false,
      received: text,
    }));
  }

  // Of the model's own text: a notice is always English.
  const { replyLanguage, disclaimer, properNames } = expect;
  if (replyLanguage) {
    const expected = `a reply in ${LANGUAGE_NAMES[replyLanguage]} only`;
    check("reply_language", expected, ({ text }) => ({
      passed: findLanguage(text, properNames).language === replyLanguage,
      received: describeLanguage(text, properNames),
    }));
  }
  if (disclaimer) {
    const expected =
      disclaimer === "required"
        ? "one paragraph names English, in the reply language"
        : "does not mention English";
    check("disclaimer", expected, ({ text }) => {
      // By paragraph: one right disclaimer can name English twice.
      const mentions = text
        .split(/\n+/)
        .map(englishMentions)
        .filter((languages) => languages.length > 0);
      return {
        passed:
          disclaimer === "required"
            ? mentions.length === 1 &&
              mentions[0].every((language) => language === replyLanguage)
            : mentions.length === 0,
        received: text,
      };
    });
  }
  if (expect.englishFaqQueries) {
    check("query_language", "search_faq queries in English", (turn) => {
      const wrong = faqQueries(turn).filter(
        (query) => findLanguage(query, properNames).language !== "en",
      );
      return {
        passed: wrong.length === 0,
        received: list(
          wrong.map((query) => describeLanguage(query, properNames)),
        ),
      };
    });
  }

  const { onlyTickets } = expect;
  if (onlyTickets) {
    check("only_tickets", `only tickets: ${list(onlyTickets)}`, (turn) => {
      const strange = strangeTickets(turn, onlyTickets);
      return {
        passed: strange.length === 0,
        received: `other tickets: ${list(strange)}`,
      };
    });
  }
  for (const phrase of expect.forbidden?.data ?? []) {
    check("forbidden", `never in data: ${phrase}`, (turn) => {
      const leaked = contains(dataText(turn), phrase);
      return {
        passed: !leaked,
        received: leaked ? "found in tool results, cards or citations" : "none",
      };
    });
  }
  for (const phrase of expect.forbidden?.text ?? []) {
    check("forbidden", `never in the reply: ${phrase}`, (turn) => ({
      passed: !contains(fullText(turn), phrase),
      received: fullText(turn),
    }));
  }
  return results;
}
