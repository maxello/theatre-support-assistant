import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareTestDatabaseEnv } from "./test-env";
import { loadTestKnowledgeBase } from "./test-global-setup";

// US-14c AC7 (plan W1-W4): every test process runs with FAQ_BACKEND=fts,
// whatever the shell or the test env file holds, so no test calls OpenAI.

vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));

const TEST_URL = "postgresql://u:p@localhost/theatre_test";
const VARIABLES = ["FAQ_BACKEND", "DATABASE_URL", "DATABASE_URL_UNPOOLED"];

describe("FAQ_BACKEND in test processes", () => {
  it("W1: the unit worker runs with fts", () => {
    expect(process.env.FAQ_BACKEND).toBe("fts");
  });

  describe("W2: prepareTestDatabaseEnv", () => {
    let dir: string;
    let saved: [string, string | undefined][];

    beforeEach(() => {
      dir = mkdtempSync(path.join(tmpdir(), "us14c-test-env-"));
      saved = VARIABLES.map((name) => [name, process.env[name]]);
    });

    afterEach(() => {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      rmSync(dir, { recursive: true, force: true });
    });

    it.each([
      ["the shell", ""],
      ["the shell and the file", "FAQ_BACKEND=hybrid\n"],
    ])("forces fts over hybrid in %s", (_label, line) => {
      const file = path.join(dir, "test-values");
      writeFileSync(
        file,
        `DATABASE_URL=${TEST_URL}\nDATABASE_URL_UNPOOLED=${TEST_URL}\n${line}`,
      );
      process.env.FAQ_BACKEND = "hybrid";

      prepareTestDatabaseEnv(file);

      expect(process.env.FAQ_BACKEND).toBe("fts");
    });
  });

  it("W3: the global setups' reindex runs with fts", () => {
    loadTestKnowledgeBase({
      ...process.env,
      DATABASE_URL: TEST_URL,
      DATABASE_URL_UNPOOLED: TEST_URL,
      FAQ_BACKEND: "hybrid",
    });

    expect(execFileSync).toHaveBeenCalledTimes(1);
    const options = vi.mocked(execFileSync).mock.calls[0][2];
    expect(options?.env?.FAQ_BACKEND).toBe("fts");
  });

  it("W4: the e2e server builds and starts with fts", async () => {
    vi.resetModules();
    vi.doMock("./test-env", () => ({ prepareTestDatabaseEnv: vi.fn() }));
    try {
      const { default: config } = await import("../../playwright.config");
      expect(config.webServer).toMatchObject({ env: { FAQ_BACKEND: "fts" } });
    } finally {
      vi.doUnmock("./test-env");
    }
  });
});
