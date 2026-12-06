import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EventCardData } from "@/agent/events";
import { EventCard } from "./event-card";

// US-6b AC2, AC4 (plan E1, E2; DESIGN.md §5.1, §5.5, §5.6; SPEC §8.4): the
// event card renders database data as escaped text only, with the playbill
// structure and no seat count.

const NOW = new Date("2027-03-26T10:00:00Z"); // Fri 26 Mar, 10:00 GMT
const ATTACK = '<img src=x onerror="alert(1)">';

const card = (patch: Partial<EventCardData> = {}): EventCardData => ({
  eventId: "0193a0b2-0000-7000-8000-0000000000e1",
  title: "The Lantern Keeper",
  genre: "drama",
  hall: { key: "large", name: "Main Hall" },
  description: "A lighthouse keeper and a stranded sailor wait out a storm.",
  startsAt: "2027-03-27T19:30:00.000Z", // Sat 19:30 GMT
  priceFromPence: 2250,
  ...patch,
});

const render = (data: EventCardData) =>
  renderToStaticMarkup(<EventCard data={data} now={NOW} />);

// Text content of the markup (tags removed, entities kept).
const textOf = (html: string) => html.replace(/<[^>]*>/g, " ");

describe("EventCard", () => {
  it("E1: renders title, description, genre and hall name as escaped text", () => {
    const html = render(
      card({
        title: `${ATTACK} **Bold title**`,
        description: `${ATTACK} _emphasis_ [link](https://example.com)`,
        genre: ATTACK,
        hall: { key: "large", name: ATTACK },
      }),
    );
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<strong");
    expect(html).not.toContain("<em");
    expect(html).not.toContain("<a ");
    expect(html).toContain("&lt;img src=x");
    expect(html).toContain("**Bold title**");
    expect(html).toContain("[link](https://example.com)");
  });

  it("E2: is an article labelled by its h2 title, with the playbill parts", () => {
    const html = render(card());
    const article = /^<article[^>]*aria-labelledby="([^"]+)"/.exec(html);
    expect(article).not.toBeNull();
    const heading = new RegExp(
      `<h2[^>]*id="${article![1]}"[^>]*>The Lantern Keeper</h2>`,
    );
    expect(html).toMatch(heading);

    const text = textOf(html);
    expect(text).toContain("Main Hall · drama");
    expect(text).toContain("Now showing");
    expect(text).toContain("Tomorrow · Curtain up");
    expect(text).toContain("19:30");
    expect(text).toContain(
      "A lighthouse keeper and a stranded sailor wait out a storm.",
    );
    expect(text).toContain("Seats from");
    expect(text).toContain("£22.50");
  });

  it("E2: shows no seat count", () => {
    const text = textOf(render(card()));
    expect(text).not.toMatch(/seats? (free|left|available|remaining)/i);
    expect(text).not.toMatch(/\d+\s+seats?\b/i);
  });

  it("E2: the flourish and the divider holes are hidden from assistive technology", () => {
    const html = render(card());
    expect(html).toMatch(
      /<svg[^>]*class="orn"[^>]*aria-hidden="true"|<svg[^>]*aria-hidden="true"[^>]*class="orn"/,
    );
    expect(html).toMatch(
      /<div[^>]*aria-hidden="true"[^>]*class="[^"]*holes|<div[^>]*class="[^"]*holes[^"]*"[^>]*aria-hidden="true"/,
    );
  });
});
