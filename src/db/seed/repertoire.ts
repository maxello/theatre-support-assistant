// Repertoire rule (SPEC §3.5): the shows on a London calendar day follow from
// its weekday and its week, never from a list of dates. The same day always
// gives the same shows.

import type { HallKey } from "./halls";
import { weekday } from "./london-time";

// Genres of the repertoire, shared with the agent tools (US-6a).
export const GENRES = ["drama", "comedy", "family", "new writing"] as const;
export type Genre = (typeof GENRES)[number];

export interface Show {
  hallKey: HallKey;
  // Local London time, "HH:MM".
  time: string;
  title: string;
  genre: Genre;
  description: string;
}

interface Production {
  title: string;
  genre: Genre;
  description: string;
}

const MAIN_HALL: Production[] = [
  {
    title: "The Lantern Keeper",
    genre: "drama",
    description:
      "A lighthouse keeper and a stranded sailor wait out a storm that changes both of them.",
  },
  {
    title: "A Winter's Ledger",
    genre: "comedy",
    description:
      "A small-town accountant discovers the books don't balance, and neither does anyone else.",
  },
  {
    title: "Salt and Iron",
    genre: "drama",
    description:
      "Three generations of a shipbuilding family face the closing of the yard.",
  },
  {
    title: "The Glass Orchard",
    genre: "family",
    description:
      "Two children follow a talking fox into an orchard where the fruit is made of glass.",
  },
];

const STUDIO: Production[] = [
  {
    title: "Two Chairs, One Window",
    genre: "drama",
    description:
      "An old married couple relive fifty years from the same two chairs.",
  },
  {
    title: "Small Hours",
    genre: "new writing",
    description:
      "A night-shift radio host takes one call too many. A new play, staged in the round.",
  },
  {
    title: "The Cartographer's Daughter",
    genre: "drama",
    description:
      "A daughter retraces her father's last unfinished map, one village at a time.",
  },
];

// Weeks in each production's run, per hall.
const MAIN_HALL_RUN_WEEKS = 3;
const STUDIO_RUN_WEEKS = 2;

// Performances per ISO weekday (Monday = 1 … Sunday = 7). Monday, Tuesday
// and Thursday are dark.
const SCHEDULE: Record<number, { hallKey: HallKey; time: string }[]> = {
  3: [{ hallKey: "small", time: "19:45" }],
  5: [{ hallKey: "large", time: "19:30" }],
  6: [
    { hallKey: "large", time: "14:30" },
    { hallKey: "large", time: "19:30" },
  ],
  7: [{ hallKey: "small", time: "15:00" }],
};

const DAY = 24 * 60 * 60 * 1000;

// Index of the Monday-based week that contains the day. Week 0 starts on
// the Monday before 1970-01-01 (Unix day 0 is a Thursday, hence the +3).
function weekIndex(day: string): number {
  const unixDay = Math.round(Date.parse(`${day}T00:00:00Z`) / DAY);
  return Math.floor((unixDay + 3) / 7);
}

export function showsOnDay(day: string): Show[] {
  const week = weekIndex(day);
  return (SCHEDULE[weekday(day)] ?? []).map(({ hallKey, time }) => {
    const production =
      hallKey === "large"
        ? MAIN_HALL[Math.floor(week / MAIN_HALL_RUN_WEEKS) % MAIN_HALL.length]
        : STUDIO[Math.floor(week / STUDIO_RUN_WEEKS) % STUDIO.length];
    return { hallKey, time, ...production };
  });
}
