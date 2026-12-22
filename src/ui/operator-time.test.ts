import { describe, expect, it } from "vitest";
import { londonClock, londonClockSeconds, relativeTime } from "./operator-time";

// US-17b AC5 (Decision log "US-17b details" (5), "US-17b plan answers"
// (4), (5)). An injected `now`; instants are offsets from it. Summer `now`
// is in BST (UTC+1), winter `now` in GMT.

const SUMMER_NOW = "2026-07-15T10:00:00.000Z"; // 11:00 in London
const WINTER_NOW = "2026-01-15T10:00:00.000Z"; // 10:00 in London

const before = (now: string, ms: number) =>
  new Date(new Date(now).getTime() - ms).toISOString();
const S = 1000;
const MIN = 60 * S;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("relativeTime", () => {
  it("is 'just now' under one minute, and for an instant after now", () => {
    expect(relativeTime(SUMMER_NOW, SUMMER_NOW)).toBe("just now");
    expect(relativeTime(before(SUMMER_NOW, 59 * S), SUMMER_NOW)).toBe(
      "just now",
    );
    expect(relativeTime(before(SUMMER_NOW, -5 * MIN), SUMMER_NOW)).toBe(
      "just now",
    );
  });

  it("counts whole minutes, singular and plural, within the hour", () => {
    expect(relativeTime(before(SUMMER_NOW, MIN), SUMMER_NOW)).toBe(
      "1 minute ago",
    );
    expect(relativeTime(before(SUMMER_NOW, 119 * S), SUMMER_NOW)).toBe(
      "1 minute ago",
    );
    expect(relativeTime(before(SUMMER_NOW, 2 * MIN), SUMMER_NOW)).toBe(
      "2 minutes ago",
    );
    expect(
      relativeTime(before(SUMMER_NOW, 59 * MIN + 59 * S), SUMMER_NOW),
    ).toBe("59 minutes ago");
  });

  it("counts whole hours within the same London day", () => {
    expect(relativeTime(before(SUMMER_NOW, HOUR), SUMMER_NOW)).toBe(
      "1 hour ago",
    );
    expect(relativeTime(before(SUMMER_NOW, 2 * HOUR), SUMMER_NOW)).toBe(
      "2 hours ago",
    );
    // 00:30 BST on the same London day (23:30 UTC the day before).
    expect(relativeTime("2026-07-14T23:30:00.000Z", SUMMER_NOW)).toBe(
      "10 hours ago",
    );
    // 00:30 GMT on the same London day.
    expect(relativeTime("2026-01-15T00:30:00.000Z", WINTER_NOW)).toBe(
      "9 hours ago",
    );
  });

  it("is 'yesterday' for the previous London day, in BST and in GMT", () => {
    // 23:30 BST on the 14th.
    expect(relativeTime("2026-07-14T22:30:00.000Z", SUMMER_NOW)).toBe(
      "yesterday",
    );
    // 23:30 GMT on the 14th.
    expect(relativeTime("2026-01-14T23:30:00.000Z", WINTER_NOW)).toBe(
      "yesterday",
    );
    // Under one hour it is always minutes, even across a London midnight
    // (red test review 4).
    expect(
      relativeTime("2026-01-14T23:50:00.000Z", "2026-01-15T00:30:00.000Z"),
    ).toBe("40 minutes ago");
    // One to two hours across a London midnight: the previous London day.
    expect(
      relativeTime("2026-01-14T23:20:00.000Z", "2026-01-15T00:50:00.000Z"),
    ).toBe("yesterday");
  });

  it("counts London days from 2 to 6, then gives the date", () => {
    expect(relativeTime(before(SUMMER_NOW, 2 * DAY), SUMMER_NOW)).toBe(
      "2 days ago",
    );
    expect(relativeTime(before(SUMMER_NOW, 6 * DAY), SUMMER_NOW)).toBe(
      "6 days ago",
    );
    expect(relativeTime(before(SUMMER_NOW, 7 * DAY), SUMMER_NOW)).toBe(
      "on 8 Jul",
    );
    expect(relativeTime(before(WINTER_NOW, 12 * DAY), WINTER_NOW)).toBe(
      "on 3 Jan",
    );
  });
});

describe("londonClock", () => {
  it("gives HH:MM in London time, in BST and in GMT", () => {
    expect(londonClock("2026-07-15T18:05:09.000Z")).toBe("19:05");
    expect(londonClock("2026-01-15T18:05:09.000Z")).toBe("18:05");
    expect(londonClock("2026-07-14T23:30:00.000Z")).toBe("00:30");
  });

  it("gives HH:MM:SS for tool calls", () => {
    expect(londonClockSeconds("2026-07-15T18:05:09.000Z")).toBe("19:05:09");
    expect(londonClockSeconds("2026-01-15T08:00:03.000Z")).toBe("08:00:03");
  });
});
