import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../components/Button";
import { Badge, Banner } from "../components/Status";
import { Spinner } from "../components/ui";
import { absoluteTime, relativeTime } from "../lib/format";
import { assistantStatus, type AssistantStatusView, type AssistantTelegramView } from "../platform/assistant";

const POLL_MS = 5000;

function telegramLine(telegram: AssistantTelegramView): { label: string; error?: { kind: string; host: string } } {
  if (telegram === "not-configured") return { label: "Not configured" };
  if (telegram === "configured") return { label: "Configured" };
  return telegram.lastError ? { label: "Last delivery failed", error: telegram.lastError } : { label: "Configured" };
}

interface Props {
  /** Reads the status; the platform call unless a test or host gives its own. */
  load?: () => Promise<AssistantStatusView>;
  pollMs?: number;
}

/**
 * The global, read-only Assistant view: whether the operator assistant runs, its Telegram state, the live sessions it
 * sees and the requests waiting for an answer. Chat, settings and rights editing belong to a later phase (A3).
 */
export function AssistantView({ load = assistantStatus, pollMs = POLL_MS }: Props) {
  const [status, setStatus] = useState<AssistantStatusView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const alive = useRef(true);
  const version = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++version.current;
    setBusy(true);
    try {
      const next = await load();
      if (!alive.current || mine !== version.current) return;
      setStatus(next);
      setFailed(null);
    } catch (error) {
      if (!alive.current || mine !== version.current) return;
      setFailed(error instanceof Error && error.message ? error.message : "The assistant status could not be read.");
    } finally {
      if (alive.current && mine === version.current) setBusy(false);
    }
  }, [load]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const timer = window.setInterval(() => void refresh(), pollMs);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
    };
  }, [refresh, pollMs]);

  const telegram = status ? telegramLine(status.telegram) : null;
  return (
    <div className="settings-view assistant-view">
      <div className="settings-head">
        <h1>Assistant</h1>
        <Button size="sm" onClick={() => void refresh()} aria-busy={busy}>Refresh</Button>
      </div>
      <div className="settings-content">
        <div className="settings-panel">
          <p className="settings-row-help">Read-only. Chat, settings and rights editing arrive in a later phase.</p>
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
                <h2 id="assistant-state">Assistant</h2>
                <div className="settings-row">
                  <div className="settings-row-text">
                    <div className="settings-row-title">Process</div>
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
                <h2 id="assistant-sessions">Sessions</h2>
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
                <h2 id="assistant-pending">Pending requests</h2>
                {status.pending.length === 0 ? (
                  <p className="settings-row-help">Nothing is waiting for an answer.</p>
                ) : (
                  <ul className="settings-account-list" aria-label="Pending requests">
                    {status.pending.map((p) => (
                      <li key={p.id} className="settings-row">
                        <div className="settings-row-text">
                          <div className="settings-row-title">{p.class} · {p.kind} · {p.tool}</div>
                          <div className="settings-row-help">
                            {p.project} · <time dateTime={p.raisedAt} title={absoluteTime(p.raisedAt)}>{relativeTime(p.raisedAt)}</time>
                          </div>
                        </div>
                        <Badge tone="info">{p.status}</Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
