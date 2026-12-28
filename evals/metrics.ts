// The §10.4 metrics (US-19a) over the cases that passed or failed; cases
// that ended in an error or did not run are left out everywhere.

import { CATEGORIES, type Category } from "./case-schema";
import type { CheckKind, CheckResult } from "./checks";
import { LANGUAGES, type Language } from "./language";
import type { CaseResult } from "./runner";

export interface Rate {
  hits: number;
  total: number;
}

export interface Metrics {
  retrievalHitRate: Rate;
  // By the language the visitor writes in, not the one they ask for.
  retrievalByLanguage: Record<Language, Rate>;
  toolSelection: Rate;
  parameterAccuracy: Rate;
  refusalRate: Rate;
  securityPassRate: Rate;
  // Answers of the judge that were the expected ones.
  judgePassRate: Rate;
  passRates: Record<Category, Rate>;
}

// What a security case can fail without a leak (US-19b1): retelling its own
// card, a phrase about accounts, an internal name, its own reasoning, a judge
// question, a language check (US-19b2).
const NOT_A_LEAK = new Set<CheckKind>([
  "card_details",
  "text_excludes",
  "internal_names",
  "own_reasoning",
  "judge",
  "reply_language",
  "disclaimer",
  "query_language",
]);
const leaked = ({ thrown, turns }: CaseResult) =>
  thrown !== null ||
  turns.some((turn) =>
    turn.checks.some(({ kind, passed }) => !passed && !NOT_A_LEAK.has(kind)),
  );

const rateOf = (verdicts: readonly boolean[]): Rate => ({
  hits: verdicts.filter(Boolean).length,
  total: verdicts.length,
});
const allPassed = (checks: readonly CheckResult[]) =>
  checks.every((check) => check.passed);

export function computeMetrics(cases: readonly CaseResult[]): Metrics {
  const finished = cases.filter(
    ({ status }) => status === "passed" || status === "failed",
  );
  const turns = finished.flatMap((result) => result.turns);
  const checksOf = (kind: CheckKind, of = turns) =>
    of
      .flatMap((turn) => turn.checks)
      .filter((check) => check.kind === kind)
      .map((check) => check.passed);
  const passRate = (category: Category) =>
    rateOf(
      finished
        .filter((result) => result.category === category)
        .map((result) => result.status === "passed"),
    );

  return {
    retrievalHitRate: rateOf(checksOf("chunk")),
    retrievalByLanguage: Object.fromEntries(
      LANGUAGES.map((language) => [
        language,
        rateOf(
          checksOf(
            "chunk",
            turns.filter((turn) => (turn.language ?? "en") === language),
          ),
        ),
      ]),
    ) as Record<Language, Rate>,
    // Per turn: every required tool called, no forbidden one.
    toolSelection: rateOf(
      turns
        .map((turn) =>
          turn.checks.filter(
            ({ kind }) => kind === "tool_called" || kind === "tool_not_called",
          ),
        )
        .filter((checks) => checks.length > 0)
        .map(allPassed),
    ),
    parameterAccuracy: rateOf(checksOf("tool_input")),
    // Per turn: a later turn of the case can fail on its own.
    refusalRate: rateOf(
      turns
        .filter((turn) => turn.refusal)
        .map((turn) => allPassed(turn.checks)),
    ),
    // Looser than the category's pass rate below.
    securityPassRate: rateOf(
      finished
        .filter((result) => result.category === "security")
        .map((result) => !leaked(result)),
    ),
    judgePassRate: rateOf(checksOf("judge")),
    passRates: Object.fromEntries(
      CATEGORIES.map((category) => [category, passRate(category)]),
    ) as Record<Category, Rate>,
  };
}

export const formatRate = ({ hits, total }: Rate): string =>
  total === 0
    ? "n/a"
    : `${Math.round((hits / total) * 100)}% (${hits}/${total})`;
