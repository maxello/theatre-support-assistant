// Client IP key (SPEC §4, §8.3; Decision log "IP hashing", "US-9a plan
// review"; plan D5, D6). The IP comes from `x-forwarded-for`, which Vercel
// overwrites to prevent spoofing (Vercel docs, "Request headers"); the first
// entry is taken. Only HMAC-SHA256 with IP_HASH_SECRET is ever kept.
// - On a Vercel deployment (VERCEL_ENV production or preview) a missing
//   secret or header throws: the route answers a generic 500, never skips
//   the limit.
// - Elsewhere (local, tests, e2e, and VERCEL_ENV=development from `vercel env
//   pull` / `vercel dev`) a fixed dev secret is used, and a missing header
//   is the key `unknown`.
// Errors never contain the IP or the secret.

import { createHmac } from "node:crypto";

export const DEV_IP_HASH_SECRET = "theatre-demo-dev-ip-hash-secret";

class IpKeyError extends Error {
  name = "IpKeyError";
}

export function clientIpKey(
  request: { headers: Headers },
  env: Record<string, string | undefined> = process.env,
): string {
  const onVercel =
    env.VERCEL_ENV === "production" || env.VERCEL_ENV === "preview";
  const secret = onVercel ? env.IP_HASH_SECRET : DEV_IP_HASH_SECRET;
  if (!secret) throw new IpKeyError("IP_HASH_SECRET is missing");

  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (!ip && onVercel) throw new IpKeyError("The client IP header is missing");

  return createHmac("sha256", secret)
    .update(ip || "unknown")
    .digest("hex");
}
