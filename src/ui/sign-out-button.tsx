"use client";

// Per-role sign-out (SPEC §3.4): POST /api/logout { role }, then go to the
// login screen (or refresh it), which reads the remaining sessions.

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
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
  // False once the user has left the page the button is on.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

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
      // Answered after the user went to another page (the operator back in
      // the chat): they stay there. Read now, not at the click.
      if (!mounted.current && window.location.pathname !== "/") return;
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

interface SignOutButtonViewProps {
  label: string;
  // An accessible name that begins with the visible text, such as "Sign out
  // (operator)" (WCAG 2.5.3).
  ariaLabel?: string;
  disabled: boolean;
  failed: boolean;
  onSignOut: () => void;
}

// The button and its alert without the request: the operator header
// renders it with the panel's sign-out state (a static render in tests).
export function SignOutButtonView({
  label,
  ariaLabel,
  disabled,
  failed,
  onSignOut,
}: SignOutButtonViewProps) {
  return (
    <>
      <button
        type="button"
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={onSignOut}
      >
        {label}
      </button>
      {failed && <p role="alert">Something went wrong. Please try again.</p>}
    </>
  );
}

interface SignOutButtonProps {
  role: SignOutRole;
  label: string;
  ariaLabel?: string;
}

export function SignOutButton({ role, label, ariaLabel }: SignOutButtonProps) {
  const { disabled, failed, signOut } = useSignOut(role);

  return (
    <SignOutButtonView
      label={label}
      ariaLabel={ariaLabel}
      disabled={disabled}
      failed={failed}
      onSignOut={signOut}
    />
  );
}
