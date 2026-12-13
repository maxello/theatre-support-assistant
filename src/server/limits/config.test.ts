import { describe, expect, it } from "vitest";
import { parseLimitsConfig } from "./config";

// US-9a AC2: limit values come from env with the §8.3 defaults (Decision log
// "Demo budget", "US-9a plan review"), parsed with Zod in one module. An
// invalid value is an error (a generic 500), never a skipped limit.

describe("parseLimitsConfig", () => {
  it("uses the §8.3 defaults when nothing is set", () => {
    expect(parseLimitsConfig({})).toEqual({
      messagesPerVisitor: 20,
      messagesPerIp: 60,
      loginsPerIp: 30,
      maxMessageChars: 1000,
      dailyBudgetMicros: 150_000,
    });
  });

  it("reads every value from env", () => {
    expect(
      parseLimitsConfig({
        DEMO_MESSAGES_PER_VISITOR: "5",
        DEMO_MESSAGES_PER_IP: "7",
        DEMO_LOGINS_PER_IP: "9",
        DEMO_MAX_MESSAGE_CHARS: "500",
        DEMO_DAILY_BUDGET_USD: "1.25",
      }),
    ).toEqual({
      messagesPerVisitor: 5,
      messagesPerIp: 7,
      loginsPerIp: 9,
      maxMessageChars: 500,
      dailyBudgetMicros: 1_250_000,
    });
  });

  it("treats an empty value as unset", () => {
    expect(parseLimitsConfig({ DEMO_MESSAGES_PER_VISITOR: "" })).toMatchObject({
      messagesPerVisitor: 20,
    });
  });

  it("converts the budget to whole micro-dollars", () => {
    expect(
      parseLimitsConfig({ DEMO_DAILY_BUDGET_USD: "0.000001" })
        .dailyBudgetMicros,
    ).toBe(1);
  });

  it.each([
    ["DEMO_MESSAGES_PER_VISITOR", "0"],
    ["DEMO_MESSAGES_PER_VISITOR", "-1"],
    ["DEMO_MESSAGES_PER_IP", "2.5"],
    ["DEMO_LOGINS_PER_IP", "many"],
    ["DEMO_MAX_MESSAGE_CHARS", "1e3"],
    ["DEMO_DAILY_BUDGET_USD", "0"],
    ["DEMO_DAILY_BUDGET_USD", "-0.15"],
    ["DEMO_DAILY_BUDGET_USD", "0.0000001"],
    ["DEMO_DAILY_BUDGET_USD", "abc"],
  ])("rejects %s=%s", (name, value) => {
    expect(() => parseLimitsConfig({ [name]: value })).toThrow();
  });

  it("never puts the value in its error", () => {
    let message = "";
    try {
      parseLimitsConfig({ DEMO_LOGINS_PER_IP: "secret-ish-value" });
    } catch (error) {
      message = String(error);
    }
    expect(message).not.toBe("");
    expect(message).not.toContain("secret-ish-value");
  });
});
