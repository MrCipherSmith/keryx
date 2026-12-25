import path from "node:path";
import { listReviewPackages, pullFromTarget } from "./bot/packages";
import { defaultGitRunner, type GitRunner } from "./git-base";
import { remoteRepo } from "./pr-head-fallback";
import { readRoundRecord } from "./round-record";

/**
 * Why `review ingest` without `--review-id` may not record this pull request's findings: a round `review start` opened for
 * it is still open. The ingest would get a default name of its own, so the findings landed in a second package while the
 * open round stayed empty. Undefined when no such round is open, or when `head` names a commit no open round reviewed.
 * A package that a later one continues (its round.json names it as `previous`: a later pass of the round, flow 566, or the
 * next round) is not the open round, whatever its status says; the newest open package is named first.
 * A round stays open until it is completed: an ingest into it turns its mode to `ingest` but leaves the round.json that
 * `start` wrote. An imported package has no round.json and never refuses.
 * The pull request may be spelled as its address, `owner/repo#7`, `#7` or `7`; a number alone means the repository of
 * `origin`, and matches nothing elsewhere.
 */
export async function openRoundRefusal(cwd: string, ref: string, head: string | undefined,
  git: GitRunner = defaultGitRunner(cwd, { timeoutMs: 20_000 })): Promise<string | undefined> {
  const origin = await git(["remote", "get-url", "origin"]).then(
    (result) => (result.exitCode === 0 ? remoteRepo(result.stdout) : undefined), () => undefined);
  const wanted = pullFromTarget({ ref: ref.trim(), repository: origin });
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
    const stored = pullFromTarget({ ref: manifest.target.ref, repository: manifest.target.repository ?? origin });
    const same = wanted === null || stored === null
      ? manifest.target.ref === ref
      : stored.number === wanted.number && stored.repo.toLowerCase() === wanted.repo.toLowerCase();
    const recorded = manifest.target.head?.toLowerCase();
    return same && (given === undefined || recorded === undefined || recorded.startsWith(given) || given.startsWith(recorded));
  });
  if (open.length === 0) return undefined;
  const ids = open.map((entry) => entry.reviewId);
  return `review ingest: ${ids.length === 1 ? `round ${ids[0]} of this pull request is` : `rounds ${ids.join(", ")} of this pull request are`} still open, and without --review-id the findings would go to a second package. Add \`--review-id ${ids[0]}\` to record them there, or \`--review-id <new id>\` for a separate package.`;
}
