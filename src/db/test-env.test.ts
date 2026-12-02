import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertTestDatabaseUrls, loadTestEnv } from "./test-env";

const SECRET_USER = "zz_user_7f3a";
const SECRET_PASSWORD = "zz_pass_9c1e";
const SECRET_HOST = "ep-zz-host-4b2d.eu-central-1.aws.neon.tech";

const url = (database: string, host = SECRET_HOST, scheme = "postgresql") =>
  `${scheme}://${SECRET_USER}:${SECRET_PASSWORD}@${host}/${database}?sslmode=require`;

const validEnv = () => ({
  DATABASE_URL: url(
    "theatre_test",
    `${SECRET_HOST.replace("ep-zz", "ep-zz-pooler")}`,
  ),
  DATABASE_URL_UNPOOLED: url("theatre_test"),
});

const VARIABLES = ["DATABASE_URL", "DATABASE_URL_UNPOOLED"] as const;

// Returns the guard's error; fails the test if the guard accepted the env.
function guardError(env: Record<string, string | undefined>): Error {
  try {
    assertTestDatabaseUrls(env);
  } catch (error) {
    if (error instanceof Error && error.message !== "not implemented") {
      return error;
    }
    throw error;
  }
  throw new Error("expected the guard to refuse this env, but it accepted it");
}

function expectNoSecrets(error: Error, ...values: string[]) {
  for (const secret of [SECRET_USER, SECRET_PASSWORD, SECRET_HOST, ...values]) {
    expect(error.message).not.toContain(secret);
    expect(String(error.stack)).not.toContain(secret);
  }
}

describe("assertTestDatabaseUrls (US-3a, SPEC §5.9 test database guard)", () => {
  it("accepts both URLs pointing at database theatre_test", () => {
    expect(() => assertTestDatabaseUrls(validEnv())).not.toThrow();
  });

  it("accepts the postgres:// scheme as well", () => {
    const env = {
      DATABASE_URL: url("theatre_test", SECRET_HOST, "postgres"),
      DATABASE_URL_UNPOOLED: url("theatre_test", SECRET_HOST, "postgres"),
    };
    expect(() => assertTestDatabaseUrls(env)).not.toThrow();
  });

  for (const variable of VARIABLES) {
    describe(`refuses a bad ${variable}`, () => {
      it("with another database name", () => {
        const bad = url("neondb");
        const error = guardError({ ...validEnv(), [variable]: bad });
        expect(error.message).toContain(variable);
        expectNoSecrets(error, bad, "neondb");
      });

      it("when missing", () => {
        const error = guardError({ ...validEnv(), [variable]: undefined });
        expect(error.message).toContain(variable);
        expectNoSecrets(error);
      });

      it("when empty", () => {
        const error = guardError({ ...validEnv(), [variable]: "" });
        expect(error.message).toContain(variable);
        expectNoSecrets(error);
      });

      it("when malformed", () => {
        const bad = `not a url ${SECRET_PASSWORD}`;
        const error = guardError({ ...validEnv(), [variable]: bad });
        expect(error.message).toContain(variable);
        expectNoSecrets(error, bad);
      });

      it("with a non-postgres scheme", () => {
        const bad = url("theatre_test", SECRET_HOST, "mysql");
        const error = guardError({ ...validEnv(), [variable]: bad });
        expect(error.message).toContain(variable);
        expectNoSecrets(error, bad);
      });

      it("with no database in the path", () => {
        const bad = `postgresql://${SECRET_USER}:${SECRET_PASSWORD}@${SECRET_HOST}?sslmode=require`;
        const error = guardError({ ...validEnv(), [variable]: bad });
        expect(error.message).toContain(variable);
        expectNoSecrets(error, bad);
      });

      for (const nearMiss of [
        "theatre_test_old",
        "theatre_test/x",
        "Theatre_Test",
      ]) {
        it(`with a near-miss database name (${nearMiss})`, () => {
          const bad = url(nearMiss);
          const error = guardError({ ...validEnv(), [variable]: bad });
          expect(error.message).toContain(variable);
          expectNoSecrets(error, bad, nearMiss);
        });
      }
    });
  }
});

describe("loadTestEnv (US-3a, SPEC §5.9 test env loader)", () => {
  const KEY = "US3A_LOADER_TEST_VALUE";
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "us3a-test-env-"));
  });

  afterEach(() => {
    delete process.env[KEY];
    rmSync(dir, { recursive: true, force: true });
  });

  it("loads the file and its values override the shell", () => {
    const file = path.join(dir, "test.env");
    writeFileSync(file, `${KEY}=from-file\n`);
    process.env[KEY] = "from-shell";

    loadTestEnv(file);

    expect(process.env[KEY]).toBe("from-file");
  });

  it("refuses to run when the file is missing, without printing values", () => {
    const file = path.join(dir, "missing.env");
    process.env[KEY] = "from-shell";

    let error: unknown;
    try {
      loadTestEnv(file);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toBe("not implemented");
    expect((error as Error).message).toContain("missing.env");
    expect((error as Error).message).not.toContain("from-shell");
    expect(process.env[KEY]).toBe("from-shell");
  });
});
