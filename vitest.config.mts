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
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.ts"],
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
          // Test env loader and `theatre_test` guard (SPEC §5.9); the global
          // setup also applies migrations with `prisma migrate deploy`.
          globalSetup: ["src/db/test-global-setup.ts"],
          setupFiles: ["src/db/test-setup.ts"],
        },
      },
    ],
  },
});
