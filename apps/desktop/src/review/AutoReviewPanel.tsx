import { useEffect, useRef, useState } from "react";
import type { AutoReviewAction, AutoReviewBinding, AutoReviewStatus } from "../../../../src/acp/session-reviews-contract";
import { Button } from "../components/Button";
import { absoluteTime, errMessage } from "../lib/format";
import "./SessionReviewActivity.css";

type Props = {
  sessionId: string;
  viewer: string | undefined;
  busy: boolean;
  read: (sessionId: string) => Promise<{ runs: AutoReviewStatus[] }>;
  actOnRun: (action: AutoReviewAction, binding: AutoReviewBinding) => Promise<void>;
};

const actionLabel = { pause: "Pause", continue: "Continue", stop: "Stop" } as const;
const minutes = (ms: number) => ms === 0 ? "0 min" : ms < 60_000 ? "<1 min" : `${Math.floor(ms / 60_000)} min`;

export function AutoReviewPanel({ sessionId, viewer, busy, read, actOnRun }: Props) {
  const [runs, setRuns] = useState<AutoReviewStatus[]>([]);
  const [readError, setReadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [working, setWorking] = useState(false);
  const pending = useRef(false);
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    let current = true;
    let inFlight = false;
    let reread = false;
    async function load() {
      if (!current) return;
      if (inFlight) { reread = true; return; }
      inFlight = true;
      try {
        const snapshot = await read(sessionId);
        if (!current) return;
        setRuns(snapshot.runs.filter(({ binding }) => binding.sessionId === sessionId &&
          viewer?.toLowerCase() === binding.viewer.toLowerCase()));
        setReadError("");
      } catch (error) {
        if (!current) return;
        setRuns([]);
        setReadError(errMessage(error));
      } finally {
        inFlight = false;
        if (reread) { reread = false; void load(); }
      }
    }
    refresh.current = () => void load();
    const poll = () => { if (document.visibilityState !== "hidden") void load(); };
    void load();
    const timer = busy ? window.setInterval(poll, 4000) : undefined;
    window.addEventListener("focus", poll);
    return () => { current = false; window.clearInterval(timer); window.removeEventListener("focus", poll); };
  }, [sessionId, viewer, busy, read]);

  async function control(action: AutoReviewAction, binding: AutoReviewBinding) {
    if (pending.current) return;
    pending.current = true;
    setWorking(true);
    setActionError("");
    try { await actOnRun(action, binding); }
    catch (failure) { setActionError(errMessage(failure)); }
    finally { pending.current = false; setWorking(false); refresh.current(); }
  }

  if (!runs.length && !readError && !actionError) return null;
  return <section className="session-review-activity session-review-pinned" aria-label="Auto review status">
    {readError && <p role="alert">Auto status unavailable: {readError}</p>}
    {actionError && <p role="alert">{actionError}</p>}
    {runs.map(run => <article className="session-review-item" key={run.binding.reviewId + ":" + run.binding.round}>
      <strong>Auto review · {run.binding.repo} #{run.binding.number} · Round {run.binding.round}</strong>
      <div>{run.state} · Stage: {run.stage} · {run.requests} model requests</div>
      <div>{run.assignments ? `${run.assignments.verified}/${run.assignments.total} verified assignments · ${run.assignments.pending} pending` : "Assignments unavailable"}
        {" · "}{run.coverage ? `${run.coverage.verified}/${run.coverage.total} verified slices` : "Verified coverage unavailable"}
        {" · "}{run.waves === undefined ? "Waves unavailable" : `${run.waves}${run.maxWaves === undefined ? "" : `/${run.maxWaves}`} waves`}</div>
      <div>{minutes(run.elapsedMs)} elapsed · {minutes(run.remainingMs)} left at last check · Deadline {absoluteTime(new Date(run.deadline).toISOString())}</div>
      <div>{run.reportedTokens === undefined ? "Token usage unavailable" : `${run.reportedTokens.toLocaleString()} reported tokens`}
        {run.reservedTokens !== undefined && ` · ${run.reservedTokens.toLocaleString()} reserved`}
        {run.remainingTokens !== undefined && ` · ${run.remainingTokens.toLocaleString()} available under token cap`}</div>
      <div>{run.lastProgressAt === undefined ? "No recorded progress time" : `Last verified progress: ${absoluteTime(new Date(run.lastProgressAt).toISOString())}`}</div>
      {run.reason && <p>{run.reason}</p>}
      {run.actions.map(action => <Button key={action} type="button" size="sm" disabled={working || (action === "continue" && busy)}
        onClick={() => void control(action, run.binding)}>{actionLabel[action]}</Button>)}
    </article>)}
  </section>;
}
