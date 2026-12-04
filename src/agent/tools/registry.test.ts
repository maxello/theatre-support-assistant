import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineTool, toToolDefinitions, type AnyAgentTool } from "./registry";

// US-5a AC6, SPEC §6.2: tool definitions are strict, deterministic in order,
// and their JSON schemas use only what strict tool use supports (numeric and
// string-length constraints stay in Zod).

const zeta = defineTool({
  name: "zeta_tool",
  description: "Zeta.",
  input: z.object({ count: z.number().int().min(1).max(10) }).strict(),
  output: z.object({ ok: z.boolean() }),
  run: async () => ({ ok: true }),
});

const alpha = defineTool({
  name: "alpha_tool",
  description: "Alpha.",
  input: z
    .object({
      query: z.string().min(2).max(200),
      filter: z.object({ hall: z.enum(["small", "large"]) }).strict(),
    })
    .strict(),
  output: z.object({ ok: z.boolean() }),
  run: async () => ({ ok: true }),
});

const UNSUPPORTED = [
  "$schema",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
];

function collectKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys);
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      keys.add(key);
      collectKeys(child, keys);
    }
  }
  return keys;
}

describe("toToolDefinitions", () => {
  it("orders tools by name, whatever the registration order", () => {
    const names = (list: AnyAgentTool[]) =>
      toToolDefinitions(list).map((tool) => tool.name);
    expect(names([zeta, alpha])).toEqual(["alpha_tool", "zeta_tool"]);
    expect(names([alpha, zeta])).toEqual(["alpha_tool", "zeta_tool"]);
  });

  it("is byte-identical across calls (cache prefix)", () => {
    expect(JSON.stringify(toToolDefinitions([zeta, alpha]))).toBe(
      JSON.stringify(toToolDefinitions([alpha, zeta])),
    );
  });

  it("marks every tool strict and keeps its description", () => {
    expect(toToolDefinitions([alpha, zeta])).toHaveLength(2);
    for (const tool of toToolDefinitions([alpha, zeta])) {
      expect(tool.strict).toBe(true);
      expect(tool.description).toBe(
        tool.name === "alpha_tool" ? "Alpha." : "Zeta.",
      );
    }
  });

  it("emits closed objects with every property required", () => {
    expect(toToolDefinitions([alpha])).toHaveLength(1);
    const [alphaDef] = toToolDefinitions([alpha]);
    const schema = alphaDef.input_schema as Record<string, unknown>;
    expect(schema.type).toBe("object");
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(["query", "filter"]);
    const filter = (
      schema.properties as Record<string, Record<string, unknown>>
    ).filter;
    expect(filter.additionalProperties).toBe(false);
    expect(filter.required).toEqual(["hall"]);
    expect(filter.properties).toEqual({
      hall: { type: "string", enum: ["small", "large"] },
    });
  });

  it("drops keywords strict tool use does not support", () => {
    const keys = collectKeys(toToolDefinitions([alpha, zeta]));
    for (const keyword of UNSUPPORTED) expect(keys.has(keyword)).toBe(false);
    expect(toToolDefinitions([alpha, zeta])).toHaveLength(2);
    const [, zetaDef] = toToolDefinitions([alpha, zeta]);
    expect(zetaDef.input_schema.properties).toEqual({
      count: { type: "integer" },
    });
  });

  it("rejects two tools with the same name", () => {
    expect(() =>
      toToolDefinitions([alpha, { ...zeta, name: "alpha_tool" }]),
    ).toThrow();
  });
});
