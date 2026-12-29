import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import {
  OPERATOR_REPLIES_PER_CONVERSATION,
  QueueResponse,
  TicketId,
  TicketViewResponse,
} from "@/server/operator-schema";
import { listQueue, loadTicketView } from "@/server/operator-tickets";
import { getSession } from "@/server/session";
import { OperatorAutoLogin } from "@/ui/operator-auto-login";
import { OperatorPanel } from "@/ui/operator-panel";
import type { TicketPaneState } from "@/ui/operator-ticket";

export const metadata: Metadata = {
  title: "Operator panel · Theatre Support Assistant",
};

// The operator panel (SPEC §3.4, §9.2 screen 4; Decision log "US-17b
// details", "US-17b plan answers"): operator session only. Without one,
// ?ticket= signs in on the client (one POST /api/demo-login); otherwise the
// login screen. The first queue and the ?ticket= view are loaded here in
// the operator APIs' shapes; a malformed, missing or foreign id is not found.
export default async function OperatorPage({
  searchParams,
}: PageProps<"/operator">) {
  const { ticket } = await searchParams;
  const session = await getSession("operator");
  if (!session) {
    if (ticket === undefined) redirect("/");
    return <OperatorAutoLogin />;
  }

  const now = new Date();
  const queue = QueueResponse.parse(
    JSON.parse(
      JSON.stringify({
        tickets: await listQueue(getDb(), {
          visitorId: session.visitorId,
          now,
        }),
      }),
    ),
  );
  let state: TicketPaneState = { kind: "empty" };
  if (ticket !== undefined) {
    // A repeated parameter counts as malformed (plan A2).
    const id = TicketId.safeParse(ticket);
    const view = id.success
      ? await loadTicketView(getDb(), {
          ticketId: id.data,
          visitorId: session.visitorId,
          now,
        })
      : null;
    state = view
      ? {
          kind: "view",
          view: TicketViewResponse.parse(JSON.parse(JSON.stringify(view))),
        }
      : { kind: "not_found" };
  }

  return (
    <OperatorPanel
      displayName={session.displayName}
      now={now.toISOString()}
      queue={queue.tickets}
      ticket={state}
      maxReplies={OPERATOR_REPLIES_PER_CONVERSATION}
    />
  );
}
