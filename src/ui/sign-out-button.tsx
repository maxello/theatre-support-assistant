"use client";

// Per-role sign-out (SPEC §3.4): POST /api/logout { role }, then go to the
// login screen (or refresh it), which reads the remaining sessions.

import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { useHydrated } from "./sign-in-button";

interface SignOutButtonProps {
  role: "customer" | "operator";
  label: string;
}

export function SignOutButton({ role, label }: SignOutButtonProps) {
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

  return (
    <>
      <button type="button" disabled={!hydrated || busy} onClick={signOut}>
        {label}
      </button>
      {failed && <p role="alert">Something went wrong. Please try again.</p>}
    </>
  );
}
