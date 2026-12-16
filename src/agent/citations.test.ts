import { describe, expect, it } from "vitest";
import {
  CITE_PREFIX,
  createMarkerStripper,
  MAX_CITE_ID_LENGTH,
  MAX_HELD_WHITESPACE,
  resolveCitations,
} from "./citations";
import type { StoredCitation } from "./events";

// US-11b AC2-AC4 (SPEC §7.4; Decision log "US-11b details"; plan Q1-Q3, Q7):
// the marker stripper is pure. Markers are `[[cite:<id>]]`, the id 1-120
// characters with no whitespace, `[` or `]`. Spaces and tabs right before a
// marker are removed; a near-miss is released as soon as it can no longer
// become a marker; a broken marker after the full prefix is dropped and
// flags `malformed`. `flush` ends one model call.

// Pushes each chunk, then flushes; returns each push's output and the flush.
function strip(chunks: string[]) {
  const stripper = createMarkerStripper();
  const pushes = chunks.map((chunk) => stripper.push(chunk));
  const flushed = stripper.flush();
  return {
    pushes,
    flushed,
    text: pushes.join("") + flushed,
    ids: [...stripper.ids],
    malformed: stripper.malformed,
  };
}

const chars = (value: string) => [...value];

// The marker prefix and every part of it that a delta could carry.
const PREFIX_PARTS = ["[[c", "[[ci", "[[cit", "[[cite", "[[cite:"];
const hasMarkerPart = (value: string) =>
  PREFIX_PARTS.some((part) => value.includes(part)) || value.includes("]]");

describe("marker grammar constants", () => {
  it("are the agreed values (plan Q2, Q3)", () => {
    expect(CITE_PREFIX).toBe("[[cite:");
    expect(MAX_CITE_ID_LENGTH).toBe(120);
    expect(MAX_HELD_WHITESPACE).toBe(16);
  });
});

describe("createMarkerStripper", () => {
  it("X1: strips a whole marker in one push and records its id", () => {
    const r = strip([
      "Returns close 48 hours before. [[cite:tickets/returning-a-ticket#0]]",
    ]);
    expect(r.text).toBe("Returns close 48 hours before.");
    expect(r.ids).toEqual(["tickets/returning-a-ticket#0"]);
    expect(r.malformed).toBe(false);
  });

  it("X2: gives the same result for a split at every index", () => {
    const source =
      "The cloakroom is free. [[cite:visiting/cloakroom#0]] Ask at the desk.";
    for (let at = 0; at <= source.length; at += 1) {
      const r = strip([source.slice(0, at), source.slice(at)]);
      expect(r.text, `split at ${at}`).toBe(
        "The cloakroom is free. Ask at the desk.",
      );
      expect(r.ids).toEqual(["visiting/cloakroom#0"]);
      expect(r.malformed).toBe(false);
      for (const out of [...r.pushes, r.flushed]) {
        expect(out.includes("[[cite:"), `split at ${at}`).toBe(false);
      }
    }
  });

  it("X3: gives the same result one character per push, never releasing a part of a marker", () => {
    const source =
      "Dogs are welcome [[cite:accessibility/assistance-dogs#0]], and so are guide dogs [[cite:accessibility/assistance-dogs#1]].";
    const r = strip(chars(source));
    expect(r.text).toBe("Dogs are welcome, and so are guide dogs.");
    expect(r.ids).toEqual([
      "accessibility/assistance-dogs#0",
      "accessibility/assistance-dogs#1",
    ]);
    for (const out of [...r.pushes, r.flushed]) {
      expect(hasMarkerPart(out)).toBe(false);
    }
    // What the caller turns into text_delta events: never empty (min(1)).
    const released = [...r.pushes, r.flushed].filter((out) => out !== "");
    expect(released.join("")).toBe(r.text);
    expect(released.every((out) => out.length > 0)).toBe(true);
  });

  it.each([
    ["a lone bracket", "Row [ C"],
    ["two brackets", "Use [[ and ]] freely"],
    ["a short prefix", "See [[c and more"],
    ["a prefix missing the colon", "See [[cite here"],
    ["a single-bracket link", "Read [x] now"],
    ["a capitalised prefix", "Note [[Cite:a]] here"],
    ["a space inside the prefix", "Note [[ cite:a]] here"],
    ["a word in brackets", "A [link] to nowhere"],
  ])("X4: releases %s unchanged", (_label, source) => {
    for (const chunks of [[source], chars(source)]) {
      const r = strip(chunks);
      expect(r.text).toBe(source);
      expect(r.ids).toEqual([]);
      expect(r.malformed).toBe(false);
    }
  });

  it("X4: releases a near-miss in the push that breaks it, not later", () => {
    const stripper = createMarkerStripper();
    expect(stripper.push("Row [[ci")).toBe("Row");
    expect(stripper.push("ty")).toBe(" [[city");
    expect(stripper.push(" centre")).toBe(" centre");
    expect(stripper.flush()).toBe("");
  });

  it.each(["[", "[[", "[[c", "[[cite"])(
    "X4: releases the near-miss %j at flush",
    (tail) => {
      const r = strip([`Hold on ${tail}`]);
      expect(r.text).toBe(`Hold on ${tail}`);
      expect(r.malformed).toBe(false);
    },
  );

  it("X5: accepts an id of 120 characters", () => {
    const id = "a".repeat(MAX_CITE_ID_LENGTH);
    const r = strip(chars(`Rule. [[cite:${id}]]`));
    expect(r.text).toBe("Rule.");
    expect(r.ids).toEqual([id]);
    expect(r.malformed).toBe(false);
  });

  it("X5: drops a marker at the 121st id character and flags it", () => {
    const stripper = createMarkerStripper();
    expect(stripper.push("Rule. [[cite:")).toBe("Rule.");
    expect(stripper.push("b".repeat(MAX_CITE_ID_LENGTH))).toBe("");
    expect(stripper.malformed).toBe(false);
    // The 121st character breaks the marker; it is plain text again.
    expect(stripper.push("bc")).toBe("bc");
    expect(stripper.malformed).toBe(true);
    expect(stripper.ids).toEqual([]);
    expect(stripper.flush()).toBe("");
  });

  it("X5: holds at most 16 spaces and releases the oldest beyond them at once", () => {
    const stripper = createMarkerStripper();
    expect(stripper.push("Rule.")).toBe("Rule.");
    expect(stripper.push(" ".repeat(MAX_HELD_WHITESPACE))).toBe("");
    expect(stripper.push(" ")).toBe(" ");
    expect(stripper.push("  ")).toBe("  ");
    expect(stripper.push("[[cite:a]]")).toBe("");
    expect(stripper.flush()).toBe("");
    expect(stripper.ids).toEqual(["a"]);
  });

  it.each(["[[cite:", "[[cite:abc", "[[cite:abc]"])(
    "X6: drops the unterminated marker %j at flush, with the space before it",
    (tail) => {
      const r = strip([`Returns close 48 hours before. ${tail}`]);
      expect(r.text).toBe("Returns close 48 hours before.");
      expect(r.ids).toEqual([]);
      expect(r.malformed).toBe(true);
    },
  );

  it.each([
    ["48 hours. [[cite:x]]", "48 hours."],
    ["A [[cite:a]], B [[cite:b]].", "A, B."],
    ["rule [[cite:a]] [[cite:b]]\n\nNext", "rule\n\nNext"],
    ["rule\t[[cite:a]]", "rule"],
    ["rule \t [[cite:a]]", "rule"],
    ["rule\n[[cite:a]]", "rule\n"],
    ["rule \n[[cite:a]]", "rule \n"],
    ["rule [[cite:a]] applies", "rule applies"],
    ["[[cite:a]] Opening", " Opening"],
    ["Trailing spaces stay   ", "Trailing spaces stay   "],
  ])("X7: whitespace rule: %j → %j", (source, expected) => {
    expect(strip([source]).text).toBe(expected);
    expect(strip(chars(source)).text).toBe(expected);
  });

  it("X8: records several markers in one sentence in order, repeats included", () => {
    const r = strip([
      "Returns [[cite:b]] and exchanges [[cite:a]] follow one rule [[cite:b]].",
    ]);
    expect(r.text).toBe("Returns and exchanges follow one rule.");
    expect(r.ids).toEqual(["b", "a", "b"]);
    expect(r.malformed).toBe(false);
  });

  it.each([
    ["whitespace in the id", "One [[cite:a b]] two", "One b]] two"],
    ["an empty id", "One [[cite:]] two", "One]] two"],
    ["a single closing bracket", "One [[cite:a]x two", "Onex two"],
    ["a bracket in the id", "One [[cite:a[b]] two", "One[b]] two"],
  ])(
    "X9: drops a marker broken by %s, flags it and releases the rest",
    (_label, source, expected) => {
      for (const chunks of [[source], chars(source)]) {
        const r = strip(chunks);
        expect(r.text).toBe(expected);
        expect(r.ids).toEqual([]);
        expect(r.malformed).toBe(true);
      }
    },
  );

  it("X10: flush ends a model call: a dangling marker does not continue in the next one", () => {
    const stripper = createMarkerStripper();
    expect(stripper.push("Rule. [[cite:a")).toBe("Rule.");
    expect(stripper.flush()).toBe("");
    expect(stripper.malformed).toBe(true);
    expect(stripper.push("]] more")).toBe("]] more");
    expect(stripper.flush()).toBe("");
    expect(stripper.ids).toEqual([]);
  });

  it("X10: flush releases a near-miss and trailing spaces of the call", () => {
    const stripper = createMarkerStripper();
    expect(stripper.push("see [[ci")).toBe("see");
    expect(stripper.flush()).toBe(" [[ci");
    expect(stripper.push("Next ")).toBe("Next");
    expect(stripper.flush()).toBe(" ");
    expect(stripper.malformed).toBe(false);
  });
});

// US-11b review, finding 1: extra brackets before a marker do not hide it;
// the stray brackets stay in the text.
describe("createMarkerStripper: extra brackets (US-11b review)", () => {
  it.each([
    ["Close [[[cite:a#0]] now", "Close [ now", "a#0"],
    ["X [[[[cite:b]] y", "X [[ y", "b"],
  ])("X11: %j finds the marker", (source, expected, id) => {
    for (const chunks of [[source], chars(source)]) {
      const r = strip(chunks);
      expect(r.text).toBe(expected);
      expect(r.ids).toEqual([id]);
      expect(r.malformed).toBe(false);
      for (const out of [...r.pushes, r.flushed]) {
        expect(out).not.toContain("[[cite:");
      }
    }
  });
});

const RETURNS: StoredCitation = {
  chunkId: "tickets/returning-a-ticket#0",
  sectionPath: "Tickets > Returning a ticket",
  quote:
    "You can return a ticket up to **48 hours before the performance starts**.",
};
const CLOAKROOM: StoredCitation = {
  chunkId: "visiting/cloakroom#0",
  sectionPath: "Visiting the theatre > Cloakroom",
  quote: "The cloakroom is in the foyer.",
};
const SOURCES = new Map([
  [RETURNS.chunkId, RETURNS],
  [CLOAKROOM.chunkId, CLOAKROOM],
]);

describe("resolveCitations", () => {
  it("R1: gives accepted citations in order of first citation, one per chunk", () => {
    expect(
      resolveCitations(
        [CLOAKROOM.chunkId, RETURNS.chunkId, CLOAKROOM.chunkId],
        false,
        SOURCES,
      ),
    ).toEqual({ citations: [CLOAKROOM, RETURNS], unsourced: false });
  });

  it("R1: an unknown id gives no citation and flags the reply", () => {
    expect(
      resolveCitations(
        [RETURNS.chunkId, "tickets/made-up#9", RETURNS.chunkId],
        false,
        SOURCES,
      ),
    ).toEqual({ citations: [RETURNS], unsourced: true });
  });

  it("R1: a malformed marker alone flags the reply", () => {
    expect(resolveCitations([], true, SOURCES)).toEqual({
      citations: [],
      unsourced: true,
    });
  });

  it("R1: no markers give no citations and no flag", () => {
    expect(resolveCitations([], false, SOURCES)).toEqual({
      citations: [],
      unsourced: false,
    });
    expect(resolveCitations([], false, new Map())).toEqual({
      citations: [],
      unsourced: false,
    });
  });

  it("R1: with no sources every id is unknown", () => {
    expect(resolveCitations([RETURNS.chunkId], false, new Map())).toEqual({
      citations: [],
      unsourced: true,
    });
  });
});
