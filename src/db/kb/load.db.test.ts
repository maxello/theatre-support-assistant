import { createHash } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import type { KbChunk } from "./chunk";
import { chunkKb, readKbFiles } from "./files";
import { loadKbIndex } from "./load";

// US-11a AC4 (SPEC §7.5 last bullet; Decision log "FAQ index load"; plan
// Q4, D4, D8): the full index load on theatre_test. Each load builds a new
// index_version, switches kb_index_state in the same transaction and prunes
// every other version; a failed load changes nothing; concurrent loads are
// serialised by an advisory lock. afterAll reloads the real knowledge base.

const NOW = new Date("2027-03-26T10:00:00Z");
const LATER = new Date("2027-03-26T11:00:00Z");
const TIMEOUT = 60_000;

const db = getDb();

function chunk(id: string, text: string, heading = "Cloakroom"): KbChunk {
  const sectionPath = ["Load test", heading];
  return {
    id,
    source: "kb/load-test.md",
    sectionPath,
    text,
    indexText: `${sectionPath.join(" > ")}\n\n${text}`,
    contentHash: createHash("sha256")
      .update(JSON.stringify([sectionPath, text]))
      .digest("hex"),
  };
}

const SET_A = [
  chunk("load-test/cloakroom#0", "The cloakroom is free of charge."),
  chunk("load-test/parking#0", "There is no car park.", "Parking"),
];
const SET_B = [
  chunk("load-test/cloakroom#0", "The cloakroom opens one hour before."),
  chunk("load-test/dress-code#0", "There is no dress code.", "Dress code"),
  chunk("load-test/late-arrival#0", "Latecomers wait.", "Late arrival"),
];

async function state() {
  return db.kbIndexState.findUnique({ where: { id: 1 } });
}

async function versions(): Promise<number[]> {
  const rows = await db.faqChunk.findMany({
    distinct: ["indexVersion"],
    select: { indexVersion: true },
    orderBy: { indexVersion: "asc" },
  });
  return rows.map((r) => r.indexVersion);
}

async function rowsOf(version: number) {
  return db.faqChunk.findMany({
    where: { indexVersion: version },
    orderBy: { id: "asc" },
    select: {
      id: true,
      source: true,
      sectionPath: true,
      text: true,
      contentHash: true,
      updatedAt: true,
    },
  });
}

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

afterAll(async () => {
  await loadKbIndex(db, chunkKb(readKbFiles()), NOW);
}, TIMEOUT);

describe("loadKbIndex", () => {
  it(
    "L1: builds a new version, switches the pointer and stores the chunks",
    async () => {
      const before = await versions();
      const previous = (await state())?.activeVersion ?? 0;
      const summary = await loadKbIndex(db, SET_A, NOW);

      expect(summary.version).toBeGreaterThan(Math.max(previous, ...before));
      expect(summary.chunks).toBe(SET_A.length);
      const after = await state();
      expect(after?.activeVersion).toBe(summary.version);
      expect(after?.updatedAt).toEqual(NOW);
      expect(await rowsOf(summary.version)).toEqual(expectedRows(SET_A, NOW));
    },
    TIMEOUT,
  );

  it(
    "L2: fills tsv for every row, with section path words weighted A",
    async () => {
      const { version } = await loadKbIndex(db, SET_A, NOW);
      const rows = await db.$queryRaw<
        { id: string; tsv: string | null }[]
      >`SELECT id, tsv::text AS tsv FROM faq_chunks WHERE index_version = ${version} ORDER BY id`;
      expect(rows).toHaveLength(SET_A.length);
      for (const row of rows) expect(row.tsv, row.id).not.toBeNull();
      const cloakroom = rows.find((r) => r.id === "load-test/cloakroom#0");
      expect(cloakroom?.tsv).toMatch(/'cloakroom':[\d,A-D]*\d+A/);
      expect(cloakroom?.tsv).toMatch(/'charg':\d+(,|$|\s)/);
    },
    TIMEOUT,
  );

  it(
    "L3: is idempotent: a second run leaves the same active chunks and one version",
    async () => {
      const first = await loadKbIndex(db, SET_B, NOW);
      const firstRows = await rowsOf(first.version);
      const second = await loadKbIndex(db, SET_B, NOW);

      expect((await state())?.activeVersion).toBe(second.version);
      expect(await versions()).toEqual([second.version]);
      expect(await rowsOf(second.version)).toEqual(firstRows);
    },
    TIMEOUT,
  );

  it(
    "L4: prunes every other version",
    async () => {
      const a = await loadKbIndex(db, SET_A, NOW);
      const b = await loadKbIndex(db, SET_B, LATER);

      expect(b.pruned).toBe(SET_A.length);
      expect(await versions()).toEqual([b.version]);
      expect(await rowsOf(a.version)).toEqual([]);
      expect(await rowsOf(b.version)).toEqual(expectedRows(SET_B, LATER));
    },
    TIMEOUT,
  );

  it(
    "L5: a failed load leaves the previous version active and untouched",
    async () => {
      const a = await loadKbIndex(db, SET_A, NOW);
      const broken = [...SET_B, chunk("load-test/dress-code#0", "Again.")];

      await expect(loadKbIndex(db, broken, LATER)).rejects.toThrow();

      const after = await state();
      expect(after?.activeVersion).toBe(a.version);
      expect(after?.updatedAt).toEqual(NOW);
      expect(await versions()).toEqual([a.version]);
      expect(await rowsOf(a.version)).toEqual(expectedRows(SET_A, NOW));
    },
    TIMEOUT,
  );

  it(
    "L6: two loads at once both succeed and leave one consistent version",
    async () => {
      const [a, b] = await Promise.all([
        loadKbIndex(db, SET_A, NOW),
        loadKbIndex(db, SET_B, LATER),
      ]);

      expect(a.version).not.toBe(b.version);
      const winner = a.version > b.version ? a : b;
      const winnerChunks = winner === a ? SET_A : SET_B;
      const winnerAt = winner === a ? NOW : LATER;
      expect((await state())?.activeVersion).toBe(winner.version);
      expect(await versions()).toEqual([winner.version]);
      expect(await rowsOf(winner.version)).toEqual(
        expectedRows(winnerChunks, winnerAt),
      );
    },
    TIMEOUT,
  );
});
