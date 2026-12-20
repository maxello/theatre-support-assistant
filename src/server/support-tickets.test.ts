import { describe, expect, it, vi } from "vitest";
import type { NewSupportTicket } from "@/agent/tools/support-tickets";
import type { PrismaClient } from "@/generated/prisma/client";
import { createSupportTicketsData, supportTicketKey } from "./support-tickets";

// US-15a AC5 (SPEC §6.3; plan Q3): the idempotency key, and the signal
// check right before the insert, with a fake client. The queries themselves
// are covered in support-tickets.db.test.ts.

const PARTS = {
  conversationId: "0193a0b2-0000-7000-8000-0000000000c1",
  clientMessageId: "0193a0b2-0000-7000-8000-0000000000d1",
  tool: "create_support_ticket",
  ordinal: 1,
};

const ticket = (signal: AbortSignal): NewSupportTicket => ({
  ...PARTS,
  userId: "0193a0b2-0000-7000-8000-000000000001",
  category: "other",
  subject: "Subject",
  summaryEn: "Text",
  originalText: "Original",
  now: new Date("2027-02-10T12:00:00Z"),
  signal,
});

function fakeDb(options: { onLookup?: () => void; insertError?: Error } = {}) {
  const create = vi.fn(async () => {
    if (options.insertError) throw options.insertError;
    return { category: "other", subject: "Subject" };
  });
  const db = {
    conversation: {
      findFirst: async () => {
        options.onLookup?.();
        return { visitorId: "0193a0b2-0000-7000-8000-0000000000e1" };
      },
    },
    supportTicket: { create },
  } as unknown as PrismaClient;
  return { db, create };
}

describe("supportTicketKey", () => {
  it("K1: is stable and changes with every part", () => {
    expect(supportTicketKey(PARTS)).toBe(supportTicketKey({ ...PARTS }));
    const keys = [
      PARTS,
      { ...PARTS, conversationId: PARTS.clientMessageId },
      { ...PARTS, clientMessageId: PARTS.conversationId },
      { ...PARTS, tool: "other_tool" },
      { ...PARTS, ordinal: 2 },
    ].map((parts) => supportTicketKey(parts));
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("createSupportTicketsData", () => {
  it("K2: inserts nothing once the signal is aborted", async () => {
    const controller = new AbortController();
    const reason = new Error("timed out");
    const { db, create } = fakeDb({ onLookup: () => controller.abort(reason) });

    await expect(
      createSupportTicketsData(db).create(ticket(controller.signal)),
    ).rejects.toBe(reason);
    expect(create).not.toHaveBeenCalled();
  });

  it("K3: rethrows an insert error that is not a repeated key", async () => {
    const insertError = Object.assign(new Error("db down"), { code: "P1001" });
    const { db } = fakeDb({ insertError });

    await expect(
      createSupportTicketsData(db).create(ticket(new AbortController().signal)),
    ).rejects.toBe(insertError);
  });
});
