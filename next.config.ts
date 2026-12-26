import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // On every response, API routes and static files included (SPEC §8.4,
  // Decision log "Security headers"). The CSP needs a nonce per request, so
  // it is set in src/proxy.ts.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default nextConfig;
