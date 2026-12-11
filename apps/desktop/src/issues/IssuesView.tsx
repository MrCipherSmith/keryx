import { Button } from "../components/Button";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import type { IssueRef } from "../../../../src/integrations/issues-contract";
import type { SessionInfo } from "../acp/types";
import { errMessage } from "../lib/format";
import { listGitHubAccounts, type GitHubAccount } from "../platform/githubAccounts";
import type { requestIssues } from "../platform/issues";
import { IssueOriginDetail, type IssueOriginRequest } from "./IssueOriginDetail";
import { IssuesBoard } from "./IssuesBoard";
import type { WorkAction } from "./IssueWork";

export function IssuesView({cwd, preferred, projectLogin, onWork, onViewerChange, onSettings, origin, onCloseOrigin, sessions, request, readOnly}: {
  origin?: IssueOriginRequest | null; onCloseOrigin?: () => void;
  /** The project's sessions, for the issue work row's session slot. */
  sessions?: readonly SessionInfo[];
  cwd: string; preferred?: string; projectLogin?: string; onSettings: () => void;
  request?: typeof requestIssues | undefined;
  readOnly?: boolean;
  onViewerChange: (login?: string) => void;
  onWork: (login: string, action: WorkAction, issue: IssueRef, flowDir?: string, origin?: IssueOriginRequest) => Promise<void>;
}) {
  const [accounts, setAccounts] = useState<GitHubAccount[]>([]);
  const [chosen, choose] = useState("");
  const [attempt, refresh] = useState(0);
  const [error, setError] = useState("");
  const [accountsLoaded, setLoaded] = useState(false);
  const usesProjectAccount = projectLogin !== undefined;
  useEffect(() => {
    if (usesProjectAccount) return;
    let alive = true;
    setLoaded(false);
    setError("");
    void listGitHubAccounts().then(({accounts}) => {
      if (alive) setAccounts(accounts.filter(account => account.state !== "error"));
    }).catch(reason => {
      if (alive) { setAccounts([]); setError(errMessage(reason)); }
    }).finally(() => { if (alive) setLoaded(true); });
    return () => {alive = false;};
  }, [attempt, preferred, usesProjectAccount]);
  const login = projectLogin ?? accounts.find(a => a.login === chosen)?.login
    ?? accounts.find(a => a.login === preferred)?.login ?? accounts.find(a => a.active)?.login ?? accounts[0]?.login;
  const loaded = usesProjectAccount || accountsLoaded;
  const invalidateWork = useCallback(() => onViewerChange(login), [login, onViewerChange]);
  useLayoutEffect(() => {
    if (usesProjectAccount) return;
    onViewerChange(loaded ? login : "");
    return () => onViewerChange();
  }, [cwd, login, loaded, onViewerChange, usesProjectAccount]);
  return <div className="issues-view">
    {loaded && login && <>{!usesProjectAccount && <label className="issues-account">GitHub account <select value={login} onChange={event => choose(event.target.value)}>
      {accounts.map(account => <option key={account.login}>{account.login}</option>)}
    </select></label>}
      {origin && onCloseOrigin
        ? <IssueOriginDetail key={JSON.stringify([cwd,login,origin])} cwd={cwd} login={login} origin={origin} close={onCloseOrigin} onAccessDenied={invalidateWork} request={request}
            onWork={(action, issue, source) => onWork(login, action, issue, undefined, source)} />
        : <IssuesBoard key={JSON.stringify([cwd,login])} cwd={cwd} login={login} onSettings={onSettings} onAccessDenied={invalidateWork} request={request} readOnly={readOnly} {...(sessions ? {sessions} : {})}
        onWork={(action, issue, flowDir) => onWork(login, action, issue, flowDir)} />}</>}
    {!loaded && <p role="status">Loading GitHub accounts…</p>}
    {loaded && !login && <div role="status"><p>{error || "Connect a GitHub account to view issues."}</p>
      <Button onClick={onSettings}>GitHub settings</Button> <Button onClick={() => refresh(n => n+1)}>Retry</Button></div>}
  </div>;
}
