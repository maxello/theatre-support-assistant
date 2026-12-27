// `npm run evals` (SPEC §10.2; US-19a): a paid API, run by hand only. Never in
// CI, builds, hooks or schedules. Wires the real parts into main.ts and sets
// the exit code; the order of a run and every message are there. The model is
// always Anthropic: no stub can be selected.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createAnthropicModel } from "@/agent/model/anthropic";
import { getDb } from "@/db/client";
import { readRetrievalChecks } from "@/db/kb/checks";
import { chunkKb, readKbFiles } from "@/db/kb/files";
import { applySeed } from "@/db/seed/apply";
import { planSeed } from "@/db/seed/plan";
import { createAgentTools } from "@/server/agent-tools";
import { selectFaqBackend } from "@/server/faq-backend";
import { reindexKb } from "@/server/kb-reindex";
import { buildCases } from "./cases";
import { runCalibration } from "./calibration";
import { CALIBRATION_SET } from "./calibration-set";
import { confirmRun } from "./confirm";
import { prepareEvalsEnv } from "./env";
import {
  createPrismaEnvironment,
  deleteEvalData,
  loadSeededIds,
} from "./environment";
import { measureSizes } from "./estimate";
import { main, type MainDeps } from "./main";
import { prepareDatabase, runMigrations } from "./prepare";
import { readGit } from "./report";
import { runCases } from "./runner";
import { EVAL_NOW, REPORTS_DIR } from "./settings";

const deps: MainDeps = {
  buildCases: () => buildCases(planSeed(EVAL_NOW), EVAL_NOW),
  loadEnv: () => {
    prepareEvalsEnv();
    return { faqBackend: selectFaqBackend(process.env).backend };
  },
  // getDb() opens no connection before the first query.
  promptSizes: (faqBackend) =>
    measureSizes(
      createAgentTools(getDb(), process.env),
      faqBackend === "hybrid"
        ? [
            ...chunkKb(readKbFiles()).map((chunk) => chunk.indexText),
            ...readRetrievalChecks().checks.map((check) => check.question),
          ]
        : null,
    ),
  confirm: (message) =>
    confirmRun(message, { input: process.stdin, output: process.stdout }),
  prepare: (now) =>
    prepareDatabase(
      {
        migrate: () => runMigrations(process.env),
        clean: () => deleteEvalData(getDb()),
        seed: (seedNow) => applySeed(getDb(), seedNow),
        reindex: (indexNow) => {
          const faq = selectFaqBackend(process.env);
          return reindexKb(
            getDb(),
            chunkKb(readKbFiles()),
            readRetrievalChecks(),
            indexNow,
            { embedder: faq.backend === "hybrid" ? faq.embedder : undefined },
          );
        },
      },
      now,
    ),
  loadIds: () => loadSeededIds(getDb()),
  runCases: (options) =>
    runCases({
      ...options,
      environment: createPrismaEnvironment(getDb(), process.env),
      model: createAnthropicModel(process.env),
    }),
  calibrate: (options) =>
    runCalibration({
      ...options,
      replies: CALIBRATION_SET,
      model: createAnthropicModel(process.env),
    }),
  git: readGit,
  clock: () => new Date(),
  writeReport: async (fileName, content) => {
    mkdirSync(REPORTS_DIR, { recursive: true });
    writeFileSync(path.join(REPORTS_DIR, fileName), content);
  },
  print: (line) => console.log(line),
};

// process.exit also closes the database pool.
void main(process.argv.slice(2), deps).then((code) => process.exit(code));
