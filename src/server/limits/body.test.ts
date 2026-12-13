import { describe, expect, it } from "vitest";
import { CHAT_BODY_MAX_BYTES, readCappedJson } from "./body";

// US-9a AC3 (Decision log "Chat body cap"): the body is read as a stream with
// a byte cap before parsing; `Content-Length` alone misses chunked bodies.

const URL = "http://localhost:3000/api/chat";
const encoder = new TextEncoder();

// A JSON document of exactly `bytes` bytes: {"p":"xxx…"}.
function jsonOfBytes(bytes: number): string {
  const text = `{"p":"${"x".repeat(bytes - 8)}"}`;
  expect(encoder.encode(text).byteLength).toBe(bytes);
  return text;
}

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request(URL, {
    method: "POST",
    headers,
    body,
    duplex: "half",
  } as RequestInit);

// A chunked body: a stream with no Content-Length. With highWaterMark 0
// the stream does not pull on its own when created, only when read.
function streamOf(
  chunks: string[],
  onPull?: () => void,
  highWaterMark?: number,
) {
  let index = 0;
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        onPull?.();
        if (index < chunks.length) {
          controller.enqueue(encoder.encode(chunks[index]));
          index += 1;
        } else {
          controller.close();
        }
      },
    },
    highWaterMark === undefined ? undefined : { highWaterMark },
  );
}

describe("readCappedJson", () => {
  it("caps at 16 KiB", () => {
    expect(CHAT_BODY_MAX_BYTES).toBe(16 * 1024);
  });

  it("parses a body of exactly the cap", async () => {
    const text = jsonOfBytes(CHAT_BODY_MAX_BYTES);
    expect(await readCappedJson(post(text), CHAT_BODY_MAX_BYTES)).toEqual({
      tooLarge: false,
      value: JSON.parse(text),
    });
  });

  it("rejects a body one byte over the cap", async () => {
    const text = jsonOfBytes(CHAT_BODY_MAX_BYTES + 1);
    expect(await readCappedJson(post(text), CHAT_BODY_MAX_BYTES)).toEqual({
      tooLarge: true,
    });
  });

  it("counts bytes, not characters", async () => {
    // "é" is 2 bytes in UTF-8: 9,000 of them are 18,000 bytes.
    const text = JSON.stringify({ p: "é".repeat(9000) });
    expect(text.length).toBeLessThan(CHAT_BODY_MAX_BYTES);
    expect(await readCappedJson(post(text), CHAT_BODY_MAX_BYTES)).toEqual({
      tooLarge: true,
    });
  });

  it("rejects a chunked body without Content-Length over the cap", async () => {
    const chunk = "x".repeat(4096);
    const request = post(
      streamOf(['{"p":"', chunk, chunk, chunk, chunk, '"}']),
    );
    expect(request.headers.get("content-length")).toBeNull();
    expect(await readCappedJson(request, CHAT_BODY_MAX_BYTES)).toEqual({
      tooLarge: true,
    });
  });

  it("stops reading a chunked body once it is over the cap", async () => {
    let pulls = 0;
    const chunks = Array.from({ length: 100 }, () => "x".repeat(4096));
    await readCappedJson(
      post(
        streamOf(chunks, () => {
          pulls += 1;
        }),
      ),
      CHAT_BODY_MAX_BYTES,
    );
    // 5 chunks pass the cap; a few more may be buffered, not all 100.
    expect(pulls).toBeLessThan(20);
  });

  it("parses a chunked body under the cap", async () => {
    const request = post(streamOf(['{"text":', '"Hello"}']));
    expect(await readCappedJson(request, CHAT_BODY_MAX_BYTES)).toEqual({
      tooLarge: false,
      value: { text: "Hello" },
    });
  });

  it("rejects a declared Content-Length over the cap without reading", async () => {
    let pulls = 0;
    const request = post(
      streamOf(
        ['{"text":"Hello"}'],
        () => {
          pulls += 1;
        },
        0,
      ),
      { "content-length": String(CHAT_BODY_MAX_BYTES + 1) },
    );
    expect(await readCappedJson(request, CHAT_BODY_MAX_BYTES)).toEqual({
      tooLarge: true,
    });
    expect(pulls).toBe(0);
  });

  it("does not trust a small Content-Length for a larger body", async () => {
    const chunk = "x".repeat(8192);
    const request = post(streamOf(['{"p":"', chunk, chunk, '"}']), {
      "content-length": "20",
    });
    expect(await readCappedJson(request, CHAT_BODY_MAX_BYTES)).toEqual({
      tooLarge: true,
    });
  });

  it.each([
    ["invalid JSON", "{not json"],
    ["an empty body", ""],
  ])("gives no value for %s", async (_, text) => {
    expect(await readCappedJson(post(text), CHAT_BODY_MAX_BYTES)).toEqual({
      tooLarge: false,
      value: undefined,
    });
  });

  it("gives no value for a request without a body", async () => {
    const request = new Request(URL, { method: "POST" });
    expect(await readCappedJson(request, CHAT_BODY_MAX_BYTES)).toEqual({
      tooLarge: false,
      value: undefined,
    });
  });
});
