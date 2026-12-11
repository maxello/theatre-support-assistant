// The seat map's geometry (US-7c; DESIGN.md §5.8; Decision log "Seat map on
// phones", "US-7c details"): pure functions over the stored `seat_map`
// snapshot, never model text. Coordinates are the hall layout's SVG units.

import type { SeatMapSeat } from "@/agent/events";
import type { HallLayoutData } from "@/db/seed/halls";

export interface ViewBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Point = readonly [number, number];

export type SeatMark =
  | { shape: "circle"; r: number; dot: boolean }
  | { shape: "square"; side: number; rotate: number; dot: boolean };

export interface RowLabel {
  section: SeatMapSeat["section"];
  row: number;
  x: number;
  y: number;
}

// The crop window (DESIGN.md §5.8 "Narrow cards").
const CROP_PADDING = 34;
const CROP_MIN_WIDTH = 360;
const CROP_MIN_HEIGHT_RATIO = 0.75;
// Seats whose centre is this close outside the window can still show part
// of their mark: half the diagonal of the largest square (side 21).
const CROP_SEAT_MARGIN = 15;
// Outline vertices that turn by less than this are drawn smooth.
const SMOOTH_TURN_DEG = 20;
// Row numbers sit this far beyond the end seat of a row.
const ROW_LABEL_OFFSET = 24;

const RADIUS: Record<SeatMapSeat["state"], number> = {
  available: 10,
  sold: 5.5,
  yours: 10.5,
};

export const SECTION_WORDS: Record<SeatMapSeat["section"], string> = {
  studio: "Studio",
  stalls: "Stalls",
  balcony: "Balcony",
};

const STATE_WORDS: Record<SeatMapSeat["state"], string> = {
  available: "available",
  sold: "sold",
  yours: "your seat",
};

const mean = (values: readonly number[]) =>
  values.reduce((sum, v) => sum + v, 0) / values.length;

// The part of the hall around the `yours` seats: their box and the stage
// vertex nearest their centre, padded, widened to the minimum width and to
// a height of at least 0.75 of the width, centred on the box and clamped to
// the viewBox. Null when there is no `yours` seat or the window would not
// fit the hall: then only the whole hall is drawn.
export function cropWindow(
  layout: HallLayoutData,
  seats: readonly SeatMapSeat[],
): ViewBox | null {
  const yours = seats.filter((s) => s.state === "yours");
  if (yours.length === 0) return null;
  const cx = mean(yours.map((s) => s.x));
  const cy = mean(yours.map((s) => s.y));
  const distance = (p: Point) => Math.hypot(p[0] - cx, p[1] - cy);
  const stage = layout.stage.points.reduce((best, p) =>
    distance(p) < distance(best) ? p : best,
  );
  const xs = [...yours.map((s) => s.x), stage[0]];
  const ys = [...yours.map((s) => s.y), stage[1]];
  const x0 = Math.min(...xs) - CROP_PADDING;
  const x1 = Math.max(...xs) + CROP_PADDING;
  const y0 = Math.min(...ys) - CROP_PADDING;
  const y1 = Math.max(...ys) + CROP_PADDING;
  const width = Math.max(x1 - x0, CROP_MIN_WIDTH);
  const height = Math.max(y1 - y0, CROP_MIN_HEIGHT_RATIO * width);
  const vb = layout.viewBox;
  if (width > vb.width || height > vb.height) return null;
  const clamp = (v: number, lo: number, hi: number) =>
    Math.max(lo, Math.min(hi, v));
  return {
    x: clamp((x0 + x1) / 2 - width / 2, vb.x, vb.x + vb.width - width),
    y: clamp((y0 + y1) / 2 - height / 2, vb.y, vb.y + vb.height - height),
    width,
    height,
  };
}

// The seats the crop draws: only those that can show in its window.
export function seatsInWindow(
  seats: readonly SeatMapSeat[],
  window: ViewBox,
): SeatMapSeat[] {
  const m = CROP_SEAT_MARGIN;
  return seats.filter(
    (s) =>
      s.x >= window.x - m &&
      s.x <= window.x + window.width + m &&
      s.y >= window.y - m &&
      s.y <= window.y + window.height + m,
  );
}

const fmt = (v: number) => String(Math.round(v * 100) / 100 + 0);

// The closed stage outline through the seed points, which are never moved:
// vertices turning by less than 20 degrees are Catmull-Rom curves (as cubic
// Béziers), sharper ones stay corners (straight segments as curves).
export function stagePath(points: readonly Point[]): string {
  const n = points.length;
  const at = (i: number) => points[((i % n) + n) % n];
  const turn = (i: number) => {
    const [a, b, c] = [at(i - 1), at(i), at(i + 1)];
    const u = [b[0] - a[0], b[1] - a[1]];
    const v = [c[0] - b[0], c[1] - b[1]];
    const cross = u[0] * v[1] - u[1] * v[0];
    const dot = u[0] * v[0] + u[1] * v[1];
    return (Math.abs(Math.atan2(cross, dot)) * 180) / Math.PI;
  };
  const smooth = points.map((_, i) => turn(i) < SMOOTH_TURN_DEG);
  let d = `M${fmt(points[0][0])} ${fmt(points[0][1])}`;
  for (let i = 0; i < n; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const c1 = smooth[i]
      ? [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6]
      : [p1[0] + (p2[0] - p1[0]) / 3, p1[1] + (p2[1] - p1[1]) / 3];
    const c2 = smooth[(i + 1) % n]
      ? [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
      : [p2[0] - (p2[0] - p1[0]) / 3, p2[1] - (p2[1] - p1[1]) / 3];
    d += `C${[...c1, ...c2, ...p2].map(fmt).join(" ")}`;
  }
  return `${d}Z`;
}

// Where "Stage" is written: the mean of the stage points.
export function stageLabelPoint(points: readonly Point[]): [number, number] {
  return [mean(points.map((p) => p[0])), mean(points.map((p) => p[1]))];
}

// A seat's mark by its one state (DESIGN.md §5.8): a circle, or for a
// wheelchair space a square of the same diameter, rotated with the seat.
export function seatMark(
  seat: Pick<SeatMapSeat, "state" | "isWheelchair" | "angle">,
): SeatMark {
  const r = RADIUS[seat.state];
  const dot = seat.state === "yours";
  return seat.isWheelchair
    ? { shape: "square", side: 2 * r, rotate: seat.angle, dot }
    : { shape: "circle", r, dot };
}

// The number drawn in a seat of the expanded map (DESIGN.md §5.8 "Expand");
// a sold seat's mark is too small for one.
export function seatNumber(seat: SeatMapSeat): number | null {
  return seat.state === "sold" ? null : seat.number;
}

// "Stalls, row 7, seat 16, wheelchair space, sold".
export function seatName(seat: SeatMapSeat): string {
  const access = seat.isWheelchair ? ", wheelchair space" : "";
  return `${SECTION_WORDS[seat.section]}, row ${seat.row}, seat ${seat.number}${access}, ${STATE_WORDS[seat.state]}`;
}

// Row numbers beyond the left end of each row (seat 1), and with `bothEnds`
// beyond the right end too, along the line from the neighbouring seat.
// Rows in section order (as the payload lists them), then by number.
export function rowLabels(
  seats: readonly SeatMapSeat[],
  bothEnds: boolean,
): RowLabel[] {
  const rows = new Map<string, SeatMapSeat[]>();
  const sections = [...new Set(seats.map((s) => s.section))];
  for (const section of sections) {
    const numbers = [
      ...new Set(seats.filter((s) => s.section === section).map((s) => s.row)),
    ].sort((a, b) => a - b);
    for (const row of numbers) {
      rows.set(
        `${section}:${row}`,
        seats
          .filter((s) => s.section === section && s.row === row)
          .sort((a, b) => a.number - b.number),
      );
    }
  }
  const beyond = (
    end: SeatMapSeat,
    next: SeatMapSeat | undefined,
    side: -1 | 1,
  ) => {
    // A one-seat row has no neighbour: follow the seat's own row direction.
    const rad = (end.angle * Math.PI) / 180;
    const [dx, dy] = next
      ? [end.x - next.x, end.y - next.y]
      : [side * Math.cos(rad), side * Math.sin(rad)];
    const len = Math.hypot(dx, dy) || 1;
    return {
      section: end.section,
      row: end.row,
      x: end.x + (dx / len) * ROW_LABEL_OFFSET,
      y: end.y + (dy / len) * ROW_LABEL_OFFSET,
    };
  };
  const labels: RowLabel[] = [];
  for (const row of rows.values()) {
    labels.push(beyond(row[0], row[1], -1));
    if (bothEnds) labels.push(beyond(row[row.length - 1], row.at(-2), 1));
  }
  return labels;
}

// Section labels, skipped when the hall's only section is named like the
// hall (the Studio).
export function sectionLabels(
  layout: HallLayoutData,
  hallName: string,
): HallLayoutData["sections"] {
  const [only, ...rest] = layout.sections;
  return rest.length === 0 && only.label === hallName ? [] : layout.sections;
}
