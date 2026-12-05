import { describe, expect, it } from "vitest";
import { priceLabel, rangeLabel, whenLabel } from "./labels";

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
