import { describe, expect, it } from "vitest";
import {
  createStubEmbedder,
  StubEmbedderError,
  type StubEmbedCall,
} from "./stub";

// US-14a AC3 (plan S1-S6, D4, A2): the deterministic test-only stub. Each
// topic is one axis (the count of its words in the text) plus a constant
// bias axis, so tests choose which texts end up close to each other.

const TOPICS = {
  garments: ["coat", "coats", "jacket", "umbrella"],
  vehicles: ["car", "park", "parking"],
};

function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / Math.sqrt(na * nb);
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

describe("createStubEmbedder", () => {
  it("S1: the same text gives the same vector, across instances too", async () => {
    const a = createStubEmbedder({ topics: TOPICS });
    const b = createStubEmbedder({ topics: TOPICS });
    const text = "Leave your coat and umbrella here.";
    const [first] = await a.embed([text], "document");
    const [second] = await a.embed([text], "document");
    const [other] = await b.embed([text], "query");
    expect(second).toEqual(first);
    expect(other).toEqual(first);
    expect(first.length).toBe(Object.keys(TOPICS).length + 1);
  });

  it("S2: texts sharing a topic word are at or above the threshold", async () => {
    const stub = createStubEmbedder({ topics: TOPICS });
    const [doc, query, mixed] = await stub.embed(
      [
        "Coats are kept at the desk.",
        "Where should I put my jacket?",
        "Coats stay here; there is no car.",
      ],
      "document",
    );
    expect(cosine(doc, query)).toBeGreaterThanOrEqual(stub.threshold);
    expect(cosine(mixed, query)).toBeGreaterThanOrEqual(stub.threshold);
  });

  it("S3: an off-domain text stays below the threshold against every topic text", async () => {
    const stub = createStubEmbedder({ topics: TOPICS });
    const docs = await stub.embed(
      [
        "Coats are kept at the desk.",
        "There is no car park.",
        "Coats stay here; there is no car park.",
      ],
      "document",
    );
    const [offDomain] = await stub.embed(
      ["What is the capital of France?"],
      "query",
    );
    for (const doc of docs) {
      expect(cosine(doc, offDomain)).toBeLessThan(stub.threshold);
    }
  });

  it("S4: no vector is all-zero, even for a text with no topic word", async () => {
    const stub = createStubEmbedder({ topics: TOPICS });
    const vectors = await stub.embed(
      ["", "What is the capital of France?", "coat car"],
      "document",
    );
    expect(vectors).toHaveLength(3);
    for (const vector of vectors) {
      expect(vector.some((v) => v !== 0)).toBe(true);
    }
  });

  it("S5: `fail` throws a named error for the selected purpose only", async () => {
    const always = createStubEmbedder({ topics: TOPICS, fail: true });
    for (const purpose of ["document", "query"] as const) {
      const error = await rejection(always.embed(["coat"], purpose));
      expect(error).toBeInstanceOf(StubEmbedderError);
      expect((error as Error).name).toBe("StubEmbedderError");
    }

    const queries = createStubEmbedder({ topics: TOPICS, fail: "query" });
    expect(await queries.embed(["coat"], "document")).toHaveLength(1);
    expect(await rejection(queries.embed(["coat"], "query"))).toBeInstanceOf(
      StubEmbedderError,
    );
  });

  it("S6: calls are recorded; beforeEmbed is awaited before the result", async () => {
    const order: string[] = [];
    const stub = createStubEmbedder({
      topics: TOPICS,
      beforeEmbed: async (call: StubEmbedCall) => {
        await new Promise((resolve) => setImmediate(resolve));
        order.push(`hook:${call.purpose}:${call.texts.length}`);
      },
    });
    await stub.embed(["coat", "car"], "document");
    order.push("returned");
    await stub.embed(["jacket"], "query");

    expect(order).toEqual(["hook:document:2", "returned", "hook:query:1"]);
    expect(stub.calls).toEqual([
      { texts: ["coat", "car"], purpose: "document" },
      { texts: ["jacket"], purpose: "query" },
    ]);
  });
});
