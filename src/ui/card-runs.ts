// A message's cards as runs, in stored order (US-7b; Decision log "US-7b
// details"). Consecutive event cards form a "performances" run; consecutive
// ticket and seat map cards a "tickets" run. A seat map is a member of the
// tickets run (rendered there since US-7c), so only an event card breaks a
// tickets run. `index` is the card's position in the message (list keys).

import type { CardEvent } from "@/agent/events";

export interface CardRun {
  kind: "performances" | "tickets";
  items: { index: number; card: CardEvent }[];
}

export function cardRuns(cards: readonly CardEvent[]): CardRun[] {
  const runs: CardRun[] = [];
  cards.forEach((card, index) => {
    const kind = card.kind === "event" ? "performances" : "tickets";
    const last = runs.at(-1);
    if (last?.kind === kind) last.items.push({ index, card });
    else runs.push({ kind, items: [{ index, card }] });
  });
  return runs;
}
