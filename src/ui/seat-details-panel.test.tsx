import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SeatMapSeat } from "@/agent/events";
import { CHAT_ERROR } from "./chat-controller";
import type { SeatDetailsState, SeatFactsView } from "./seat-details";
import { SeatDetailsPanel } from "./seat-details-panel";

// US-8b AC6 (plan P1-P3; DESIGN.md §5.8 "Details panel"): one polite live
// region that is always there, with each state's words and buttons.

const SEAT: SeatMapSeat = {
  section: "stalls",
  row: 7,
  number: 13,
  x: 0,
  y: 0,
  angle: 0,
  isWheelchair: false,
  state: "yours",
};
const FACTS: SeatFactsView = {
  section: "stalls",
  row: 7,
  number: 13,
  priceZone: "stalls-rear",
  pricePence: 3500,
  isWheelchair: false,
  viewDescription: "Rear stalls, with a full view of the stage.",
};

const HINT = "Select a seat to see its view and price.";
const LOADING = "Looking up this seat.";
const NOT_FOUND = "We couldn&#x27;t find that seat.";
const ALL_TEXTS = [HINT, LOADING, NOT_FOUND, CHAT_ERROR];

const STATES: Record<SeatDetailsState["status"], SeatDetailsState> = {
  idle: { status: "idle" },
  loading: { status: "loading", seat: SEAT },
  loaded: { status: "loaded", seat: SEAT, facts: FACTS },
  not_found: { status: "not_found", seat: SEAT },
  error: { status: "error", seat: SEAT },
};

const render = (state: SeatDetailsState) =>
  renderToStaticMarkup(
    <SeatDetailsPanel state={state} onClose={() => {}} onRetry={() => {}} />,
  );

const textOf = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const buttons = (html: string) =>
  [...html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].map((m) =>
    textOf(m[1]),
  );

describe("SeatDetailsPanel", () => {
  it.each([
    ["idle", HINT, []],
    ["loading", LOADING, ["Close"]],
    ["not_found", NOT_FOUND, ["Close"]],
    ["error", CHAT_ERROR, ["Try again", "Close"]],
  ] as const)("P1: %s", (status, text, expected) => {
    const html = render(STATES[status]);
    expect(html).toContain(`>${text}</p>`);
    for (const other of ALL_TEXTS) {
      if (other !== text) expect(html).not.toContain(other);
    }
    expect(buttons(html)).toEqual(expected);
    expect(html).not.toContain("<dl");
  });

  it("P1: loaded shows the facts as label and value pairs, and Close", () => {
    const html = render(STATES.loaded);
    const pairs = [
      ...html.matchAll(
        /<dt\b[^>]*>([\s\S]*?)<\/dt>\s*<dd\b[^>]*>([\s\S]*?)<\/dd>/g,
      ),
    ].map((m) => [textOf(m[1]), textOf(m[2])]);
    expect(pairs).toEqual([
      ["Section", "Stalls"],
      ["Row", "7"],
      ["Seat", "13"],
      ["Status", "Your seat"],
      ["Zone", "Rear stalls"],
      ["Price", "£35"],
      ["Access", "Standard seat"],
      ["View", "Rear stalls, with a full view of the stage."],
    ]);
    expect(buttons(html)).toEqual(["Close"]);
    for (const text of ALL_TEXTS) expect(html).not.toContain(text);
  });

  it.each(Object.keys(STATES) as SeatDetailsState["status"][])(
    "P2: %s: the panel is the one polite live region",
    (status) => {
      const html = render(STATES[status]);
      expect(html).toMatch(/^<div\b[^>]*aria-live="polite"/);
      expect(html).toMatch(/^<div\b[^>]*class="[^"]*\bseat-details\b/);
      expect([...html.matchAll(/aria-live/g)]).toHaveLength(1);
      expect(html).not.toMatch(/role="(status|alert|log)"/);
    },
  );

  it("P4: loading shows the snapshot's facts and four bars, hidden from assistive technology", () => {
    const html = render(STATES.loading);
    // The placeholder: the one hidden element, up to its closing tag.
    const open = /<div\b[^>]*aria-hidden="true"[^>]*>/.exec(html);
    expect(open).not.toBeNull();
    expect([...html.matchAll(/aria-hidden/g)]).toHaveLength(1);
    let depth = 0;
    let end = -1;
    const tags = /<(\/?)div\b[^>]*>/g;
    tags.lastIndex = open!.index;
    for (let m = tags.exec(html); m && end < 0; m = tags.exec(html)) {
      depth += m[1] ? -1 : 1;
      if (depth === 0) end = m.index;
    }
    const hidden = html.slice(open!.index, end);
    expect(textOf(hidden)).toBe(
      "Section Stalls Row 7 Seat 13 Status Your seat Zone Price Access View",
    );
    const bars = (markup: string) =>
      [...markup.matchAll(/seat-fact-bar/g)].length;
    expect(bars(hidden)).toBe(4);
    expect(bars(html)).toBe(4);
    // The words for assistive technology and the button are outside it.
    expect(html).toMatch(
      /<p\b[^>]*class="[^"]*\bsr-only\b[^"]*"[^>]*>Looking up this seat\.<\/p>/,
    );
    expect(hidden).not.toContain(LOADING);
    expect(hidden).not.toContain("<button");
    // No other state has a placeholder.
    for (const status of ["idle", "loaded", "not_found", "error"] as const) {
      expect(bars(render(STATES[status]))).toBe(0);
      expect(render(STATES[status])).not.toContain("aria-hidden");
    }
  });

  it("P3: the view is escaped text", () => {
    const html = render({
      status: "loaded",
      seat: SEAT,
      facts: {
        ...FACTS,
        viewDescription: '<img src=x onerror="alert(1)"> **Bold**',
      },
    });
    expect(html).not.toContain("<img");
    expect(html).toContain(
      "&lt;img src=x onerror=&quot;alert(1)&quot;&gt; **Bold**",
    );
  });
});
