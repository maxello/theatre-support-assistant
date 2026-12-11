// Where the expanded seat map is scrolled (US-8c; DESIGN.md §5.8 "Expand"):
// pure functions, no DOM. Distances along one axis are in pixels of the
// map's scrolled content; `view` is the visible length of it.

import type { SeatMapSeat } from "@/agent/events";
import type { HallLayoutData } from "@/db/seed/halls";
import { stageLabelPoint, type Point } from "./seat-map-geometry";
import { seatKey } from "./seat-navigation";

// Pixels per unit of the hall's layout in the expanded map.
export const EXPANDED_SCALE = 1.4;

const middle = (values: readonly number[]) =>
  (Math.min(...values) + Math.max(...values)) / 2;

const clampScroll = (scroll: number, view: number, content: number) =>
  Math.max(0, Math.min(scroll, content - view));

// What the map opens on, in units of the layout: the selected seat, else
// the centre of the box around the customer's seats, else the stage.
export function openingPoint(
  layout: HallLayoutData,
  seats: readonly SeatMapSeat[],
  selected: string | null,
): Point {
  const seat = seats.find((s) => seatKey(s) === selected);
  if (seat) return [seat.x, seat.y];
  const yours = seats.filter((s) => s.state === "yours");
  if (yours.length === 0) return stageLabelPoint(layout.stage.points);
  return [middle(yours.map((s) => s.x)), middle(yours.map((s) => s.y))];
}

// The scroll that puts a point in the middle of the view, as far as the
// content scrolls.
export function centredScroll(
  target: number,
  view: number,
  content: number,
): number {
  return clampScroll(target - view / 2, view, content);
}

// The smallest change of scroll that shows the whole range; a range larger
// than the view is centred.
export function keepInView(
  scroll: number,
  { start, end }: { start: number; end: number },
  view: number,
  content: number,
): number {
  if (end - start > view) {
    return centredScroll((start + end) / 2, view, content);
  }
  const shown = Math.max(end - view, Math.min(scroll, start));
  return clampScroll(shown, view, content);
}
