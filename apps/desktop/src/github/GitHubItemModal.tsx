import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { issueKey, type IssueDetail as IssueDetailData, type IssueRef, type IssueSummary, type IssueViewer } from "../../../../src/integrations/issues-contract";
import type { ReviewAttemptSummary } from "../../../../src/review/review-entity";
import { Button, IconButton } from "../components/Button";
import { Icon } from "../components/Icon";
import { Badge, Banner } from "../components/Status";
import { useToast } from "../components/Toasts";
import { Dialog, EmptyState, Spinner } from "../components/ui";
import { IssueDetail, type WorkAction } from "../issues/IssueDetail";
import { IssueOriginDetail, type IssueOriginRequest } from "../issues/IssueOriginDetail";
import { issueName } from "../issues/model";
import { isAccessError, type IssuesSnapshot } from "../issues/useIssueCollection";
import { copyText, errMessage } from "../lib/format";
import { openExternal, type FlowCard } from "../platform/commands";
import type { ProjectGitHubAccount, SshGitHubAccounts } from "../platform/githubAccounts";
import { requestIssues as defaultRequestIssues, type requestIssues } from "../platform/issues";
import type { reviewRun } from "../platform/reviewRuns";
import { SshGitHubBrowsingUnavailable, SshGitHubUnavailable, type SshGitHubBrowsing } from "../project/GitHubSettings";
import { ReviewDetail, type ReviewIntent } from "../review/ReviewDetail";
import type { ReviewLaunchModel } from "../review/ReviewLaunchDialog";
import { STATE_LABEL } from "../review/model";
import type { ReviewBoardSnapshot, ReviewCard } from "../review/types";
import type { SessionMark } from "../session/reducer";
import {
  useGitHubWorkspace,
  type GitHubItemRef,
  type GitHubListContext,
  type GitHubOpenedItem,
  type GitHubReason,
} from "./workspace";
import "./GitHubItemModal.css";

export interface GitHubItemModalProps {
  cwd: string;
  hasSession: boolean;
  /** Prefill the shown session's draft and close (AC17). */
  onMention(url: string): void;
  onChooseAccount(): void;
  /** Close the modal, then open Reviews for this PR (§7.4 "Open in Reviews"). */
  onOpenInReviews?: ((target: { repo: string; repositoryId: string; viewer: string; number: number }, intent?: ReviewIntent) => void) | undefined;
  onOpenSession?: ((card: ReviewCard) => void) | undefined;
  onOpenFlow?: ((dir: string) => void) | undefined;
  flows?: readonly FlowCard[];
  reviewModels?: readonly ReviewLaunchModel[];
  sessionMarks?: Readonly<Record<string, SessionMark>> | undefined;
  savedAttempt?: ((card: ReviewCard) => ReviewAttemptSummary | undefined) | undefined;
  onOpenReviewSession?: ((id: string) => Promise<void>) | undefined;
  runCommand?: typeof reviewRun;
  requestIssues?: typeof requestIssues;
  /** Issue work from App's `issueWork.run` (issue and issue-origin bodies). */
  onIssueWork(action: WorkAction, ref: IssueRef, origin?: IssueOriginRequest, flowDir?: string): Promise<void>;
  issueLogin: string | null;
  viewOnly?: boolean;
  ssh?: SshGitHubAccounts | undefined;
  browsing?: SshGitHubBrowsing | undefined;
  githubAccount?: ProjectGitHubAccount | null;
}

function prUrl(repo: string, number: number) {
  return `https://github.com/${repo}/pull/${number}`;
}

function prStateLabel(card: ReviewCard) {
  if (card.state === "open" && card.draft) return STATE_LABEL.draft;
  return STATE_LABEL[card.state === "merged" ? "merged" : card.state === "closed" ? "closed" : "open"];
}

function findPr(snapshot: ReviewBoardSnapshot | null, repo: string, number: number) {
  if (!snapshot) return null;
  if (snapshot.repo.toLowerCase() !== repo.toLowerCase()) return null;
  return snapshot.cards.find(card => card.number === number) ?? null;
}

function findIssue(snapshot: IssuesSnapshot | null, ref: IssueRef) {
  return snapshot?.rows.find(row => issueKey(row.issue.ref) === issueKey(ref))?.issue ?? null;
}

function reasonScreen(
  reason: GitHubReason | null,
  opts: {
    url?: string | undefined;
    onChooseAccount: () => void;
    ssh?: SshGitHubAccounts | undefined;
    browsing?: SshGitHubBrowsing | undefined;
    account?: ProjectGitHubAccount | null;
  },
): ReactNode {
  if (!reason) return null;
  if (reason === "no-repository") {
    return <EmptyState title="This project has no GitHub repository." icon="pr" actions={opts.url
      ? <Button onClick={() => void openExternal(opts.url!)}>Open on GitHub</Button> : undefined} />;
  }
  if (reason === "skipped" || reason === "no-account") {
    return <EmptyState title="GitHub is not connected" icon="user"
      actions={<Button onClick={opts.onChooseAccount}>Choose an account</Button>} />;
  }
  if (reason === "ssh-host-unavailable" && opts.ssh) {
    return <SshGitHubUnavailable ssh={opts.ssh} account={opts.account ?? null} onSettings={opts.onChooseAccount} />;
  }
  if (reason === "ssh-browsing-unavailable" && opts.browsing) {
    return <SshGitHubBrowsingUnavailable browsing={opts.browsing} onSettings={opts.onChooseAccount} />;
  }
  return <EmptyState title="GitHub is not connected" icon="user"
    actions={<Button onClick={opts.onChooseAccount}>Choose an account</Button>} />;
}

function listIndex(list: GitHubListContext | undefined, item: GitHubItemRef) {
  if (!list) return -1;
  return list.items.findIndex(candidate => sameItem(candidate, item));
}

function sameItem(a: GitHubItemRef, b: GitHubItemRef) {
  if (a.kind !== b.kind) return false;
  if (a.kind === "pr" && b.kind === "pr") return a.repo.toLowerCase() === b.repo.toLowerCase() && a.number === b.number;
  if (a.kind === "issue" && b.kind === "issue") return issueKey(a.ref) === issueKey(b.ref);
  if (a.kind === "issue-origin" && b.kind === "issue-origin") return JSON.stringify(a.origin) === JSON.stringify(b.origin);
  return false;
}

/** Spec §7.7: one PR or issue over any module; PermissionDialog / AskUserDialog stay later in the tree. */
export function GitHubItemModal(props: GitHubItemModalProps) {
  const github = useGitHubWorkspace();
  if (!github.opened) return null;
  // Not keyed by the item: stepping with arrows must keep the Dialog (its focus trap and opener) mounted. The body is keyed.
  return <GitHubItemModalOpen opened={github.opened} {...props} />;
}

function GitHubItemModalOpen({
  opened, cwd, hasSession, onMention, onChooseAccount, onOpenInReviews, onOpenSession, onOpenFlow, flows = [],
  reviewModels, sessionMarks, savedAttempt, onOpenReviewSession, runCommand, requestIssues: issueRequest = defaultRequestIssues,
  onIssueWork, issueLogin, viewOnly, ssh, browsing, githubAccount,
}: GitHubItemModalProps & { opened: GitHubOpenedItem }) {
  const github = useGitHubWorkspace();
  const toast = useToast();
  const { item, list } = opened;
  const index = listIndex(list, item);
  const canStep = !!list && index >= 0;
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const itemKey = JSON.stringify(item);

  // issue-origin on an SSH project reading through this computer uses reviewConnected (§7.4); PR/issue use connected.
  const gateOk = item.kind === "issue-origin" && github.account.localBrowsing
    ? github.reviewConnected
    : github.connected;
  const gateReason = item.kind === "issue-origin" && github.account.localBrowsing
    ? github.reviewReason
    : github.reason;

  const snapshot = github.pulls.snapshot;
  const pullsLoading = github.pulls.loading;
  const prCard = item.kind === "pr" ? findPr(snapshot, item.repo, item.number) : null;
  const prMissing = item.kind === "pr" && !pullsLoading && !prCard;
  const prNotice = prMissing
    ? (snapshot && snapshot.repo.toLowerCase() === item.repo.toLowerCase()
      ? `#${item.number} is not in the current list of ${snapshot.repo}: its state may be filtered out.`
      : snapshot
        ? `${item.repo}#${item.number} is not in a repository this board shows (${snapshot.repositories.join(", ") || snapshot.repo}).`
        : `${item.repo}#${item.number} is not in the current pull request list.`)
    : "";

  // An issue: the layer's snapshot when it holds the row, else one read of the issue itself; never a placeholder row.
  const snapshotIssue = item.kind === "issue" ? findIssue(github.issues.snapshot, item.ref) : null;
  const [fetched, setFetched] = useState<{ key: string; issue?: IssueDetailData; viewer?: IssueViewer; error?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const invalidateIssues = github.issues.board.invalidate;
  const needsFetch = item.kind === "issue" && gateOk && !!issueLogin && !snapshotIssue;
  const issueRef = item.kind === "issue" ? item.ref : null;
  useEffect(() => {
    if (!needsFetch || !issueRef || !issueLogin) return;
    let live = true;
    const key = itemKey;
    void issueRequest<{ viewer: IssueViewer; issue: IssueDetailData }>(cwd, issueLogin, "detail", { ref: issueRef }).then(result => {
      if (!live) return;
      if (issueKey(result.issue.ref) !== issueKey(issueRef)) { invalidateIssues("access: The issue or GitHub account changed."); return; }
      setFetched({ key, issue: result.issue, viewer: result.viewer });
    }).catch(reason => {
      if (!live) return;
      const message = errMessage(reason);
      if (isAccessError(message)) invalidateIssues(message);
      else setFetched({ key, error: message });
    });
    return () => { live = false; };
  }, [needsFetch, itemKey, issueRef, issueLogin, cwd, issueRequest, invalidateIssues, attempt]);
  const fetchedNow = fetched?.key === itemKey ? fetched : null;
  const issueRow: IssueSummary | null = item.kind === "issue" ? (snapshotIssue ?? fetchedNow?.issue ?? null) : null;

  // The issue-origin body reports the issue it loaded, for the header (its title and link).
  const [originLoaded, setOriginLoaded] = useState<{ key: string; issue: IssueDetailData } | null>(null);
  // Stable: IssueOriginDetail and IssueDetail re-read when these change, and a load updates this component.
  const onAccountChanged = useCallback(() => invalidateIssues("access: GitHub account changed."), [invalidateIssues]);
  const onAccessLost = useCallback((reason: string) => invalidateIssues(reason), [invalidateIssues]);
  const onOriginLoaded = useCallback((issue: IssueDetailData) => setOriginLoaded({ key: itemKey, issue }), [itemKey]);
  const originIssue = item.kind === "issue-origin" && originLoaded?.key === itemKey ? originLoaded.issue : null;

  const header = useMemo(() => headerFor(item, prCard, issueRow ?? originIssue), [item, prCard, issueRow, originIssue]);
  const url = header.url;
  const copied = copiedUrl !== null && copiedUrl === url;

  function step(delta: number) {
    if (!list || index < 0) return;
    const next = list.items[index + delta];
    if (next) github.open(next, list);
  }

  async function copyLink() {
    if (!url) return;
    const ok = await copyText(url);
    setCopiedUrl(ok ? url : null);
    toast({ level: ok ? "info" : "error", title: ok ? "Link copied" : "Could not copy link" });
  }

  function mention() {
    if (!url || !hasSession) return;
    onMention(url);
    github.closeItem();
  }

  const title = (
    <span className="github-item-modal-title">
      {header.state && <Badge>{header.state}</Badge>}
      <span className="github-item-modal-id">{header.id}</span>
      <span className="github-item-modal-name truncate">{header.title}</span>
      {header.repo && <span className="github-item-modal-repo mono">{header.repo}</span>}
    </span>
  );

  const headerActions = (
    <div className="github-item-modal-actions">
      {canStep && <>
        <IconButton label="Previous in list" disabled={index <= 0} onClick={() => step(-1)}><Icon name="arrowUp" /></IconButton>
        <IconButton label="Next in list" disabled={index >= list!.items.length - 1} onClick={() => step(1)}><Icon name="arrowDown" /></IconButton>
      </>}
      {url && <Button size="sm" onClick={() => void openExternal(url)}>Open on GitHub</Button>}
      {url && <Button size="sm" onClick={() => void copyLink()}>{copied ? "Copied" : "Copy link"}</Button>}
      <IconButton label="Close" onClick={() => github.closeItem()}><Icon name="x" /></IconButton>
    </div>
  );

  const footer = (
    <div className="github-item-modal-foot">
      <span className="grow" />
      <Button size="sm" disabled={!hasSession || !url}
        title={!hasSession ? "Open a session first" : !url ? "No link to mention yet" : "Mention in chat"}
        onClick={mention}>Mention in chat</Button>
    </div>
  );

  let body: ReactNode;
  if (!gateOk) {
    body = reasonScreen(gateReason, {
      url, onChooseAccount, ssh, browsing, account: githubAccount ?? null,
    });
  } else if (item.kind === "pr") {
    if (pullsLoading && !prCard) body = <Spinner label="Loading pull request" />;
    else if (prMissing) {
      body = <Banner tone="warn" className="review-focus-notice" role="status">
        <Icon name="alert" size={15} /><span>{prNotice}</span>
        {url && <Button size="sm" onClick={() => void openExternal(url)}>Open on GitHub</Button>}
      </Banner>;
    } else if (prCard && snapshot) {
      body = <ReviewDetail embedded
        cwd={cwd} repo={snapshot.repo} repositoryId={snapshot.repositoryId} viewer={snapshot.viewer} card={prCard}
        viewOnly={viewOnly} reviewModels={reviewModels} projectFlows={[...flows]} sessionMarks={sessionMarks}
        savedAttempt={savedAttempt?.(prCard)} onOpenReviewSession={onOpenReviewSession}
        onOpenSession={onOpenSession ? () => onOpenSession(prCard) : undefined}
        onOpenInReviews={onOpenInReviews && (() => {
          github.closeItem();
          onOpenInReviews({ repo: snapshot.repo, repositoryId: snapshot.repositoryId, viewer: snapshot.viewer, number: prCard.number });
        })}
        onOpenFlow={onOpenFlow}
        load={github.pulls.board.loadDetail}
        runCommand={runCommand}
        onRunSnapshot={github.pulls.noteRunSnapshot}
        onDiscussionLoaded={github.pulls.noteDiscussion}
        onRefreshBoard={github.pulls.refresh}
        onAccessLost={github.pulls.board.accessLost}
        onClose={() => github.closeItem()}
      />;
    } else body = <Spinner label="Loading pull request" />;
  } else if (item.kind === "issue-origin") {
    body = issueLogin
      ? <IssueOriginDetail embedded closeLabel="Close" cwd={cwd} login={issueLogin} origin={item.origin}
        close={() => github.closeItem()}
        request={issueRequest} onLoaded={onOriginLoaded}
        onWork={(action, ref, origin) => onIssueWork(action, ref, origin)}
        onAccessDenied={onAccountChanged} />
      : reasonScreen(gateReason ?? "no-account", { onChooseAccount, ssh, browsing, account: githubAccount ?? null });
  } else if (item.kind === "issue" && issueRow && issueLogin) {
    const viewer = fetchedNow?.viewer ?? github.issues.snapshot?.viewer ?? { login: issueLogin, host: issueRow.ref.host, nodeId: "" };
    body = <IssueDetail embedded cwd={cwd} login={issueLogin} viewer={viewer} row={issueRow}
      {...(!snapshotIssue && fetchedNow?.issue ? { verifiedDetail: fetchedNow.issue } : {})}
      request={issueRequest}
      close={() => github.closeItem()} mobile={false}
      onAccessLost={onAccessLost}
      actions={<>
        <Button size="sm" onClick={() => void onIssueWork("open-session", issueRow.ref)}>Open session</Button>
        {issueRow.work && issueRow.work.stage !== "none"
          ? <Button size="sm" onClick={() => void onIssueWork("open-flow", issueRow.ref)}>Open Flow</Button>
          : <Button size="sm" onClick={() => void onIssueWork("prepare-flow", issueRow.ref)}>Prepare Flow</Button>}
      </>} />;
  } else if (item.kind === "issue" && fetchedNow?.error) {
    body = <Banner tone="warn" role="alert"><Icon name="alert" size={15} /><span>{fetchedNow.error}</span>
      <Button size="sm" onClick={() => { setFetched(null); setAttempt(n => n + 1); }}>Retry</Button></Banner>;
  } else {
    body = <Spinner label="Loading issue" />;
  }

  return <Dialog size="wide" title={title} onClose={() => github.closeItem()} footer={footer} headerActions={headerActions}
    overlayClassName="github-item-modal-overlay" bodyLabel="Item details"
    onKeyDown={event => {
      if (!canStep || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
      if (ownsArrowKeys(event)) return;
      event.preventDefault();
      step(event.key === "ArrowUp" ? -1 : 1);
    }}>
    <div className="github-item-modal-body" key={itemKey}>{body}</div>
  </Dialog>;
}

/** Arrow stepping yields to a nested dialog and to anything that edits text or picks an option with the arrows. */
function ownsArrowKeys(event: KeyboardEvent<HTMLElement>) {
  const target = event.target;
  if (!(target instanceof Element)) return false;
  if (target.closest('[role="dialog"]') !== event.currentTarget) return true;
  return !!target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])");
}

function headerFor(item: GitHubItemRef, card: ReviewCard | null, issue: IssueSummary | null) {
  if (item.kind === "pr") {
    return {
      state: card ? prStateLabel(card) : "Pull request",
      id: `#${item.number}`,
      title: card?.title ?? "Pull request",
      repo: item.repo,
      url: card?.url ?? prUrl(item.repo, item.number),
    };
  }
  if (item.kind === "issue") {
    return {
      state: issue?.state ?? "Issue",
      id: issue ? issueName(issue) : `#${item.ref.number}`,
      title: issue?.title || "Issue",
      repo: `${item.ref.owner}/${item.ref.repo}`,
      url: item.ref.url,
    };
  }
  if (issue) {
    return {
      state: issue.state,
      id: issueName(issue),
      title: issue.title || "Source issue",
      repo: `${issue.ref.owner}/${issue.ref.repo}`,
      url: issue.ref.url as string | undefined,
    };
  }
  return {
    state: "Issue",
    id: "source issue",
    title: "sessionId" in item.origin ? "Session source issue" : "Flow source issue",
    repo: "",
    url: undefined as string | undefined,
  };
}
