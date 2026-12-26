import { describe, expect, it } from "vitest";
import { buildCsp, createNonce } from "./csp";

// SPEC §8.4, Decision log "Security headers": the Content-Security-Policy.

const NONCE = "dGVzdC1ub25jZS0xMjM0NQ==";

// "name source source" per directive, as { name: [sources] }.
function directives(policy: string): Record<string, string[]> {
  return Object.fromEntries(
    policy
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [name, ...sources] = part.split(/\s+/);
        return [name, sources];
      }),
  );
}

const PRODUCTION = {
  "default-src": ["'self'"],
  "script-src": ["'self'", `'nonce-${NONCE}'`],
  "style-src": ["'self'", `'nonce-${NONCE}'`],
  "img-src": ["'self'"],
  "font-src": ["'self'"],
  "connect-src": ["'self'"],
  "object-src": ["'none'"],
  "base-uri": ["'none'"],
  "form-action": ["'self'"],
  "frame-ancestors": ["'none'"],
};

describe("buildCsp", () => {
  it("C1: production allows only the app's own origin and the nonce", () => {
    expect(directives(buildCsp({ nonce: NONCE, development: false }))).toEqual(
      PRODUCTION,
    );
  });

  it("C2: production has nothing unsafe and does not upgrade requests", () => {
    const policy = buildCsp({ nonce: NONCE, development: false });
    expect(policy).toContain("script-src");
    expect(policy).not.toContain("unsafe-");
    expect(policy).not.toContain("upgrade-insecure-requests");
  });

  // A nonce would make browsers ignore 'unsafe-inline', so style-src has none.
  it("C3: development also allows eval and inline styles, nothing else", () => {
    expect(directives(buildCsp({ nonce: NONCE, development: true }))).toEqual({
      ...PRODUCTION,
      "script-src": ["'self'", `'nonce-${NONCE}'`, "'unsafe-eval'"],
      "style-src": ["'self'", "'unsafe-inline'"],
    });
  });
});

describe("createNonce", () => {
  it("C4: 16 random bytes in base64, new on every call", () => {
    const first = createNonce();
    expect(first).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(createNonce()).not.toBe(first);
  });
});
