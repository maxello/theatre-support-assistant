// The waiting message and the demo hint after a handoff (US-16b; DESIGN.md
// §5.14; SPEC §3.4 "Guiding the visitor through the loop"): on the dark log,
// a rule on the left edge. The link-button opens the operator panel for the
// ticket in a new tab and appears once the ticket id is known (plan answer
// 5). Visual only, no role: the chat announces the waiting message through
// its own status, and the hint is not announced.

import { WAITING_MESSAGE } from "./chat-controller";

export const DEMO_HINT =
  "Demo: no one is on duty here, so you can answer as the operator yourself.";

interface HandoffGroupProps {
  // The waiting message shows until the first operator reply after the
  // latest notice.
  waiting: boolean;
  ticketId: string | null;
}

export function HandoffGroup({ waiting, ticketId }: HandoffGroupProps) {
  return (
    <div className="max-w-2xl space-y-3 self-start border-l border-paper-muted pl-3.5">
      {waiting && <p className="wrap-anywhere">{WAITING_MESSAGE}</p>}
      <p className="text-paper-muted">{DEMO_HINT}</p>
      {ticketId !== null && (
        <div>
          <a
            href={`/operator?ticket=${encodeURIComponent(ticketId)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="button-link"
          >
            Open operator panel
            <span aria-hidden="true"> ↗</span>
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </div>
      )}
    </div>
  );
}
