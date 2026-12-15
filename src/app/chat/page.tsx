import Link from "next/link";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { loadLatestConversation } from "@/server/chat-history";
import { loadChatLimits } from "@/server/limits/chat-limits";
import { getSession } from "@/server/session";
import { ChatScreen } from "@/ui/chat-screen";
import { SignOutButton } from "@/ui/sign-out-button";

// The chat (SPEC §9.2 screen 2; Decision log "Chat page behaviour"):
// customer session only; opens with the latest conversation of (session
// user, visitor), loaded here without creating one.
export default async function ChatPage() {
  const session = await getSession("customer");
  if (!session) redirect("/");

  const now = new Date();
  // Expired conversations are skipped (US-10).
  const history = await loadLatestConversation(getDb(), {
    userId: session.userId,
    visitorId: session.visitorId,
    now,
  });
  const limits = await loadChatLimits(getDb(), { now });

  return (
    <div className="flex h-dvh flex-col">
      {/* DESIGN.md §5.11: a pinstripe band with a row of holes on its
          bottom edge. */}
      <header className="surface">
        <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-x-3.5 gap-y-2 px-4 pt-3.5 pb-3">
          <div className="mr-auto grid gap-0.5">
            <p className="text-label text-paper-muted uppercase">
              Signed in as
            </p>
            <p className="font-display text-heading">{session.displayName}</p>
          </div>
          <Link href="/">Switch persona</Link>
          <SignOutButton role="customer" label="Sign out" />
        </div>
        <div aria-hidden="true" className="holes" />
      </header>
      <main className="flex min-h-0 flex-1 flex-col">
        <h1 className="sr-only">Chat with the box office</h1>
        <ChatScreen
          persona={session.personaKey ?? ""}
          initial={history ?? { conversationId: null, messages: [] }}
          now={now.toISOString()}
          maxMessageChars={limits.maxMessageChars}
          closedNotice={limits.closedNotice}
        />
      </main>
    </div>
  );
}
