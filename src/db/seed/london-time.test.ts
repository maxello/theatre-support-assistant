import { describe, expect, it } from "vitest";
import { addDays, londonDay, londonInstant, weekday } from "./london-time";

// US-3a part 2 (SPEC §3.5, Decision log "Seed date arithmetic"). Fixed
// instants around the 2027 UK clock changes are test inputs only: BST starts
// Sunday 28 March 2027 at 01:00 UTC and ends Sunday 31 October 2027 at
// 01:00 UTC. The dev machine's own time zone is neither UTC nor London, so
// these tests also show the helper does not depend on the host zone.

const utc = (iso: string) => new Date(iso);

describe("londonDay", () => {
  it("returns the London calendar day of an instant", () => {
    // GMT: London is UTC.
    expect(londonDay(utc("2027-03-27T23:30:00Z"))).toBe("2027-03-27");
    // BST: 23:30 UTC is 00:30 the next day in London.
    expect(londonDay(utc("2027-06-30T23:30:00Z"))).toBe("2027-07-01");
    // Still BST on the evening before the autumn change.
    expect(londonDay(utc("2027-10-30T23:30:00Z"))).toBe("2027-10-31");
    // Year boundary in GMT.
    expect(londonDay(utc("2027-12-31T23:59:00Z"))).toBe("2027-12-31");
    expect(londonDay(utc("2028-01-01T00:00:00Z"))).toBe("2028-01-01");
  });
});

describe("londonInstant", () => {
  it("converts local show times on both sides of the spring change", () => {
    expect(londonInstant("2027-03-27", "19:30")).toEqual(
      utc("2027-03-27T19:30:00Z"),
    );
    expect(londonInstant("2027-03-28", "19:30")).toEqual(
      utc("2027-03-28T18:30:00Z"),
    );
    expect(londonInstant("2027-03-28", "15:00")).toEqual(
      utc("2027-03-28T14:00:00Z"),
    );
  });

  it("converts local show times on both sides of the autumn change", () => {
    expect(londonInstant("2027-10-30", "19:30")).toEqual(
      utc("2027-10-30T18:30:00Z"),
    );
    expect(londonInstant("2027-10-31", "19:30")).toEqual(
      utc("2027-10-31T19:30:00Z"),
    );
    expect(londonInstant("2027-10-31", "15:00")).toEqual(
      utc("2027-10-31T15:00:00Z"),
    );
  });

  it("handles a local time that falls on the previous UTC day", () => {
    expect(londonInstant("2027-07-01", "00:30")).toEqual(
      utc("2027-06-30T23:30:00Z"),
    );
  });

  it("spring gap: times just before and after it convert; a time inside it throws", () => {
    expect(londonInstant("2027-03-28", "00:59")).toEqual(
      utc("2027-03-28T00:59:00Z"),
    );
    expect(londonInstant("2027-03-28", "02:00")).toEqual(
      utc("2027-03-28T01:00:00Z"),
    );
    expect(() => londonInstant("2027-03-28", "01:30")).toThrow(
      /does not exist/,
    );
  });

  it("autumn overlap: an ambiguous time gives the first occurrence (BST)", () => {
    expect(londonInstant("2027-10-31", "01:30")).toEqual(
      utc("2027-10-31T00:30:00Z"),
    );
    expect(londonInstant("2027-10-31", "02:00")).toEqual(
      utc("2027-10-31T02:00:00Z"),
    );
  });

  it("round-trips with londonDay", () => {
    for (const day of [
      "2027-01-15",
      "2027-03-28",
      "2027-07-01",
      "2027-10-31",
    ]) {
      expect(londonDay(londonInstant(day, "19:30"))).toBe(day);
      expect(londonDay(londonInstant(day, "00:30"))).toBe(day);
    }
  });
});

describe("addDays", () => {
  it("adds and subtracts calendar days across month, year and DST boundaries", () => {
    expect(addDays("2027-01-31", 1)).toBe("2027-02-01");
    expect(addDays("2027-12-31", 1)).toBe("2028-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2027-03-27", 1)).toBe("2027-03-28");
    expect(addDays("2027-03-27", 2)).toBe("2027-03-29");
    expect(addDays("2027-10-30", 2)).toBe("2027-11-01");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
    expect(addDays("2027-03-28", 0)).toBe("2027-03-28");
    expect(addDays("2027-01-01", 62)).toBe("2027-03-04");
  });
});

describe("weekday", () => {
  it("returns the ISO weekday (Monday = 1 … Sunday = 7)", () => {
    expect(weekday("2027-03-22")).toBe(1);
    expect(weekday("2027-03-24")).toBe(3);
    expect(weekday("2027-03-27")).toBe(6);
    expect(weekday("2027-03-28")).toBe(7);
    expect(weekday("2027-10-31")).toBe(7);
    expect(weekday("2028-02-29")).toBe(2);
  });
});
