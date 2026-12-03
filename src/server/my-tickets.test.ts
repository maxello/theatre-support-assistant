import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TicketIdParam } from "./my-tickets";

// US-2: the `:id` route param. A malformed id must be rejected before any
// query, so it can never reach Postgres as a uuid cast error (SPEC §8.1).

const V7 = "01936f4e-8b2a-7c3d-9e4f-0a1b2c3d4e5f";
const V4 = randomUUID();

describe("TicketIdParam", () => {
  it.each([
    ["a v7 UUID", V7],
    ["a v4 UUID", V4],
    ["an upper-case UUID", V4.toUpperCase()],
  ])("accepts %s", (_label, id) => {
    expect(TicketIdParam.safeParse(id).success).toBe(true);
  });

  it.each([
    ["a word", "not-a-uuid"],
    ["an empty string", ""],
    ["a UUID in braces", `{${V4}}`],
    ["a UUID with spaces", ` ${V4} `],
    ["a UUID with an extra character", `${V4}0`],
    ["an SQL fragment", "1' OR '1'='1"],
    [
      "non-hex characters in UUID layout",
      "gggggggg-gggg-4ggg-8ggg-gggggggggggg",
    ],
  ])("rejects %s", (_label, id) => {
    expect(TicketIdParam.safeParse(id).success).toBe(false);
  });
});
