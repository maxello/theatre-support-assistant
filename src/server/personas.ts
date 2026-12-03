// Persona cards for the login screen, generated from event tickets
// (SPEC §3.3): valid upcoming tickets (count, nearest show, hall, London
// date/time) and returned upcoming tickets (Decision log 2026-12-03).
// Personas are selected by persona_key a/b/c, never by role.

import type { PrismaClient } from "@/generated/prisma/client";

export const PERSONA_KEYS = ["a", "b", "c"] as const;
export type PersonaKey = (typeof PERSONA_KEYS)[number];

export interface PersonaTicket {
  status: "valid" | "returned";
  eventTitle: string;
  eventStartsAt: Date;
  eventStatus: "scheduled" | "cancelled";
  hallName: string;
}

export interface PersonaCard {
  personaKey: PersonaKey;
  displayName: string;
  description: string;
}

const showTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

const show = (t: PersonaTicket) =>
  `${t.eventTitle} · ${t.hallName} · ${showTime.format(t.eventStartsAt)}`;

const sameShow = (x: PersonaTicket, y: PersonaTicket) =>
  x.eventTitle === y.eventTitle &&
  x.hallName === y.hallName &&
  x.eventStartsAt.getTime() === y.eventStartsAt.getTime();

// "2 tickets for <show>" for one show; "3 tickets, next: <show>" otherwise.
function part(tickets: PersonaTicket[], word: string): string | null {
  if (tickets.length === 0) return null;
  const [nearest] = tickets;
  const count = plural(tickets.length, word);
  return tickets.every((t) => sameShow(t, nearest))
    ? `${count} for ${show(nearest)}`
    : `${count}, next: ${show(nearest)}`;
}

export function buildPersonaDescription(
  tickets: PersonaTicket[],
  now: Date,
): string {
  const upcoming = tickets
    .filter((t) => t.eventStatus === "scheduled" && t.eventStartsAt > now)
    .sort((x, y) => x.eventStartsAt.getTime() - y.eventStartsAt.getTime());
  const valid = part(
    upcoming.filter((t) => t.status === "valid"),
    "ticket",
  );
  const returned = part(
    upcoming.filter((t) => t.status === "returned"),
    "returned ticket",
  );

  if (valid && returned) return `${valid}; ${returned}`;
  if (valid) return valid;
  if (returned) return `No valid tickets; ${returned}`;
  return "No upcoming tickets";
}

export async function loadPersonaCards(
  db: PrismaClient,
  now: Date,
): Promise<PersonaCard[]> {
  const users = await db.user.findMany({
    where: { personaKey: { in: [...PERSONA_KEYS] } },
    include: {
      eventTickets: {
        where: { event: { startsAt: { gt: now } } },
        include: { event: { include: { hall: true } } },
      },
    },
  });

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
        description: buildPersonaDescription(tickets, now),
      },
    ];
  });
}
