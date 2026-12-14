"use client";

// The actions of one login-screen stub (DESIGN.md §5.12 "Actions and the
// signed-in state"; Decision log "Signed-in roles on the login screen").
// Not signed in: "Sign in as …". Signed in: a button-style link ("Continue
// as …" or "Open operator panel") and a text-style "Sign out" for that role.
// A failed request shows an alert (the generic text, or the login limit
// notice, US-9b) on its own line below the actions row, never inside it.
// After a sign-out here the stub re-renders with its sign-in button, which
// takes the focus.

import Link from "next/link";
import { useEffect, useRef } from "react";
import { SIGN_IN_ERROR, useSignIn, type SignInPersona } from "./sign-in-button";
import { useSignOut } from "./sign-out-button";

type GuestActionsProps =
  | {
      role: "customer";
      persona: "a" | "b" | "c";
      name: string;
      signedIn: boolean;
    }
  | { role: "operator"; signedIn: boolean };

export function GuestActions(props: GuestActionsProps) {
  const { role, signedIn } = props;
  const customer = props.role === "customer";
  const persona: SignInPersona = customer ? props.persona : "operator";
  const target = customer ? "/chat" : "/operator";
  const signInLabel = customer
    ? `Sign in as ${props.name}`
    : "Sign in as operator";
  const continueLabel = customer
    ? `Continue as ${props.name}`
    : "Open operator panel";

  const signInButton = useRef<HTMLButtonElement>(null);
  const focusAfterSignOut = useRef(false);
  const signIn = useSignIn(persona, target);
  const signOut = useSignOut(role, () => {
    focusAfterSignOut.current = true;
  });

  useEffect(() => {
    if (!signedIn && focusAfterSignOut.current) {
      focusAfterSignOut.current = false;
      signInButton.current?.focus();
    }
  }, [signedIn]);

  // Sign-out keeps the generic text; sign-in may show a limit notice
  // (US-9b).
  const alert = signedIn
    ? signOut.failed
      ? SIGN_IN_ERROR
      : null
    : signIn.alert;

  return (
    <>
      <div className="guest-actions">
        {signedIn ? (
          <>
            <Link href={target} className="button-link">
              {continueLabel}
            </Link>
            <button
              type="button"
              className="text-button"
              aria-label={`Sign out (${role})`}
              disabled={signOut.disabled}
              onClick={signOut.signOut}
            >
              Sign out
            </button>
          </>
        ) : (
          <button
            ref={signInButton}
            type="button"
            disabled={signIn.disabled}
            onClick={signIn.signIn}
          >
            {signInLabel}
          </button>
        )}
      </div>
      {alert !== null && (
        <p role="alert" className="text-small text-paper">
          {alert}
        </p>
      )}
    </>
  );
}
