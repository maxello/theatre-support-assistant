import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS } from "@/server/limits/config";
import { noticeText } from "@/server/limits/notice";
import { readLimitNotice } from "./limit-notice";

// US-9b: the shared reader of a limit hit (plan R1-R3).

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const VISITOR = {
  notice: { kind: "visitor", text: noticeText("visitor", DEFAULT_LIMITS) },
};

describe("readLimitNotice", () => {
  it("R1: reads a 429 limit body", async () => {
    expect(await readLimitNotice(json(429, VISITOR))).toEqual(VISITOR.notice);
  });

  it.each([200, 500, 400])(
    "R2: a %i with a limit-shaped body is not a limit hit",
    async (status) => {
      expect(await readLimitNotice(json(status, VISITOR))).toBeNull();
    },
  );

  it.each([
    ["invalid JSON", () => new Response("{not json", { status: 429 })],
    ["an empty body", () => new Response(null, { status: 429 })],
    ["an unknown kind", () => json(429, { notice: { kind: "x", text: "t" } })],
    ["an extra key", () => json(429, { ...VISITOR, more: true })],
    ["no notice", () => json(429, { error: "Too many" })],
  ])("R3: a 429 with %s is null, never a throw", async (_name, response) => {
    await expect(readLimitNotice(response())).resolves.toBeNull();
  });
});
