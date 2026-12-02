// The single Prisma client module (SPEC §5.8): nothing else constructs a
// PrismaClient. Runtime queries go through the Neon serverless driver on the
// POOLED URL (DATABASE_URL); the Prisma CLI uses the direct URL from
// prisma.config.ts. Node 26 has a global WebSocket, which the driver uses, so
// no `ws` package is needed.

import { PrismaNeon } from "@prisma/adapter-neon";
import { z } from "zod";
import { PrismaClient } from "@/generated/prisma/client";

const DatabaseUrl = z.url({ protocol: /^postgres(ql)?$/ });

const cache = globalThis as unknown as { __prisma?: PrismaClient };

function createClient(): PrismaClient {
  const parsed = DatabaseUrl.safeParse(process.env.DATABASE_URL);
  // Never include the value: it carries the password.
  if (!parsed.success) {
    throw new Error("DATABASE_URL is missing or not a postgres URL");
  }
  const adapter = new PrismaNeon({ connectionString: parsed.data });
  return new PrismaClient({ adapter });
}

let client: PrismaClient | undefined;

// Lazy, so importing this module (e.g. during `next build`) needs no
// database variables. One client per process; outside production it is also
// kept on globalThis, so Next.js dev reloads reuse it instead of opening new
// pools.
export function getDb(): PrismaClient {
  client ??= cache.__prisma ?? createClient();
  if (process.env.NODE_ENV !== "production") cache.__prisma = client;
  return client;
}
