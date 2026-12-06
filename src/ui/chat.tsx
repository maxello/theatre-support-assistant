"use client";

// The chat (SPEC §9.1, §9.2; DESIGN.md §5.9-§5.11; Decision log "Chat live
// regions", "Chat page behaviour"). The turn logic lives in chat-controller;
// this component renders its state:
// - the message log ("Conversation"): not live, `aria-busy` while a reply
//   streams; streamed text renders here and is never announced;
// - the replying indicator: its own `aria-live="polite"` region;
// - the reply announcer: visually hidden `aria-live="polite"`, holding the
//   complete reply after `done`;
// - errors and notices only through `role="status"`.
// All text is rendered as React text (escaped), line breaks kept.

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  CHAT_ERROR,
  ChatMeSchema,
  createChatController,
  isFailed,
  isReplying,
  showsChips,
  type ChatInitial,
  type ChatMe,
} from "./chat-controller";
import type { EventCardData } from "@/agent/events";
import { ChatNotice } from "./chat-notice";
import { EventCard } from "./event-card";
import { ReplyingIndicator } from "./replying-indicator";
import { useHydrated } from "./sign-in-button";
import { SUGGESTED_QUESTIONS } from "./suggested-questions";

// The message field grows with its text up to this many lines, then scrolls
// (DESIGN.md §5.11).
const MAX_INPUT_LINES = 6;

// Fits the field's height to its text: from its starting rows up to
// MAX_INPUT_LINES, measured from its own line height and padding. Below the
// cap it never scrolls, so no scrollbar shows for a fraction of a pixel.
function fitInput(input: HTMLTextAreaElement) {
  const style = getComputedStyle(input);
  // Rounded up: scrollHeight is a whole number, so text of exactly six lines
  // must not count as overflowing a fractional cap.
  const max = Math.ceil(
    parseFloat(style.lineHeight) * MAX_INPUT_LINES +
      parseFloat(style.paddingTop) +
      parseFloat(style.paddingBottom),
  );
  input.style.height = "auto";
  const full = input.scrollHeight;
  input.style.height = `${Math.min(full, max)}px`;
  input.style.overflowY = full > max ? "auto" : "hidden";
}

async function fetchMe(): Promise<ChatMe> {
  const response = await fetch("/api/me", { cache: "no-store" });
  if (!response.ok) throw new Error("GET /api/me failed");
  return ChatMeSchema.parse(await response.json());
}

const label = "text-label text-paper-muted uppercase";
const messageText = "mt-1 whitespace-pre-wrap wrap-anywhere";

// A reply with cards takes the full width up to its cap: the card's
// container query measures the card, which has no width of its own.
const replyItem = (hasCards: boolean) =>
  hasCards ? "w-full max-w-2xl self-start" : "max-w-2xl self-start";

// Event cards under a reply's text (US-6b, DESIGN.md §4: 12px apart), read
// as a named list in the log; never announced (SPEC §9.1).
function Performances({ cards, now }: { cards: EventCardData[]; now: Date }) {
  if (cards.length === 0) return null;
  return (
    <ul aria-label="Performances" className="mt-3 flex flex-col gap-3">
      {cards.map((card) => (
        <li key={card.eventId}>
          <EventCard data={card} now={now} />
        </li>
      ))}
    </ul>
  );
}

interface ChatProps {
  persona: string;
  initial: ChatInitial;
  // The server's time of this render (ISO), for the first render's card
  // dates, so hydration matches the server HTML.
  now: string;
  // The client clock, read once at mount (injectable).
  clock?: () => Date;
  onSend: () => void;
  onUnauthorized: () => void;
  onPersonaSwitched: (displayName: string) => void;
}

export function Chat({
  persona,
  initial,
  now: serverNow,
  clock = () => new Date(),
  onSend,
  onUnauthorized,
  onPersonaSwitched,
}: ChatProps) {
  const hydrated = useHydrated();
  // Cards are worded against the server's now until hydration, then the
  // client clock captured at mount; no refresh at midnight (known limit,
  // plan decision 7).
  const [clientNow] = useState(clock);
  const now = hydrated ? clientNow : new Date(serverNow);
  // One controller per mount; the parent remounts this component for
  // another persona (key), so the props it captures stay valid.
  const [controller] = useState(() =>
    createChatController(initial, {
      fetch: (input, init) => fetch(input, init),
      getMe: fetchMe,
      newId: () => crypto.randomUUID(),
      persona,
      onUnauthorized,
      onPersonaSwitched,
    }),
  );
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastRef = useRef<HTMLLIElement>(null);
  const streamRef = useRef<HTMLLIElement>(null);

  const replying = isReplying(state);
  const streaming =
    replying &&
    state.turn !== null &&
    (state.turn.reply !== "" || state.turn.cards.length > 0);

  // On every change of the text, typing and clearing after a send alike.
  useLayoutEffect(() => {
    if (inputRef.current) fitInput(inputRef.current);
  }, [text]);

  // Scroll to the end when a message is added, and once when a streamed
  // reply first appears (its first text_delta), not on every delta.
  const count = state.entries.length;
  useEffect(() => {
    lastRef.current?.scrollIntoView({ block: "nearest" });
  }, [count]);
  useEffect(() => {
    if (streaming) streamRef.current?.scrollIntoView({ block: "nearest" });
  }, [streaming]);

  // The state guard: a send during a turn is ignored, and the typed text
  // stays (the button's `disabled` is only the visible cue).
  function submit(value: string, fromInput: boolean) {
    if (isReplying(controller.getState())) return;
    if (value.trim() === "") return;
    onSend();
    if (fromInput) setText("");
    void controller.send(value);
    inputRef.current?.focus();
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submit(text, true);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      submit(text, true);
    }
  }

  function tryAgain() {
    void controller.retry();
    inputRef.current?.focus();
  }

  return (
    <>
      <section
        aria-label="Conversation"
        aria-busy={replying}
        tabIndex={0}
        className="min-h-0 flex-1 scroll-pt-4 scroll-pb-4 overflow-y-auto"
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6">
          {showsChips(state) && (
            <div className="flex flex-col gap-4">
              <p className="font-script text-script text-gold">Good evening</p>
              <p>Ask me about the playbill, your tickets or house rules.</p>
              <ul
                aria-label="Suggested questions"
                className="flex flex-wrap gap-2"
              >
                {SUGGESTED_QUESTIONS.map((question) => (
                  <li key={question}>
                    <button
                      type="button"
                      disabled={!hydrated || replying}
                      onClick={() => submit(question, false)}
                      className="text-left"
                    >
                      {question}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <ol aria-label="Messages" className="flex flex-col gap-6">
            {state.entries.map((entry, index) => {
              const ref = index === count - 1 ? lastRef : undefined;
              if (entry.kind === "notice") {
                return (
                  <li key={entry.key} ref={ref}>
                    <ChatNotice text={entry.text} />
                  </li>
                );
              }
              if (entry.kind === "user") {
                return (
                  <li
                    key={entry.key}
                    ref={ref}
                    className="max-w-xl self-end border-r border-paper-muted pr-3 text-right"
                  >
                    <p className={label}>You</p>
                    <p className={messageText}>{entry.text}</p>
                  </li>
                );
              }
              return (
                <li
                  key={entry.key}
                  ref={ref}
                  className={replyItem((entry.cards ?? []).length > 0)}
                >
                  <p className={label}>Box office</p>
                  <p className={messageText}>{entry.text}</p>
                  <Performances cards={entry.cards ?? []} now={now} />
                </li>
              );
            })}
            {streaming && (
              <li
                ref={streamRef}
                className={replyItem((state.turn?.cards ?? []).length > 0)}
              >
                <p className={label}>Box office</p>
                <p className={messageText}>{state.turn?.reply}</p>
                <Performances cards={state.turn?.cards ?? []} now={now} />
              </li>
            )}
          </ol>

          <div role="status">
            {isFailed(state) && (
              <div className="flex flex-col items-start gap-3 border border-paper-muted p-4 outline-1 outline-offset-3 outline-paper-muted">
                <p className="font-semibold">{CHAT_ERROR}</p>
                <button type="button" disabled={!hydrated} onClick={tryAgain}>
                  Try again
                </button>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* DESIGN.md §5.11: a pinstripe band with a row of holes on its top
          edge. */}
      <div className="surface">
        <div aria-hidden="true" className="holes" />
        <div className="mx-auto w-full max-w-3xl px-4 pt-2.5 pb-4">
          <div id="chat-indicator" aria-live="polite" className="min-h-6">
            {replying && <ReplyingIndicator />}
          </div>
          <div id="chat-announcer" aria-live="polite" className="sr-only">
            {state.announcement}
          </div>
          {/* Notices are read out from here: a status already on the page,
              not the new log entry (SPEC §9.1). */}
          <div role="status" className="sr-only">
            {state.noticeText}
          </div>
          {/* One framed slot: the focus ring goes round the slot, not the
              textarea (DESIGN.md §5.11). */}
          <form
            onSubmit={onSubmit}
            className="mt-2 flex items-end gap-2 border border-paper-muted bg-curtain py-1.5 pr-1.5 pl-3 has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-3 has-[textarea:focus-visible]:outline-paper"
          >
            <label htmlFor="chat-input" className="sr-only">
              Your message
            </label>
            <textarea
              id="chat-input"
              ref={inputRef}
              rows={2}
              maxLength={4000}
              placeholder="Ask about the playbill, your tickets or house rules"
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={onKeyDown}
              className="min-w-0 flex-1 resize-none overflow-y-hidden border-0 bg-transparent py-1.5 text-body text-paper placeholder:text-paper-muted focus-visible:outline-none"
            />
            <button type="submit" disabled={!hydrated || replying}>
              Send
            </button>
          </form>
        </div>
      </div>
    </>
  );
}
