// Per-visitor copies of the seed support tickets (SPEC §3.4; US-15b; Decision
// log "US-15b details", "US-15b plan decisions"). Called by signIn inside its
// transaction, so a session never exists without its copies. No `next/*`.
//
// At most one copy per (template, visitor): sign-ins of one visitor wait for
// each other on its demo_visitors row, and the unique index with ON CONFLICT
// DO NOTHING covers any other race without aborting the transaction. A
// cleanup at the same time re-checks its condition after waiting for a row,
// so it never deletes a copy that was just refreshed.

import type { Prisma } from "@/generated/prisma/client";
import { expiredSeedCopyWhere, liveSeedCopyWhere } from "./cleanup";

const DAY_MS = 24 * 60 * 60 * 1000;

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
  const own = { visitorId, seedSourceId: { in: templates.map((t) => t.id) } };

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
      lastActiveAt: now,
      createdAt: new Date(now.getTime() - DAY_MS),
    })),
    skipDuplicates: true,
  });
}
