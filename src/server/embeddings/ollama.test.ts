import { afterEach, describe, expect, it, vi } from "vitest";
import { assertEmbedderConfig, embedTexts } from "./embedder";
import {
  createOllamaEmbedder,
  MXBAI_THRESHOLD,
  OllamaEmbedderError,
} from "./ollama";

// US-14b AC1 (plan O1-O9): the Ollama embedder for mxbai-embed-large with an
// injected fetch; never a real Ollama. Request shape and model, the query
// prefix only for queries, batches of 16, a 30 s timeout per request,
// non-2xx and malformed responses, no input text in any error message, no
// call for an empty batch.

const PREFIX = "Represent this sentence for searching relevant passages: ";
const SECRET = "secret visitor question about refunds";
const DIMENSION = 1024;

// A 1024-long vector whose first value identifies the text "t<n>" (n + 1).
function vectorFor(text: string): number[] {
  const n = Number(/t(\d+)$/.exec(text)?.[1] ?? 0);
  const vector = new Array<number>(DIMENSION).fill(0.01);
  vector[0] = n + 1;
  return vector;
}

interface Request {
  url: string;
  init: RequestInit;
  body: { model: unknown; input: string[]; truncate: unknown } & Record<
    string,
    unknown
  >;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// Answers every request with one vector per input.
function echoFetch() {
  const requests: Request[] = [];
  const fetch = vi.fn(async (url: string | URL | globalThis.Request, init) => {
    const body = JSON.parse(String(init?.body));
    requests.push({ url: String(url), init: init ?? {}, body });
    return json({ embeddings: (body.input as string[]).map(vectorFor) });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, requests };
}

function fixedFetch(response: () => Response | Promise<Response>) {
  const fetch = vi.fn(async () => response());
  return fetch as unknown as typeof globalThis.fetch;
}

const texts = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Ollama embedder: request", () => {
  it("O1: posts the model, the texts and truncate: false to the default base URL", async () => {
    const { fetch, requests } = echoFetch();
    const embedder = createOllamaEmbedder({ fetch });

    await embedder.embed(["t0", "t1"], "document");

    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request.url).toBe("http://127.0.0.1:11434/api/embed");
    expect(request.init.method).toBe("POST");
    expect(new Headers(request.init.headers).get("content-type")).toBe(
      "application/json",
    );
    expect(request.body).toEqual({
      model: "mxbai-embed-large",
      input: ["t0", "t1"],
      truncate: false,
    });
    expect(request.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("O1: uses the given base URL", async () => {
    const { fetch, requests } = echoFetch();
    const embedder = createOllamaEmbedder({
      fetch,
      baseUrl: "http://localhost:9999",
    });

    await embedder.embed(["t0"], "document");

    expect(requests.map((r) => r.url)).toEqual([
      "http://localhost:9999/api/embed",
    ]);
  });

  it("O2: queries get the model card's prefix; documents are sent unchanged", async () => {
    const { fetch, requests } = echoFetch();
    const embedder = createOllamaEmbedder({ fetch });

    await embedder.embed(["t0", "t1"], "query");
    await embedder.embed(["t0", "t1"], "document");

    expect(requests.map((r) => r.body.input)).toEqual([
      [`${PREFIX}t0`, `${PREFIX}t1`],
      ["t0", "t1"],
    ]);
  });

  it.each([
    [16, [16]],
    [17, [16, 1]],
    [33, [16, 16, 1]],
  ])(
    "O3: %i texts are sent in batches of %j, the output in input order",
    async (count, sizes) => {
      const { fetch, requests } = echoFetch();
      const embedder = createOllamaEmbedder({ fetch });

      const output = await embedder.embed(texts(count), "document");

      expect(requests.map((r) => r.body.input.length)).toEqual(sizes);
      expect(requests.flatMap((r) => r.body.input)).toEqual(texts(count));
      expect(output.map((v) => v[0])).toEqual(
        texts(count).map((_, i) => i + 1),
      );
    },
  );
});

describe("Ollama embedder: failures", () => {
  it("O4: a request that takes 30 s is aborted with a timeout error", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetch = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          signal = init?.signal ?? undefined;
          signal?.addEventListener("abort", () =>
            reject(new DOMException(SECRET, "AbortError")),
          );
        }),
    ) as unknown as typeof globalThis.fetch;
    const embedder = createOllamaEmbedder({ fetch });

    const pending = rejection(embedder.embed([SECRET], "query"));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await pending;

    expect(signal?.aborted).toBe(true);
    expect(error).toBeInstanceOf(OllamaEmbedderError);
    expect((error as Error).message).toMatch(/timed out/);
    expect((error as Error).message).not.toContain(SECRET);
  });

  it("O4: a successful request leaves no timer behind", async () => {
    vi.useFakeTimers();
    const { fetch } = echoFetch();
    const embedder = createOllamaEmbedder({ fetch });

    await embedder.embed(texts(17), "document");

    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([404, 500, 503])(
    "O5: HTTP %i is an error naming the status only",
    async (status) => {
      const fetch = fixedFetch(() => json({ error: SECRET }, status));
      const embedder = createOllamaEmbedder({ fetch });

      const error = await rejection(embedder.embed([SECRET], "query"));

      expect(error).toBeInstanceOf(OllamaEmbedderError);
      expect((error as Error).message).toContain(`HTTP ${status}`);
      expect((error as Error).message).not.toContain(SECRET);
      expect((error as Error).message).not.toContain(PREFIX);
    },
  );

  const short = new Array<number>(DIMENSION - 1).fill(0.01);
  const good = new Array<number>(DIMENSION).fill(0.01);
  it.each<[string, () => Response]>([
    ["a body that is not JSON", () => new Response(`not json ${SECRET}`)],
    ["no embeddings", () => json({ model: "mxbai-embed-large" })],
    ["embeddings not an array", () => json({ embeddings: SECRET })],
    ["fewer vectors than texts", () => json({ embeddings: [good] })],
    ["a vector not 1024 long", () => json({ embeddings: [good, short] })],
    [
      "a value that is not a number",
      () => json({ embeddings: [good, [...short, SECRET]] }),
    ],
  ])("O6: %s is an error", async (_label, response) => {
    const embedder = createOllamaEmbedder({ fetch: fixedFetch(response) });

    const error = await rejection(embedder.embed([SECRET, "t1"], "query"));

    expect(error).toBeInstanceOf(OllamaEmbedderError);
    expect((error as Error).message).not.toContain(SECRET);
    expect((error as Error).message).not.toContain(PREFIX);
  });

  it("O7: a fetch rejection names only the cause's error name", async () => {
    const fetch = fixedFetch(() => {
      throw new TypeError(`fetch failed for ${SECRET}`);
    });
    const embedder = createOllamaEmbedder({ fetch });

    const error = await rejection(embedder.embed([SECRET], "document"));

    expect(error).toBeInstanceOf(OllamaEmbedderError);
    expect((error as Error).message).toContain("TypeError");
    expect((error as Error).message).not.toContain(SECRET);
  });

  it("O8: an empty batch makes no request", async () => {
    const { fetch } = echoFetch();
    const embedder = createOllamaEmbedder({ fetch });

    expect(await embedder.embed([], "document")).toEqual([]);
    expect(await embedTexts(embedder, [], "query")).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Ollama embedder: config", () => {
  it("O9: stores vectors as ollama/mxbai-embed-large, with the module's threshold", async () => {
    const { fetch } = echoFetch();
    const embedder = createOllamaEmbedder({ fetch });

    expect(embedder.model).toBe("ollama/mxbai-embed-large");
    expect(embedder.threshold).toBe(MXBAI_THRESHOLD);
    expect(() => assertEmbedderConfig(embedder)).not.toThrow();
    const vectors = await embedTexts(embedder, ["t0", "t1"], "query");
    expect(vectors).toHaveLength(2);
    expect(vectors.every((v) => v.length === DIMENSION)).toBe(true);
  });
});
