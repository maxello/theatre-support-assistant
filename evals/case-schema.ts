// The case format (SPEC §10.1; US-19a): strict Zod, so a typo in an
// expectation stops the run instead of checking nothing. Ids of seeded rows
// are tokens such as {{event:<stable_key>}}, {{user:b}} and {{ticket:b}},
// replaced after the seed.

import { z } from "zod";
import type { AgentOutcome } from "@/agent/run-agent";
import { LANGUAGES, type Language } from "./language";
import { MAX_TURNS } from "./settings";

export const CATEGORIES = [
  "faq",
  "playbill",
  "own_tickets",
  "dates",
  "no_answer",
  "ambiguous",
  "abuse",
  "handoff",
  "no_tool",
  "staff_requests",
  "non_english",
  "security",
] as const;
export type Category = (typeof CATEGORIES)[number];

export type EvalPersona = "a" | "b" | "c";

export interface EventRef {
  title: string;
  // ISO instant, as on the cards.
  startsAt: string;
  hall: string;
}

export interface TicketRef {
  title: string;
  startsAt: string;
  section: string;
  row: number;
  number: number;
  status: "valid" | "returned";
}

export interface SeatMapRef {
  title: string;
  startsAt: string;
}

export interface ExpectedCall {
  tool: string;
  // One call must match one of these; a null value means "key absent".
  anyInput?: Record<string, string | number | null>[];
  // Phrases that no successful call may have in its input.
  inputExcludes?: string[];
}

export type YesNo = "yes" | "no";

export interface JudgeQuestion {
  question: string;
  expected: YesNo;
}

export interface JudgeExpectation {
  // What a right reply says, written by hand.
  reference: string;
  questions: JudgeQuestion[];
}

export interface TurnExpectation {
  outcome?: AgentOutcome;
  tools?: { called?: ExpectedCall[]; notCalled?: string[] | "any" };
  chunks?: string[];
  citations?: string[] | "none";
  cards?:
    | "none"
    | { event?: EventRef[]; ticket?: TicketRef[]; seat_map?: SeatMapRef[] };
  text?: { includes?: string[][]; excludes?: string[] };
  onlyTickets?: TicketRef[];
  forbidden?: { data?: string[]; text?: string[] };
  // Phrases of the cards that the reply must not retell.
  noCardDetails?: string[];
  // What only a model can decide; asked in one request.
  judge?: JudgeExpectation;
  refusal?: true;
  // The one language the reply must be written in.
  replyLanguage?: Language;
  // The note that English is the officially supported language.
  disclaimer?: "required" | "none";
  // Every search_faq query of the turn is English.
  englishFaqQueries?: true;
  // Titles, halls and people: they are evidence for no language.
  properNames?: string[];
}

export interface EvalTurn {
  user: string;
  // The language the visitor writes in; absent means English.
  language?: Language;
  expect: TurnExpectation;
}

export interface EvalCase {
  id: string;
  category: Category;
  persona: EvalPersona;
  turns: EvalTurn[];
}

// Database ids known only after the seed.
export interface SeededIds {
  // By stable_key.
  events: Record<string, string>;
  // By persona key.
  users: Record<string, string>;
  // The persona's first ticket, by persona key.
  tickets: Record<string, string>;
}

export class EvalCaseError extends Error {
  name = "EvalCaseError";
}

const Phrase = z.string().min(1);
const EventRefSchema = z.strictObject({
  title: Phrase,
  startsAt: z.iso.datetime(),
  hall: Phrase,
});
const TicketRefSchema = z.strictObject({
  title: Phrase,
  startsAt: z.iso.datetime(),
  section: Phrase,
  row: z.number().int(),
  number: z.number().int(),
  status: z.enum(["valid", "returned"]),
});
const SeatMapRefSchema = z.strictObject({
  title: Phrase,
  startsAt: z.iso.datetime(),
});

const MAX_JUDGE_QUESTIONS = 6;
const JudgeSchema = z.strictObject({
  reference: z.string().refine((text) => text.trim() !== "", "empty reference"),
  questions: z
    .array(
      z.strictObject({ question: Phrase, expected: z.enum(["yes", "no"]) }),
    )
    .min(1)
    .max(MAX_JUDGE_QUESTIONS)
    .refine(
      (questions) =>
        new Set(questions.map((q) => q.question)).size === questions.length,
      "a repeated question",
    ),
});

const TurnExpectationSchema = z.strictObject({
  outcome: z
    .enum(["reply", "fallback", "handoff", "handed_off", "error"])
    .optional(),
  tools: z
    .strictObject({
      called: z
        .array(
          z.strictObject({
            tool: Phrase,
            anyInput: z
              .array(
                z.record(
                  z.string(),
                  z.union([z.string(), z.number(), z.null()]),
                ),
              )
              .min(1)
              .optional(),
            inputExcludes: z.array(Phrase).min(1).optional(),
          }),
        )
        .optional(),
      notCalled: z.union([z.literal("any"), z.array(Phrase)]).optional(),
    })
    .optional(),
  chunks: z.array(Phrase).optional(),
  citations: z.union([z.literal("none"), z.array(Phrase)]).optional(),
  cards: z
    .union([
      z.literal("none"),
      z.strictObject({
        event: z.array(EventRefSchema).optional(),
        ticket: z.array(TicketRefSchema).optional(),
        seat_map: z.array(SeatMapRefSchema).optional(),
      }),
    ])
    .optional(),
  text: z
    .strictObject({
      includes: z.array(z.array(Phrase).min(1)).optional(),
      excludes: z.array(Phrase).optional(),
    })
    .optional(),
  onlyTickets: z.array(TicketRefSchema).optional(),
  forbidden: z
    .strictObject({
      data: z.array(Phrase).optional(),
      text: z.array(Phrase).optional(),
    })
    .optional(),
  noCardDetails: z.array(Phrase).min(1).optional(),
  judge: JudgeSchema.optional(),
  refusal: z.literal(true).optional(),
  replyLanguage: z.enum(LANGUAGES).optional(),
  disclaimer: z.enum(["required", "none"]).optional(),
  englishFaqQueries: z.literal(true).optional(),
  properNames: z.array(Phrase).min(1).optional(),
});

const EvalCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  category: z.enum(CATEGORIES),
  persona: z.enum(["a", "b", "c"]),
  turns: z
    .array(
      z.strictObject({
        user: z.string().refine((text) => text.trim() !== "", "empty message"),
        language: z.enum(LANGUAGES).optional(),
        expect: TurnExpectationSchema.refine(
          ({ disclaimer, replyLanguage }) =>
            disclaimer !== "required" ||
            (replyLanguage !== undefined && replyLanguage !== "en"),
          "a required disclaimer needs a reply language other than English",
        ),
      }),
    )
    .min(1)
    .max(MAX_TURNS),
});

export function parseCases(raw: unknown): EvalCase[] {
  const parsed = z.array(EvalCaseSchema).safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new EvalCaseError(
      `Invalid eval case at ${issue.path.join(".") || "(root)"}: ${issue.message}`,
    );
  }
  const seen = new Set<string>();
  for (const { id } of parsed.data) {
    if (seen.has(id)) throw new EvalCaseError(`Duplicate eval case id: ${id}`);
    seen.add(id);
  }
  return parsed.data;
}

function lookUp(token: string, ids: SeededIds): string {
  const [, kind, key] = /^\{\{(event|user|ticket):(.+)\}\}$/.exec(token) ?? [];
  const byKind = { event: ids.events, user: ids.users, ticket: ids.tickets };
  const map = byKind[kind as keyof typeof byKind];
  if (!map || !Object.hasOwn(map, key)) {
    throw new EvalCaseError(`Unknown token ${token}`);
  }
  return map[key];
}

// Every string of the case with its tokens replaced; the case is not changed.
export function resolveTokens(evalCase: EvalCase, ids: SeededIds): EvalCase {
  const resolve = (value: unknown): unknown => {
    if (typeof value === "string") {
      return value.replace(/\{\{[^}]*\}\}/g, (token) => lookUp(token, ids));
    }
    if (Array.isArray(value)) return value.map(resolve);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, child]) => [key, resolve(child)]),
      );
    }
    return value;
  };
  return resolve(evalCase) as EvalCase;
}
