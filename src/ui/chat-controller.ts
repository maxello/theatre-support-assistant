// Chat turn logic without React (SPEC §3.4, §5.5, §6.3, §9.1; Decision log
// "Chat page behaviour", "Chat live regions"). A small store: the page reads
// it with useSyncExternalStore. Network and navigation are injected, so the
// unit tests run without a DOM.
//
// - One turn at a time: `send` checks and sets the turn synchronously,
//   before its first await, so a double click or a second Enter is ignored
//   by state, not only by a disabled button.
// - A send without a conversation checks GET /api/me first, so a tab still
//   showing another persona never starts that persona's conversation.
// - "Try again" resends the same text and clientMessageId (replay or rerun,
//   SPEC §6.3). Server error text is never shown: the UI uses CHAT_ERROR.

import { z } from "zod";
import type { CardEvent, EventCardData } from "@/agent/events";
import { readChatEvents } from "./chat-ndjson";

export const CHAT_ERROR = "Something went wrong on our side. Please try again.";

export type ChatEntry =
  | { kind: "user"; key: string; text: string }
  | { kind: "assistant"; key: string; text: string; cards?: EventCardData[] }
  | { kind: "notice"; key: string; text: string };

export interface ChatTurn {
  clientMessageId: string;
  text: string;
  status: "replying" | "failed";
  // Streamed text of the reply so far (dropped on failure).
  reply: string;
  // Event cards of the reply so far (dropped on failure).
  cards: EventCardData[];
}

export interface ChatState {
  conversationId: string | null;
  entries: ChatEntry[];
  turn: ChatTurn | null;
  // The reply announcer's text: empty while a reply streams, the complete
  // reply after `done`.
  announcement: string;
  // Text for the persistent notice status (SPEC §9.1): set when a turn ends
  // with a notice, cleared when the next turn starts.
  noticeText: string;
}

export interface ChatInitial {
  conversationId: string | null;
  messages: {
    id: string;
    role: "user" | "assistant";
    text: string;
    cards?: CardEvent[];
  }[];
}

// GET /api/me (SPEC §5.6), validated where the page reads it.
export const ChatMeSchema = z.object({
  customer: z
    .object({ personaKey: z.string(), displayName: z.string() })
    .nullable(),
  operator: z.boolean(),
});

export type ChatMe = z.infer<typeof ChatMeSchema>;

export interface ChatDeps {
  fetch: typeof fetch;
  getMe: () => Promise<ChatMe>;
  newId: () => string;
  // The persona this tab shows (personaKey).
  persona: string;
  onUnauthorized: () => void;
  onPersonaSwitched: (displayName: string) => void;
}

export interface ChatController {
  getState(): ChatState;
  subscribe(listener: () => void): () => void;
  send(text: string): Promise<void>;
  retry(): Promise<void>;
}

export const isReplying = (state: ChatState) =>
  state.turn?.status === "replying";

export const isFailed = (state: ChatState) => state.turn?.status === "failed";

// Suggested-question chips: only while the conversation has no messages.
export const showsChips = (state: ChatState) =>
  state.entries.length === 0 && state.turn === null;

// The reply announcer's text after `done` (Decision log "US-6b details"):
// the reply plus a count of its event cards, never their contents.
export function announcementFor(reply: string, count: number): string {
  if (count === 0) return reply;
  const shown = count === 1 ? "1 performance" : `${count} performances`;
  return `${reply} ${shown} shown.`;
}

// The event cards among a message's cards; ticket and seat map cards have
// no UI until US-7/US-8.
function eventCards(cards: readonly CardEvent[] | undefined): EventCardData[] {
  return (cards ?? []).flatMap((card) =>
    card.kind === "event" ? [card.data] : [],
  );
}

// An assistant entry; `cards` only when it has event cards.
function assistantEntry(
  key: string,
  text: string,
  cards: EventCardData[],
): ChatEntry {
  return cards.length > 0
    ? { kind: "assistant", key, text, cards }
    : { kind: "assistant", key, text };
}

const ConversationId = z.uuid();

export function createChatController(
  initial: ChatInitial,
  deps: ChatDeps,
): ChatController {
  let state: ChatState = {
    conversationId: initial.conversationId,
    entries: initial.messages.map((m) =>
      m.role === "user"
        ? { kind: "user", key: m.id, text: m.text }
        : assistantEntry(m.id, m.text, eventCards(m.cards)),
    ),
    turn: null,
    announcement: "",
    noticeText: "",
  };
  const listeners = new Set<() => void>();

  const set = (patch: Partial<ChatState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  const updateTurn = (patch: Partial<ChatTurn>) => {
    if (state.turn) set({ turn: { ...state.turn, ...patch } });
  };

  // Any failure: the partial reply and its cards are dropped, the user
  // entry stays.
  const fail = () => updateTurn({ status: "failed", reply: "", cards: [] });

  // The turn of a persona this tab no longer shows: dropped with its entry.
  const switched = (turn: ChatTurn, displayName: string) => {
    set({
      entries: state.entries.filter((e) => e.key !== turn.clientMessageId),
      turn: null,
    });
    deps.onPersonaSwitched(displayName);
  };

  // Who is signed in now. `true` when this tab's persona still is; otherwise
  // it has already navigated (login) or reported the switch.
  async function samePersona(turn: ChatTurn): Promise<boolean> {
    const me = await deps.getMe();
    if (!me.customer) {
      deps.onUnauthorized();
      return false;
    }
    if (me.customer.personaKey !== deps.persona) {
      switched(turn, me.customer.displayName);
      return false;
    }
    return true;
  }

  async function runTurn(turn: ChatTurn): Promise<void> {
    try {
      if (state.conversationId === null && !(await samePersona(turn))) return;

      const response = await deps.fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          conversationId: state.conversationId,
          clientMessageId: turn.clientMessageId,
          text: turn.text,
        }),
      });
      if (response.status === 401) {
        deps.onUnauthorized();
        return;
      }
      if (response.status === 404) {
        if (!(await samePersona(turn))) return;
        // Same persona, the conversation is gone: start a new one on retry.
        set({ conversationId: null });
        fail();
        return;
      }
      if (!response.ok || !response.body) {
        fail();
        return;
      }

      const header = ConversationId.safeParse(
        response.headers.get("X-Conversation-Id"),
      );
      if (header.success) set({ conversationId: header.data });

      // Entries of this turn, in event order, added once the stream ends.
      const added: ChatEntry[] = [];
      let reply = "";
      const cards: EventCardData[] = [];
      let finished = false;
      for await (const event of readChatEvents(response.body)) {
        if (event.type === "text_delta") {
          reply += event.text;
          updateTurn({ reply });
        } else if (event.type === "done") {
          if (reply !== "") {
            added.push(assistantEntry(event.messageId, reply, cards));
          }
          finished = true;
        } else if (event.type === "notice") {
          added.push({
            kind: "notice",
            key: `${turn.clientMessageId}:notice:${added.length}`,
            text: event.text,
          });
          finished = true;
        } else if (event.type === "error") {
          fail();
          return;
        } else if (event.type === "card") {
          // Shown as they arrive (US-6b); other kinds wait for US-7/US-8.
          if (event.kind === "event") {
            cards.push(event.data);
            updateTurn({ cards: [...cards] });
          }
        }
        // citation and tool events: no UI yet (US-11).
      }
      if (!finished) {
        fail();
        return;
      }
      const announced = added.some((e) => e.kind === "assistant")
        ? announcementFor(reply, cards.length)
        : "";
      const notices = added.filter((e) => e.kind === "notice");
      set({
        entries: [...state.entries, ...added],
        turn: null,
        announcement: announced,
        noticeText: notices.map((e) => e.text).join(" "),
      });
    } catch {
      fail();
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async send(raw) {
      if (isReplying(state)) return;
      const text = raw.trim();
      if (text === "") return;
      const turn: ChatTurn = {
        clientMessageId: deps.newId(),
        text,
        status: "replying",
        reply: "",
        cards: [],
      };
      // A new message replaces a failed turn: its user entry goes too (the
      // server deleted it after an `error`; after a 409 or a network
      // failure a reload shows what the server kept).
      const failed = isFailed(state) ? state.turn?.clientMessageId : undefined;
      set({
        entries: [
          ...state.entries.filter((e) => e.key !== failed),
          { kind: "user", key: turn.clientMessageId, text },
        ],
        turn,
        announcement: "",
        noticeText: "",
      });
      await runTurn(turn);
    },
    async retry() {
      if (!isFailed(state) || !state.turn) return;
      const turn: ChatTurn = {
        ...state.turn,
        status: "replying",
        reply: "",
        cards: [],
      };
      set({ turn, announcement: "", noticeText: "" });
      await runTurn(turn);
    },
  };
}
