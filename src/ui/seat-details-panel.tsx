// The seat map's details panel (US-8b; DESIGN.md §5.8 "Details panel"):
// always there, the card's one polite live region, so it never holds another
// one. Facts look as on the ticket card (§5.7), an error as §5.10. Every
// text is React text (escaped).

import { CHAT_ERROR } from "./chat-controller";
import {
  loadingFactRows,
  seatFactRows,
  type SeatDetailsState,
} from "./seat-details";

const label = "text-label text-paper-muted uppercase";

const valueClass =
  "seat-fact-value font-semibold wrap-anywhere tabular-nums lining-nums";
// A fact's place in the grid (.seat-facts in globals.css).
const factClass = (name: string) => `seat-fact seat-fact-${name.toLowerCase()}`;

// A fact's value; null is a still bar in its place.
function FactValue({ name, value }: { name: string; value: string | null }) {
  if (value === null) return <span className="seat-fact-bar" />;
  if (name !== "Status") return value;
  return (
    <span className="text-label border border-paper-muted px-2 uppercase">
      {value}
    </span>
  );
}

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
      // The size the panel will have, hidden from assistive technology,
      // which hears the words instead.
      return (
        <>
          <p className="sr-only">Looking up this seat.</p>
          <div aria-hidden="true" className="seat-facts">
            {loadingFactRows(state.seat).map((fact) => (
              <div key={fact.label} className={factClass(fact.label)}>
                <div className={label}>{fact.label}</div>
                <div className={valueClass}>
                  <FactValue name={fact.label} value={fact.value} />
                </div>
              </div>
            ))}
          </div>
        </>
      );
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
        <dl className="seat-facts">
          {seatFactRows(state.seat, state.facts).map((fact) => (
            <div key={fact.label} className={factClass(fact.label)}>
              <dt className={label}>{fact.label}</dt>
              <dd className={valueClass}>
                <FactValue name={fact.label} value={fact.value} />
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
      className="seat-details relative grid justify-items-start gap-3.5"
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
