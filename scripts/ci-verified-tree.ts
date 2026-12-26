// Did a pull request's CI run already test exactly the files just pushed to main?
//
// A pull_request run checks out the merge of the PR with main. When main did not
// move before the merge, the pushed merge commit has the identical git tree, and
// the serial AC8 run would test the same bytes a second time (43-54 minutes).
// `typecheck-and-tests` therefore ends a green PR run by uploading an artifact
// named after the tree it tested, and the push run asks this script for it.
//
//   bun scripts/ci-verified-tree.ts    writes verified=true|false to GITHUB_OUTPUT
//
// FAILS CLOSED: only a complete, unambiguous proof answers true. Anything else —
// an API error, a fork, a second run or a re-run of the same head, a commit that
// is not a two-parent merge — answers false, and the serial suite runs.
//
// Why the artifact can be trusted. It is looked up inside ONE run: the only ci.yml
// pull_request run of the pushed merge's second parent, whose head branch lives in
// this repository. A fork's run can upload any name but is refused for its head
// repository. Whoever can push a branch here could also change ci.yml in it, but
// that change would be in the pushed tree, i.e. reviewed and merged. Equal trees
// also mean equal workflow files, so the PR ran the gates this commit defines.
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";

export const WORKFLOW_PATH = ".github/workflows/ci.yml";
export const ARTIFACT_PREFIX = "tested-tree-";
const OBJECT_ID = /^[0-9a-f]{40}$/u;

export interface VerifiedTreeInput {
  event: string;
  ref: string;
  /** `owner/name` of the repository this run belongs to. */
  repo: string;
  sha: string;
}

export interface VerifiedTreeDeps {
  /** Runs `git <args>` and returns trimmed stdout; throws on a non-zero exit. */
  git(args: string[]): string;
  /** Runs `gh api <path>` and returns the parsed JSON; throws on failure. */
  ghApi(path: string): unknown;
}

export interface Verdict {
  verified: boolean;
  reason: string;
}

interface WorkflowRun {
  id: number;
  path: string;
  event: string;
  status: string;
  conclusion: string | null;
  run_attempt: number;
  head_sha: string;
  repository: { id: number; full_name: string };
  /** Null once the head repository is deleted. */
  head_repository: { id: number } | null;
}

interface Artifact {
  name: string;
  expired: boolean;
  workflow_run: { id: number; head_sha: string } | null;
}

function decide(input: VerifiedTreeInput, deps: VerifiedTreeDeps): Verdict {
  const no = (reason: string): Verdict => ({ verified: false, reason });

  if (input.event !== "push" || input.ref !== "refs/heads/main") return no(`${input.event} on ${input.ref} is not a push to main`);
  if (deps.git(["rev-parse", "HEAD"]) !== input.sha) return no("the checkout is not the pushed commit");
  const tree = deps.git(["rev-parse", "HEAD^{tree}"]);
  if (!OBJECT_ID.test(tree)) return no("the pushed commit's tree could not be read");
  const [, ...parents] = deps.git(["rev-list", "--parents", "-n", "1", "HEAD"]).split(" ");
  const head = parents[1];
  if (parents.length !== 2 || !head || !OBJECT_ID.test(head)) return no("the pushed commit is not a merge of one pull request head");

  const listed = deps.ghApi(
    `repos/${input.repo}/actions/workflows/ci.yml/runs?head_sha=${head}&event=pull_request&per_page=10`,
  ) as { total_count: number; workflow_runs: WorkflowRun[] };
  const run = listed.workflow_runs[0];
  if (listed.total_count !== 1 || listed.workflow_runs.length !== 1 || !run) {
    return no(`${listed.total_count} pull request runs exist for ${head}, expected exactly one`);
  }
  if (run.event !== "pull_request" || run.path !== WORKFLOW_PATH || run.head_sha !== head) return no(`run ${run.id} is not the ci.yml pull request run of ${head}`);
  if (run.repository.full_name !== input.repo || run.head_repository?.id !== run.repository.id) return no(`run ${run.id} comes from a fork`);
  if (run.status !== "completed" || run.conclusion !== "success") return no(`run ${run.id} is ${run.status}/${run.conclusion ?? "no conclusion"}`);
  // A re-run turned something red into green; that is what a second, serial look is for.
  if (run.run_attempt !== 1) return no(`run ${run.id} needed ${run.run_attempt} attempts`);

  const name = `${ARTIFACT_PREFIX}${tree}`;
  const found = deps.ghApi(`repos/${input.repo}/actions/runs/${run.id}/artifacts?name=${name}&per_page=10`) as {
    total_count: number;
    artifacts: Artifact[];
  };
  const artifact = found.artifacts[0];
  if (found.total_count !== 1 || found.artifacts.length !== 1 || !artifact) return no(`run ${run.id} did not test tree ${tree}`);
  if (artifact.name !== name || artifact.expired !== false || artifact.workflow_run?.id !== run.id || artifact.workflow_run.head_sha !== head) {
    return no(`the tested-tree artifact of run ${run.id} is expired or not its own`);
  }
  return { verified: true, reason: `pull request run ${run.id} tested the identical tree ${tree}` };
}

export function verifyTestedTree(input: VerifiedTreeInput, deps: VerifiedTreeDeps): Verdict {
  try {
    return decide(input, deps);
  } catch (error) {
    // Includes a response of an unexpected shape: no proof, so the suite runs.
    return { verified: false, reason: `the lookup failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function run(command: string, args: string[]): string {
  const child = spawnSync(command, args, { encoding: "utf8", timeout: 60_000 });
  if (child.status !== 0) throw new Error(`${command} ${args.join(" ")} failed: ${(child.stderr || child.error?.message || "").trim()}`);
  return child.stdout.trim();
}

if (import.meta.main) {
  const { GITHUB_EVENT_NAME = "", GITHUB_REF = "", GITHUB_REPOSITORY = "", GITHUB_SHA = "", GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
  const verdict = verifyTestedTree(
    { event: GITHUB_EVENT_NAME, ref: GITHUB_REF, repo: GITHUB_REPOSITORY, sha: GITHUB_SHA },
    { git: (args) => run("git", args), ghApi: (path) => JSON.parse(run("gh", ["api", path])) },
  );
  const line = `${verdict.verified ? "Serial AC8 skipped" : "Serial AC8 runs"}: ${verdict.reason}`;
  console.log(line);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${line}\n`);
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `verified=${verdict.verified}\n`);
}
