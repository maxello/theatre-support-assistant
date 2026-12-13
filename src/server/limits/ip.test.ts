import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { clientIpKey, DEV_IP_HASH_SECRET } from "./ip";

// US-9a AC9: the client IP comes from `x-forwarded-for`, which Vercel
// overwrites to prevent spoofing (Vercel docs, "Request headers"; plan
// "Verified sources"), and is kept only as HMAC-SHA256 with IP_HASH_SECRET.
// Decision log "IP hashing"; plan D5, D6: on Vercel (VERCEL_ENV set) a
// missing secret or header throws (a generic 500); without VERCEL_ENV a dev
// constant is the secret and a missing header is the key `unknown`.

const IP = "203.0.113.7";
const SECRET = "test-secret-1";

const hmac = (secret: string, value: string) =>
  createHmac("sha256", secret).update(value).digest("hex");

const withHeaders = (headers: Record<string, string>) => ({
  headers: new Headers(headers),
});

describe("clientIpKey", () => {
  it("is the HMAC-SHA256 hex of the IP with IP_HASH_SECRET", () => {
    const key = clientIpKey(withHeaders({ "x-forwarded-for": IP }), {
      VERCEL_ENV: "production",
      IP_HASH_SECRET: SECRET,
    });
    expect(key).toBe(hmac(SECRET, IP));
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain(IP);
  });

  it("takes the first entry of the header, trimmed", () => {
    const key = clientIpKey(
      withHeaders({ "x-forwarded-for": ` ${IP} , 10.0.0.1` }),
      { VERCEL_ENV: "preview", IP_HASH_SECRET: SECRET },
    );
    expect(key).toBe(hmac(SECRET, IP));
  });

  it("is deterministic and depends on the secret and the IP", () => {
    const request = withHeaders({ "x-forwarded-for": IP });
    const env = { VERCEL_ENV: "production", IP_HASH_SECRET: SECRET };
    expect(clientIpKey(request, env)).toBe(clientIpKey(request, env));
    expect(
      clientIpKey(request, { ...env, IP_HASH_SECRET: "test-secret-2" }),
    ).not.toBe(clientIpKey(request, env));
    expect(
      clientIpKey(withHeaders({ "x-forwarded-for": "203.0.113.8" }), env),
    ).not.toBe(clientIpKey(request, env));
  });

  it.each(["production", "preview"])(
    "throws on Vercel (%s) without IP_HASH_SECRET",
    (vercelEnv) => {
      for (const env of [
        { VERCEL_ENV: vercelEnv },
        { VERCEL_ENV: vercelEnv, IP_HASH_SECRET: "" },
      ]) {
        expect(() =>
          clientIpKey(withHeaders({ "x-forwarded-for": IP }), env),
        ).toThrow();
      }
    },
  );

  it("throws on Vercel without the header", () => {
    expect(() =>
      clientIpKey(withHeaders({}), {
        VERCEL_ENV: "production",
        IP_HASH_SECRET: SECRET,
      }),
    ).toThrow();
  });

  it("never puts the IP or the secret in its error", () => {
    let message = "";
    try {
      clientIpKey(withHeaders({ "x-forwarded-for": IP }), {
        VERCEL_ENV: "production",
      });
    } catch (error) {
      message = String(error);
    }
    expect(message).not.toBe("");
    expect(message).not.toContain(IP);
  });

  it("uses the dev secret without VERCEL_ENV", () => {
    expect(
      clientIpKey(withHeaders({ "x-forwarded-for": IP }), {
        IP_HASH_SECRET: SECRET,
      }),
    ).toBe(hmac(DEV_IP_HASH_SECRET, IP));
    expect(clientIpKey(withHeaders({ "x-forwarded-for": IP }), {})).toBe(
      hmac(DEV_IP_HASH_SECRET, IP),
    );
  });

  it("uses the key `unknown` without VERCEL_ENV and without the header", () => {
    expect(clientIpKey(withHeaders({}), {})).toBe(
      hmac(DEV_IP_HASH_SECRET, "unknown"),
    );
  });

  // `vercel env pull` / `vercel dev` set VERCEL_ENV=development locally: not
  // a deployment, so the dev secret and the `unknown` fallback apply.
  it("treats VERCEL_ENV=development like a local run", () => {
    const env = { VERCEL_ENV: "development" };
    expect(clientIpKey(withHeaders({ "x-forwarded-for": IP }), env)).toBe(
      hmac(DEV_IP_HASH_SECRET, IP),
    );
    expect(clientIpKey(withHeaders({}), env)).toBe(
      hmac(DEV_IP_HASH_SECRET, "unknown"),
    );
  });
});
