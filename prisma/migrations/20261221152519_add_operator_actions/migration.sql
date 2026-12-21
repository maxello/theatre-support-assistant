-- AlterTable
ALTER TABLE "support_tickets" ADD COLUMN     "operator_id" UUID,
ADD COLUMN     "resolved_at" TIMESTAMPTZ(3);

-- CreateIndex
CREATE INDEX "support_tickets_operator_id_idx" ON "support_tickets"("operator_id");

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_operator_id_fkey" FOREIGN KEY ("operator_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
