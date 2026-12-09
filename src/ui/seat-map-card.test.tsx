import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SeatMapCardData, SeatMapSeat } from "@/agent/events";
import { buildHalls } from "@/db/seed/halls";
import { SeatMapCard } from "./seat-map-card";

// US-7c AC1-AC5, AC8 (plan C1-C6; DESIGN.md §5.1, §5.8; SPEC §8.4; Decision
// log "Seat map on phones", "US-7c details"): the seat map card renders the
// stored snapshot as escaped text and a static SVG: header, tools label,
// both views (crop and whole hall; the container query picks one, checked
// in e2e), named seats, decorative parts hidden, legend.

const NOW = new Date("2027-03-26T10:00:00Z"); // Fri 26 Mar, 10:00 GMT
const ATTACK = '<img src=x onerror="alert(1)">';
const MAIN = buildHalls().find((h) => h.key === "large")!;

type SeatKey = readonly [SeatMapSeat["section"], number, number];
const PERSONA_A: SeatKey[] = [
  ["stalls", 7, 13],
  ["stalls", 7, 14],
];
const SOLD: SeatKey[] = [
  ["stalls", 5, 7],
  ["stalls", 7, 16], // a wheelchair space
];

type Patch = {
  title?: string;
  hallName?: string;
  sectionLabel?: string;
  yours?: readonly SeatKey[];
};

function seatMap(patch: Patch = {}): SeatMapCardData {
  const yours = patch.yours ?? PERSONA_A;
  const has = (keys: readonly SeatKey[], s: (typeof MAIN.seats)[number]) =>
    keys.some(
      ([sec, r, n]) => s.section === sec && s.row === r && s.number === n,
    );
  return {
    event: {
      id: "0193a0b2-0000-7000-8000-0000000000e1",
      title: patch.title ?? "Salt and Iron",
      startsAt: "2027-03-27T19:30:00.000Z", // Sat 19:30 GMT: "Tomorrow"
    },
    hall: {
      key: "large",
      name: patch.hallName ?? "Main Hall",
      layout: {
        ...MAIN.layout,
        sections: MAIN.layout.sections.map((s, i) =>
          i === 0 && patch.sectionLabel
            ? { ...s, label: patch.sectionLabel }
            : s,
        ),
      },
    },
    seats: MAIN.seats.map((s) => ({
      section: s.section,
      row: s.row,
      number: s.number,
      x: s.x,
      y: s.y,
      angle: s.angle,
      isWheelchair: s.isWheelchair,
      state: has(yours, s) ? "yours" : has(SOLD, s) ? "sold" : "available",
    })),
  };
}

const render = (data: SeatMapCardData) =>
  renderToStaticMarkup(<SeatMapCard data={data} now={NOW} />);

// Text content of markup (tags removed, entities kept, spaces collapsed).
const textOf = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// The inner markup of the first element with this class.
function byClass(html: string, cls: string): string | null {
  const open = new RegExp(
    `<(\\w+)[^>]*class="[^"]*\\b${cls}\\b[^"]*"[^>]*>`,
  ).exec(html);
  if (!open) return null;
  // Walk to the matching close tag of the same name.
  const tag = open[1];
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, "g");
  re.lastIndex = open.index;
  let depth = 0;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(open.index + open[0].length, m.index);
  }
  return null;
}

// Every <svg ...> opening tag.
const svgTags = (html: string) =>
  [...html.matchAll(/<svg\b[^>]*>/g)].map((m) => m[0]);

// The accessible names of the seats (role="img") in a piece of markup.
const seatNames = (html: string) =>
  [...html.matchAll(/<g\b[^>]*role="img"[^>]*>/g)].map(
    (m) => /aria-label="([^"]*)"/.exec(m[0])?.[1],
  );

describe("SeatMapCard", () => {
  it("C1: a figure named by its h2 title, with the hall and the when group worded from startsAt", () => {
    const html = render(seatMap());
    const figure = /^<figure\b[^>]*aria-labelledby="([^"]+)"[^>]*>/.exec(html);
    expect(figure).not.toBeNull();
    expect(html).toMatch(
      new RegExp(`<h2[^>]*id="${figure![1]}"[^>]*>Salt and Iron</h2>`),
    );
    const header = byClass(html, "hdr");
    expect(header).not.toBeNull();
    expect(textOf(header!)).toBe(
      "Main Hall Salt and Iron Tomorrow · Curtain up 19:30",
    );
    expect(header).toMatch(
      /<p[^>]*class="[^"]*text-gold[^"]*"[^>]*>19:30<\/p>/,
    );
    // No script word on the map (DESIGN.md §5.8).
    expect(html).not.toContain("Admit one");
  });

  it("C2: the tools label counts the yours seats; the legend lists the four states; divider rows are hidden", () => {
    const html = render(seatMap());
    expect(textOf(html)).toContain("Your seats in gold");
    expect(textOf(render(seatMap({ yours: [["stalls", 7, 13]] })))).toContain(
      "Your seat in gold",
    );
    expect(
      textOf(render(seatMap({ yours: [["stalls", 7, 13]] }))),
    ).not.toContain("Your seats in gold");
    const legend = /<ul\b[^>]*>([\s\S]*?)<\/ul>/.exec(html);
    expect(legend).not.toBeNull();
    expect(
      [...legend![1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map((m) =>
        textOf(m[1]),
      ),
    ).toEqual(["Available", "Sold", "Your seat", "Wheelchair space"]);
    // Legend icons are decorative.
    for (const svg of svgTags(legend![1]))
      expect(svg).toContain('aria-hidden="true"');
    expect([
      ...html.matchAll(/<div aria-hidden="true" class="holes[^"]*"/g),
    ]).toHaveLength(2);
  });

  it("C3: two views: the crop (outline, caption, G1's window) and the whole hall, each a named group", () => {
    const html = render(seatMap());
    const crop = byClass(html, "seat-map-crop");
    const whole = byClass(html, "seat-map-whole");
    expect(crop).not.toBeNull();
    expect(whole).not.toBeNull();
    expect(textOf(byClass(html, "seat-map-narrow") ?? "")).toContain(
      "Part of the hall around your seats.",
    );
    expect(textOf(whole!)).not.toContain("Part of the hall");

    const name = 'aria-label="Main Hall seat map for Salt and Iron"';
    const [cropSvg] = svgTags(crop!);
    const [wholeSvg] = svgTags(whole!);
    expect(cropSvg).toContain('role="group"');
    expect(cropSvg).toContain(name);
    expect(cropSvg).toContain('viewBox="283 98.34 360 332.35"');
    expect(wholeSvg).toContain('role="group"');
    expect(wholeSvg).toContain(name);
    expect(wholeSvg).toContain('viewBox="0 0 643 640"');
  });

  it("C4: seats are named per view; decorative parts are hidden; nothing is focusable or a button", () => {
    const html = render(seatMap());
    const crop = byClass(html, "seat-map-crop")!;
    const whole = byClass(html, "seat-map-whole")!;
    expect(crop).not.toBeNull();
    expect(whole).not.toBeNull();
    const gold = [
      "Stalls, row 7, seat 13, your seat",
      "Stalls, row 7, seat 14, your seat",
    ];
    const far = "Stalls, row 1, seat 1, available";

    const wholeNames = seatNames(whole);
    expect(wholeNames).toHaveLength(MAIN.seats.length);
    expect(wholeNames).toEqual(expect.arrayContaining([...gold, far]));
    expect(wholeNames).toContain(
      "Stalls, row 7, seat 16, wheelchair space, sold",
    );
    expect(wholeNames).toContain("Stalls, row 5, seat 7, sold");

    const cropNames = seatNames(crop);
    expect(cropNames).toEqual(expect.arrayContaining(gold));
    expect(cropNames).not.toContain(far);
    expect(cropNames.length).toBeLessThan(MAIN.seats.length);

    // Stage, "Stage", aisles, section and row labels: one hidden group per view.
    for (const view of [crop, whole]) {
      const hidden = /<g aria-hidden="true"[^>]*>([\s\S]*?)<\/g>/.exec(view);
      expect(hidden).not.toBeNull();
      expect(hidden![1]).toContain("<path");
      expect(hidden![1]).toContain(">Stage</text>");
      expect(hidden![1]).toContain(">Stalls</text>");
      expect(hidden![1]).toContain("<polyline");
    }
    expect(html).not.toMatch(/tabindex/i);
    expect(html).not.toContain('role="button"');
    expect(html).not.toContain("<button");
  });

  it("C7: row numbers at both ends of each row in the crop, at the left end only in the whole hall", () => {
    const html = render(seatMap());
    const crop = byClass(html, "seat-map-crop");
    const whole = byClass(html, "seat-map-whole");
    expect(crop).not.toBeNull();
    expect(whole).not.toBeNull();
    // The decorative group's text elements with the number 7: stalls row 7
    // is the only row 7 (balcony has rows 1 and 2; no seat numbers in 7c).
    const sevens = (view: string) => {
      const hidden = /<g aria-hidden="true"[^>]*>([\s\S]*?)<\/g>/.exec(view);
      expect(hidden).not.toBeNull();
      return [...hidden![1].matchAll(/<text\b[^>]*>7<\/text>/g)].length;
    };
    expect(sevens(crop!)).toBe(2);
    expect(sevens(whole!)).toBe(1);
  });

  it("C5: without yours seats only the whole hall is drawn, with no outline or caption", () => {
    const html = render(seatMap({ yours: [] }));
    expect(byClass(html, "seat-map-crop")).toBeNull();
    expect(html).not.toContain("Part of the hall around your seats.");
    const svgs = svgTags(html).filter((s) => s.includes('role="group"'));
    expect(svgs).toHaveLength(1);
    expect(svgs[0]).toContain('viewBox="0 0 643 640"');
    expect(seatNames(html)).toHaveLength(MAIN.seats.length);
  });

  it("C6: title, hall name and section label are escaped text", () => {
    const html = render(
      seatMap({
        title: `${ATTACK} **Bold**`,
        hallName: `${ATTACK} _hall_`,
        sectionLabel: `${ATTACK} stalls`,
      }),
    );
    expect(html).not.toContain("<img");
    expect(html).not.toContain('onerror="alert(1)"');
    const escaped = "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;";
    expect(html).toContain(`>${escaped} **Bold**</h2>`);
    expect(html).toContain(`${escaped} _hall_`);
    expect(html).toContain(`>${escaped} stalls</text>`);
    // In the group's name too (attribute escaping).
    expect(html).toContain(
      `aria-label="${escaped} _hall_ seat map for ${escaped} **Bold**"`,
    );
  });
});
