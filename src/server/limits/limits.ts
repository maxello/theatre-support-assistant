// The HTTP layer's demo limits (SPEC §5.2, §8.3): the values, the client IP
// key and the counters. The agent core never imports this (lint boundary).

import type { PrismaClient } from "@/generated/prisma/client";
import { parseLimitsConfig, type LimitsConfig } from "./config";
import { createUsageCounters, type UsageCounters } from "./counters";
import { clientIpKey } from "./ip";

export interface RequestLimits {
  // Throws on an invalid env value (generic 500, never a skipped limit).
  config(): LimitsConfig;
  // Throws without the secret or the header on Vercel (generic 500).
  ipKey(request: { headers: Headers }): string;
  counters: UsageCounters;
}

export function createRequestLimits(
  db: PrismaClient,
  env: Record<string, string | undefined> = process.env,
): RequestLimits {
  return {
    config: () => parseLimitsConfig(env),
    ipKey: (request) => clientIpKey(request, env),
    counters: createUsageCounters(db),
  };
}
