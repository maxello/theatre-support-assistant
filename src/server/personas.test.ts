import { describe, expect, it } from "vitest";
import { buildPersonaDescription, type PersonaTicket } from "./personas";

// US-1, SPEC §3.3: persona descriptions computed in code from event tickets
// (valid upcoming count, nearest show, hall, London date/time) plus returned
// upcoming tickets (Decision log 2026-12-03). Pure, with an injected `now`.

const NOW = new Date("2027-01-13T12:00:00Z"); // Wednesday, GMT

function ticket(
  overrides: Partial<PersonaTicket> & Pick<PersonaTicket, "eventStartsAt">,
): PersonaTicket {
  return {
    status: "valid",
    eventTitle: "The Seagull",
    eventStatus: "scheduled",
    hallName: "Studio",
    ...overrides,
  };
}

// Sat 16 Jan 19:30 London (GMT, so 19:30Z).
const SAT = new Date("2027-01-16T19:30:00Z");
// Fri 22 Jan 19:30 London.
const FRI = new Date("2027-01-22T19:30:00Z");

describe("buildPersonaDescription", () => {
  it("describes two valid tickets for the nearest show", () => {
    const tickets = [
      ticket({ eventStartsAt: SAT }),
      ticket({ eventStartsAt: SAT }),
    ];
    expect(buildPersonaDescription(tickets, NOW)).toBe(
      "2 tickets for The Seagull · Studio · Sat 16 Jan, 19:30",
    );
  });

  it("uses the singular for one ticket", () => {
    expect(
      buildPersonaDescription(
        [
          ticket({
            eventStartsAt: FRI,
            eventTitle: "Hamlet",
            hallName: "Main Hall",
          }),
        ],
        NOW,
      ),
    ).toBe("1 ticket for Hamlet · Main Hall · Fri 22 Jan, 19:30");
  });

  it("says so when there are no tickets", () => {
    expect(buildPersonaDescription([], NOW)).toBe("No upcoming tickets");
  });

  it("ignores tickets for shows that have started", () => {
    const tickets = [
      ticket({ eventStartsAt: new Date("2027-01-12T19:30:00Z") }),
      ticket({ eventStartsAt: NOW }),
    ];
    expect(buildPersonaDescription(tickets, NOW)).toBe("No upcoming tickets");
  });

  it("ignores cancelled events", () => {
    const tickets = [
      ticket({ eventStartsAt: SAT, eventStatus: "cancelled" }),
      ticket({ eventStartsAt: FRI, eventTitle: "Hamlet" }),
    ];
    expect(buildPersonaDescription(tickets, NOW)).toBe(
      "1 ticket for Hamlet · Studio · Fri 22 Jan, 19:30",
    );
  });

  it("counts all valid upcoming tickets and names the nearest show", () => {
    const tickets = [
      ticket({
        eventStartsAt: FRI,
        eventTitle: "Hamlet",
        hallName: "Main Hall",
      }),
      ticket({ eventStartsAt: SAT }),
      ticket({
        eventStartsAt: FRI,
        eventTitle: "Hamlet",
        hallName: "Main Hall",
      }),
    ];
    expect(buildPersonaDescription(tickets, NOW)).toBe(
      "3 tickets, next: The Seagull · Studio · Sat 16 Jan, 19:30",
    );
  });

  it("does not count returned tickets as valid", () => {
    const tickets = [
      ticket({ eventStartsAt: SAT }),
      ticket({ eventStartsAt: SAT, status: "returned" }),
    ];
    expect(buildPersonaDescription(tickets, NOW)).toMatch(
      /^1 ticket for The Seagull/,
    );
  });

  it("lists returned upcoming tickets when there are no valid ones", () => {
    const tickets = [
      ticket({
        eventStartsAt: FRI,
        eventTitle: "Hamlet",
        hallName: "Main Hall",
        status: "returned",
      }),
    ];
    expect(buildPersonaDescription(tickets, NOW)).toBe(
      "No valid tickets; 1 returned ticket for Hamlet · Main Hall · Fri 22 Jan, 19:30",
    );
  });

  it("lists valid and returned tickets together", () => {
    const tickets = [
      ticket({ eventStartsAt: SAT }),
      ticket({ eventStartsAt: SAT }),
      ticket({
        eventStartsAt: FRI,
        eventTitle: "Hamlet",
        hallName: "Main Hall",
        status: "returned",
      }),
    ];
    expect(buildPersonaDescription(tickets, NOW)).toBe(
      "2 tickets for The Seagull · Studio · Sat 16 Jan, 19:30; 1 returned ticket for Hamlet · Main Hall · Fri 22 Jan, 19:30",
    );
  });

  it("ignores returned tickets for shows that have started", () => {
    const tickets = [
      ticket({
        eventStartsAt: new Date("2027-01-12T19:30:00Z"),
        status: "returned",
      }),
    ];
    expect(buildPersonaDescription(tickets, NOW)).toBe("No upcoming tickets");
  });

  it("shows London local time in summer (BST)", () => {
    const summerNow = new Date("2027-07-01T12:00:00Z");
    // 18:30Z is 19:30 BST.
    const tickets = [
      ticket({ eventStartsAt: new Date("2027-07-10T18:30:00Z") }),
    ];
    expect(buildPersonaDescription(tickets, summerNow)).toBe(
      "1 ticket for The Seagull · Studio · Sat 10 Jul, 19:30",
    );
  });
});
