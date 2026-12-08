// The ticket card's words (US-7b; DESIGN.md §5.7, §10; Decision log "US-7b
// details"): formatted at render time from the stored snapshot, relative to
// the given `now`, in London time, with the tool labels' wording
// (src/agent/tools/labels.ts).

import type { TicketCardData } from "@/agent/events";
import { cardDayLabel, priceLabel, timeLabel } from "@/agent/tools/labels";

// The seed's price zone keys and their words; any other key shows "Price".
const PRICE_ZONE_LABELS = new Map<string, string>([
  ["stalls-front", "Front stalls"],
  ["stalls-rear", "Rear stalls"],
  ["studio-front", "Front studio"],
  ["studio-rear", "Rear studio"],
  ["balcony", "Balcony"],
]);

export function priceZoneLabel(key: string): string {
  return PRICE_ZONE_LABELS.get(key) ?? "Price";
}

const RETURNED_NOTE = "This ticket has been returned and is no longer valid.";
const CANCELLED_NOTE = "This performance has been cancelled.";

export interface TicketCardView {
  // The hall name (upper-cased by CSS).
  hall: string;
  // "Today", "Tomorrow" or "Saturday 12 December".
  day: string;
  // "19:30".
  time: string;
  // "£35" or "£22.50".
  price: string;
  // The price zone's words, or "Price".
  zone: string;
  // "Valid" or "Returned".
  status: string;
  // Sentences under the facts: returned first, then cancelled.
  notes: string[];
  // The time is struck through for a returned ticket or a cancelled show.
  strikeTime: boolean;
  // Row, seat and price are struck through for a returned ticket.
  strikeStub: boolean;
}

export function ticketCardView(
  data: TicketCardData,
  now: Date,
): TicketCardView {
  const startsAt = new Date(data.event.startsAt);
  const returned = data.status === "returned";
  const cancelled = data.event.status === "cancelled";
  const notes: string[] = [];
  if (returned) notes.push(RETURNED_NOTE);
  if (cancelled) notes.push(CANCELLED_NOTE);
  return {
    hall: data.hall.name,
    day: cardDayLabel(startsAt, now),
    time: timeLabel(startsAt),
    price: priceLabel(data.seat.pricePence),
    zone: priceZoneLabel(data.seat.priceZone),
    status: returned ? "Returned" : "Valid",
    notes,
    strikeTime: returned || cancelled,
    strikeStub: returned,
  };
}
