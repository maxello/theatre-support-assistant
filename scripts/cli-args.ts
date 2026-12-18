// Command-line flags of `npm run reindex` and `npm run retrieval:compare`
// (US-14b). Strict: an unknown flag, a positional argument or a bad value
// is a CliArgsError. The only embedder a script can select is Ollama; the
// test stub is never selectable (Decision log "US-14a plan details" (3)).

import { parseArgs } from "node:util";

export class CliArgsError extends Error {
  name = "CliArgsError";
}

export interface ReindexArgs {
  // The only embedder a script can select; never the test stub.
  embedder: "ollama" | null;
}

export interface CompareArgs {
  calibrate: boolean;
}

// parseArgs names the bad flag; its message holds nothing but the argv.
function strict<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    throw new CliArgsError(
      error instanceof Error ? error.message : "invalid arguments",
    );
  }
}

export function parseReindexArgs(argv: readonly string[]): ReindexArgs {
  const { values } = strict(() =>
    parseArgs({
      args: [...argv],
      options: { embedder: { type: "string" } },
      strict: true,
      allowPositionals: false,
    }),
  );
  if (values.embedder === undefined) return { embedder: null };
  if (values.embedder !== "ollama") {
    throw new CliArgsError('--embedder accepts only "ollama"');
  }
  return { embedder: "ollama" };
}

export function parseCompareArgs(argv: readonly string[]): CompareArgs {
  const { values } = strict(() =>
    parseArgs({
      args: [...argv],
      options: { calibrate: { type: "boolean" } },
      strict: true,
      allowPositionals: false,
    }),
  );
  return { calibrate: values.calibrate === true };
}
