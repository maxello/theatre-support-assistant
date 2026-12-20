import { describe, expect, it } from "vitest";
import {
  buildPersonaStub,
  monogramInitials,
  personaWhenLabel,
  type PersonaTicket,
} from "./personas";

// US-21b (DESIGN.md §5.12 "Data rules"; SPEC §3.3; Decision log "Persona
// card dates", "Login screen details", "Returned tickets in descriptions"):
// the persona stub is structured data computed in code from event tickets,
// relative to an injected `now`, in London time.

const NOW = new Date("2027-01-13T12:00:00Z"); // Wednesday 13 January, GMT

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

// Sat 16 Jan 19:30 London (GMT, so 19:30Z): three days after NOW.
const SAT = new Date("2027-01-16T19:30:00Z");
const SAT_WHEN = "This Saturday, 19:30";
// Fri 22 Jan 19:30 London: nine days after NOW.
const FRI = new Date("2027-01-22T19:30:00Z");
const FRI_WHEN = "Friday 22 January, 19:30";

const hamlet = (overrides: Partial<PersonaTicket> = {}) =>
  ticket({
    eventStartsAt: FRI,
    eventTitle: "Hamlet",
    hallName: "Main Hall",
    ...overrides,
  });

const SEAGULL_SHOW = {
  title: "The Seagull",
  hallName: "Studio",
  when: SAT_WHEN,
};
const HAMLET_SHOW = { title: "Hamlet", hallName: "Main Hall", when: FRI_WHEN };

const NONE = { count: 0, countLabel: "tickets", show: null, extraLines: [] };

describe("buildPersonaStub: valid tickets", () => {
  it("counts two valid tickets for one show and names it", () => {
    const tickets = [
      ticket({ eventStartsAt: SAT }),
      ticket({ eventStartsAt: SAT }),
    ];
    expect(buildPersonaStub(tickets, NOW)).toEqual({
      count: 2,
      countLabel: "tickets",
      show: SEAGULL_SHOW,
      extraLines: [],
    });
  });

  it("uses the singular for one ticket", () => {
    expect(buildPersonaStub([hamlet()], NOW)).toEqual({
      count: 1,
      countLabel: "ticket",
      show: HAMLET_SHOW,
      extraLines: [],
    });
  });

  it("says 'next show' when the tickets cover more than one show", () => {
    const tickets = [hamlet(), ticket({ eventStartsAt: SAT }), hamlet()];
    expect(buildPersonaStub(tickets, NOW)).toEqual({
      count: 3,
      countLabel: "tickets · next show",
      show: SEAGULL_SHOW,
      extraLines: [],
    });
  });

  it("does not count returned tickets as valid", () => {
    const tickets = [
      ticket({ eventStartsAt: SAT }),
      ticket({ eventStartsAt: SAT, status: "returned" }),
    ];
    const stub = buildPersonaStub(tickets, NOW);
    expect(stub.count).toBe(1);
    expect(stub.countLabel).toBe("ticket");
  });
});

describe("buildPersonaStub: returned tickets as well", () => {
  it("adds 'Also 1 returned ticket' under the valid show", () => {
    const tickets = [
      ticket({ eventStartsAt: SAT }),
      ticket({ eventStartsAt: SAT }),
      hamlet({ status: "returned" }),
    ];
    expect(buildPersonaStub(tickets, NOW)).toEqual({
      count: 2,
      countLabel: "tickets",
      show: SEAGULL_SHOW,
      extraLines: ["Also 1 returned ticket"],
    });
  });

  it("uses the plural for several returned tickets", () => {
    const tickets = [
      hamlet(),
      ticket({ eventStartsAt: SAT, status: "returned" }),
      ticket({ eventStartsAt: SAT, status: "returned" }),
    ];
    expect(buildPersonaStub(tickets, NOW)).toEqual({
      count: 1,
      countLabel: "ticket",
      show: HAMLET_SHOW,
      extraLines: ["Also 2 returned tickets"],
    });
  });
});

describe("buildPersonaStub: only returned tickets", () => {
  it("shows one returned ticket and its show, with no extra line", () => {
    expect(buildPersonaStub([hamlet({ status: "returned" })], NOW)).toEqual({
      count: 1,
      countLabel: "returned ticket",
      show: HAMLET_SHOW,
      extraLines: [],
    });
  });

  it("uses the plural for several returned tickets for one show", () => {
    const tickets = [
      hamlet({ status: "returned" }),
      hamlet({ status: "returned" }),
    ];
    expect(buildPersonaStub(tickets, NOW)).toEqual({
      count: 2,
      countLabel: "returned tickets",
      show: HAMLET_SHOW,
      extraLines: [],
    });
  });

  it("says 'next show' when returned tickets cover more than one show", () => {
    const tickets = [
      hamlet({ status: "returned" }),
      ticket({ eventStartsAt: SAT, status: "returned" }),
    ];
    expect(buildPersonaStub(tickets, NOW)).toEqual({
      count: 2,
      countLabel: "returned tickets · next show",
      show: SEAGULL_SHOW,
      extraLines: [],
    });
  });
});

describe("buildPersonaStub: no upcoming tickets", () => {
  it("gives 0 tickets and no show when there are no tickets", () => {
    expect(buildPersonaStub([], NOW)).toEqual(NONE);
  });

  it("ignores valid and returned tickets for shows that have started", () => {
    const tickets = [
      ticket({ eventStartsAt: new Date("2027-01-12T19:30:00Z") }),
      ticket({ eventStartsAt: NOW }),
      ticket({
        eventStartsAt: new Date("2027-01-12T19:30:00Z"),
        status: "returned",
      }),
    ];
    expect(buildPersonaStub(tickets, NOW)).toEqual(NONE);
  });

  it("ignores cancelled shows, valid and returned", () => {
    const tickets = [
      ticket({ eventStartsAt: SAT, eventStatus: "cancelled" }),
      ticket({
        eventStartsAt: SAT,
        eventStatus: "cancelled",
        status: "returned",
      }),
      hamlet(),
    ];
    expect(buildPersonaStub(tickets, NOW)).toEqual({
      count: 1,
      countLabel: "ticket",
      show: HAMLET_SHOW,
      extraLines: [],
    });
  });

  it("ignores a cancelled show when only returned tickets remain", () => {
    const tickets = [
      ticket({
        eventStartsAt: SAT,
        eventStatus: "cancelled",
        status: "returned",
      }),
    ];
    expect(buildPersonaStub(tickets, NOW)).toEqual(NONE);
  });
});

describe("personaWhenLabel", () => {
  it("says Today for a show later on now's London day", () => {
    expect(personaWhenLabel(new Date("2027-01-13T19:30:00Z"), NOW)).toBe(
      "Today, 19:30",
    );
  });

  it("says Tomorrow for the next London day", () => {
    expect(personaWhenLabel(new Date("2027-01-14T19:30:00Z"), NOW)).toBe(
      "Tomorrow, 19:30",
    );
  });

  it("says 'This <Weekday>' two days ahead", () => {
    expect(personaWhenLabel(new Date("2027-01-15T15:00:00Z"), NOW)).toBe(
      "This Friday, 15:00",
    );
  });

  it("says 'This <Weekday>' six days ahead", () => {
    expect(personaWhenLabel(new Date("2027-01-19T19:30:00Z"), NOW)).toBe(
      "This Tuesday, 19:30",
    );
  });

  it("gives the full day seven days ahead", () => {
    expect(personaWhenLabel(new Date("2027-01-20T19:30:00Z"), NOW)).toBe(
      "Wednesday 20 January, 19:30",
    );
  });

  it("adds the year when it is not now's year", () => {
    const december = new Date("2027-12-29T12:00:00Z"); // Wednesday
    expect(personaWhenLabel(new Date("2028-01-08T19:30:00Z"), december)).toBe(
      "Saturday 8 January 2028, 19:30",
    );
  });

  it("uses now's London day near midnight (BST), not the UTC day", () => {
    // 23:30 BST on Thursday 1 July; the show is at 00:30 BST on Friday,
    // the same UTC day as now.
    const lateNow = new Date("2027-07-01T22:30:00Z");
    expect(personaWhenLabel(new Date("2027-07-01T23:30:00Z"), lateNow)).toBe(
      "Tomorrow, 00:30",
    );
  });

  it("uses the show's London day near midnight (BST), not the UTC day", () => {
    // Noon BST on Thursday 1 July; 23:15Z is 00:15 BST on Friday.
    const noon = new Date("2027-07-01T11:00:00Z");
    expect(personaWhenLabel(new Date("2027-07-01T23:15:00Z"), noon)).toBe(
      "Tomorrow, 00:15",
    );
  });

  it("counts London days across the March clock change", () => {
    // Friday 26 March (GMT); Sunday 28 March 19:30 BST is 18:30Z.
    const friday = new Date("2027-03-26T12:00:00Z");
    expect(personaWhenLabel(new Date("2027-03-28T18:30:00Z"), friday)).toBe(
      "This Sunday, 19:30",
    );
  });

  it("counts London days across the October clock change", () => {
    // Friday 29 October, noon BST; Monday 1 November 19:30 GMT.
    const friday = new Date("2027-10-29T11:00:00Z");
    expect(personaWhenLabel(new Date("2027-11-01T19:30:00Z"), friday)).toBe(
      "This Monday, 19:30",
    );
  });
});

describe("monogramInitials", () => {
  it("takes the first letters of the first and last word", () => {
    expect(monogramInitials("Emma Carter")).toBe("EC");
    expect(monogramInitials("Sam Reed")).toBe("SR");
  });

  it("skips middle words", () => {
    expect(monogramInitials("Mary Ann Evans")).toBe("ME");
  });

  it("ignores extra spaces", () => {
    expect(monogramInitials("  James   Whitaker ")).toBe("JW");
  });

  it("gives one letter for a one-word name", () => {
    expect(monogramInitials("Olivia")).toBe("O");
  });

  it("upper-cases the letters", () => {
    expect(monogramInitials("olivia bennett")).toBe("OB");
  });
});

// US-15b AC7 (DESIGN.md §5.12 "Data rules").
describe("buildPersonaStub: open support tickets", () => {
  const ONE = "Also 1 open support ticket";

  it("adds one line for 1 and the plural for several", () => {
    expect(buildPersonaStub([hamlet()], NOW, 1).extraLines).toEqual([ONE]);
    expect(buildPersonaStub([hamlet()], NOW, 3).extraLines).toEqual([
      "Also 3 open support tickets",
    ]);
  });

  it("adds no line for 0 or when the number is not given", () => {
    expect(buildPersonaStub([hamlet()], NOW, 0).extraLines).toEqual([]);
    expect(buildPersonaStub([hamlet()], NOW).extraLines).toEqual([]);
  });

  it("comes after the returned-tickets line", () => {
    const tickets = [hamlet(), hamlet({ status: "returned" })];
    expect(buildPersonaStub(tickets, NOW, 2).extraLines).toEqual([
      "Also 1 returned ticket",
      "Also 2 open support tickets",
    ]);
  });

  it("shows under only returned tickets and changes nothing else", () => {
    const tickets = [hamlet({ status: "returned" })];
    expect(buildPersonaStub(tickets, NOW, 1)).toEqual({
      ...buildPersonaStub(tickets, NOW),
      extraLines: [ONE],
    });
  });

  it("shows with no upcoming shows", () => {
    expect(buildPersonaStub([], NOW, 1)).toEqual({
      ...NONE,
      extraLines: [ONE],
    });
  });
});
