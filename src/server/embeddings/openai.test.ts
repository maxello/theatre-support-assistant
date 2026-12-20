import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertEmbedderConfig, embedTexts } from "./embedder";
import {
  createOpenAiEmbedder,
  OPENAI_THRESHOLD,
  OpenAiEmbedderError,
} from "./openai";

// US-14c AC1, AC4 (plan P1-P11): the OpenAI embedder for
// text-embedding-3-large with an injected fetch; never the real API. Request
// shape, texts sent unchanged, vectors ordered by data[].index, malformed
// responses, HTTP and network errors without a retry, a 15 s timeout, the
// caller's abort told apart from it, and no key, text or response body in
// any error.

const KEY = "sk-test-zz-9f31";
const SECRET = "secret visitor question about refunds";
const DIMENSION = 3072;
const TIMEOUT_MS = 15_000;

// A 3072-long vector whose first value identifies it.
function vector(first: number, length = DIMENSION): number[] {
  const values = new Array<number>(length).fill(0.01);
  values[0] = first;
  return values;
}

const item = (
  index: unknown,
  embedding: unknown = vector(Number(index) + 1),
) => ({ object: "embedding", index, embedding });

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const list = (data: unknown[]) =>
  json({ object: "list", data, model: "text-embedding-3-large", usage: {} });

interface Request {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
}

function fakeFetch(
  respond: (input: string[]) => Response | Promise<Response> = (input) =>
    list(input.map((_, i) => item(i))),
) {
  const requests: Request[] = [];
  const fetch = vi.fn(async (url: string | URL | globalThis.Request, init) => {
    const body = JSON.parse(String(init?.body));
    requests.push({ url: String(url), init: init ?? {}, body });
    return respond(body.input);
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, requests };
}

// Never answers; rejects like the real fetch when its signal aborts.
function hangingFetch() {
  const signals: AbortSignal[] = [];
  const fetch = vi.fn(
    (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init!.signal!;
        signals.push(signal);
        signal.addEventListener("abort", () =>
          reject(new DOMException(SECRET, "AbortError")),
        );
      }),
  ) as unknown as typeof globalThis.fetch;
  return { fetch, signals };
}

// Answers the headers at once; the body ends only when the signal aborts.
function hangingBodyFetch() {
  return vi.fn(async (_url: unknown, init?: RequestInit) => {
    const signal = init!.signal!;
    return {
      ok: true,
      status: 200,
      json: () =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () =>
            reject(new DOMException(SECRET, "AbortError")),
          );
        }),
    } as unknown as Response;
  }) as unknown as typeof globalThis.fetch;
}

const create = (fetch: typeof globalThis.fetch) =>
  createOpenAiEmbedder({ apiKey: KEY, fetch });

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

// P9: no field an error could be printed with holds the key, a text or a
// response body.
function expectSafe(error: unknown) {
  expect(error).toBeInstanceOf(OpenAiEmbedderError);
  const { message, stack, cause } = error as Error;
  expect(cause).toBeUndefined();
  expect(error).not.toHaveProperty("code");
  for (const text of [message, String(stack), inspect(error, { depth: 9 })]) {
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(SECRET);
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe("OpenAI embedder: request", () => {
  it("P1: posts the model, the texts and the float format with the bearer key", async () => {
    const { fetch, requests } = fakeFetch();

    await create(fetch).embed(["t0", "t1"], "document");

    expect(requests).toHaveLength(1);
    const [{ url, init, body }] = requests;
    expect(url).toBe("https://api.openai.com/v1/embeddings");
    expect(init.method).toBe("POST");
    expect(init.cache).toBe("no-store");
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(headers.get("content-type")).toBe("application/json");
    expect(body).toEqual({
      model: "text-embedding-3-large",
      input: ["t0", "t1"],
      encoding_format: "float",
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("P2: documents and queries are sent unchanged", async () => {
    const { fetch, requests } = fakeFetch();
    const embedder = create(fetch);

    await embedder.embed([SECRET, "t1"], "document");
    await embedder.embed([SECRET, "t1"], "query");

    expect(requests.map((r) => r.body.input)).toEqual([
      [SECRET, "t1"],
      [SECRET, "t1"],
    ]);
  });

  it("P3: vectors are ordered by data[].index, not by their place in data", async () => {
    const { fetch } = fakeFetch(() => list([item(2), item(0), item(1)]));

    const output = await create(fetch).embed(["a", "b", "c"], "document");

    expect(output.map((v) => v[0])).toEqual([1, 2, 3]);
    expect(output.every((v) => v.length === DIMENSION)).toBe(true);
  });

  it("P10: an empty batch makes no request", async () => {
    const { fetch } = fakeFetch();
    expect(await create(fetch).embed([], "document")).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("P11: stores vectors as openai/text-embedding-3-large, with the module's threshold", async () => {
    const { fetch } = fakeFetch();
    const embedder = create(fetch);

    expect(embedder.model).toBe("openai/text-embedding-3-large");
    expect(embedder.threshold).toBe(OPENAI_THRESHOLD);
    expect(() => assertEmbedderConfig(embedder)).not.toThrow();
    expect(await embedTexts(embedder, ["t0", "t1"], "query")).toEqual([
      vector(1),
      vector(2),
    ]);
  });
});

describe("OpenAI embedder: failures", () => {
  it.each<[string, () => Response]>([
    ["a duplicate index", () => list([item(0), item(0)])],
    ["a missing index", () => list([item(0), { embedding: vector(1) }])],
    ["an index out of range", () => list([item(0), item(2)])],
    ["a negative index", () => list([item(0), item(-1)])],
    ["an index that is not an integer", () => list([item(0), item(0.5)])],
    ["fewer vectors than texts", () => list([item(0)])],
    ["more vectors than texts", () => list([item(0), item(1), item(2)])],
    [
      "a vector of 3071 numbers",
      () => list([item(0), item(1, vector(1, DIMENSION - 1))]),
    ],
    [
      "a vector of 3073 numbers",
      () => list([item(0), item(1, vector(1, DIMENSION + 1))]),
    ],
    [
      "a value that is not a number",
      () => list([item(0), item(1, [...vector(1, DIMENSION - 1), SECRET])]),
    ],
    ["no data", () => json({ error: SECRET })],
    ["a body that is not JSON", () => new Response(`not json ${SECRET}`)],
  ])("P4: %s is an error", async (_label, respond) => {
    const { fetch } = fakeFetch(respond);
    expectSafe(await rejection(create(fetch).embed([SECRET, "t1"], "query")));
  });

  it.each([400, 401, 429, 500])(
    "P5: HTTP %i is an error naming the status only, with no retry",
    async (status) => {
      const { fetch, requests } = fakeFetch(() =>
        json({ error: { message: `${SECRET} ${KEY}` } }, status),
      );

      const error = await rejection(create(fetch).embed([SECRET], "query"));

      expectSafe(error);
      expect((error as Error).message).toContain(`HTTP ${status}`);
      expect(requests).toHaveLength(1);
    },
  );

  it("P6: a network error names only the cause's error name, with no retry", async () => {
    const { fetch, requests } = fakeFetch(() => {
      throw Object.assign(new TypeError(`bad header Bearer ${KEY} ${SECRET}`), {
        code: SECRET,
      });
    });

    const error = await rejection(create(fetch).embed([SECRET], "document"));

    expectSafe(error);
    expect((error as Error).message).toContain("TypeError");
    expect(requests).toHaveLength(1);
  });
});

describe("OpenAI embedder: timeout and abort", () => {
  it("P7: a request that takes 15 s is aborted with a timeout error", async () => {
    vi.useFakeTimers();
    const { fetch, signals } = hangingFetch();

    const pending = rejection(create(fetch).embed([SECRET], "query"));
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
    expect(signals.map((s) => s.aborted)).toEqual([false]);
    await vi.advanceTimersByTimeAsync(1);
    const error = await pending;

    expect(signals[0].aborted).toBe(true);
    expectSafe(error);
    expect((error as Error).message).toMatch(/timed out/);
  });

  it("P7: the timeout also covers reading the body", async () => {
    vi.useFakeTimers();

    const pending = rejection(
      create(hangingBodyFetch()).embed([SECRET], "query"),
    );
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    const error = await pending;

    expectSafe(error);
    expect((error as Error).message).toMatch(/timed out/);
  });

  it("P8: the caller's abort cancels the request and rejects with its reason", async () => {
    const { fetch, signals } = hangingFetch();
    const caller = new AbortController();
    const reason = new Error("tool timed out");

    const pending = rejection(
      create(fetch).embed([SECRET], "query", { signal: caller.signal }),
    );
    caller.abort(reason);

    expect(await pending).toBe(reason);
    expect(signals.map((s) => s.aborted)).toEqual([true]);
  });

  it("P8: the caller's abort while the body is read rejects with its reason", async () => {
    const caller = new AbortController();
    const reason = new Error("tool timed out");
    const pending = rejection(
      create(hangingBodyFetch()).embed([SECRET], "query", {
        signal: caller.signal,
      }),
    );
    // Lets the fake answer its headers, so the body is being read.
    setImmediate(() => caller.abort(reason));

    expect(await pending).toBe(reason);
  });

  it("P8: an already aborted signal makes no request", async () => {
    const { fetch } = fakeFetch();
    const reason = new Error("turn deadline");

    const error = await rejection(
      create(fetch).embed([SECRET], "query", {
        signal: AbortSignal.abort(reason),
      }),
    );

    expect(error).toBe(reason);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("P7, P8: a successful request leaves no timer and no listener behind", async () => {
    vi.useFakeTimers();
    const { fetch, requests } = fakeFetch();
    const { signal } = new AbortController();
    const added = vi.spyOn(signal, "addEventListener");
    const removed = vi.spyOn(signal, "removeEventListener");

    await create(fetch).embed(["t0"], "query", { signal });

    expect(requests).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(added).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledWith("abort", added.mock.calls[0][1]);
  });
});
