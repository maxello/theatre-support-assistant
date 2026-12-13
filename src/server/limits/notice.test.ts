import { describe, expect, it } from "vitest";
import type { LimitsConfig } from "./config";
import {
  LIMIT_KINDS,
  limitNotice,
  LimitNoticeBody,
  limitResponse,
  noticeText,
} from "./notice";

// US-9a AC5: a limit hit is a 429 with `{ notice: { kind, text } }` under a
// shared Zod schema, server-written text and `private, no-store`; one kind per
// limit (plan D9, N5 texts as approved).

const CONFIG: LimitsConfig = {
  messagesPerVisitor: 20,
  messagesPerIp: 60,
  loginsPerIp: 30,
  maxMessageChars: 1000,
  dailyBudgetMicros: 150_000,
};

const TEXTS = {
  length:
    "That message is a little long. Please keep it to 1000 characters or fewer.",
  budget: "The demo has used up today's budget. Chat reopens at midnight UTC.",
  visitor:
    "You've reached today's message limit for this demo. It resets at midnight UTC.",
  ip: "Your network has reached today's message limit for this demo. It resets at midnight UTC.",
  login:
    "There have been too many sign-ins from your network today. It resets at midnight UTC.",
} as const;

describe("limit notices", () => {
  it("has one kind per limit", () => {
    expect([...LIMIT_KINDS].sort()).toEqual(
      ["budget", "ip", "length", "login", "visitor"].sort(),
    );
  });

  it.each(LIMIT_KINDS)("writes the %s text", (kind) => {
    expect(noticeText(kind, CONFIG)).toBe(TEXTS[kind]);
  });

  it("puts the configured maximum in the length text", () => {
    expect(noticeText("length", { ...CONFIG, maxMessageChars: 250 })).toBe(
      "That message is a little long. Please keep it to 250 characters or fewer.",
    );
  });

  it.each(LIMIT_KINDS)("builds a %s body that passes the schema", (kind) => {
    const body = limitNotice(kind, CONFIG);
    expect(body).toEqual({ notice: { kind, text: TEXTS[kind] } });
    expect(LimitNoticeBody.safeParse(body).success).toBe(true);
  });

  it.each([
    ["an unknown kind", { notice: { kind: "other", text: "Hi" } }],
    ["an empty text", { notice: { kind: "ip", text: "" } }],
    ["an extra key", { notice: { kind: "ip", text: "Hi" }, error: "x" }],
    ["an extra notice key", { notice: { kind: "ip", text: "Hi", limit: 60 } }],
    ["no notice", {}],
  ])("rejects %s", (_, body) => {
    expect(LimitNoticeBody.safeParse(body).success).toBe(false);
  });

  it.each(LIMIT_KINDS)(
    "answers a %s hit with 429, JSON and private, no-store",
    async (kind) => {
      const response = limitResponse(kind, CONFIG);
      expect(response.status).toBe(429);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("content-type")).toContain(
        "application/json",
      );
      expect(await response.json()).toEqual({
        notice: { kind, text: TEXTS[kind] },
      });
    },
  );
});
