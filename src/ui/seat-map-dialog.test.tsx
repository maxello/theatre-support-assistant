import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SeatMapCardData } from "@/agent/events";
import { buildHalls } from "@/db/seed/halls";
import { SeatMapDialog } from "./seat-map-dialog";

// US-8c (plan D1, D2; DESIGN.md §5.8 "Expand"; SPEC §8.4): the dialog's
// static structure. Opening, focus and scrolling are checked in e2e.

const MAIN = buildHalls().find((h) => h.key === "large")!;
const ATTACK = '<img src=x onerror="alert(1)">';

function render(patch: { title?: string; hallName?: string } = {}) {
  const data: SeatMapCardData = {
    event: {
      id: "0193a0b2-0000-7000-8000-0000000000e1",
      title: patch.title ?? "Salt and Iron",
      startsAt: "2027-03-27T19:30:00.000Z",
    },
    hall: {
      key: "large",
      name: patch.hallName ?? "Main Hall",
      layout: MAIN.layout,
    },
    seats: [],
  };
  return renderToStaticMarkup(
    <SeatMapDialog
      data={data}
      state={{ status: "idle" }}
      mapRef={createRef<HTMLDivElement>()}
      onClose={() => {}}
      onCloseDetails={() => {}}
      onRetry={() => {}}
    >
      <p>THE MAP</p>
    </SeatMapDialog>,
  );
}

const textOf = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("SeatMapDialog", () => {
  it("D1: a dialog named by its title, with the hall, Close map, the map and the details panel only", () => {
    const html = render();
    const dialog = /^<dialog\b[^>]*aria-labelledby="([^"]+)"/.exec(html);
    expect(dialog).not.toBeNull();
    expect(html).toMatch(
      new RegExp(`<h2[^>]*id="${dialog![1]}"[^>]*>Salt and Iron</h2>`),
    );
    // Opened as a modal by script, never by the attribute.
    expect(html).not.toMatch(/^<dialog\b[^>]*\sopen\b/);
    // Everything it says, in order: no date, time or legend.
    expect(textOf(html)).toBe(
      "Main Hall Salt and Iron Close map THE MAP Select a seat to see its view and price.",
    );
    expect([...html.matchAll(/aria-live="polite"/g)]).toHaveLength(1);
    expect([...html.matchAll(/<button\b[^>]*type="button"/g)]).toHaveLength(1);
  });

  it("D2: the title and the hall are escaped text", () => {
    const html = render({
      title: `${ATTACK} show`,
      hallName: `${ATTACK} hall`,
    });
    expect(html).not.toContain("<img");
    const escaped = "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;";
    expect(html).toContain(`${escaped} show</h2>`);
    expect(html).toContain(`${escaped} hall`);
  });
});
