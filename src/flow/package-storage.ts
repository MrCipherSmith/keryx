import { readFile } from "node:fs/promises";
import path from "node:path";
import { runGit } from "./remote-flows";
import { REVIEW_GATE_CONFIG_PATH } from "./review-gate";

// Flow 565: where a project keeps its flow packages.
//
// `committed` (the default) means a flow folder travels in the pull request that
// carries the code, and the `folder-committed` gate holds `complete` to it.
// `local` is for a project that keeps `.metaproject/` out of git: the packages
// live only in the working copy, so there is nothing to commit and the gate has
// nothing to ask.

export type PackageStorage = "committed" | "local";

/**
 * `flow.package_storage` from `.metaproject/tasks.config.json`. Anything but the
 * exact string `"local"` is `committed`, including a missing file, a section
 * that is not an object, and a file that does not parse: a setting that cannot
 * be read must not quietly switch a safety gate off.
 */
export async function readPackageStorage(cwd: string): Promise<PackageStorage> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path.join(cwd, REVIEW_GATE_CONFIG_PATH), "utf8"));
    if (typeof parsed !== "object" || parsed === null) return "committed";
    const flow = (parsed as Record<string, unknown>)["flow"];
    if (typeof flow !== "object" || flow === null) return "committed";
    return (flow as Record<string, unknown>)["package_storage"] === "local" ? "local" : "committed";
  } catch {
    return "committed";
  }
}

/**
 * Whether git ignores `<dir>/flow.json` under the flow folder: `git check-ignore
 * -q` exits 0 for an ignored path and 1 for a path that is not. Any other
 * outcome (not a repository, git missing, an error) answers `false`, so the
 * caller keeps today's behaviour when git cannot say.
 */
export async function isFlowFolderIgnored(cwd: string, dir: string): Promise<boolean> {
  const result = await runGit(cwd, ["check-ignore", "-q", "--", `.metaproject/flows/${dir}/flow.json`]);
  return result?.code === 0;
}
