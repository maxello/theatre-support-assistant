import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TicketCardData } from "@/agent/events";
import { TicketCard } from "./ticket-card";

// US-7b AC1-AC5 (plan K1-K6; DESIGN.md §5.1, §5.4, §5.7; SPEC §8.4; Decision
// log "US-7b details"): the ticket card renders the stored snapshot as
// escaped text only, with the header, facts, tear line and stub; returned
// and cancelled states are worded and struck through, not colour alone.

const NOW = new Date("2027-03-26T10:00:00Z"); // Fri 26 Mar, 10:00 GMT
const ATTACK = '<img src=x onerror="alert(1)">';
const RETURNED_NOTE = "This ticket has been returned and is no longer valid.";
const CANCELLED_NOTE = "This performance has been cancelled.";

type Patch = {
  status?: TicketCardData["status"];
  eventStatus?: TicketCardData["event"]["status"];
  title?: string;
  hallName?: string;
  holderName?: string;
  priceZone?: string;
};

const ticket = (patch: Patch = {}): TicketCardData => ({
  ticketId: "0193a0b2-0000-7000-8000-0000000000a1",
  status: patch.status ?? "valid",
  event: {
    id: "0193a0b2-0000-7000-8000-0000000000e1",
    title: patch.title ?? "Salt and Iron",
    startsAt: "2027-03-27T19:30:00.000Z", // Sat 19:30 GMT: "Tomorrow"
    genre: "drama",
    status: patch.eventStatus ?? "scheduled",
  },
  hall: { key: "large", name: patch.hallName ?? "Main Hall" },
  seat: {
    section: "stalls",
    row: 7,
    number: 13,
    priceZone: patch.priceZone ?? "stalls-rear",
    pricePence: 3500,
  },
  holderName: patch.holderName ?? "Emma Carter",
});

const render = (data: TicketCardData) =>
  renderToStaticMarkup(<TicketCard data={data} now={NOW} />);

// Text content of markup (tags removed, entities kept, spaces collapsed).
const textOf = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// The text of every <s> element, in document order.
const struck = (html: string) =>
  [...html.matchAll(/<s(?:\s[^>]*)?>([\s\S]*?)<\/s>/g)].map((m) =>
    textOf(m[1]),
  );

// The texts of the stub's paragraphs: three labels, then three values.
function stubTexts(html: string): string[] {
  const stub = /<div[^>]*class="[^"]*\bstub\b[^"]*"[^>]*>([\s\S]*)<\/div>/.exec(
    html,
  );
  expect(stub).not.toBeNull();
  return [...stub![1].matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((m) =>
    textOf(m[1]),
  );
}

describe("TicketCard", () => {
  it("K1: renders holder name, title and hall name as escaped text", () => {
    const html = render(
      ticket({
        title: `${ATTACK} **Bold title**`,
        hallName: `${ATTACK} _hall_`,
        holderName: `${ATTACK} [link](https://example.com)`,
      }),
    );
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<strong");
    expect(html).not.toContain("<em");
    expect(html).not.toContain("<a ");
    expect(html.split("&lt;img src=x").length - 1).toBe(3);
    expect(html).toContain("**Bold title**");
    expect(html).toContain("_hall_");
    expect(html).toContain("[link](https://example.com)");
  });

  it("K2: is an article labelled by its h2 title, with the ticket parts", () => {
    const html = render(ticket());
    const article = /^<article[^>]*aria-labelledby="([^"]+)"/.exec(html);
    expect(article).not.toBeNull();
    expect(html).toMatch(
      new RegExp(`<h2[^>]*id="${article![1]}"[^>]*>Salt and Iron</h2>`),
    );

    const text = textOf(html);
    expect(text).toContain("Main Hall");
    expect(text).not.toContain("Main Hall ·");
    expect(text).toContain("Admit one");
    expect(text).toContain("Tomorrow · Curtain up");
    expect(text).toContain("19:30");
    expect(text).not.toContain(RETURNED_NOTE);
    expect(text).not.toContain(CANCELLED_NOTE);
  });

  it("K2: the facts are Holder and Status label/value pairs", () => {
    const html = render(ticket());
    const facts = /<dl[^>]*>([\s\S]*?)<\/dl>/.exec(html);
    expect(facts).not.toBeNull();
    const pairs = [
      ...facts![1].matchAll(
        /<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/g,
      ),
    ].map((m) => [textOf(m[1]), textOf(m[2])]);
    expect(pairs).toEqual([
      ["Holder", "Emma Carter"],
      ["Status", "Valid"],
    ]);
  });

  it("K2: the stub holds Row, Seat and the price zone, then their values", () => {
    const html = render(ticket());
    expect(stubTexts(html)).toEqual([
      "Row",
      "Seat",
      "Rear stalls",
      "7",
      "13",
      "£35",
    ]);
    // The section is not shown on its own.
    expect(html).not.toMatch(/>\s*stalls\s*</i);
  });

  it("K2: the tear line is hidden from assistive technology; no flourish", () => {
    const html = render(ticket());
    expect(html).toMatch(
      /<div[^>]*aria-hidden="true"[^>]*class="[^"]*\btear\b|<div[^>]*class="[^"]*\btear\b[^"]*"[^>]*aria-hidden="true"/,
    );
    expect(html).not.toContain("orn");
    expect(struck(html)).toEqual([]);
  });

  it("K3: a returned ticket says so and strikes time, row, seat and price", () => {
    const html = render(ticket({ status: "returned" }));
    const text = textOf(html);
    expect(text).toContain(RETURNED_NOTE);
    expect(text).not.toContain(CANCELLED_NOTE);
    expect(html).toMatch(/<dd[^>]*>(?:(?!<\/dd>)[\s\S])*Returned/);
    expect(struck(html)).toEqual(["19:30", "7", "13", "£35"]);
  });

  it("K4: a cancelled performance keeps Valid, says so and strikes the time only", () => {
    const html = render(ticket({ eventStatus: "cancelled" }));
    const text = textOf(html);
    expect(text).toContain(CANCELLED_NOTE);
    expect(text).not.toContain(RETURNED_NOTE);
    expect(html).toMatch(/<dd[^>]*>(?:(?!<\/dd>)[\s\S])*Valid/);
    expect(struck(html)).toEqual(["19:30"]);
  });

  it("K5: returned and cancelled show both sentences, returned first", () => {
    const html = render(
      ticket({ status: "returned", eventStatus: "cancelled" }),
    );
    const text = textOf(html);
    const returned = text.indexOf(RETURNED_NOTE);
    const cancelled = text.indexOf(CANCELLED_NOTE);
    expect(returned).toBeGreaterThan(-1);
    expect(cancelled).toBeGreaterThan(returned);
    expect(struck(html)).toEqual(["19:30", "7", "13", "£35"]);
  });

  it("K6: an unknown price zone key shows Price", () => {
    const html = render(ticket({ priceZone: "foreign" }));
    expect(stubTexts(html).slice(0, 3)).toEqual(["Row", "Seat", "Price"]);
    expect(html).not.toContain("foreign");
  });
});
