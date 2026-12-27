// The confirmation before anything is spent (US-19a).

import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

export class NoTerminalError extends Error {
  name = "NoTerminalError";
}

export type TerminalInput = Readable & { isTTY?: boolean };
export type TerminalOutput = Writable & { isTTY?: boolean };

// True only for the word "yes". Without a terminal: NoTerminalError.
export async function confirmRun(
  message: string,
  { input, output }: { input: TerminalInput; output: TerminalOutput },
): Promise<boolean> {
  if (!input.isTTY || !output.isTTY) {
    throw new NoTerminalError(
      "Evals cost money and need a confirmation: run them in a terminal.",
    );
  }
  const lines = createInterface({ input, output, terminal: false });
  try {
    return await new Promise<boolean>((resolve) => {
      lines.once("close", () => resolve(false));
      lines.question(`${message} `, (answer) =>
        resolve(answer.trim() === "yes"),
      );
    });
  } finally {
    lines.close();
  }
}
