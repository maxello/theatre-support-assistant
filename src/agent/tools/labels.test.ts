import { describe, expect, it } from "vitest";
import {
  cardDayLabel,
  createdLabel,
  priceLabel,
  rangeLabel,
  timeLabel,
  whenLabel,
  zoneLabel,
} from "./labels";

// US-6a AC1 (Decision log "Dates in playbill answers"; plan D3): labels are
// worded in code, in London time, relative to the injected `now`. British
// Summer Time starts on Sunday 28 March 2027 at 01:00 UTC.

const FRIDAY_GMT = new Date("2027-03-26T10:00:00Z"); // Fri 26 Mar, 10:00 GMT
const SUMMER = new Date("2027-07-10T12:00:00Z"); // Sat 10 Jul, 13:00 BST
const DECEMBER = new Date("2027-12-20T12:00:00Z"); // Mon 20 Dec, 12:00 GMT

describe("whenLabel", () => {
  it("words today's show as Today", () => {
    expect(whenLabel(new Date("2027-03-26T19:45:00Z"), FRIDAY_GMT)).toBe(
      "Today, Friday 26 March, 19:45",
    );
  });

  it("words tomorrow's show as Tomorrow (GMT)", () => {
    expect(whenLabel(new Date("2027-03-27T19:30:00Z"), FRIDAY_GMT)).toBe(
      "Tomorrow, Saturday 27 March, 19:30",
    );
  });

  it("uses London summer time after the clocks change (BST)", () => {
    // 14:00 UTC on Sunday 28 March is 15:00 BST.
    expect(whenLabel(new Date("2027-03-28T14:00:00Z"), FRIDAY_GMT)).toBe(
      "Sunday 28 March, 15:00",
    );
  });

  it("uses the London calendar day near midnight", () => {
    // 23:30 UTC on Saturday 10 July is 00:30 on Sunday 11 July in London.
    expect(whenLabel(new Date("2027-07-10T23:30:00Z"), SUMMER)).toBe(
      "Tomorrow, Sunday 11 July, 00:30",
    );
  });

  it("adds the year only when it is not the current London year", () => {
    expect(whenLabel(new Date("2027-12-31T19:30:00Z"), DECEMBER)).toBe(
      "Friday 31 December, 19:30",
    );
    expect(whenLabel(new Date("2028-01-02T15:00:00Z"), DECEMBER)).toBe(
      "Sunday 2 January 2028, 15:00",
    );
  });
});

describe("rangeLabel", () => {
  it("words a two-day range, with Tomorrow on its first day", () => {
    expect(rangeLabel("2027-03-27", "2027-03-28", FRIDAY_GMT)).toBe(
      "Tomorrow, Saturday 27 March to Sunday 28 March",
    );
  });

  it("words a single day once", () => {
    expect(rangeLabel("2027-03-28", "2027-03-28", FRIDAY_GMT)).toBe(
      "Sunday 28 March",
    );
    expect(rangeLabel("2027-03-26", "2027-03-26", FRIDAY_GMT)).toBe(
      "Today, Friday 26 March",
    );
  });

  it("adds the year to a day in another year", () => {
    expect(rangeLabel("2027-12-31", "2028-01-02", DECEMBER)).toBe(
      "Friday 31 December to Sunday 2 January 2028",
    );
  });
});

// US-6b AC3 (plan L1-L3, decisions 4, 5): the event card's day word and
// time, with the same wording rules as the tool labels.
describe("cardDayLabel (L1, L2)", () => {
  it("L1: words today and tomorrow alone", () => {
    expect(cardDayLabel(new Date("2027-03-26T19:45:00Z"), FRIDAY_GMT)).toBe(
      "Today",
    );
    expect(cardDayLabel(new Date("2027-03-27T19:30:00Z"), FRIDAY_GMT)).toBe(
      "Tomorrow",
    );
  });

  it("L1: words a later day as weekday and date", () => {
    expect(cardDayLabel(new Date("2027-03-28T14:00:00Z"), FRIDAY_GMT)).toBe(
      "Sunday 28 March",
    );
  });

  it("L1: adds the year only when it is not the current London year", () => {
    expect(cardDayLabel(new Date("2027-12-31T19:30:00Z"), DECEMBER)).toBe(
      "Friday 31 December",
    );
    expect(cardDayLabel(new Date("2028-01-02T15:00:00Z"), DECEMBER)).toBe(
      "Sunday 2 January 2028",
    );
    // Tomorrow in the next year is still "Tomorrow".
    expect(
      cardDayLabel(
        new Date("2028-01-01T19:30:00Z"),
        new Date("2027-12-31T12:00:00Z"),
      ),
    ).toBe("Tomorrow");
  });

  it("L2: uses the London calendar day in summer time", () => {
    // now 23:30 UTC on 30 June is 00:30 on 1 July in London.
    const now = new Date("2027-06-30T23:30:00Z");
    expect(cardDayLabel(new Date("2027-07-01T18:30:00Z"), now)).toBe("Today");
    expect(cardDayLabel(new Date("2027-07-02T18:30:00Z"), now)).toBe(
      "Tomorrow",
    );
    // 23:30 UTC on 10 July is 00:30 on 11 July in London.
    expect(cardDayLabel(new Date("2027-07-10T23:30:00Z"), SUMMER)).toBe(
      "Tomorrow",
    );
  });

  it("L2: uses the London calendar day in winter time", () => {
    // now 23:30 UTC on 26 March (GMT) is still 26 March in London.
    const now = new Date("2027-03-26T23:30:00Z");
    expect(cardDayLabel(new Date("2027-03-27T00:30:00Z"), now)).toBe(
      "Tomorrow",
    );
  });
});

describe("timeLabel (L3)", () => {
  it("L3: is London time, 24-hour, across the clock changes", () => {
    // 19:30 GMT before the March change, 19:30 BST after it.
    expect(timeLabel(new Date("2027-03-27T19:30:00Z"))).toBe("19:30");
    expect(timeLabel(new Date("2027-03-29T18:30:00Z"))).toBe("19:30");
    // 19:30 BST before the October change (31 Oct 2027), 19:30 GMT after.
    expect(timeLabel(new Date("2027-10-30T18:30:00Z"))).toBe("19:30");
    expect(timeLabel(new Date("2027-11-01T19:30:00Z"))).toBe("19:30");
  });

  it("L3: pads hours and minutes", () => {
    expect(timeLabel(new Date("2027-01-13T00:05:00Z"))).toBe("00:05");
    expect(timeLabel(new Date("2027-01-13T14:00:00Z"))).toBe("14:00");
  });
});

describe("priceLabel", () => {
  it.each([
    [2200, "£22"],
    [2250, "£22.50"],
    [4505, "£45.05"],
    [0, "£0"],
  ])("formats %i pence as %s", (pence, label) => {
    expect(priceLabel(pence)).toBe(label);
  });
});

// US-8a (plan D2): the seed's price zone words, moved from the ticket card
// so get_seat_info can use them; an unknown key is null (the card keeps its
// own "Price" fallback).
describe("zoneLabel", () => {
  it.each([
    ["stalls-front", "Front stalls"],
    ["stalls-rear", "Rear stalls"],
    ["studio-front", "Front studio"],
    ["studio-rear", "Rear studio"],
    ["balcony", "Balcony"],
  ])("words %s as %s", (key, label) => {
    expect(zoneLabel(key)).toBe(label);
  });

  it("gives null for an unknown key", () => {
    expect(zoneLabel("foreign")).toBeNull();
    expect(zoneLabel("")).toBeNull();
  });
});

// US-15b AC5: when a support ticket was logged, by London day. British
// Summer Time ends on Sunday 31 October 2027 at 01:00 UTC.
describe("createdLabel", () => {
  const label = (createdAt: string, now: string) =>
    createdLabel(new Date(createdAt), new Date(now));

  it("CL1: Today, Yesterday, then the date, with no clock time", () => {
    const now = "2027-02-10T12:00:00Z"; // Wednesday
    expect(label("2027-02-10T08:00:00Z", now)).toBe("Today");
    expect(label("2027-02-09T12:00:00Z", now)).toBe("Yesterday");
    expect(label("2027-02-08T12:00:00Z", now)).toBe("Monday 8 February");
  });

  it("CL2: the year only when it is not the current London year", () => {
    expect(label("2026-12-30T12:00:00Z", "2027-01-01T12:00:00Z")).toBe(
      "Wednesday 30 December 2026",
    );
    expect(label("2026-12-31T12:00:00Z", "2027-01-01T12:00:00Z")).toBe(
      "Yesterday",
    );
  });

  it("CL3: turns at London midnight in winter (GMT)", () => {
    const created = "2027-02-09T23:59:00Z";
    expect(label(created, "2027-02-09T23:59:59Z")).toBe("Today");
    expect(label(created, "2027-02-10T00:00:00Z")).toBe("Yesterday");
    expect(label(created, "2027-02-11T00:00:00Z")).toBe("Tuesday 9 February");
  });

  it("CL4: turns at London midnight, not UTC midnight, in summer (BST)", () => {
    const created = "2027-07-10T22:30:00Z"; // Sat 23:30 BST
    expect(label(created, "2027-07-10T22:59:00Z")).toBe("Today");
    expect(label(created, "2027-07-10T23:00:00Z")).toBe("Yesterday");
    // Sun 00:30 BST, still Saturday in UTC.
    expect(label("2027-07-10T23:30:00Z", "2027-07-11T12:00:00Z")).toBe("Today");
  });

  it("CL5: counts calendar days across both clock changes", () => {
    // Spring, the 23-hour Sunday 28 March: Sat 23:30 GMT, Mon 00:15 BST.
    expect(label("2027-03-27T23:30:00Z", "2027-03-28T22:30:00Z")).toBe(
      "Yesterday",
    );
    expect(label("2027-03-27T23:30:00Z", "2027-03-28T23:15:00Z")).toBe(
      "Saturday 27 March",
    );
    // Autumn, the 25-hour Sunday 31 October: Sun 00:15 BST, Sun 23:45 GMT.
    expect(label("2027-10-30T23:15:00Z", "2027-10-31T23:45:00Z")).toBe("Today");
    expect(label("2027-10-30T22:45:00Z", "2027-10-31T23:45:00Z")).toBe(
      "Yesterday",
    );
  });
});
