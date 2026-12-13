import { Button } from "../components/Button";
import { useCallback, useEffect, useRef, useState } from "react";
import { type IssueDetail as Detail, type IssueRef, type IssueViewer } from "../../../../src/integrations/issues-contract";
import { errMessage } from "../lib/format";
import { requestIssues } from "../platform/issues";
import { IssueDetail } from "./IssueDetail";
import type { WorkAction } from "./IssueWork";
import { isAccessError } from "./useIssueCollection";

export type IssueOriginRequest = { sessionId: string } | { flowDir: string };
interface Props {
  cwd: string;
  login: string;
  origin: IssueOriginRequest;
  onWork: (action: WorkAction, ref: IssueRef, origin: IssueOriginRequest) => Promise<void>;
  close: () => void;
  /** Label for the empty-state close control; the Issues screen keeps "Back to Issues". */
  closeLabel?: string;
  /** Stage 2 item modal: IssueDetail draws without its side-panel chrome. */
  embedded?: boolean;
  onAccessDenied?: () => void;
  /** The source issue once read (the item modal draws its title and link in its header). */
  onLoaded?: (issue: Detail) => void;
  request?: typeof requestIssues;
}
interface Result { viewer: IssueViewer; issue: Detail | null }

/** Deep link independently of the current board's source, filters, and paginated window. */
export function IssueOriginDetail({ cwd, login, origin, close, closeLabel = "Back to Issues", embedded, onWork, onAccessDenied, onLoaded, request = requestIssues }: Props) {
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [workError, setWorkError] = useState("");
  const [attempt, retry] = useState(0);
  const [busy, setBusy] = useState(false);
  const opening = useRef(false);
  const loseAccess = useCallback((reason: string) => {
    if (isAccessError(reason)) onAccessDenied?.();
    setResult(null); setWorkError(""); setError(reason);
  }, [onAccessDenied]);
  useEffect(() => {
    let live = true;
    setResult(null);
    setError("");
    void request<Result>(cwd, login, "origin", origin).then(value => {
      if (!live) return;
      setResult(value);
      if (value.issue) onLoaded?.(value.issue);
    }).catch(reason => { if (live) loseAccess(errMessage(reason)); });
    return () => { live = false; };
  }, [cwd, login, origin, attempt, loseAccess, request, onLoaded]);
  const row = result?.issue;
  const work = async (action: WorkAction) => {
    if (!row || opening.current) return;
    opening.current = true;
    setBusy(true);
    setWorkError("");
    try {
      await onWork(action, row.ref, origin);
      if (action === "prepare-flow") retry(n => n + 1);
    }
    catch (reason) {
      const message = errMessage(reason);
      if (isAccessError(message)) loseAccess(message);
      else {
        setWorkError(message);
        if (action === "prepare-flow") retry(n => n + 1);
      }
    } finally { opening.current = false; setBusy(false); }
  };
  return <div className="issue-workspace issue-origin">
    {workError && <p role="alert">{workError}</p>}
    {error && <p role="alert">{error} <Button size="sm" onClick={() => retry(n => n + 1)}>Retry</Button></p>}
    {row && result && <IssueDetail cwd={cwd} login={login} viewer={result.viewer} row={row} request={request}
      close={close} onAccessLost={loseAccess} mobile={false} embedded={embedded} verifiedDetail={row} actions={<>
        <Button size="sm" disabled={busy} onClick={() => void work("open-session")}>Open session</Button>
        {"flowDir" in origin || (row.work && row.work.stage !== "none")
          ? <Button size="sm" disabled={busy} onClick={() => void work("open-flow")}>Open Flow</Button>
          : <Button size="sm" disabled={busy} onClick={() => void work("prepare-flow")}>Prepare Flow</Button>}
        {row.work?.canResumePreparation && <Button size="sm" disabled={busy}
          onClick={() => void work("prepare-flow")}>Resume preparation</Button>}
      </>} />}
    {!row && <div className="issues-notice">
      {!error && <p role="status">{result ? "No linked issue was found." : "Loading source issue…"}</p>}
      <Button size="sm" onClick={close}>{closeLabel}</Button>
    </div>}
  </div>;
}
