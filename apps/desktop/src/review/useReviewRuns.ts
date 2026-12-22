import { useCallback, useEffect, useRef, useState } from "react";
import type { DeskRevision, DeskRunKey, DeskRunSnapshot } from "../../../../src/review/desk-run-types";
import { errMessage } from "../lib/format";
import { readRunStatus } from "./runPolling";
import { reviewRun } from "../platform/reviewRuns";

import { runActive } from "../../../../src/review/board-badges";
export { runActive, sameRange } from "../../../../src/review/board-badges";

type ActionError =
  | { kind: "start" | "cancel" | "advance" | "catch-up"; message: string }
  | { kind: "answer"; id: string; questionId: string; message: string };

export type RunObserver = (key: DeskRunKey, revision: DeskRevision, snapshot: DeskRunSnapshot) => void;

/**
 * What became of one `request`: `done` once the CLI answered; `skipped` when it was not sent, because another action
 * was in flight or the read was skipped; `failed` when the CLI refused it (the hook's `error` carries the reason).
 */
export type RunRequestOutcome = "done" | "skipped" | "failed";

export function useReviewRuns(
  cwd: string, key: DeskRunKey, baseSha: string, headSha: string, visible: boolean,
  invoke: typeof reviewRun, onSnapshot?: RunObserver, onAccessLost?: (reason: string) => void, enabled = true,
) {
  const [snapshot, setSnapshot] = useState<DeskRunSnapshot | null>(null);
  const [readError, setReadError] = useState("");
  const [actionError, setActionError] = useState<ActionError | null>(null);
  const [working, setWorking] = useState(false);
  const generation = useRef(0);
  const followers = useRef(new Map<symbol, string>());
  const followedId = useCallback(() => Array.from(followers.current.values()).at(-1), []);
  const [activityLoaded, setActivityLoaded] = useState<string>();
  type PollAction = Exclude<Parameters<typeof reviewRun>[2], { kind: "continue" | "decide" | "readiness" }>;
  const pending = useRef<PollAction["kind"] | null>(null);
  const request = useCallback(async function request(action: PollAction, automatic = false): Promise<RunRequestOutcome> {
    if (!enabled) return "skipped";
    // A mutation can overtake a status read. A stale read must never roll it back.
    if (pending.current && (action.kind === "status" || pending.current !== "status")) return "skipped";
    const activityId = followedId();
    if (action.kind === "status" && activityId && !action.id) action = { ...action, activityId };
    const id = ++generation.current;
    pending.current = action.kind;
    setWorking(action.kind !== "status");
    if (action.kind !== "status") setActionError(null);
    try {
      const next = action.kind === "status" ? await readRunStatus(invoke, cwd, key, action, automatic) : await invoke(cwd, key, action);
      if (!next) return "skipped";
      // Mutations belong to the PR even if its drawer closed while the CLI was working.
      // The board observer checks viewer, repository and revision before updating a badge.
      if (action.kind !== "status") onSnapshot?.(key, { baseSha, headSha }, next);
      if (id !== generation.current) return "done";
      // A read that follows one attempt carries neither the PR's range nor its findings ledger: both are kept.
      setSnapshot(previous => action.kind === "status" && action.activityId && previous?.review && !next.review
        ? { ...next, review: previous.review, ...(previous.ledger && { ledger: previous.ledger }) } : next);
      setActivityLoaded(action.kind === "status" ? action.activityId : undefined);
      setReadError("");
      if (action.kind === "status") {
        setActionError(error => error?.kind === "answer" && !next.runs.some(run =>
          run.id === error.id && (run.pendingQuestion?.id === error.questionId ||
            run.pendingQuestions?.some(question => question.id === error.questionId))) ? null : error);
        onSnapshot?.(key, { baseSha, headSha }, next);
      }
      return "done";
    } catch (cause) {
      if (id !== generation.current) return "failed";
      const message = errMessage(cause);
      if (action.kind === "status") setReadError(message);
      else if (action.kind === "answer") setActionError({ kind: "answer", id: action.id, questionId: action.questionId, message });
      // A new round's or a catch-up's refusal shows where a start's does. Only their "revision has changed" refusal is a
      // moved range (`keryx review advance` / `catch-up`, or the App's catch-up runner, which re-reads the head).
      else setActionError({ kind: action.kind, message });
      if (/^(access|configuration):/i.test(message)) {
        setSnapshot(null);
        if (action.kind === "status") setActionError(null);
      }
      if (/^access:/i.test(message)) onAccessLost?.(message);
      return "failed";
    } finally {
      if (id === generation.current) {
        pending.current = null;
        setWorking(false);
        // A dialog may have opened during a plain history read. Fetch its activity immediately.
        const selected = followedId();
        if (selected && (action.kind !== "status" || selected !== action.activityId)) void request({ kind: "status" });
      }
    }
  }, [cwd, key, baseSha, headSha, invoke, onSnapshot, onAccessLost, followedId, enabled]);

  useEffect(() => {
    setActionError(null);
    void request({ kind: "status" });
    return () => { generation.current++; pending.current = null; };
  }, [request]);

  const follow = useCallback((id: string) => {
    const subscriber = Symbol();
    const previous = followedId();
    followers.current.set(subscriber, id);
    if (previous !== id) void request({ kind: "status" });
    return () => { followers.current.delete(subscriber); };
  }, [request, followedId]);

  const active = !!snapshot?.review?.localReview?.active || (snapshot?.runs.some(runActive) ?? false);
  useEffect(() => {
    if (!active && !visible) return;
    function poll() {
      if (document.visibilityState !== "hidden") void request({ kind: "status" }, true);
    }
    const timer = window.setInterval(poll, active ? 3000 : 15000);
    window.addEventListener("focus", poll);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", poll); };
  }, [active, visible, request]);

  return { activity: { follow, loaded: activityLoaded, error: readError }, runs: snapshot?.runs ?? [], review: snapshot?.review, ledger: snapshot?.ledger,
    loaded: snapshot !== null, error: actionError?.message || readError,
    // A new round or a catch-up refused because the pull request moved again is a moved range too: the board must be re-read.
    staleRange: (!!snapshot?.review && (snapshot.review.headSha !== headSha || snapshot.review.baseSha !== baseSha)) ||
      (!!actionError && ((actionError.kind === "start" && /^stale:/i.test(actionError.message)) ||
      ((actionError.kind === "advance" || actionError.kind === "catch-up") && /^stale: The pull request revision has changed/i.test(actionError.message)))), working, request };
}
