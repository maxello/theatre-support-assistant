"use client";

// The operator panel (US-17b; SPEC §3.4, §9.2 screen 4; DESIGN.md §5.15;
// Decision log "Operator panel look", "US-17b details", "US-17b plan
// answers"): state, requests to the operator APIs, the ?ticket= URL, focus
// moves and the two views below lg. No polling: the panel loads on open and
// on "Refresh" (Decision log "US-17 scope" (7)). Responses are parsed with
// the routes' own schemas; anything unexpected is the generic error.

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  QueueResponse,
  ReplyResponse,
  StatusResponse,
  TicketViewResponse,
} from "@/server/operator-schema";
import { OperatorHeader } from "./operator-header";
import {
  applyReply,
  applyStatusToQueue,
  editDraft,
  newDraft,
  operatorErrorText,
  readOperatorResponse,
  type Draft,
  type OperatorResult,
  type QueueFilters,
  type QueueRow,
  type TicketStatus,
} from "./operator-panel-state";
import { OperatorQueue, queueRowId } from "./operator-queue";
import {
  OPERATOR_FOCUS_IDS,
  OperatorTicketPane,
  type TicketPaneState,
} from "./operator-ticket";
import { useSignOut } from "./sign-out-button";

export interface OperatorPanelProps {
  displayName: string;
  // The server's time of this render (ISO).
  now: string;
  queue: QueueRow[];
  ticket: TicketPaneState;
  maxReplies: number;
}

const BANNER =
  "Demo view: you see sample tickets and the ones you created in this browser. A real operator would see the full queue.";

// The wide layout's breakpoint (Decision log "US-17b details" (8)).
const WIDE = "(min-width: 1024px)";
const isWide = () => window.matchMedia(WIDE).matches;

async function request(url: string, body?: unknown): Promise<OperatorResult> {
  let response: Response;
  try {
    response = await fetch(url, {
      cache: "no-store",
      ...(body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
  } catch {
    return readOperatorResponse(null, null);
  }
  let json: unknown = null;
  try {
    json = await response.json();
  } catch {
    // A body that is not JSON: classified by the status alone.
  }
  return readOperatorResponse(response.status, json);
}

const ticketUrl = (id: string) =>
  `/api/operator/tickets/${encodeURIComponent(id)}`;

export function OperatorPanel({
  displayName,
  now: renderedNow,
  queue: initialQueue,
  ticket: initialTicket,
  maxReplies,
}: OperatorPanelProps) {
  const router = useRouter();
  const signOut = useSignOut("operator");

  const [now, setNow] = useState(renderedNow);
  const [queue, setQueue] = useState(initialQueue);
  const [filters, setFilters] = useState<QueueFilters>({
    status: "all",
    type: "all",
  });
  const [pane, setPane] = useState(initialTicket);
  // The ticket in the URL (also a missing or foreign one), or null.
  const [ticketId, setTicketId] = useState<string | null>(() =>
    initialTicket.kind === "view" ? initialTicket.view.ticket.id : null,
  );
  // Below lg: which of the two views shows.
  const [view, setView] = useState<"queue" | "ticket">(
    initialTicket.kind === "empty" ? "queue" : "ticket",
  );
  const [loading, setLoading] = useState(false);
  const [loadFailedFor, setLoadFailedFor] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(() =>
    newDraft(crypto.randomUUID()),
  );
  const [sending, setSending] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [replySent, setReplySent] = useState(false);
  // An element to focus after the next render (by id). Each request is a
  // new object, so asking for the same element again focuses it again.
  const [focusRequest, setFocusRequest] = useState<{ id: string } | null>(null);
  const setFocusId = (id: string) => setFocusRequest({ id });

  useEffect(() => {
    if (focusRequest) document.getElementById(focusRequest.id)?.focus();
  }, [focusRequest]);

  const openView = pane.kind === "view" ? pane.view : null;
  const openRowId = openView?.ticket.id ?? null;

  function handleUnauthorized(result: OperatorResult): boolean {
    if (result.kind !== "unauthorized") return false;
    router.push("/");
    return true;
  }

  function showNotFound() {
    setPane({ kind: "not_found" });
    setConfirming(false);
    setActionError(null);
    setReplyError(null);
    setReplySent(false);
  }

  // GET the ticket view. `fresh`: a newly opened ticket (resets the
  // ticket's own state); otherwise the same ticket again.
  async function loadTicket(id: string, fresh: boolean): Promise<boolean> {
    setLoading(true);
    setLoadFailedFor(null);
    const result = await request(ticketUrl(id));
    setLoading(false);
    if (handleUnauthorized(result)) return false;
    setNow(new Date().toISOString());
    // The ticket's own state is reset only once the new ticket (or its
    // not-found view) replaces the old one: a failed open keeps the current
    // ticket's draft and clientMessageId (review, security finding 1).
    const resetTicketState = () => {
      if (!fresh) return;
      setConfirming(false);
      setActionError(null);
      setReplyError(null);
      setReplySent(false);
      setDraft(newDraft(crypto.randomUUID()));
    };
    if (result.kind === "not_found") {
      resetTicketState();
      showNotFound();
      return true;
    }
    const parsed =
      result.kind === "ok" ? TicketViewResponse.safeParse(result.body) : null;
    if (!parsed?.success) {
      setLoadFailedFor(id);
      return false;
    }
    resetTicketState();
    setPane({ kind: "view", view: parsed.data });
    return true;
  }

  async function openTicket(id: string) {
    if (id === openRowId && !loadFailedFor) {
      if (!isWide()) {
        setView("ticket");
        setFocusId(OPERATOR_FOCUS_IDS.title);
      }
      return;
    }
    const wide = isWide();
    const ok = await loadTicket(id, true);
    if (!ok) return;
    setTicketId(id);
    window.history.replaceState(
      null,
      "",
      `/operator?ticket=${encodeURIComponent(id)}`,
    );
    if (!wide) {
      setView("ticket");
      window.scrollTo(0, 0);
      setFocusId(OPERATOR_FOCUS_IDS.title);
    }
  }

  function backToQueue() {
    setView("queue");
    if (openRowId) setFocusId(queueRowId(openRowId));
  }

  async function refresh() {
    setRefreshing(true);
    setRefreshFailed(false);
    const result = await request("/api/operator/tickets");
    if (handleUnauthorized(result)) return;
    const parsed =
      result.kind === "ok" ? QueueResponse.safeParse(result.body) : null;
    if (!parsed?.success) {
      setRefreshing(false);
      setRefreshFailed(true);
      return;
    }
    setQueue(parsed.data.tickets);
    if (ticketId !== null) await loadTicket(ticketId, false);
    setRefreshing(false);
    setUpdatedAt(new Date().toISOString());
  }

  async function changeStatus(status: TicketStatus) {
    if (!openView) return;
    const id = openView.ticket.id;
    setActionBusy(true);
    setActionError(null);
    const result = await request(`${ticketUrl(id)}/status`, { status });
    setActionBusy(false);
    if (handleUnauthorized(result)) return;
    if (result.kind === "not_found") {
      showNotFound();
      setFocusId(OPERATOR_FOCUS_IDS.title);
      return;
    }
    const parsed =
      result.kind === "ok" ? StatusResponse.safeParse(result.body) : null;
    if (!parsed?.success) {
      setActionError(
        operatorErrorText(result.kind === "ok" ? { kind: "failed" } : result),
      );
      // The clicked button was disabled during the request: focus goes back.
      setFocusId(
        status === "resolved"
          ? OPERATOR_FOCUS_IDS.confirmResolve
          : OPERATOR_FOCUS_IDS.markInProgress,
      );
      return;
    }
    const { ticket } = parsed.data;
    setNow(new Date().toISOString());
    setQueue((rows) => applyStatusToQueue(rows, id, ticket));
    setConfirming(false);
    if (status === "resolved") {
      setReplySent(false);
      // Server data, not derived (plan answer 8).
      await loadTicket(id, false);
      setFocusId(OPERATOR_FOCUS_IDS.title);
      return;
    }
    setPane({
      kind: "view",
      view: { ...openView, ticket: { ...openView.ticket, ...ticket } },
    });
    setFocusId(OPERATOR_FOCUS_IDS.resolve);
  }

  async function send() {
    if (!openView || draft.text.trim() === "") return;
    const id = openView.ticket.id;
    setSending(true);
    setReplyError(null);
    const result = await request(`${ticketUrl(id)}/reply`, {
      clientMessageId: draft.clientMessageId,
      text: draft.text,
    });
    setSending(false);
    if (handleUnauthorized(result)) return;
    if (result.kind === "not_found") {
      showNotFound();
      setFocusId(OPERATOR_FOCUS_IDS.title);
      return;
    }
    const parsed =
      result.kind === "ok" ? ReplyResponse.safeParse(result.body) : null;
    if (!parsed?.success) {
      // The draft and its id stay for a retry (plan answer 12).
      setReplyError(
        operatorErrorText(result.kind === "ok" ? { kind: "failed" } : result),
      );
      setFocusId(OPERATOR_FOCUS_IDS.send);
      return;
    }
    setNow(new Date().toISOString());
    setPane({ kind: "view", view: applyReply(openView, parsed.data) });
    setQueue((rows) => applyStatusToQueue(rows, id, parsed.data.ticket));
    setDraft(newDraft(crypto.randomUUID()));
    setReplySent(true);
    setFocusId(OPERATOR_FOCUS_IDS.reply);
  }

  return (
    <div className="flex min-h-dvh flex-col lg:h-dvh">
      <OperatorHeader
        displayName={displayName}
        updatedAt={updatedAt}
        refreshing={refreshing}
        refreshFailed={refreshFailed}
        onRefresh={refresh}
        signOutDisabled={signOut.disabled}
        signOutFailed={signOut.failed}
        onSignOut={signOut.signOut}
      />
      <main className="flex min-h-0 flex-1 flex-col px-4 pt-4 pb-6 lg:px-6">
        <h1 className="sr-only">Operator panel</h1>
        <p className="border-l border-paper-muted pl-3 text-small text-paper">
          {BANNER}
        </p>
        <div className="mt-5 flex min-h-0 flex-1 flex-col gap-8 lg:flex-row">
          <div
            className={`lg:flex lg:min-h-0 ${view === "queue" ? "flex flex-col" : "hidden"}`}
          >
            <OperatorQueue
              items={queue}
              filters={filters}
              onFiltersChange={setFilters}
              openId={openRowId}
              now={now}
              onOpen={openTicket}
            />
          </div>
          <div
            className={`min-w-0 flex-1 lg:flex lg:min-h-0 ${view === "ticket" ? "flex flex-col" : "hidden"}`}
          >
            <OperatorTicketPane
              state={pane}
              now={now}
              maxReplies={maxReplies}
              loading={loading}
              loadFailed={loadFailedFor !== null}
              onRetryLoad={() => {
                if (loadFailedFor) void openTicket(loadFailedFor);
              }}
              onBackToQueue={backToQueue}
              confirming={confirming}
              actionBusy={actionBusy}
              actionError={actionError}
              onMarkInProgress={() => void changeStatus("in_progress")}
              onResolve={() => {
                setActionError(null);
                setConfirming(true);
                setFocusId(OPERATOR_FOCUS_IDS.cancel);
              }}
              onConfirmResolve={() => void changeStatus("resolved")}
              onCancelResolve={() => {
                setConfirming(false);
                setFocusId(OPERATOR_FOCUS_IDS.resolve);
              }}
              draft={draft.text}
              onDraftChange={(text) => setDraft((d) => editDraft(d, text))}
              sending={sending}
              replyError={replyError}
              replySent={replySent}
              onSend={() => void send()}
            />
          </div>
        </div>
      </main>
    </div>
  );
}
