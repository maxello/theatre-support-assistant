import { describe, expect, it } from "vitest";
import type { TicketCardData } from "@/agent/events";
import { priceZoneLabel, ticketCardView } from "./ticket-card-view";

// US-7b AC1-AC5 (plan V1-V5; DESIGN.md §5.7, §10; Decision log "US-7b
// details"): the ticket card's words, formatted at render time from the
// stored snapshot, relative to `now`, in London time.

const NOW = new Date("2027-03-26T10:00:00Z"); // Fri 26 Mar, 10:00 GMT

const RETURNED_NOTE = "This ticket has been returned and is no longer valid.";
const CANCELLED_NOTE = "This performance has been cancelled.";

type Patch = {
  status?: TicketCardData["status"];
  startsAt?: string;
  eventStatus?: TicketCardData["event"]["status"];
  priceZone?: string;
  pricePence?: number;
};

const ticket = (patch: Patch = {}): TicketCardData => ({
  ticketId: "0193a0b2-0000-7000-8000-0000000000a1",
  status: patch.status ?? "valid",
  event: {
    id: "0193a0b2-0000-7000-8000-0000000000e1",
    title: "Salt and Iron",
    startsAt: patch.startsAt ?? "2027-03-27T19:30:00.000Z", // Sat 19:30 GMT
    genre: "drama",
    status: patch.eventStatus ?? "scheduled",
  },
  hall: { key: "large", name: "Main Hall" },
  seat: {
    section: "stalls",
    row: 7,
    number: 13,
    priceZone: patch.priceZone ?? "stalls-rear",
    pricePence: patch.pricePence ?? 3500,
  },
  holderName: "Emma Carter",
});

describe("ticketCardView", () => {
  it("V1: words the day Today, Tomorrow or by date, and the London time", () => {
    const today = ticketCardView(
      ticket({ startsAt: "2027-03-26T19:30:00.000Z" }),
      NOW,
    );
    expect(today.day).toBe("Today");
    expect(today.time).toBe("19:30");

    const tomorrow = ticketCardView(ticket(), NOW);
    expect(tomorrow.day).toBe("Tomorrow");
    expect(tomorrow.time).toBe("19:30");

    // Saturday 3 April is in British Summer Time: 18:30Z is 19:30 in London.
    const later = ticketCardView(
      ticket({ startsAt: "2027-04-03T18:30:00.000Z" }),
      NOW,
    );
    expect(later.day).toBe("Saturday 3 April");
    expect(later.time).toBe("19:30");
  });

  it("V2: words the price from the pence", () => {
    expect(ticketCardView(ticket({ pricePence: 3500 }), NOW).price).toBe("£35");
    expect(ticketCardView(ticket({ pricePence: 2250 }), NOW).price).toBe(
      "£22.50",
    );
  });

  it("V3: maps the seed price zone keys to their words; any other key is Price", () => {
    expect(priceZoneLabel("stalls-front")).toBe("Front stalls");
    expect(priceZoneLabel("stalls-rear")).toBe("Rear stalls");
    expect(priceZoneLabel("studio-front")).toBe("Front studio");
    expect(priceZoneLabel("studio-rear")).toBe("Rear studio");
    expect(priceZoneLabel("balcony")).toBe("Balcony");
    expect(priceZoneLabel("foreign")).toBe("Price");
    expect(priceZoneLabel("constructor")).toBe("Price");
    expect(ticketCardView(ticket({ priceZone: "balcony" }), NOW).zone).toBe(
      "Balcony",
    );
    expect(ticketCardView(ticket({ priceZone: "foreign" }), NOW).zone).toBe(
      "Price",
    );
  });

  it("V4: the status word and the hall label (hall name only)", () => {
    const valid = ticketCardView(ticket(), NOW);
    expect(valid.status).toBe("Valid");
    expect(valid.hall).toBe("Main Hall");
    expect(ticketCardView(ticket({ status: "returned" }), NOW).status).toBe(
      "Returned",
    );
  });

  it("V5: a valid ticket for a scheduled performance has no notes and nothing struck", () => {
    const view = ticketCardView(ticket(), NOW);
    expect(view.notes).toEqual([]);
    expect(view.strikeTime).toBe(false);
    expect(view.strikeStub).toBe(false);
  });

  it("V5: a returned ticket has the returned note; time and stub are struck", () => {
    const view = ticketCardView(ticket({ status: "returned" }), NOW);
    expect(view.notes).toEqual([RETURNED_NOTE]);
    expect(view.strikeTime).toBe(true);
    expect(view.strikeStub).toBe(true);
  });

  it("V5: a cancelled performance keeps Valid, adds its note and strikes the time only", () => {
    const view = ticketCardView(ticket({ eventStatus: "cancelled" }), NOW);
    expect(view.status).toBe("Valid");
    expect(view.notes).toEqual([CANCELLED_NOTE]);
    expect(view.strikeTime).toBe(true);
    expect(view.strikeStub).toBe(false);
  });

  it("V5: returned and cancelled give both notes, returned first", () => {
    const view = ticketCardView(
      ticket({ status: "returned", eventStatus: "cancelled" }),
      NOW,
    );
    expect(view.status).toBe("Returned");
    expect(view.notes).toEqual([RETURNED_NOTE, CANCELLED_NOTE]);
    expect(view.strikeTime).toBe(true);
    expect(view.strikeStub).toBe(true);
  });
});
