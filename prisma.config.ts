import { defineConfig } from "prisma/config";

// Load DATABASE_URL_UNPOOLED from the local env file (the same file Next.js
// reads). It is the Neon DIRECT URL: `migrate deploy` takes an advisory lock
// that hangs through PgBouncer (P1002). The pooled DATABASE_URL is only for
// the runtime client (src/db/client.ts).
// A missing file is fine: Vercel and CI set variables directly.
// Any other error (e.g. a malformed file) fails loudly.
try {
  process.loadEnvFile(".env");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    // process.env, not env(): env() throws while the config loads, which
    // breaks every command, including ones that never connect (generate,
    // validate, format). Commands that connect (migrate, db) still fail
    // clearly when the URL is missing (Prisma config reference, "Handling
    // optional environment variables").
    url: process.env.DATABASE_URL_UNPOOLED,
  },
});
