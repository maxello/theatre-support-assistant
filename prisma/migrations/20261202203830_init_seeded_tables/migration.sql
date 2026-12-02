-- CreateEnum
CREATE TYPE "Role" AS ENUM ('customer', 'operator');

-- CreateEnum
CREATE TYPE "EventStatus" AS ENUM ('scheduled', 'cancelled');

-- CreateEnum
CREATE TYPE "TicketStatus" AS ENUM ('valid', 'returned');

-- CreateEnum
CREATE TYPE "SeatSection" AS ENUM ('studio', 'stalls', 'balcony');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "role" "Role" NOT NULL,
    "display_name" TEXT NOT NULL,
    "persona_key" TEXT,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "halls" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "layout" JSONB NOT NULL,

    CONSTRAINT "halls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seats" (
    "id" UUID NOT NULL,
    "hall_id" UUID NOT NULL,
    "section" "SeatSection" NOT NULL,
    "row" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "x" DOUBLE PRECISION NOT NULL,
    "y" DOUBLE PRECISION NOT NULL,
    "angle" DOUBLE PRECISION NOT NULL,
    "price_zone" TEXT NOT NULL,
    "price" INTEGER NOT NULL,
    "view_description" TEXT,
    "is_wheelchair" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "seats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "events" (
    "id" UUID NOT NULL,
    "stable_key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "hall_id" UUID NOT NULL,
    "genre" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" "EventStatus" NOT NULL DEFAULT 'scheduled',

    CONSTRAINT "events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_tickets" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "seat_id" UUID NOT NULL,
    "status" "TicketStatus" NOT NULL,

    CONSTRAINT "event_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_persona_key_key" ON "users"("persona_key");

-- CreateIndex
CREATE UNIQUE INDEX "halls_key_key" ON "halls"("key");

-- CreateIndex
CREATE UNIQUE INDEX "seats_hall_id_section_row_number_key" ON "seats"("hall_id", "section", "row", "number");

-- CreateIndex
CREATE UNIQUE INDEX "events_stable_key_key" ON "events"("stable_key");

-- CreateIndex
CREATE INDEX "events_hall_id_idx" ON "events"("hall_id");

-- CreateIndex
CREATE INDEX "event_tickets_user_id_idx" ON "event_tickets"("user_id");

-- CreateIndex
CREATE INDEX "event_tickets_seat_id_idx" ON "event_tickets"("seat_id");

-- CreateIndex
CREATE UNIQUE INDEX "event_tickets_one_valid_per_seat" ON "event_tickets"("event_id", "seat_id") WHERE ("status" = 'valid');

-- AddForeignKey
ALTER TABLE "seats" ADD CONSTRAINT "seats_hall_id_fkey" FOREIGN KEY ("hall_id") REFERENCES "halls"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_hall_id_fkey" FOREIGN KEY ("hall_id") REFERENCES "halls"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_tickets" ADD CONSTRAINT "event_tickets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_tickets" ADD CONSTRAINT "event_tickets_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_tickets" ADD CONSTRAINT "event_tickets_seat_id_fkey" FOREIGN KEY ("seat_id") REFERENCES "seats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
