import { describe, expect, it } from "vitest";
import {
  evaluateCheck,
  KbChecksError,
  parseRetrievalChecks,
  readRetrievalChecks,
  RETRIEVAL_CHECKS_FILE,
} from "./checks";
import { chunkKb, readKbFiles } from "./files";

// US-13 criteria 3, 4 and 9 (SPEC §7.5; Decision log "Incremental
// reindex"; plan R1-R4, Q5): the checks file schema, the evaluation of one
// question given its ranked ids, and the real checks file against the real
// knowledge base.

const FILE = "kb/retrieval-checks.json";

describe("parseRetrievalChecks", () => {
  it("R1: accepts a valid file and trims the questions", () => {
    const text = JSON.stringify({
      checks: [
        { question: "  Where can I leave my coat?  ", expectedIds: ["a#0"] },
        { question: "Can I park?", expectedIds: ["b#0", "c/d#1"] },
      ],
    });
    expect(parseRetrievalChecks(FILE, text)).toEqual({
      checks: [
        { question: "Where can I leave my coat?", expectedIds: ["a#0"] },
        { question: "Can I park?", expectedIds: ["b#0", "c/d#1"] },
      ],
    });
  });

  it.each([
    ["invalid JSON", "{ checks: ["],
    ["a missing checks key", JSON.stringify({})],
    ["an empty checks list", JSON.stringify({ checks: [] })],
    [
      "a missing question",
      JSON.stringify({ checks: [{ expectedIds: ["a#0"] }] }),
    ],
    [
      "a blank question",
      JSON.stringify({ checks: [{ question: "  ", expectedIds: ["a#0"] }] }),
    ],
    [
      "a question over 300 characters",
      JSON.stringify({
        checks: [{ question: "a".repeat(301), expectedIds: ["a#0"] }],
      }),
    ],
    [
      "empty expectedIds",
      JSON.stringify({ checks: [{ question: "Q?", expectedIds: [] }] }),
    ],
    [
      "duplicate expectedIds",
      JSON.stringify({
        checks: [{ question: "Q?", expectedIds: ["a#0", "a#0"] }],
      }),
    ],
    [
      "an empty expected id",
      JSON.stringify({ checks: [{ question: "Q?", expectedIds: [""] }] }),
    ],
    [
      "an extra key in a check",
      JSON.stringify({
        checks: [{ question: "Q?", expectedIds: ["a#0"], k: 4 }],
      }),
    ],
    [
      "an extra top-level key",
      JSON.stringify({
        checks: [{ question: "Q?", expectedIds: ["a#0"] }],
        extra: true,
      }),
    ],
  ])("R2: rejects %s with a message naming the file", (_label, text) => {
    let error: unknown;
    try {
      parseRetrievalChecks(FILE, text);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(KbChecksError);
    expect((error as Error).message.startsWith(`${FILE}: `)).toBe(true);
  });
});

describe("readRetrievalChecks", () => {
  it("R5: a missing file fails with the file name and the error code", () => {
    const missing = "kb/no-such-retrieval-checks.json";
    let error: unknown;
    try {
      readRetrievalChecks(missing);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(KbChecksError);
    expect((error as Error).message).toBe(`${missing}: cannot read (ENOENT)`);
  });
});

describe("evaluateCheck", () => {
  const known = new Set(["a#0", "b#0", "c#0", "d#0", "e#0"]);
  const check = { question: "Where?", expectedIds: ["a#0", "c#0"] };

  it("R3: passes when every expected id is among the ranked ids", () => {
    expect(evaluateCheck(check, ["c#0", "b#0", "a#0"], known)).toBeNull();
  });

  it("R3: fails with the missing ids when one is ranked out", () => {
    expect(evaluateCheck(check, ["b#0", "a#0", "d#0", "e#0"], known)).toEqual({
      question: "Where?",
      expectedIds: ["a#0", "c#0"],
      returnedIds: ["b#0", "a#0", "d#0", "e#0"],
      missingIds: ["c#0"],
      notInIndex: [],
    });
  });

  it("R3: fails when nothing is returned", () => {
    expect(evaluateCheck(check, [], known)).toEqual({
      question: "Where?",
      expectedIds: ["a#0", "c#0"],
      returnedIds: [],
      missingIds: ["a#0", "c#0"],
      notInIndex: [],
    });
  });

  it("R3: names an expected id that is not in the index", () => {
    const gone = { question: "Where?", expectedIds: ["a#0", "gone#0"] };
    expect(evaluateCheck(gone, ["a#0"], known)).toEqual({
      question: "Where?",
      expectedIds: ["a#0", "gone#0"],
      returnedIds: ["a#0"],
      missingIds: [],
      notInIndex: ["gone#0"],
    });
  });
});

describe("the real checks file", () => {
  const chunks = chunkKb(readKbFiles());
  const byId = new Map(chunks.map((c) => [c.id, c]));
  // `<stem>/<h2-slug>` of an id, or null for the text under the # title.
  const sectionOf = (id: string) => {
    const parts = id.split("#")[0].split("/");
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null;
  };
  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

  it("R4: is the file the script reads, and it parses", () => {
    expect(RETRIEVAL_CHECKS_FILE).toBe(FILE);
    expect(readRetrievalChecks().checks.length).toBeGreaterThan(0);
  });

  it("R4: names only ids the chunker produces", () => {
    for (const check of readRetrievalChecks().checks) {
      for (const id of check.expectedIds) {
        expect(byId.has(id), `${check.question}: ${id}`).toBe(true);
      }
    }
  });

  it("R4: covers every ## section with at least one question", () => {
    const sections = new Set(
      chunks.map((c) => sectionOf(c.id)).filter((s) => s !== null),
    );
    expect(sections.size).toBeGreaterThan(0);
    const covered = new Set(
      readRetrievalChecks().checks.flatMap((c) =>
        c.expectedIds.map(sectionOf).filter((s) => s !== null),
      ),
    );
    for (const section of sections) {
      expect(covered.has(section), section).toBe(true);
    }
  });

  it("R4: no question is a copied section heading", () => {
    for (const check of readRetrievalChecks().checks) {
      for (const id of check.expectedIds) {
        const chunk = byId.get(id);
        for (const heading of chunk?.sectionPath ?? []) {
          expect(
            normalize(check.question),
            `${check.question}: ${heading}`,
          ).not.toBe(normalize(heading));
        }
      }
    }
  });
});
