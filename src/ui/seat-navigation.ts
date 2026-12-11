// Moving around the seat map (US-8b; DESIGN.md §5.8 "Keyboard"): which seats
// are controls, the map's one tab stop, and what each key does. Pure
// functions over the stored `seat_map` snapshot.

import type { SeatMapSeat } from "@/agent/events";
import type { ViewBox } from "./seat-map-geometry";

export type SeatRef = Pick<SeatMapSeat, "section" | "row" | "number">;
export type Direction = "up" | "down" | "left" | "right";
export type SeatKeyAction =
  | { type: "move"; direction: Direction }
  | { type: "select" }
  | { type: "close" };

export interface KeyPress {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

// Coordinates are rounded to 0.01, so seats whose distances differ by less
// than this are equally near.
const DISTANCE_TIE = 0.05;

// A seat's identity within its hall: "stalls:7:13".
export function seatKey(seat: SeatRef): string {
  return `${seat.section}:${seat.row}:${seat.number}`;
}

// The seats that can be selected in a view: in the crop only those whose
// centre is inside its window (edges included), in the whole hall all.
export function controlSeats(
  seats: readonly SeatMapSeat[],
  window: ViewBox | null,
): SeatMapSeat[] {
  if (!window) return [...seats];
  return seats.filter(
    (s) =>
      s.x >= window.x &&
      s.x <= window.x + window.width &&
      s.y >= window.y &&
      s.y <= window.y + window.height,
  );
}

// The view's one tab stop: the active seat (last focused or clicked) if it
// is a control there, else the customer's first seat, else the first seat.
export function tabStop(
  controls: readonly SeatMapSeat[],
  active: string | null,
): string | null {
  const stop =
    controls.find((s) => seatKey(s) === active) ??
    controls.find((s) => s.state === "yours") ??
    controls.at(0);
  return stop ? seatKey(stop) : null;
}

// Where an arrow goes from a seat, or null at an edge. Left and right: the
// next seat number of the row that is a control, across aisles. Up (towards
// the stage) and down: the nearest seat, by its coordinates, of the next row
// that has a control; the lower number if two are as near. Rows are ordered
// by section as the hall layout lists them, then by number.
export function moveSeat(
  controls: readonly SeatMapSeat[],
  sections: readonly SeatMapSeat["section"][],
  from: string,
  direction: Direction,
): string | null {
  const seat = controls.find((s) => seatKey(s) === from);
  if (!seat) return null;
  const byNumber = (a: SeatMapSeat, b: SeatMapSeat) => a.number - b.number;
  const rowOf = (section: SeatMapSeat["section"], row: number) =>
    controls
      .filter((s) => s.section === section && s.row === row)
      .sort(byNumber);

  if (direction === "left" || direction === "right") {
    const row = rowOf(seat.section, seat.row);
    const next = row[row.indexOf(seat) + (direction === "left" ? -1 : 1)];
    return next ? seatKey(next) : null;
  }

  const rows = sections.flatMap((section) =>
    [
      ...new Set(
        controls.filter((s) => s.section === section).map((s) => s.row),
      ),
    ]
      .sort((a, b) => a - b)
      .map((row) => ({ section, row })),
  );
  const at = rows.findIndex(
    (r) => r.section === seat.section && r.row === seat.row,
  );
  const next = rows[at + (direction === "up" ? -1 : 1)];
  if (at === -1 || !next) return null;
  const distance = (s: SeatMapSeat) => Math.hypot(s.x - seat.x, s.y - seat.y);
  const nearest = rowOf(next.section, next.row).reduce((best, s) =>
    distance(s) < distance(best) - DISTANCE_TIE ? s : best,
  );
  return seatKey(nearest);
}

const MOVES = new Map<string, Direction>([
  ["ArrowUp", "up"],
  ["ArrowDown", "down"],
  ["ArrowLeft", "left"],
  ["ArrowRight", "right"],
]);

// What a key does in the map; null leaves it to the browser (any key with a
// modifier included: Alt+Left is Back).
export function seatKeyAction(press: KeyPress): SeatKeyAction | null {
  if (press.altKey || press.ctrlKey || press.metaKey || press.shiftKey) {
    return null;
  }
  const direction = MOVES.get(press.key);
  if (direction) return { type: "move", direction };
  if (press.key === "Enter" || press.key === " ") return { type: "select" };
  if (press.key === "Escape") return { type: "close" };
  return null;
}
