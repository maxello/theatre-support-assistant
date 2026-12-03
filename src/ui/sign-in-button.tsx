"use client";

// One-click demo sign-in (SPEC §3.2): POST /api/demo-login, then navigate.
// The target pages are dynamic, so they read the new session on the server.

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";

const subscribe = () => () => {};

// False during server rendering and before hydration, so the button stays
// disabled until its click handler is attached.
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}

interface SignInButtonProps {
  persona: "a" | "b" | "c" | "operator";
  label: string;
  redirectTo: "/chat" | "/operator";
}

export function SignInButton({
  persona,
  label,
  redirectTo,
}: SignInButtonProps) {
  const hydrated = useHydrated();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signIn() {
    setBusy(true);
    setFailed(false);
    try {
      const response = await fetch("/api/demo-login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ persona }),
      });
      if (!response.ok) throw new Error("Sign-in failed");
      router.push(redirectTo);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" disabled={!hydrated || busy} onClick={signIn}>
        {label}
      </button>
      {failed && <p role="alert">Something went wrong. Please try again.</p>}
    </>
  );
}
