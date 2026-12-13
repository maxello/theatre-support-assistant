// Limit notices (SPEC §8.3; Decision log "Limit enforcement", "US-9a plan
// review"). A limit hit is a 429 with `{ notice: { kind, text } }`, text
// written by the server, `private, no-store`. Zod and web APIs only, so the
// client can import the schema (US-9b).

import { z } from "zod";
import type { LimitsConfig } from "./config";

export const LIMIT_KINDS = [
  "length",
  "budget",
  "visitor",
  "ip",
  "login",
] as const;
export type LimitKind = (typeof LIMIT_KINDS)[number];

export const LimitNoticeBody = z
  .object({
    notice: z
      .object({
        kind: z.enum(LIMIT_KINDS),
        text: z.string().min(1),
      })
      .strict(),
  })
  .strict();
export type LimitNoticeBody = z.infer<typeof LimitNoticeBody>;

export function noticeText(kind: LimitKind, config: LimitsConfig): string {
  switch (kind) {
    case "length":
      return `That message is a little long. Please keep it to ${config.maxMessageChars} characters or fewer.`;
    case "budget":
      return "The demo has used up today's budget. Chat reopens at midnight UTC.";
    case "visitor":
      return "You've reached today's message limit for this demo. It resets at midnight UTC.";
    case "ip":
      return "Your network has reached today's message limit for this demo. It resets at midnight UTC.";
    case "login":
      return "There have been too many sign-ins from your network today. It resets at midnight UTC.";
  }
}

// The 429 body for a limit hit.
export function limitNotice(
  kind: LimitKind,
  config: LimitsConfig,
): LimitNoticeBody {
  return LimitNoticeBody.parse({
    notice: { kind, text: noticeText(kind, config) },
  });
}

export const LIMIT_STATUS = 429;
export const LIMIT_HEADERS = { "Cache-Control": "private, no-store" };

export function limitResponse(kind: LimitKind, config: LimitsConfig): Response {
  return Response.json(limitNotice(kind, config), {
    status: LIMIT_STATUS,
    headers: LIMIT_HEADERS,
  });
}
