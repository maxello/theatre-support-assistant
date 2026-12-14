"use client";

// One-click demo sign-in (SPEC §3.2): POST /api/demo-login, then navigate.
// The target pages are dynamic, so they read the new session on the server.

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { readLimitNotice } from "./limit-notice";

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

export type SignInPersona = "a" | "b" | "c" | "operator";
export type SignInTarget = "/chat" | "/operator";

export const SIGN_IN_ERROR = "Something went wrong. Please try again.";

export type SignInResult = { ok: true } | { ok: false; alert: string };

// POST /api/demo-login. A login limit hit (429 `login`, US-9b) shows the
// server's notice text; any other failure the generic text.
export async function requestSignIn(
  fetchFn: typeof fetch,
  persona: SignInPersona,
): Promise<SignInResult> {
  try {
    const response = await fetchFn("/api/demo-login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ persona }),
    });
    if (response.ok) return { ok: true };
    const notice = await readLimitNotice(response);
    return {
      ok: false,
      alert: notice?.kind === "login" ? notice.text : SIGN_IN_ERROR,
    };
  } catch {
    return { ok: false, alert: SIGN_IN_ERROR };
  }
}

// The sign-in request and its state, for SignInButton and the login
// screen's stubs (which place the alert themselves, DESIGN.md §5.12).
export function useSignIn(persona: SignInPersona, redirectTo: SignInTarget) {
  const hydrated = useHydrated();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  // The alert's text after a failed sign-in, else null.
  const [alert, setAlert] = useState<string | null>(null);

  async function signIn() {
    setBusy(true);
    setAlert(null);
    const result = await requestSignIn(
      (input, init) => fetch(input, init),
      persona,
    );
    if (result.ok) {
      router.push(redirectTo);
      return;
    }
    setAlert(result.alert);
    setBusy(false);
  }

  return { disabled: !hydrated || busy, alert, signIn };
}

interface SignInButtonProps {
  persona: SignInPersona;
  label: string;
  redirectTo: SignInTarget;
}

export function SignInButton({
  persona,
  label,
  redirectTo,
}: SignInButtonProps) {
  const { disabled, alert, signIn } = useSignIn(persona, redirectTo);

  return (
    <>
      <button type="button" disabled={disabled} onClick={signIn}>
        {label}
      </button>
      {alert !== null && <p role="alert">{alert}</p>}
    </>
  );
}
