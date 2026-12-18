-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "vector";

-- CreateTable
CREATE TABLE "faq_embeddings" (
    "index_version" INTEGER NOT NULL,
    "chunk_id" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "embedding" vector NOT NULL,

    CONSTRAINT "faq_embeddings_pkey" PRIMARY KEY ("index_version","chunk_id","model")
);

-- AddForeignKey
ALTER TABLE "faq_embeddings" ADD CONSTRAINT "faq_embeddings_index_version_chunk_id_fkey" FOREIGN KEY ("index_version", "chunk_id") REFERENCES "faq_chunks"("index_version", "id") ON DELETE CASCADE ON UPDATE CASCADE;
