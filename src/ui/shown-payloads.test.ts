import { describe, expect, it } from "vitest";
import { createShownPayloads } from "./shown-payloads";

// The rule "this page payload was already shown" (Decision log "Chat browser
// back" (5)), shared by the chat and the operator panel.

const FIRST = new Date(0).toISOString();
const SECOND = new Date(1).toISOString();

describe("createShownPayloads", () => {
  it("knows a payload only after it was added", () => {
    const shown = createShownPayloads();
    expect(shown.has(FIRST)).toBe(false);
    shown.add(FIRST);
    expect(shown.has(FIRST)).toBe(true);
  });

  it("keeps every added payload and knows no other", () => {
    const shown = createShownPayloads();
    shown.add(FIRST);
    expect(shown.has(SECOND)).toBe(false);
    shown.add(SECOND);
    expect(shown.has(FIRST)).toBe(true);
    expect(shown.has(SECOND)).toBe(true);
  });

  it("shares nothing between two pages", () => {
    const chat = createShownPayloads();
    const panel = createShownPayloads();
    chat.add(FIRST);
    expect(panel.has(FIRST)).toBe(false);
    expect(chat.has(FIRST)).toBe(true);
  });
});
