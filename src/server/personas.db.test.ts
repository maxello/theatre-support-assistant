import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { planSeed } from "@/db/seed/plan";
import {
  buildPersonaStub,
  loadPersonaCards,
  type PersonaStub,
  type PersonaTicket,
} from "./personas";

// US-3b: persona login stubs (US-21b) follow the data after a reseed at a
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

async function stubOfA(now: Date): Promise<PersonaStub | undefined> {
  const cards = await loadPersonaCards(getDb(), now);
  return cards.find((c) => c.personaKey === "a")?.stub;
}

describe("persona stubs after a reseed (US-3b, AC3)", () => {
  it(
    "persona A's stub names the nearest show planned for each now",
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

      const expected1 = buildPersonaStub(planned1, NOW1);
      const expected2 = buildPersonaStub(planned2, NOW2);
      expect(expected2).not.toEqual(expected1);

      await applySeed(getDb(), NOW1);
      expect(await stubOfA(NOW1)).toEqual(expected1);

      await applySeed(getDb(), NOW2);
      expect(await stubOfA(NOW2)).toEqual(expected2);
    },
  );
});

// US-15b AC7, AC8 (Decision log "US-15b details" (3), "US-15b plan
// decisions" (5)): the open support tickets line.
describe(
  "open support tickets on the cards (US-15b)",
  { timeout: TIMEOUT },
  () => {
    const HOUR = 60 * 60 * 1000;
    const ids = {} as Record<"a" | "b" | "c", string>;
    const visitors: string[] = [];
    // Subjects of PC6's extra templates.
    const TAG = "us15b-cards-";

    // Copies first: they hold a restricting reference to their template.
    async function deleteTaggedTemplates() {
      const tagged = { isSeed: true, subject: { startsWith: TAG } };
      await getDb().supportTicket.deleteMany({ where: { seedSource: tagged } });
      await getDb().supportTicket.deleteMany({ where: tagged });
    }

    beforeAll(async () => {
      // Leftovers of an interrupted run.
      await deleteTaggedTemplates();
      await applySeed(getDb(), NOW2);
      for (const key of ["a", "b", "c"] as const) {
        ids[key] = (
          await getDb().user.findUniqueOrThrow({ where: { personaKey: key } })
        ).id;
      }
    }, TIMEOUT);

    afterAll(async () => {
      await getDb().demoVisitor.deleteMany({ where: { id: { in: visitors } } });
    }, TIMEOUT);

    async function createVisitor() {
      const id = randomUUID();
      visitors.push(id);
      await getDb().demoVisitor.create({
        data: { id, createdAt: NOW2, lastActiveAt: NOW2 },
      });
      return id;
    }

    const CONTENT = {
      category: "other" as const,
      subject: "A request",
      summaryEn: "Summary.",
      originalText: "Original.",
      createdAt: NOW2,
    };

    // A conversation with one support ticket per status.
    async function logTickets(
      userId: string,
      visitorId: string,
      statuses: ("open" | "in_progress" | "resolved")[],
      lastActiveAt: Date = NOW2,
    ) {
      const conversation = await getDb().conversation.create({
        data: { userId, visitorId, createdAt: lastActiveAt, lastActiveAt },
      });
      await getDb().supportTicket.createMany({
        data: statuses.map((status) => ({
          ...CONTENT,
          userId,
          visitorId,
          conversationId: conversation.id,
          idempotencyKey: randomUUID(),
          status,
        })),
      });
    }

    async function addCopy(
      visitorId: string,
      status: "open" | "resolved" = "open",
    ) {
      const template = await getDb().supportTicket.findFirst({
        where: { isSeed: true, userId: ids.b },
      });
      expect(template, "James's template").not.toBeNull();
      await getDb().supportTicket.create({
        data: {
          ...CONTENT,
          userId: ids.b,
          visitorId,
          seedSourceId: template!.id,
          lastActiveAt: NOW2,
          status,
        },
      });
    }

    // The last extra line of each card: a, b, c.
    async function lines(
      customer?: { userId: string; visitorId: string } | null,
    ) {
      const cards = await loadPersonaCards(getDb(), NOW2, customer);
      expect(cards.map((c) => c.personaKey)).toEqual(["a", "b", "c"]);
      return cards.map((c) => c.stub.extraLines.at(-1) ?? null);
    }

    const ONE = "Also 1 open support ticket";
    const several = (n: number) => `Also ${n} open support tickets`;

    it("PC1: nobody signed in: the number of each persona's templates", async () => {
      expect(await lines()).toEqual([null, ONE, null]);
      expect(await lines(null)).toEqual([null, ONE, null]);
    });

    it("PC2: James signed in: chat tickets and the copy together, resolved ones not counted", async () => {
      const visitorId = await createVisitor();
      await addCopy(visitorId);
      await logTickets(ids.b, visitorId, ["open", "in_progress", "resolved"]);
      expect(await lines({ userId: ids.b, visitorId })).toEqual([
        null,
        several(3),
        null,
      ]);
    });

    it("PC3: James signed in with nothing unresolved: no line, the template is not counted", async () => {
      const visitorId = await createVisitor();
      await addCopy(visitorId, "resolved");
      expect(await lines({ userId: ids.b, visitorId })).toEqual([
        null,
        null,
        null,
      ]);
    });

    it("PC4: any signed-in persona has the line; the others keep their templates", async () => {
      const visitorId = await createVisitor();
      await logTickets(ids.c, visitorId, ["open"]);
      expect(await lines({ userId: ids.c, visitorId })).toEqual([
        null,
        ONE,
        ONE,
      ]);
    });

    it("PC5: another visitor's, another persona's and an expired conversation's support tickets are not counted", async () => {
      const visitorId = await createVisitor();
      const other = await createVisitor();
      await logTickets(ids.a, visitorId, ["open", "open"]);
      await logTickets(ids.a, other, ["open"]);
      await logTickets(ids.c, visitorId, ["open"]);
      await logTickets(
        ids.a,
        visitorId,
        ["open"],
        new Date(NOW2.getTime() - HOUR),
      );
      expect(await lines({ userId: ids.a, visitorId })).toEqual([
        several(2),
        ONE,
        null,
      ]);
    });

    it("PC6: a persona that is not signed in counts unresolved templates only", async () => {
      try {
        await getDb().supportTicket.createMany({
          data: (["resolved", "in_progress"] as const).map((status) => ({
            ...CONTENT,
            userId: ids.c,
            subject: `${TAG}${status}`,
            isSeed: true,
            status,
          })),
        });
        expect(await lines()).toEqual([null, ONE, ONE]);
      } finally {
        await deleteTaggedTemplates();
      }
    });
  },
);
