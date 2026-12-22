// Times in the operator panel (US-17b; Decision log "US-17b details" (5),
// "US-17b plan answers" (4), (5) and the red test review's change to (4)):
// relative words for "Opened" and "Resolved", clock times in the theatre's
// time zone. Computed by code, with `now` injected; days are London days.

const ZONE = "Europe/London";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const DAY_PARTS = new Intl.DateTimeFormat("en-CA", {
  timeZone: ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const CLOCK = new Intl.DateTimeFormat("en-GB", {
  timeZone: ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const CLOCK_SECONDS = new Intl.DateTimeFormat("en-GB", {
  timeZone: ZONE,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const DATE = new Intl.DateTimeFormat("en-GB", {
  timeZone: ZONE,
  day: "numeric",
  month: "short",
});

// A London calendar day as a day number, so days can be subtracted.
function londonDay(date: Date): number {
  const [year, month, day] = DAY_PARTS.format(date).split("-").map(Number);
  return Date.UTC(year, month - 1, day) / (24 * HOUR);
}

const plural = (n: number, word: string) =>
  `${n} ${word}${n === 1 ? "" : "s"} ago`;

export function relativeTime(instant: string, now: string): string {
  const then = new Date(instant);
  const current = new Date(now);
  const diff = current.getTime() - then.getTime();
  if (diff < MINUTE) return "just now";
  // Under one hour: minutes, even across a London midnight.
  if (diff < HOUR) return plural(Math.floor(diff / MINUTE), "minute");
  const days = londonDay(current) - londonDay(then);
  if (days <= 0) return plural(Math.floor(diff / HOUR), "hour");
  if (days === 1) return "yesterday";
  if (days <= 6) return `${days} days ago`;
  return `on ${DATE.format(then)}`;
}

export function londonClock(instant: string): string {
  return CLOCK.format(new Date(instant));
}

export function londonClockSeconds(instant: string): string {
  return CLOCK_SECONDS.format(new Date(instant));
}
