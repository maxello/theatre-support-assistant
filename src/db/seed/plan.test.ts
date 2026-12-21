import { afterEach, describe, expect, it, vi } from "vitest";
import { buildHalls, type PlanSeat } from "./halls";
import { addDays, londonDay } from "./london-time";
import {
  HORIZON_DAYS,
  planSeed,
  type PlanEvent,
  type PlanTicket,
  type SeedPlan,
} from "./plan";

// US-3a part 2: the pure seed plan (SPEC §3.3, §3.5, §4). Fixed `now` values
// are test inputs only; the seed itself has no calendar dates.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const NOW_MIDWEEK = new Date("2027-01-13T12:00:00Z"); // Wednesday, GMT
const NOW_MONDAY_EARLY = new Date("2027-01-18T00:30:00Z"); // Monday 00:30 London
const NOW_AFTER_SHOW = new Date("2027-05-15T19:00:00Z"); // Saturday 20:00 BST
const NOW_BEFORE_SPRING = new Date("2027-03-24T12:00:00Z"); // Wed before BST starts
const NOW_BEFORE_AUTUMN = new Date("2027-10-27T12:00:00Z"); // Wed before BST ends

const FIXED_NOWS = [
  NOW_MIDWEEK,
  NOW_MONDAY_EARLY,
  NOW_AFTER_SHOW,
  NOW_BEFORE_SPRING,
  NOW_BEFORE_AUTUMN,
];

// Every day of one year at 12:00 UTC, plus late-evening instants.
const YEAR_SWEEP = Array.from(
  { length: 365 },
  (_, i) => new Date(Date.UTC(2027, 0, 1, 12) + i * DAY),
).concat(
  Array.from(
    { length: 53 },
    (_, i) => new Date(Date.UTC(2027, 0, 1, 22, 45) + i * 7 * DAY),
  ),
);

const SHOW_TIMES = new Set(["14:30", "15:00", "19:30", "19:45"]);

const londonClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const seatId = (s: { section: string; row: number; number: number }) =>
  `${s.section}:${s.row}:${s.number}`;

function ticketsOf(plan: SeedPlan, userKey: string): PlanTicket[] {
  return plan.tickets.filter((t) => t.userKey === userKey);
}

function seatOf(plan: SeedPlan, ticket: PlanTicket): PlanSeat {
  const event = plan.events.find((e) => e.stableKey === ticket.eventStableKey);
  const hall = plan.halls.find((h) => h.key === event?.hallKey);
  const seat = hall?.seats.find((s) => seatId(s) === seatId(ticket.seat));
  if (!seat) throw new Error("ticket seat not found in its event's hall");
  return seat;
}

// Computed independently of the implementation, from plan.events.
function firstEventFrom(plan: SeedPlan, from: Date): PlanEvent {
  const candidates = plan.events
    .filter((e) => e.status === "scheduled" && e.startsAt >= from)
    .sort(
      (a, b) =>
        a.startsAt.getTime() - b.startsAt.getTime() ||
        a.stableKey.localeCompare(b.stableKey),
    );
  if (!candidates[0]) throw new Error("no event after the given instant");
  return candidates[0];
}

const byKey = (a: { stableKey: string }, b: { stableKey: string }) =>
  a.stableKey.localeCompare(b.stableKey);

const ticketOrder = (a: PlanTicket, b: PlanTicket) =>
  `${a.eventStableKey}|${seatId(a.seat)}|${a.userKey}|${a.status}`.localeCompare(
    `${b.eventStableKey}|${seatId(b.seat)}|${b.userKey}|${b.status}`,
  );

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("planSeed: users (US-3a AC2)", () => {
  it("has the three personas, the operator and the filler user", () => {
    const { users } = planSeed(NOW_MIDWEEK);
    expect(
      [...users].sort((a, b) => a.personaKey.localeCompare(b.personaKey)),
    ).toEqual([
      { personaKey: "a", role: "customer", displayName: "Emma Carter" },
      { personaKey: "b", role: "customer", displayName: "James Whitaker" },
      { personaKey: "c", role: "customer", displayName: "Olivia Bennett" },
      {
        personaKey: "filler",
        role: "customer",
        displayName: "Box Office Customer",
      },
      { personaKey: "operator", role: "operator", displayName: "Sam Reed" },
    ]);
  });

  it("includes both halls as built by buildHalls", () => {
    expect(planSeed(NOW_MIDWEEK).halls).toEqual(buildHalls());
  });
});

describe("planSeed: events (US-3a AC4)", () => {
  it("30-50 events and 100-200 tickets for every day of a year", () => {
    for (const now of YEAR_SWEEP) {
      const plan = planSeed(now);
      expect(plan.events.length, now.toISOString()).toBeGreaterThanOrEqual(30);
      expect(plan.events.length, now.toISOString()).toBeLessThanOrEqual(50);
      expect(plan.tickets.length, now.toISOString()).toBeGreaterThanOrEqual(
        100,
      );
      expect(plan.tickets.length, now.toISOString()).toBeLessThanOrEqual(200);
    }
  });

  it("the horizon is 60-90 days", () => {
    expect(HORIZON_DAYS).toBeGreaterThanOrEqual(60);
    expect(HORIZON_DAYS).toBeLessThanOrEqual(90);
  });

  it("every event is after now, within the horizon, at a show time, with a unique stable_key", () => {
    for (const now of [...FIXED_NOWS, ...YEAR_SWEEP.slice(0, 30)]) {
      const plan = planSeed(now);
      const today = londonDay(now);
      const lastDay = addDays(today, HORIZON_DAYS - 1);
      const keys = new Set<string>();

      for (const event of plan.events) {
        const day = londonDay(event.startsAt);
        const time = londonClock.format(event.startsAt);

        expect(event.startsAt.getTime()).toBeGreaterThan(now.getTime());
        expect(day >= today && day <= lastDay).toBe(true);
        expect(SHOW_TIMES.has(time)).toBe(true);
        expect(event.status).toBe("scheduled");
        expect(event.title.length).toBeGreaterThan(0);
        expect(event.genre.length).toBeGreaterThan(0);
        expect(event.description.length).toBeGreaterThan(0);
        expect(event.stableKey).toBe(
          `${day}:${event.hallKey}:${time.replace(":", "")}`,
        );
        keys.add(event.stableKey);
      }
      expect(keys.size).toBe(plan.events.length);
    }
  });

  it("reaches the horizon: the latest event is in the horizon's last days", () => {
    for (const now of [...FIXED_NOWS, ...YEAR_SWEEP.slice(0, 30)]) {
      const plan = planSeed(now);
      const latest = plan.events
        .map((e) => londonDay(e.startsAt))
        .sort()
        .at(-1);
      expect(latest, now.toISOString()).toBeDefined();
      expect(latest! >= addDays(londonDay(now), 59), now.toISOString()).toBe(
        true,
      );
    }
  });

  it("uses both halls", () => {
    const plan = planSeed(NOW_MIDWEEK);
    expect(new Set(plan.events.map((e) => e.hallKey))).toEqual(
      new Set(["small", "large"]),
    );
  });

  it("DST: shows after the spring change have the right UTC instants", () => {
    const plan = planSeed(NOW_BEFORE_SPRING);
    const startsAt = (key: string) =>
      plan.events.find((e) => e.stableKey === key)?.startsAt;

    // Saturday before the change: GMT.
    expect(startsAt("2027-03-27:large:1930")).toEqual(
      new Date("2027-03-27T19:30:00Z"),
    );
    // Sunday of the change: BST.
    expect(startsAt("2027-03-28:small:1500")).toEqual(
      new Date("2027-03-28T14:00:00Z"),
    );
  });

  it("DST: shows after the autumn change have the right UTC instants", () => {
    const plan = planSeed(NOW_BEFORE_AUTUMN);
    const startsAt = (key: string) =>
      plan.events.find((e) => e.stableKey === key)?.startsAt;

    // Saturday before the change: BST.
    expect(startsAt("2027-10-30:large:1930")).toEqual(
      new Date("2027-10-30T18:30:00Z"),
    );
    // Sunday of the change: GMT.
    expect(startsAt("2027-10-31:small:1500")).toEqual(
      new Date("2027-10-31T15:00:00Z"),
    );
  });
});

describe("planSeed: tickets (US-3a AC5)", () => {
  it("every ticket's seat is in its event's hall; references resolve", () => {
    for (const now of FIXED_NOWS) {
      const plan = planSeed(now);
      const users = new Set(plan.users.map((u) => u.personaKey));
      const events = new Map(plan.events.map((e) => [e.stableKey, e]));
      const hallSeats = new Map(
        plan.halls.map((h) => [h.key, new Set(h.seats.map(seatId))]),
      );

      for (const ticket of plan.tickets) {
        expect(users.has(ticket.userKey)).toBe(true);
        const event = events.get(ticket.eventStableKey);
        expect(event).toBeDefined();
        expect(hallSeats.get(event!.hallKey)?.has(seatId(ticket.seat))).toBe(
          true,
        );
      }
    }
  });

  it("at most one valid ticket per event and seat", () => {
    for (const now of [...FIXED_NOWS, ...YEAR_SWEEP.slice(0, 60)]) {
      const valid = planSeed(now)
        .tickets.filter((t) => t.status === "valid")
        .map((t) => `${t.eventStableKey}|${seatId(t.seat)}`);
      expect(new Set(valid).size).toBe(valid.length);
    }
  });

  it("all non-persona tickets belong to the filler user and are valid", () => {
    const plan = planSeed(NOW_MIDWEEK);
    const others = plan.tickets.filter(
      (t) => !["a", "b", "c"].includes(t.userKey),
    );
    expect(others.length).toBeGreaterThan(0);
    for (const ticket of others) {
      expect(ticket.userKey).toBe("filler");
      expect(ticket.status).toBe("valid");
    }
  });
});

describe("planSeed: personas (US-3a AC6)", () => {
  it("persona A has exactly 2 valid adjacent tickets for the nearest event starting at least 24 hours after now", () => {
    for (const now of [...FIXED_NOWS, ...YEAR_SWEEP.slice(0, 60)]) {
      const plan = planSeed(now);
      const tickets = ticketsOf(plan, "a");
      const expected = firstEventFrom(plan, new Date(now.getTime() + DAY));

      expect(tickets).toHaveLength(2);
      expect(tickets.every((t) => t.status === "valid")).toBe(true);
      expect(
        tickets.every((t) => t.eventStableKey === expected.stableKey),
      ).toBe(true);

      const [first, second] = tickets
        .map((t) => seatOf(plan, t))
        .sort((x, y) => x.number - y.number);
      expect(second.section).toBe(first.section);
      expect(second.row).toBe(first.row);
      expect(second.block).toBe(first.block);
      expect(second.number).toBe(first.number + 1);
      expect(first.isWheelchair || second.isWheelchair).toBe(false);
    }
  });

  it("persona B has exactly one returned ticket, for the nearest event at least 7 days after now, and no valid ticket", () => {
    for (const now of [...FIXED_NOWS, ...YEAR_SWEEP.slice(0, 60)]) {
      const plan = planSeed(now);
      const tickets = ticketsOf(plan, "b");
      const expected = firstEventFrom(plan, new Date(now.getTime() + 7 * DAY));

      expect(tickets).toHaveLength(1);
      expect(tickets[0].status).toBe("returned");
      expect(tickets[0].eventStableKey).toBe(expected.stableKey);
      // B's seat has no valid ticket for that event.
      const taken = plan.tickets.filter(
        (t) =>
          t.status === "valid" &&
          t.eventStableKey === expected.stableKey &&
          seatId(t.seat) === seatId(tickets[0].seat),
      );
      expect(taken).toHaveLength(0);
    }
  });

  it("persona C and the operator have no tickets", () => {
    for (const now of FIXED_NOWS) {
      const plan = planSeed(now);
      expect(ticketsOf(plan, "c")).toHaveLength(0);
      expect(ticketsOf(plan, "operator")).toHaveLength(0);
    }
  });
});

describe("planSeed: determinism and stability (US-3a AC1, AC4, AC5, AC7)", () => {
  it("the same now gives a deep-equal plan", () => {
    for (const now of FIXED_NOWS) {
      expect(planSeed(new Date(now.getTime()))).toEqual(planSeed(now));
    }
  });

  it("does not depend on the system clock or Math.random", () => {
    const expected = planSeed(NOW_MIDWEEK);

    vi.useFakeTimers({ now: new Date("2031-06-01T08:00:00Z") });
    vi.spyOn(Math, "random").mockReturnValue(0.987654);

    expect(planSeed(NOW_MIDWEEK)).toEqual(expected);
  });

  for (const k of [1, 3, 7, 30]) {
    it(`plans from now and now + ${k} days agree on the events and filler tickets of their overlapping days`, () => {
      for (const now of [NOW_MIDWEEK, NOW_BEFORE_SPRING, NOW_BEFORE_AUTUMN]) {
        const later = new Date(now.getTime() + k * DAY);
        const early = planSeed(now);
        const late = planSeed(later);
        const lastEarlyDay = addDays(londonDay(now), HORIZON_DAYS - 1);

        const overlapEarly = early.events
          .filter((e) => e.startsAt > later)
          .sort(byKey);
        const overlapLate = late.events
          .filter((e) => londonDay(e.startsAt) <= lastEarlyDay)
          .sort(byKey);

        expect(overlapEarly.length).toBeGreaterThan(0);
        expect(overlapLate).toEqual(overlapEarly);

        const keys = new Set(overlapEarly.map((e) => e.stableKey));
        const filler = (plan: SeedPlan) =>
          plan.tickets
            .filter((t) => t.userKey === "filler" && keys.has(t.eventStableKey))
            .sort(ticketOrder);
        expect(filler(late)).toEqual(filler(early));
      }
    });
  }

  it("a later now moves persona A to the new nearest event, with no other tickets", () => {
    // Wednesday noon -> Friday's show; Saturday noon -> Sunday's show.
    const early = planSeed(NOW_MIDWEEK);
    const late = planSeed(new Date(NOW_MIDWEEK.getTime() + 3 * DAY));
    const earlyEvent = ticketsOf(early, "a")[0]?.eventStableKey;
    const lateTickets = ticketsOf(late, "a");

    expect(earlyEvent).toBeDefined();
    expect(lateTickets).toHaveLength(2);
    expect(lateTickets[0].eventStableKey).not.toBe(earlyEvent);
    expect(lateTickets[1].eventStableKey).toBe(lateTickets[0].eventStableKey);
  });
});

// US-15b AC2 (Decision log "US-15b details" (1), "US-15b plan decisions" (4)).
describe("planSeed: support ticket templates", () => {
  it("one open refund request of persona B, the same for any now, with no dates", () => {
    for (const now of FIXED_NOWS) {
      const { supportTickets } = planSeed(now);
      const james = supportTickets.filter(
        (t) => t.id === "5eed0000-0000-4000-8000-000000000001",
      );
      expect(james).toEqual([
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
          copyAgeHours: 24,
        },
      ]);
      const [{ subject, summaryEn, originalText }] = james;
      expect(`${subject} ${summaryEn} ${originalText}`).not.toMatch(/\d/);
    }
  });
});

// US-17a AC2 (Decision log "US-17 scope" (6); plan SP1, Q7): three samples
// owned by the filler user, copied on an operator sign-in only.
describe("planSeed: operator queue samples (US-17a)", () => {
  const SAMPLE_IDS = [
    "5eed0000-0000-4000-8000-000000000002",
    "5eed0000-0000-4000-8000-000000000003",
    "5eed0000-0000-4000-8000-000000000004",
  ];

  it("SP1: three filler templates, one per status, mixed categories, relative wording only", () => {
    for (const now of FIXED_NOWS) {
      const { supportTickets } = planSeed(now);
      expect(supportTickets.map((t) => t.id).sort()).toEqual([
        "5eed0000-0000-4000-8000-000000000001",
        ...SAMPLE_IDS,
      ]);
      const samples = SAMPLE_IDS.map((id) =>
        supportTickets.find((t) => t.id === id)!,
      );
      expect(samples.map((t) => t.userKey)).toEqual([
        "filler",
        "filler",
        "filler",
      ]);
      expect(samples.map((t) => t.status)).toEqual([
        "open",
        "in_progress",
        "resolved",
      ]);
      expect(samples.map((t) => t.category)).toEqual([
        "lost_property",
        "accessibility",
        "complaint",
      ]);
      expect(samples.map((t) => t.copyAgeHours)).toEqual([3, 30, 50]);
      expect(samples.map((t) => t.operatorKey)).toEqual([
        undefined,
        "operator",
        "operator",
      ]);
      expect(samples.map((t) => t.resolvedAgoHours)).toEqual([
        undefined,
        undefined,
        26,
      ]);
      expect(samples[2].subject).toBe(
        "Noise from the foyer during the second act",
      );
      for (const { subject, summaryEn, originalText } of samples) {
        expect(`${subject} ${summaryEn} ${originalText}`).not.toMatch(/\d/);
        expect(summaryEn).not.toBe("");
        expect(originalText).not.toBe("");
      }
    }
  });
});
