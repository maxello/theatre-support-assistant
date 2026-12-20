// The seed plan (SPEC §3.5, US-3a): a pure function from `now` to the full
// desired state of the seeded tables. No I/O, no Date.now, no Math.random.

import {
  buildHalls,
  type HallKey,
  type PlanHall,
  type PlanSeat,
  type SeatSection,
} from "./halls";
import { addDays, londonDay, londonInstant } from "./london-time";
import { fnv1a32, mulberry32, pickDistinct } from "./prng";
import { showsOnDay } from "./repertoire";

export type UserKey = "a" | "b" | "c" | "operator" | "filler";

export interface PlanUser {
  personaKey: UserKey;
  role: "customer" | "operator";
  displayName: string;
}

export interface PlanEvent {
  stableKey: string;
  title: string;
  startsAt: Date;
  hallKey: HallKey;
  genre: string;
  description: string;
  status: "scheduled" | "cancelled";
}

export interface SeatRef {
  section: SeatSection;
  row: number;
  number: number;
}

export interface PlanTicket {
  userKey: UserKey;
  eventStableKey: string;
  seat: SeatRef;
  status: "valid" | "returned";
}

// A support ticket template (SPEC §3.4, US-15b): copied per visitor on
// sign-in, never shown itself. The constant id identifies it across reseeds.
export interface PlanSupportTicket {
  id: string;
  userKey: UserKey;
  category:
    "tickets" | "accessibility" | "lost_property" | "complaint" | "other";
  status: "open" | "in_progress" | "resolved";
  subject: string;
  summaryEn: string;
  originalText: string;
}

export interface SeedPlan {
  users: PlanUser[];
  halls: PlanHall[];
  events: PlanEvent[];
  tickets: PlanTicket[];
  supportTickets: PlanSupportTicket[];
}

// London calendar days covered by the plan: today .. today + 62.
export const HORIZON_DAYS = 63;

// SPEC §3.3. Persona keys are stable; the operator and the filler user (who
// owns all non-persona tickets) are keyed the same way so reseeds find them.
export const USERS: PlanUser[] = [
  { personaKey: "a", role: "customer", displayName: "Emma Carter" },
  { personaKey: "b", role: "customer", displayName: "James Whitaker" },
  { personaKey: "c", role: "customer", displayName: "Olivia Bennett" },
  { personaKey: "operator", role: "operator", displayName: "Sam Reed" },
  {
    personaKey: "filler",
    role: "customer",
    displayName: "Box Office Customer",
  },
];

// US-15b (Decision log "US-15b details", "US-15b plan decisions"). No dates
// in the texts. Never reuse or change an id: it finds the row on a reseed.
const SUPPORT_TICKETS: PlanSupportTicket[] = [
  {
    id: "5eed0000-0000-4000-8000-000000000001",
    userKey: "b",
    category: "tickets",
    status: "open",
    subject: "Refund for a returned ticket",
    summaryEn:
      "The customer returned one ticket and asks when the refund will arrive. He has not received it yet.",
    originalText:
      "Hello, I returned my ticket and I haven't seen the refund yet. When will it arrive?",
  },
];

const HOUR = 60 * 60 * 1000;
// Persona A: the nearest event at least 24 hours away (Decision log).
const PERSONA_A_LEAD = 24 * HOUR;
// Persona B: the nearest event at least 7 days away.
const PERSONA_B_LEAD = 7 * 24 * HOUR;

const seatRef = (seat: PlanSeat): SeatRef => ({
  section: seat.section,
  row: seat.row,
  number: seat.number,
});
const seatKey = (seat: SeatRef) => `${seat.section}:${seat.row}:${seat.number}`;

function eventsFor(now: Date): PlanEvent[] {
  const today = londonDay(now);
  const events: PlanEvent[] = [];
  for (let i = 0; i < HORIZON_DAYS; i++) {
    const day = addDays(today, i);
    for (const show of showsOnDay(day)) {
      const startsAt = londonInstant(day, show.time);
      if (startsAt <= now) continue;
      events.push({
        stableKey: `${day}:${show.hallKey}:${show.time.replace(":", "")}`,
        title: show.title,
        startsAt,
        hallKey: show.hallKey,
        genre: show.genre,
        description: show.description,
        status: "scheduled",
      });
    }
  }
  return events.sort(
    (a, b) =>
      a.startsAt.getTime() - b.startsAt.getTime() ||
      a.stableKey.localeCompare(b.stableKey),
  );
}

// Filler tickets depend only on the event's stable_key (and the fixed hall),
// so an event keeps the same tickets on every reseed.
function fillerTickets(event: PlanEvent, seats: PlanSeat[]): PlanTicket[] {
  const rng = mulberry32(fnv1a32(event.stableKey));
  const count = rng() < 0.5 ? 3 : 4;
  return pickDistinct(rng, seats, count).map((seat) => ({
    userKey: "filler",
    eventStableKey: event.stableKey,
    seat: seatRef(seat),
    status: "valid",
  }));
}

function firstScheduledFrom(events: PlanEvent[], from: Date): PlanEvent {
  const event = events.find(
    (e) => e.status === "scheduled" && e.startsAt >= from,
  );
  if (!event) throw new Error("No scheduled event within the seed horizon");
  return event;
}

export function planSeed(now: Date): SeedPlan {
  const halls = buildHalls();
  const seatsOf = new Map(halls.map((hall) => [hall.key, hall.seats]));
  const events = eventsFor(now);

  const tickets = events.flatMap((event) =>
    fillerTickets(event, seatsOf.get(event.hallKey)!),
  );
  const isFree = (event: PlanEvent, seat: PlanSeat) =>
    !tickets.some(
      (t) =>
        t.status === "valid" &&
        t.eventStableKey === event.stableKey &&
        seatKey(t.seat) === seatKey(seat),
    );

  // Persona A: two adjacent seats (same block, consecutive numbers, no
  // wheelchair spaces) that are free on the nearest event 24 hours away.
  const aEvent = firstScheduledFrom(
    events,
    new Date(now.getTime() + PERSONA_A_LEAD),
  );
  const aSeats = seatsOf.get(aEvent.hallKey)!;
  const pairs: [PlanSeat, PlanSeat][] = [];
  for (const left of aSeats) {
    const right = aSeats.find(
      (s) =>
        s.section === left.section &&
        s.row === left.row &&
        s.number === left.number + 1,
    );
    if (
      right &&
      right.block === left.block &&
      !left.isWheelchair &&
      !right.isWheelchair &&
      isFree(aEvent, left) &&
      isFree(aEvent, right)
    ) {
      pairs.push([left, right]);
    }
  }
  const [aPair] = pickDistinct(
    mulberry32(fnv1a32(`${aEvent.stableKey}:a`)),
    pairs,
    1,
  );
  for (const seat of aPair) {
    tickets.push({
      userKey: "a",
      eventStableKey: aEvent.stableKey,
      seat: seatRef(seat),
      status: "valid",
    });
  }

  // Persona B: one returned ticket on a seat with no valid ticket.
  const bEvent = firstScheduledFrom(
    events,
    new Date(now.getTime() + PERSONA_B_LEAD),
  );
  const bFree = seatsOf
    .get(bEvent.hallKey)!
    .filter((seat) => isFree(bEvent, seat));
  const [bSeat] = pickDistinct(
    mulberry32(fnv1a32(`${bEvent.stableKey}:b`)),
    bFree,
    1,
  );
  tickets.push({
    userKey: "b",
    eventStableKey: bEvent.stableKey,
    seat: seatRef(bSeat),
    status: "returned",
  });

  return {
    users: USERS.map((u) => ({ ...u })),
    halls,
    events,
    tickets,
    supportTickets: SUPPORT_TICKETS.map((t) => ({ ...t })),
  };
}
