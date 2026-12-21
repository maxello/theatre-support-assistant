// Per-visitor copies of the seed support tickets (SPEC §3.4; US-15b; Decision
// log "US-15b details", "US-15b plan decisions", "US-17 scope" (6)). Called by
// signIn inside its transaction, so a session never exists without its
// copies. No `next/*`.
//
// At most one copy per (template, visitor): sign-ins of one visitor wait for
// each other on its demo_visitors row, and the unique index with ON CONFLICT
// DO NOTHING covers any other race without aborting the transaction. A
// cleanup at the same time re-checks its condition after waiting for a row,
// so it never deletes a copy that was just refreshed.
//
// Lock order (US-17a, plan step 3): the visitor's existing copies are locked
// first, in id order, before they are deleted or refreshed; the cleanups lock
// copies in id order too (cleanup.ts), and an operator action locks a single
// copy. So two of them never wait for each other in opposite orders.

import type { Prisma } from "@/generated/prisma/client";
import { SUPPORT_TICKETS } from "@/db/seed/plan";
import { expiredSeedCopyWhere, liveSeedCopyWhere } from "./cleanup";

const HOUR_MS = 60 * 60 * 1000;
// A copy of a template the plan does not know (only tests make those).
const DEFAULT_COPY_AGE_HOURS = 24;

// How old a copy looks, and how long ago it looks resolved, from the plan.
function copyTiming(templateId: string, now: Date) {
  const planned = SUPPORT_TICKETS.find((t) => t.id === templateId);
  const ago = (hours: number) => new Date(now.getTime() - hours * HOUR_MS);
  return {
    createdAt: ago(planned?.copyAgeHours ?? DEFAULT_COPY_AGE_HOURS),
    resolvedAt:
      planned?.resolvedAgoHours === undefined
        ? null
        : ago(planned.resolvedAgoHours),
  };
}

export async function copySeedSupportTickets(
  tx: Prisma.TransactionClient,
  {
    visitorId,
    userId,
    now,
  }: {
    visitorId: string;
    // Only this persona's templates; every template when absent.
    userId?: string;
    now: Date;
  },
): Promise<void> {
  const templates = await tx.supportTicket.findMany({
    where: { isSeed: true, ...(userId ? { userId } : {}) },
  });
  if (templates.length === 0) return;
  const templateIds = templates.map((t) => t.id);
  const own = { visitorId, seedSourceId: { in: templateIds } };

  await tx.$queryRaw`
    SELECT id FROM support_tickets
    WHERE visitor_id = ${visitorId}::uuid
      AND seed_source_id = ANY(${templateIds}::uuid[])
    ORDER BY id
    FOR UPDATE`;
  await tx.supportTicket.deleteMany({
    where: { AND: [own, expiredSeedCopyWhere(now)] },
  });
  await tx.supportTicket.updateMany({
    where: { AND: [own, liveSeedCopyWhere(now)] },
    data: { lastActiveAt: now },
  });
  // Skips the templates this visitor still has a live copy of.
  await tx.supportTicket.createMany({
    data: templates.map((template) => ({
      userId: template.userId,
      visitorId,
      seedSourceId: template.id,
      category: template.category,
      subject: template.subject,
      summaryEn: template.summaryEn,
      originalText: template.originalText,
      status: template.status,
      operatorId: template.operatorId,
      lastActiveAt: now,
      ...copyTiming(template.id, now),
    })),
    skipDuplicates: true,
  });
}
