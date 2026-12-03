import { describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { planSeed } from "@/db/seed/plan";
import {
  buildPersonaDescription,
  loadPersonaCards,
  type PersonaTicket,
} from "./personas";

// US-3b: persona login descriptions follow the data after a reseed at a
// later `now` (SPEC §3.3, §3.5). Expectations come from the seed plan for
// each instant, never from hard-coded titles or dates. The file leaves
// theatre_test seeded at NOW2.

const DAY = 24 * 60 * 60 * 1000;
const NOW1 = new Date("2027-01-13T12:00:00Z");
const NOW2 = new Date(NOW1.getTime() + 10 * DAY);
const TIMEOUT = 120_000;

// Persona A's planned tickets as the cards see them.
function plannedTicketsOfA(now: Date): PersonaTicket[] {
  const plan = planSeed(now);
  const hallName = new Map(plan.halls.map((h) => [h.key, h.name]));
  const eventByKey = new Map(plan.events.map((e) => [e.stableKey, e]));
  return plan.tickets
    .filter((t) => t.userKey === "a")
    .map((t) => {
      const event = eventByKey.get(t.eventStableKey)!;
      return {
        status: t.status,
        eventTitle: event.title,
        eventStartsAt: event.startsAt,
        eventStatus: event.status,
        hallName: hallName.get(event.hallKey)!,
      };
    });
}

async function descriptionOfA(now: Date): Promise<string | undefined> {
  const cards = await loadPersonaCards(getDb(), now);
  return cards.find((c) => c.personaKey === "a")?.description;
}

describe("persona descriptions after a reseed (US-3b, AC3)", () => {
  it(
    "persona A's description names the nearest show planned for each now",
    { timeout: TIMEOUT },
    async () => {
      const planned1 = plannedTicketsOfA(NOW1);
      const planned2 = plannedTicketsOfA(NOW2);
      // Precondition: the two instants give persona A different shows.
      expect(planned1.length).toBeGreaterThan(0);
      expect(planned2.length).toBeGreaterThan(0);
      expect(planned2[0].eventStartsAt.getTime()).not.toBe(
        planned1[0].eventStartsAt.getTime(),
      );

      const expected1 = buildPersonaDescription(planned1, NOW1);
      const expected2 = buildPersonaDescription(planned2, NOW2);
      expect(expected2).not.toBe(expected1);

      await applySeed(getDb(), NOW1);
      expect(await descriptionOfA(NOW1)).toBe(expected1);

      await applySeed(getDb(), NOW2);
      expect(await descriptionOfA(NOW2)).toBe(expected2);
    },
  );
});
