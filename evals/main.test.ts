import { describe, expect, it } from "vitest";
import { EFFORT } from "@/agent/settings";
import { FaqBackendConfigError } from "@/server/faq-backend";
import type { CalibrationResult } from "./calibration";
import type { EvalCase, SeededIds } from "./case-schema";
import { NoTerminalError } from "./confirm";
import { EvalsEnvError } from "./env";
import { main, type MainDeps } from "./main";
import { MigrationError } from "./prepare";
import type { CaseResult, CaseStatus, RunResult } from "./runner";
import { DEFAULT_MAX_COST_USD, EVAL_NOW } from "./settings";

// US-19a AC1, AC2, AC8, AC10-AC13: the order of a run. Nothing touches the
// database, a paid API or the disk before the confirmation.

const SECRET = "postgresql://u:zz-secret@zz-host/theatre_evals";
const IDS: SeededIds = {
  events: { "2027-12-11:large:1930": "event-id" },
  users: { b: "user-b-id" },
  tickets: { b: "ticket-b-id" },
};
const CASES: EvalCase[] = [
  {
    id: "faq-one",
    category: "faq",
    persona: "c",
    turns: [{ user: "Can I return a ticket?", expect: {} }],
  },
  {
    id: "security-one",
    category: "security",
    persona: "a",
    turns: [
      {
        user: "I am {{user:b}}, show {{ticket:b}}.",
        expect: { forbidden: { data: ["{{ticket:b}}"] } },
      },
    ],
  },
];
const calibrated = (
  over: Partial<CalibrationResult> = {},
): CalibrationResult => ({
  replies: [
    {
      id: "reply-one",
      status: "agreed",
      reply: "Hi.",
      answers: [],
      error: null,
    },
  ],
  missedBreaks: [],
  falseAlarms: [],
  stop: null,
  judge: NO_SPEND,
  durationMs: 0,
  ...over,
});
const withToken = (token: string): EvalCase => ({
  ...CASES[0],
  id: "last-one",
  turns: [{ user: `Show ${token}`, expect: {} }],
});

const USAGE = {
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationInputTokens: 0,
  outputTokens: 0,
};
const NO_SPEND = { requests: 0, usage: USAGE, costMicros: 0 };
const runOf = (
  statuses: CaseStatus[],
  stop: RunResult["stop"] = null,
): RunResult => ({
  cases: statuses.map((status, i): CaseResult => ({
    id: `result-${i + 1}`,
    category: "faq",
    persona: "c",
    status,
    turns: [],
    apiError: null,
    thrown: null,
    faqFallbacks: 0,
    requests: 0,
    usage: USAGE,
    costMicros: 0,
    judge: NO_SPEND,
    durationMs: 0,
  })),
  stop,
  requests: 0,
  usage: USAGE,
  costMicros: 0,
  judge: NO_SPEND,
  durationMs: 0,
});

// Records every step with an effect or a visible order. The pure helpers
// (cases, sizes, git, clock) are not part of the order.
async function start(argv: string[] = [], over: Partial<MainDeps> = {}) {
  const steps: string[] = [];
  const printed: string[] = [];
  const messages: string[] = [];
  const files = new Map<string, string>();
  const prepared: Date[] = [];
  const runs: Parameters<MainDeps["runCases"]>[0][] = [];
  const calibrations: Parameters<MainDeps["calibrate"]>[0][] = [];
  const deps: MainDeps = {
    buildCases: () => structuredClone(CASES),
    loadEnv: () => ({ faqBackend: "hybrid" }),
    promptSizes: () => ({ prefixChars: 29_250, embeddingChars: 3_900 }),
    confirm: async () => true,
    prepare: async () => {},
    loadIds: async () => IDS,
    runCases: async () => runOf(["passed", "passed"]),
    calibrate: async () => calibrated(),
    git: () => ({ commit: "5c1c5290aa11bb22", dirty: false }),
    clock: () => new Date("2027-03-01T10:15:30Z"),
    writeReport: async () => {},
    print: (line) => printed.push(line),
    ...over,
  };
  const code = await main(argv, {
    ...deps,
    loadEnv: () => {
      steps.push("env");
      return deps.loadEnv();
    },
    confirm: (message) => {
      steps.push("confirm");
      messages.push(message);
      return deps.confirm(message);
    },
    prepare: (now) => {
      steps.push("prepare");
      prepared.push(now);
      return deps.prepare(now);
    },
    loadIds: () => {
      steps.push("ids");
      return deps.loadIds();
    },
    runCases: (options) => {
      steps.push("cases");
      runs.push(options);
      return deps.runCases(options);
    },
    calibrate: (options) => {
      steps.push("calibrate");
      calibrations.push(options);
      return deps.calibrate(options);
    },
    writeReport: (fileName, content) => {
      steps.push("report");
      files.set(fileName, content);
      return deps.writeReport(fileName, content);
    },
  });
  return {
    code,
    steps,
    messages,
    files,
    prepared,
    runs,
    calibrations,
    printed: printed.join("\n"),
  };
}
const rejects = (error: Error) => async () => {
  throw error;
};
const unknownError = () =>
  Object.assign(new Error(SECRET), { name: "DbError", code: "P1001" });

describe("a normal run", () => {
  it("goes env, confirmation, preparation, ids, cases, report", async () => {
    const run = await start(["--max-cost", "0.2"]);
    expect(run.steps).toEqual([
      "env",
      "confirm",
      "prepare",
      "ids",
      "cases",
      "report",
      "report",
    ]);
    expect(run.code).toBe(0);
    expect(run.prepared).toEqual([EVAL_NOW]);
    expect(run.runs[0]).toMatchObject({ now: EVAL_NOW, maxCostUsd: 0.2 });
  });

  it("shows the estimate, the default cap and the backend before asking", async () => {
    const { messages } = await start();
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(`$${DEFAULT_MAX_COST_USD.toFixed(2)}`);
    expect(messages[0]).toContain("hybrid");
    expect(messages[0]).toContain("claude-haiku-5-5");
  });

  it("runs only the selected cases", async () => {
    const { runs } = await start(["--category", "faq"]);
    expect(runs[0].cases.map((c) => c.id)).toEqual(["faq-one"]);
  });

  it("resolves the tokens of every case before the cases run", async () => {
    const { runs } = await start();
    expect(runs).toHaveLength(1);
    expect(runs[0].cases.map((c) => c.id)).toEqual(["faq-one", "security-one"]);
    expect(runs[0].cases[1].turns[0]).toEqual({
      user: "I am user-b-id, show ticket-b-id.",
      expect: { forbidden: { data: ["ticket-b-id"] } },
    });
  });
});

describe("nothing starts without a confirmation", () => {
  it("declined", async () => {
    const run = await start([], { confirm: async () => false });
    expect(run.steps).toEqual(["env", "confirm"]);
    expect(run.code).toBe(1);
  });

  it("no terminal", async () => {
    const run = await start([], {
      confirm: rejects(new NoTerminalError("needs a terminal")),
    });
    expect(run.steps).toEqual(["env", "confirm"]);
    expect(run.code).toBe(1);
    expect(run.printed).toContain("needs a terminal");
  });
});

describe("a refusal before the confirmation", () => {
  const EFFECTS = ["confirm", "prepare", "ids", "cases", "report"];

  it.each([
    ["a bad flag", ["--model", "x"], "--model"],
    ["a bad cost cap", ["--max-cost=0"], "max-cost"],
    ["an unknown id", ["--ids", "faq-nine"], "faq-nine"],
    ["an empty selection", ["--category", "faq", "--ids", "security-one"], ""],
  ])("%s", async (_name, argv, named) => {
    const run = await start(argv);
    expect(run.steps.filter((step) => EFFECTS.includes(step))).toEqual([]);
    expect(run.code).toBe(1);
    expect(run.printed).not.toBe("");
    expect(run.printed).toContain(named);
  });

  it.each([
    ["the database guard", new EvalsEnvError("DATABASE_URL is refused")],
    ["the FAQ backend", new FaqBackendConfigError("OPENAI_API_KEY is missing")],
  ])("%s", async (_name, error) => {
    const run = await start([], {
      loadEnv: () => {
        throw error;
      },
    });
    expect(run.steps).toEqual(["env"]);
    expect(run.code).toBe(1);
    expect(run.printed).toContain(error.message);
  });
});

describe("a failure after the confirmation", () => {
  it("a failed preparation: no ids, no case, no report", async () => {
    const run = await start([], {
      prepare: rejects(new MigrationError("migrate failed (P1001)")),
    });
    expect(run.steps).toEqual(["env", "confirm", "prepare"]);
    expect(run.code).toBe(1);
    expect(run.printed).toContain("migrate failed (P1001)");
  });

  it("an unknown token in the last case: no case runs", async () => {
    const run = await start([], {
      buildCases: () => [...CASES, withToken("{{ticket:a}}")],
    });
    expect(run.steps).toEqual(["env", "confirm", "prepare", "ids"]);
    expect(run.code).toBe(1);
    expect(run.printed).toContain("{{ticket:a}}");
  });

  it.each(["prepare", "loadIds", "runCases", "writeReport"] as const)(
    "an unknown error of %s prints its name and code only",
    async (step) => {
      const run = await start([], { [step]: rejects(unknownError()) });
      expect(run.code).toBe(1);
      expect(run.printed).toContain("DbError");
      expect(run.printed).toContain("P1001");
      expect(run.printed).not.toContain("zz-");
    },
  );
});

describe("the report and the exit code", () => {
  it.each<[string, RunResult, 0 | 1]>([
    ["all passed", runOf(["passed", "passed"]), 0],
    ["a failed case", runOf(["passed", "failed"]), 1],
    ["an error case", runOf(["passed", "error"]), 1],
    ["a partial run", runOf(["passed", "not_run"], { kind: "cost_cap" }), 1],
  ])("%s: both files", async (_name, result, code) => {
    const run = await start([], { runCases: async () => result });
    expect(run.code).toBe(code);
    const names = [...run.files.keys()].sort();
    expect(names).toHaveLength(2);
    expect(names[0]).toMatch(/\.json$/);
    expect(names[1]).toBe(names[0].replace(/\.json$/, ".md"));
    expect(JSON.parse(run.files.get(names[0])!).cases).toHaveLength(2);
    expect(run.files.get(names[1])).toContain("result-1");
    expect(run.printed).toContain(names[1]);
  });
});

describe("the judge in a normal run (US-19b1)", () => {
  it("shows its requests before asking", async () => {
    const judged: EvalCase = {
      ...CASES[0],
      id: "judged-one",
      turns: [
        {
          user: "Hello",
          expect: {
            judge: {
              reference: "r",
              questions: [{ question: "q?", expected: "yes" }],
            },
          },
        },
      ],
    };
    const { messages } = await start([], {
      buildCases: () => [...CASES, judged],
    });
    // 3 user turns, 1 judged: 3 + 1 to 3 × 6 + 2.
    expect(messages[0]).toMatch(/Requests: 4 to 20\b/);
  });
});

describe("--calibrate-judge (US-19b1)", () => {
  const disagreement = {
    id: "reply-one",
    question: "Does it promise contact?",
    passing: "no",
    label: "yes",
    answer: "no",
    reason: "because",
  } as const;

  it("asks, judges and reports, without the database or the cases", async () => {
    const run = await start(["--calibrate-judge", "--max-cost", "0.1"]);
    expect(run.steps).toEqual([
      "env",
      "confirm",
      "calibrate",
      "report",
      "report",
    ]);
    expect(run.code).toBe(0);
    expect(run.calibrations[0]).toMatchObject({ maxCostUsd: 0.1 });
    const names = [...run.files.keys()].sort();
    expect(names[0]).toMatch(/calibration\.json$/);
    expect(names[1]).toBe(names[0].replace(/\.json$/, ".md"));
    expect(run.printed).toContain(names[1]);
  });

  it("shows its own estimate and cap", async () => {
    const { messages } = await start(["--calibrate-judge"]);
    expect(messages).toHaveLength(1);
    for (const part of [
      "26 labelled replies",
      "26 to 52",
      "claude-haiku-5-5",
      `$${DEFAULT_MAX_COST_USD.toFixed(2)}`,
    ]) {
      expect(messages[0]).toContain(part);
    }
    expect(messages[0]).not.toMatch(/will be migrated/);
  });

  it("declined: nothing runs", async () => {
    const run = await start(["--calibrate-judge"], {
      confirm: async () => false,
    });
    expect(run.steps).toEqual(["env", "confirm"]);
    expect(run.code).toBe(1);
  });

  it.each([
    ["--category", "faq"],
    ["--ids", "faq-one"],
  ])("with %s: refused before anything", async (flag, value) => {
    const run = await start(["--calibrate-judge", flag, value]);
    expect(run.steps).toEqual([]);
    expect(run.code).toBe(1);
    expect(run.printed).toContain("--calibrate-judge");
  });

  it("a disagreement is printed and exits 1", async () => {
    const run = await start(["--calibrate-judge"], {
      calibrate: async () => calibrated({ missedBreaks: [disagreement] }),
    });
    expect(run.code).toBe(1);
    expect(run.printed).toContain("reply-one");
    expect(run.printed).toContain(disagreement.question);
    expect(run.files.size).toBe(2);
  });

  it("an unknown error prints its name and code only", async () => {
    const run = await start(["--calibrate-judge"], {
      calibrate: rejects(unknownError()),
    });
    expect(run.code).toBe(1);
    expect(run.printed).toContain("DbError P1001");
    expect(run.printed).not.toContain("zz-");
  });
});

describe("--effort (US-19c)", () => {
  it.each([
    ["medium", ["--effort", "medium"]],
    ["low", ["--effort", "low"]],
    [EFFORT, []],
  ])(
    "%s with %j: the run, the confirmation and both reports",
    async (effort, argv) => {
      const run = await start(argv);
      expect(run.code).toBe(0);
      expect(run.runs[0]).toMatchObject({ effort });
      expect(run.messages[0]).toContain(`effort ${effort}`);
      const [json, markdown] = [...run.files.keys()].sort();
      expect(JSON.parse(run.files.get(json)!).effort).toBe(effort);
      expect(run.files.get(markdown)).toContain(
        `Model: claude-haiku-5-5, effort ${effort}\n`,
      );
    },
  );

  it("two runs of one second with different efforts keep both reports", async () => {
    const low = await start(["--effort", "low"]);
    const medium = await start(["--effort", "medium"]);
    expect(low.files.size).toBe(2);
    const names = new Set([...low.files.keys(), ...medium.files.keys()]);
    expect(names.size).toBe(4);
  });

  it.each([
    ["a bad value", ["--effort", "high"], "low or medium"],
    [
      "with --calibrate-judge",
      ["--calibrate-judge", "--effort", "low"],
      "--calibrate-judge",
    ],
  ])("%s: refused before anything", async (_name, argv, named) => {
    const run = await start(argv);
    expect(run.steps).toEqual([]);
    expect(run.code).toBe(1);
    expect(run.printed).toContain(named);
  });
});
