// The operator panel's header band (US-17b; DESIGN.md §5.15, §5.11, §5.12):
// "Operator" above the session's name, "Refresh", a text-style "Sign out"
// for the operator only, and the status line for "Updated at HH:MM".
// Presentational: the panel passes state and handlers.

import { CHAT_ERROR } from "./chat-controller";
import { ErrorFrame } from "./operator-ticket";
import { londonClock } from "./operator-time";
import { SIGN_IN_ERROR } from "./sign-in-button";

export interface OperatorHeaderProps {
  displayName: string;
  // When the last successful Refresh finished (ISO), or null.
  updatedAt: string | null;
  refreshing: boolean;
  refreshFailed: boolean;
  onRefresh: () => void;
  signOutDisabled: boolean;
  signOutFailed: boolean;
  onSignOut: () => void;
}

export function OperatorHeader({
  displayName,
  updatedAt,
  refreshing,
  refreshFailed,
  onRefresh,
  signOutDisabled,
  signOutFailed,
  onSignOut,
}: OperatorHeaderProps) {
  return (
    <header className="surface">
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 px-4 pt-3.5 pb-3 lg:px-6">
        <div className="mr-auto grid gap-0.5">
          <p className="text-label text-paper-muted uppercase">Operator</p>
          <p className="font-display text-heading">{displayName}</p>
        </div>
        <button type="button" disabled={refreshing} onClick={onRefresh}>
          Refresh
        </button>
        <button
          type="button"
          className="text-button"
          aria-label="Sign out (operator)"
          disabled={signOutDisabled}
          onClick={onSignOut}
        >
          Sign out
        </button>
        <p role="status" className="w-full text-small text-paper">
          {updatedAt ? `Updated at ${londonClock(updatedAt)}` : ""}
        </p>
        {refreshFailed && (
          <div className="w-full">
            <ErrorFrame
              text={CHAT_ERROR}
              onRetry={onRefresh}
              retryDisabled={refreshing}
            />
          </div>
        )}
        {signOutFailed && (
          <p role="alert" className="w-full text-small text-paper">
            {SIGN_IN_ERROR}
          </p>
        )}
      </div>
      <div aria-hidden="true" className="holes" />
    </header>
  );
}
