// The event card's words (US-6b, DESIGN.md §5.6, §10): formatted at render
// time from the stored instant and pence, relative to the given `now`, in
// London time, with the tool labels' wording (src/agent/tools/labels.ts).

import type { EventCardData } from "@/agent/events";
import { cardDayLabel, priceLabel, timeLabel } from "@/agent/tools/labels";

export interface EventCardView {
  // "Main Hall · drama" (upper-cased by CSS).
  label: string;
  // "Today", "Tomorrow" or "Saturday 12 December".
  day: string;
  // "19:30".
  time: string;
  // "£22" or "£22.50".
  price: string;
}

export function eventCardView(data: EventCardData, now: Date): EventCardView {
  const startsAt = new Date(data.startsAt);
  return {
    label: `${data.hall.name} · ${data.genre}`,
    day: cardDayLabel(startsAt, now),
    time: timeLabel(startsAt),
    price: priceLabel(data.priceFromPence),
  };
}
