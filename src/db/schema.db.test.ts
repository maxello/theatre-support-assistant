import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { getDb } from "./client";

// US-3a part 1: constraints of the seeded tables (SPEC §4), on the `test`
// branch. Each test creates its own rows, tagged with a unique run id, and
// removes them afterwards. No seed data is needed or assumed.

const run = randomUUID().slice(0, 8);
const prefix = `us3a-${run}-`;
const tag = (name: string) => `${prefix}${name}`;

// Cleanup finds rows by the run tag (hall keys, user display names), not by
// ids tracked at creation, so it works whether a create succeeded or failed.
// Order follows the foreign keys: tickets, then events and seats, then halls
// and users.
afterEach(async () => {
  const db = getDb();
  const hallIds = (
    await db.hall.findMany({
      where: { key: { startsWith: prefix } },
      select: { id: true },
    })
  ).map((hall) => hall.id);
  const userIds = (
    await db.user.findMany({
      where: { displayName: { startsWith: prefix } },
      select: { id: true },
    })
  ).map((user) => user.id);

  await db.eventTicket.deleteMany({
    where: {
      OR: [
        { event: { hallId: { in: hallIds } } },
        { seat: { hallId: { in: hallIds } } },
        { userId: { in: userIds } },
      ],
    },
  });
  await db.event.deleteMany({ where: { hallId: { in: hallIds } } });
  await db.seat.deleteMany({ where: { hallId: { in: hallIds } } });
  await db.hall.deleteMany({ where: { id: { in: hallIds } } });
  await db.user.deleteMany({ where: { id: { in: userIds } } });

  // Nothing of this run may stay in theatre_test.
  expect(await db.hall.count({ where: { key: { startsWith: prefix } } })).toBe(
    0,
  );
  expect(
    await db.user.count({ where: { displayName: { startsWith: prefix } } }),
  ).toBe(0);
  expect(
    await db.event.count({ where: { stableKey: { startsWith: prefix } } }),
  ).toBe(0);
});

async function createUser(personaKey: string | null = null) {
  return getDb().user.create({
    data: { role: "customer", displayName: tag("user"), personaKey },
  });
}

async function createHall() {
  return getDb().hall.create({
    data: {
      key: tag(`hall-${randomUUID().slice(0, 4)}`),
      name: "Test hall",
      layout: {},
    },
  });
}

function seatData(
  hallId: string,
  section: "studio" | "stalls" | "balcony" = "stalls",
) {
  return {
    hallId,
    section,
    row: 1,
    number: 1,
    x: 0,
    y: 0,
    angle: 0,
    priceZone: "front-stalls",
    price: 4500,
  };
}

async function createSeat(
  hallId: string,
  section?: "studio" | "stalls" | "balcony",
) {
  return getDb().seat.create({ data: seatData(hallId, section) });
}

async function createEvent(
  hallId: string,
  stableKey = tag(`event-${randomUUID().slice(0, 4)}`),
) {
  return getDb().event.create({
    data: {
      stableKey,
      title: "Test event",
      startsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      hallId,
      genre: "drama",
      description: "Test",
    },
  });
}

async function createTicket(
  userId: string,
  eventId: string,
  seatId: string,
  status: "valid" | "returned",
) {
  return getDb().eventTicket.create({
    data: { userId, eventId, seatId, status },
  });
}

const UNIQUE_VIOLATION = { code: "P2002" };
const FOREIGN_KEY_VIOLATION = { code: "P2003" };

describe("US-3a: seeded tables schema (SPEC §4)", () => {
  it("the init migration is applied to the test database", async () => {
    const rows = await getDb().$queryRaw<
      { migration_name: string; finished: boolean; rolled_back: boolean }[]
    >`SELECT migration_name,
             finished_at IS NOT NULL AS finished,
             rolled_back_at IS NOT NULL AS rolled_back
        FROM _prisma_migrations
       WHERE migration_name LIKE '%_init_seeded_tables'`;

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ finished: true, rolled_back: false });
  });

  it("seat identity (hall, section, row, number) is unique", async () => {
    const hall = await createHall();
    await createSeat(hall.id, "stalls");

    await expect(
      getDb().seat.create({ data: seatData(hall.id, "stalls") }),
    ).rejects.toMatchObject(UNIQUE_VIOLATION);

    // Row and seat numbers restart per section: same row/number elsewhere is fine.
    const balcony = await createSeat(hall.id, "balcony");
    expect(balcony.section).toBe("balcony");
  });

  it("a second valid ticket for the same event and seat is rejected", async () => {
    const user = await createUser();
    const hall = await createHall();
    const seat = await createSeat(hall.id);
    const event = await createEvent(hall.id);
    await createTicket(user.id, event.id, seat.id, "valid");

    await expect(
      getDb().eventTicket.create({
        data: {
          userId: user.id,
          eventId: event.id,
          seatId: seat.id,
          status: "valid",
        },
      }),
    ).rejects.toMatchObject(UNIQUE_VIOLATION);
  });

  it("returned tickets may sit next to a valid one for the same event and seat", async () => {
    const user = await createUser();
    const hall = await createHall();
    const seat = await createSeat(hall.id);
    const event = await createEvent(hall.id);
    await createTicket(user.id, event.id, seat.id, "valid");

    await createTicket(user.id, event.id, seat.id, "returned");
    await createTicket(user.id, event.id, seat.id, "returned");

    const count = await getDb().eventTicket.count({
      where: { eventId: event.id, seatId: seat.id },
    });
    expect(count).toBe(3);
  });

  it("persona_key is unique, and several users may have none", async () => {
    const key = tag("persona");
    await createUser(key);

    await expect(
      getDb().user.create({
        data: { role: "customer", displayName: tag("dup"), personaKey: key },
      }),
    ).rejects.toMatchObject(UNIQUE_VIOLATION);

    const a = await createUser(null);
    const b = await createUser(null);
    expect(a.personaKey).toBeNull();
    expect(b.personaKey).toBeNull();
  });

  it("events.stable_key is unique", async () => {
    const hall = await createHall();
    const key = tag("stable");
    await createEvent(hall.id, key);

    await expect(createEvent(hall.id, key)).rejects.toMatchObject(
      UNIQUE_VIOLATION,
    );
  });

  it("events.starts_at is timestamptz", async () => {
    const rows = await getDb().$queryRaw<{ data_type: string }[]>`
      SELECT data_type FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'events' AND column_name = 'starts_at'`;

    expect(rows).toEqual([{ data_type: "timestamp with time zone" }]);
  });

  it("delete rules: an event takes its tickets; a seat with tickets, a hall with seats and a user with tickets are kept", async () => {
    const db = getDb();
    const user = await createUser();
    const hall = await createHall();
    const seat = await createSeat(hall.id);
    const event = await createEvent(hall.id);
    const ticket = await createTicket(user.id, event.id, seat.id, "valid");
    const otherEvent = await createEvent(hall.id);
    await createTicket(user.id, otherEvent.id, seat.id, "valid");

    // Restrict: a seat that has a ticket cannot be deleted.
    await expect(
      db.seat.delete({ where: { id: seat.id } }),
    ).rejects.toMatchObject(FOREIGN_KEY_VIOLATION);
    // Restrict: a hall that has seats cannot be deleted. This hall has seats
    // but no events, so only the seats -> hall foreign key can reject it.
    const seatsOnlyHall = await createHall();
    const seatsOnlySeat = await createSeat(seatsOnlyHall.id);
    await expect(
      db.hall.delete({ where: { id: seatsOnlyHall.id } }),
    ).rejects.toMatchObject(FOREIGN_KEY_VIOLATION);
    expect(await db.seat.count({ where: { id: seatsOnlySeat.id } })).toBe(1);
    // Restrict: a hall that has events cannot be deleted. This hall has an
    // event but no seats, so only the events -> hall foreign key can reject it.
    const eventsOnlyHall = await createHall();
    await createEvent(eventsOnlyHall.id);
    await expect(
      db.hall.delete({ where: { id: eventsOnlyHall.id } }),
    ).rejects.toMatchObject(FOREIGN_KEY_VIOLATION);
    // Restrict: a user who has an event ticket cannot be deleted.
    await expect(
      db.user.delete({ where: { id: user.id } }),
    ).rejects.toMatchObject(FOREIGN_KEY_VIOLATION);

    // Cascade: deleting an event deletes its tickets, and only its tickets.
    await db.event.delete({ where: { id: event.id } });
    expect(
      await db.eventTicket.findUnique({ where: { id: ticket.id } }),
    ).toBeNull();
    expect(
      await db.eventTicket.count({ where: { eventId: otherEvent.id } }),
    ).toBe(1);
    expect(await db.seat.count({ where: { id: seat.id } })).toBe(1);
  });
});
