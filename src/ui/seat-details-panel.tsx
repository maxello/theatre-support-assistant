// The seat map's details panel (US-8b; DESIGN.md §5.8 "Details panel"):
// always there, the card's one polite live region, so it never holds another
// one. Facts look as on the ticket card (§5.7), an error as §5.10. Every
// text is React text (escaped).

import { CHAT_ERROR } from "./chat-controller";
import { seatFactRows, type SeatDetailsState } from "./seat-details";

const label = "text-label text-paper-muted uppercase";

interface SeatDetailsPanelProps {
  state: SeatDetailsState;
  onClose: () => void;
  onRetry: () => void;
}

function PanelBody({
  state,
  onRetry,
}: Pick<SeatDetailsPanelProps, "state" | "onRetry">) {
  switch (state.status) {
    case "idle":
      return (
        <p className="text-small text-paper-muted">
          Select a seat to see its view and price.
        </p>
      );
    case "loading":
      return <p>Looking up this seat.</p>;
    case "not_found":
      return <p>We couldn&apos;t find that seat.</p>;
    case "error":
      return (
        <div className="flex flex-col items-start gap-3 border border-paper-muted p-4 outline-1 outline-offset-3 outline-paper-muted">
          <p className="font-semibold">{CHAT_ERROR}</p>
          <button type="button" onClick={onRetry}>
            Try again
          </button>
        </div>
      );
    case "loaded":
      return (
        <dl className="flex flex-wrap gap-x-6 gap-y-3">
          {seatFactRows(state.seat, state.facts).map((fact) => (
            <div
              key={fact.label}
              className={`grid justify-items-start gap-2.5 ${fact.label === "View" ? "w-full" : ""}`}
            >
              <dt className={label}>{fact.label}</dt>
              <dd className="font-semibold wrap-anywhere tabular-nums lining-nums">
                {fact.label === "Status" ? (
                  <span className="text-label border border-paper-muted px-2 uppercase">
                    {fact.value}
                  </span>
                ) : (
                  fact.value
                )}
              </dd>
            </div>
          ))}
        </dl>
      );
  }
}

export function SeatDetailsPanel({
  state,
  onClose,
  onRetry,
}: SeatDetailsPanelProps) {
  return (
    <div
      aria-live="polite"
      className="seat-details grid justify-items-start gap-3.5"
    >
      <PanelBody state={state} onRetry={onRetry} />
      {/* Stays in place from loading to the answer, so it keeps focus. */}
      {state.status !== "idle" && (
        <button type="button" onClick={onClose}>
          Close
        </button>
      )}
    </div>
  );
}
