// The retrieval comparison's question set (Decision log "US-14b scope";
// US-14b): English paraphrases of visitor questions with the chunk ids
// expected in the top FAQ_TOP_K, and off-domain questions expected to find
// nothing. kb/retrieval-comparison.json is not a knowledge-base page: the
// chunker reads only kb/*.md. The ids name the questions in the comparison
// output, which never prints a question's text.

import { readFileSync } from "node:fs";
import { z } from "zod";
import { KbChecksError } from "./checks";

export const COMPARISON_QUESTIONS_FILE = "kb/retrieval-comparison.json";

// As long as a search_faq query (FAQ_QUERY_MAX).
const Question = z.string().trim().min(1).max(300);

const Paraphrase = z.strictObject({
  id: z.string().regex(/^para-[a-z0-9]+(-[a-z0-9]+)*$/),
  kind: z.literal("paraphrase"),
  question: Question,
  expectedIds: z
    .array(z.string().min(1))
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "expectedIds must be unique",
    }),
});

const OffDomain = z.strictObject({
  id: z.string().regex(/^off-[a-z0-9]+(-[a-z0-9]+)*$/),
  kind: z.literal("off-domain"),
  question: Question,
});

const ComparisonQuestion = z.discriminatedUnion("kind", [
  Paraphrase,
  OffDomain,
]);
export type ComparisonQuestion = z.infer<typeof ComparisonQuestion>;

const ComparisonQuestionsSchema = z.strictObject({
  questions: z
    .array(ComparisonQuestion)
    .refine((qs) => new Set(qs.map((q) => q.id)).size === qs.length, {
      message: "question ids must be unique",
    })
    .refine((qs) => qs.some((q) => q.kind === "paraphrase"), {
      message: "at least one paraphrase is required",
    })
    .refine((qs) => qs.some((q) => q.kind === "off-domain"), {
      message: "at least one off-domain question is required",
    }),
});
export type ComparisonQuestions = z.infer<typeof ComparisonQuestionsSchema>;

// Expected ids that are not among the active chunks, by question id.
export class ComparisonIdsError extends Error {
  name = "ComparisonIdsError";
  constructor(readonly missing: { questionId: string; chunkId: string }[]) {
    super(
      `expected ids not in the index: ${missing
        .map((m) => `${m.questionId}: ${m.chunkId}`)
        .join(", ")}`,
    );
  }
}

export function parseComparisonQuestions(
  source: string,
  text: string,
): ComparisonQuestions {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new KbChecksError(source, "invalid JSON");
  }
  const parsed = ComparisonQuestionsSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    throw new KbChecksError(source, `${where}: ${issue.message}`);
  }
  return parsed.data;
}

export function readComparisonQuestions(
  file: string = COMPARISON_QUESTIONS_FILE,
): ComparisonQuestions {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
    throw new KbChecksError(file, `cannot read (${code})`);
  }
  return parseComparisonQuestions(file, text);
}

export function assertComparisonIds(
  set: ComparisonQuestions,
  knownIds: ReadonlySet<string>,
): void {
  const missing = set.questions.flatMap((q) =>
    q.kind === "paraphrase"
      ? q.expectedIds
          .filter((id) => !knownIds.has(id))
          .map((chunkId) => ({ questionId: q.id, chunkId }))
      : [],
  );
  if (missing.length > 0) throw new ComparisonIdsError(missing);
}
