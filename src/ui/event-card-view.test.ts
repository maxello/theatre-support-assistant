import { describe, expect, it } from "vitest";
import type { EventCardData } from "@/agent/events";
import { eventCardView } from "./event-card-view";

// US-6b AC2, AC3 (plan V1, V2; DESIGN.md §5.6, §10): the event card's words,
// formatted at render time from `startsAt` and `priceFromPence` relative to
// an injected `now`, in London time. BST starts on 28 March 2027 at 01:00
// UTC.

const NOW = new Date("2027-03-26T10:00:00Z"); // Fri 26 Mar, 10:00 GMT

const card = (patch: Partial<EventCardData> = {}): EventCardData => ({
  eventId: "0193a0b2-0000-7000-8000-0000000000e1",
  title: "The Lantern Keeper",
  genre: "drama",
  hall: { key: "large", name: "Main Hall" },
  description: "A lighthouse keeper and a stranded sailor wait out a storm.",
  startsAt: "2027-03-27T19:30:00.000Z", // Sat 19:30 GMT
  priceFromPence: 2200,
  ...patch,
});

describe("eventCardView", () => {
  it("V1: words tomorrow's show, its time, label and whole-pound price", () => {
    expect(eventCardView(card(), NOW)).toEqual({
      label: "Main Hall · drama",
      day: "Tomorrow",
      time: "19:30",
      price: "£22",
    });
  });

  it("V1: shows pence when they are not zero", () => {
    expect(eventCardView(card({ priceFromPence: 2250 }), NOW).price).toBe(
      "£22.50",
    );
  });

  it("V1: words today's show and a later show", () => {
    expect(
      eventCardView(card({ startsAt: "2027-03-26T19:45:00.000Z" }), NOW).day,
    ).toBe("Today");
    expect(
      eventCardView(
        card({
          startsAt: "2027-03-31T18:30:00.000Z",
          hall: { key: "small", name: "Studio" },
          genre: "new writing",
        }),
        NOW,
      ),
    ).toEqual({
      label: "Studio · new writing",
      day: "Wednesday 31 March",
      time: "19:30",
      price: "£22",
    });
  });

  it("V2: the same London time before and after the clocks change", () => {
    const before = eventCardView(card(), NOW);
    // Monday 29 March, 18:30 UTC = 19:30 BST.
    const after = eventCardView(
      card({ startsAt: "2027-03-29T18:30:00.000Z" }),
      NOW,
    );
    expect(before.time).toBe("19:30");
    expect(after.time).toBe("19:30");
    expect(after.day).toBe("Monday 29 March");
  });

  it("V2: the day follows the injected now", () => {
    const later = new Date("2027-03-27T09:00:00Z");
    expect(eventCardView(card(), later).day).toBe("Today");
  });
});
