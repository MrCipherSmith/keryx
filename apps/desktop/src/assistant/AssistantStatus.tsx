import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "../components/Button";
import { Badge, Banner } from "../components/Status";
import { Spinner } from "../components/ui";
import { errMessage } from "../lib/format";
import {
  assistantAnswer, assistantPending, assistantStatus,
  type AssistantStatusView, type AssistantTelegramView, type PendingView,
  type ChatServiceView,
} from "../platform/assistant";
import { AssistantHistory, type AssistantHistoryProps } from "./AssistantHistory";
import { CreatedSessions } from "./CreatedSessions";
import { useSessionSignals, type SignalChannel } from "./sessionStatus";
import { PendingRequestCard } from "./PendingRequestCard";
import { PendingRequestDialog } from "./PendingRequestDialog";
import { sessionLabelOf, type PendingDecision } from "./pendingRequest";

/** Every read starts a `keryx` process, so the full status is read rarely; the pending list has its own faster poll. */
const POLL_MS = 15_000;
/** The cheap pending list is read faster than the full status, so a waiting request shows (and clears) within seconds. */
const PENDING_POLL_MS = 1500;
/** After this many empty lists in a row nothing is waiting: only every `PENDING_IDLE_EVERY`th tick reads, until a request shows or the chat says something. */
const PENDING_IDLE_AFTER = 4;
const PENDING_IDLE_EVERY = 3;

function telegramLine(telegram: AssistantTelegramView): { label: string; error?: { kind: string; host: string } } {
  if (telegram === "not-configured") return { label: "Not configured" };
  if (telegram === "configured") return { label: "Configured" };
  if (!telegram.lastError) return { label: "Configured" };
  if (telegram.lastError.kind === "same-bot") return { label: "Off: the remote hub uses this bot", error: telegram.lastError };
  // `config-invalid` is the CLI's kind for a configuration that cannot be used; every other kind is a failed delivery.
  return { label: telegram.lastError.kind === "config-invalid" ? "Configuration invalid" : "Last delivery failed", error: telegram.lastError };
}

export interface AssistantStatusProps {
  /** Reads the status; the platform call unless a test or host gives its own. */
  load?: () => Promise<AssistantStatusView>;
  pollMs?: number;
  /** Reads the pending requests; the platform call unless a test or host gives its own. */
  loadPending?: () => Promise<PendingView[]>;
  pendingPollMs?: number;
  /** Answers one pending request; the platform call unless a test or host gives its own. */
  answer?: (requestId: string, decision: PendingDecision, text?: string) => Promise<unknown>;
  /** The view is on screen. A retained, hidden view does not poll; showing it again reads once. */
  visible?: boolean;
  /**
   * Changes whenever the chat beside the panel hears something (a message, a turn starting or ending): the panel reads
   * again at once instead of waiting for its next poll. The first value is not a change.
   */
  refreshSignal?: unknown;
  /** A request to show in its detail (picked in the chat's `@` popup); each new value opens it, a new `n` opens it again. */
  focusRequest?: { id: string; n: number } | null;
  /** The requests the chat was told of, also shown as cards in `chatSlot`, the place above its message box. */
  chatRequests?: ReadonlySet<string>;
  chatSlot?: HTMLElement | null;
  /** Opens Settings → Assistant, where the background assistant is controlled; no link is shown without it. */
  onOpenSettings?: () => void;
  /** Reads the history; the platform call unless a test or host gives its own. */
  loadHistory?: AssistantHistoryProps["load"];
  /** Shows a session the assistant created in its own project; the list of them is not shown without it. */
  onOpenSession?: (projectPath: string, sessionId: string) => Promise<void>;
  /** What this app's windows know of the sessions; the host's unless a test gives its own. */
  signalChannel?: SignalChannel;
}

const CHAT_SERVICE_LABEL: Record<ChatServiceView["state"], string> = {
  starting: "Starting",
  running: "Runs in the background, also with Keryx closed",
  restarting: "Restarting",
  "waiting-for-desktop-chat": "Waiting for another Keryx window to close its own assistant chat",
  stopped: "Stopped",
};

/** The chat the background process hosts, and how many apps show it. */
function ChatServiceRow({ service }: { service: ChatServiceView }) {
  const running = service.state === "running";
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <div className="settings-row-title">Assistant chat</div>
        <div className="settings-row-help">
          {CHAT_SERVICE_LABEL[service.state] ?? service.state}. Open in {service.attached} {service.attached === 1 ? "app" : "apps"}.
          {service.restarts > 0 ? ` Restarted ${service.restarts} ${service.restarts === 1 ? "time" : "times"}${service.lastExit ? `, last exit: ${service.lastExit}` : ""}.` : ""}
        </div>
      </div>
      <Badge tone={running ? "ok" : "warn"}>{running ? "running" : "not ready"}</Badge>
    </div>
  );
}

/**
 * The side section beside the assistant chat: the sessions the assistant created, whether the operator assistant process runs, its Telegram state, the
 * other live sessions it sees (with the sources it covers), the requests waiting for an answer and the history of the
 * relayed ones. Read on open, every
 * `pollMs` while the window is visible, and on Refresh. Process control and settings live in Settings → Assistant.
 */
export function AssistantStatus({
  load = assistantStatus, pollMs = POLL_MS, loadPending = assistantPending, pendingPollMs = PENDING_POLL_MS, answer = assistantAnswer,
  visible = true, refreshSignal, focusRequest, chatRequests, chatSlot, onOpenSettings, loadHistory, onOpenSession, signalChannel,
}: AssistantStatusProps) {
  const [status, setStatus] = useState<AssistantStatusView | null>(null);
  const [pending, setPending] = useState<PendingView[]>([]);
  const [answering, setAnswering] = useState<ReadonlySet<string>>(new Set());
  const [refusals, setRefusals] = useState<Record<string, string>>({});
  /** The request whose dialog is open, with the last row seen: the dialog outlives the row leaving the list. */
  const [open, setOpen] = useState<PendingView | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const pendingVersion = useRef(0);
  const pendingInFlight = useRef(false);
  /** Counts the pending lists applied; a status read that began before one must not replace it with an older list. */
  const pendingApplied = useRef(0);
  /** Empty pending lists in a row, and the ticks skipped since the last read. */
  const emptyReads = useRef(0);
  const skippedTicks = useRef(0);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const alive = useRef(true);
  const version = useRef(0);
  const inFlight = useRef(false);
  const shown = useRef(visible);

  const refresh = useCallback(async () => {
    const mine = ++version.current;
    const appliedAtStart = pendingApplied.current;
    inFlight.current = true;
    setBusy(true);
    try {
      const next = await load();
      if (!alive.current || mine !== version.current) return;
      setStatus(next);
      if (next.pending.length > 0) emptyReads.current = 0;
      if (pendingApplied.current === appliedAtStart) setPending(next.pending);
      setFailed(null);
    } catch (error) {
      if (!alive.current || mine !== version.current) return;
      setFailed(errMessage(error) || "The assistant status could not be read.");
    } finally {
      if (mine === version.current) inFlight.current = false;
      if (alive.current && mine === version.current) setBusy(false);
    }
  }, [load]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    // A tick is skipped while a read is still in flight or the window or view is hidden; becoming visible refreshes once.
    const timer = window.setInterval(() => {
      if (inFlight.current || !shown.current || document.visibilityState !== "visible") return;
      void refresh();
    }, pollMs);
    const onVisible = () => {
      if (shown.current && document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh, pollMs]);

  const refreshPending = useCallback(async () => {
    const mine = ++pendingVersion.current;
    pendingInFlight.current = true;
    try {
      const next = await loadPending();
      if (!alive.current || mine !== pendingVersion.current) return;
      pendingApplied.current += 1;
      emptyReads.current = next.length === 0 ? emptyReads.current + 1 : 0;
      setPending(next);
    } catch {
      // The full status read reports a failing assistant; a missed fast read only waits for the next one.
    } finally {
      if (mine === pendingVersion.current) pendingInFlight.current = false;
    }
  }, [loadPending]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (pendingInFlight.current || !shown.current || document.visibilityState !== "visible") return;
      if (emptyReads.current >= PENDING_IDLE_AFTER && ++skippedTicks.current < PENDING_IDLE_EVERY) return;
      skippedTicks.current = 0;
      void refreshPending();
    }, pendingPollMs);
    return () => window.clearInterval(timer);
  }, [refreshPending, pendingPollMs]);

  const send = useCallback(async (p: PendingView, decision: PendingDecision, text?: string) => {
    setAnswering((set) => new Set(set).add(p.id));
    setRefusals(({ [p.id]: _gone, ...rest }) => rest);
    try {
      await answer(p.id, decision, text);
      if (!alive.current) return;
      setOpen((current) => (current?.id === p.id ? null : current));
      opener.current?.focus();
    } catch (error) {
      if (alive.current) setRefusals((all) => ({ ...all, [p.id]: errMessage(error) || "The answer was not recorded." }));
    } finally {
      if (alive.current) setAnswering((set) => { const next = new Set(set); next.delete(p.id); return next; });
      void refreshPending();
    }
  }, [answer, refreshPending]);

  const openRequest = (p: PendingView, el: HTMLElement) => {
    opener.current = el;
    setOpen(p);
  };
  const closeRequest = () => {
    setOpen(null);
    opener.current?.focus();
  };

  // The detail of a request picked in the chat's `@` popup: the row in the list now, else one read of the list.
  const shownRequest = useRef(focusRequest);
  useEffect(() => {
    if (!focusRequest || Object.is(shownRequest.current, focusRequest)) return;
    shownRequest.current = focusRequest;
    let stale = false;
    const show = (rows: readonly PendingView[]) => {
      const row = rows.find((p) => p.id === focusRequest.id);
      if (!row || stale) return false;
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setOpen(row);
      return true;
    };
    if (!show(pending)) void loadPending().then(show, () => false);
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest]);

  useEffect(() => {
    const was = shown.current;
    shown.current = visible;
    if (visible && !was) { emptyReads.current = 0; void refresh(); }
  }, [visible, refresh]);

  const lastSignal = useRef(refreshSignal);
  useEffect(() => {
    if (Object.is(lastSignal.current, refreshSignal)) return;
    lastSignal.current = refreshSignal;
    emptyReads.current = 0;
    // A read already running covers the change; a hidden view reads once when it shows again.
    if (inFlight.current || !shown.current || document.visibilityState !== "visible") return;
    void refresh();
  }, [refreshSignal, refresh]);

  // A session of this app began or ended work: what keryx says of it is old.
  const signals = useSessionSignals(signalChannel);
  const lastSignals = useRef(signals);
  useEffect(() => {
    if (lastSignals.current === signals) return;
    lastSignals.current = signals;
    if (inFlight.current || !shown.current || document.visibilityState !== "visible") return;
    void refresh();
  }, [signals, refresh]);

  const created = onOpenSession ? status?.createdSessions : undefined;
  const others = status ? status.sessions.filter((s) => !created?.some((c) => c.sessionId === s.sessionId)) : [];
  const telegram = status ? telegramLine(status.telegram) : null;
  const inChat = chatSlot && chatRequests ? pending.filter((p) => chatRequests.has(p.id)) : [];
  const cardFor = (p: PendingView) => (
    <PendingRequestCard
      key={p.id}
      request={p}
      session={sessionLabelOf(p, status)}
      busy={answering.has(p.id)}
      error={open?.id === p.id ? undefined : refusals[p.id]}
      onOpen={(el) => openRequest(p, el)}
      onAnswer={(decision) => void send(p, decision)}
    />
  );
  const live = open ? pending.find((p) => p.id === open.id) : undefined;
  return (
    <aside className="assistant-side" aria-label="Assistant status">
      <div className="assistant-side-head">
        <h2>Status</h2>
        <Button size="sm" onClick={() => void refresh()} aria-busy={busy}>Refresh</Button>
      </div>
      <div className="assistant-side-body">
        {failed ? (
          <Banner tone="danger" role="alert">
            <span>{failed}</span>{" "}
            <Button size="sm" onClick={() => void refresh()}>Retry</Button>
          </Banner>
        ) : null}
        {!status && !failed ? <p className="settings-row-help"><Spinner label="Reading the assistant status" /> Reading the assistant status</p> : null}
        {status && telegram ? (
          <>
            {created && onOpenSession ? <CreatedSessions sessions={created} pending={pending} signals={signals} onOpen={onOpenSession} /> : null}
            <section className="settings-group" aria-labelledby="assistant-state">
              <h3 id="assistant-state">Background assistant</h3>
              <p className="settings-row-help">
                The process behind Telegram and the inbox. It runs on its own, apart from this chat.
                {onOpenSettings ? <>{" "}<Button size="sm" onClick={onOpenSettings}>Open Assistant settings</Button></> : " Control it in Settings → Assistant."}
              </p>
              <div className="settings-row">
                <div className="settings-row-text">
                  <div className="settings-row-title">Daemon (Telegram, inbox)</div>
                  <div className="settings-row-help">{status.running ? `Running${status.pid !== null ? `, pid ${status.pid}` : ""}` : "Stopped"}</div>
                </div>
                <Badge tone={status.running ? "ok" : "neutral"}>{status.running ? "running" : "stopped"}</Badge>
              </div>
              {status.chatService ? <ChatServiceRow service={status.chatService} /> : null}
              <div className="settings-row">
                <div className="settings-row-text">
                  <div className="settings-row-title">Telegram</div>
                  <div className="settings-row-help">
                    {telegram.label}
                    {telegram.error ? `: ${telegram.error.kind} at ${telegram.error.host}` : ""}
                  </div>
                </div>
              </div>
            </section>
            <section className="settings-group" aria-labelledby="assistant-sessions">
              <h3 id="assistant-sessions">{created ? "Other live sessions" : "Sessions"}</h3>
              {others.length === 0 ? (
                <p className="settings-row-help">No sessions seen.</p>
              ) : (
                <ul className="settings-account-list" aria-label="Live sessions">
                  {others.map((s) => (
                    <li key={s.sessionId} className="settings-row">
                      <div className="settings-row-text">
                        <div className="settings-row-title">{s.name}</div>
                        <div className="settings-row-help">{s.project} · {s.source}</div>
                      </div>
                      <Badge tone={s.pendingCount > 0 ? "warn" : "neutral"}>{s.pendingCount} pending</Badge>
                    </li>
                  ))}
                </ul>
              )}
              <p className="settings-row-help">
                Sources covered: {status.sourcesCovered.length ? status.sourcesCovered.join(", ") : "none"}
              </p>
            </section>
            <section className="settings-group" aria-labelledby="assistant-pending">
              <h3 id="assistant-pending">Pending requests</h3>
              {pending.length === 0 ? (
                <p className="settings-row-help">Nothing is waiting for an answer.</p>
              ) : (
                <ul className="assistant-pending-list" aria-label="Pending requests">
                  {pending.map(cardFor)}
                </ul>
              )}
            </section>
            <AssistantHistory readAt={status} {...(loadHistory ? { load: loadHistory } : {})} />
          </>
        ) : null}
      </div>
      {chatSlot && inChat.length > 0 ? createPortal(
        <ul className="assistant-pending-list" aria-label="Requests from project sessions">{inChat.map(cardFor)}</ul>,
        chatSlot,
      ) : null}
      {open ? (
        <PendingRequestDialog
          request={live ?? open}
          session={sessionLabelOf(live ?? open, status)}
          busy={answering.has(open.id)}
          gone={!live}
          error={refusals[open.id]}
          onAnswer={(decision, text) => void send(live ?? open, decision, text)}
          onClose={closeRequest}
        />
      ) : null}
    </aside>
  );
}
