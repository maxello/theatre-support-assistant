import { createHash } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { readRetrievalChecks, type RetrievalChecks } from "@/db/kb/checks";
import { chunkMarkdown, type KbChunk } from "@/db/kb/chunk";
import { chunkKb, readKbFiles } from "@/db/kb/files";
import { createFaqData } from "./faq";
import {
  KbReindexError,
  ReindexCheckError,
  reindexKb,
  type ReindexResult,
} from "./kb-reindex";

// US-13 (SPEC §7.2, §7.5; Decision log "Incremental reindex"; plan D1-D14):
// the incremental reindex on theatre_test with a fixture knowledge base and
// fixture checks. Every test starts from an empty index; afterAll rebuilds
// the real knowledge base with the real checks.

const NOW = new Date("2027-03-26T10:00:00Z");
const LATER = new Date("2027-03-26T11:00:00Z");
const TIMEOUT = 60_000;

const db = getDb();

const SRC = "kb/reindex-test.md";
const md = (...lines: string[]) => lines.join("\n") + "\n";

const BASE_MD = md(
  "# Reindex test",
  "",
  "General notes for the test house.",
  "",
  "## Cloakroom",
  "",
  "The cloakroom is free of charge.",
  "",
  "Coats are collected after the performance.",
  "",
  "## Parking",
  "",
  "There is no car park near the building.",
  "",
  "## Dress code",
  "",
  "There is no dress code.",
);
// One paragraph of the cloakroom section changed.
const CHANGED_MD = BASE_MD.replace(
  "The cloakroom is free of charge.",
  "The cloakroom is free and opens one hour early.",
);
// Dress code removed, late arrival added.
const ADD_REMOVE_MD = md(
  "# Reindex test",
  "",
  "General notes for the test house.",
  "",
  "## Cloakroom",
  "",
  "The cloakroom is free of charge.",
  "",
  "Coats are collected after the performance.",
  "",
  "## Parking",
  "",
  "There is no car park near the building.",
  "",
  "## Late arrival",
  "",
  "Latecomers wait for a suitable pause.",
);

const BASE = chunkMarkdown(SRC, BASE_MD);
const CHANGED = chunkMarkdown(SRC, CHANGED_MD);
const ADD_REMOVE = chunkMarkdown(SRC, ADD_REMOVE_MD);

const ID = {
  intro: "reindex-test#0",
  cloakroom: "reindex-test/cloakroom#0",
  parking: "reindex-test/parking#0",
  dressCode: "reindex-test/dress-code#0",
  late: "reindex-test/late-arrival#0",
};

const CHECKS: RetrievalChecks = {
  checks: [
    {
      question: "Where do I leave my coat in the cloakroom?",
      expectedIds: [ID.cloakroom],
    },
    { question: "Can I park my car?", expectedIds: [ID.parking] },
  ],
};
// The parking question can never return the cloakroom chunk.
const RANKED_OUT: RetrievalChecks = {
  checks: [
    ...CHECKS.checks,
    { question: "Can I park my car?", expectedIds: [ID.cloakroom] },
  ],
};
const DRESS_CODE_CHECK: RetrievalChecks = {
  checks: [
    ...CHECKS.checks,
    { question: "Do I need to dress up?", expectedIds: [ID.dressCode] },
  ],
};

interface Row {
  indexVersion: number;
  id: string;
  source: string;
  sectionPath: string[];
  text: string;
  contentHash: string;
  updatedAt: Date;
  tsv: string | null;
}

async function allRows(): Promise<Row[]> {
  return db.$queryRaw<Row[]>`
    SELECT index_version AS "indexVersion", id, source,
           section_path AS "sectionPath", text,
           content_hash AS "contentHash", updated_at AS "updatedAt",
           tsv::text AS tsv
      FROM faq_chunks
     ORDER BY index_version, id`;
}

async function state() {
  return db.kbIndexState.findUnique({ where: { id: 1 } });
}

async function snapshot() {
  return { state: await state(), rows: await allRows() };
}

async function versions(): Promise<number[]> {
  return [...new Set((await allRows()).map((r) => r.indexVersion))];
}

async function rowsOf(version: number): Promise<Row[]> {
  return (await allRows()).filter((r) => r.indexVersion === version);
}

const byId = (rows: Row[]) => new Map(rows.map((r) => [r.id, r]));

// The chunk's stored columns, as written for `at`.
const expectedRows = (chunks: KbChunk[], at: Date) =>
  [...chunks]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map(({ id, source, sectionPath, text, contentHash }) => ({
      id,
      source,
      sectionPath,
      text,
      contentHash,
      updatedAt: at,
    }));

const stored = (rows: Row[]) =>
  rows.map(({ id, source, sectionPath, text, contentHash, updatedAt }) => ({
    id,
    source,
    sectionPath,
    text,
    contentHash,
    updatedAt,
  }));

async function wipe(): Promise<void> {
  await db.faqChunk.deleteMany({});
  await db.kbIndexState.deleteMany({});
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

function rawChunk(id: string, heading: string, text: string): KbChunk {
  const sectionPath = ["Reindex test", heading];
  return {
    id,
    source: SRC,
    sectionPath,
    text,
    indexText: `${sectionPath.join(" > ")}\n\n${text}`,
    contentHash: createHash("sha256")
      .update(JSON.stringify([sectionPath, text]))
      .digest("hex"),
  };
}

beforeEach(wipe, TIMEOUT);

afterAll(async () => {
  await wipe();
  await reindexKb(db, chunkKb(readKbFiles()), readRetrievalChecks(), NOW);
}, TIMEOUT);

describe("reindexKb: diff and switch", () => {
  it(
    "D1: the first run on an empty index adds every chunk, with tsv, and sets the pointer",
    async () => {
      const result = await reindexKb(db, BASE, CHECKS, NOW);

      expect(result).toEqual({
        upToDate: false,
        version: expect.any(Number),
        unchanged: 0,
        changed: 0,
        added: BASE.length,
        removed: 0,
        checks: CHECKS.checks.length,
        pruned: 0,
      });
      const after = await state();
      expect(after?.activeVersion).toBe(result.version);
      expect(after?.updatedAt).toEqual(NOW);
      const rows = await rowsOf(result.version);
      expect(stored(rows)).toEqual(expectedRows(BASE, NOW));
      for (const row of rows) expect(row.tsv, row.id).not.toBeNull();
      const cloakroom = byId(rows).get(ID.cloakroom);
      expect(cloakroom?.tsv).toMatch(/'cloakroom':[\d,A-D]*\d+A/);
      expect(cloakroom?.tsv).toMatch(/'charg':\d+(,|$|\s)/);
    },
    TIMEOUT,
  );

  it(
    "D2: one changed paragraph changes exactly one chunk; unchanged rows are copied as they were",
    async () => {
      const first = await reindexKb(db, BASE, CHECKS, NOW);
      const before = byId(await rowsOf(first.version));

      const result = await reindexKb(db, CHANGED, CHECKS, LATER);

      expect(result).toEqual({
        upToDate: false,
        version: expect.any(Number),
        unchanged: BASE.length - 1,
        changed: 1,
        added: 0,
        removed: 0,
        checks: CHECKS.checks.length,
        pruned: BASE.length,
      });
      expect(result.version).toBeGreaterThan(first.version);
      expect(CHANGED.map((c) => c.id)).toEqual(BASE.map((c) => c.id));
      const after = byId(await rowsOf(result.version));
      expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
      for (const [id, row] of after) {
        const old = before.get(id)!;
        if (id === ID.cloakroom) {
          expect(row.text).toContain("opens one hour early");
          expect(row.contentHash).not.toBe(old.contentHash);
          expect(row.updatedAt).toEqual(LATER);
          expect(row.tsv).not.toBe(old.tsv);
          expect(row.tsv).toMatch(/'cloakroom':[\d,A-D]*\d+A/);
          expect(row.tsv).toMatch(/'earli':\d+(,|$|\s)/);
        } else {
          expect({ ...row, indexVersion: 0 }, id).toEqual({
            ...old,
            indexVersion: 0,
          });
        }
      }
    },
    TIMEOUT,
  );

  it(
    "D3: an added section is added and a removed one is not copied",
    async () => {
      await reindexKb(db, BASE, CHECKS, NOW);

      const result = await reindexKb(db, ADD_REMOVE, CHECKS, LATER);

      expect(result).toMatchObject({
        upToDate: false,
        unchanged: 3,
        changed: 0,
        added: 1,
        removed: 1,
      });
      const rows = byId(await rowsOf(result.version));
      expect(rows.has(ID.dressCode)).toBe(false);
      expect(rows.get(ID.late)?.updatedAt).toEqual(LATER);
      expect(rows.get(ID.late)?.tsv).toMatch(/'latecom':/);
      expect(rows.get(ID.parking)?.updatedAt).toEqual(NOW);
      expect(stored([...rows.values()])).toEqual(
        expectedRows(ADD_REMOVE, NOW).map((r) =>
          r.id === ID.late ? { ...r, updatedAt: LATER } : r,
        ),
      );
    },
    TIMEOUT,
  );

  it(
    "D8: after a switch only the new active version is left",
    async () => {
      const first = await reindexKb(db, BASE, CHECKS, NOW);
      const leftover = first.version + 500;
      await db.faqChunk.create({
        data: {
          indexVersion: leftover,
          id: "leftover-test/old#0",
          source: "kb/leftover-test.md",
          sectionPath: ["Leftover"],
          text: "An old version.",
          contentHash: "0".repeat(64),
          updatedAt: NOW,
        },
      });

      const result = await reindexKb(db, CHANGED, CHECKS, LATER);

      expect(result.version).toBeGreaterThan(leftover);
      expect(await versions()).toEqual([result.version]);
      expect((await state())?.activeVersion).toBe(result.version);
      expect(result).toMatchObject({ pruned: BASE.length + 1 });
    },
    TIMEOUT,
  );

  it(
    "D12: after a reindex the agent's search returns the new text",
    async () => {
      await reindexKb(db, BASE, CHECKS, NOW);
      await reindexKb(db, CHANGED, CHECKS, LATER);

      const hits = await createFaqData(db).search("cloakroom", 4);
      const hit = hits.find((h) => h.id === ID.cloakroom);
      expect(hit?.text).toContain("opens one hour early");
      expect(hit?.text).not.toContain("free of charge");
    },
    TIMEOUT,
  );
});

describe("reindexKb: no changes", () => {
  it(
    "D6: writes nothing and reports the index as up to date",
    async () => {
      const first = await reindexKb(db, BASE, CHECKS, NOW);
      const before = await snapshot();

      const result = await reindexKb(db, BASE, CHECKS, LATER);

      expect(result).toEqual({
        upToDate: true,
        version: first.version,
        checks: CHECKS.checks.length,
      });
      expect(await snapshot()).toEqual(before);
    },
    TIMEOUT,
  );

  it(
    "D7: still runs the check against the active version, and a failure rejects",
    async () => {
      await reindexKb(db, BASE, CHECKS, NOW);
      const before = await snapshot();

      const error = await rejection(reindexKb(db, BASE, RANKED_OUT, LATER));

      expect(error).toBeInstanceOf(ReindexCheckError);
      expect((error as ReindexCheckError).failures).toEqual([
        {
          question: "Can I park my car?",
          expectedIds: [ID.cloakroom],
          returnedIds: [ID.parking],
          missingIds: [ID.cloakroom],
          notInIndex: [],
        },
      ]);
      expect(await snapshot()).toEqual(before);
    },
    TIMEOUT,
  );
});

describe("reindexKb: failures leave the database as it was", () => {
  it(
    "D4: a failing check names the question, the expected and the returned ids",
    async () => {
      await reindexKb(db, BASE, CHECKS, NOW);
      const before = await snapshot();

      const error = await rejection(reindexKb(db, CHANGED, RANKED_OUT, LATER));

      expect(error).toBeInstanceOf(ReindexCheckError);
      expect((error as ReindexCheckError).total).toBe(RANKED_OUT.checks.length);
      expect((error as ReindexCheckError).failures).toEqual([
        {
          question: "Can I park my car?",
          expectedIds: [ID.cloakroom],
          returnedIds: [ID.parking],
          missingIds: [ID.cloakroom],
          notInIndex: [],
        },
      ]);
      expect(await snapshot()).toEqual(before);
    },
    TIMEOUT,
  );

  it(
    "D5: an expected id missing from the new chunks fails by name",
    async () => {
      await reindexKb(db, BASE, CHECKS, NOW);
      const before = await snapshot();

      const error = await rejection(
        reindexKb(db, ADD_REMOVE, DRESS_CODE_CHECK, LATER),
      );

      expect(error).toBeInstanceOf(ReindexCheckError);
      const failures = (error as ReindexCheckError).failures;
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        question: "Do I need to dress up?",
        expectedIds: [ID.dressCode],
        notInIndex: [ID.dressCode],
      });
      expect(await snapshot()).toEqual(before);
    },
    TIMEOUT,
  );

  it(
    "D9: an empty knowledge base is refused",
    async () => {
      await reindexKb(db, BASE, CHECKS, NOW);
      const before = await snapshot();

      const error = await rejection(reindexKb(db, [], CHECKS, LATER));

      expect(error).toBeInstanceOf(KbReindexError);
      expect((error as Error).message).toMatch(/no chunks/i);
      expect(await snapshot()).toEqual(before);
    },
    TIMEOUT,
  );

  it(
    "D14: a duplicate chunk id is refused up front, by name",
    async () => {
      await reindexKb(db, BASE, CHECKS, NOW);
      const before = await snapshot();
      const duplicate = [
        ...CHANGED,
        rawChunk(ID.cloakroom, "Cloakroom", "A second cloakroom chunk."),
      ];

      const error = await rejection(reindexKb(db, duplicate, CHECKS, LATER));

      expect(error).toBeInstanceOf(KbReindexError);
      expect((error as Error).message).toMatch(/duplicate/i);
      expect((error as Error).message).toContain(ID.cloakroom);
      expect(await snapshot()).toEqual(before);
    },
    TIMEOUT,
  );

  it(
    "D10: a database error mid-run rolls everything back",
    async () => {
      await reindexKb(db, BASE, CHECKS, NOW);
      const before = await snapshot();
      // Postgres rejects a NUL character in a text column, at the insert.
      const broken = [
        ...CHANGED,
        rawChunk("reindex-test/broken#0", "Broken", "Broken \u0000 text."),
      ];

      const error = await rejection(reindexKb(db, broken, CHECKS, LATER));

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(KbReindexError);
      expect(error).not.toBeInstanceOf(ReindexCheckError);
      expect((error as Error).message).not.toMatch(/not implemented/);
      expect(await snapshot()).toEqual(before);
    },
    TIMEOUT,
  );

  it(
    "D11: two runs at once both succeed and leave one consistent version",
    async () => {
      const [a, b] = await Promise.all([
        reindexKb(db, BASE, CHECKS, NOW),
        reindexKb(db, ADD_REMOVE, CHECKS, LATER),
      ]);

      expect(a.version).not.toBe(b.version);
      const [winner, winnerChunks]: [ReindexResult, KbChunk[]] =
        a.version > b.version ? [a, BASE] : [b, ADD_REMOVE];
      expect((await state())?.activeVersion).toBe(winner.version);
      expect(await versions()).toEqual([winner.version]);
      const rows = await rowsOf(winner.version);
      const content = (r: { id: string; text: string; contentHash: string }) =>
        [r.id, r.text, r.contentHash].join("|");
      expect(stored(rows).map(content)).toEqual(
        expectedRows(winnerChunks, NOW).map(content),
      );
      for (const row of rows) expect(row.tsv, row.id).not.toBeNull();
    },
    TIMEOUT,
  );
});

describe("reindexKb: the real knowledge base", () => {
  it(
    "D13: the real kb/*.md passes the real kb/retrieval-checks.json, first run and no-change run",
    async () => {
      const chunks = chunkKb(readKbFiles());
      const checks = readRetrievalChecks();

      const first = await reindexKb(db, chunks, checks, NOW);
      expect(first).toMatchObject({
        upToDate: false,
        added: chunks.length,
        checks: checks.checks.length,
      });

      const again = await reindexKb(db, chunks, checks, LATER);
      expect(again).toEqual({
        upToDate: true,
        version: first.version,
        checks: checks.checks.length,
      });
    },
    TIMEOUT,
  );
});
