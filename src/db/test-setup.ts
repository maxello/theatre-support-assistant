// Vitest setupFiles for the `db` project: every test worker loads and guards
// the test env before any test imports the client (src/db/client.ts).

import { prepareTestDatabaseEnv } from "./test-env";

prepareTestDatabaseEnv();
