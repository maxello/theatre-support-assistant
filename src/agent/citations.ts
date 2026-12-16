// Citation markers (US-11b; SPEC §7.4; Decision log "US-11b details").
// Pure: no I/O, no `next/*`.
//
// The model cites a search_faq chunk with `[[cite:<id>]]`, the id 1-120
// characters with no whitespace, `[` or `]`. The stripper takes the model's
// text deltas and returns what may be streamed:
// - a marker is removed, with the spaces and tabs right before it (newlines
//   stay), and its id is recorded;
// - text that only starts like a marker (`[`, `[[c`, ...) is held and
//   released unchanged as soon as it can no longer become one;
// - once the full `[[cite:` prefix is there, any break (a bad id character,
//   an id over the bound, an empty id, `]` without a second `]`, or the end
//   of the model call) drops the held text and sets `malformed`;
// - at most MAX_HELD_WHITESPACE trailing spaces are held; older ones go out.
// `flush` ends one model call: a marker never spans model calls.
//
// `resolveCitations` turns the recorded ids into citations: an id is
// accepted only if a successful search_faq call of the turn returned it.

import type { StoredCitation } from "./events";

export const CITE_PREFIX = "[[cite:";
export const MAX_CITE_ID_LENGTH = 120;
export const MAX_HELD_WHITESPACE = 16;

export interface MarkerStripper {
  push(chunk: string): string;
  flush(): string;
  readonly ids: readonly string[];
  readonly malformed: boolean;
}

const isHeldSpace = (char: string) => char === " " || char === "\t";
const isIdChar = (char: string) =>
  char !== "[" && char !== "]" && !/\s/.test(char);

export function createMarkerStripper(): MarkerStripper {
  const ids: string[] = [];
  let malformed = false;
  // Spaces and tabs not yet released (they go if a marker follows).
  let space = "";
  // A marker candidate: a prefix of CITE_PREFIX, or the full prefix plus
  // id characters and at most one closing `]`.
  let held = "";

  const reset = () => {
    space = "";
    held = "";
  };

  // A broken marker after the full prefix: dropped, with its spaces.
  const dropMalformed = () => {
    malformed = true;
    reset();
  };

  function step(char: string): string {
    if (held === "") {
      if (isHeldSpace(char)) {
        space += char;
        if (space.length <= MAX_HELD_WHITESPACE) return "";
        const out = space[0];
        space = space.slice(1);
        return out;
      }
      if (char === "[") {
        held = char;
        return "";
      }
      const out = space + char;
      space = "";
      return out;
    }

    if (held.length < CITE_PREFIX.length) {
      if (CITE_PREFIX.startsWith(held + char)) {
        held += char;
        return "";
      }
      // A near-miss: its first character is released; the rest and the new
      // character are read again, since a marker may start inside it
      // (`[[[cite:` — US-11b review, finding 1).
      const out = space + held[0];
      const rest = held.slice(1) + char;
      reset();
      let more = "";
      for (const next of rest) more += step(next);
      return out + more;
    }

    const id = held.slice(CITE_PREFIX.length);
    if (id.endsWith("]")) {
      if (char === "]") {
        ids.push(id.slice(0, -1));
        reset();
        return "";
      }
      dropMalformed();
      return step(char);
    }
    if (char === "]") {
      if (id === "") {
        dropMalformed();
        return step(char);
      }
      held += char;
      return "";
    }
    if (!isIdChar(char) || id.length >= MAX_CITE_ID_LENGTH) {
      dropMalformed();
      return step(char);
    }
    held += char;
    return "";
  }

  return {
    push(chunk) {
      let out = "";
      for (const char of chunk) out += step(char);
      return out;
    },
    flush() {
      if (held.length >= CITE_PREFIX.length) {
        dropMalformed();
        return "";
      }
      const out = space + held;
      reset();
      return out;
    },
    get ids() {
      return ids;
    },
    get malformed() {
      return malformed;
    },
  };
}

// Citations in order of first citation, one per chunk; any id that no
// source has, or a malformed marker, flags the reply.
export function resolveCitations(
  ids: readonly string[],
  malformed: boolean,
  sources: ReadonlyMap<string, StoredCitation>,
): { citations: StoredCitation[]; unsourced: boolean } {
  const citations: StoredCitation[] = [];
  const seen = new Set<string>();
  let unsourced = malformed;
  for (const id of ids) {
    const source = sources.get(id);
    if (!source) {
      unsourced = true;
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    citations.push(source);
  }
  return { citations, unsourced };
}
