"use client";

// The "Expand map" dialog (US-8c; DESIGN.md §5.8 "Expand"; Decision log
// "US-8c details"): the whole hall at 1.4px per unit in a native modal
// <dialog>, with the card's details panel. Rendered only while open; the
// card keeps the selection and passes the map as children. Every text is
// React text (escaped).

import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  type FocusEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { SeatMapCardData } from "@/agent/events";
import type { SeatDetailsState } from "./seat-details";
import { SeatDetailsPanel } from "./seat-details-panel";
import type { Point } from "./seat-map-geometry";
import {
  centredScroll,
  EXPANDED_SCALE,
  keepInView,
  openingPoint,
} from "./seat-map-scroll";
import { seatKey } from "./seat-navigation";

// Around a seat's centre, the space of its larger ring (Focus, 19.5 units).
const RING_MARGIN = 28;

// A point of the hall in pixels of the map's scrolled content.
function inContent(map: HTMLElement, data: SeatMapCardData, [x, y]: Point) {
  const { viewBox } = data.hall.layout;
  const area = map.getBoundingClientRect();
  const svg = map.querySelector("svg")?.getBoundingClientRect() ?? area;
  return [
    svg.left - area.left + map.scrollLeft + (x - viewBox.x) * EXPANDED_SCALE,
    svg.top - area.top + map.scrollTop + (y - viewBox.y) * EXPANDED_SCALE,
  ];
}

// Scrolls the map just enough to show a seat with its rings.
function showSeat(map: HTMLElement, data: SeatMapCardData, key: string) {
  const seat = data.seats.find((s) => seatKey(s) === key);
  if (!seat) return;
  const [x, y] = inContent(map, data, [seat.x, seat.y]);
  const around = (v: number) => ({
    start: v - RING_MARGIN,
    end: v + RING_MARGIN,
  });
  map.scrollTo({
    left: keepInView(
      map.scrollLeft,
      around(x),
      map.clientWidth,
      map.scrollWidth,
    ),
    top: keepInView(
      map.scrollTop,
      around(y),
      map.clientHeight,
      map.scrollHeight,
    ),
    behavior: "instant",
  });
}

const seatOf = (element: Element | null) =>
  element?.closest("[data-seat]")?.getAttribute("data-seat") ?? null;

interface SeatMapDialogProps {
  data: SeatMapCardData;
  state: SeatDetailsState;
  // The map area, for the card's focus handling.
  mapRef: RefObject<HTMLDivElement | null>;
  // The dialog has closed.
  onClose: () => void;
  // The details panel's "Close" and "Try again".
  onCloseDetails: () => void;
  onRetry: () => void;
  // The map.
  children: ReactNode;
}

export function SeatMapDialog({
  data,
  state,
  mapRef,
  onClose,
  onCloseDetails,
  onRetry,
  children,
}: SeatMapDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const selected = state.status === "idle" ? null : seatKey(state.seat);

  const open = useEffectEvent(() => {
    const map = mapRef.current;
    if (!dialogRef.current?.open) dialogRef.current?.showModal();
    if (!map) return;
    const [x, y] = inContent(
      map,
      data,
      openingPoint(data.hall.layout, data.seats, selected),
    );
    map.scrollTo({
      left: centredScroll(x, map.clientWidth, map.scrollWidth),
      top: centredScroll(y, map.clientHeight, map.scrollHeight),
      behavior: "instant",
    });
  });
  useLayoutEffect(() => open(), []);

  // When the selection changes (observing reports once at the start) and
  // when the map area's size does (the panel grows, the phone turns), the
  // selected seat, then the focused one, is brought back into view. Never
  // because the user has scrolled the map.
  const keepSeatsInView = useEffectEvent(() => {
    const map = mapRef.current;
    if (!map) return;
    if (selected !== null) showSeat(map, data, selected);
    const focused = map.contains(document.activeElement)
      ? seatOf(document.activeElement)
      : null;
    if (focused !== null) showSeat(map, data, focused);
  });
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const observer = new ResizeObserver(() => keepSeatsInView());
    observer.observe(map);
    return () => observer.disconnect();
  }, [selected, mapRef]);

  // Keyboard focus only: the mouse focuses a seat before the click, and a
  // scroll in between would move the seat away from under it.
  function onFocus(event: FocusEvent<HTMLDivElement>) {
    if (!event.target.matches(":focus-visible")) return;
    const key = seatOf(event.target);
    if (key !== null) showSeat(event.currentTarget, data, key);
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="seat-map-dialog surface"
      onClose={onClose}
    >
      <div className="seat-map-frame">
        <div className="seat-map-sheet">
          {/* "Close map" moves under the title only when the title's longest
              word and the button do not fit in one row. */}
          <div className="flex flex-wrap items-center justify-between gap-x-3.5 gap-y-2 px-4 pt-3 pb-2">
            <div className="grid min-w-0 grow basis-[min-content] gap-1">
              <p className="text-label text-paper-muted uppercase">
                {data.hall.name}
              </p>
              <h2 id={titleId} className="text-heading wrap-break-word">
                {data.event.title}
              </h2>
            </div>
            <button
              type="button"
              className="shrink-0"
              onClick={() => dialogRef.current?.close()}
            >
              Close map
            </button>
          </div>
          <div aria-hidden="true" className="holes shrink-0" />
          <div className="seat-map-body">
            <div ref={mapRef} className="seat-map-scroll" onFocus={onFocus}>
              {children}
            </div>
            <div className="seat-map-details">
              <SeatDetailsPanel
                state={state}
                onClose={onCloseDetails}
                onRetry={onRetry}
              />
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
}
