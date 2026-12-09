// The seat map card (SPEC §9.1, §9.2 item 3; DESIGN.md §5.1, §5.8; Decision
// log "Seat map on phones", "US-7c details"): a static SVG of the hall from
// the stored `seat_map` snapshot only. Two views: the crop around the
// customer's seats on a narrow map area, the whole hall from 480px; a
// container query picks one (no script, so the server and the first client
// render match), and the other is `display: none` (out of the accessibility
// tree). Every text is React text (escaped). Seats are named images, not
// focusable or clickable (US-8 adds selection and the keyboard).

import { useId } from "react";
import type { SeatMapCardData, SeatMapSeat } from "@/agent/events";
import { cardDayLabel, timeLabel } from "@/agent/tools/labels";
import {
  cropWindow,
  rowLabels,
  seatMark,
  seatName,
  seatsInWindow,
  sectionLabels,
  stageLabelPoint,
  stagePath,
  type ViewBox,
} from "./seat-map-geometry";

const label = "text-label text-paper-muted uppercase";

const fmt = (v: number) => String(Math.round(v * 100) / 100 + 0);
const viewBoxOf = (vb: ViewBox) =>
  [vb.x, vb.y, vb.width, vb.height].map(fmt).join(" ");

// One seat's mark at the origin, in its state's class.
function SeatShape({
  seat,
}: {
  seat: Pick<SeatMapSeat, "state" | "isWheelchair" | "angle">;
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
      {mark.dot && <circle className="seat-dot" r={3} />}
    </>
  );
}

interface SeatMapSvgProps {
  data: SeatMapCardData;
  name: string;
  viewBox: ViewBox;
  seats: readonly SeatMapSeat[];
  bothEnds: boolean;
}

function SeatMapSvg({ data, name, viewBox, seats, bothEnds }: SeatMapSvgProps) {
  const { layout } = data.hall;
  const [sx, sy] = stageLabelPoint(layout.stage.points);
  return (
    <svg
      role="group"
      aria-label={name}
      viewBox={viewBoxOf(viewBox)}
      className="seat-map-svg"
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
      {seats.map((seat) => (
        <g
          key={`${seat.section}:${seat.row}:${seat.number}`}
          role="img"
          aria-label={seatName(seat)}
          className={`seat seat-${seat.state}`}
          transform={`translate(${fmt(seat.x)} ${fmt(seat.y)})`}
        >
          <SeatShape seat={seat} />
        </g>
      ))}
    </svg>
  );
}

const LEGEND: {
  text: string;
  seat: Pick<SeatMapSeat, "state" | "isWheelchair" | "angle">;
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
];

interface SeatMapCardProps {
  data: SeatMapCardData;
  // The instant "Today" and "Tomorrow" are worded against.
  now: Date;
}

export function SeatMapCard({ data, now }: SeatMapCardProps) {
  const titleId = useId();
  const startsAt = new Date(data.event.startsAt);
  const name = `${data.hall.name} seat map for ${data.event.title}`;
  const yours = data.seats.filter((s) => s.state === "yours").length;
  const crop = cropWindow(data.hall.layout, data.seats);
  const whole = (
    <SeatMapSvg
      data={data}
      name={name}
      viewBox={data.hall.layout.viewBox}
      seats={data.seats}
      bothEnds={false}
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
        {yours > 0 && (
          <p className={label}>
            {yours === 1 ? "Your seat in gold" : "Your seats in gold"}
          </p>
        )}
        <div className="seat-map-area">
          {crop ? (
            <>
              <div className="seat-map-narrow">
                <div className="seat-map-crop">
                  <SeatMapSvg
                    data={data}
                    name={name}
                    viewBox={crop}
                    seats={seatsInWindow(data.seats, crop)}
                    bothEnds
                  />
                </div>
                <p className="mt-2 text-small text-paper-muted">
                  Part of the hall around your seats.
                </p>
              </div>
              <div className="seat-map-whole">{whole}</div>
            </>
          ) : (
            whole
          )}
        </div>
        <div aria-hidden="true" className="holes -mx-5" />
        <ul className="flex flex-wrap gap-x-4.5 gap-y-2">
          {LEGEND.map(({ text, seat }) => (
            <li key={text} className={`flex items-center gap-1.5 ${label}`}>
              <svg
                aria-hidden="true"
                viewBox="-22 -22 44 44"
                className="size-6.5"
              >
                <g className={`seat seat-${seat.state}`}>
                  <SeatShape seat={seat} />
                </g>
              </svg>
              {text}
            </li>
          ))}
        </ul>
      </div>
    </figure>
  );
}
