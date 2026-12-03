import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/server/session";
import { SignOutButton } from "@/ui/sign-out-button";

// Placeholder operator panel (US-1; replaced in US-17): operator session only.
export default async function OperatorPage() {
  const session = await getSession("operator");
  if (!session) redirect("/");

  return (
    <main>
      <h1>Operator panel</h1>
      <p>Signed in as {session.displayName} (operator)</p>
      <SignOutButton role="operator" label="Sign out" />
      <p>
        <Link href="/">Back to sign-in</Link>
      </p>
    </main>
  );
}
