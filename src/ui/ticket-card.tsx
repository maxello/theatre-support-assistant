// The ticket card (SPEC §9.1; DESIGN.md §5.1, §5.4, §5.7; Decision log
// "US-7b details"): a ticket on the pinstripe with a tear line and the seat
// stub, built from the stored card snapshot only. Every field is React text
// (escaped): no HTML, no markdown (SPEC §8.4). A returned ticket or a
// cancelled performance is worded and struck through, never colour alone.

import { useId, type ReactNode } from "react";
import type { TicketCardData } from "@/agent/events";
import { ticketCardView } from "./ticket-card-view";

const label = "text-label text-paper-muted uppercase";

// Struck through (2px) when `on`.
function Struck({ on, children }: { on: boolean; children: ReactNode }) {
  return on ? <s className="decoration-2">{children}</s> : children;
}

interface TicketCardProps {
  data: TicketCardData;
  // The instant "Today" and "Tomorrow" are worded against.
  now: Date;
}

export function TicketCard({ data, now }: TicketCardProps) {
  const titleId = useId();
  const view = ticketCardView(data, now);
  return (
    <article aria-labelledby={titleId} className="surface card">
      <div className="p-5 pb-4">
        <div className="hdr">
          <div className="hdr-l">
            <p className={label}>{view.hall}</p>
            <p className="font-script text-script text-gold">Admit one</p>
            <h2 id={titleId} className="text-title wrap-break-word">
              {data.event.title}
            </h2>
          </div>
          <div className="hdr-r">
            <p className={label}>{`${view.day} · Curtain up`}</p>
            <p className="font-display text-numeral text-gold">
              <Struck on={view.strikeTime}>{view.time}</Struck>
            </p>
          </div>
        </div>
        <dl className="mt-3.5 flex flex-wrap gap-x-6 gap-y-2">
          <div className="grid justify-items-start gap-2.5">
            <dt className={label}>Holder</dt>
            <dd className="font-semibold wrap-anywhere">{data.holderName}</dd>
          </div>
          <div className="grid justify-items-start gap-2.5">
            <dt className={label}>Status</dt>
            <dd>
              <span className="text-label border border-paper-muted px-2 uppercase">
                {view.status}
              </span>
            </dd>
          </div>
        </dl>
        {view.notes.length > 0 && (
          <div className="mt-3.5 grid gap-2">
            {view.notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </div>
        )}
      </div>
      <div aria-hidden="true" className="holes tear" />
      <div className="stub px-5 pt-3.5 pb-5">
        <p className={label}>Row</p>
        <p className={label}>Seat</p>
        <p className={`${label} text-right`}>{view.zone}</p>
        <p className="font-display text-numeral-sm">
          <Struck on={view.strikeStub}>{data.seat.row}</Struck>
        </p>
        <p className="font-display text-numeral-sm">
          <Struck on={view.strikeStub}>{data.seat.number}</Struck>
        </p>
        <p className="font-display text-heading text-right">
          <Struck on={view.strikeStub}>{view.price}</Struck>
        </p>
      </div>
    </article>
  );
}
