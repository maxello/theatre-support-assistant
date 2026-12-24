import { defineConfig, devices } from "@playwright/test";
import { prepareTestDatabaseEnv } from "./src/db/test-env";

const PORT = 3100;

// Load and guard the test env before anything starts, so the web server
// (and every worker) inherits the theatre_test URLs (SPEC §5.9).
prepareTestDatabaseEnv();

// e2e runs against the production build (SPEC §5.9): never `next dev`,
// never an already running server.
export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/global-setup.ts",
  // Tests run in parallel; limits.spec.ts takes Playwright's exclusive lock.
  // On a slow network: `npm run e2e -- --workers=1`.
  fullyParallel: true,
  workers: 4,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: "list",
  // Remote Neon on a slow network (phone hotspot): worst measured expect was
  // 2335 ms (event-cards.spec.ts:84); slow network windows were up to 4.7x
  // slower (US-9a notes). The test timeout keeps its 30 s default.
  expect: { timeout: 11_000 },
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npm run build && npm run start -- -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 300_000,
    // The deterministic stub model (SPEC §5.9, Decision log "Model
    // selection"); merged with process.env, so the test database URLs stay.
    // Every spec runs from one IP, so the per-IP limits are raised through
    // their normal env variables (US-9a, plan D1); the per-visitor, length
    // and budget limits keep their defaults.
    // FAQ_BACKEND: never OpenAI, at build or run time (US-14c).
    env: {
      CHAT_MODEL: "stub",
      FAQ_BACKEND: "fts",
      DEMO_LOGINS_PER_IP: "10000",
      DEMO_MESSAGES_PER_IP: "10000",
    },
  },
});
