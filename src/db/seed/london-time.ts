// London calendar days and local times (SPEC §3.5, Decision log "Seed date
// arithmetic"): a small helper on Date and Intl.DateTimeFormat with
// timeZone "Europe/London". No date library, no Temporal. Days are
// "YYYY-MM-DD" strings; times are "HH:MM" (24-hour, local London time).
// Nothing here depends on the host time zone.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const londonParts = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

// London wall-clock time of an instant, as if it were UTC (milliseconds).
function londonWallClock(instant: number): number {
  const parts: Record<string, number> = {};
  for (const part of londonParts.formatToParts(instant)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
}

function parseDay(day: string): [number, number, number] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (match) {
    const [year, month, date] = match.slice(1).map(Number);
    const check = new Date(Date.UTC(year, month - 1, date));
    if (
      check.getUTCFullYear() === year &&
      check.getUTCMonth() === month - 1 &&
      check.getUTCDate() === date
    ) {
      return [year, month, date];
    }
  }
  throw new Error(`Invalid calendar day: ${day}`);
}

function parseTime(time: string): [number, number] {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (match) {
    const [hour, minute] = match.slice(1).map(Number);
    if (hour < 24 && minute < 60) return [hour, minute];
  }
  throw new Error(`Invalid time: ${time}`);
}

function formatDay(utcMidnight: number): string {
  return new Date(utcMidnight).toISOString().slice(0, 10);
}

// The London calendar day of an instant.
export function londonDay(instant: Date): string {
  return formatDay(londonWallClock(instant.getTime()));
}

// The instant of a local London time on a calendar day. Throws for a time
// that does not exist (the spring-forward gap); for an ambiguous time (the
// autumn overlap) it returns the first occurrence (BST).
export function londonInstant(day: string, time: string): Date {
  const [year, month, date] = parseDay(day);
  const [hour, minute] = parseTime(time);
  const wall = Date.UTC(year, month - 1, date, hour, minute);

  // London's UTC offset is the one in force half a day before or after the
  // wanted time; try both and keep the instants whose wall clock matches.
  const matches = [wall - 12 * HOUR, wall + 12 * HOUR]
    .map((probe) => wall - (londonWallClock(probe) - probe))
    .filter((candidate) => londonWallClock(candidate) === wall);
  if (matches.length === 0) {
    throw new Error(`${day} ${time} does not exist in Europe/London`);
  }
  return new Date(Math.min(...matches));
}

// Calendar arithmetic on "YYYY-MM-DD" (no time zone involved).
export function addDays(day: string, days: number): string {
  const [year, month, date] = parseDay(day);
  return formatDay(Date.UTC(year, month - 1, date) + days * DAY);
}

// ISO weekday of a calendar day: Monday = 1 … Sunday = 7.
export function weekday(day: string): number {
  const [year, month, date] = parseDay(day);
  return ((new Date(Date.UTC(year, month - 1, date)).getUTCDay() + 6) % 7) + 1;
}
