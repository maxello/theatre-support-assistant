import { afterEach, describe, expect, it, vi } from "vitest";
import { register } from "./instrumentation";

// US-5b AC8: the server refuses to start with the stub model in production
// (SPEC §5.9, Decision log "Model selection").

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("register", () => {
  it("rejects with CHAT_MODEL=stub and VERCEL_ENV=production", async () => {
    vi.stubEnv("CHAT_MODEL", "stub");
    vi.stubEnv("VERCEL_ENV", "production");

    await expect(register()).rejects.toThrow();
  });

  it.each([
    ["the stub on preview", { CHAT_MODEL: "stub", VERCEL_ENV: "preview" }],
    ["the stub with no VERCEL_ENV", { CHAT_MODEL: "stub", VERCEL_ENV: "" }],
    ["Anthropic in production", { CHAT_MODEL: "", VERCEL_ENV: "production" }],
  ])("resolves for %s", async (_, env) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);

    await expect(register()).resolves.toBeUndefined();
  });
});
