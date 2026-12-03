import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/server/session";
import { SignOutButton } from "@/ui/sign-out-button";

// Placeholder chat page (US-1; replaced in US-5): customer session only.
export default async function ChatPage() {
  const session = await getSession("customer");
  if (!session) redirect("/");

  return (
    <main>
      <h1>Chat</h1>
      <p>Signed in as {session.displayName}</p>
      <SignOutButton role="customer" label="Sign out" />
      <p>
        <Link href="/">Back to sign-in</Link>
      </p>
    </main>
  );
}
