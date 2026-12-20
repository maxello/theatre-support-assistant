import { after, type NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { createChatDeps, handleChatRequest } from "@/server/chat-handlers";
import { selectChatModel } from "@/server/chat-model";

// The turn is registered with after() (waitUntil on Vercel), so it runs to
// its end and is saved even if the client disconnects (Decision log "Client
// disconnect"). A configuration error is a generic 500 (US-14c).
export async function POST(request: NextRequest) {
  return handleChatRequest(request, () =>
    createChatDeps({
      db: getDb(),
      now: new Date(),
      model: selectChatModel(),
      runInBackground: (task) => after(() => task),
    }),
  );
}
