import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { confirmRun, NoTerminalError } from "./confirm";

// US-19a AC8: nothing is spent without a typed "yes" in a terminal.

function terminal({ input: inTty = true, output: outTty = true } = {}) {
  const input = Object.assign(new PassThrough(), { isTTY: inTty });
  const output = Object.assign(new PassThrough(), { isTTY: outTty });
  let printed = "";
  output.on("data", (chunk: Buffer) => (printed += chunk.toString()));
  return { input, output, printed: () => printed };
}

async function answer(line: string) {
  const io = terminal();
  const result = confirmRun("About $0.02. Type yes to start:", io);
  io.input.write(`${line}\n`);
  return { confirmed: await result, printed: io.printed() };
}

describe("confirmRun", () => {
  it("shows the message and accepts yes", async () => {
    const { confirmed, printed } = await answer("yes");
    expect(confirmed).toBe(true);
    expect(printed).toContain("About $0.02. Type yes to start:");
  });

  it.each(["y", "", "no", "yes please", "yess"])(
    "declines %j",
    async (line) => {
      expect((await answer(line)).confirmed).toBe(false);
    },
  );

  it("declines when the input closes without an answer", async () => {
    const io = terminal();
    const result = confirmRun("Start?", io);
    io.input.end();
    expect(await result).toBe(false);
  });

  it.each([
    ["input", { input: false }],
    ["output", { output: false }],
  ])("refuses to ask when the %s is no terminal", async (_name, options) => {
    const io = terminal(options);
    io.input.write("yes\n");
    await expect(confirmRun("Start?", io)).rejects.toThrow(NoTerminalError);
  });
});
