import { describe, expect, it } from "vitest";
import { DemoLoginBody, LogoutBody } from "./auth-schemas";

// US-1: request bodies of POST /api/demo-login and POST /api/logout
// (anything but the listed values is a 400).

describe("DemoLoginBody", () => {
  it.each(["a", "b", "c", "operator"])("accepts persona %s", (persona) => {
    expect(DemoLoginBody.safeParse({ persona }).success).toBe(true);
  });

  it.each([
    ["the filler user", { persona: "filler" }],
    ["an upper-case key", { persona: "A" }],
    ["an empty key", { persona: "" }],
    ["a persona d", { persona: "d" }],
    ["a number", { persona: 1 }],
    ["a missing key", {}],
    ["an extra key", { persona: "a", userId: "x" }],
    ["null", null],
    ["a string", "a"],
    ["an array", ["a"]],
  ])("rejects %s", (_label, body) => {
    expect(DemoLoginBody.safeParse(body).success).toBe(false);
  });
});

describe("LogoutBody", () => {
  it.each(["customer", "operator"])("accepts role %s", (role) => {
    expect(LogoutBody.safeParse({ role }).success).toBe(true);
  });

  it.each([
    ["an unknown role", { role: "admin" }],
    ["a persona key", { role: "a" }],
    ["a missing role", {}],
    ["an extra key", { role: "customer", all: true }],
    ["null", null],
  ])("rejects %s", (_label, body) => {
    expect(LogoutBody.safeParse(body).success).toBe(false);
  });
});
