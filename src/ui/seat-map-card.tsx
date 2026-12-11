"use client";

// The seat map card (SPEC §9.1, §9.2 item 3; DESIGN.md §5.1, §5.8; Decision
// log "Seat map on phones", "US-7c details", "US-8b details"): an SVG of the
// hall from the stored `seat_map` snapshot only. Two views: the crop around the
// customer's seats on a narrow map area, the whole hall from 480px; a
// container query picks one (no script, so the server and the first client
// render match), and the other is `display: none` (out of the accessibility
// tree). Every text is React text (escaped). Seats are controls with one tab
// stop per view (a seat cut by the crop's edge is a named image); both views
// share one selection, whose details show under the map. "Expand map" opens
// the whole hall in a dialog, with the same selection (US-8c). Nothing is
// booked.

import {
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import type { SeatMapCardData, SeatMapSeat } from "@/agent/events";
import { cardDayLabel, timeLabel } from "@/agent/tools/labels";
import { createSeatDetails } from "./seat-details";
import { SeatDetailsPanel } from "./seat-details-panel";
import { SeatMapDialog } from "./seat-map-dialog";
import {
  cropWindow,
  rowLabels,
  seatMark,
  seatName,
  seatNumber,
  seatsInWindow,
  sectionLabels,
  stageLabelPoint,
  stagePath,
  type ViewBox,
} from "./seat-map-geometry";
import { EXPANDED_SCALE } from "./seat-map-scroll";
import {
  controlSeats,
  moveSeat,
  seatKey,
  seatKeyAction,
  tabStop,
} from "./seat-navigation";
import { useHydrated } from "./sign-in-button";

const label = "text-label text-paper-muted uppercase";

const fmt = (v: number) => String(Math.round(v * 100) / 100 + 0);
const viewBoxOf = (vb: ViewBox) =>
  [vb.x, vb.y, vb.width, vb.height].map(fmt).join(" ");

// One seat's mark at the origin, in its state's class, with its number (on
// your seat in place of the dot) in the expanded map.
function SeatShape({
  seat,
  number = null,
}: {
  seat: Pick<SeatMapSeat, "state" | "isWheelchair" | "angle">;
  number?: number | null;
}) {
  const mark = seatMark(seat);
  return (
    <>
      {mark.shape === "circle" ? (
        <circle className="seat-body" r={mark.r} />
      ) : (
        <rect
          className="seat-body"
          x={-mark.side / 2}
          y={-mark.side / 2}
          width={mark.side}
          height={mark.side}
          rx={2}
          transform={`rotate(${fmt(mark.rotate)})`}
        />
      )}
      {number !== null ? (
        <text className="seat-number">{number}</text>
      ) : (
        mark.dot && <circle className="seat-dot" r={3} />
      )}
    </>
  );
}

// The overlays (DESIGN.md §5.8). Where the Focus ring shows: globals.css.
const SelectedRing = () => <circle className="seat-selected-ring" r={14.5} />;
const FocusRing = () => <circle className="seat-focus-ring" r={18.5} />;

interface SeatMapSvgProps {
  data: SeatMapCardData;
  name: string;
  viewBox: ViewBox;
  seats: readonly SeatMapSeat[];
  bothEnds: boolean;
  // The seats drawn that can be selected; the others stay images.
  controls: readonly SeatMapSeat[];
  // The selected seat, and the one last focused or clicked (seatKey).
  selected: string | null;
  active: string | null;
  onSelect?: (seat: SeatMapSeat) => void;
  onActive?: (key: string) => void;
  // The expanded map: a fixed scale, and seat numbers.
  expanded?: boolean;
}

export function SeatMapSvg({
  data,
  name,
  viewBox,
  seats,
  bothEnds,
  controls,
  selected,
  active,
  onSelect,
  onActive,
  expanded = false,
}: SeatMapSvgProps) {
  const { layout } = data.hall;
  const controlKeys = new Set(controls.map(seatKey));
  const stop = tabStop(controls, active);

  function onKeyDown(event: KeyboardEvent<SVGGElement>, seat: SeatMapSeat) {
    const action = seatKeyAction(event);
    // Escape is the card's (it also works in the details panel).
    if (!action || action.type === "close") return;
    // Arrows and Space never scroll the log, at an edge either.
    event.preventDefault();
    if (action.type === "select") {
      onSelect?.(seat);
      return;
    }
    const to = moveSeat(
      controls,
      layout.sections.map((s) => s.section),
      seatKey(seat),
      action.direction,
    );
    if (to === null) return;
    event.currentTarget.ownerSVGElement
      ?.querySelector<SVGGElement>(`[data-seat="${to}"]`)
      ?.focus();
  }

  const [sx, sy] = stageLabelPoint(layout.stage.points);
  return (
    <svg
      role="group"
      aria-label={name}
      viewBox={viewBoxOf(viewBox)}
      className="seat-map-svg"
      style={
        expanded
          ? { width: `${fmt(viewBox.width * EXPANDED_SCALE)}px` }
          : undefined
      }
    >
      <g aria-hidden="true">
        <path className="seat-map-stage" d={stagePath(layout.stage.points)} />
        <text className="seat-map-stage-label" x={fmt(sx)} y={fmt(sy)}>
          Stage
        </text>
        {layout.aisles.map((aisle, i) => (
          <polyline
            key={i}
            className="seat-map-aisle"
            points={aisle.points.map((p) => p.map(fmt).join(",")).join(" ")}
          />
        ))}
        {sectionLabels(layout, data.hall.name).map((s) => (
          <text
            key={s.section}
            className="seat-map-section"
            x={fmt(s.x)}
            y={fmt(s.y)}
          >
            {s.label}
          </text>
        ))}
        {rowLabels(data.seats, bothEnds).map((r, i) => (
          <text key={i} className="seat-map-row" x={fmt(r.x)} y={fmt(r.y)}>
            {r.row}
          </text>
        ))}
      </g>
      {seats.map((seat) => {
        const key = seatKey(seat);
        const common = {
          "aria-label": seatName(seat),
          className: `seat seat-${seat.state}`,
          transform: `translate(${fmt(seat.x)} ${fmt(seat.y)})`,
        };
        const mark = (
          <>
            <SeatShape
              seat={seat}
              number={expanded ? seatNumber(seat) : null}
            />
            {key === selected && <SelectedRing />}
          </>
        );
        if (!controlKeys.has(key)) {
          return (
            <g key={key} role="img" {...common}>
              {mark}
            </g>
          );
        }
        return (
          <g
            key={key}
            role="button"
            tabIndex={key === stop ? 0 : -1}
            aria-pressed={key === selected}
            data-seat={key}
            {...common}
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              onSelect?.(seat);
            }}
            onFocus={() => onActive?.(key)}
            onKeyDown={(event) => onKeyDown(event, seat)}
          >
            {mark}
            <FocusRing />
          </g>
        );
      })}
    </svg>
  );
}

const LEGEND: {
  text: string;
  seat: Pick<SeatMapSeat, "state" | "isWheelchair" | "angle">;
  ring?: "selected" | "focus";
}[] = [
  {
    text: "Available",
    seat: { state: "available", isWheelchair: false, angle: 0 },
  },
  { text: "Sold", seat: { state: "sold", isWheelchair: false, angle: 0 } },
  {
    text: "Your seat",
    seat: { state: "yours", isWheelchair: false, angle: 0 },
  },
  {
    text: "Wheelchair space",
    seat: { state: "available", isWheelchair: true, angle: 0 },
  },
  {
    text: "Selected",
    seat: { state: "available", isWheelchair: false, angle: 0 },
    ring: "selected",
  },
  {
    text: "Keyboard focus",
    seat: { state: "available", isWheelchair: false, angle: 0 },
    ring: "focus",
  },
];

interface SeatMapCardProps {
  data: SeatMapCardData;
  // The instant "Today" and "Tomorrow" are worded against.
  now: Date;
  // The session has ended: go to the login screen.
  onUnauthorized?: () => void;
}

export function SeatMapCard({ data, now, onUnauthorized }: SeatMapCardProps) {
  const titleId = useId();
  const mapRef = useRef<HTMLDivElement>(null);
  const dialogMapRef = useRef<HTMLDivElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const hydrated = useHydrated();
  const [expanded, setExpanded] = useState(false);
  // One selection per card, shared by both views (the props it captures stay
  // valid, as in chat.tsx).
  const [details] = useState(() =>
    createSeatDetails({
      hallKey: data.hall.key,
      fetch: (input, init) => fetch(input, init),
      onUnauthorized: () => onUnauthorized?.(),
    }),
  );
  const state = useSyncExternalStore(
    details.subscribe,
    details.getState,
    details.getState,
  );
  const [active, setActive] = useState<string | null>(null);
  const selected = state.status === "idle" ? null : seatKey(state.seat);

  // Focuses the selected seat in the dialog while it is open, else in the
  // view shown now, or that view's tab stop when the seat is not a control
  // there (the card became narrower).
  function focusSelected() {
    const map = dialogMapRef.current ?? mapRef.current;
    const svg = [...(map?.querySelectorAll(".seat-map-svg") ?? [])].find(
      (el) => el.getClientRects().length > 0,
    );
    const target =
      svg?.querySelector<SVGGElement>(`[data-seat="${selected}"]`) ??
      svg?.querySelector<SVGGElement>('[tabindex="0"]');
    target?.focus();
  }

  // Focus moves before the panel's buttons go.
  function close() {
    focusSelected();
    details.close();
  }

  function retry() {
    focusSelected();
    void details.retry();
  }

  function onDialogClose() {
    setExpanded(false);
    expandRef.current?.focus();
  }

  function onEscape(event: KeyboardEvent) {
    if (selected !== null && seatKeyAction(event)?.type === "close") close();
  }

  const startsAt = new Date(data.event.startsAt);
  const name = `${data.hall.name} seat map for ${data.event.title}`;
  const yours = data.seats.filter((s) => s.state === "yours").length;
  const crop = cropWindow(data.hall.layout, data.seats);
  const selection = {
    selected,
    active,
    onSelect: (seat: SeatMapSeat) => void details.select(seat),
    onActive: setActive,
  };
  const whole = (
    <SeatMapSvg
      data={data}
      name={name}
      viewBox={data.hall.layout.viewBox}
      seats={data.seats}
      controls={controlSeats(data.seats, null)}
      bothEnds={false}
      {...selection}
    />
  );
  return (
    <figure aria-labelledby={titleId} className="surface card">
      <div className="p-5 pb-4">
        <div className="hdr">
          <div className="hdr-l">
            <p className={label}>{data.hall.name}</p>
            <h2 id={titleId} className="text-title wrap-break-word">
              {data.event.title}
            </h2>
          </div>
          <div className="hdr-r">
            <p
              className={label}
            >{`${cardDayLabel(startsAt, now)} · Curtain up`}</p>
            <p className="font-display text-numeral text-gold">
              {timeLabel(startsAt)}
            </p>
          </div>
        </div>
      </div>
      <div aria-hidden="true" className="holes" />
      <div className="grid gap-3.5 px-5 pt-3.5 pb-5">
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
          {yours > 0 && (
            <p className={`mr-auto ${label}`}>
              {yours === 1 ? "Your seat in gold" : "Your seats in gold"}
            </p>
          )}
          <button
            ref={expandRef}
            type="button"
            disabled={!hydrated}
            onClick={() => setExpanded(true)}
          >
            Expand map
          </button>
        </div>
        <div className="grid gap-3.5" onKeyDown={onEscape}>
          {/* Wider than the text by 4px a side: at 320px this keeps seats 24px
              apart (WCAG 2.5.8, Decision log "Seat map by touch"). */}
          <div ref={mapRef} className="seat-map-area -mx-1">
            {crop ? (
              <>
                <div className="seat-map-narrow">
                  <div className="seat-map-crop">
                    <SeatMapSvg
                      data={data}
                      name={name}
                      viewBox={crop}
                      seats={seatsInWindow(data.seats, crop)}
                      controls={controlSeats(data.seats, crop)}
                      bothEnds
                      {...selection}
                    />
                  </div>
                  <p className="mt-2 ml-1 text-small text-paper-muted">
                    Part of the hall around your seats.
                  </p>
                </div>
                <div className="seat-map-whole">{whole}</div>
              </>
            ) : (
              whole
            )}
          </div>
          <SeatDetailsPanel state={state} onClose={close} onRetry={retry} />
        </div>
        <div aria-hidden="true" className="holes -mx-5" />
        <ul className="flex flex-wrap gap-x-4.5 gap-y-2">
          {LEGEND.map(({ text, seat, ring }) => (
            <li key={text} className={`flex items-center gap-1.5 ${label}`}>
              <svg
                aria-hidden="true"
                viewBox="-22 -22 44 44"
                className="size-6.5"
              >
                <g className={`seat seat-${seat.state}`}>
                  <SeatShape seat={seat} />
                  {ring === "selected" && <SelectedRing />}
                  {ring === "focus" && <FocusRing />}
                </g>
              </svg>
              {text}
            </li>
          ))}
        </ul>
      </div>
      {/* Outside the element with onEscape: in the dialog, Escape is the
          dialog's. */}
      {expanded && (
        <SeatMapDialog
          data={data}
          state={state}
          mapRef={dialogMapRef}
          onClose={onDialogClose}
          onCloseDetails={close}
          onRetry={retry}
        >
          <SeatMapSvg
            data={data}
            name={name}
            viewBox={data.hall.layout.viewBox}
            seats={data.seats}
            controls={controlSeats(data.seats, null)}
            bothEnds={false}
            expanded
            {...selection}
          />
        </SeatMapDialog>
      )}
    </figure>
  );
}
