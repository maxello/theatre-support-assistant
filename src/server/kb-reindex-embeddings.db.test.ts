import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { readRetrievalChecks, type RetrievalChecks } from "@/db/kb/checks";
import { chunkMarkdown, type KbChunk } from "@/db/kb/chunk";
import { chunkKb, readKbFiles } from "@/db/kb/files";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  createStubEmbedder,
  StubEmbedderError,
  type StubEmbedder,
  type StubEmbedderOptions,
} from "./embeddings/stub";
import { ReindexCheckError, reindexKb } from "./kb-reindex";

// US-14a AC9 (plan R1-R11; D9-D14): the reindex with an optional embedder
// on theatre_test, with a fixture knowledge base and the stub. Every test
// starts from an empty index; afterAll rebuilds the real knowledge base
// without an embedder (the fixture's vectors cascade with its chunks).

const NOW = new Date("2027-03-26T10:00:00Z");
const LATER = new Date("2027-03-26T11:00:00Z");
const LATEST = new Date("2027-03-26T12:00:00Z");
const TIMEOUT = 60_000;

const db = getDb();

const SRC = "kb/reindex-embeddings-test.md";
const md = (cloakroom: string, parking: string) =>
  [
    "# Embedding test",
    "",
    "## Cloakroom",
    "",
    cloakroom,
    "",
    "## Parking",
    "",
    parking,
    "",
    "## Late arrival",
    "",
    "Latecomers wait for a suitable pause.",
    "",
  ].join("\n");

const CLOAKROOM = "Coats are kept at the cloakroom desk.";
const CLOAKROOM_CHANGED = "Coats and umbrellas are kept at the cloakroom desk.";
const PARKING = "There is no car park near the building.";
const PARKING_CHANGED = "There is no car park; parking is on the street.";

const BASE = chunkMarkdown(SRC, md(CLOAKROOM, PARKING));
const CHANGED = chunkMarkdown(SRC, md(CLOAKROOM_CHANGED, PARKING));
const PARKING_ONLY_CHANGED = chunkMarkdown(SRC, md(CLOAKROOM, PARKING_CHANGED));

const ID = {
  cloakroom: "reindex-embeddings-test/cloakroom#0",
  parking: "reindex-embeddings-test/parking#0",
  late: "reindex-embeddings-test/late-arrival#0",
};

const CHECKS: RetrievalChecks = {
  checks: [
    { question: "Where is the cloakroom desk?", expectedIds: [ID.cloakroom] },
    { question: "Is there a car park?", expectedIds: [ID.parking] },
  ],
};
// The jacket question shares no lexeme with any chunk: only a vector finds
// the cloakroom.
const VECTOR_CHECKS: RetrievalChecks = {
  checks: [
    ...CHECKS.checks,
    { question: "Where should I put my jacket?", expectedIds: [ID.cloakroom] },
  ],
};

const TOPICS = {
  garments: ["coat", "coats", "jacket", "umbrella", "umbrellas"],
  vehicles: ["car", "park", "parking"],
  lateness: ["late", "latecomers", "pause"],
};
const MODEL_A = "stub-reindex-a";
const MODEL_B = "stub-reindex-b";
// Model B has one more topic, so its vectors have another dimension (R3).
const TOPICS_B = { ...TOPICS, animals: ["zebra"] };
const stub = (options: Partial<StubEmbedderOptions> = {}): StubEmbedder =>
  createStubEmbedder({
    model: MODEL_A,
    threshold: 0.5,
    topics: TOPICS,
    ...options,
  });

const documentCalls = (embedder: StubEmbedder) =>
  embedder.calls.filter((c) => c.purpose === "document").map((c) => c.texts);
const queryCalls = (embedder: StubEmbedder) =>
  embedder.calls.filter((c) => c.purpose === "query");
const indexText = (chunks: KbChunk[], id: string) =>
  chunks.find((c) => c.id === id)!.indexText;

interface VectorRow {
  indexVersion: number;
  chunkId: string;
  model: string;
  embedding: string;
}

async function vectorRows(): Promise<VectorRow[]> {
  return db.$queryRaw<VectorRow[]>`
    SELECT index_version AS "indexVersion", chunk_id AS "chunkId", model,
           embedding::text AS embedding
      FROM faq_embeddings
     ORDER BY index_version, chunk_id, model`;
}

async function vectorsOf(version: number, model: string) {
  const rows = (await vectorRows()).filter(
    (r) => r.indexVersion === version && r.model === model,
  );
  return new Map(rows.map((r) => [r.chunkId, r.embedding]));
}

async function activeVersion(): Promise<number | undefined> {
  return (await db.kbIndexState.findUnique({ where: { id: 1 } }))
    ?.activeVersion;
}

async function snapshot() {
  return {
    state: await db.kbIndexState.findUnique({ where: { id: 1 } }),
    chunks: await db.$queryRaw<unknown[]>`
      SELECT index_version, id, content_hash, updated_at, tsv::text AS tsv
        FROM faq_chunks ORDER BY index_version, id`,
    vectors: await vectorRows(),
  };
}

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

const sorted = (texts: readonly string[]) => [...texts].sort();

beforeEach(wipe, TIMEOUT);

afterAll(async () => {
  await wipe();
  await reindexKb(db, chunkKb(readKbFiles()), readRetrievalChecks(), NOW);
}, TIMEOUT);

describe("reindexKb with an embedder", () => {
  it(
    "R1: the first run embeds every chunk in one document call",
    async () => {
      const embedder = stub();
      const result = await reindexKb(db, BASE, CHECKS, NOW, { embedder });

      expect(result.upToDate).toBe(false);
      const calls = documentCalls(embedder);
      expect(calls).toHaveLength(1);
      expect(sorted(calls[0])).toEqual(sorted(BASE.map((c) => c.indexText)));
      const vectors = await vectorsOf(result.version, MODEL_A);
      expect(sorted([...vectors.keys()])).toEqual(
        sorted(BASE.map((c) => c.id)),
      );
      expect(await activeVersion()).toBe(result.version);
    },
    TIMEOUT,
  );

  it(
    "R2: one changed paragraph embeds exactly that chunk; the rest are copied",
    async () => {
      const first = await reindexKb(db, BASE, CHECKS, NOW, {
        embedder: stub(),
      });
      const before = await vectorsOf(first.version, MODEL_A);

      const embedder = stub();
      const result = await reindexKb(db, CHANGED, CHECKS, LATER, {
        embedder,
      });

      expect(result).toMatchObject({ upToDate: false, changed: 1 });
      expect(documentCalls(embedder)).toEqual([
        [indexText(CHANGED, ID.cloakroom)],
      ]);
      const after = await vectorsOf(result.version, MODEL_A);
      expect(sorted([...after.keys()])).toEqual(sorted(BASE.map((c) => c.id)));
      expect(after.get(ID.parking)).toBe(before.get(ID.parking));
      expect(after.get(ID.late)).toBe(before.get(ID.late));
      expect(after.get(ID.cloakroom)).not.toBe(before.get(ID.cloakroom));
    },
    TIMEOUT,
  );

  it(
    "R3: another model's vectors are copied for unchanged chunks only",
    async () => {
      await reindexKb(db, BASE, CHECKS, NOW, { embedder: stub() });
      const withB = await reindexKb(db, BASE, CHECKS, LATER, {
        embedder: stub({ model: MODEL_B, topics: TOPICS_B }),
      });
      const beforeB = await vectorsOf(withB.version, MODEL_B);
      expect(beforeB.size).toBe(BASE.length);

      const result = await reindexKb(db, CHANGED, CHECKS, LATEST, {
        embedder: stub(),
      });

      const afterB = await vectorsOf(result.version, MODEL_B);
      expect(sorted([...afterB.keys()])).toEqual(sorted([ID.parking, ID.late]));
      expect(afterB.get(ID.parking)).toBe(beforeB.get(ID.parking));
      expect(afterB.get(ID.late)).toBe(beforeB.get(ID.late));
      expect((await vectorsOf(result.version, MODEL_A)).size).toBe(BASE.length);
    },
    TIMEOUT,
  );

  it(
    "R4: a model with no vectors builds, embeds and switches a new version",
    async () => {
      const plain = await reindexKb(db, BASE, CHECKS, NOW);
      expect((await vectorRows()).length).toBe(0);

      const embedder = stub();
      const result = await reindexKb(db, BASE, CHECKS, LATER, { embedder });

      expect(result.upToDate).toBe(false);
      expect(result.version).toBeGreaterThan(plain.version);
      expect(await activeVersion()).toBe(result.version);
      const calls = documentCalls(embedder);
      expect(calls).toHaveLength(1);
      expect(sorted(calls[0])).toEqual(sorted(BASE.map((c) => c.indexText)));
      expect((await vectorsOf(result.version, MODEL_A)).size).toBe(BASE.length);
    },
    TIMEOUT,
  );

  it(
    "R4b: partial coverage embeds only the missing chunk in a new version",
    async () => {
      await reindexKb(db, BASE, CHECKS, NOW, { embedder: stub() });
      const plain = await reindexKb(db, CHANGED, CHECKS, LATER);
      expect(
        sorted([...(await vectorsOf(plain.version, MODEL_A)).keys()]),
      ).toEqual(sorted([ID.parking, ID.late]));

      const embedder = stub();
      const result = await reindexKb(db, CHANGED, CHECKS, LATEST, { embedder });

      expect(result.upToDate).toBe(false);
      expect(result.version).toBeGreaterThan(plain.version);
      expect(documentCalls(embedder)).toEqual([
        [indexText(CHANGED, ID.cloakroom)],
      ]);
      expect((await vectorsOf(result.version, MODEL_A)).size).toBe(BASE.length);
    },
    TIMEOUT,
  );

  it(
    "R5: no change and full coverage writes nothing; the check ranks with hybrid",
    async () => {
      const first = await reindexKb(db, BASE, CHECKS, NOW, {
        embedder: stub(),
      });
      const before = await snapshot();

      const embedder = stub();
      const result = await reindexKb(db, BASE, CHECKS, LATER, { embedder });

      expect(result).toEqual({
        upToDate: true,
        version: first.version,
        checks: CHECKS.checks.length,
      });
      expect(documentCalls(embedder)).toEqual([]);
      expect(queryCalls(embedder)).toHaveLength(CHECKS.checks.length);
      expect(await snapshot()).toEqual(before);
    },
    TIMEOUT,
  );

  it(
    "R6: a failing embedder leaves the active version and its rows unchanged",
    async () => {
      await reindexKb(db, BASE, CHECKS, NOW, { embedder: stub() });
      const before = await snapshot();

      const error = await rejection(
        reindexKb(db, CHANGED, CHECKS, LATER, {
          embedder: stub({ fail: true }),
        }),
      );

      expect(error).toBeInstanceOf(StubEmbedderError);
      expect(await snapshot()).toEqual(before);
    },
    TIMEOUT,
  );

  it(
    "R7: the check ranks with hybrid when an embedder is given, with FTS otherwise",
    async () => {
      const embedder = stub();
      const result = await reindexKb(db, BASE, VECTOR_CHECKS, NOW, {
        embedder,
      });
      expect(result.upToDate).toBe(false);
      expect(queryCalls(embedder)).toHaveLength(VECTOR_CHECKS.checks.length);

      await wipe();
      const error = await rejection(reindexKb(db, BASE, VECTOR_CHECKS, NOW));
      expect(error).toBeInstanceOf(ReindexCheckError);
      expect(
        (error as ReindexCheckError).failures.map((f) => f.question),
      ).toEqual(["Where should I put my jacket?"]);
    },
    TIMEOUT,
  );

  it(
    "R8: the check is strict: a query embedding failure rolls back",
    async () => {
      await reindexKb(db, BASE, CHECKS, NOW, { embedder: stub() });
      const before = await snapshot();

      const error = await rejection(
        reindexKb(db, CHANGED, CHECKS, LATER, {
          embedder: stub({ fail: "query" }),
        }),
      );

      expect(error).toBeInstanceOf(StubEmbedderError);
      expect(await snapshot()).toEqual(before);
    },
    TIMEOUT,
  );

  it(
    "R10: chunks that changed after the pre-lock embedding are embedded inside the lock",
    async () => {
      await reindexKb(db, BASE, CHECKS, NOW, { embedder: stub() });

      let competed = false;
      const embedder = stub({
        beforeEmbed: async (call) => {
          if (competed || call.purpose !== "document") return;
          competed = true;
          // Another run switches to a version whose parking chunk differs.
          await reindexKb(db, PARKING_ONLY_CHANGED, CHECKS, LATER);
        },
      });
      const result = await reindexKb(db, CHANGED, CHECKS, LATEST, {
        embedder,
      });

      expect(competed).toBe(true);
      expect(documentCalls(embedder)).toEqual([
        [indexText(CHANGED, ID.cloakroom)],
        [indexText(CHANGED, ID.parking)],
      ]);
      expect(await activeVersion()).toBe(result.version);
      const vectors = await vectorsOf(result.version, MODEL_A);
      expect(sorted([...vectors.keys()])).toEqual(
        sorted(BASE.map((c) => c.id)),
      );
      expect(
        (await vectorRows()).every((r) => r.indexVersion === result.version),
      ).toBe(true);
    },
    TIMEOUT,
  );

  it(
    "R11: after a switch only the active version's vectors remain",
    async () => {
      await reindexKb(db, BASE, CHECKS, NOW, { embedder: stub() });
      await reindexKb(db, BASE, CHECKS, LATER, {
        embedder: stub({ model: MODEL_B }),
      });
      const result = await reindexKb(db, CHANGED, CHECKS, LATEST, {
        embedder: stub(),
      });

      const rows = await vectorRows();
      expect(rows.length).toBe(BASE.length + 2);
      expect(rows.every((r) => r.indexVersion === result.version)).toBe(true);
    },
    TIMEOUT,
  );

  // US-14b AC4 (plan R12): the check's queries are embedded before the
  // advisory-lock transaction, one call per question. Two probes: at every
  // query call, pg_locks (read through another pool connection) shows no
  // holder of the reindex lock; and a db wrapper logs when $transaction is
  // called, so every query call must come before it in the log. A row count
  // from another connection would not tell: the transaction's writes are
  // uncommitted until it ends.
  describe("R12: the check's queries are embedded before the transaction", () => {
    // pg_locks shows a bigint advisory key as classid (high half), objid
    // (low half), objsubid 1. KB_LOCK_KEY 7_302_552 is below 2^32.
    async function reindexLockHolders(): Promise<number> {
      const [{ n }] = await db.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_locks
         WHERE locktype = 'advisory' AND classid = 0 AND objid = 7302552
           AND objsubid = 1 AND granted
           AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
      return n;
    }

    function probed() {
      const log: ("query" | "transaction")[] = [];
      const lockHolders: number[] = [];
      const embedder = stub({
        beforeEmbed: async (call) => {
          if (call.purpose !== "query") return;
          log.push("query");
          lockHolders.push(await reindexLockHolders());
        },
      });
      const client = new Proxy(db, {
        get(target, prop) {
          const value = Reflect.get(target, prop, target);
          if (prop === "$transaction") {
            return (...args: unknown[]) => {
              log.push("transaction");
              return (value as (...a: unknown[]) => unknown).apply(
                target,
                args,
              );
            };
          }
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as PrismaClient;
      return { log, lockHolders, embedder, client };
    }

    function expectQueriesFirst(
      log: readonly string[],
      lockHolders: readonly number[],
      embedder: StubEmbedder,
    ): void {
      expect(queryCalls(embedder)).toHaveLength(CHECKS.checks.length);
      expect(lockHolders).toEqual(CHECKS.checks.map(() => 0));
      expect(log.filter((e) => e === "transaction")).toHaveLength(1);
      expect(log.lastIndexOf("query")).toBeLessThan(log.indexOf("transaction"));
    }

    it(
      "R12a: a new version",
      async () => {
        const { log, lockHolders, embedder, client } = probed();
        const result = await reindexKb(client, BASE, CHECKS, NOW, { embedder });

        expect(result.upToDate).toBe(false);
        expectQueriesFirst(log, lockHolders, embedder);
      },
      TIMEOUT,
    );

    it(
      "R12b: an index that is up to date",
      async () => {
        await reindexKb(db, BASE, CHECKS, NOW, { embedder: stub() });
        const { log, lockHolders, embedder, client } = probed();
        const result = await reindexKb(client, BASE, CHECKS, LATER, {
          embedder,
        });

        expect(result.upToDate).toBe(true);
        expectQueriesFirst(log, lockHolders, embedder);
      },
      TIMEOUT,
    );
  });
});

describe("reindexKb without an embedder", () => {
  it(
    "R9: vectors of unchanged chunks are copied; nothing is embedded",
    async () => {
      const first = await reindexKb(db, BASE, CHECKS, NOW, {
        embedder: stub(),
      });
      const before = await vectorsOf(first.version, MODEL_A);

      const result = await reindexKb(db, CHANGED, CHECKS, LATER);

      expect(result.upToDate).toBe(false);
      const after = await vectorsOf(result.version, MODEL_A);
      expect(sorted([...after.keys()])).toEqual(sorted([ID.parking, ID.late]));
      expect(after.get(ID.parking)).toBe(before.get(ID.parking));
      expect(after.get(ID.late)).toBe(before.get(ID.late));
      expect(
        (await vectorRows()).every((r) => r.indexVersion === result.version),
      ).toBe(true);
    },
    TIMEOUT,
  );
});
