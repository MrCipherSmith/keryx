// The parts of a subagent's detail that only a managed child has (child channel §8): its facts, brief, last
// report, keryx's signals, and the operator's controls. Everything a child wrote is shown as plain text.

import { useState, type ReactNode } from "react";
import { CHILD_LOG, CHILD_RESUME_COMMAND, CHILD_SEND, CHILD_STOP, type ChildBrief, type ChildEnvelope, type ChildLogEntry } from "../acp/types";
import { Icon } from "../components/Icon";
import { Dialog } from "../components/ui";
import type { Subagent } from "./activity";
import {
  branchState,
  childHandle,
  criteriaRows,
  formatCost,
  isMessageableChild,
  isStoppedChild,
  liveLogStart,
  prependChildLog,
  readChildLog,
  sendOutcome,
  signalLines,
  stopOutcome,
} from "./children";
import { visibleProse, visibleText } from "./toolInput";
import "./ChildPanel.css";

/** What the child views need from keryx and the app. */
export interface ChildApi {
  request<T>(method: string, params?: unknown): Promise<T>;
  extensions: readonly string[];
  /** Opens the resume command in a terminal tab; absent where the app has no terminal (remote, browser). */
  continueInTerminal?: (sessionId: string, runId: string, title: string) => Promise<void>;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** How many older entries one request asks for. */
export const CHILD_LOG_PAGE = 100;

export function TierBadge({ tier }: { tier: Subagent["tier"] }) {
  if (!tier) return null;
  return (
    <span
      className={`badge child-tier tier-${tier}`}
      title={tier === "gated" ? "Each permission request goes to keryx's gate" : "May read and edit files in its worktree; commands that change anything are denied"}
    >
      {tier}
    </span>
  );
}

/** Tier, branch, commits ahead, uncommitted flag, turns, queue and cost, in one line of facts. */
export function ChildFacts({ agent }: { agent: Subagent }) {
  const facts: Array<[string, ReactNode]> = [];
  if (agent.agentId) facts.push(["Agent", agent.agentId]);
  if (agent.branch !== undefined) facts.push(["Branch", agent.branch === null ? "session directory" : <code key="b">{visibleText(agent.branch)}</code>]);
  const state = branchState(agent);
  if (state) facts.push(["Commits", state]);
  if (agent.turns !== undefined) facts.push(["Turns", String(agent.turns)]);
  if (agent.queued) facts.push(["Queued", String(agent.queued)]);
  if (agent.cost !== undefined) facts.push(["Cost", formatCost(agent.cost)]);
  if (!facts.length) return null;
  return (
    <dl className="child-facts" data-child-facts={agent.id}>
      {facts.map(([k, v]) => (
        <div key={k} className="child-fact">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ChildBriefView({ brief }: { brief: ChildBrief }) {
  const out = brief.scope?.paths_out ?? [];
  return (
    <details className="child-brief" open data-child-brief>
      <summary className="tool-label">Brief</summary>
      <div className="child-brief-title">
        <strong>{visibleProse(brief.title)}</strong>
        {brief.role ? <span className="badge badge-neutral">{brief.role}</span> : null}
        {brief.deliverable.kind ? <span className="badge badge-neutral">{brief.deliverable.kind}</span> : null}
      </div>
      <div className="child-text">{visibleProse(brief.objective)}</div>
      {out.length ? <div className="field-hint">Out of scope: {out.map(visibleText).join(", ")}</div> : null}
      {brief.constraints?.length ? (
        <ul className="child-list">
          {brief.constraints.map((c, i) => <li key={i}>{visibleProse(c)}</li>)}
        </ul>
      ) : null}
    </details>
  );
}

const STATUS_TONE: Record<string, string> = { met: "ok", not_applicable: "muted", partial: "warn", not_started: "muted", not_met: "bad" };

/** The last report: its status and summary, and every acceptance criterion with its status. */
export function ChildReportView({ brief, envelope }: { brief?: ChildBrief; envelope: ChildEnvelope }) {
  const report = envelope.report;
  const rows = criteriaRows(brief, report);
  return (
    <section className="child-report" data-child-report={envelope.turn} aria-label={`Report of turn ${envelope.turn}`}>
      <div className="child-report-head">
        <span className="tool-label">Last report · turn {envelope.turn}</span>
        {report ? <span className={`badge child-status status-${report.status.toLowerCase()}`}>{report.status}</span> : <span className="badge child-status status-invalid">no valid report</span>}
        {envelope.kind !== "turn" ? <span className="badge badge-neutral">{envelope.kind}</span> : null}
      </div>
      {report ? <div className="child-text">{visibleProse(report.summary)}</div> : null}
      {!report && envelope.report_errors?.length ? (
        <ul className="child-list field-error">
          {envelope.report_errors.map((e, i) => <li key={i}>{visibleProse(e)}</li>)}
        </ul>
      ) : null}
      {rows.length ? (
        <table className="child-criteria">
          <thead>
            <tr><th scope="col">Criterion</th><th scope="col">Status</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} data-criterion={r.id} data-status={r.status}>
                <td>
                  <span className="child-criterion-id">{r.id}</span> {r.text ? visibleProse(r.text) : null}
                  {r.evidence ? <div className="field-hint child-evidence">{visibleProse(r.evidence)}</div> : null}
                </td>
                <td><span className={`child-criterion-status tone-${STATUS_TONE[r.status] ?? "muted"}`}>{r.status.replace(/_/g, " ")}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {report?.questions.length ? (
        <div className="child-questions">
          <div className="tool-label">Questions</div>
          <ul className="child-list">
            {report.questions.map((q) => <li key={q.id}><span className="child-criterion-id">{q.id}</span> {visibleProse(q.question)}</li>)}
          </ul>
        </div>
      ) : null}
      {report?.blockers.length ? (
        <div className="child-blockers">
          <div className="tool-label">Blockers</div>
          <ul className="child-list">
            {report.blockers.map((b, i) => <li key={i}><span className="badge badge-neutral">{b.type}</span> {visibleProse(b.message)}</li>)}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

/** What keryx measured and why the turn went to the parent, if it did. */
export function ChildSignals({ envelope }: { envelope: ChildEnvelope }) {
  const lines = signalLines(envelope);
  const e = envelope.escalation;
  const m = envelope.measured;
  return (
    <section className="child-signals" data-child-signals aria-label="Signals">
      <div className="tool-label">Signals</div>
      <div className="field-hint">
        {[`${m.files_changed} file${m.files_changed === 1 ? "" : "s"} changed`, m.commit ? `commit ${m.commit.slice(0, 9)}` : null,
          `${m.tool_calls} tool call${m.tool_calls === 1 ? "" : "s"}`, m.permission_requests ? `${m.permission_requests} permission request${m.permission_requests === 1 ? "" : "s"}` : null]
          .filter(Boolean).join(" · ")}
      </div>
      {lines.length ? (
        <ul className="child-list child-signal-lines">
          {lines.map((l, i) => <li key={i}>{visibleProse(l)}</li>)}
        </ul>
      ) : <div className="field-hint">Nothing unusual.</div>}
      {e.escalated ? (
        <div className="field-hint" data-escalated>
          Sent to the session agent: {e.reasons.map((r) => r.replace(/_/g, " ")).join(", ")}
          {e.auto_continued_turns > 0 ? ` (after ${e.auto_continued_turns} turn${e.auto_continued_turns === 1 ? "" : "s"} keryx continued by itself)` : ""}
        </div>
      ) : <div className="field-hint">keryx continued the child by itself.</div>}
    </section>
  );
}

/** The operator's message box and stop button (§7.3 `_keryx/child_send`, `_keryx/child_stop`). */
export function ChildControls({ agent, sessionId, api }: { agent: Subagent; sessionId: string; api: ChildApi }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const canSend = api.extensions.includes(CHILD_SEND) && isMessageableChild(agent);
  const canStop = api.extensions.includes(CHILD_STOP) && isMessageableChild(agent);
  if (!canSend && !canStop && !note) return null;
  const handle = childHandle(agent);

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setNote(null);
    try {
      const outcome = sendOutcome(await api.request<unknown>(CHILD_SEND, { sessionId, runId: agent.id, text: body }));
      setNote(outcome);
      if (outcome.ok) setText("");
    } catch (e) {
      setNote({ ok: false, text: `Could not send: ${errText(e)}` });
    } finally {
      setSending(false);
    }
  };
  const stop = async () => {
    setConfirmStop(false);
    setNote(null);
    try {
      setNote(stopOutcome(await api.request<unknown>(CHILD_STOP, { sessionId, runId: agent.id })));
    } catch (e) {
      setNote({ ok: false, text: `Could not stop: ${errText(e)}` });
    }
  };

  return (
    <div className="child-controls" data-child-controls={agent.id}>
      {canSend ? (
        <>
          <label className="tool-label" htmlFor={`child-msg-${agent.id}`}>Message to {handle}</label>
          <textarea
            id={`child-msg-${agent.id}`}
            className="input child-message"
            rows={3}
            value={text}
            placeholder={agent.status === "idle" ? "Starts its next turn" : "Waits in its queue until the current turn ends"}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void send();
              }
            }}
          />
        </>
      ) : null}
      <div className="child-actions">
        {canSend ? (
          <button className="btn btn-sm btn-primary" disabled={!text.trim() || sending} onClick={() => void send()}>
            Send
          </button>
        ) : null}
        {canStop ? (
          <button className="btn btn-sm" onClick={() => setConfirmStop(true)}>
            Stop
          </button>
        ) : null}
      </div>
      {note ? <div className={note.ok ? "field-hint" : "field-error"} role={note.ok ? "status" : "alert"}>{note.text}</div> : null}
      {confirmStop ? (
        <Dialog
          title={`Stop ${handle}?`}
          icon="alert"
          tone="warn"
          width={420}
          onClose={() => setConfirmStop(false)}
          footer={
            <>
              <button className="btn" onClick={() => setConfirmStop(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={() => void stop()}>Stop</button>
            </>
          }
        >
          <p className="field-hint">Its running turn is ended, a permission request it waits on is withdrawn and its queued messages are dropped. Its branch and commits stay.</p>
        </Dialog>
      ) : null}
    </div>
  );
}

/** "Continue in terminal" for a stopped child: the vendor command that resumes its session, at the operator's choice. */
export function ContinueInTerminal({ agent, sessionId, api }: { agent: Subagent; sessionId: string; api: ChildApi }) {
  const [error, setError] = useState<string | null>(null);
  const open = api.continueInTerminal;
  if (!open || !isStoppedChild(agent) || !api.extensions.includes(CHILD_RESUME_COMMAND)) return null;
  return (
    <>
      <button
        className="btn btn-sm"
        data-continue-terminal={agent.id}
        title="Open the agent's own CLI on this child's session, in a terminal tab"
        onClick={() => {
          setError(null);
          open(sessionId, agent.id, childHandle(agent)).catch((e: unknown) => setError(`Could not open the terminal: ${errText(e)}`));
        }}
      >
        <Icon name="terminal" size={13} /> Continue in terminal
      </button>
      {error ? <div className="field-error" role="alert">{error}</div> : null}
    </>
  );
}

/** Older feed entries, read from the child's record on request (`_keryx/child_log`), shown before the live feed. */
export function ChildOlderEntries({ agent, sessionId, api, render }: { agent: Subagent; sessionId: string; api: ChildApi; render: (e: ChildLogEntry) => ReactNode }) {
  const [older, setOlder] = useState<ChildLogEntry[]>([]);
  const [more, setMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!api.extensions.includes(CHILD_LOG)) return null;
  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const params: Record<string, unknown> = { sessionId, runId: agent.id, limit: CHILD_LOG_PAGE };
      // The first page ends where the live feed starts, when its entries carry their line number.
      const before = older.length ? older[0]!.seq : liveLogStart(agent.entries);
      if (before !== undefined) params.before = before;
      const page = readChildLog(await api.request<unknown>(CHILD_LOG, params));
      setOlder((held) => prependChildLog(held, page.entries, agent.entries));
      setMore(page.more);
    } catch (e) {
      setError(`Could not load older entries: ${errText(e)}`);
    } finally {
      setLoading(false);
    }
  };
  return (
    <div className="child-older" data-child-older={agent.id}>
      {more ? (
        <button className="btn btn-sm btn-ghost" disabled={loading} onClick={() => void load()}>
          {loading ? "Loading…" : older.length ? "Load more" : "Load older entries"}
        </button>
      ) : <div className="field-hint">Start of the record.</div>}
      {error ? <div className="field-error" role="alert">{error}</div> : null}
      {older.map((e) => <div key={e.seq} data-seq={e.seq}>{render(e)}</div>)}
      {older.length ? <div className="child-older-end field-hint" role="separator">Live feed</div> : null}
    </div>
  );
}
