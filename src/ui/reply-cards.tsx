// The cards under a reply (US-6b, US-7b; DESIGN.md §4: 12px apart), in
// stored order, as named lists in the log; never announced (SPEC §9.1).
// Consecutive event cards form "Performances", consecutive ticket and seat
// map cards "Your tickets" (cardRuns), each card in its stored place (US-7c:
// a performance's map follows its tickets; a reply of maps only is a list
// of maps). Keys are the card's index in the message (cards are immutable
// snapshots).

import type { CardEvent } from "@/agent/events";
import { cardRuns } from "./card-runs";
import { EventCard } from "./event-card";
import { SeatMapCard } from "./seat-map-card";
import { TicketCard } from "./ticket-card";

const list = "mt-3 flex flex-col gap-3";

export function ReplyCards({
  cards,
  now,
  onUnauthorized,
}: {
  cards: readonly CardEvent[];
  now: Date;
  // The session has ended (a seat map's request got 401).
  onUnauthorized?: () => void;
}) {
  return cardRuns(cards).map((run) => {
    const first = run.items[0].index;
    if (run.kind === "performances") {
      return (
        <ul key={first} aria-label="Performances" className={list}>
          {run.items.map(({ index, card }) =>
            card.kind === "event" ? (
              <li key={index}>
                <EventCard data={card.data} now={now} />
              </li>
            ) : null,
          )}
        </ul>
      );
    }
    return (
      <ul key={first} aria-label="Your tickets" className={list}>
        {run.items.map(({ index, card }) =>
          card.kind === "ticket" ? (
            <li key={index}>
              <TicketCard data={card.data} now={now} />
            </li>
          ) : card.kind === "seat_map" ? (
            <li key={index}>
              <SeatMapCard
                data={card.data}
                now={now}
                onUnauthorized={onUnauthorized}
              />
            </li>
          ) : null,
        )}
      </ul>
    );
  });
}
