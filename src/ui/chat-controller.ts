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
// - A demo limit hit (429 with a limit notice, US-9b; Decision log "Limit
//   hits in the chat") shows the server's notice text instead: the turn and
//   its user entry are dropped (the server deleted the message) and the text
//   goes back to the composer. A spent budget closes the chat; the other
//   kinds add a notice entry and leave the chat open.

import { z } from "zod";
import type { CardEvent, StoredCitation } from "@/agent/events";
import type { PollResponse } from "@/server/conversation-messages-schema";
import { readChatEvents } from "./chat-ndjson";
import { readLimitNotice, type LimitNotice } from "./limit-notice";
import { spokenSectionPath } from "./section-path";

export const CHAT_ERROR = "Something went wrong on our side. Please try again.";

export type ChatEntry =
  | { kind: "user"; key: string; text: string }
  | {
      kind: "assistant";
      key: string;
      text: string;
      cards?: CardEvent[];
      citations?: StoredCitation[];
    }
  | { kind: "notice"; key: string; text: string }
  // An operator reply (US-16b), shown as "Duty manager".
  | { kind: "operator"; key: string; text: string };

export interface ChatTurn {
  clientMessageId: string;
  text: string;
  status: "replying" | "failed";
  // Streamed text of the reply so far (dropped on failure).
  reply: string;
  // Cards of the reply so far, in stream order (dropped on failure).
  cards: CardEvent[];
  // Citations of the reply so far, in stream order (dropped on failure;
  // US-11c).
  citations: StoredCitation[];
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
  // The budget notice while the chat is closed (US-9b), else null.
  closed: string | null;
  // The conversation's status and its unresolved handoff (US-16b).
  status: "bot" | "handed_off" | "closed";
  handoffTicketId: string | null;
  // Text for the waiting-message status (US-16b, plan R1, R4).
  waitingText: string;
  // The polling cursor: the last operator reply of the current
  // conversation, or null. It restarts at null when the conversation
  // changes; replies of an earlier conversation stay shown (review 1).
  operatorCursor: string | null;
}

export interface ChatInitial {
  conversationId: string | null;
  messages: {
    id: string;
    role: "user" | "assistant" | "notice" | "operator";
    text: string;
    cards?: CardEvent[];
    citations?: StoredCitation[];
  }[];
  // The conversation's status and unresolved handoff (US-16b); absent = bot.
  status?: "bot" | "handed_off" | "closed";
  handoffTicketId?: string | null;
  // The budget notice when the chat opens closed (US-9b).
  closedNotice?: string | null;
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
  // Puts a turn's text back in the composer after a limit hit (US-9b).
  onRestoreText?: (text: string) => void;
  // A streamed handoff notice ended the turn (US-16b): start polling.
  onHandedOff?: () => void;
  // A send in a handed-off conversation ended (US-16b): resume polling.
  onHandOffSend?: () => void;
}

export interface ChatController {
  getState(): ChatState;
  subscribe(listener: () => void): () => void;
  send(text: string): Promise<void>;
  retry(): Promise<void>;
  // A poll result (US-16b).
  applyPoll(result: PollResponse): void;
}

export const isReplying = (state: ChatState) =>
  state.turn?.status === "replying";

export const isFailed = (state: ChatState) => state.turn?.status === "failed";

// Suggested-question chips: only while the conversation has no messages
// and the chat is open.
export const showsChips = (state: ChatState) =>
  state.entries.length === 0 && state.turn === null && state.closed === null;

export const WAITING_MESSAGE =
  "No one has replied yet. Your messages are saved for the duty manager.";

// The group under the log while the conversation is handed off (US-16b;
// Decision log "US-16b details" (2)): `waiting` until the first operator
// reply after the latest notice; the ticket id once it is known. Null
// otherwise.
export function handoffGroup(
  state: ChatState,
): { waiting: boolean; ticketId: string | null } | null {
  if (state.status !== "handed_off") return null;
  return {
    waiting: !repliedSinceNotice(state.entries),
    ticketId: state.handoffTicketId,
  };
}

// A limit notice entry (US-9b) has the key "<clientMessageId>:limit"; every
// other notice is a handoff notice, a restored one included (review 3).
const isHandoffNotice = (entry: ChatEntry) =>
  entry.kind === "notice" && !entry.key.endsWith(":limit");

// An operator entry after the latest handoff notice entry.
function repliedSinceNotice(entries: readonly ChatEntry[]): boolean {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].kind === "operator") return true;
    if (isHandoffNotice(entries[i])) return false;
  }
  return false;
}

// The polling cursor of the current conversation (US-16b; review 1).
export function lastOperatorId(state: ChatState): string | null {
  return state.operatorCursor;
}

// The last operator message of restored history, or null.
function lastOperatorOf(messages: ChatInitial["messages"]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "operator") return messages[i].id;
  }
  return null;
}

// One announcement for the replies of one poll, in order (plan answer 7).
const operatorAnnouncement = (texts: readonly string[]) =>
  texts.map((text) => `Duty manager: ${text}`).join(" ");

const counted = (n: number, one: string, many: string) =>
  n === 1 ? `1 ${one}` : `${n} ${many}`;

// The reply announcer's text after `done` (Decision log "US-6b details",
// "US-7b details", "US-7c details"): the reply plus a count per kind,
// performances, tickets, then seat maps ("a seat map", capitalised when it
// starts the phrase), never the card contents. Two parts are joined by
// " and ", three by ", " and " and ". Then, per distinct section path in
// order of first citation, "From our house rules: <path>." with the parts
// joined by ", ", never the quote (US-11c; DESIGN.md §5.13).
export function announcementFor(
  reply: string,
  performances: number,
  tickets = 0,
  maps = 0,
  paths: readonly string[] = [],
): string {
  const sources = [...new Set(paths)].map(
    (path) => `From our house rules: ${spokenSectionPath(path)}.`,
  );
  const parts = [
    ...(performances > 0
      ? [counted(performances, "performance", "performances")]
      : []),
    ...(tickets > 0 ? [counted(tickets, "ticket", "tickets")] : []),
    ...(maps > 0 ? [maps === 1 ? "a seat map" : `${maps} seat maps`] : []),
  ];
  const sentences: string[] = [];
  if (parts.length > 0) {
    const last = parts.pop()!;
    const phrase =
      parts.length === 0 ? last : `${parts.join(", ")} and ${last}`;
    const capitalised = phrase.startsWith("a ")
      ? `A${phrase.slice(1)}`
      : phrase;
    sentences.push(`${capitalised} shown.`);
  }
  return [reply, ...sentences, ...sources].join(" ");
}

const countOf = (cards: readonly CardEvent[], kind: CardEvent["kind"]) =>
  cards.filter((card) => card.kind === kind).length;

// An assistant entry; `cards` only when it has cards (every kind is kept,
// in stored order), `citations` only when it has citations (US-11c).
function assistantEntry(
  key: string,
  text: string,
  cards: CardEvent[],
  citations: StoredCitation[],
): ChatEntry {
  const entry: ChatEntry = { kind: "assistant", key, text };
  if (cards.length > 0) entry.cards = cards;
  if (citations.length > 0) entry.citations = citations;
  return entry;
}

const ConversationId = z.uuid();

export function createChatController(
  initial: ChatInitial,
  deps: ChatDeps,
): ChatController {
  let state: ChatState = {
    conversationId: initial.conversationId,
    entries: initial.messages.map((m): ChatEntry =>
      m.role === "assistant"
        ? assistantEntry(
            m.id,
            m.text,
            [...(m.cards ?? [])],
            [...(m.citations ?? [])],
          )
        : { kind: m.role, key: m.id, text: m.text },
    ),
    turn: null,
    announcement: "",
    noticeText: "",
    closed: initial.closedNotice ?? null,
    status: initial.status ?? "bot",
    handoffTicketId: initial.handoffTicketId ?? null,
    waitingText: "",
    operatorCursor: lastOperatorOf(initial.messages),
  };
  const listeners = new Set<() => void>();

  const set = (patch: Partial<ChatState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  const updateTurn = (patch: Partial<ChatTurn>) => {
    if (state.turn) set({ turn: { ...state.turn, ...patch } });
  };

  // Any failure: the partial reply, its cards and its citations are
  // dropped, the user entry stays.
  const fail = () =>
    updateTurn({ status: "failed", reply: "", cards: [], citations: [] });

  // A limit hit: the turn is dropped with its user entry, the notice is
  // announced and the text goes back to the composer. The budget closes the
  // chat; the other kinds add a notice entry.
  const limitHit = (turn: ChatTurn, notice: LimitNotice) => {
    const entries = state.entries.filter((e) => e.key !== turn.clientMessageId);
    set(
      notice.kind === "budget"
        ? { entries, turn: null, closed: notice.text, noticeText: notice.text }
        : {
            entries: [
              ...entries,
              {
                kind: "notice",
                key: `${turn.clientMessageId}:limit`,
                text: notice.text,
              },
            ],
            turn: null,
            noticeText: notice.text,
          },
    );
    deps.onRestoreText?.(turn.text);
  };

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
        set({ conversationId: null, operatorCursor: null });
        fail();
        return;
      }
      if (!response.ok) {
        // A chat limit (not the login limit) is shown; anything else, an
        // invalid limit body included, is a generic failure.
        const notice = await readLimitNotice(response);
        if (notice && notice.kind !== "login") limitHit(turn, notice);
        else fail();
        return;
      }
      if (!response.body) {
        fail();
        return;
      }

      const header = ConversationId.safeParse(
        response.headers.get("X-Conversation-Id"),
      );
      if (header.success && header.data !== state.conversationId) {
        set({ conversationId: header.data, operatorCursor: null });
      }

      // Entries of this turn, in event order, added once the stream ends.
      const added: ChatEntry[] = [];
      let reply = "";
      const cards: CardEvent[] = [];
      const citations: StoredCitation[] = [];
      let finished = false;
      for await (const event of readChatEvents(response.body)) {
        if (event.type === "text_delta") {
          reply += event.text;
          updateTurn({ reply });
        } else if (event.type === "done") {
          if (reply !== "") {
            added.push(
              assistantEntry(event.messageId, reply, cards, citations),
            );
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
          // Kept as they arrive, in the stored shape (US-6b, US-7b).
          cards.push(
            event.kind === "event"
              ? { kind: "event", data: event.data }
              : event.kind === "ticket"
                ? { kind: "ticket", data: event.data }
                : { kind: "seat_map", data: event.data },
          );
          updateTurn({ cards: [...cards] });
        } else if (event.type === "citation") {
          // Shown as they arrive, in the stored shape (US-11c).
          citations.push({
            chunkId: event.chunkId,
            sectionPath: event.sectionPath,
            quote: event.quote,
          });
          updateTurn({ citations: [...citations] });
        }
        // tool events: no UI.
      }
      if (!finished) {
        fail();
        return;
      }
      const announced = added.some((e) => e.kind === "assistant")
        ? announcementFor(
            reply,
            countOf(cards, "event"),
            countOf(cards, "ticket"),
            countOf(cards, "seat_map"),
            citations.map((c) => c.sectionPath),
          )
        : "";
      const notices = added.filter((e) => e.kind === "notice");
      // A streamed notice is a handoff (limit notices come as a 429): the
      // chat is handed off and polls for the ticket id at once (US-16b).
      const handedOff = notices.length > 0;
      const wasHandedOff = state.status === "handed_off";
      set({
        entries: [...state.entries, ...added],
        turn: null,
        announcement: announced,
        noticeText: notices.map((e) => e.text).join(" "),
        ...(handedOff
          ? { status: "handed_off" as const, waitingText: WAITING_MESSAGE }
          : {}),
      });
      if (handedOff) deps.onHandedOff?.();
      else if (wasHandedOff) deps.onHandOffSend?.();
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
      if (isReplying(state) || state.closed !== null) return;
      const text = raw.trim();
      if (text === "") return;
      const turn: ChatTurn = {
        clientMessageId: deps.newId(),
        text,
        status: "replying",
        reply: "",
        cards: [],
        citations: [],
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
        waitingText: "",
      });
      await runTurn(turn);
    },
    // A poll result (US-16b): new operator replies (by id, never twice) are
    // added and announced, then the status and the ticket id are taken;
    // the waiting status is cleared once a reply follows the latest notice
    // (plan R3, R4).
    applyPoll(result) {
      const known = new Set(state.entries.map((e) => e.key));
      const fresh: ChatEntry[] = [];
      for (const message of result.messages) {
        if (known.has(message.id)) continue;
        known.add(message.id);
        fresh.push({ kind: "operator", key: message.id, text: message.text });
      }
      const entries =
        fresh.length > 0 ? [...state.entries, ...fresh] : state.entries;
      set({
        entries,
        status: result.status,
        handoffTicketId: result.handoffTicketId,
        operatorCursor: result.messages.at(-1)?.id ?? state.operatorCursor,
        ...(fresh.length > 0
          ? { announcement: operatorAnnouncement(fresh.map((e) => e.text)) }
          : {}),
        ...(repliedSinceNotice(entries) ? { waitingText: "" } : {}),
      });
    },
    async retry() {
      if (!isFailed(state) || !state.turn) return;
      const turn: ChatTurn = {
        ...state.turn,
        status: "replying",
        reply: "",
        cards: [],
        citations: [],
      };
      set({ turn, announcement: "", noticeText: "", waitingText: "" });
      await runTurn(turn);
    },
  };
}
