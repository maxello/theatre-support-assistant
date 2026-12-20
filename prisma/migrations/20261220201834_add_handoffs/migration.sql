-- CreateEnum
CREATE TYPE "SupportTicketType" AS ENUM ('ticket', 'handoff');

-- AlterTable
ALTER TABLE "support_tickets" ADD COLUMN     "reason" TEXT,
ADD COLUMN     "type" "SupportTicketType" NOT NULL DEFAULT 'ticket';

-- CreateIndex
CREATE UNIQUE INDEX "support_tickets_one_unresolved_handoff" ON "support_tickets"("conversation_id") WHERE ("type" = 'handoff' AND "status" != 'resolved');

