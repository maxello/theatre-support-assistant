import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Two projects (SPEC §5.9):
// - unit: `npm test`, no database, runs on every change (Stop hook).
// - db:   `npm run test:db`, *.db.test.ts against the Neon `test` branch, serial.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    // Never OpenAI in tests, whatever the shell holds (US-14c).
    env: { FAQ_BACKEND: "fts" },
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: [
            "src/**/*.test.{ts,tsx}",
            "scripts/**/*.test.ts",
            "evals/**/*.test.ts",
          ],
          exclude: ["**/*.db.test.ts", "e2e/**", "**/node_modules/**"],
        },
      },
      {
        extends: true,
        test: {
          name: "db",
          include: ["**/*.db.test.ts"],
          exclude: ["e2e/**", "**/node_modules/**"],
          fileParallelism: false,
          // Remote Neon on a slow network (phone hotspot): worst measured
          // test on the default timeout was 2233 ms ("delete rules" in
          // schema.db.test.ts); slow network windows were up to 4.7x slower
          // (US-9a notes). hookTimeout keeps its 10 s default.
          testTimeout: 11_000,
          // Test env loader and `theatre_test` guard (SPEC §5.9); the global
          // setup also applies migrations with `prisma migrate deploy`.
          globalSetup: ["src/db/test-global-setup.ts"],
          setupFiles: ["src/db/test-setup.ts"],
        },
      },
    ],
  },
});
