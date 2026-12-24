import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Chat } from "./chat";
import type { CardEvent, StoredCitation } from "@/agent/events";
import type { ChatInitial } from "./chat-controller";

// The chat imports useHydrated from the sign-in module, which imports
// useRouter; only the navigation hook is replaced.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

// US-9b: the composer's limit and the closed chat (plan K1-K3; criteria 3,
// 4, 7; DESIGN.md §5.11). Server markup, before hydration.

const NOW = new Date().toISOString();
// No apostrophe, so the markup holds it verbatim.
const CLOSED = "The demo is closed for today. Chat reopens at midnight UTC.";
const HISTORY: ChatInitial = {
  conversationId: "0193a6f0-0000-7000-8000-0000000000c1",
  messages: [
    { id: "m1", role: "user", text: "Earlier question" },
    { id: "m2", role: "assistant", text: "Earlier answer" },
  ],
};
const EMPTY: ChatInitial = { conversationId: null, messages: [] };

function render(
  props: {
    initial?: ChatInitial;
    maxMessageChars?: number;
    closedNotice?: string | null;
  } = {},
) {
  return renderToStaticMarkup(
    <Chat
      persona="a"
      initial={props.initial ?? EMPTY}
      now={NOW}
      maxMessageChars={props.maxMessageChars ?? 1000}
      closedNotice={props.closedNotice ?? null}
      onSend={() => {}}
      onUnauthorized={() => {}}
      onPersonaSwitched={() => {}}
    />,
  );
}

const tag = (html: string, pattern: RegExp) => {
  const match = html.match(pattern);
  if (!match) throw new Error(`No match for ${pattern}`);
  return match[0];
};
const textarea = (html: string) => tag(html, /<textarea[^>]*>/);
const sendButton = (html: string) =>
  tag(html, /<button type="submit"[^>]*>Send<\/button>/);
const form = (html: string) => tag(html, /<form[^>]*>/);

describe("Chat composer (US-9b)", () => {
  it.each([1000, 37])(
    "K1: the textarea accepts at most maxMessageChars (%i) characters",
    (max) => {
      expect(textarea(render({ maxMessageChars: max }))).toMatch(
        new RegExp(`maxlength="${max}"`, "i"),
      );
    },
  );

  it("K2: a closed chat disables the composer, describes it by the notice and hides the chips", () => {
    const html = render({ initial: HISTORY, closedNotice: CLOSED });
    const field = textarea(html);
    expect(field).toMatch(/\sdisabled=""/);
    expect(field).toContain('aria-describedby="chat-closed"');
    expect(field).toContain("disabled:cursor-not-allowed");
    expect(sendButton(html)).toContain('aria-describedby="chat-closed"');
    // The visible cue that is not colour alone: the slot's dashed frame.
    expect(form(html)).toContain("has-[textarea:disabled]:border-dashed");
    expect(html).toMatch(new RegExp(`id="chat-closed"[^>]*>${CLOSED}<`));
    expect(html).toContain(">Notice<");
    expect(html).not.toContain('aria-label="Suggested questions"');
    // The history still renders.
    expect(html).toContain("Earlier question");
    expect(html).toContain("Earlier answer");
  });

  it("K2: a closed chat with no history shows no chips either", () => {
    const html = render({ closedNotice: CLOSED });
    expect(html).not.toContain('aria-label="Suggested questions"');
    expect(html).toContain('id="chat-closed"');
  });

  it("K3: an open chat keeps the composer enabled, with chips and no closed notice", () => {
    const html = render();
    const field = textarea(html);
    expect(field).not.toMatch(/\sdisabled=""/);
    expect(field).not.toContain("aria-describedby");
    expect(html).toContain('aria-label="Suggested questions"');
    expect(html).not.toContain('id="chat-closed"');
    expect(html).not.toContain(">Notice<");
  });
});

// US-11c AC1, AC2, AC4 (plan R1-R3; DESIGN.md §5.13): restored citation
// blocks after the reply text and its cards, in stored order; nothing for
// an unsourced reply; the announcer empty on load.

const LANTERN: CardEvent = {
  kind: "event",
  data: {
    eventId: "0193a0b2-0000-7000-8000-0000000000e1",
    title: "The Lantern Keeper",
    genre: "drama",
    hall: { key: "large", name: "Main Hall" },
    description: "A play.",
    startsAt: "2027-03-27T19:30:00.000Z",
    priceFromPence: 2500,
  },
};
const RETURNS: StoredCitation = {
  chunkId: "tickets/returning-a-ticket#0",
  sectionPath: "Tickets > Returning a ticket",
  quote: "You can return a ticket up to **48 hours** before.",
};
const CLOAKROOM: StoredCitation = {
  chunkId: "visiting/cloakroom#0",
  sectionPath: "Visiting the theatre > Cloakroom",
  quote: "The cloakroom is free.",
};

describe("Citations (US-11c)", () => {
  it("R1: a restored reply shows its blocks after the text and cards, in stored order", () => {
    const html = render({
      initial: {
        conversationId: HISTORY.conversationId,
        messages: [
          { id: "m1", role: "user", text: "Earlier question" },
          {
            id: "m2",
            role: "assistant",
            text: "Earlier answer",
            cards: [LANTERN],
            citations: [CLOAKROOM, RETURNS],
          },
        ],
      },
    });
    const reply = html.indexOf("Earlier answer");
    const cards = html.indexOf('aria-label="Performances"');
    const first = html.indexOf("Visiting the theatre · Cloakroom");
    const second = html.indexOf("Tickets · Returning a ticket");
    expect(reply).toBeGreaterThan(-1);
    expect(cards).toBeGreaterThan(reply);
    expect(first).toBeGreaterThan(cards);
    expect(second).toBeGreaterThan(first);
    expect(html.match(/<figure/g)).toHaveLength(2);
    expect(html).toContain("<strong");
    // Both blocks sit inside the reply's list item, the last message: the first
    // "</li>" after the last block closes it, right before the Messages list ends.
    const after = html.slice(second);
    expect(after.indexOf("</li></ol>")).toBeGreaterThan(-1);
    expect(after.indexOf("</li>")).toBe(after.indexOf("</li></ol>"));
  });

  it("R2: an unsourced reply without citations shows nothing extra", () => {
    const unsourced = {
      id: "m2",
      role: "assistant" as const,
      text: "Earlier answer",
      unsourced: true as const,
    };
    const html = render({
      initial: {
        conversationId: HISTORY.conversationId,
        messages: [
          { id: "m1", role: "user", text: "Earlier question" },
          unsourced,
        ],
      },
    });
    expect(html).toContain("Earlier answer");
    expect(html).not.toContain("<figure");
    expect(html).not.toContain("From our house rules");
  });

  it("R3: the announcer is empty on load with restored citations", () => {
    const html = render({
      initial: {
        conversationId: HISTORY.conversationId,
        messages: [
          {
            id: "m2",
            role: "assistant",
            text: "Earlier answer",
            citations: [RETURNS],
          },
        ],
      },
    });
    expect(html).toContain("Tickets · Returning a ticket");
    expect(html).toMatch(/<div id="chat-announcer"[^>]*><\/div>/);
  });
});

// US-16b AC4-AC6, AC9, AC11 (plan HG1, HG4; answers 4, 6, R1): restored
// notice and operator rows, the handoff group at the end of the log and the
// two status regions, empty on load.

const TICKET = "0193a6f0-0000-7000-8000-0000000000d1";
const NOTICE = "I have passed this to our duty manager.";
const WAITING =
  "No one has replied yet. Your messages are saved for the duty manager.";
const HANDED_OFF: ChatInitial = {
  conversationId: HISTORY.conversationId,
  status: "handed_off",
  handoffTicketId: TICKET,
  messages: [
    { id: "m1", role: "user", text: "I want to complain" },
    { id: "m2", role: "notice", text: NOTICE },
    { id: "m3", role: "user", text: "Is anyone there?" },
  ],
};

describe("Handoff in the chat (US-16b)", () => {
  it("HG1: an operator reply is labelled Duty manager, plain text with line breaks kept, escaped", () => {
    const html = render({
      initial: {
        ...HANDED_OFF,
        messages: [
          ...HANDED_OFF.messages,
          {
            id: "0193a6f0-0000-7000-8000-0000000000e1",
            role: "operator",
            text: "Hello <b>there</b>\nSecond line",
          },
        ],
      },
    });
    expect(html).toContain("Duty manager");
    const item = tag(
      html,
      /<li[^>]*>(?:(?!<\/li>)[\s\S])*Duty manager(?:(?!<\/li>)[\s\S])*<\/li>/,
    );
    expect(item).toMatch(/>Duty manager</);
    expect(item).toContain("whitespace-pre-wrap");
    expect(item).toContain("Hello &lt;b&gt;there&lt;/b&gt;\nSecond line");
    expect(item).not.toContain("<b>");
    expect(item).not.toContain("Box office");
  });

  it("HG4: a restored handoff shows the notice, and the group last in the log after every message", () => {
    const html = render({ initial: HANDED_OFF });
    expect(html).toContain(">Notice<");
    expect(html).toContain(NOTICE);
    const lastMessage = html.indexOf("Is anyone there?");
    const listEnd = html.indexOf("</ol>");
    const waiting = html.indexOf(WAITING);
    const link = html.indexOf(`href="/operator?ticket=${TICKET}"`);
    expect(lastMessage).toBeGreaterThan(-1);
    expect(listEnd).toBeGreaterThan(lastMessage);
    expect(waiting).toBeGreaterThan(listEnd);
    expect(link).toBeGreaterThan(waiting);
    // The group is in the log section, before the composer band.
    expect(link).toBeLessThan(html.indexOf("</section>"));
  });

  it("HG4: a conversation back with the bot shows no group", () => {
    const html = render({ initial: { ...HANDED_OFF, status: "bot" } });
    expect(html).toContain(NOTICE);
    expect(html).not.toContain(WAITING);
    expect(html).not.toContain("/operator?ticket=");
    // The same markup with the handoff status does show the group.
    expect(render({ initial: HANDED_OFF })).toContain(WAITING);
  });

  it("HG4: the notice and waiting statuses are both on the page and empty on load", () => {
    const html = render({ initial: HANDED_OFF });
    const statuses = [
      ...html.matchAll(/<div role="status" class="sr-only">([^<]*)<\/div>/g),
    ];
    expect(statuses).toHaveLength(2);
    expect(statuses.map((match) => match[1])).toEqual(["", ""]);
    expect(html).toMatch(/<div id="chat-announcer"[^>]*><\/div>/);
  });
});

// Decision log "Chat browser back" (2); DESIGN.md §5.11 "Loading after
// browser back": the blank chat while a restored page loads its data. "Send"
// is disabled before hydration anyway, so e2e checks it.

describe("Loading after browser back", () => {
  const chat = (loading: boolean) =>
    renderToStaticMarkup(
      <Chat
        persona="a"
        initial={EMPTY}
        now={NOW}
        maxMessageChars={1000}
        closedNotice={null}
        loading={loading}
        onSend={() => {}}
        onUnauthorized={() => {}}
        onPersonaSwitched={() => {}}
      />,
    );
  const log = (html: string) => tag(html, /<section[^>]*>/);

  it("the log is busy and not a tab stop, and the field is disabled", () => {
    const loading = chat(true);
    expect(log(loading)).toContain('aria-busy="true"');
    expect(log(loading)).not.toMatch(/tabindex/i);
    expect(textarea(loading)).toMatch(/\sdisabled=""/);

    const loaded = chat(false);
    expect(log(loaded)).toContain('aria-busy="false"');
    expect(log(loaded)).toMatch(/tabindex="0"/i);
    expect(textarea(loaded)).not.toMatch(/\sdisabled=""/);
  });

  it("the log shows no empty state", () => {
    const loading = chat(true);
    expect(loading).not.toContain("Good evening");
    expect(loading).not.toContain('aria-label="Suggested questions"');

    const loaded = chat(false);
    expect(loaded).toContain("Good evening");
    expect(loaded).toContain('aria-label="Suggested questions"');
  });
});
