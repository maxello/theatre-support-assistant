"use client";

// Auto demo-login for /operator?ticket=<id> without an operator session
// (US-17b; SPEC §3.4; Decision log "US-17 scope" (9), "US-17b details" (1),
// "US-17b plan answers" (10)): one POST /api/demo-login for the operator,
// never a GET that signs in, then the page reloads with the session. The
// messages are the login screen's (requestSignIn).

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { requestSignIn } from "./sign-in-button";

export function OperatorAutoLogin() {
  const router = useRouter();
  // Once per mount, also under Strict Mode's second effect run.
  const started = useRef(false);
  const [alert, setAlert] = useState<string | null>(null);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void requestSignIn((input, init) => fetch(input, init), "operator").then(
      (result) => {
        if (result.ok) router.refresh();
        else setAlert(result.alert);
      },
    );
  }, [router]);

  return (
    <main className="mx-auto w-full max-w-3xl px-4 pt-7 pb-8">
      <h1 className="sr-only">Operator panel</h1>
      <p role="status" className="sr-only">
        {alert === null ? "Signing in as the operator." : ""}
      </p>
      {alert !== null && (
        <div className="space-y-3">
          <p role="alert">{alert}</p>
          <p>
            <Link href="/">Go to the login screen</Link>
          </p>
        </div>
      )}
    </main>
  );
}
