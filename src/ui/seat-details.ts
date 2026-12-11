// The selected seat and its details, without React (US-8b; SPEC §5.6;
// Decision log "Seat details", "US-8b details"). A small store per seat map
// card, read with useSyncExternalStore; `fetch` and navigation are injected.
//
// Every select, retry and close makes the requests before it stale: their
// answers change nothing, whatever they are.

import { z } from "zod";
import type { SeatMapSeat } from "@/agent/events";
import { priceLabel, zoneLabel } from "@/agent/tools/labels";
import { SECTION_WORDS } from "./seat-map-geometry";

// GET /api/halls/:key/seats/:section/:row/:n (SPEC §5.6), validated where
// the UI reads it. Unknown fields are ignored.
export const SeatResponse = z.object({
  seat: z.object({
    section: z.enum(["studio", "stalls", "balcony"]),
    row: z.number().int().positive(),
    number: z.number().int().positive(),
    priceZone: z.string().min(1),
    pricePence: z.number().int().nonnegative(),
    isWheelchair: z.boolean(),
    viewDescription: z.string().nullable(),
  }),
});
export type SeatFactsView = z.infer<typeof SeatResponse>["seat"];

export type SeatDetailsState =
  | { status: "idle" }
  | { status: "loading" | "not_found" | "error"; seat: SeatMapSeat }
  | { status: "loaded"; seat: SeatMapSeat; facts: SeatFactsView };

export interface SeatDetailsDeps {
  hallKey: string;
  fetch: typeof fetch;
  onUnauthorized: () => void;
}

export interface SeatDetails {
  getState(): SeatDetailsState;
  subscribe(listener: () => void): () => void;
  select(seat: SeatMapSeat): Promise<void>;
  retry(): Promise<void>;
  close(): void;
}

export interface SeatFactRow {
  label: string;
  value: string;
}

// What the map draws: the state in the card's snapshot.
const STATUS_WORDS: Record<SeatMapSeat["state"], string> = {
  available: "Available",
  sold: "Sold",
  yours: "Your seat",
};

// The details panel's facts: the status from the card snapshot, the rest
// from the seat route. A price zone the seed does not use is left out.
export function seatFactRows(
  seat: SeatMapSeat,
  facts: SeatFactsView,
): SeatFactRow[] {
  const zone = zoneLabel(facts.priceZone);
  return [
    { label: "Section", value: SECTION_WORDS[facts.section] },
    { label: "Row", value: String(facts.row) },
    { label: "Seat", value: String(facts.number) },
    { label: "Status", value: STATUS_WORDS[seat.state] },
    ...(zone ? [{ label: "Zone", value: zone }] : []),
    { label: "Price", value: priceLabel(facts.pricePence) },
    {
      label: "Access",
      value: facts.isWheelchair ? "Wheelchair space" : "Standard seat",
    },
    {
      label: "View",
      value: facts.viewDescription ?? "No view description for this seat.",
    },
  ];
}

// The same facts while the seat route has not answered: what the card
// snapshot knows, and null for the rest (DESIGN.md §5.8 "Details panel").
export function loadingFactRows(
  seat: SeatMapSeat,
): { label: string; value: string | null }[] {
  return [
    { label: "Section", value: SECTION_WORDS[seat.section] },
    { label: "Row", value: String(seat.row) },
    { label: "Seat", value: String(seat.number) },
    { label: "Status", value: STATUS_WORDS[seat.state] },
    { label: "Zone", value: null },
    { label: "Price", value: null },
    { label: "Access", value: null },
    { label: "View", value: null },
  ];
}

const sameSeat = (a: SeatMapSeat, b: SeatMapSeat) =>
  a.section === b.section && a.row === b.row && a.number === b.number;

export function createSeatDetails(deps: SeatDetailsDeps): SeatDetails {
  let state: SeatDetailsState = { status: "idle" };
  // The newest request; an answer to any other one is stale.
  let newest = 0;
  const listeners = new Set<() => void>();

  const set = (next: SeatDetailsState) => {
    state = next;
    for (const listener of listeners) listener();
  };

  async function load(seat: SeatMapSeat): Promise<void> {
    const request = ++newest;
    const isStale = () => request !== newest;
    set({ status: "loading", seat });
    try {
      const path = [deps.hallKey, "seats", seat.section, seat.row, seat.number]
        .map((part) => encodeURIComponent(part))
        .join("/");
      const response = await deps.fetch(`/api/halls/${path}`, {
        cache: "no-store",
      });
      if (isStale()) return;
      if (response.status === 401) {
        deps.onUnauthorized();
        return;
      }
      if (response.status === 404) {
        set({ status: "not_found", seat });
        return;
      }
      if (!response.ok) {
        set({ status: "error", seat });
        return;
      }
      const body: unknown = await response.json();
      if (isStale()) return;
      set({ status: "loaded", seat, facts: SeatResponse.parse(body).seat });
    } catch {
      if (!isStale()) set({ status: "error", seat });
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async select(seat) {
      if (state.status !== "idle" && sameSeat(state.seat, seat)) return;
      await load(seat);
    },
    async retry() {
      if (state.status === "error") await load(state.seat);
    },
    close() {
      newest++;
      set({ status: "idle" });
    },
  };
}
