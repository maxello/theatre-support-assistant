import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { applySeed } from "@/db/seed/apply";
import { loadHandoffState, loadLatestConversation } from "./chat-history";

// US-5c: the chat page's history loader on theatre_test seeded from a fixed
// NOW (SPEC §3.4, §8.1; Decision log "Chat page behaviour"; plan D1-D6).
// Visitors, conversations and messages are inserted directly; deleting the
// visitors removes the rest (cascade).

const MINUTE = 60 * 1000;
const NOW = new Date("2027-01-13T12:00:00Z");
const TIMEOUT = 120_000;
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);

const visitors: string[] = [];
let emma: string;
let james: string;

async function newVisitor() {
  const id = randomUUID();
  await getDb().demoVisitor.create({
    data: { id, createdAt: NOW, lastActiveAt: NOW },
  });
  visitors.push(id);
  return id;
}

async function newConversation(
  userId: string,
  visitorId: string,
  lastActiveMinute: number,
) {
  const conversation = await getDb().conversation.create({
    data: {
      userId,
      visitorId,
      status: "bot",
      createdAt: at(0),
      lastActiveAt: at(lastActiveMinute),
    },
    select: { id: true },
  });
  return conversation.id;
}

async function addMessage(
  conversationId: string,
  role: "user" | "assistant" | "operator" | "notice",
  text: string,
  minute: number,
  id?: string,
) {
  const message = await getDb().message.create({
    data: {
      ...(id ? { id } : {}),
      conversationId,
      role,
      text,
      clientMessageId: role === "user" ? randomUUID() : null,
      createdAt: at(minute),
    },
    select: { id: true },
  });
  return message.id;
}

async function personaId(personaKey: string) {
  const user = await getDb().user.findUniqueOrThrow({
    where: { personaKey },
    select: { id: true },
  });
  return user.id;
}

beforeAll(async () => {
  await applySeed(getDb(), NOW);
  emma = await personaId("a");
  james = await personaId("b");
}, TIMEOUT);

afterAll(async () => {
  await getDb().demoVisitor.deleteMany({ where: { id: { in: visitors } } });
}, TIMEOUT);

describe("loadLatestConversation", () => {
  it(
    "D1: returns null without a conversation and creates none",
    async () => {
      const visitor = await newVisitor();
      const count = () =>
        getDb().conversation.count({ where: { visitorId: visitor } });
      expect(await count()).toBe(0);

      expect(
        await loadLatestConversation(getDb(), {
          userId: emma,
          visitorId: visitor,
          now: NOW,
        }),
      ).toBeNull();
      expect(await count()).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "D2: returns the pair's conversation with the latest activity",
    async () => {
      const visitor = await newVisitor();
      const older = await newConversation(emma, visitor, 5);
      const latest = await newConversation(emma, visitor, 10);
      await addMessage(older, "user", "Older question", 1);
      await addMessage(latest, "user", "Latest question", 2);

      const history = await loadLatestConversation(getDb(), {
        userId: emma,
        visitorId: visitor,
        now: NOW,
      });
      expect(history?.conversationId).toBe(latest);
      expect(history?.messages.map((m) => m.text)).toEqual(["Latest question"]);
    },
    TIMEOUT,
  );

  it(
    "D2: returns a conversation that has no messages yet",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(emma, visitor, 1);
      expect(
        await loadLatestConversation(getDb(), {
          userId: emma,
          visitorId: visitor,
          now: NOW,
        }),
      ).toEqual({ conversationId: conversation, messages: [] });
    },
    TIMEOUT,
  );

  it(
    "D3: orders messages by created_at, then id",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(emma, visitor, 10);
      // Inserted out of order; two rows share created_at and differ by id.
      const third = await addMessage(
        conversation,
        "user",
        "Third",
        3,
        "0193a6f0-0000-7000-8000-00000000d302",
      );
      const second = await addMessage(
        conversation,
        "assistant",
        "Second",
        3,
        "0193a6f0-0000-7000-8000-00000000d301",
      );
      const first = await addMessage(conversation, "user", "First", 1);
      const fourth = await addMessage(conversation, "assistant", "Fourth", 4);

      const history = await loadLatestConversation(getDb(), {
        userId: emma,
        visitorId: visitor,
        now: NOW,
      });
      expect(history).toEqual({
        conversationId: conversation,
        messages: [
          { id: first, role: "user", text: "First" },
          { id: second, role: "assistant", text: "Second" },
          { id: third, role: "user", text: "Third" },
          { id: fourth, role: "assistant", text: "Fourth" },
        ],
      });
    },
    TIMEOUT,
  );

  it(
    "D4: returns user, assistant, notice and operator rows in order (US-16b)",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(emma, visitor, 10);
      await addMessage(conversation, "user", "Question", 1);
      await addMessage(conversation, "assistant", "Answer", 2);
      await addMessage(conversation, "notice", "A notice", 3);
      await addMessage(conversation, "operator", "An operator reply", 4);

      const history = await loadLatestConversation(getDb(), {
        userId: emma,
        visitorId: visitor,
        now: NOW,
      });
      expect(history?.messages.map((m) => [m.role, m.text])).toEqual([
        ["user", "Question"],
        ["assistant", "Answer"],
        ["notice", "A notice"],
        ["operator", "An operator reply"],
      ]);
    },
    TIMEOUT,
  );

  it(
    "D5: never returns another visitor's conversation on the same persona",
    async () => {
      const owner = await newVisitor();
      const other = await newVisitor();
      const conversation = await newConversation(emma, owner, 10);
      await addMessage(conversation, "user", "Owner's question", 1);

      expect(
        await loadLatestConversation(getDb(), {
          userId: emma,
          visitorId: other,
          now: NOW,
        }),
      ).toBeNull();
      // The owner still gets it (the same query is not just empty).
      expect(
        (
          await loadLatestConversation(getDb(), {
            userId: emma,
            visitorId: owner,
            now: NOW,
          })
        )?.conversationId,
      ).toBe(conversation);
    },
    TIMEOUT,
  );

  it(
    "D6: never returns another persona's conversation of the same visitor",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(james, visitor, 10);
      await addMessage(conversation, "user", "James's question", 1);

      expect(
        await loadLatestConversation(getDb(), {
          userId: emma,
          visitorId: visitor,
          now: NOW,
        }),
      ).toBeNull();
      expect(
        (
          await loadLatestConversation(getDb(), {
            userId: james,
            visitorId: visitor,
            now: NOW,
          })
        )?.conversationId,
      ).toBe(conversation);
    },
    TIMEOUT,
  );
});

// US-6b AC5 (plan H1-H5; Decision log "Cards stored with messages", "US-6b
// details"): each assistant message's cards from `messages.cards`, validated
// with StoredCard. An invalid entry is dropped one by one and logged without
// text; a message without cards has no `cards` key.
describe("loadLatestConversation: cards (US-6b)", () => {
  const eventCard = (n: number, title: string) => ({
    kind: "event",
    data: {
      eventId: `0193a0b2-0000-7000-8000-0000000000e${n}`,
      title,
      genre: "drama",
      hall: { key: "large", name: "Main Hall" },
      description: `About ${title}.`,
      startsAt: "2027-01-14T19:30:00.000Z",
      priceFromPence: 2500,
    },
  });

  // Valid ticket and seat map payloads (US-7a).
  const TICKET_CARD = {
    ticketId: "0193a0b2-0000-7000-8000-0000000000a1",
    status: "valid",
    event: {
      id: "0193a0b2-0000-7000-8000-0000000000e1",
      title: "The Lantern Keeper",
      startsAt: "2027-01-14T19:30:00.000Z",
      genre: "drama",
      status: "scheduled",
    },
    hall: { key: "large", name: "Main Hall" },
    seat: {
      section: "stalls",
      row: 1,
      number: 2,
      priceZone: "Front stalls",
      pricePence: 2500,
    },
    holderName: "Emma Carter",
  };
  const SEAT_MAP_CARD = {
    event: {
      id: "0193a0b2-0000-7000-8000-0000000000e1",
      title: "The Lantern Keeper",
      startsAt: "2027-01-14T19:30:00.000Z",
    },
    hall: {
      key: "large",
      name: "Main Hall",
      layout: {
        viewBox: { x: 0, y: 0, width: 100, height: 100 },
        stage: {
          points: [
            [0, 0],
            [100, 0],
            [50, 20],
          ],
        },
        sections: [{ section: "stalls", label: "Stalls", x: 50, y: 90 }],
        aisles: [],
      },
    },
    seats: [
      {
        section: "stalls",
        row: 1,
        number: 2,
        x: 20,
        y: 10,
        angle: 0,
        isWheelchair: false,
        state: "yours",
      },
    ],
  };

  async function addAssistantWithCards(
    conversationId: string,
    text: string,
    cards: unknown,
    minute: number,
  ) {
    const message = await getDb().message.create({
      data: {
        conversationId,
        role: "assistant",
        text,
        cards: cards as never,
        createdAt: at(minute),
      },
      select: { id: true },
    });
    return message.id;
  }

  async function load(visitor: string) {
    return loadLatestConversation(getDb(), {
      userId: emma,
      visitorId: visitor,
      now: NOW,
    });
  }

  it(
    "H1: returns an assistant message's cards in stored order",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(emma, visitor, 10);
      await addMessage(conversation, "user", "What's on?", 1);
      const cards = [
        eventCard(1, "The Lantern Keeper"),
        eventCard(2, "Small Hours"),
      ];
      const reply = await addAssistantWithCards(
        conversation,
        "Here is what's on.",
        cards,
        2,
      );

      const history = await load(visitor);
      expect(history?.messages.at(-1)).toEqual({
        id: reply,
        role: "assistant",
        text: "Here is what's on.",
        cards,
      });
    },
    TIMEOUT,
  );

  it(
    "H2: messages without cards have no cards key",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(emma, visitor, 10);
      await addMessage(conversation, "user", "Hello", 1);
      await addMessage(conversation, "assistant", "Good evening.", 2);
      await addMessage(conversation, "user", "What's on?", 3);
      await addAssistantWithCards(
        conversation,
        "Here is what's on.",
        [eventCard(1, "The Lantern Keeper")],
        4,
      );

      const history = await load(visitor);
      const messages = history?.messages ?? [];
      expect(messages).toHaveLength(4);
      for (const message of messages.slice(0, 3)) {
        expect(message).not.toHaveProperty("cards");
      }
      expect(messages[3]).toHaveProperty("cards");
    },
    TIMEOUT,
  );

  it(
    "H3: drops an invalid entry, keeps the valid ones and logs no text",
    async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const visitor = await newVisitor();
        const conversation = await newConversation(emma, visitor, 10);
        await addMessage(conversation, "user", "Secret question", 1);
        const valid = [
          eventCard(1, "The Lantern Keeper"),
          eventCard(3, "Low Tide"),
        ];
        const invalid = eventCard(2, "Hidden Title");
        delete (invalid.data as Partial<typeof invalid.data>).title;
        await addAssistantWithCards(
          conversation,
          "Secret reply",
          [valid[0], invalid, valid[1]],
          2,
        );

        const history = await load(visitor);
        expect(history?.messages.at(-1)).toMatchObject({
          text: "Secret reply",
          cards: valid,
        });
        expect(errors).toHaveBeenCalled();
        expect(
          errors.mock.calls.some((args) => args[0] === "chat-history failed"),
        ).toBe(true);
        const logged = JSON.stringify(errors.mock.calls);
        for (const text of [
          "Secret question",
          "Secret reply",
          "The Lantern Keeper",
          "Low Tide",
          "About Hidden Title.",
        ]) {
          expect(logged).not.toContain(text);
        }
      } finally {
        errors.mockRestore();
      }
    },
    TIMEOUT,
  );

  it(
    "H4: drops a non-array cards value as a whole and logs it",
    async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const visitor = await newVisitor();
        const conversation = await newConversation(emma, visitor, 10);
        await addAssistantWithCards(
          conversation,
          "A reply",
          eventCard(1, "The Lantern Keeper"),
          1,
        );

        const history = await load(visitor);
        expect(history?.messages).toHaveLength(1);
        expect(history?.messages[0]).not.toHaveProperty("cards");
        expect(
          errors.mock.calls.some((args) => args[0] === "chat-history failed"),
        ).toBe(true);
        expect(JSON.stringify(errors.mock.calls)).not.toContain(
          "The Lantern Keeper",
        );
      } finally {
        errors.mockRestore();
      }
    },
    TIMEOUT,
  );

  it(
    "H5: returns valid cards of other kinds (the UI filters them)",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(emma, visitor, 10);
      const cards = [
        { kind: "ticket", data: TICKET_CARD },
        eventCard(1, "The Lantern Keeper"),
      ];
      await addAssistantWithCards(conversation, "Your ticket.", cards, 1);

      const history = await load(visitor);
      expect(history?.messages[0]).toMatchObject({ cards });
    },
    TIMEOUT,
  );

  it(
    "H6: drops an invalid ticket card next to a valid seat map and logs it by name (US-7a)",
    async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const visitor = await newVisitor();
        const conversation = await newConversation(emma, visitor, 10);
        const seatMap = { kind: "seat_map", data: SEAT_MAP_CARD };
        await addAssistantWithCards(
          conversation,
          "Your tickets.",
          [
            {
              kind: "ticket",
              data: { ...TICKET_CARD, holderName: undefined },
            },
            seatMap,
          ],
          1,
        );

        const history = await load(visitor);
        expect(history?.messages[0].cards).toEqual([seatMap]);
        expect(errors).toHaveBeenCalledOnce();
        expect(errors.mock.calls[0][0]).toBe("chat-history failed");
        const logged = JSON.stringify(errors.mock.calls);
        expect(logged).not.toContain("The Lantern Keeper");
        expect(logged).not.toContain("Front stalls");
      } finally {
        errors.mockRestore();
      }
    },
    TIMEOUT,
  );
});

// US-10: the page restore skips expired conversations (Decision log "US-10
// conversation expiry"): exactly 1 hour after the last activity is expired.
describe("loadLatestConversation: expiry (US-10)", () => {
  const HOUR = 60 * MINUTE;

  async function conversationAt(visitorId: string, lastActiveAt: Date) {
    const conversation = await getDb().conversation.create({
      data: {
        userId: emma,
        visitorId,
        status: "bot",
        createdAt: lastActiveAt,
        lastActiveAt,
      },
      select: { id: true },
    });
    return conversation.id;
  }

  it(
    "returns null when the pair's only conversation is exactly 1 h old",
    async () => {
      const visitor = await newVisitor();
      await conversationAt(visitor, new Date(NOW.getTime() - HOUR));

      expect(
        await loadLatestConversation(getDb(), {
          userId: emma,
          visitorId: visitor,
          now: NOW,
        }),
      ).toBeNull();
    },
    TIMEOUT,
  );

  it(
    "returns a conversation 1 h - 1 ms old",
    async () => {
      const visitor = await newVisitor();
      const live = await conversationAt(
        visitor,
        new Date(NOW.getTime() - HOUR + 1),
      );

      expect(
        await loadLatestConversation(getDb(), {
          userId: emma,
          visitorId: visitor,
          now: NOW,
        }),
      ).toEqual({ conversationId: live, messages: [] });
    },
    TIMEOUT,
  );
});

// US-11b AC6 (plan Q9, A1, H10-H13): an assistant message's stored
// citations and its unsourced flag come back with the conversation,
// validated entry by entry like cards; `unsourced` is present only when set.
describe("loadLatestConversation: citations (US-11b)", () => {
  const CLOAKROOM = {
    chunkId: "visiting/cloakroom#0",
    sectionPath: "Visiting the theatre > Cloakroom",
    quote: "The cloakroom is in the foyer.",
  };
  const RETURNS = {
    chunkId: "tickets/returning-a-ticket#0",
    sectionPath: "Tickets > Returning a ticket",
    quote: "You can return a ticket up to **48 hours before**.",
  };

  async function addAssistant(
    conversationId: string,
    text: string,
    minute: number,
    data: { citations?: unknown; unsourced?: boolean },
  ) {
    const message = await getDb().message.create({
      data: {
        conversationId,
        role: "assistant",
        text,
        createdAt: at(minute),
        citations: data.citations as never,
        unsourced: data.unsourced ?? false,
      },
      select: { id: true },
    });
    return message.id;
  }

  async function load(visitor: string) {
    return loadLatestConversation(getDb(), {
      userId: emma,
      visitorId: visitor,
      now: NOW,
    });
  }

  it(
    "H10: returns the citations in stored order and the flag",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(emma, visitor, 10);
      await addMessage(conversation, "user", "Coats and returns?", 1);
      const reply = await addAssistant(conversation, "Coats and returns.", 2, {
        citations: [CLOAKROOM, RETURNS],
        unsourced: true,
      });

      const history = await load(visitor);
      expect(history?.messages.at(-1)).toEqual({
        id: reply,
        role: "assistant",
        text: "Coats and returns.",
        citations: [CLOAKROOM, RETURNS],
        unsourced: true,
      });
    },
    TIMEOUT,
  );

  it(
    "H11: messages without citations have no citations key",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(emma, visitor, 10);
      await addMessage(conversation, "user", "Hello", 1);
      await addAssistant(conversation, "Good evening.", 2, {});
      await addAssistant(conversation, "Coats go in the foyer.", 3, {
        citations: [CLOAKROOM],
      });

      const history = await load(visitor);
      const messages = history?.messages ?? [];
      expect(messages).toHaveLength(3);
      expect(messages[0]).not.toHaveProperty("citations");
      expect(messages[1]).not.toHaveProperty("citations");
      expect(messages[2]).toMatchObject({ citations: [CLOAKROOM] });
    },
    TIMEOUT,
  );

  it(
    "H12: drops an invalid entry, keeps the valid ones and logs no text",
    async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const visitor = await newVisitor();
        const conversation = await newConversation(emma, visitor, 10);
        await addMessage(conversation, "user", "Secret question", 1);
        await addAssistant(conversation, "Secret reply", 2, {
          citations: [
            CLOAKROOM,
            { chunkId: "x#0", sectionPath: "Hidden path", quote: "" },
            RETURNS,
          ],
        });

        const history = await load(visitor);
        expect(history?.messages.at(-1)).toMatchObject({
          text: "Secret reply",
          citations: [CLOAKROOM, RETURNS],
        });
        expect(history?.messages.at(-1)).not.toHaveProperty("unsourced");
        expect(
          errors.mock.calls.some((args) => args[0] === "chat-history failed"),
        ).toBe(true);
        const logged = JSON.stringify(errors.mock.calls);
        for (const text of [
          "Secret question",
          "Secret reply",
          "Hidden path",
          CLOAKROOM.quote,
        ]) {
          expect(logged).not.toContain(text);
        }
      } finally {
        errors.mockRestore();
      }
    },
    TIMEOUT,
  );

  it(
    "H12: drops a non-array citations value as a whole and logs it",
    async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const visitor = await newVisitor();
        const conversation = await newConversation(emma, visitor, 10);
        await addAssistant(conversation, "A reply", 1, {
          citations: CLOAKROOM,
        });

        const history = await load(visitor);
        expect(history?.messages).toHaveLength(1);
        expect(history?.messages[0]).not.toHaveProperty("citations");
        expect(
          errors.mock.calls.some((args) => args[0] === "chat-history failed"),
        ).toBe(true);
        expect(JSON.stringify(errors.mock.calls)).not.toContain(
          CLOAKROOM.quote,
        );
      } finally {
        errors.mockRestore();
      }
    },
    TIMEOUT,
  );

  it(
    "H13: unsourced is present only on a flagged assistant message",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(emma, visitor, 10);
      await addMessage(conversation, "user", "One", 1);
      await addAssistant(conversation, "Flagged.", 2, { unsourced: true });
      await addMessage(conversation, "user", "Two", 3);
      await addAssistant(conversation, "Not flagged.", 4, {});

      const history = await load(visitor);
      const messages = history?.messages ?? [];
      expect(messages.map((m) => m.unsourced)).toEqual([
        undefined,
        true,
        undefined,
        undefined,
      ]);
      expect(messages[0]).not.toHaveProperty("unsourced");
      expect(messages[2]).not.toHaveProperty("unsourced");
      expect(messages[3]).not.toHaveProperty("unsourced");
    },
    TIMEOUT,
  );
});

// US-16b AC4 (plan D-H1; Decision log "US-16b details" (7)): the chat page's
// conversation status and the id of its unresolved handoff.
describe("loadHandoffState", () => {
  async function addSupportTicket(
    conversationId: string,
    visitorId: string,
    type: "ticket" | "handoff",
    status: "open" | "in_progress" | "resolved",
  ) {
    const ticket = await getDb().supportTicket.create({
      data: {
        userId: emma,
        conversationId,
        visitorId,
        type,
        reason: type === "handoff" ? "Complaint" : null,
        category: "other",
        subject: "Subject",
        summaryEn: "Summary",
        originalText: "Original",
        status,
        createdAt: at(1),
      },
      select: { id: true },
    });
    return ticket.id;
  }

  it(
    "D-H1: a handed-off conversation gives its open handoff's id",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(emma, visitor, 10);
      await addSupportTicket(conversation, visitor, "ticket", "open");
      const handoff = await addSupportTicket(
        conversation,
        visitor,
        "handoff",
        "open",
      );
      await getDb().conversation.update({
        where: { id: conversation },
        data: { status: "handed_off" },
      });

      expect(await loadHandoffState(getDb(), conversation)).toEqual({
        status: "handed_off",
        handoffTicketId: handoff,
      });
    },
    TIMEOUT,
  );

  it(
    "D-H1: after a resolve the status is bot and the id is null",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(emma, visitor, 10);
      const handoff = await addSupportTicket(
        conversation,
        visitor,
        "handoff",
        "open",
      );
      await getDb().conversation.update({
        where: { id: conversation },
        data: { status: "handed_off" },
      });
      // The same conversation reads as handed off before the resolve.
      expect(await loadHandoffState(getDb(), conversation)).toEqual({
        status: "handed_off",
        handoffTicketId: handoff,
      });

      await getDb().supportTicket.update({
        where: { id: handoff },
        data: { status: "resolved" },
      });
      await getDb().conversation.update({
        where: { id: conversation },
        data: { status: "bot" },
      });
      expect(await loadHandoffState(getDb(), conversation)).toEqual({
        status: "bot",
        handoffTicketId: null,
      });
    },
    TIMEOUT,
  );

  it(
    "D-H1: a conversation that was never handed off is bot with no id",
    async () => {
      const visitor = await newVisitor();
      const conversation = await newConversation(emma, visitor, 10);
      await addSupportTicket(conversation, visitor, "ticket", "open");
      expect(await loadHandoffState(getDb(), conversation)).toEqual({
        status: "bot",
        handoffTicketId: null,
      });
    },
    TIMEOUT,
  );
});
