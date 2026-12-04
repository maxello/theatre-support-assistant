import { describe, expect, it } from "vitest";
import type { AgentEvent } from "@/agent/events";
import { ChatStreamError, readChatEvents } from "./chat-ndjson";

// US-5c: the chat's NDJSON reader (SPEC §5.5; plan N1-N7). Lines may be split
// anywhere across chunks; every line is validated with AgentEventSchema.

const MESSAGE_ID = "0193a6f0-0000-7000-8000-000000000001";

function streamOf(chunks: (string | Uint8Array)[]) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(
          typeof chunk === "string" ? encoder.encode(chunk) : chunk,
        );
      }
      controller.close();
    },
  });
}

async function collect(chunks: (string | Uint8Array)[]) {
  const events: AgentEvent[] = [];
  for await (const event of readChatEvents(streamOf(chunks))) {
    events.push(event);
  }
  return events;
}

const line = (event: AgentEvent) => `${JSON.stringify(event)}\n`;

describe("readChatEvents", () => {
  it("N1: yields an event split across chunks once, whole", async () => {
    const text = line({ type: "text_delta", text: "Good evening." });
    const events = await collect([
      text.slice(0, 7),
      text.slice(7, 19),
      text.slice(19),
    ]);
    expect(events).toEqual([{ type: "text_delta", text: "Good evening." }]);
  });

  it("N2: yields several events from one chunk in order", async () => {
    const events = await collect([
      line({ type: "text_delta", text: "One" }) +
        line({ type: "text_delta", text: "Two" }) +
        line({ type: "done", messageId: MESSAGE_ID, unsourced: false }),
    ]);
    expect(events).toEqual([
      { type: "text_delta", text: "One" },
      { type: "text_delta", text: "Two" },
      { type: "done", messageId: MESSAGE_ID, unsourced: false },
    ]);
  });

  it("N3: yields the last line without a trailing newline", async () => {
    const events = await collect([
      line({ type: "text_delta", text: "One" }),
      JSON.stringify({ type: "notice", text: "A notice" }),
    ]);
    expect(events).toEqual([
      { type: "text_delta", text: "One" },
      { type: "notice", text: "A notice" },
    ]);
  });

  it("N4: skips blank lines", async () => {
    const events = await collect([
      "\n",
      line({ type: "text_delta", text: "One" }),
      "\n\n",
      line({ type: "text_delta", text: "Two" }),
    ]);
    expect(events).toEqual([
      { type: "text_delta", text: "One" },
      { type: "text_delta", text: "Two" },
    ]);
  });

  it("N5: decodes a multi-byte character split across chunks", async () => {
    const bytes = new TextEncoder().encode(
      line({ type: "text_delta", text: "Добрий вечір" }),
    );
    // Split inside the two bytes of "Д", the first character of the text.
    const at =
      new TextEncoder().encode('{"type":"text_delta","text":"').length + 1;
    const events = await collect([bytes.slice(0, at), bytes.slice(at)]);
    expect(events).toEqual([{ type: "text_delta", text: "Добрий вечір" }]);
  });

  it("N6: throws ChatStreamError on invalid JSON", async () => {
    await expect(
      collect([line({ type: "text_delta", text: "One" }), "{not json\n"]),
    ).rejects.toBeInstanceOf(ChatStreamError);
  });

  it.each([
    ["an unknown type", { type: "surprise", text: "x" }],
    ["a missing field", { type: "done", unsourced: false }],
    ["an extra field", { type: "notice", text: "x", html: "<b>x</b>" }],
  ])("N7: throws ChatStreamError on %s", async (_name, event) => {
    await expect(
      collect([`${JSON.stringify(event)}\n`]),
    ).rejects.toBeInstanceOf(ChatStreamError);
  });
});
