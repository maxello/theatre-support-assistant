import { after, type NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { createChatDeps, handleChat } from "@/server/chat-handlers";
import { selectChatModel } from "@/server/chat-model";

// The turn is registered with after() (waitUntil on Vercel), so it runs to
// its end and is saved even if the client disconnects (Decision log "Client
// disconnect").
export async function POST(request: NextRequest) {
  return handleChat(
    request,
    createChatDeps({
      db: getDb(),
      now: new Date(),
      model: selectChatModel(),
      runInBackground: (task) => after(() => task),
    }),
  );
}
