import { memo } from "react";
import { Icon } from "../components/Icon";
import { openPullRequest } from "../platform/commands";
import { openSideGroup } from "../panels/sideGroups";
import { CHANGES_REQUESTED_TITLE, ciTitle, prTitle, threadsTitle } from "./gitPrText";

import type { CheckoutStatus } from "./useCheckoutStatus";

/** The changed-files counter: opens the side panel on Code · Changes. */
export function ChangedFilesButton({ count }: { count: number }) {
  return (
    <button
      type="button"
      className="git-dirty"
      title="Show the changed files"
      aria-label={`${count} changed file${count === 1 ? "" : "s"}: open the Changes tab`}
      onClick={() => openSideGroup("code", "changes")}
    >
      <Icon name="pencil" size={12} />
      {count}
    </button>
  );
}

/** What the footer names the checkout by: its branch, or the short commit when detached; null outside git. */
export function gitHeadName(git: CheckoutStatus["git"]): string | null {
  return git?.branch ?? git?.commit?.slice(0, 9) ?? null;
}

/** Branch, worktree, PR link, CI dot and review marks, in the composer footer. Renders nothing outside git. */
export const GitStatus = memo(function GitStatus({ git, pr }: CheckoutStatus) {
  const name = gitHeadName(git);
  if (!git || !name) return null;
  const ci = pr ? ciTitle(pr) : null;
  return (
    <span className="git-status">
      <span className="git-branch" title={git.worktree ? `Branch ${name} in worktree ${git.worktree}` : `Branch ${name}`}>
        <Icon name="branch" size={12} />
        <span className="git-name">{name}</span>
        {git.worktree ? <span className="git-worktree">{git.worktree}</span> : null}
      </span>
      {git.changed > 0 ? <ChangedFilesButton count={git.changed} /> : null}
      {pr ? (
        <>
          <button type="button" className="git-pr" title={prTitle(pr)} onClick={() => void openPullRequest(pr.url).catch(() => {})}>
            <Icon name="pr" size={12} />#{pr.number}
          </button>
          {ci ? <span className={`git-ci git-ci-${pr.ci}`} title={ci} role="img" aria-label={ci} /> : null}
          {pr.reviewDecision === "CHANGES_REQUESTED" ? (
            <span className="git-changes" title={CHANGES_REQUESTED_TITLE} role="img" aria-label={CHANGES_REQUESTED_TITLE}>
              <Icon name="xCircle" size={12} />
            </span>
          ) : null}
          {pr.unresolvedThreads > 0 ? (
            <span className="git-threads" title={threadsTitle(pr.unresolvedThreads)}>
              <Icon name="comment" size={12} />
              {pr.unresolvedThreads}
            </span>
          ) : null}
        </>
      ) : null}
    </span>
  );
});
