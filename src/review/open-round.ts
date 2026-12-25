import path from "node:path";
import { parsePullRequestRef, pullRequestNamesAgree, pullRequestPart, remoteRepository, type PullRequestName } from "../flow/lane";
import { listReviewPackages } from "./bot/packages";
import { defaultGitRunner, type GitRunner } from "./git-base";
import { readRoundRecord } from "./round-record";

/** The pull request a ref of a pull request target names, in any of its spellings. */
const namedPullRequest = (ref: string): PullRequestName | undefined => parsePullRequestRef(pullRequestPart("pr", ref) ?? ref);

/**
 * What `ref` can mean here: itself when it names its repository; for a number alone, the repository of `origin`, or of
 * `upstream` in a fork. With neither readable the number stays alone and agrees with any repository.
 */
function readings(ref: string, remotes: readonly { host?: string; repo: string }[]): PullRequestName[] {
  const named = namedPullRequest(ref);
  if (named === undefined) return [];
  if (named.repo !== undefined || remotes.length === 0) return [named];
  return remotes.map((remote) => ({ ...remote, number: named.number }));
}

/**
 * Why `review ingest` without `--review-id` may not record this pull request's findings: a round `review start` opened for
 * it is still open. The ingest would get a default name of its own, so the findings landed in a second package while the
 * open round stayed empty. Undefined when no such round is open, or when `head` names a commit no open round reviewed.
 * A package that a later one continues (its round.json names it as `previous`: a later pass of the round, flow 566, or the
 * next round) is not the open round, whatever its status says; the newest open package is named first.
 * A round stays open until it is completed: an ingest into it turns its mode to `ingest` but leaves the round.json that
 * `start` wrote. An imported package has no round.json and never refuses.
 * The pull request may be spelled as its address (with or without a port, `/files` or a query), `owner/repo#7`, `#7`,
 * `pull/7`, `PR 7` or `7`; a number alone means the repository of `origin` or `upstream`. When neither can be read, an
 * open round with that number refuses: it may well be the same pull request.
 */
export async function openRoundRefusal(cwd: string, ref: string, head: string | undefined,
  git: GitRunner = defaultGitRunner(cwd, { timeoutMs: 20_000 })): Promise<string | undefined> {
  const remotes = (await Promise.all(["origin", "upstream"].map((name) => git(["remote", "get-url", name]).then(
    (result) => (result.exitCode === 0 ? remoteRepository(result.stdout) : undefined), () => undefined))))
    .filter((remote) => remote !== undefined);
  const wanted = readings(ref, remotes);
  const given = head?.toLowerCase();
  const listed = await listReviewPackages(cwd);
  const continued = new Set<string>();
  const started = new Set<string>();
  for (const { dir } of listed) {
    let previous: string | undefined;
    try {
      const record = readRoundRecord(dir);
      if (record !== undefined) started.add(dir);
      previous = record?.previous?.packagePath;
    } catch {
      started.add(dir); // a malformed round.json is still one `start` wrote; it names no earlier package
    }
    if (previous !== undefined) continued.add(path.resolve(cwd, previous));
  }
  const open = listed.filter(({ dir, manifest }) => {
    if ((manifest.mode !== "review-flow" && !started.has(dir)) || manifest.status === "closed" || continued.has(path.resolve(dir))) return false;
    const own = manifest.target.repository;
    const stored = readings(manifest.target.ref, own === undefined ? remotes : [{ repo: own.toLowerCase() }]);
    const same = manifest.target.ref === ref || wanted.some((left) => stored.some((right) => pullRequestNamesAgree(left, right)));
    const recorded = manifest.target.head?.toLowerCase();
    return same && (given === undefined || recorded === undefined || recorded.startsWith(given) || given.startsWith(recorded));
  });
  if (open.length === 0) return undefined;
  const ids = open.map((entry) => entry.reviewId);
  return `review ingest: ${ids.length === 1 ? `round ${ids[0]} of this pull request is` : `rounds ${ids.join(", ")} of this pull request are`} still open, and without --review-id the findings would go to a second package. Add \`--review-id ${ids[0]}\` to record them there, or \`--review-id <new id>\` for a separate package.`;
}
