import { Button } from "../components/Button";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Dialog, Spinner } from "../components/ui";
import { Icon } from "../components/Icon";
import { absoluteTime } from "../lib/format";
import type { ReviewWatcherAction, ReviewWatcherKey, ReviewWatcherSnapshot } from "../platform/reviewWatcher";
import type { GitHubWatcher, WatcherActionObserver } from "../github/pulls";

/**
 * The PR watcher's toolbar button and dialog. The state read (and its cadence) is the GitHub layer's `watcher`, keyed
 * by `target`; this component keeps the dialog, the interval draft and its own actions' progress and errors.
 */
type Props = { target: ReviewWatcherKey | null; watcher: GitHubWatcher; active?: boolean };

function watcherState(snapshot: ReviewWatcherSnapshot | null, error: string) {
  if (error) return "Status unavailable";
  if (!snapshot) return "Checking…";
  if (snapshot.state === "disabled") return "Off";
  if (snapshot.state === "paused") return "Paused";
  if (!snapshot.installed) return "Needs repair";
  if (snapshot.lastError) return "Poll failed";
  return "Watching";
}

function Timestamp({ value }: { value: string | null }) {
  return value ? <time dateTime={value}>{absoluteTime(value)}</time> : <>Never</>;
}

export function ReviewWatcher({ target, watcher, active = true }: Props) {
  const [open, setOpen] = useState(false);
  const snapshot = watcher.status;
  const readError = watcher.error ?? "";
  const [actionError, setActionError] = useState("");
  const [draftMinutes, setDraftMinutes] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const { request: send, reload, setDialogOpen } = watcher;

  useEffect(() => { if (!active) setOpen(false); }, [active]);
  // The open dialog has the layer read the state every 15 s instead of 60 s.
  useEffect(() => { setDialogOpen(open && active); }, [open, active, setDialogOpen]);
  useEffect(() => () => setDialogOpen(false), [setDialogOpen]);

  const actions = useMemo<WatcherActionObserver>(() => ({
    started: () => { setWorking(true); setActionError(""); },
    succeeded: () => setDraftMinutes(null),
    failed: setActionError,
    settled: () => setWorking(false),
  }), []);
  const request = useCallback((action: ReviewWatcherAction) => send(action, actions), [send, actions]);

  const label = watcherState(snapshot, readError);
  const configured = snapshot && snapshot.state !== "disabled";
  const minutes = draftMinutes ?? String(snapshot?.intervalMinutes ?? 5);
  const value = Number(minutes);
  const valid = Number.isInteger(value) && value >= 1 && value <= 1440;
  const canConfigure = !!target && !!snapshot;
  const applyInterval = () => void request({ kind: "enable", intervalMinutes: value });
  const running = snapshot?.state === "enabled";
  return <>
    <Button size="sm" aria-haspopup="dialog" aria-label={'PR watcher · ' + label} title={'PR watcher · ' + label} onClick={() => {
      setOpen(true); reload();
    }}><Icon name="clock" size={14} /> <span className="toolbar-label">PR watcher</span> <span className="watcher-indicator">{label}</span></Button>
    {active && open && createPortal(<Dialog title="PR watcher" icon="clock" width={500} onClose={() => setOpen(false)} focusRoot
      footer={<Button onClick={() => setOpen(false)}>Close</Button>}>
      <div className="review-watcher" data-review-board-dialog>
        <p>{target ? <><strong>{target.repo}</strong> · {target.viewer}</> : "Local schedule for this project"}</p>
        {(!snapshot && !readError) && <span role="status"><Spinner /> Checking schedule…</span>}
        {readError && <div className="watcher-notice" role="alert">{readError} <button className="link-btn"
          onClick={reload}>Retry status</button></div>}
        {snapshot && <>
          <dl className="watcher-facts">
            <dt>Status</dt><dd>{label}</dd>
            {snapshot.timer && <><dt>Host</dt><dd>{snapshot.timer.host} · {snapshot.timer.backend}</dd></>}
            {configured && <>
              <dt>Schedule</dt><dd>Every {snapshot.intervalMinutes} {snapshot.intervalMinutes === 1 ? "minute" : "minutes"}</dd>
              <dt>System timer</dt><dd>{snapshot.installed ? "Loaded" : "Unloaded"}</dd>
              <dt>Last attempt</dt><dd><Timestamp value={snapshot.lastAttemptAt} /></dd>
              <dt>Last successful poll</dt><dd><Timestamp value={snapshot.lastSuccessAt} /></dd>
            </>}
          </dl>
          {target && snapshot.lastError && <p className="watcher-notice" role="status">Last poll error · {snapshot.lastError}</p>}
          {target && snapshot.recoveryWarning && <p className="watcher-notice" role="status">{snapshot.recoveryWarning}</p>}
          {!target && <p>Reconnect to GitHub to manage the interval and view PR activity.</p>}
          {canConfigure && <p>{snapshot.state === "paused"
            ? "Resuming starts a fresh baseline. Changes made during the pause are skipped."
            : snapshot.timer?.backend === "systemd"
              ? "Runs on the project host even after you quit Desktop. The next interval starts when the current poll and its review workers finish."
              : "Checks PRs while the project host is awake and you are signed in, even after you quit Desktop."}</p>}
          <div className="watcher-controls">
            {canConfigure && snapshot.state !== "paused" && <label>Poll interval (minutes)
              <input type="number" className="input" min={1} max={1440} step={1} value={minutes}
                onChange={e => setDraftMinutes(e.target.value)} disabled={working} />
            </label>}
            {canConfigure && snapshot.state === "disabled" && <Button variant="primary" disabled={!valid || working}
              onClick={applyInterval}>Enable watcher</Button>}
            {canConfigure && running && (!snapshot.installed || value !== snapshot.intervalMinutes) && <Button disabled={!valid || working} onClick={applyInterval}>{snapshot.installed ? "Save interval" : "Restore timer"}</Button>}
            {running && <Button disabled={working} onClick={() => void request({ kind: "pause" })}>Pause watcher</Button>}
            {canConfigure && snapshot.state === "paused" && <Button variant="primary" disabled={working}
              onClick={() => void request({ kind: "resume" })}>Resume watcher</Button>}
          </div>
          {!valid && canConfigure && <p role="alert">Enter a whole number from 1 to 1440 minutes.</p>}
          {actionError && <p className="watcher-notice" role="alert">{actionError}</p>}
          {target && configured && <section className="watcher-history" aria-label="Recent PR activity">
            <h3>Recent PR activity</h3>
            {snapshot.historyAvailable === false ? <p>Reconnect to GitHub to view PR activity.</p> :
              snapshot.events.length ? <ol>{snapshot.events.map((event, i) => <li key={event.at + event.kind + event.number + i}>
              <span><strong>#{event.number}</strong> {event.description}</span><Timestamp value={event.at} />
            </li>)}</ol> : <p>{snapshot.lastSuccessAt ? "No changes recorded yet." : "The first complete poll establishes the baseline."}</p>}
          </section>}
        </>}
      </div>
    </Dialog>, document.body)}
  </>;
}
