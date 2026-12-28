// The flags of `npm run evals` (US-19a). Strict: an unknown flag, a
// positional argument or a bad value is a CliArgsError.

import { parseArgs } from "node:util";
import { EFFORTS, type Effort } from "@/agent/settings";
import { CliArgsError } from "../scripts/cli-args";
import { CATEGORIES, type Category, type EvalCase } from "./case-schema";
import { DEFAULT_MAX_COST_USD } from "./settings";

export interface EvalArgs {
  maxCostUsd: number;
  // Null: no filter.
  categories: Category[] | null;
  ids: string[] | null;
  // Checks the judge itself instead of running cases.
  calibrateJudge: boolean;
  // The agent's effort; undefined: the core's own EFFORT.
  effort?: Effort;
}

function parseCost(value: string): number {
  const cost = /^\d+(\.\d+)?$/.test(value) ? Number(value) : NaN;
  if (!Number.isFinite(cost) || cost <= 0) {
    throw new CliArgsError("--max-cost must be a number of dollars above 0");
  }
  return cost;
}

function parseList(flag: string, value: string): string[] {
  const items = value.split(",").map((item) => item.trim());
  if (items.some((item) => item === "")) {
    throw new CliArgsError(`--${flag} needs a comma-separated list`);
  }
  return items;
}

const isCategory = (value: string): value is Category =>
  (CATEGORIES as readonly string[]).includes(value);

function parseCategories(value: string): Category[] {
  return parseList("category", value).map((item) => {
    if (!isCategory(item)) {
      throw new CliArgsError(
        `Unknown category "${item}"; known: ${CATEGORIES.join(", ")}`,
      );
    }
    return item;
  });
}

function parseEffort(value: string): Effort {
  const effort = EFFORTS.find((known) => known === value);
  if (!effort) {
    throw new CliArgsError(`--effort must be ${EFFORTS.join(" or ")}`);
  }
  return effort;
}

function parseFlags(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      options: {
        "max-cost": { type: "string" },
        category: { type: "string" },
        ids: { type: "string" },
        effort: { type: "string" },
        "calibrate-judge": { type: "boolean" },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (error) {
    // Names the bad flag; holds nothing but the argv.
    throw new CliArgsError(
      error instanceof Error ? error.message : "invalid arguments",
    );
  }
}

export function parseEvalArgs(argv: readonly string[]): EvalArgs {
  const {
    "max-cost": maxCost,
    category,
    ids,
    effort,
    "calibrate-judge": calibrateJudge = false,
  } = parseFlags(argv);
  if (
    calibrateJudge &&
    (category !== undefined || ids !== undefined || effort !== undefined)
  ) {
    throw new CliArgsError(
      "--calibrate-judge runs no cases and no agent: it does not go with --category, --ids or --effort",
    );
  }
  return {
    maxCostUsd:
      maxCost === undefined ? DEFAULT_MAX_COST_USD : parseCost(maxCost),
    categories: category === undefined ? null : parseCategories(category),
    ids: ids === undefined ? null : parseList("ids", ids),
    calibrateJudge,
    ...(effort !== undefined && { effort: parseEffort(effort) }),
  };
}

// Both filters must match; the order is the set's own.
export function selectCases(
  cases: readonly EvalCase[],
  { categories, ids }: EvalArgs,
): EvalCase[] {
  const known = new Set(cases.map((evalCase) => evalCase.id));
  const unknown = ids?.filter((id) => !known.has(id)) ?? [];
  if (unknown.length > 0) {
    throw new CliArgsError(`Unknown case id: ${unknown.join(", ")}`);
  }
  const selected = cases.filter(
    ({ id, category }) =>
      (categories === null || categories.includes(category)) &&
      (ids === null || ids.includes(id)),
  );
  if (selected.length === 0) {
    throw new CliArgsError("No case matches the filters");
  }
  return selected;
}
