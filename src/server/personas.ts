// Guest stubs for the login screen (SPEC §3.3; DESIGN.md §5.12 "Data
// rules"): structured data computed in code from event tickets, never from
// model text. Only upcoming, not cancelled shows count, for valid and
// returned tickets alike (Decision log "Returned tickets in descriptions").
// Times are worded relative to `now`, in London time (Decision log "Persona
// card dates"). Personas are selected by persona_key a/b/c, never by role;
// the operator by persona_key "operator". The open support tickets line
// (US-15b) counts the signed-in persona's own ones in this browser, and the
// seed templates for the others.

import { addDays, londonDay } from "@/db/seed/london-time";
import { dayText, relativeDay, timeLabel } from "@/agent/tools/labels";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  countUnresolvedSupportTickets,
  countUnresolvedTemplates,
} from "./support-tickets";

export const PERSONA_KEYS = ["a", "b", "c"] as const;
export type PersonaKey = (typeof PERSONA_KEYS)[number];

export interface PersonaTicket {
  status: "valid" | "returned";
  eventTitle: string;
  eventStartsAt: Date;
  eventStatus: "scheduled" | "cancelled";
  hallName: string;
}

// The stub below a persona's tear line. Code picks every word and plural.
export interface PersonaStub {
  count: number;
  countLabel: string;
  show: { title: string; hallName: string; when: string } | null;
  extraLines: string[];
}

export interface PersonaCard {
  personaKey: PersonaKey;
  displayName: string;
  initials: string;
  stub: PersonaStub;
}

export interface OperatorCard {
  displayName: string;
  initials: string;
}

// The weekday of a "YYYY-MM-DD" calendar day: "Saturday".
const WEEKDAY = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  weekday: "long",
});

// "Today, 19:30", "Tomorrow, 19:30", "This Sunday, 15:00" for 2 to 6 London
// days ahead, otherwise "Saturday 8 January, 19:30" (with the year when it
// is not now's year).
export function personaWhenLabel(startsAt: Date, now: Date): string {
  const today = londonDay(now);
  const day = londonDay(startsAt);
  let label = relativeDay(day, today);
  if (!label) {
    const thisWeek = [2, 3, 4, 5, 6].some((n) => addDays(today, n) === day);
    label = thisWeek
      ? `This ${WEEKDAY.format(new Date(`${day}T12:00:00Z`))}`
      : dayText(day, today);
  }
  return `${label}, ${timeLabel(startsAt)}`;
}

// First letter of the first and the last word: "Emma Carter" → "EC".
export function monogramInitials(displayName: string): string {
  const words = displayName.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  const first = words[0];
  const last = words[words.length - 1];
  const letters = words.length === 1 ? [first] : [first, last];
  return letters
    .map((word) => [...word][0])
    .join("")
    .toUpperCase();
}

const sameShow = (x: PersonaTicket, y: PersonaTicket) =>
  x.eventTitle === y.eventTitle &&
  x.hallName === y.hallName &&
  x.eventStartsAt.getTime() === y.eventStartsAt.getTime();

const plural = (count: number, word: string) =>
  count === 1 ? word : `${word}s`;

// Count, label and nearest show of a non-empty, sorted group of tickets.
function group(
  tickets: PersonaTicket[],
  word: string,
  now: Date,
): Omit<PersonaStub, "extraLines"> {
  const [nearest] = tickets;
  const oneShow = tickets.every((t) => sameShow(t, nearest));
  const label = plural(tickets.length, word);
  return {
    count: tickets.length,
    countLabel: oneShow ? label : `${label} · next show`,
    show: {
      title: nearest.eventTitle,
      hallName: nearest.hallName,
      when: personaWhenLabel(nearest.eventStartsAt, now),
    },
  };
}

export function buildPersonaStub(
  tickets: PersonaTicket[],
  now: Date,
  openSupportTickets = 0,
): PersonaStub {
  const supportLines =
    openSupportTickets > 0
      ? [
          `Also ${openSupportTickets} ${plural(openSupportTickets, "open support ticket")}`,
        ]
      : [];
  const upcoming = tickets
    .filter((t) => t.eventStatus === "scheduled" && t.eventStartsAt > now)
    .sort((x, y) => x.eventStartsAt.getTime() - y.eventStartsAt.getTime());
  const valid = upcoming.filter((t) => t.status === "valid");
  const returned = upcoming.filter((t) => t.status === "returned");

  if (valid.length > 0) {
    const extraLines =
      returned.length > 0
        ? [
            `Also ${returned.length} ${plural(returned.length, "returned ticket")}`,
          ]
        : [];
    return {
      ...group(valid, "ticket", now),
      extraLines: [...extraLines, ...supportLines],
    };
  }
  if (returned.length > 0) {
    return {
      ...group(returned, "returned ticket", now),
      extraLines: supportLines,
    };
  }
  return {
    count: 0,
    countLabel: "tickets",
    show: null,
    extraLines: supportLines,
  };
}

// `customer` is the signed-in customer's user and visitor, from the session.
export async function loadPersonaCards(
  db: PrismaClient,
  now: Date,
  customer?: { userId: string; visitorId: string } | null,
): Promise<PersonaCard[]> {
  const [users, templates, ownCount] = await Promise.all([
    db.user.findMany({
      where: { personaKey: { in: [...PERSONA_KEYS] } },
      include: {
        eventTickets: {
          where: { event: { startsAt: { gt: now } } },
          include: { event: { include: { hall: true } } },
        },
      },
    }),
    countUnresolvedTemplates(db),
    customer ? countUnresolvedSupportTickets(db, { ...customer, now }) : 0,
  ]);

  return PERSONA_KEYS.flatMap((key) => {
    const user = users.find((u) => u.personaKey === key);
    if (!user) return [];
    const tickets: PersonaTicket[] = user.eventTickets.map((t) => ({
      status: t.status,
      eventTitle: t.event.title,
      eventStartsAt: t.event.startsAt,
      eventStatus: t.event.status,
      hallName: t.event.hall.name,
    }));
    return [
      {
        personaKey: key,
        displayName: user.displayName,
        initials: monogramInitials(user.displayName),
        stub: buildPersonaStub(
          tickets,
          now,
          user.id === customer?.userId
            ? ownCount
            : (templates.get(user.id) ?? 0),
        ),
      },
    ];
  });
}

// The demo operator (SPEC §3.3: "Sam Reed"), or null when the user is
// missing; the login screen then shows no operator stub.
export async function loadOperatorCard(
  db: PrismaClient,
): Promise<OperatorCard | null> {
  const user = await db.user.findUnique({
    where: { personaKey: "operator" },
    select: { displayName: true },
  });
  if (!user) return null;
  return {
    displayName: user.displayName,
    initials: monogramInitials(user.displayName),
  };
}
