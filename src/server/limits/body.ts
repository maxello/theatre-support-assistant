// Chat body cap (Decision log "Chat body cap"). The body is read as a stream
// and counted in bytes before parsing, so a chunked body without
// Content-Length is capped too; a declared Content-Length over the cap is
// refused without reading. Past the cap the reader is cancelled.

export const CHAT_BODY_MAX_BYTES = 16 * 1024;

export type CappedJson =
  { tooLarge: true } | { tooLarge: false; value: unknown };

export async function readCappedJson(
  request: Request,
  maxBytes: number,
): Promise<CappedJson> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { tooLarge: true };
  }
  if (!request.body) return { tooLarge: false, value: undefined };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        return { tooLarge: true };
      }
      chunks.push(value);
    }
  } catch {
    return { tooLarge: false, value: undefined };
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return {
      tooLarge: false,
      value: JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      ),
    };
  } catch {
    return { tooLarge: false, value: undefined };
  }
}
