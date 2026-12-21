// GET /api/conversations/:id/messages (SPEC §5.6; Decision log "US-16b
// details" (6)): the params and the response. Client-safe: only `zod`, so the
// chat's poller validates the same shape the route sends.

import { z } from "zod";

export const MessagesParams = z.strictObject({
  id: z.uuid(),
  after: z.uuid().optional(),
});

export const PollMessage = z.strictObject({
  id: z.uuid(),
  text: z.string(),
});

export const PollResponse = z.strictObject({
  status: z.enum(["bot", "handed_off", "closed"]),
  handoffTicketId: z.uuid().nullable(),
  messages: z.array(PollMessage),
});

export type PollResponse = z.infer<typeof PollResponse>;
