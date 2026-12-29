// The operator panel's header band (US-17b; DESIGN.md §5.15 "Header band";
// Decision log "US-17b preview fixes" (6)): the chat's header band,
// sticky at the top (not in a window lower than 480px), with "Operator" above the session's name,
// the "Updated at HH:MM" status, "Refresh" as an icon button and the chat's
// "Sign out" for the operator only. The time is always visible and moves with
// every successful poll or refresh; only a refresh is announced, through a
// visually hidden status (US-17c). Below 480px the time has its own row, and
// at 320px the buttons stand closer, so both stay beside the name. A failed
// refresh is shown by the panel on the page below the band. Presentational:
// the panel passes state and handlers.

import type { Ref } from "react";
import { HeaderBand } from "./header-band";
import { londonClock } from "./operator-time";
import { SignOutButtonView } from "./sign-out-button";

// For the panel's focus moves.
export const REFRESH_BUTTON_ID = "operator-refresh";

const updatedText = (instant: string) => `Updated at ${londonClock(instant)}`;

export interface OperatorHeaderProps {
  displayName: string;
  // The time to announce: when the last Refresh finished (ISO), or null
  // before one and after a later poll.
  updatedAt: string | null;
  // The visible time (ISO): how old the data is.
  shownAt?: string;
  refreshing: boolean;
  onRefresh: () => void;
  signOutDisabled: boolean;
  signOutFailed: boolean;
  onSignOut: () => void;
  // The band, measured by the panel for its scroll padding.
  ref?: Ref<HTMLElement>;
}

export function OperatorHeader({
  displayName,
  updatedAt,
  shownAt,
  refreshing,
  onRefresh,
  signOutDisabled,
  signOutFailed,
  onSignOut,
  ref,
}: OperatorHeaderProps) {
  return (
    <HeaderBand
      ref={ref}
      label="Operator"
      name={displayName}
      className="sticky top-0 z-10 [@media(max-height:479.98px)]:static"
    >
      <p role="status" className="sr-only">
        {updatedAt ? updatedText(updatedAt) : ""}
      </p>
      {shownAt !== undefined && (
        // Hidden from screen readers while the status has the same text.
        <p
          aria-hidden={updatedAt !== null}
          className="text-small text-paper max-[30rem]:order-last max-[30rem]:w-full"
        >
          {updatedText(shownAt)}
        </p>
      )}
      <button
        type="button"
        id={REFRESH_BUTTON_ID}
        aria-label="Refresh"
        className="inline-flex size-11 items-center justify-center p-0 max-[22rem]:-mr-2.5"
        disabled={refreshing}
        onClick={onRefresh}
      >
        {/* A circular arrow (DESIGN.md §5.15): 20px, currentColor. */}
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          className="size-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M16.25 10a6.25 6.25 0 1 1-1.83-4.42" />
          <path d="M14.75 2.5v3.25H11.5" />
        </svg>
      </button>
      <SignOutButtonView
        label="Sign out"
        ariaLabel="Sign out (operator)"
        disabled={signOutDisabled}
        failed={signOutFailed}
        onSignOut={onSignOut}
      />
    </HeaderBand>
  );
}
