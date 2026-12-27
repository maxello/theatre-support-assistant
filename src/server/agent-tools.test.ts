import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createAgentTools } from "./agent-tools";
import { FaqBackendConfigError } from "./faq-backend";

// US-19a AC3: one tool list for the chat route and the evals.

const KEY = "sk-test-zz-9f31";
const HYBRID = { FAQ_BACKEND: "hybrid", OPENAI_API_KEY: KEY };

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function search(
  env: Record<string, string | undefined>,
  embeddings: () => Promise<Response>,
  onFaqFallback: () => void,
) {
  vi.stubGlobal("fetch", vi.fn(embeddings));
  const db = { $queryRaw: vi.fn(async () => []) } as unknown as PrismaClient;
  return createAgentTools(db, env, { onFaqFallback })
    .find((tool) => tool.name === "search_faq")!
    .run(
      { query: "cloakroom" },
      {
        userId: "user",
        now: new Date("2027-03-26T10:00:00Z"),
        signal: new AbortController().signal,
      },
    );
}
const embedded = async () =>
  Response.json({
    data: [{ index: 0, embedding: new Array(3072).fill(0.01) }],
  });
const down = async () => new Response(null, { status: 500 });

describe("createAgentTools", () => {
  it("has the agent's eight tools", () => {
    const names = createAgentTools({} as PrismaClient, {}).map((t) => t.name);
    expect(names.sort()).toEqual([
      "create_support_ticket",
      "get_availability",
      "get_my_support_tickets",
      "get_my_tickets",
      "get_seat_info",
      "handoff_to_human",
      "search_events",
      "search_faq",
    ]);
  });

  it("passes a FAQ backend configuration error through", () => {
    expect(() =>
      createAgentTools({} as PrismaClient, { FAQ_BACKEND: "hybrid" }),
    ).toThrow(FaqBackendConfigError);
  });

  it("reports a hybrid search that falls back to FTS", async () => {
    const onFaqFallback = vi.fn();
    expect(await search(HYBRID, down, onFaqFallback)).toEqual({ results: [] });
    expect(onFaqFallback).toHaveBeenCalledTimes(1);
  });

  it("reports nothing when hybrid works or FTS is the backend", async () => {
    const onFaqFallback = vi.fn();
    expect(await search(HYBRID, embedded, onFaqFallback)).toEqual({
      results: [],
    });
    expect(await search({}, down, onFaqFallback)).toEqual({ results: [] });
    expect(onFaqFallback).not.toHaveBeenCalled();
  });
});
