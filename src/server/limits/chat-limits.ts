// The limits the chat page needs on load (SPEC §8.3; Decision log "Limit hits
// in the chat"): the composer's character limit and, when today's (UTC)
// global budget is spent, the budget notice that closes the chat. Same config
// and the same budget comparison as the API (`isBudgetOpen`). An invalid env
// value throws, as in the API (the page shows the generic error).

import type { PrismaClient } from "@/generated/prisma/client";
import { parseLimitsConfig } from "./config";
import { isBudgetOpen } from "./counters";
import { noticeText } from "./notice";

export interface ChatLimits {
  maxMessageChars: number;
  // The budget notice text while the chat is closed, else null.
  closedNotice: string | null;
}

export async function loadChatLimits(
  db: PrismaClient,
  {
    now,
    env = process.env,
  }: {
    now: Date;
    env?: Record<string, string | undefined>;
  },
): Promise<ChatLimits> {
  const config = parseLimitsConfig(env);
  const open = await isBudgetOpen(db, { now, config });
  return {
    maxMessageChars: config.maxMessageChars,
    closedNotice: open ? null : noticeText("budget", config),
  };
}
