import Link from "next/link";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { loadLatestConversation } from "@/server/chat-history";
import { getSession } from "@/server/session";
import { ChatScreen } from "@/ui/chat-screen";
import { SignOutButton } from "@/ui/sign-out-button";

// The chat (SPEC §9.2 screen 2; Decision log "Chat page behaviour"):
// customer session only; opens with the latest conversation of (session
// user, visitor), loaded here without creating one.
export default async function ChatPage() {
  const session = await getSession("customer");
  if (!session) redirect("/");

  const history = await loadLatestConversation(getDb(), {
    userId: session.userId,
    visitorId: session.visitorId,
  });

  return (
    <div className="flex h-dvh flex-col">
      <header className="border-b border-paper-muted">
        <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
          <p className="mr-auto">Signed in as {session.displayName}</p>
          <Link href="/">Switch persona</Link>
          <SignOutButton role="customer" label="Sign out" />
        </div>
      </header>
      <main className="flex min-h-0 flex-1 flex-col">
        <h1 className="sr-only">Chat with the box office</h1>
        <ChatScreen
          persona={session.personaKey ?? ""}
          initial={history ?? { conversationId: null, messages: [] }}
        />
      </main>
    </div>
  );
}
