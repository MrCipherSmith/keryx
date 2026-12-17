import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../components/Button";
import { Badge, Banner } from "../components/Status";
import { Spinner } from "../components/ui";
import { absoluteTime, errMessage, relativeTime } from "../lib/format";
import { assistantStatus, type AssistantStatusView, type AssistantTelegramView } from "../platform/assistant";
import { AssistantHistory, type AssistantHistoryProps } from "./AssistantHistory";

const POLL_MS = 5000;

function telegramLine(telegram: AssistantTelegramView): { label: string; error?: { kind: string; host: string } } {
  if (telegram === "not-configured") return { label: "Not configured" };
  if (telegram === "configured") return { label: "Configured" };
  if (!telegram.lastError) return { label: "Configured" };
  // `config-invalid` is the CLI's kind for a configuration that cannot be used; every other kind is a failed delivery.
  return { label: telegram.lastError.kind === "config-invalid" ? "Configuration invalid" : "Last delivery failed", error: telegram.lastError };
}

export interface AssistantStatusProps {
  /** Reads the status; the platform call unless a test or host gives its own. */
  load?: () => Promise<AssistantStatusView>;
  pollMs?: number;
  /** The view is on screen. A retained, hidden view does not poll; showing it again reads once. */
  visible?: boolean;
  /** Opens Settings → Assistant, where the background assistant is controlled; no link is shown without it. */
  onOpenSettings?: () => void;
  /** Reads the history; the platform call unless a test or host gives its own. */
  loadHistory?: AssistantHistoryProps["load"];
}

/**
 * The side section beside the assistant chat: whether the operator assistant process runs, its Telegram state, the
 * live sessions it sees (with the sources it covers), the requests waiting for an answer and the history of the
 * relayed ones. Read on open, every
 * `pollMs` while the window is visible, and on Refresh. Process control and settings live in Settings → Assistant.
 */
export function AssistantStatus({ load = assistantStatus, pollMs = POLL_MS, visible = true, onOpenSettings, loadHistory }: AssistantStatusProps) {
  const [status, setStatus] = useState<AssistantStatusView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const alive = useRef(true);
  const version = useRef(0);
  const inFlight = useRef(false);
  const shown = useRef(visible);

  const refresh = useCallback(async () => {
    const mine = ++version.current;
    inFlight.current = true;
    setBusy(true);
    try {
      const next = await load();
      if (!alive.current || mine !== version.current) return;
      setStatus(next);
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

  useEffect(() => {
    const was = shown.current;
    shown.current = visible;
    if (visible && !was) void refresh();
  }, [visible, refresh]);

  const telegram = status ? telegramLine(status.telegram) : null;
  const sessionLabel = (sessionId: string) => status?.sessions.find((s) => s.sessionId === sessionId)?.name || sessionId;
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
              <h3 id="assistant-sessions">Sessions</h3>
              {status.sessions.length === 0 ? (
                <p className="settings-row-help">No sessions seen.</p>
              ) : (
                <ul className="settings-account-list" aria-label="Live sessions">
                  {status.sessions.map((s) => (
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
              {status.pending.length === 0 ? (
                <p className="settings-row-help">Nothing is waiting for an answer.</p>
              ) : (
                <ul className="settings-account-list" aria-label="Pending requests">
                  {status.pending.map((p) => (
                    <li key={p.id} className="settings-row">
                      <div className="settings-row-text">
                        <div className="settings-row-title">{p.class} · {p.kind} · {p.tool}</div>
                        <div className="settings-row-help">
                          {p.id} · {sessionLabel(p.sessionId)} · {p.project} · <time dateTime={p.raisedAt} title={absoluteTime(p.raisedAt)}>{relativeTime(p.raisedAt)}</time>
                        </div>
                      </div>
                      <Badge tone="info">{p.status}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <AssistantHistory readAt={status} {...(loadHistory ? { load: loadHistory } : {})} />
          </>
        ) : null}
      </div>
    </aside>
  );
}
