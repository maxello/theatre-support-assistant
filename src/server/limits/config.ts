// Demo limit values (SPEC §8.3; Decision log "Limit enforcement", "Demo
// budget", "US-9a plan review"). Every value comes from env, with the §8.3
// defaults; an empty variable counts as unset. An invalid value throws (the
// routes answer a generic 500), never a skipped limit. Errors name the
// variable only, never its value.

import { z } from "zod";

export interface LimitsConfig {
  messagesPerVisitor: number;
  messagesPerIp: number;
  loginsPerIp: number;
  maxMessageChars: number;
  // The daily model budget in micro-dollars.
  dailyBudgetMicros: number;
}

export const DEFAULT_LIMITS: LimitsConfig = {
  messagesPerVisitor: 20,
  messagesPerIp: 60,
  loginsPerIp: 30,
  maxMessageChars: 1000,
  dailyBudgetMicros: 150_000, // $0.15 (Decision log "Demo budget")
};

const PositiveInt = z
  .string()
  .regex(/^[0-9]+$/)
  .transform(Number)
  .pipe(z.number().int().positive().max(1_000_000_000));

// Dollars with at most 6 decimals, converted to whole micro-dollars.
const BudgetMicros = z
  .string()
  .regex(/^[0-9]+(\.[0-9]{1,6})?$/)
  .transform((value) => {
    const [whole, fraction = ""] = value.split(".");
    return Number(whole) * 1_000_000 + Number(fraction.padEnd(6, "0"));
  })
  .pipe(z.number().int().positive().max(1_000_000_000));

const VARIABLES = {
  messagesPerVisitor: ["DEMO_MESSAGES_PER_VISITOR", PositiveInt],
  messagesPerIp: ["DEMO_MESSAGES_PER_IP", PositiveInt],
  loginsPerIp: ["DEMO_LOGINS_PER_IP", PositiveInt],
  maxMessageChars: ["DEMO_MAX_MESSAGE_CHARS", PositiveInt],
  dailyBudgetMicros: ["DEMO_DAILY_BUDGET_USD", BudgetMicros],
} as const;

class InvalidLimitConfigError extends Error {
  name = "InvalidLimitConfigError";
}

export function parseLimitsConfig(
  env: Record<string, string | undefined> = process.env,
): LimitsConfig {
  const config = { ...DEFAULT_LIMITS };
  for (const key of Object.keys(VARIABLES) as Array<keyof LimitsConfig>) {
    const [name, schema] = VARIABLES[key];
    const raw = env[name];
    if (raw === undefined || raw === "") continue;
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw new InvalidLimitConfigError(`${name} is invalid`);
    }
    config[key] = parsed.data;
  }
  return config;
}
