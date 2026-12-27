import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FAQ_TOP_K, SearchFaqOutput, createFaqTools } from "@/agent/tools/faq";
import { getDb } from "@/db/client";
import { readRetrievalChecks, type RetrievalChecks } from "@/db/kb/checks";
import { chunkMarkdown } from "@/db/kb/chunk";
import { chunkKb, readKbFiles } from "@/db/kb/files";
import type { Embedder } from "./embeddings/embedder";
import {
  createStubEmbedder,
  StubEmbedderError,
  type StubEmbedderOptions,
} from "./embeddings/stub";
import {
  createFaqData,
  faqVectorSimilarities,
  searchFaqByVector,
  searchFaqChunks,
  searchFaqHybrid,
} from "./faq";
import { FAQ_CANDIDATE_DEPTH, fuseRanks } from "./faq-fusion";
import { reindexKb } from "./kb-reindex";

// US-14a AC1, AC4-AC8 (plan H1-H3, V1-V5, Y1-Y9; D2, D5, D7, D8): the
// pgvector schema, vector-only and hybrid FAQ search on theatre_test, with a
// fixture knowledge base indexed by FTS and stub vectors inserted directly.
// The fixture has no text under its title: a chunk with no topic word gets
// only the stub's bias axis, which an off-domain query matches exactly.
// afterAll removes the fixture (its vectors cascade) and rebuilds the real
// knowledge base.

const NOW = new Date("2027-03-26T10:00:00Z");
const TIMEOUT = 60_000;

const db = getDb();

const SRC = "kb/hybrid-test.md";
const FIXTURE = chunkMarkdown(
  SRC,
  [
    "# Hybrid test",
    "",
    "## Cloakroom",
    "",
    "Coats and umbrellas are kept at the cloakroom desk.",
    "",
    "## Parking",
    "",
    "There is no car park near the building, so parking is on the street.",
    "",
    "## Late arrival",
    "",
    "Latecomers wait for a suitable pause.",
    "",
  ].join("\n"),
);
const ID = {
  cloakroom: "hybrid-test/cloakroom#0",
  parking: "hybrid-test/parking#0",
  late: "hybrid-test/late-arrival#0",
};
const CHECKS: RetrievalChecks = {
  checks: [
    { question: "Where is the cloakroom desk?", expectedIds: [ID.cloakroom] },
  ],
};

const TOPICS = {
  garments: ["coat", "coats", "jacket", "umbrella", "umbrellas"],
  vehicles: ["car", "park", "parking"],
  // "delayed" is in no fixture text: a lateness word FTS cannot match (Y10).
  lateness: ["late", "latecomers", "pause", "delayed"],
};
const MODEL = "stub-hybrid";
const stub = (options: Partial<StubEmbedderOptions> = {}) =>
  createStubEmbedder({
    model: MODEL,
    threshold: 0.5,
    topics: TOPICS,
    ...options,
  });

// Shares no lexeme with the cloakroom chunk; its vector is a garment one.
const PARAPHRASE = "Where should I put my jacket?";
// Shares only "desk" with the cloakroom chunk; no topic word.
const FTS_ONLY = "Which desk is it?";
const OFF_DOMAIN = "What is the capital of France?";

const literal = (vector: readonly number[]) => `[${vector.join(",")}]`;

async function insertVector(
  version: number,
  chunkId: string,
  model: string,
  vector: readonly number[],
): Promise<void> {
  await db.$executeRaw`
    INSERT INTO faq_embeddings (index_version, chunk_id, model, embedding)
    VALUES (${version}, ${chunkId}, ${model}, ${literal(vector)}::vector)`;
}

async function insertChunk(
  version: number,
  id: string,
  text: string,
): Promise<void> {
  await db.faqChunk.create({
    data: {
      indexVersion: version,
      id,
      source: SRC,
      sectionPath: ["Hybrid test", "Zebra"],
      text,
      contentHash: "0".repeat(64),
      updatedAt: NOW,
    },
  });
  await db.$executeRaw`
    UPDATE faq_chunks SET tsv = to_tsvector('english', text)
     WHERE index_version = ${version} AND id = ${id}`;
}

async function vectorCount(version: number): Promise<number> {
  const [{ n }] = await db.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM faq_embeddings WHERE index_version = ${version}`;
  return n;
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

const ids = (hits: { id: string }[]) => hits.map((h) => h.id);

let active = 0;

beforeAll(async () => {
  await wipe();
  const result = await reindexKb(db, FIXTURE, CHECKS, NOW);
  active = result.version;
  const documents = stub();
  const vectors = await documents.embed(
    FIXTURE.map((c) => c.indexText),
    "document",
  );
  for (const [i, chunk] of FIXTURE.entries()) {
    await insertVector(active, chunk.id, MODEL, vectors[i]);
  }
}, TIMEOUT);

afterAll(async () => {
  await wipe();
  await reindexKb(db, chunkKb(readKbFiles()), readRetrievalChecks(), NOW);
}, TIMEOUT);

describe("schema", () => {
  it(
    "H1: the vector extension exists",
    async () => {
      const rows = await db.$queryRaw<
        { extname: string; extversion: string }[]
      >`
        SELECT extname::text AS extname, extversion FROM pg_extension WHERE extname = 'vector'`;
      expect(rows.map((r) => r.extname)).toEqual(["vector"]);
      console.info("pgvector version", rows[0]?.extversion);
    },
    TIMEOUT,
  );

  it(
    "H2: deleting a version's chunks deletes their vectors",
    async () => {
      const version = active + 500;
      await insertChunk(version, "hybrid-test/zebra#0", "Zebra rules.");
      await insertVector(version, "hybrid-test/zebra#0", MODEL, [1, 0, 0, 0]);
      await insertVector(version, "hybrid-test/zebra#0", "other", [1, 2]);
      expect(await vectorCount(version)).toBe(2);

      await db.faqChunk.deleteMany({ where: { indexVersion: version } });
      expect(await vectorCount(version)).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "H3: pgvector's cosine distance with an all-zero vector (why D3 rejects it)",
    async () => {
      const [{ d }] = await db.$queryRaw<{ d: string }[]>`
        SELECT ('[0,0]'::vector <=> '[1,0]'::vector)::text AS d`;
      expect(d).toBe("NaN");
    },
    TIMEOUT,
  );
});

describe("searchFaqByVector", () => {
  it(
    "V1: a paraphrase with no shared lexeme finds its chunk",
    async () => {
      expect(await searchFaqChunks(db, PARAPHRASE, FAQ_TOP_K)).toEqual([]);
      const hits = await searchFaqByVector(db, stub(), PARAPHRASE, FAQ_TOP_K);
      expect(ids(hits)).toEqual([ID.cloakroom]);
      const chunk = FIXTURE.find((c) => c.id === ID.cloakroom)!;
      expect(hits[0]).toEqual({
        id: chunk.id,
        sectionPath: chunk.sectionPath,
        text: chunk.text,
        source: chunk.source,
        contentHash: chunk.contentHash,
      });
    },
    TIMEOUT,
  );

  it(
    "V2: an off-domain query returns [] (threshold)",
    async () => {
      expect(
        await searchFaqByVector(db, stub(), OFF_DOMAIN, FAQ_TOP_K),
      ).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "V3: vectors of another model are never used",
    async () => {
      const other = "stub-hybrid-b";
      // Under model B the parking chunk looks like a garment chunk.
      await insertVector(active, ID.parking, other, [0.1, 5, 0, 0]);
      try {
        expect(
          ids(await searchFaqByVector(db, stub(), PARAPHRASE, FAQ_TOP_K)),
        ).toEqual([ID.cloakroom]);
        expect(
          ids(
            await searchFaqByVector(
              db,
              stub({ model: other }),
              PARAPHRASE,
              FAQ_TOP_K,
            ),
          ),
        ).toEqual([ID.parking]);
      } finally {
        await db.$executeRaw`
          DELETE FROM faq_embeddings WHERE model = ${other}`;
      }
    },
    TIMEOUT,
  );

  it(
    "V7: an all-zero stored vector (float4 underflow) never counts as a hit",
    async () => {
      const [{ saved }] = await db.$queryRaw<{ saved: string }[]>`
        SELECT embedding::text AS saved FROM faq_embeddings
         WHERE index_version = ${active} AND chunk_id = ${ID.late}
           AND model = ${MODEL}`;
      await db.$executeRaw`
        UPDATE faq_embeddings SET embedding = '[0,0,0,0]'::vector
         WHERE index_version = ${active} AND chunk_id = ${ID.late}
           AND model = ${MODEL}`;
      try {
        expect(
          await searchFaqByVector(db, stub(), OFF_DOMAIN, FAQ_TOP_K),
        ).toEqual([]);
        expect(
          await searchFaqHybrid(db, stub(), OFF_DOMAIN, FAQ_TOP_K),
        ).toEqual([]);
        expect(
          ids(
            await searchFaqByVector(
              db,
              stub(),
              PARAPHRASE,
              FAQ_CANDIDATE_DEPTH,
            ),
          ),
        ).not.toContain(ID.late);
      } finally {
        await db.$executeRaw`
          UPDATE faq_embeddings SET embedding = ${saved}::vector
           WHERE index_version = ${active} AND chunk_id = ${ID.late}
             AND model = ${MODEL}`;
      }
    },
    TIMEOUT,
  );

  it(
    "V6: another model's vectors of another dimension in the same version raise no error",
    async () => {
      const wide = "stub-hybrid-wide";
      // One more topic: 5 dimensions against the first model's 4.
      const wider = stub({
        model: wide,
        topics: { ...TOPICS, animals: ["zebra"] },
      });
      const vectors = await wider.embed(
        FIXTURE.map((c) => c.indexText),
        "document",
      );
      for (const [i, chunk] of FIXTURE.entries()) {
        await insertVector(active, chunk.id, wide, vectors[i]);
      }
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(
          ids(await searchFaqByVector(db, stub(), PARAPHRASE, FAQ_TOP_K)),
        ).toEqual([ID.cloakroom]);
        const strict = await searchFaqHybrid(
          db,
          stub(),
          PARAPHRASE,
          FAQ_TOP_K,
          {
            strict: true,
          },
        );
        expect(ids(strict)).toContain(ID.cloakroom);
        expect(
          await searchFaqHybrid(db, stub(), PARAPHRASE, FAQ_TOP_K),
        ).toEqual(strict);
        expect(spy.mock.calls.map((c) => c[0])).not.toContain(
          "faq.hybrid failed",
        );
      } finally {
        spy.mockRestore();
        await db.$executeRaw`DELETE FROM faq_embeddings WHERE model = ${wide}`;
      }
    },
    TIMEOUT,
  );
});

describe("an inactive version", () => {
  let inactive = 0;
  const ZEBRA = "hybrid-test/zebra#0";
  const ZEBRA_A = "hybrid-test/zebra-a#0";
  const ZEBRA_B = "hybrid-test/zebra-b#0";

  beforeAll(async () => {
    inactive = active + 1000;
    // Found by FTS ("zebra", "jacket") and by vector (garments).
    await insertChunk(inactive, ZEBRA, "Zebra jacket rules.");
    await insertVector(inactive, ZEBRA, MODEL, [0.1, 3, 0, 0]);
    // Two identical vectors, inserted in reverse id order.
    await insertChunk(inactive, ZEBRA_B, "Second zebra note.");
    await insertVector(inactive, ZEBRA_B, MODEL, [0.1, 1, 0, 0]);
    await insertChunk(inactive, ZEBRA_A, "First zebra note.");
    await insertVector(inactive, ZEBRA_A, MODEL, [0.1, 1, 0, 0]);
  }, TIMEOUT);

  afterAll(async () => {
    await db.faqChunk.deleteMany({ where: { indexVersion: inactive } });
  }, TIMEOUT);

  it(
    "V4: an explicit version ranks that version only",
    async () => {
      const hits = await searchFaqByVector(
        db,
        stub(),
        PARAPHRASE,
        FAQ_TOP_K,
        inactive,
      );
      // The identical vectors equal the query's direction (similarity 1).
      expect(ids(hits)).toEqual([ZEBRA_A, ZEBRA_B, ZEBRA]);
      expect(
        ids(await searchFaqByVector(db, stub(), PARAPHRASE, FAQ_TOP_K)),
      ).toEqual([ID.cloakroom]);
    },
    TIMEOUT,
  );

  it(
    "V5: equal similarities are ordered by id",
    async () => {
      const hits = await searchFaqByVector(
        db,
        stub(),
        "a coat",
        FAQ_TOP_K,
        inactive,
      );
      const tied = ids(hits).filter((id) => id !== ZEBRA);
      expect(tied).toEqual([ZEBRA_A, ZEBRA_B]);
    },
    TIMEOUT,
  );

  it(
    "Y9: hybrid without `version` ranks only the active version",
    async () => {
      const query = "zebra jacket";
      // The inactive chunk matches both legs of its own version.
      expect(
        ids(
          await searchFaqHybrid(db, stub(), query, FAQ_TOP_K, {
            version: inactive,
          }),
        ),
      ).toContain(ZEBRA);

      const hits = await searchFaqHybrid(db, stub(), query, FAQ_TOP_K);
      expect(ids(hits)).not.toContain(ZEBRA);
      expect(ids(hits)).not.toContain(ZEBRA_A);
      expect(ids(hits)).not.toContain(ZEBRA_B);
      expect(ids(hits)).toContain(ID.cloakroom);
    },
    TIMEOUT,
  );
});

describe("searchFaqHybrid", () => {
  it(
    "Y1: a chunk found only by vector appears in the top FAQ_TOP_K",
    async () => {
      expect(ids(await searchFaqChunks(db, PARAPHRASE, 20))).not.toContain(
        ID.cloakroom,
      );
      const hits = await searchFaqHybrid(db, stub(), PARAPHRASE, FAQ_TOP_K);
      expect(hits.length).toBeLessThanOrEqual(FAQ_TOP_K);
      expect(ids(hits)).toContain(ID.cloakroom);
    },
    TIMEOUT,
  );

  it(
    "Y2: an FTS-only hit is kept",
    async () => {
      expect(await searchFaqByVector(db, stub(), FTS_ONLY, FAQ_TOP_K)).toEqual(
        [],
      );
      expect(ids(await searchFaqChunks(db, FTS_ONLY, FAQ_TOP_K))).toContain(
        ID.cloakroom,
      );
      expect(
        ids(await searchFaqHybrid(db, stub(), FTS_ONLY, FAQ_TOP_K)),
      ).toContain(ID.cloakroom);
    },
    TIMEOUT,
  );

  it.each([
    ["cloakroom desk"],
    ["Is there a car park near the building?"],
    [PARAPHRASE],
    ["Latecomers and coats"],
  ])(
    "Y3: with no vectors for the model, %j gives the FTS result",
    async (query) => {
      const noVectors = stub({ model: "stub-hybrid-none" });
      expect(
        await searchFaqHybrid(db, noVectors, query, FAQ_TOP_K, {
          strict: true,
        }),
      ).toEqual(await searchFaqChunks(db, query, FAQ_TOP_K));
      expect(noVectors.calls).toEqual([{ texts: [query], purpose: "query" }]);
    },
    TIMEOUT,
  );

  it(
    "Y4: a failing embedder gives the FTS result and logs the error name only",
    async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const query = "secret cloakroom question";
        const hits = await searchFaqHybrid(
          db,
          stub({ fail: true }),
          query,
          FAQ_TOP_K,
        );
        expect(hits).toEqual(await searchFaqChunks(db, query, FAQ_TOP_K));
        expect(ids(hits)).toContain(ID.cloakroom);
        expect(spy).toHaveBeenCalledWith("faq.hybrid failed", {
          name: "StubEmbedderError",
          code: undefined,
        });
        expect(JSON.stringify(spy.mock.calls)).not.toContain("secret");
      } finally {
        spy.mockRestore();
      }
    },
    TIMEOUT,
  );

  it(
    "Y5: a vector SQL failure (another dimension, same model id) gives the FTS result",
    async () => {
      const model = "stub-hybrid-2d";
      await insertVector(active, ID.cloakroom, model, [1, 0]);
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const query = "cloakroom desk";
        expect(
          await searchFaqHybrid(db, stub({ model }), query, FAQ_TOP_K),
        ).toEqual(await searchFaqChunks(db, query, FAQ_TOP_K));
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0]).toBe("faq.hybrid failed");
        expect(JSON.stringify(spy.mock.calls)).not.toContain(query);
      } finally {
        spy.mockRestore();
        await db.$executeRaw`DELETE FROM faq_embeddings WHERE model = ${model}`;
      }
    },
    TIMEOUT,
  );

  it(
    "Y6: strict mode rethrows an embedder failure",
    async () => {
      const error = await rejection(
        searchFaqHybrid(db, stub({ fail: "query" }), "cloakroom", FAQ_TOP_K, {
          strict: true,
        }),
      );
      expect(error).toBeInstanceOf(StubEmbedderError);
    },
    TIMEOUT,
  );

  it(
    "Y7: createFaqData is FTS by default; the hybrid backend embeds the sanitized query",
    async () => {
      const question = "Can I leave my coat in the cloakroom?";
      expect(await createFaqData(db).search(question, FAQ_TOP_K)).toEqual(
        await searchFaqChunks(db, question, FAQ_TOP_K),
      );
      expect(
        await createFaqData(db, { backend: "fts" }).search(question, FAQ_TOP_K),
      ).toEqual(await searchFaqChunks(db, question, FAQ_TOP_K));

      const embedder = stub();
      const [tool] = createFaqTools(
        createFaqData(db, { backend: "hybrid", embedder }),
      );
      const output = SearchFaqOutput.parse(
        await tool.run(
          { query: "Where, should I put my jacket?!" },
          {
            userId: "00000000-0000-7000-8000-000000000000",
            now: NOW,
            signal: new AbortController().signal,
          },
        ),
      );
      expect(embedder.calls).toEqual([
        { texts: ["Where should I put my jacket"], purpose: "query" },
      ]);
      expect(ids(output.results)).toContain(ID.cloakroom);
    },
    TIMEOUT,
  );

  it(
    "Y8: an off-domain query returns [] although vectors exist",
    async () => {
      expect(await vectorCount(active)).toBe(FIXTURE.length);
      expect(await searchFaqChunks(db, OFF_DOMAIN, FAQ_TOP_K)).toEqual([]);
      const embedder = stub();
      expect(
        await searchFaqHybrid(db, embedder, OFF_DOMAIN, FAQ_TOP_K),
      ).toEqual([]);
      expect(embedder.calls).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    "Y10: hybrid's order is exactly the fusion of the FTS and vector orders",
    async () => {
      // FTS: coat + desk (cloakroom), building (parking). Vector: delayed x2
      // and coat point to late arrival first, then the cloakroom.
      const query = "delayed delayed coat desk building";
      const embedder = stub({ threshold: 0.3 });
      const ftsIds = ids(await searchFaqChunks(db, query, FAQ_CANDIDATE_DEPTH));
      const vectorIds = ids(
        await searchFaqByVector(db, embedder, query, FAQ_CANDIDATE_DEPTH),
      );
      const expected = fuseRanks(ftsIds, vectorIds, FAQ_TOP_K);
      expect(expected).not.toEqual(ftsIds);
      expect(expected).not.toEqual(vectorIds);

      expect(
        ids(await searchFaqHybrid(db, embedder, query, FAQ_TOP_K)),
      ).toEqual(expected);
    },
    TIMEOUT,
  );
});

describe("createFaqData hybrid: timeout and abort (US-14c)", () => {
  // Plan Y11-Y15 (AC4, AC7).

  // The client, counting its $queryRaw calls.
  function countingDb() {
    const count = { queries: 0 };
    const counted = new Proxy(db, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (property !== "$queryRaw") return value;
        return (...args: unknown[]) => {
          count.queries += 1;
          return Reflect.apply(value as () => unknown, target, args as []);
        };
      },
    });
    return { counted, count };
  }

  // Never answers and ignores its signal; records it and when it aborted.
  function silentEmbedder() {
    const calls: { signal?: AbortSignal; abortedAfter?: number }[] = [];
    const embedder: Embedder = {
      model: MODEL,
      threshold: 0.5,
      embed: (_texts, _purpose, options) => {
        const started = performance.now();
        const call: (typeof calls)[number] = { signal: options?.signal };
        calls.push(call);
        options?.signal?.addEventListener("abort", () => {
          call.abortedAfter = performance.now() - started;
        });
        return new Promise(() => {});
      },
    };
    return { embedder, calls };
  }

  // A missing deadline gives null here instead of the test's own timeout.
  const settled = <T>(promise: Promise<T>) =>
    Promise.race([
      promise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 8_000)),
    ]);

  it(
    "Y11: an embedder that never answers gives the FTS result after 2 s",
    async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const { embedder, calls } = silentEmbedder();
        const query = "secret cloakroom question";
        const hits = await settled(
          createFaqData(db, { backend: "hybrid", embedder }).search(
            query,
            FAQ_TOP_K,
            new AbortController().signal,
          ),
        );

        expect(hits).toEqual(await searchFaqChunks(db, query, FAQ_TOP_K));
        expect(ids(hits ?? [])).toContain(ID.cloakroom);
        expect(calls).toHaveLength(1);
        expect(calls[0].abortedAfter).toBeGreaterThan(1_900);
        expect(calls[0].abortedAfter).toBeLessThan(3_000);
        expect(spy.mock.calls).toEqual([
          ["faq.hybrid failed", { name: "EmbedTimeoutError", code: undefined }],
        ]);
      } finally {
        spy.mockRestore();
      }
    },
    TIMEOUT,
  );

  it(
    "Y12: an abort cancels the embedding, with no FTS query and no log line",
    async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const { counted, count } = countingDb();
        const { embedder, calls } = silentEmbedder();
        const caller = new AbortController();
        const reason = new Error("tool timed out");

        const outcome = settled(
          createFaqData(counted, { backend: "hybrid", embedder })
            .search("cloakroom desk", FAQ_TOP_K, caller.signal)
            .catch((error: unknown) => error),
        );
        await vi.waitFor(() => expect(calls).toHaveLength(1));
        caller.abort(reason);

        expect(await outcome).toBe(reason);
        expect(calls[0].signal?.aborted).toBe(true);
        expect(count.queries).toBe(0);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    },
    TIMEOUT,
  );

  it(
    "Y13: an already aborted call embeds, queries and logs nothing",
    async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const { counted, count } = countingDb();
        const embedder = stub();
        const reason = new Error("turn deadline");

        const outcome = await createFaqData(counted, {
          backend: "hybrid",
          embedder,
        })
          .search("cloakroom desk", FAQ_TOP_K, AbortSignal.abort(reason))
          .catch((error: unknown) => error);

        expect(outcome).toBe(reason);
        expect(embedder.calls).toEqual([]);
        expect(count.queries).toBe(0);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    },
    TIMEOUT,
  );

  it(
    "Y14: a normal hybrid result with the signal passed on",
    async () => {
      const { counted, count } = countingDb();
      const base = stub();
      const signals: (AbortSignal | undefined)[] = [];
      const embedder: Embedder = {
        model: base.model,
        threshold: base.threshold,
        embed: (texts, purpose, options) => {
          signals.push(options?.signal);
          return base.embed(texts, purpose);
        },
      };

      const hits = await createFaqData(counted, {
        backend: "hybrid",
        embedder,
      }).search(PARAPHRASE, FAQ_TOP_K, new AbortController().signal);

      expect(ids(hits)).toContain(ID.cloakroom);
      expect(count.queries).toBe(1);
      expect(signals).toHaveLength(1);
      expect(signals[0]).toBeInstanceOf(AbortSignal);
      expect(signals[0]?.aborted).toBe(false);
    },
    TIMEOUT,
  );

  it(
    "Y16: an abort while the hybrid statement runs: no FTS query and no log line",
    async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const caller = new AbortController();
        const reason = new Error("tool timed out");
        let queries = 0;
        // Every statement: the caller aborts while it runs, then it fails.
        const aborting = new Proxy(db, {
          get(target, property) {
            if (property !== "$queryRaw") {
              return Reflect.get(target, property, target);
            }
            return async () => {
              queries += 1;
              caller.abort(reason);
              throw new Error("statement failed");
            };
          },
        });
        const embedder = stub();

        const outcome = await createFaqData(aborting, {
          backend: "hybrid",
          embedder,
        })
          .search("cloakroom desk", FAQ_TOP_K, caller.signal)
          .catch((error: unknown) => error);

        expect(outcome).toBe(reason);
        expect(embedder.calls).toHaveLength(1);
        expect(queries).toBe(1);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    },
    TIMEOUT,
  );

  it("Y15: the DB worker runs with FAQ_BACKEND=fts", () => {
    expect(process.env.FAQ_BACKEND).toBe("fts");
  });
});

describe("faqVectorSimilarities (US-14b)", () => {
  // US-14b plan V-S1-V-S3: the calibration's unthresholded vector ranking.
  let version = 0;
  const SIM_A = "hybrid-test/sim-a#0";
  const SIM_B = "hybrid-test/sim-b#0";
  const SIM_C = "hybrid-test/sim-c#0";
  const SIM_Z = "hybrid-test/sim-z#0";
  const QUERY = [0.1, 1, 0, 0];

  beforeAll(async () => {
    version = active + 3000;
    // Inserted in reverse id order; A and C equal the query's direction.
    await insertChunk(version, SIM_C, "Third note.");
    await insertVector(version, SIM_C, MODEL, [0.1, 1, 0, 0]);
    await insertChunk(version, SIM_B, "Second note.");
    await insertVector(version, SIM_B, MODEL, [0.1, 0, 1, 0]);
    await insertVector(version, SIM_B, "stub-hybrid-other", [1, 2]);
    await insertChunk(version, SIM_A, "First note.");
    await insertVector(version, SIM_A, MODEL, [0.1, 1, 0, 0]);
    // A zero vector: its cosine distance is NaN.
    await insertChunk(version, SIM_Z, "Zero note.");
    await insertVector(version, SIM_Z, MODEL, [0, 0, 0, 0]);
  }, TIMEOUT);

  afterAll(async () => {
    await db.faqChunk.deleteMany({ where: { indexVersion: version } });
  }, TIMEOUT);

  it(
    "V-S1: every chunk with a vector, 1 - distance, by distance then id, below the threshold too",
    async () => {
      const rows = await faqVectorSimilarities(db, MODEL, QUERY, version);
      expect(rows.map((r) => r.id)).toEqual([SIM_A, SIM_C, SIM_B]);
      expect(rows[0].similarity).toBeCloseTo(1, 6);
      expect(rows[1].similarity).toBeCloseTo(1, 6);
      // (0.1 * 0.1) / (|q| |b|) = 0.01 / 1.01, below the stub's 0.5.
      // pgvector stores single-precision floats: 6 decimals.
      expect(rows[2].similarity).toBeCloseTo(0.01 / 1.01, 6);
    },
    TIMEOUT,
  );

  it(
    "V-S2: another model's vectors and other versions are left out",
    async () => {
      const other = await faqVectorSimilarities(
        db,
        "stub-hybrid-other",
        [1, 2],
        version,
      );
      expect(other.map((r) => r.id)).toEqual([SIM_B]);

      const activeRows = await faqVectorSimilarities(db, MODEL, QUERY);
      expect(activeRows.map((r) => r.id).sort()).toEqual(
        FIXTURE.map((c) => c.id).sort(),
      );
    },
    TIMEOUT,
  );

  it(
    "V-S3: a NaN distance (a zero vector) is left out",
    async () => {
      const rows = await faqVectorSimilarities(db, MODEL, QUERY, version);
      expect(rows.map((r) => r.id)).not.toContain(SIM_Z);
      expect(rows.every((r) => Number.isFinite(r.similarity))).toBe(true);
    },
    TIMEOUT,
  );
});

describe("onFallback (US-19a)", () => {
  // The evals mark a case whose hybrid search fell back to FTS.
  const query = "cloakroom desk";
  const search = (
    embedder: Embedder,
    onFallback: () => void,
    signal = new AbortController().signal,
  ) =>
    createFaqData(db, { backend: "hybrid", embedder, onFallback }).search(
      query,
      FAQ_TOP_K,
      signal,
    );

  it(
    "Y17: is called once when the search falls back",
    async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const onFallback = vi.fn();
        const hits = await search(stub({ fail: "query" }), onFallback);
        expect(hits).toEqual(await searchFaqChunks(db, query, FAQ_TOP_K));
        expect(onFallback).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
    },
    TIMEOUT,
  );

  it(
    "Y18: is not called on success or after the caller's abort",
    async () => {
      const onFallback = vi.fn();
      expect(ids(await search(stub(), onFallback))).toContain(ID.cloakroom);
      const reason = new Error("turn deadline");
      expect(
        await rejection(search(stub(), onFallback, AbortSignal.abort(reason))),
      ).toBe(reason);
      expect(onFallback).not.toHaveBeenCalled();
    },
    TIMEOUT,
  );

  it(
    "Y19: a throwing callback does not change the result",
    async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const onFallback = vi.fn(() => {
          throw new Error("callback broke");
        });
        const hits = await search(stub({ fail: "query" }), onFallback);
        expect(hits).toEqual(await searchFaqChunks(db, query, FAQ_TOP_K));
        expect(onFallback).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
    },
    TIMEOUT,
  );
});
