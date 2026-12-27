// search_faq (SPEC §6.1, §6.2, §6.4 rule 3, §7.3; US-11a): searches the
// active knowledge-base index with Postgres full-text search and returns
// the best chunks. An empty result is valid output: the house rules do not
// cover the question. The model sees only each hit's id, section path and
// text (`forModel`, Decision log "US-7a details"); source and hash stay in
// the full output. No cards. Its hits are what a reply may cite (US-11b):
// the same joined section path and the verbatim text. Data access is
// injected (`FaqData`, implemented in src/server/faq.ts), so the core never
// imports Prisma queries directly.

import { z } from "zod";
import { defineTool, type AnyAgentTool } from "./registry";

export const FAQ_TOP_K = 4;
export const FAQ_QUERY_MAX = 300;

export const SearchFaqInput = z.strictObject({
  query: z.string().trim().min(1).max(FAQ_QUERY_MAX),
});

export const FaqHit = z.strictObject({
  id: z.string().min(1),
  sectionPath: z.array(z.string().min(1)).min(1),
  text: z.string().min(1),
  source: z.string().min(1),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type FaqHit = z.infer<typeof FaqHit>;

export const SearchFaqOutput = z.strictObject({
  results: z.array(FaqHit).max(FAQ_TOP_K),
});

export const SearchFaqModelView = z.strictObject({
  results: z.array(
    z.strictObject({
      id: z.string().min(1),
      sectionPath: z.string().min(1),
      text: z.string().min(1),
    }),
  ),
});

export interface FaqData {
  // At most `limit` hits of the active index version, best first.
  // The tool call's signal cancels the search's network request, if any.
  search(query: string, limit: number, signal?: AbortSignal): Promise<FaqHit[]>;
}

// Keeps letters, digits, apostrophes, hyphens and spaces: what a question
// needs, and nothing Postgres could read as query syntax.
export function sanitizeFaqQuery(query: string): string {
  return query
    .replace(/[^\p{L}\p{N}'\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// What, when, when not and the parameter format (SPEC §6.2, §6.4 rule 3).
// No dates: part of the cached prefix.
const SEARCH_FAQ_DESCRIPTION = `Searches the theatre's house rules and visitor information and returns up to ${FAQ_TOP_K} matching passages, best match first, each with its id, section path and text. Use it for questions about policies and services: ticket returns, late arrival, the cloakroom, parking, dress code, age limits, accessibility and similar. Do not use it for the playbill, the visitor's own tickets, seats, availability or prices: use search_events, get_my_tickets, get_seat_info and get_availability for those. Parameter: query is one self-contained question in English, whatever language the visitor writes in, naming the topic (for example "Can I return a ticket I cannot use?", not "and that one?"). An empty result means the house rules do not cover the question.`;

// Appended by the core after the tool results when there are citable chunks
// (Decision log "Bot mistakes of the eval baseline"; SPEC §6.4 item 2). It
// must agree with the Language rules of the prompt and leaves out the
// disclaimer's English wording, which the model could copy.
const SEARCH_FAQ_NOTE = `Note: when your reply is in a language other than English and relies on these results, end it with the disclaimer that the Language rules describe, written in the reply language, unless one of your earlier replies in this conversation already has it, in any language. Never write the disclaimer in English in a reply in another language. Write no disclaimer in an English reply or in a reply that says the house rules do not cover the question.`;

export function createFaqTools(data: FaqData): AnyAgentTool[] {
  return [
    defineTool({
      name: "search_faq",
      description: SEARCH_FAQ_DESCRIPTION,
      input: SearchFaqInput,
      output: SearchFaqOutput,
      async run(input, { signal }) {
        const query = sanitizeFaqQuery(input.query);
        if (!query) return { results: [] };
        return { results: await data.search(query, FAQ_TOP_K, signal) };
      },
      citations: (output: z.output<typeof SearchFaqOutput>) =>
        output.results.map((hit) => ({
          chunkId: hit.id,
          sectionPath: hit.sectionPath.join(" > "),
          quote: hit.text,
        })),
      resultNote: SEARCH_FAQ_NOTE,
      forModel: {
        schema: SearchFaqModelView,
        view: (output: z.output<typeof SearchFaqOutput>) => ({
          results: output.results.map((hit) => ({
            id: hit.id,
            sectionPath: hit.sectionPath.join(" > "),
            text: hit.text,
          })),
        }),
      },
    }),
  ];
}
