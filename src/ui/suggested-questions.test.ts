import { describe, expect, it } from "vitest";
import { SUGGESTED_QUESTIONS } from "./suggested-questions";

// US-1, SPEC §3.2: 3-4 fixed questions with relative wording only (no
// concrete dates), one of them a complaint that leads to a handoff.

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
  "jan",
  "feb",
  "mar",
  "apr",
  "jun",
  "jul",
  "aug",
  "sep",
  "sept",
  "oct",
  "nov",
  "dec",
];
const WEEKDAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "mon",
  "tue",
  "tues",
  "wed",
  "thu",
  "thur",
  "thurs",
  "fri",
  "sat",
  "sun",
];

const words = (text: string) => text.toLowerCase().match(/[a-z]+/g) ?? [];

describe("SUGGESTED_QUESTIONS", () => {
  it("has 3 or 4 distinct questions", () => {
    expect(SUGGESTED_QUESTIONS.length).toBeGreaterThanOrEqual(3);
    expect(SUGGESTED_QUESTIONS.length).toBeLessThanOrEqual(4);
    expect(new Set(SUGGESTED_QUESTIONS).size).toBe(SUGGESTED_QUESTIONS.length);
  });

  it("contains no digits", () => {
    expect(SUGGESTED_QUESTIONS.length).toBeGreaterThan(0);
    for (const question of SUGGESTED_QUESTIONS) {
      expect(question).not.toMatch(/\d/);
    }
  });

  it("contains no month names", () => {
    expect(SUGGESTED_QUESTIONS.length).toBeGreaterThan(0);
    for (const question of SUGGESTED_QUESTIONS) {
      expect(words(question).filter((w) => MONTHS.includes(w))).toEqual([]);
    }
  });

  it("contains no weekday names", () => {
    expect(SUGGESTED_QUESTIONS.length).toBeGreaterThan(0);
    for (const question of SUGGESTED_QUESTIONS) {
      expect(words(question).filter((w) => WEEKDAYS.includes(w))).toEqual([]);
    }
  });

  it("has exactly one complaint, about yesterday's show", () => {
    const complaints = SUGGESTED_QUESTIONS.filter((q) => /complain/i.test(q));
    expect(complaints).toHaveLength(1);
    expect(complaints[0]).toMatch(/yesterday/i);
  });
});
