// The operator queue pane (US-17b; DESIGN.md §5.15 "Queue pane", "Status
// tag"): heading with "· N of M", the Status and Type filters, the list of
// row buttons in the API's order. Presentational. From lg the column sticks
// under the header band and only the list scrolls (`.operator-queue` in
// globals.css); below lg the page scrolls as a whole.

import {
  categoryLabel,
  filterQueue,
  queueCountText,
  statusLabel,
  typeLabel,
  type QueueFilters,
  type QueueRow,
  type TicketStatus,
} from "./operator-panel-state";
import { relativeTime } from "./operator-time";

export interface OperatorQueueProps {
  // The whole (unfiltered) queue, in the API's order.
  items: readonly QueueRow[];
  filters: QueueFilters;
  onFiltersChange: (filters: QueueFilters) => void;
  // The open ticket's id, or null.
  openId: string | null;
  now: string;
  onOpen: (id: string) => void;
}

// The id of a row's button, for the panel's focus moves.
export const queueRowId = (ticketId: string) => `operator-row-${ticketId}`;

const TAG: Record<TicketStatus, string> = {
  open: "border-gold text-gold",
  in_progress: "border-paper text-paper",
  resolved: "border-dashed border-paper-muted text-paper-muted",
};

// The status as a word in a frame; colour only repeats it (DESIGN.md §1).
export function StatusTag({ status }: { status: TicketStatus }) {
  return (
    <span
      className={`inline-block border px-1.5 text-label uppercase ${TAG[status]}`}
    >
      {statusLabel(status)}
    </span>
  );
}

const STATUS_OPTIONS: [QueueFilters["status"], string][] = [
  ["all", "All"],
  ["open", "Open"],
  ["in_progress", "In progress"],
  ["resolved", "Resolved"],
];
const TYPE_OPTIONS: [QueueFilters["type"], string][] = [
  ["all", "All"],
  ["handoff", "Handoffs"],
  ["ticket", "Support tickets"],
];

interface FilterProps<V extends string> {
  id: string;
  label: string;
  value: V;
  options: [V, string][];
  onChange: (value: V) => void;
}

// A native select with its visible label; the system arrow is replaced by
// a chevron 14px inside the right edge (Decision log "Operator panel look"
// (7)).
function Filter<V extends string>({
  id,
  label,
  value,
  options,
  onChange,
}: FilterProps<V>) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <label htmlFor={id} className="text-label text-paper-muted uppercase">
        {label}
      </label>
      <div className="relative">
        <select
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value as V)}
          className="min-h-11 w-full appearance-none border border-paper-muted bg-curtain pr-10 pl-3 text-body text-paper hover:border-paper"
        >
          {options.map(([optionValue, text]) => (
            <option key={optionValue} value={optionValue}>
              {text}
            </option>
          ))}
        </select>
        <svg
          aria-hidden="true"
          viewBox="0 0 12 8"
          className="pointer-events-none absolute top-1/2 right-3.5 h-2 w-3 -translate-y-1/2 text-paper-muted"
        >
          <path
            d="M1 1.5l5 5 5-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          />
        </svg>
      </div>
    </div>
  );
}

export function OperatorQueue({
  items,
  filters,
  onFiltersChange,
  openId,
  now,
  onOpen,
}: OperatorQueueProps) {
  const shown = filterQueue(items, filters);

  return (
    <section aria-label="Queue" className="flex flex-col lg:min-h-0 lg:w-80">
      <h2 className="font-sans text-label text-paper-muted uppercase">
        Queue{" "}
        <span className="text-small font-normal tracking-normal normal-case">
          {queueCountText(shown.length, items.length)}
        </span>
      </h2>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <Filter
          id="operator-filter-status"
          label="Status"
          value={filters.status}
          options={STATUS_OPTIONS}
          onChange={(status) => onFiltersChange({ ...filters, status })}
        />
        <Filter
          id="operator-filter-type"
          label="Type"
          value={filters.type}
          options={TYPE_OPTIONS}
          onChange={(type) => onFiltersChange({ ...filters, type })}
        />
      </div>
      {shown.length === 0 ? (
        <p className="mt-4 text-paper-muted">No tickets match these filters.</p>
      ) : (
        // The list reaches 5px past the rows, so it does not clip their
        // focus ring; from lg up to the divider line on the right, where the
        // rows' fixed width leaves room for a scrollbar.
        <ul className="-mx-1.25 mt-2.75 space-y-2.5 p-1.25 lg:-mr-6 lg:min-h-0 lg:pr-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-contain">
          {shown.map((ticket) => {
            const open = ticket.id === openId;
            return (
              <li key={ticket.id} className="lg:w-80">
                <button
                  type="button"
                  id={queueRowId(ticket.id)}
                  aria-current={open ? "true" : undefined}
                  onClick={() => onOpen(ticket.id)}
                  className={`grid w-full gap-1.5 px-3.5 py-3 text-left ${
                    open
                      ? "border-gold outline-1 -outline-offset-4 outline-gold focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-paper"
                      : ""
                  }`}
                >
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-paper-muted">
                    <StatusTag status={ticket.status} />
                    <span>{typeLabel(ticket.type)}</span>
                    <span>{categoryLabel(ticket.category)}</span>
                  </span>
                  <span className="font-display text-body wrap-anywhere">
                    {ticket.subject}
                  </span>
                  <span className="flex flex-wrap gap-x-2 text-small text-paper-muted">
                    <span className="wrap-anywhere">{ticket.customerName}</span>
                    <span>{relativeTime(ticket.createdAt, now)}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
