"use client";

// The chat screen's client part (SPEC §3.4; Decision log "Chat page
// behaviour"). It keeps the "You switched to <name> in another tab" status
// outside the chat, which is keyed by persona: after router.refresh() the
// server renders the new persona and its conversation, the chat remounts,
// and the status stays until the next send.
//
// Browser back restores the page with its old payload (Decision log "Chat
// browser back"). The chat is then blank while router.refresh() loads the
// current page data, and remounts with it as on a normal load. If that
// request fails, Next falls back to a full page load.

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Chat } from "./chat";
import type { ChatInitial } from "./chat-controller";
import { ChatNotice } from "./chat-notice";
import { createShownPayloads } from "./shown-payloads";

const shownPayloads = createShownPayloads();

const BLANK: ChatInitial = { conversationId: null, messages: [] };

interface ChatScreenProps {
  persona: string;
  initial: ChatInitial;
  // The server's time of this render (ISO), passed to the chat's cards.
  now: string;
  maxMessageChars: number;
  closedNotice: string | null;
}

export function ChatScreen({
  persona,
  initial,
  now,
  maxMessageChars,
  closedNotice,
}: ChatScreenProps) {
  const router = useRouter();
  const [switchedTo, setSwitchedTo] = useState<string | null>(null);
  // The old payload's `now` if this screen was restored with one, else null.
  // Loading ends with the next payload, even one with the same data.
  const [restoredNow] = useState(() => (shownPayloads.has(now) ? now : null));
  const loading = restoredNow === now;
  useEffect(() => {
    shownPayloads.add(now);
  }, [now]);
  useEffect(() => {
    if (restoredNow !== null) router.refresh();
  }, [restoredNow, router]);

  return (
    <>
      <div role="status" className="mx-auto w-full max-w-5xl px-4">
        {switchedTo && (
          <div className="mt-4">
            <ChatNotice text={`You switched to ${switchedTo} in another tab`} />
          </div>
        )}
      </div>
      <Chat
        key={loading ? "loading" : persona}
        loading={loading}
        persona={persona}
        initial={loading ? BLANK : initial}
        now={now}
        maxMessageChars={maxMessageChars}
        closedNotice={loading ? null : closedNotice}
        onSend={() => setSwitchedTo(null)}
        onUnauthorized={() => router.push("/")}
        onPersonaSwitched={(displayName) => {
          setSwitchedTo(displayName);
          router.refresh();
        }}
      />
    </>
  );
}
