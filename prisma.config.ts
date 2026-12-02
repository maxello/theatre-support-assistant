import { defineConfig, env } from "prisma/config";

// Load DATABASE_URL from the local env file (the same file Next.js reads).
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
    url: env("DATABASE_URL"),
  },
});
