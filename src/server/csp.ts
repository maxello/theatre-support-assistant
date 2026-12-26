// The Content-Security-Policy of every HTML page (SPEC §8.4, Decision log
// "Security headers"), set by src/proxy.ts. Scripts and styles run only from
// the app's own origin or with the request's nonce. No 'strict-dynamic': it
// would make browsers ignore 'self' and let trusted scripts load any origin.

export interface CspOptions {
  nonce: string;
  // `next dev` needs eval (React's debugging) and inline styles; a
  // production build never gets them.
  development: boolean;
}

export function buildCsp({ nonce, development }: CspOptions): string {
  const own = `'self' 'nonce-${nonce}'`;
  return [
    "default-src 'self'",
    `script-src ${own}${development ? " 'unsafe-eval'" : ""}`,
    // No nonce in development: with one, browsers ignore 'unsafe-inline'.
    `style-src ${development ? "'self' 'unsafe-inline'" : own}`,
    "img-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

// 128 random bits, new for every request.
export function createNonce(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString(
    "base64",
  );
}
