// The pull request's head read from git when the tracker cannot say it. `keryx review complete` and publish compare the
// reviewed head with the PR's: a tracker that does not answer (no `gh` login in the card's process, a rate limit) used
// to skip that comparison with a warning, so a round closed READY on a head the PR had already left. The head alone
// needs no tracker: `git ls-remote origin refs/pull/<n>/head` reads it with the checkout's own credentials.

import type { PrLookup, PrSnapshot } from "./complete-head-gate";
import type { GitRunner } from "./git-base";

const PR_URL = /github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/;
const FULL_SHA = /^[0-9a-f]{40}$/i;

/** `owner/name` of a GitHub remote URL (https, ssh or scp form), lowercased; undefined for anything else. */
export function remoteRepo(url: string): string | undefined {
  const match = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : undefined;
}

/**
 * The head of the pull request `ref` names, read with `git ls-remote origin refs/pull/<n>/head`. Null when `ref` is
 * not a pull request URL, `origin` is another repository (a fork has no `refs/pull/*` of the upstream), git fails or
 * the answer is not a full SHA: the caller then knows no more than before.
 */
export async function gitPullHead(git: GitRunner, ref: string): Promise<string | null> {
  const pr = PR_URL.exec(ref);
  if (!pr) return null;
  try {
    const origin = await git(["remote", "get-url", "origin"]);
    if (origin.exitCode !== 0 || remoteRepo(origin.stdout) !== `${pr[1]}/${pr[2]}`.toLowerCase()) return null;
    const remote = await git(["ls-remote", "--end-of-options", "origin", `refs/pull/${pr[3]}/head`]);
    if (remote.exitCode !== 0) return null;
    const sha = remote.stdout.trim().split(/\s+/)[0] ?? "";
    return FULL_SHA.test(sha) ? sha.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * `lookup`, with the head from git when the tracker has no pull request to show (null, `exists: false`, or it threw).
 * The fallback knows the head only: the state stays unknown, so a merged PR is still the tracker's to report. When git
 * has no answer either, the tracker's own result (or error) is returned unchanged.
 */
export function withGitHeadFallback(lookup: PrLookup, readHead: (ref: string) => Promise<string | null>): PrLookup {
  return async (ref) => {
    let snapshot: PrSnapshot | null = null;
    let failure: { error: unknown } | undefined;
    try { snapshot = await lookup(ref); }
    catch (error) { failure = { error }; }
    if (snapshot?.exists) return snapshot;
    const headSha = await readHead(ref).catch(() => null);
    if (headSha !== null) return { exists: true, state: null, headSha };
    if (failure !== undefined) throw failure.error;
    return snapshot;
  };
}
