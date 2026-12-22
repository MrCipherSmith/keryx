import { readFile } from "node:fs/promises";
import path from "node:path";
import { isPrBound, type PrLookup, type PrSnapshot } from "./complete-head-gate";
import type { ManagedReviewManifest } from "./types";

/** The longest the tracker may take: the notice is advice, so a slow tracker costs the wave nothing more. */
const LOOKUP_TIMEOUT_MS = 10_000;

/**
 * What `review next` and `review_dispatch` say when the package's pull request is merged while reviewers are still to be
 * dispatched; undefined otherwise. Advice, never a refusal: a post-merge audit is a legitimate round, and only the operator
 * knows whether they want one. A package with no pull request, or a tracker that does not answer, says nothing.
 */
export async function mergedNotice(packageDir: string, lookup: PrLookup, timeoutMs: number = LOOKUP_TIMEOUT_MS): Promise<string | undefined> {
  let target: ManagedReviewManifest["target"] | undefined;
  try { target = (JSON.parse(await readFile(path.join(packageDir, "manifest.json"), "utf8")) as Partial<ManagedReviewManifest>).target; }
  catch { return undefined; }
  if (typeof target?.ref !== "string" || !isPrBound(target)) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
  let pr: PrSnapshot | null;
  try { pr = await Promise.race([lookup(target.ref), late]); }
  catch { return undefined; }
  finally { clearTimeout(timer); }
  if (pr?.state?.toUpperCase() !== "MERGED") return undefined;
  return "the pull request is merged. Unless the operator already chose a post-merge audit, ask them before the next dispatch: finish the remaining waves, or stop here and close the round with what was reviewed. In an unattended run, continue";
}
