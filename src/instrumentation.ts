// Server start check (SPEC §5.9, Decision log "Model selection"): the stub
// model is refused in production. Next.js runs register() once per server
// instance before it handles requests; a throw makes every request fail
// (next@16.4.6 caches the rejected registration). The guard in the model
// factory (src/server/chat-model.ts) stays the real one.

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "edge") return;
  const { assertChatModelAllowed } = await import("@/server/chat-model");
  assertChatModelAllowed(process.env);
}
