// Chat model selection (SPEC §5.9, Decision log "Model selection"):
// CHAT_MODEL=stub selects the fixed stub for e2e; anything else, or unset,
// selects Anthropic. The stub is refused with VERCEL_ENV=production, here and
// at server start (src/instrumentation.ts). This factory is the real guard:
// a throw in register() fails requests but is not documented to stop the
// server.

import { createAnthropicModel } from "@/agent/model/anthropic";
import { createFixedStubModel } from "@/agent/model/stub";
import type { ChatModel } from "@/agent/model/types";

type Env = Record<string, string | undefined>;

const wantsStub = (env: Env) => env.CHAT_MODEL === "stub";

export function assertChatModelAllowed(env: Env = process.env): void {
  if (wantsStub(env) && env.VERCEL_ENV === "production") {
    throw new Error("The stub chat model is not allowed in production");
  }
}

export function selectChatModel(env: Env = process.env): ChatModel {
  assertChatModelAllowed(env);
  return wantsStub(env) ? createFixedStubModel() : createAnthropicModel(env);
}
