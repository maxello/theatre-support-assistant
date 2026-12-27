import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertEvalsDatabaseUrls, EvalsEnvError, prepareEvalsEnv } from "./env";

// US-19a AC1, AC13 (SPEC §10.2; Decision log "US-19a plan review"): evals run
// only against `theatre_evals`, with keys only from the evals env file, and
// no message ever holds a value.

const SECRET_USER = "zz_user_7f3a";
const SECRET_PASSWORD = "zz_pass_9c1e";
const SECRET_HOST = "ep-zz-host-4b2d.eu-central-1.aws.neon.tech";
const SECRET_KEY = "sk-ant-zz-5d20";
const SHELL_KEY = "sk-ant-shell-88aa";

const url = (database: string, scheme = "postgresql") =>
  `${scheme}://${SECRET_USER}:${SECRET_PASSWORD}@${SECRET_HOST}/${database}?sslmode=require`;

const validEnv = (): Record<string, string | undefined> => ({
  DATABASE_URL: url("theatre_evals"),
  DATABASE_URL_UNPOOLED: url("theatre_evals"),
});

const VARIABLES = ["DATABASE_URL", "DATABASE_URL_UNPOOLED"] as const;

// The refusal; fails the test when nothing was refused.
function refusal(run: () => void): EvalsEnvError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(EvalsEnvError);
    return error as EvalsEnvError;
  }
  throw new Error("expected a refusal, but the env was accepted");
}

function expectNoSecrets(error: Error, ...values: string[]) {
  for (const secret of [
    SECRET_USER,
    SECRET_PASSWORD,
    SECRET_HOST,
    SECRET_KEY,
    SHELL_KEY,
    ...values,
  ]) {
    expect(error.message).not.toContain(secret);
    expect(String(error.stack)).not.toContain(secret);
  }
}

describe("assertEvalsDatabaseUrls", () => {
  it("accepts both URLs pointing at theatre_evals", () => {
    expect(() => assertEvalsDatabaseUrls(validEnv())).not.toThrow();
  });

  describe.each(VARIABLES)("refuses a bad %s", (variable) => {
    it.each([
      ["missing", undefined],
      ["empty", ""],
      ["malformed", `not a url ${SECRET_PASSWORD}`],
      ["another scheme", url("theatre_evals", "mysql")],
      [
        "no database",
        `postgresql://${SECRET_USER}:${SECRET_PASSWORD}@${SECRET_HOST}`,
      ],
    ])("%s", (_reason, value) => {
      const error = refusal(() =>
        assertEvalsDatabaseUrls({ ...validEnv(), [variable]: value }),
      );
      expect(error.message).toContain(variable);
      expectNoSecrets(error);
    });

    it.each([
      "theatre_test",
      "neondb",
      "theatre_evals_old",
      "theatre_evals/x",
      "Theatre_Evals",
    ])("database %s", (database) => {
      const error = refusal(() =>
        assertEvalsDatabaseUrls({ ...validEnv(), [variable]: url(database) }),
      );
      expect(error.message).toContain(variable);
      expectNoSecrets(error, database);
    });
  });
});

describe("prepareEvalsEnv", () => {
  let dir: string;
  let file: string;
  let saved: NodeJS.ProcessEnv;

  const write = (values: Record<string, string | undefined>) =>
    writeFileSync(
      file,
      Object.entries(values)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
    );
  const validFile = () => ({ ...validEnv(), ANTHROPIC_API_KEY: SECRET_KEY });

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "us19a-env-"));
    file = path.join(dir, "evals-test.txt");
    saved = { ...process.env };
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in saved)) delete process.env[key];
    }
    Object.assign(process.env, saved);
    rmSync(dir, { recursive: true, force: true });
  });

  it("loads the file over the shell", () => {
    process.env.DATABASE_URL = url("neondb");
    process.env.ANTHROPIC_API_KEY = SHELL_KEY;
    write(validFile());

    prepareEvalsEnv(file);

    expect(process.env.DATABASE_URL).toBe(url("theatre_evals"));
    expect(process.env.ANTHROPIC_API_KEY).toBe(SECRET_KEY);
  });

  it("drops the shell's model and retrieval settings the file does not set", () => {
    const names = [
      "ANTHROPIC_BASE_URL",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_CUSTOM_HEADERS",
      "ANTHROPIC_LOG",
      "OPENAI_API_KEY",
      "FAQ_BACKEND",
      "CHAT_MODEL",
    ];
    for (const name of names) process.env[name] = "from-shell";
    write(validFile());

    prepareEvalsEnv(file);

    for (const name of names) expect(process.env[name], name).toBeUndefined();
  });

  it("keeps the file's own retrieval settings", () => {
    write({ ...validFile(), FAQ_BACKEND: "hybrid", OPENAI_API_KEY: "sk-zz" });

    prepareEvalsEnv(file);

    expect(process.env.FAQ_BACKEND).toBe("hybrid");
    expect(process.env.OPENAI_API_KEY).toBe("sk-zz");
  });

  it("refuses a missing file by its name", () => {
    const error = refusal(() => prepareEvalsEnv(path.join(dir, "absent.txt")));
    expect(error.message).toContain("absent.txt");
  });

  it("refuses another database in the file", () => {
    write({ ...validFile(), DATABASE_URL: url("theatre_test") });
    const error = refusal(() => prepareEvalsEnv(file));
    expect(error.message).toContain("DATABASE_URL");
    expectNoSecrets(error);
  });

  it.each([undefined, ""])(
    "refuses a file without the Anthropic key (%j), although the shell has one",
    (key) => {
      process.env.ANTHROPIC_API_KEY = SHELL_KEY;
      write({ ...validFile(), ANTHROPIC_API_KEY: key });
      const error = refusal(() => prepareEvalsEnv(file));
      expect(error.message).toContain("ANTHROPIC_API_KEY");
      expectNoSecrets(error);
    },
  );

  it("refuses the stub model", () => {
    write({ ...validFile(), CHAT_MODEL: "stub" });
    const error = refusal(() => prepareEvalsEnv(file));
    expect(error.message).toContain("CHAT_MODEL");
    expectNoSecrets(error);
  });
});
