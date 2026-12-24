"use client";

// The chat (SPEC §9.1, §9.2; DESIGN.md §5.9-§5.11; Decision log "Chat live
// regions", "Chat page behaviour"). The turn logic lives in chat-controller;
// this component renders its state:
// - the message log ("Conversation"): not live, `aria-busy` while a reply
//   streams; streamed text renders here and is never announced;
// - the replying indicator: its own `aria-live="polite"` region;
// - the reply announcer: visually hidden `aria-live="polite"`, holding the
//   complete reply after `done`;
// - errors and notices only through `role="status"`; the waiting message
//   after a handoff through a second status (US-16b, plan R1);
// - operator replies as "Duty manager", and while handed off the waiting
//   message and demo hint after the log's messages; polling runs from here
//   (US-16b; DESIGN.md §5.14);
// - a closed chat (spent daily budget, US-9b): the budget notice at the end
//   of the log, and the textarea and Send disabled and described by it.
// All text is rendered as React text (escaped), line breaks kept; citation
// quotes go through the own quote renderer (US-11c).

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  CHAT_ERROR,
  ChatMeSchema,
  createChatController,
  handoffGroup,
  isFailed,
  isReplying,
  lastOperatorId,
  showsChips,
  type ChatInitial,
  type ChatMe,
} from "./chat-controller";
import { ReplyCitations } from "./citation-block";
import { ChatNotice } from "./chat-notice";
import { Composer } from "./composer";
import { ErrorFrame } from "./error-frame";
import { HandoffGroup } from "./handoff-group";
import { createHandoffPoller, type HandoffPoller } from "./handoff-poller";
import { CustomerMessage, StaffMessage } from "./messages";
import { ReplyCards } from "./reply-cards";
import { ReplyingIndicator } from "./replying-indicator";
import { useHydrated } from "./sign-in-button";
import { SUGGESTED_QUESTIONS } from "./suggested-questions";

async function fetchMe(): Promise<ChatMe> {
  const response = await fetch("/api/me", { cache: "no-store" });
  if (!response.ok) throw new Error("GET /api/me failed");
  return ChatMeSchema.parse(await response.json());
}

interface ChatProps {
  persona: string;
  initial: ChatInitial;
  // The server's time of this render (ISO), for the first render's card
  // dates, so hydration matches the server HTML.
  now: string;
  // The client clock, read once at mount (injectable).
  clock?: () => Date;
  // The composer's character limit (US-9b).
  maxMessageChars: number;
  // The budget notice when the chat opens closed (US-9b), else null.
  closedNotice: string | null;
  // A chat restored by browser back that waits for its current data: blank
  // and unusable (Decision log "Chat browser back").
  loading?: boolean;
  onSend: () => void;
  onUnauthorized: () => void;
  onPersonaSwitched: (displayName: string) => void;
}

export function Chat({
  persona,
  initial,
  now: serverNow,
  clock = () => new Date(),
  maxMessageChars,
  closedNotice,
  loading = false,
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
  const [text, setText] = useState("");
  // One controller per mount; the parent remounts this component for
  // another persona (key), so the props it captures stay valid. The poller
  // is created after hydration (below) and handed in through setPoller; the
  // controller's callbacks reach it only when they are called.
  const [{ controller, setPoller }] = useState(() => {
    let poller: HandoffPoller | null = null;
    const controller = createChatController(
      { ...initial, closedNotice },
      {
        fetch: (input, init) => fetch(input, init),
        getMe: fetchMe,
        newId: () => crypto.randomUUID(),
        persona,
        onUnauthorized,
        onPersonaSwitched,
        // After a limit hit, only into an empty composer: a draft typed
        // during the turn stays.
        onRestoreText: (restored) =>
          setText((current) => (current === "" ? restored : current)),
        // A streamed handoff: poll at once for the ticket id (answer 5).
        onHandedOff: () => poller?.start({ immediate: true }),
        // A send while handed off resumes polling.
        onHandOffSend: () => poller?.nudge(),
      },
    );
    return {
      controller,
      setPoller: (next: HandoffPoller | null) => {
        poller = next;
      },
    };
  });
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastRef = useRef<HTMLLIElement>(null);
  const streamRef = useRef<HTMLLIElement>(null);
  const closedRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);

  const replying = isReplying(state);
  const closed = state.closed !== null;
  const failed = isFailed(state);
  const streaming =
    replying &&
    state.turn !== null &&
    (state.turn.reply !== "" || state.turn.cards.length > 0);

  // Polling for operator replies (SPEC §5.6): only in the browser, while
  // the tab is visible; started at once for a handed-off conversation.
  useEffect(() => {
    const poller = createHandoffPoller({
      fetch: (input, init) => fetch(input, init),
      conversationId: () => controller.getState().conversationId,
      cursor: () => lastOperatorId(controller.getState()),
      onResult: (result) => controller.applyPoll(result),
      timers: {
        setTimeout: (callback, ms) => window.setTimeout(callback, ms),
        clearTimeout: (handle) => window.clearTimeout(handle as number),
      },
      now: () => Date.now(),
      visibility: {
        isVisible: () => document.visibilityState === "visible",
        subscribe(listener) {
          document.addEventListener("visibilitychange", listener);
          return () =>
            document.removeEventListener("visibilitychange", listener);
        },
      },
    });
    setPoller(poller);
    if (controller.getState().status === "handed_off") {
      poller.start({ immediate: true });
    }
    return () => {
      poller.dispose();
      setPoller(null);
    };
  }, [controller, setPoller]);

  const group = handoffGroup(state);

  // Scroll to the end when a message is added (or a limit notice replaces
  // the user entry: same count, new last key), and once when a streamed
  // reply first appears (its first text_delta), not on every delta.
  const count = state.entries.length;
  const lastKey = state.entries.at(-1)?.key;
  useEffect(() => {
    lastRef.current?.scrollIntoView({ block: "nearest" });
  }, [lastKey]);
  // The handoff group ends the log (DESIGN.md §5.14): when it appears and
  // when its content changes (the button arrives, the waiting message
  // goes), its end is scrolled into view. Runs after the message scroll
  // above, so a reply and the group's change in one update end at the group.
  const groupKey = group
    ? `${group.waiting ? "waiting" : "replied"}|${group.ticketId ?? ""}`
    : null;
  useEffect(() => {
    if (groupKey !== null) {
      groupRef.current?.scrollIntoView({ block: "end" });
    }
  }, [groupKey]);
  useEffect(() => {
    if (streaming) streamRef.current?.scrollIntoView({ block: "nearest" });
  }, [streaming]);
  // The closed notice ends the log: shown on load and when the budget runs
  // out during a send. Closed during a send, the focused textarea becomes
  // disabled, so focus moves to the notice; never on load.
  const openedClosed = useRef(closedNotice !== null);
  useEffect(() => {
    if (!closed) return;
    closedRef.current?.scrollIntoView({ block: "nearest" });
    if (!openedClosed.current) {
      closedRef.current
        ?.querySelector<HTMLElement>("#chat-closed")
        ?.focus({ preventScroll: true });
    }
  }, [closed]);
  // The error ends the log: when a turn fails, a failed "Try again" included,
  // its whole frame is scrolled into view (Decision log "Chat error scroll").
  // Focus does not move.
  useEffect(() => {
    if (failed) errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [failed]);

  // The state guard: a send during a turn is ignored, and the typed text
  // stays (the button's `disabled` is only the visible cue).
  function submit(value: string, fromInput: boolean) {
    const current = controller.getState();
    if (isReplying(current) || current.closed !== null) return;
    if (value.trim() === "") return;
    onSend();
    if (fromInput) setText("");
    void controller.send(value);
    inputRef.current?.focus();
  }

  function tryAgain() {
    void controller.retry();
    inputRef.current?.focus();
  }

  return (
    <>
      {/* `relative`: the log is the containing block of the visually hidden
          (absolute) spans inside it, so its overflow clips them; otherwise
          their place below the visible log stretched the page and /chat
          showed a second scrollbar (US-17b preview fixes). From xl the
          scrollbar's width is reserved on both sides, so the column lines
          up with the header and the composer (DESIGN.md §5.11). Blank while
          loading, it is no tab stop, so the remount never takes focus. */}
      <section
        aria-label="Conversation"
        aria-busy={replying || loading}
        tabIndex={loading ? undefined : 0}
        className="relative min-h-0 flex-1 scroll-pt-4 scroll-pb-4 overflow-y-auto xl:[scrollbar-gutter:stable_both-edges]"
      >
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6">
          {!loading && showsChips(state) && (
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
              if (entry.kind === "operator") {
                return (
                  <StaffMessage
                    key={entry.key}
                    ref={ref}
                    label="Duty manager"
                    text={entry.text}
                  />
                );
              }
              if (entry.kind === "user") {
                return (
                  <CustomerMessage
                    key={entry.key}
                    ref={ref}
                    label="You"
                    text={entry.text}
                  />
                );
              }
              return (
                <StaffMessage
                  key={entry.key}
                  ref={ref}
                  label="Box office"
                  text={entry.text}
                  wide={(entry.cards ?? []).length > 0}
                >
                  <ReplyCards
                    cards={entry.cards ?? []}
                    now={now}
                    onUnauthorized={onUnauthorized}
                  />
                  <ReplyCitations citations={entry.citations ?? []} />
                </StaffMessage>
              );
            })}
            {streaming && (
              <StaffMessage
                ref={streamRef}
                label="Box office"
                text={state.turn?.reply ?? ""}
                wide={(state.turn?.cards ?? []).length > 0}
              >
                <ReplyCards
                  cards={state.turn?.cards ?? []}
                  now={now}
                  onUnauthorized={onUnauthorized}
                />
                <ReplyCitations citations={state.turn?.citations ?? []} />
              </StaffMessage>
            )}
          </ol>

          {group && (
            <div ref={groupRef}>
              <HandoffGroup waiting={group.waiting} ticketId={group.ticketId} />
            </div>
          )}

          {state.closed !== null && (
            <div ref={closedRef}>
              <ChatNotice id="chat-closed" text={state.closed} focusable />
            </div>
          )}

          <div role="status" ref={errorRef}>
            {failed && (
              <ErrorFrame
                text={CHAT_ERROR}
                onRetry={tryAgain}
                retryDisabled={!hydrated}
              />
            )}
          </div>
        </div>
      </section>

      <Composer
        inputId="chat-input"
        inputRef={inputRef}
        label="Your message"
        placeholder="Ask about the playbill, your tickets or house rules"
        maxLength={maxMessageChars}
        value={text}
        onChange={setText}
        onSubmit={() => submit(text, true)}
        inputDisabled={closed || loading}
        sendDisabled={!hydrated || replying || closed || loading}
        describedBy={closed ? "chat-closed" : undefined}
        describeSend
      >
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
        {/* The waiting message after a streamed handoff (US-16b, plan R1),
            read after the notice; cleared by the first reply. */}
        <div role="status" className="sr-only">
          {state.waitingText}
        </div>
      </Composer>
    </>
  );
}
