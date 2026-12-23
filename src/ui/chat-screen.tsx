"use client";

// The chat screen's client part (SPEC §3.4; Decision log "Chat page
// behaviour"). It keeps the "You switched to <name> in another tab" status
// outside the chat, which is keyed by persona: after router.refresh() the
// server renders the new persona and its conversation, the chat remounts,
// and the status stays until the next send.

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Chat } from "./chat";
import type { ChatInitial } from "./chat-controller";
import { ChatNotice } from "./chat-notice";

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
        key={persona}
        persona={persona}
        initial={initial}
        now={now}
        maxMessageChars={maxMessageChars}
        closedNotice={closedNotice}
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
