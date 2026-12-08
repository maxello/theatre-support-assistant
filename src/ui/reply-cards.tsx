// The cards under a reply (US-6b, US-7b; DESIGN.md §4: 12px apart), in
// stored order, as named lists in the log; never announced (SPEC §9.1).
// Consecutive event cards form "Performances", consecutive ticket cards
// "Your tickets" (cardRuns). Seat map cards belong to the tickets run but
// are not rendered until US-7c. Keys are the card's index in the message
// (cards are immutable snapshots).

import type { CardEvent } from "@/agent/events";
import { cardRuns } from "./card-runs";
import { EventCard } from "./event-card";
import { TicketCard } from "./ticket-card";

const list = "mt-3 flex flex-col gap-3";

export function ReplyCards({
  cards,
  now,
}: {
  cards: readonly CardEvent[];
  now: Date;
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
    const tickets = run.items.flatMap(({ index, card }) =>
      card.kind === "ticket" ? [{ index, data: card.data }] : [],
    );
    if (tickets.length === 0) return null;
    return (
      <ul key={first} aria-label="Your tickets" className={list}>
        {tickets.map(({ index, data }) => (
          <li key={index}>
            <TicketCard data={data} now={now} />
          </li>
        ))}
      </ul>
    );
  });
}
