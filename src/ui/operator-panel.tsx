"use client";

// The operator panel (US-17b; SPEC §3.4, §9.2 screen 4; DESIGN.md §5.15;
// Decision log "Operator panel look", "US-17b details", "US-17b plan
// answers", "US-17b preview fixes, round 3"): state, requests to the
// operator APIs, the ?ticket= URL, focus moves and the two views below lg.
// The queue and the open ticket are polled (Decision log "US-17c scope";
// operator-poller.ts); every operator action runs through `act`, so a poll
// never undoes its result. Restored by browser back with old data, the panel
// reloads first.
// Responses are parsed with the routes' own schemas; anything unexpected is
// the generic error.

import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  QueueResponse,
  ReplyResponse,
  StatusResponse,
  TicketViewResponse,
} from "@/server/operator-schema";
import { CHAT_ERROR } from "./chat-controller";
import { ErrorFrame } from "./error-frame";
import { OperatorHeader, REFRESH_BUTTON_ID } from "./operator-header";
import {
  applyReply,
  applyStatusToQueue,
  canRetryReply,
  editDraft,
  isReplayOfOtherText,
  newDraft,
  operatorErrorText,
  pollAnnouncement,
  readOperatorResponse,
  ticketFromSearch,
  type Draft,
  type OperatorPoll,
  type OperatorResult,
  type QueueFilters,
  type QueueRow,
  type ReplyResult,
  type TicketStatus,
} from "./operator-panel-state";
import {
  createOperatorPoller,
  QUEUE_URL,
  ticketUrl,
  type OperatorPoller,
} from "./operator-poller";
import { OperatorQueue, queueRowId } from "./operator-queue";
import {
  OPERATOR_FOCUS_IDS,
  OperatorTicketPane,
  type TicketPaneState,
} from "./operator-ticket";
import { browserPolling } from "./poll-scheduler";
import { createShownPayloads } from "./shown-payloads";
import { useHydrated } from "./sign-in-button";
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
  "Demo view: you see sample tickets and the ones you created in this browser. A real operator would see the full queue. Conversations are shown as the customer sees them.";

// The page scrolls natively under the sticky header band and above the
// sticky composer (DESIGN.md §5.15): the band's height is the page's top
// scroll padding and the sticky queue column's top (--operator-band), the
// composer's the bottom scroll padding, so a focused or scrolled-to element
// is never under either. Measured, since the band wraps on narrow screens.
// In a window lower than 480px neither is sticky, and globals.css sets
// --operator-low-padding, which takes the place of both paddings.
function syncScrollPadding(
  band: HTMLElement | null,
  composer: HTMLElement | null,
) {
  const root = document.documentElement.style;
  // Fractional heights: the sticky top is exact; the paddings round up, so
  // nothing scrolled into view ends a fraction of a pixel under a band.
  const bandHeight = band?.getBoundingClientRect().height ?? 0;
  const composerHeight = composer?.getBoundingClientRect().height ?? 0;
  root.setProperty("--operator-band", `${bandHeight}px`);
  root.scrollPaddingTop = `var(--operator-low-padding, ${Math.ceil(bandHeight)}px)`;
  root.scrollPaddingBottom = `var(--operator-low-padding, ${Math.ceil(composerHeight)}px)`;
}

function clearScrollPadding() {
  const root = document.documentElement.style;
  root.removeProperty("--operator-band");
  root.scrollPaddingTop = "";
  root.scrollPaddingBottom = "";
}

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

// A panel that mounts with an already shown payload was restored by browser
// back with old data.
const shownPayloads = createShownPayloads();

// What the panel starts with. Restored, the URL names the ticket: the
// payload may hold the one the page was first loaded with. A cached ticket
// shows until the reload only if it is the URL's.
function startState(now: string, ticket: TicketPaneState) {
  const cachedId = ticket.kind === "view" ? ticket.view.ticket.id : null;
  if (!shownPayloads.has(now)) {
    return { restored: false, pane: ticket, ticketId: cachedId };
  }
  const param = ticketFromSearch(window.location.search);
  let pane: TicketPaneState;
  if (param.kind === "none") pane = { kind: "empty" };
  else if (param.kind === "malformed") pane = { kind: "not_found" };
  else pane = param.id === cachedId ? ticket : { kind: "loading" };
  const ticketId = param.kind === "id" ? param.id : null;
  return { restored: true, pane, ticketId };
}

// Whether the page is scrolled to its end; one too short to scroll is.
function atPageEnd() {
  const page = document.documentElement;
  return page.scrollHeight - window.innerHeight - window.scrollY <= 2;
}

export function OperatorPanel({
  displayName,
  now: renderedNow,
  queue: initialQueue,
  ticket: initialTicket,
  maxReplies,
}: OperatorPanelProps) {
  const router = useRouter();
  const signOut = useSignOut("operator");
  const hydrated = useHydrated();
  const [start] = useState(() => startState(renderedNow, initialTicket));
  useEffect(() => {
    shownPayloads.add(renderedNow);
  }, [renderedNow]);
  // False once the operator has left the panel: a response that arrives
  // later changes no URL, navigates nowhere and starts no request, except
  // the one that delivers a sent reply (`send`).
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const [now, setNow] = useState(renderedNow);
  const [queue, setQueue] = useState(initialQueue);
  const [filters, setFilters] = useState<QueueFilters>({
    status: "all",
    type: "all",
  });
  const [pane, setPaneState] = useState(start.pane);
  // The id of the ticket the pane shows (also a not-found one), read after
  // an await: a reply, status or reload result for another ticket is not
  // applied to the pane (review, code finding 1).
  const paneTicket = useRef<string | null>(start.ticketId);
  // Counts opens, so an open answered after a later one drops itself.
  const openCount = useRef(0);
  const setPane = (state: TicketPaneState, forId: string | null) => {
    paneTicket.current = forId;
    setPaneState(state);
  };
  const showsTicket = (id: string) => paneTicket.current === id;
  // The ticket in the URL (also a missing or foreign one), or null.
  const [ticketId, setTicketId] = useState<string | null>(start.ticketId);
  // Below lg: which of the two views shows.
  const [view, setView] = useState<"queue" | "ticket">(
    start.pane.kind === "empty" ? "queue" : "ticket",
  );
  const [loading, setLoading] = useState(false);
  const [loadFailedFor, setLoadFailedFor] = useState<string | null>(null);
  // The visible time, and the one announced after a refresh.
  const [shownAt, setShownAt] = useState(renderedNow);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  // Restored, the panel starts with a reload (below).
  const [refreshing, setRefreshing] = useState(start.restored);
  const [refreshFailed, setRefreshFailed] = useState(false);
  // A failed refresh scrolled down would show its error above the banner,
  // out of view: it is brought into view under the sticky band (the top
  // scroll padding is the band's height); focus does not move.
  const refreshErrorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refreshFailed) {
      refreshErrorRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [refreshFailed]);
  // Focus stays where it was across a refresh: back on the control that
  // started it, if that is still on the page.
  const refocusAfterRefresh = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (refreshing) return;
    const element = refocusAfterRefresh.current;
    refocusAfterRefresh.current = null;
    if (element?.isConnected && document.activeElement !== element) {
      element.focus({ preventScroll: true });
    }
  }, [refreshing]);
  const [confirming, setConfirming] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(() =>
    newDraft(crypto.randomUUID()),
  );
  const [sending, setSending] = useState(false);
  const [replyError, setReplyError] = useState<{
    text: string | null;
    canRetry: boolean;
  } | null>(null);
  const [replySent, setReplySent] = useState(false);
  // An element to focus after the next render (by id). Each request is a
  // new object, so asking for the same element again focuses it again.
  // `scrollTo`: an element scrolled into view (its end) after the focus
  // moves without scrolling (after a send: the hint or the error, above the
  // composer).
  const [focusRequest, setFocusRequest] = useState<{
    id: string;
    scrollTo?: string;
  } | null>(null);
  const setFocusId = (id: string) => setFocusRequest({ id });

  useEffect(() => {
    if (!focusRequest) return;
    const target = document.getElementById(focusRequest.id);
    if (focusRequest.scrollTo === undefined) {
      target?.focus();
      return;
    }
    target?.focus({ preventScroll: true });
    document
      .getElementById(focusRequest.scrollTo)
      ?.scrollIntoView({ block: "end" });
  }, [focusRequest]);

  // The band and the composer, observed for the scroll padding. One
  // observer for the panel's life; the composer comes and goes with the
  // open ticket (its callback ref).
  const bandRef = useRef<HTMLElement>(null);
  const composerEl = useRef<HTMLElement | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const observer = useCallback(
    () =>
      (observerRef.current ??= new ResizeObserver(() =>
        syncScrollPadding(bandRef.current, composerEl.current),
      )),
    [],
  );
  useEffect(() => {
    const band = bandRef.current;
    if (band) observer().observe(band);
    syncScrollPadding(band, composerEl.current);
    return () => {
      if (band) observer().unobserve(band);
      clearScrollPadding();
    };
  }, [observer]);
  const composerRef = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return;
      composerEl.current = element;
      observer().observe(element);
      syncScrollPadding(bandRef.current, element);
      return () => {
        observer().unobserve(element);
        if (composerEl.current === element) composerEl.current = null;
        syncScrollPadding(bandRef.current, composerEl.current);
      };
    },
    [observer],
  );

  const openView = pane.kind === "view" ? pane.view : null;
  const openRowId = openView?.ticket.id ?? null;

  // Polling. The ticket ids the queue has shown: a poll announces others.
  const seenTickets = useRef(new Set<string>());
  useEffect(() => {
    for (const row of queue) seenTickets.current.add(row.id);
  }, [queue]);
  // `count` is the key of the sentence, so the same one again is a new node.
  const [announcement, setAnnouncement] = useState<{
    text: string;
    count: number;
  } | null>(null);
  // Set together with a poll's data, handled once that is on the page: the
  // page stays at its end if it was there, and focus on an element the poll
  // removed goes to one beside it, without scrolling.
  const ticketColumnRef = useRef<HTMLDivElement>(null);
  const [settle, setSettle] = useState<{
    toEnd: boolean;
    focused: Element | null;
    fallbackId: string | null;
  } | null>(null);
  useLayoutEffect(() => {
    if (!settle) return;
    if (settle.toEnd) {
      window.scrollTo(0, document.documentElement.scrollHeight);
    }
    if (
      settle.fallbackId !== null &&
      settle.focused?.isConnected === false &&
      document.activeElement === document.body
    ) {
      document
        .getElementById(settle.fallbackId)
        ?.focus({ preventScroll: true });
    }
  }, [settle]);

  const applyPoll = useEffectEvent(({ queue: rows, ticket }: OperatorPoll) => {
    const at = new Date().toISOString();
    const known = new Set(openView?.conversation?.messages.map((m) => m.id));
    const newMessage =
      openView !== null &&
      ticket.kind === "view" &&
      ticket.view.conversation?.messages.some((m) => !known.has(m.id)) === true;
    const column = ticketColumnRef.current;
    const focused = document.activeElement;
    setSettle({
      toEnd: newMessage && column?.getClientRects().length !== 0 && atPageEnd(),
      focused,
      fallbackId: refreshErrorRef.current?.contains(focused)
        ? REFRESH_BUTTON_ID
        : column?.contains(focused)
          ? OPERATOR_FOCUS_IDS.title
          : null,
    });
    const text = pollAnnouncement(
      openView,
      { queue: rows, ticket },
      seenTickets.current,
    );
    if (text !== "") {
      setAnnouncement((last) => ({ text, count: (last?.count ?? 0) + 1 }));
    }
    setQueue(rows);
    setNow(at);
    // The queue alone: not a successful poll.
    if (ticket.kind === "failed") return;
    if (ticket.kind !== "none") {
      const id = ticket.kind === "view" ? ticket.view.ticket.id : ticket.id;
      if (ticket.kind === "view") {
        setPane({ kind: "view", view: ticket.view }, id);
      } else showNotFound(id);
      setLoadFailedFor((failed) => (failed === id ? null : failed));
    }
    setShownAt(at);
    setUpdatedAt(null);
    setRefreshFailed(false);
  });
  const polledTicket = useEffectEvent(() =>
    pane.kind === "view" || pane.kind === "loading" ? paneTicket.current : null,
  );
  const shownData = useEffectEvent(() => ({ queue, view: openView }));

  const pollerRef = useRef<OperatorPoller | null>(null);
  // Every operator action runs in here, from its first request until its
  // result is applied: a poll in flight is dropped, none starts meanwhile,
  // and polling resumes when it ends.
  async function act(run: () => Promise<void>) {
    const end = pollerRef.current?.beginAction();
    try {
      await run();
    } finally {
      end?.();
    }
  }

  function handleUnauthorized(result: OperatorResult): boolean {
    if (result.kind !== "unauthorized") return false;
    router.push("/");
    return true;
  }

  function showNotFound(id: string) {
    setPane({ kind: "not_found" }, id);
    setConfirming(false);
    setActionError(null);
    setReplyError(null);
    setReplySent(false);
  }

  // GET the ticket view. `fresh`: a newly opened ticket (resets the
  // ticket's own state); otherwise the same ticket again. `current` says,
  // after the response, whether it is still wanted; a dropped response
  // changes nothing and returns false.
  async function loadTicket(
    id: string,
    fresh: boolean,
    current: () => boolean,
  ): Promise<boolean> {
    setLoading(true);
    setLoadFailedFor(null);
    const result = await request(ticketUrl(id));
    if (!mounted.current || !current()) return false;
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
      setAnnouncement(null);
    };
    if (result.kind === "not_found") {
      resetTicketState();
      showNotFound(id);
      return true;
    }
    const parsed =
      result.kind === "ok" ? TicketViewResponse.safeParse(result.body) : null;
    if (!parsed?.success) {
      setLoadFailedFor(id);
      return false;
    }
    resetTicketState();
    setPane({ kind: "view", view: parsed.data }, id);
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
    const count = ++openCount.current;
    const ok = await loadTicket(id, true, () => count === openCount.current);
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
    // The clicked control (Refresh or "Try again") is disabled during the
    // request, which takes focus from it; focus goes back afterwards.
    refocusAfterRefresh.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setRefreshing(true);
    setRefreshFailed(false);
    // Emptied, so the same time again is announced again.
    setUpdatedAt(null);
    await reload();
  }

  // The queue, then the open ticket. The caller has set `refreshing`.
  async function reload() {
    const opens = openCount.current;
    const result = await request(QUEUE_URL);
    if (!mounted.current) return;
    if (handleUnauthorized(result)) return;
    const parsed =
      result.kind === "ok" ? QueueResponse.safeParse(result.body) : null;
    if (!parsed?.success) {
      setRefreshing(false);
      setRefreshFailed(true);
      // The restored ticket was never requested: its column says so, unless
      // another ticket was opened meanwhile.
      if (pane.kind === "loading" && opens === openCount.current) {
        setLoadFailedFor(ticketId);
      }
      return;
    }
    setQueue(parsed.data.tickets);
    // Not requested if another ticket was opened during the queue request.
    if (ticketId !== null && showsTicket(ticketId)) {
      const id = ticketId;
      const count = openCount.current;
      // Dropped if another ticket was opened (or is opening) meanwhile.
      await loadTicket(
        id,
        false,
        () => showsTicket(id) && count === openCount.current,
      );
    }
    setRefreshing(false);
    const at = new Date().toISOString();
    setShownAt(at);
    setUpdatedAt(at);
  }

  // Polling starts one interval after a normal load, whose data is fresh;
  // restored, after the reload.
  const startPolling = useEffectEvent((poller: OperatorPoller) => {
    if (start.restored) void act(reload);
    else poller.start();
  });
  useEffect(() => {
    const poller = createOperatorPoller({
      request: (url) => request(url),
      openTicketId: () => polledTicket(),
      shown: () => shownData(),
      onResult: (poll) => applyPoll(poll),
      ...browserPolling,
    });
    pollerRef.current = poller;
    startPolling(poller);
    return () => {
      poller.dispose();
      pollerRef.current = null;
    };
  }, []);

  async function changeStatus(status: TicketStatus) {
    if (!openView) return;
    const id = openView.ticket.id;
    setActionBusy(true);
    setActionError(null);
    const result = await request(`${ticketUrl(id)}/status`, { status });
    if (!mounted.current) return;
    setActionBusy(false);
    if (handleUnauthorized(result)) return;
    const parsed =
      result.kind === "ok" ? StatusResponse.safeParse(result.body) : null;
    // The queue row is keyed by id: it takes the result in any case.
    if (parsed?.success) {
      setQueue((rows) => applyStatusToQueue(rows, id, parsed.data.ticket));
    }
    if (!showsTicket(id)) return;
    if (result.kind === "not_found") {
      showNotFound(id);
      setFocusId(OPERATOR_FOCUS_IDS.title);
      return;
    }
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
    setConfirming(false);
    if (status === "resolved") {
      setReplySent(false);
      // Server data, not derived (plan answer 8).
      const count = openCount.current;
      const ok = await loadTicket(
        id,
        false,
        () => showsTicket(id) && count === openCount.current,
      );
      if (ok) setFocusId(OPERATOR_FOCUS_IDS.title);
      return;
    }
    setPaneState((current) =>
      current.kind === "view" && current.view.ticket.id === id
        ? {
            kind: "view",
            view: {
              ...current.view,
              ticket: { ...current.view.ticket, ...ticket },
            },
          }
        : current,
    );
    setFocusId(OPERATOR_FOCUS_IDS.resolve);
  }

  function showReply(id: string, reply: ReplyResult) {
    setPaneState((current) =>
      current.kind === "view" && current.view.ticket.id === id
        ? { kind: "view", view: applyReply(current.view, reply) }
        : current,
    );
  }

  async function send() {
    // Also reached from "Try again", which has no disabled state of its own.
    // No reply-limit check here (the composer has it): a 10th reply that was
    // stored, but whose response was lost, can still be replayed.
    if (!openView || sending || draft.text.trim() === "") return;
    const id = openView.ticket.id;
    const { text, clientMessageId } = draft;
    const post = async (messageId: string) => {
      const result = await request(`${ticketUrl(id)}/reply`, {
        clientMessageId: messageId,
        text,
      });
      const parsed =
        result.kind === "ok" ? ReplyResponse.safeParse(result.body) : null;
      return { result, parsed };
    };
    setSending(true);
    setReplyError(null);
    let { result, parsed } = await post(clientMessageId);
    // An earlier attempt with this id was stored with another text, so this
    // text was not: show the stored reply and send the text once more with a
    // new id. Also after leaving the panel or opening another ticket: the
    // text belongs to this ticket (US-17c review, security finding 1).
    if (parsed?.success && isReplayOfOtherText(parsed.data, text)) {
      const stored = parsed.data;
      const newId = crypto.randomUUID();
      setQueue((rows) => applyStatusToQueue(rows, id, stored.ticket));
      if (showsTicket(id)) {
        setNow(new Date().toISOString());
        showReply(id, stored);
      }
      // Only this draft: another ticket's has its own id.
      setDraft((d) =>
        d.clientMessageId === clientMessageId
          ? { ...d, clientMessageId: newId }
          : d,
      );
      ({ result, parsed } = await post(newId));
    }
    if (!mounted.current) return;
    setSending(false);
    if (handleUnauthorized(result)) return;
    // The queue row is keyed by id: it takes the result in any case.
    if (parsed?.success) {
      setQueue((rows) => applyStatusToQueue(rows, id, parsed.data.ticket));
    }
    // Another ticket is open: its pane, hint, draft and focus stay.
    if (!showsTicket(id)) return;
    if (result.kind === "not_found") {
      showNotFound(id);
      setFocusId(OPERATOR_FOCUS_IDS.title);
      return;
    }
    if (!parsed?.success) {
      // The draft and its id stay for a retry (plan answer 12).
      setReplyError({
        text: operatorErrorText(
          result.kind === "ok" ? { kind: "failed" } : result,
        ),
        canRetry: canRetryReply(result),
      });
      setReplySent(false);
      setFocusRequest({
        id: OPERATOR_FOCUS_IDS.send,
        scrollTo: OPERATOR_FOCUS_IDS.replyError,
      });
      return;
    }
    setNow(new Date().toISOString());
    showReply(id, parsed.data);
    setDraft(newDraft(crypto.randomUUID()));
    setReplySent(true);
    setFocusRequest({
      id: OPERATOR_FOCUS_IDS.reply,
      scrollTo: OPERATOR_FOCUS_IDS.hint,
    });
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <OperatorHeader
        ref={bandRef}
        displayName={displayName}
        updatedAt={updatedAt}
        shownAt={shownAt}
        refreshing={refreshing}
        onRefresh={() => void act(refresh)}
        signOutDisabled={signOut.disabled}
        signOutFailed={signOut.failed}
        onSignOut={signOut.signOut}
      />
      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 pt-4 lg:pt-6">
        <h1 className="sr-only">Operator panel</h1>
        {/* What a poll brought, for screen readers. */}
        <p role="status" className="sr-only">
          {announcement && (
            <span key={announcement.count}>{announcement.text}</span>
          )}
        </p>
        {/* A failed refresh: on the page below the band, above the banner
            (DESIGN.md §5.15), scrolled into view when it appears; from lg
            it stops 24px under the band. */}
        {refreshFailed && (
          <div ref={refreshErrorRef} className="mb-4 lg:mb-6 lg:scroll-mt-6">
            <ErrorFrame
              role="status"
              text={CHAT_ERROR}
              onRetry={() => void act(refresh)}
              retryDisabled={refreshing}
            />
          </div>
        )}
        <p className="border-l border-paper-muted pl-3 text-small text-paper">
          {BANNER}
        </p>
        {/* From lg the divider lines (DESIGN.md §5.15) are borders: the
            row's top edge and the ticket column's left edge, 24px from
            everything around them. */}
        <div className="mt-5 flex flex-1 flex-col gap-8 lg:mt-6 lg:flex-row lg:gap-0 lg:border-t lg:border-paper">
          <div
            className={`operator-queue lg:mt-6 lg:mr-6 lg:flex lg:flex-col lg:self-start ${view === "queue" ? "flex flex-col pb-6 lg:pb-0" : "hidden"}`}
          >
            <OperatorQueue
              items={queue}
              filters={filters}
              onFiltersChange={setFilters}
              openId={openRowId}
              now={now}
              onOpen={(id) => void act(() => openTicket(id))}
            />
          </div>
          <div
            ref={ticketColumnRef}
            className={`min-w-0 flex-1 lg:flex lg:flex-col lg:border-l lg:border-paper lg:pt-6 lg:pl-6 ${view === "ticket" ? "flex flex-col" : "hidden"}`}
          >
            <OperatorTicketPane
              state={pane}
              now={now}
              maxReplies={maxReplies}
              loading={loading}
              loadFailed={loadFailedFor !== null}
              onRetryLoad={() => {
                if (loadFailedFor) void act(() => openTicket(loadFailedFor));
              }}
              onBackToQueue={backToQueue}
              confirming={confirming}
              actionBusy={actionBusy}
              actionError={actionError}
              onMarkInProgress={() =>
                void act(() => changeStatus("in_progress"))
              }
              onResolve={() => {
                setActionError(null);
                setConfirming(true);
                setFocusId(OPERATOR_FOCUS_IDS.cancel);
              }}
              onConfirmResolve={() => void act(() => changeStatus("resolved"))}
              onCancelResolve={() => {
                setConfirming(false);
                setFocusId(OPERATOR_FOCUS_IDS.resolve);
              }}
              draft={draft.text}
              onDraftChange={(text) => {
                setDraft((d) => editDraft(d, text));
                if (text.trim() === "") setReplyError(null);
              }}
              sending={sending}
              replyError={replyError?.text ?? null}
              replySent={replySent}
              onSend={() => void act(send)}
              onRetryReply={
                replyError?.canRetry && draft.text.trim() !== ""
                  ? () => void act(send)
                  : undefined
              }
              hydrated={hydrated}
              composerRef={composerRef}
            />
          </div>
        </div>
      </main>
    </div>
  );
}
