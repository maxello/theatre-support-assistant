// usage_counters (SPEC §4, §8.3; Decision log "Limit enforcement", "Model
// cost accounting", "US-9a plan review"). One row per (scope, key, UTC day):
// visitor rows (key: visitor id) and IP rows (key: the IP's HMAC) count chat
// messages, IP rows also count demo logins; the global row (key `global`)
// counts messages that reached the model and holds tokens and cost.
//
// Check-and-increment is atomic: `INSERT … ON CONFLICT DO UPDATE … WHERE
// count < limit RETURNING`, so concurrent requests cannot pass a limit (the
// upsert locks the row; a concurrent one waits and re-checks the updated
// row). A message is admitted by one statement in one interactive
// transaction (BEGIN, the statement, COMMIT: 3 round trips). Its CTEs are
// chained, each reading the previous one's RETURNING rows: budget read →
// visitor upsert → IP upsert → global increment. Data-modifying CTEs that do
// not read each other run in an unpredictable order (PostgreSQL docs,
// "Data-Modifying Statements in WITH"), so the chain fixes the lock order
// (visitor before IP, avoiding deadlocks between concurrent requests) and
// skips the later steps after a failed one. The kind of a hit is decided in
// code (budget, then visitor, then IP), and throwing rolls back the
// increments already made, so a rejected request counts nothing. With
// `checkBudget: false` there is no budget read and no global increment.
// The budget read and the cost write are not atomic: concurrent turns may
// overshoot a little (Decision log "Limit enforcement").

import type { AgentUsage } from "@/agent/run-agent";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import type { LimitsConfig } from "./config";
import { costMicros } from "./cost";
import type { LimitKind } from "./notice";

export type Admission =
  { ok: true } | { ok: false; kind: Exclude<LimitKind, "length"> };

export interface UsageCounters {
  // Counts a chat message that is about to reach the model; with
  // `checkBudget: false` (a handed-off conversation) the budget is not
  // checked and the global row's messages are not counted.
  admitMessage(args: {
    visitorId: string;
    ipKey: string;
    now: Date;
    config: LimitsConfig;
    checkBudget: boolean;
  }): Promise<Admission>;
  admitLogin(args: {
    ipKey: string;
    now: Date;
    config: LimitsConfig;
  }): Promise<Admission>;
  // Adds a turn's model calls to the global row of `now`'s day.
  recordUsage(args: { now: Date; calls: readonly AgentUsage[] }): Promise<void>;
}

export const GLOBAL_KEY = "global";
const RETENTION_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
// Neon can be slow to hand out a connection; the defaults (2 s / 5 s) are
// too tight for it.
const TRANSACTION = { maxWait: 10_000, timeout: 15_000 };

// The UTC day of `now`, as `YYYY-MM-DD`.
export const utcDay = (now: Date) => now.toISOString().slice(0, 10);

class LimitHit extends Error {
  name = "LimitHit";
  constructor(readonly kind: Exclude<LimitKind, "length">) {
    super(kind);
  }
}

// The budget comparison, shared by admitMessage and isBudgetOpen so the
// chat page and the API cannot disagree (US-9b): today's global cost is
// below the daily budget (no row counts as zero).
const budgetOpenSql = (day: string, budgetMicros: number) => Prisma.sql`
  COALESCE((
    SELECT cost_usd_micros FROM usage_counters
    WHERE scope = 'global'::"UsageScope" AND key = ${GLOBAL_KEY}
      AND window_date = ${day}::date
  ), 0) < ${budgetMicros}::int`;

// Whether `now`'s UTC day still has budget: the same comparison as
// admitMessage (US-9b: the chat page closes the chat when it is spent).
export async function isBudgetOpen(
  db: PrismaClient,
  { now, config }: { now: Date; config: LimitsConfig },
): Promise<boolean> {
  const [row] = await db.$queryRaw<{ ok: boolean }[]>`
    SELECT ${budgetOpenSql(utcDay(now), config.dailyBudgetMicros)} AS ok`;
  return row.ok;
}

// Which steps of the admission statement passed.
interface AdmitRow {
  budget_ok: boolean;
  visitor_ok: boolean;
  ip_ok: boolean;
}

export function createUsageCounters(db: PrismaClient): UsageCounters {
  return {
    async admitMessage({ visitorId, ipKey, now, config, checkBudget }) {
      const day = utcDay(now);
      try {
        await db.$transaction(async (tx) => {
          const [row] = await tx.$queryRaw<AdmitRow[]>`
            WITH budget AS (
              SELECT NOT ${checkBudget}::boolean
                OR ${budgetOpenSql(day, config.dailyBudgetMicros)} AS ok
            ),
            visitor AS (
              INSERT INTO usage_counters (scope, key, window_date, messages)
              SELECT 'visitor'::"UsageScope", ${visitorId}, ${day}::date, 1
              FROM budget WHERE budget.ok
              ON CONFLICT (scope, key, window_date)
              DO UPDATE SET messages = usage_counters.messages + 1
              WHERE usage_counters.messages < ${config.messagesPerVisitor}::int
              RETURNING messages
            ),
            ip AS (
              INSERT INTO usage_counters (scope, key, window_date, messages)
              SELECT 'ip'::"UsageScope", ${ipKey}, ${day}::date, 1
              FROM visitor
              ON CONFLICT (scope, key, window_date)
              DO UPDATE SET messages = usage_counters.messages + 1
              WHERE usage_counters.messages < ${config.messagesPerIp}::int
              RETURNING messages
            ),
            global AS (
              INSERT INTO usage_counters (scope, key, window_date, messages)
              SELECT 'global'::"UsageScope", ${GLOBAL_KEY}, ${day}::date, 1
              FROM ip WHERE ${checkBudget}::boolean
              ON CONFLICT (scope, key, window_date)
              DO UPDATE SET messages = usage_counters.messages + 1
              RETURNING messages
            )
            SELECT
              (SELECT ok FROM budget) AS budget_ok,
              EXISTS (SELECT 1 FROM visitor) AS visitor_ok,
              EXISTS (SELECT 1 FROM ip) AS ip_ok,
              EXISTS (SELECT 1 FROM global) AS global_done`;
          if (!row.budget_ok) throw new LimitHit("budget");
          if (!row.visitor_ok) throw new LimitHit("visitor");
          if (!row.ip_ok) throw new LimitHit("ip");
        }, TRANSACTION);
      } catch (error) {
        if (error instanceof LimitHit) return { ok: false, kind: error.kind };
        throw error;
      }
      return { ok: true };
    },

    async admitLogin({ ipKey, now, config }) {
      const rows = await db.$queryRaw<{ logins: number }[]>`
        INSERT INTO usage_counters (scope, key, window_date, logins)
        VALUES ('ip'::"UsageScope", ${ipKey}, ${utcDay(now)}::date, 1)
        ON CONFLICT (scope, key, window_date)
        DO UPDATE SET logins = usage_counters.logins + 1
        WHERE usage_counters.logins < ${config.loginsPerIp}
        RETURNING logins`;
      return rows.length > 0 ? { ok: true } : { ok: false, kind: "login" };
    },

    async recordUsage({ now, calls }) {
      if (calls.length === 0) return;
      const sum = (pick: (call: AgentUsage) => number) =>
        calls.reduce((total, call) => total + pick(call), 0);
      const input = sum((call) => call.inputTokens);
      const cached = sum((call) => call.cachedInputTokens);
      const creation = sum((call) => call.cacheCreationInputTokens);
      const output = sum((call) => call.outputTokens);
      const cost = costMicros(calls);
      await db.$executeRaw`
        INSERT INTO usage_counters (scope, key, window_date, input_tokens,
          cached_input_tokens, cache_creation_input_tokens, output_tokens,
          cost_usd_micros)
        VALUES ('global'::"UsageScope", ${GLOBAL_KEY}, ${utcDay(now)}::date,
          ${input}, ${cached}, ${creation}, ${output}, ${cost})
        ON CONFLICT (scope, key, window_date) DO UPDATE SET
          input_tokens = usage_counters.input_tokens + EXCLUDED.input_tokens,
          cached_input_tokens =
            usage_counters.cached_input_tokens + EXCLUDED.cached_input_tokens,
          cache_creation_input_tokens =
            usage_counters.cache_creation_input_tokens
            + EXCLUDED.cache_creation_input_tokens,
          output_tokens = usage_counters.output_tokens + EXCLUDED.output_tokens,
          cost_usd_micros =
            usage_counters.cost_usd_micros + EXCLUDED.cost_usd_micros`;
    },
  };
}

// Deletes rows older than 7 days: a row of `now`'s day minus 7 stays.
export async function cleanupUsageCounters(
  db: PrismaClient,
  now: Date,
): Promise<number> {
  const today = new Date(`${utcDay(now)}T00:00:00Z`);
  const oldest = new Date(today.getTime() - RETENTION_DAYS * DAY_MS);
  const { count } = await db.usageCounter.deleteMany({
    where: { windowDate: { lt: oldest } },
  });
  return count;
}
