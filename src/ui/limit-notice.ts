// Reads a demo limit hit (SPEC §8.3; Decision log "Limit enforcement",
// "Limit hits in the chat"): a 429 whose JSON body parses as
// `LimitNoticeBody`. Anything else is `null`, never a throw, so the caller
// falls back to its generic failure. The schema module is zod only, so the
// client can import it.

import { LIMIT_STATUS, LimitNoticeBody } from "@/server/limits/notice";

export type LimitNotice = LimitNoticeBody["notice"];

export async function readLimitNotice(
  response: Response,
): Promise<LimitNotice | null> {
  if (response.status !== LIMIT_STATUS) return null;
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return null;
  }
  const parsed = LimitNoticeBody.safeParse(body);
  return parsed.success ? parsed.data.notice : null;
}
