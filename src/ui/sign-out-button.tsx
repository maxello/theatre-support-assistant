"use client";

// Per-role sign-out (SPEC §3.4): POST /api/logout { role }, then go to the
// login screen (or refresh it), which reads the remaining sessions.

import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { useHydrated } from "./sign-in-button";

export type SignOutRole = "customer" | "operator";

// The sign-out request and its state, for SignOutButton and the login
// screen's stubs (which place the alert themselves, DESIGN.md §5.12).
// `onSignedOut` runs after a successful sign-out on the login screen.
export function useSignOut(role: SignOutRole, onSignedOut?: () => void) {
  const hydrated = useHydrated();
  const router = useRouter();
  const pathname = usePathname();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    setBusy(true);
    setFailed(false);
    try {
      const response = await fetch("/api/logout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role }),
      });
      if (!response.ok) throw new Error("Sign-out failed");
      if (pathname === "/") {
        onSignedOut?.();
        router.refresh();
        setBusy(false);
      } else {
        router.push("/");
      }
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  return { disabled: !hydrated || busy, failed, signOut };
}

interface SignOutButtonProps {
  role: SignOutRole;
  label: string;
}

export function SignOutButton({ role, label }: SignOutButtonProps) {
  const { disabled, failed, signOut } = useSignOut(role);

  return (
    <>
      <button type="button" disabled={disabled} onClick={signOut}>
        {label}
      </button>
      {failed && <p role="alert">Something went wrong. Please try again.</p>}
    </>
  );
}
