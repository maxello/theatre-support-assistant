-- CreateEnum
CREATE TYPE "UsageScope" AS ENUM ('visitor', 'ip', 'global');

-- CreateTable
CREATE TABLE "usage_counters" (
    "scope" "UsageScope" NOT NULL,
    "key" TEXT NOT NULL,
    "window_date" DATE NOT NULL,
    "messages" INTEGER NOT NULL DEFAULT 0,
    "logins" INTEGER NOT NULL DEFAULT 0,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "cached_input_tokens" INTEGER NOT NULL DEFAULT 0,
    "cache_creation_input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_usd_micros" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "usage_counters_pkey" PRIMARY KEY ("scope","key","window_date")
);

-- CreateIndex
CREATE INDEX "usage_counters_window_date_idx" ON "usage_counters"("window_date");
