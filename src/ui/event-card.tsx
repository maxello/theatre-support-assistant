// The event card (SPEC §9.1; DESIGN.md §5.1, §5.6; Decision log "Playbill
// cards", "US-6b details"): a playbill on the pinstripe, built from the
// card's tool data only. Every field is React text (escaped): no HTML, no
// markdown (SPEC §8.4). No seat count (Decision log "Free seats in text").

import { useId } from "react";
import type { EventCardData } from "@/agent/events";
import { eventCardView } from "./event-card-view";
import { Flourish } from "./flourish";

const label = "text-label text-paper-muted uppercase";

interface EventCardProps {
  data: EventCardData;
  // The instant "Today" and "Tomorrow" are worded against.
  now: Date;
}

export function EventCard({ data, now }: EventCardProps) {
  const titleId = useId();
  const view = eventCardView(data, now);
  return (
    <article aria-labelledby={titleId} className="surface card p-5">
      <div className="hdr">
        <div className="hdr-l">
          <p className={label}>{view.label}</p>
          <p className="font-script text-script text-gold">Now showing</p>
          <h2
            id={titleId}
            className="text-display wrap-anywhere hyphens-auto @min-[480px]:wrap-break-word @min-[480px]:hyphens-manual"
          >
            {data.title}
          </h2>
        </div>
        <div className="hdr-r">
          <p className={label}>{`${view.day} · Curtain up`}</p>
          <p className="font-display text-numeral text-gold">{view.time}</p>
        </div>
      </div>
      <div className="mt-3.5">
        <Flourish />
      </div>
      <p className="mt-3.5 wrap-break-word">{data.description}</p>
      <div aria-hidden="true" className="holes -mx-5 my-3.5" />
      <div className="grid justify-items-start gap-2.5">
        <p className={label}>Seats from</p>
        <p className="font-display text-heading">{view.price}</p>
      </div>
    </article>
  );
}
