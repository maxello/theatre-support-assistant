// Date and price labels for playbill tool output (SPEC §6.2; Decision log
// "Dates in playbill answers"). Formatted in code, in London time, relative
// to the turn's `now`; the model quotes them and never names dates itself.

import { addDays, londonDay } from "@/db/seed/london-time";
import { THEATRE_TIME_ZONE } from "../settings";

// A calendar day's own parts: the day string is read as a UTC date.
const DAY_PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  weekday: "long",
  day: "numeric",
  month: "long",
});

const LONDON_TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: THEATRE_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

// "Saturday 12 December", plus the year when it is not today's year.
export function dayText(day: string, today: string): string {
  const parts: Record<string, string> = {};
  for (const part of DAY_PARTS.formatToParts(new Date(`${day}T12:00:00Z`))) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  const text = `${parts.weekday} ${parts.day} ${parts.month}`;
  const year = day.slice(0, 4);
  return year === today.slice(0, 4) ? text : `${text} ${year}`;
}

// "Today" or "Tomorrow" for those London days, else null.
export function relativeDay(day: string, today: string): string | null {
  if (day === today) return "Today";
  if (day === addDays(today, 1)) return "Tomorrow";
  return null;
}

// The day text with "Today, " or "Tomorrow, " before it when it applies.
function dayLabel(day: string, today: string): string {
  const relative = relativeDay(day, today);
  const prefix = relative ? `${relative}, ` : "";
  return `${prefix}${dayText(day, today)}`;
}

// "Saturday 12 December, 19:30"; "Today, " / "Tomorrow, " before it when
// the London day is today or tomorrow; the year when it is not now's year.
export function whenLabel(startsAt: Date, now: Date): string {
  const today = londonDay(now);
  return `${dayLabel(londonDay(startsAt), today)}, ${LONDON_TIME.format(startsAt)}`;
}

// "Saturday 5 December to Sunday 6 December", or one day; the same
// Today/Tomorrow and year rules, the relative word on the first day only.
// Days are "YYYY-MM-DD" (London).
export function rangeLabel(fromDay: string, toDay: string, now: Date): string {
  const today = londonDay(now);
  const from = dayLabel(fromDay, today);
  return fromDay === toDay ? from : `${from} to ${dayText(toDay, today)}`;
}

// "£22", or "£22.50" when the pence are not zero.
export function priceLabel(pence: number): string {
  const pounds = Math.floor(pence / 100);
  const rest = pence % 100;
  return rest === 0
    ? `£${pounds}`
    : `£${pounds}.${String(rest).padStart(2, "0")}`;
}

// The seed's price zone keys and their words (US-7b ticket card, US-8a
// get_seat_info).
const PRICE_ZONE_LABELS = new Map<string, string>([
  ["stalls-front", "Front stalls"],
  ["stalls-rear", "Rear stalls"],
  ["studio-front", "Front studio"],
  ["studio-rear", "Rear studio"],
  ["balcony", "Balcony"],
]);

// "Front stalls" for "stalls-front"; null for a key the seed does not use.
export function zoneLabel(key: string): string | null {
  return PRICE_ZONE_LABELS.get(key) ?? null;
}

// The event card's day word (US-6b, DESIGN.md §5.6): "Today" or "Tomorrow"
// alone, otherwise "Saturday 12 December" with the same year rule.
export function cardDayLabel(startsAt: Date, now: Date): string {
  const day = londonDay(startsAt);
  const today = londonDay(now);
  return relativeDay(day, today) ?? dayText(day, today);
}

// When a support ticket was logged (US-15b): "Today", "Yesterday", otherwise
// "Saturday 12 December" with the same year rule. London days, no time.
export function createdLabel(createdAt: Date, now: Date): string {
  const day = londonDay(createdAt);
  const today = londonDay(now);
  if (day === today) return "Today";
  if (addDays(day, 1) === today) return "Yesterday";
  return dayText(day, today);
}

// The London time of an instant, 24-hour: "19:30".
export function timeLabel(startsAt: Date): string {
  return LONDON_TIME.format(startsAt);
}
