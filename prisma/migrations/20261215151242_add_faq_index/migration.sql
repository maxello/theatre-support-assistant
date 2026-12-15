-- CreateTable
CREATE TABLE "faq_chunks" (
    "index_version" INTEGER NOT NULL,
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "section_path" TEXT[],
    "text" TEXT NOT NULL,
    "content_hash" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "tsv" tsvector,

    CONSTRAINT "faq_chunks_pkey" PRIMARY KEY ("index_version","id")
);

-- CreateTable
CREATE TABLE "kb_index_state" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "active_version" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "kb_index_state_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "faq_chunks_tsv_idx" ON "faq_chunks" USING GIN ("tsv");
