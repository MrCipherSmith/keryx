import path from "node:path";
import { listReviewPackages, pullFromTarget } from "./bot/packages";
import { readRoundRecord } from "./round-record";

/**
 * Why `review ingest` without `--review-id` may not record this pull request's findings: a round `review start` opened for
 * it is still open. The ingest would get a default name of its own, so the findings landed in a second package while the
 * open round stayed empty. Undefined when no such round is open, or when `head` names a commit no open round reviewed.
 * A package that a later one continues (its round.json names it as `previous`: a later pass of the round, flow 566, or the
 * next round) is not the open round, whatever its status says; the newest open package is named first.
 */
export async function openRoundRefusal(cwd: string, ref: string, head: string | undefined): Promise<string | undefined> {
  const wanted = pullFromTarget({ ref });
  const given = head?.toLowerCase();
  const listed = await listReviewPackages(cwd);
  const continued = new Set<string>();
  for (const { dir } of listed) {
    let previous: string | undefined;
    try {
      previous = readRoundRecord(dir)?.previous?.packagePath;
    } catch {
      previous = undefined; // a malformed round.json names no earlier package
    }
    if (previous !== undefined) continued.add(path.resolve(cwd, previous));
  }
  const open = listed.filter(({ dir, manifest, repo, number }) => {
    if (manifest.mode !== "review-flow" || manifest.status === "closed" || continued.has(path.resolve(dir))) return false;
    const same = wanted === null ? manifest.target.ref === ref : number === wanted.number && repo?.toLowerCase() === wanted.repo.toLowerCase();
    const recorded = manifest.target.head?.toLowerCase();
    return same && (given === undefined || recorded === undefined || recorded.startsWith(given) || given.startsWith(recorded));
  });
  if (open.length === 0) return undefined;
  const ids = open.map((entry) => entry.reviewId);
  return `review ingest: ${ids.length === 1 ? `round ${ids[0]} of this pull request is` : `rounds ${ids.join(", ")} of this pull request are`} still open, and without --review-id the findings would go to a second package. Add \`--review-id ${ids[0]}\` to record them there, or \`--review-id <new id>\` for a separate package.`;
}
