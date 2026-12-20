/*
  Warnings:

  - A unique constraint covering the columns `[seed_source_id,visitor_id]` on the table `support_tickets` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "support_tickets" ADD COLUMN     "is_seed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "last_active_at" TIMESTAMPTZ(3),
ADD COLUMN     "seed_source_id" UUID,
ALTER COLUMN "conversation_id" DROP NOT NULL,
ALTER COLUMN "visitor_id" DROP NOT NULL,
ALTER COLUMN "idempotency_key" DROP NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "support_tickets_seed_source_id_visitor_id_key" ON "support_tickets"("seed_source_id", "visitor_id");

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_seed_source_id_fkey" FOREIGN KEY ("seed_source_id") REFERENCES "support_tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
