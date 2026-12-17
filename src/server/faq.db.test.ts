import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FAQ_TOP_K } from "@/agent/tools/faq";
import { getDb } from "@/db/client";
import type { KbChunk } from "@/db/kb/chunk";
import { readRetrievalChecks } from "@/db/kb/checks";
import { chunkKb, readKbFiles } from "@/db/kb/files";
import { createFaqData, searchFaqChunks } from "./faq";
import { reindexKb } from "./kb-reindex";

// US-11a AC5 (SPEC §7.3; plan Q6 and its approved addition): search_faq's
// data layer on theatre_test with the real knowledge base loaded. The rule:
// OR over the query's lexemes, ranked, top 4, only the active version; a
// chunk is returned only if it shares a lexeme with the query, so an
// off-domain question returns nothing. Every natural question below fails
// with plainto_tsquery (all terms ANDed); N2 proves that.

const NOW = new Date("2027-03-26T10:00:00Z");
const TIMEOUT = 60_000;

const db = getDb();
const data = createFaqData(db);

let chunks: KbChunk[] = [];

beforeAll(async () => {
  chunks = chunkKb(readKbFiles());
  await reindexKb(db, chunks, readRetrievalChecks(), NOW);
}, TIMEOUT);

// One natural question per §7.1 topic (accessibility has three sections).
const NATURAL: [string, string][] = [
  [
    "Can I return my ticket if I can no longer come?",
    "tickets/returning-a-ticket#0",
  ],
  ["Are children allowed at performances?", "tickets/age-limits#0"],
  ["Can I bring my baby?", "tickets/age-limits#0"],
  ["Where can I leave my coat?", "visiting/cloakroom#0"],
  [
    "What happens if I arrive late for the performance?",
    "visiting/late-arrival#0",
  ],
  ["Can I leave my suitcase in the cloakroom?", "visiting/cloakroom#0"],
  ["Where can I park my car near the theatre?", "visiting/parking#0"],
  ["Do I need to dress up for the evening?", "visiting/dress-code#0"],
  [
    "Do you have spaces for wheelchair users?",
    "accessibility/wheelchair-spaces#0",
  ],
  ["Can I bring my guide dog?", "accessibility/assistance-dogs#0"],
  [
    "Is there a hearing loop for hearing aid users?",
    "accessibility/hearing-support#0",
  ],
];

const OFF_DOMAIN = [
  "What is the capital of France?",
  "How do I reset my router password?",
  "Who won the football match yesterday?",
];

describe("createFaqData().search", () => {
  it.each(NATURAL)(
    "N1: %j finds %s in the top 4",
    async (question, expectedId) => {
      const hits = await data.search(question, FAQ_TOP_K);
      expect(hits.length).toBeLessThanOrEqual(FAQ_TOP_K);
      expect(hits.map((h) => h.id)).toContain(expectedId);
    },
    TIMEOUT,
  );

  it.each(NATURAL)(
    "N2: %j would not find %s with plainto_tsquery (all terms ANDed)",
    async (question, expectedId) => {
      const rows = await db.$queryRaw<{ matches: boolean }[]>`
        SELECT c.tsv @@ plainto_tsquery('english', ${question}) AS matches
        FROM faq_chunks c
        JOIN kb_index_state s ON s.id = 1 AND c.index_version = s.active_version
        WHERE c.id = ${expectedId}`;
      expect(rows).toEqual([{ matches: false }]);
    },
    TIMEOUT,
  );

  it.each([
    ["hyphenated", "Is there step-free access to the balcony?"],
    ["unhyphenated", "Is there step free access to the balcony?"],
  ])(
    "N3: a %s query finds the step-free access chunk",
    async (_label, question) => {
      const hits = await data.search(question, FAQ_TOP_K);
      expect(hits.map((h) => h.id)).toContain(
        "accessibility/step-free-access#0",
      );
    },
    TIMEOUT,
  );

  it.each(OFF_DOMAIN)(
    "N4: the off-domain question %j returns nothing",
    async (question) => {
      expect(await data.search(question, FAQ_TOP_K)).toEqual([]);
    },
    TIMEOUT,
  );

  it.each([
    ["stop words only", "the of and"],
    ["URL-like punctuation", "a.com/x?y=1&z=2 R&B | ! ( ) : *"],
    ["quotes and backslashes", "it's \\ 'cloakroom' \"parking\""],
  ])(
    "N5: a query of %s raises no error",
    async (_label, query) => {
      const hits = await data.search(query, FAQ_TOP_K);
      expect(Array.isArray(hits)).toBe(true);
      expect(hits.length).toBeLessThanOrEqual(FAQ_TOP_K);
    },
    TIMEOUT,
  );

  it(
    "N6: a stop-words-only query returns nothing",
    async () => {
      expect(await data.search("the of and", FAQ_TOP_K)).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "N7: returns the chunks as loaded, at most `limit`, in a stable order",
    async () => {
      const question =
        "Can I bring a ticket to the performance at the theatre?";
      const hits = await data.search(question, FAQ_TOP_K);
      expect(hits.length).toBeGreaterThan(1);
      expect(hits.length).toBeLessThanOrEqual(FAQ_TOP_K);
      expect(await data.search(question, FAQ_TOP_K)).toEqual(hits);
      expect(await data.search(question, 1)).toEqual(hits.slice(0, 1));
      const loaded = new Map(chunks.map((c) => [c.id, c]));
      for (const hit of hits) {
        const chunk = loaded.get(hit.id);
        expect(chunk, hit.id).toBeDefined();
        expect(hit).toEqual({
          id: chunk!.id,
          sectionPath: chunk!.sectionPath,
          text: chunk!.text,
          source: chunk!.source,
          contentHash: chunk!.contentHash,
        });
      }
    },
    TIMEOUT,
  );
});

describe("createFaqData().search: only the active version", () => {
  const INACTIVE_ID = "inactive-test/zebra#0";
  let inactiveVersion = 0;

  beforeAll(async () => {
    const active = await db.kbIndexState.findUnique({ where: { id: 1 } });
    inactiveVersion = (active?.activeVersion ?? 0) + 1000;
    await db.faqChunk.create({
      data: {
        indexVersion: inactiveVersion,
        id: INACTIVE_ID,
        source: "kb/inactive-test.md",
        sectionPath: ["Inactive", "Zebra crossing"],
        text: "Zebra crossing and cloakroom rules of an old version.",
        contentHash: "0".repeat(64),
        updatedAt: NOW,
      },
    });
    await db.$executeRaw`UPDATE faq_chunks SET tsv = to_tsvector('english', text) WHERE index_version = ${inactiveVersion}`;
  }, TIMEOUT);

  afterAll(async () => {
    await db.faqChunk.deleteMany({ where: { indexVersion: inactiveVersion } });
  }, TIMEOUT);

  it(
    "N8: never returns a chunk of another version",
    async () => {
      expect(await data.search("zebra crossing", FAQ_TOP_K)).toEqual([]);
      const hits = await data.search("cloakroom zebra", FAQ_TOP_K);
      expect(hits.map((h) => h.id)).not.toContain(INACTIVE_ID);
      expect(hits.map((h) => h.id)).toContain("visiting/cloakroom#0");
    },
    TIMEOUT,
  );

  it(
    "N9: searchFaqChunks ranks a given version only; without one it is the agent's search",
    async () => {
      const zebra = await searchFaqChunks(
        db,
        "zebra crossing",
        FAQ_TOP_K,
        inactiveVersion,
      );
      expect(zebra.map((h) => h.id)).toEqual([INACTIVE_ID]);
      const mixed = await searchFaqChunks(
        db,
        "cloakroom zebra",
        FAQ_TOP_K,
        inactiveVersion,
      );
      expect(mixed.map((h) => h.id)).toEqual([INACTIVE_ID]);

      const question = "Can I leave my suitcase in the cloakroom?";
      const active = await searchFaqChunks(db, question, FAQ_TOP_K);
      expect(active.map((h) => h.id)).toContain("visiting/cloakroom#0");
      expect(active).toEqual(await data.search(question, FAQ_TOP_K));
    },
    TIMEOUT,
  );
});
