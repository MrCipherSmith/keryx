/**
 * Flow 571: how a flow's code tasks are delivered, and the flow's own branch.
 *
 * `single-pr` (also what a package without the field reads as) is the delivery
 * every flow had before: tasks committed to one branch, one pull request.
 * `task-prs` gives each code task its own branch and pull request into the
 * flow branch, so the flow has to know which branch that is.
 */
import { assertGitRevision, revisionOperand } from "../lib/git-revision";
import type { FlowState, FlowTask } from "./types";

export const FLOW_DELIVERY_MODES = ["single-pr", "task-prs"] as const;
export type FlowDelivery = (typeof FLOW_DELIVERY_MODES)[number];

export function parseDelivery(raw: string, label: string): FlowDelivery {
  const value = raw.trim();
  if (!(FLOW_DELIVERY_MODES as readonly string[]).includes(value)) {
    throw new Error(`${label} must be one of: ${FLOW_DELIVERY_MODES.join(", ")} (got "${raw}").`);
  }
  return value as FlowDelivery;
}

/** The mode a flow is in. Absent reads as `single-pr`. */
export function readDelivery(flow: Pick<FlowState, "delivery">): FlowDelivery {
  return flow.delivery ?? "single-pr";
}

/** Task kinds whose completion means code landed on a branch. */
const CODE_KINDS: ReadonlySet<string> = new Set(["implement", "test", "docs"]);

/**
 * The first task whose work has started or landed, which fixes the mode: one with
 * an attempt or a lane, or a code task closed without one (`flow task done` records none).
 */
export function startedTask(tasks: readonly FlowTask[]): FlowTask | undefined {
  return tasks.find(
    (task) =>
      (task.attempts?.count ?? 0) > 0 ||
      task.lane !== undefined ||
      (task.status === "done" && task.disposition !== "skipped" && CODE_KINDS.has(task.kind)),
  );
}

export async function git(cwd: string, args: string[]): Promise<{ code: number; out: string }> {
  try {
    const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "ignore" });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return { code, out: out.trim() };
  } catch {
    return { code: -1, out: "" };
  }
}

/** The configured remotes, `origin` always among them. */
async function remoteNames(cwd: string): Promise<string[]> {
  const listed = await git(cwd, ["remote"]);
  return [...new Set(["origin", ...listed.out.split("\n").filter(Boolean)])];
}

async function refExists(cwd: string, ref: string): Promise<boolean> {
  return (await git(cwd, ["show-ref", "--verify", "--quiet", ...revisionOperand(ref)])).code === 0;
}

/** `heads/main`, `refs/heads/main` and `<remote>/main` read as `main`, by spelling alone. */
function stripped(branch: string, remotes: readonly string[]): string {
  const bare = branch.replace(/^refs\//, "");
  if (bare.startsWith("heads/")) return bare.slice("heads/".length);
  const tracking = bare.replace(/^remotes\//, "");
  const remote = remotes.find((name) => tracking.startsWith(`${name}/`));
  return remote === undefined ? tracking : tracking.slice(remote.length + 1);
}

/**
 * The names a written branch can mean. A local branch that exists under the
 * written name keeps it: with a remote `alice`, the local `alice/topic` is not
 * the remote's `topic`. It also means the short name when that is a local branch
 * too, or the written name is also a remote-tracking ref: a stray local branch
 * called `origin/main` must not free `main`.
 */
async function meanings(cwd: string, branch: string, remotes: readonly string[]): Promise<string[]> {
  const written = branch.trim().replace(/^refs\/heads\//, "");
  const short = stripped(written, remotes);
  if (!(await refExists(cwd, `refs/heads/${written}`))) return [short];
  if (short === written) return [written];
  const both = (await refExists(cwd, `refs/heads/${short}`)) || (await refExists(cwd, `refs/remotes/${written}`));
  return both ? [written, short] : [written];
}

/** Whether a base written any way (`main`, `origin/main`) is the flow branch. */
export async function isFlowBranch(cwd: string, flow: Pick<FlowState, "branch">, base: string): Promise<boolean> {
  return flow.branch !== undefined && (await meanings(cwd, base, await remoteNames(cwd))).includes(flow.branch);
}

/** The remote's default branch, falling back to `main` and `master` when `origin/HEAD` is not set. */
async function defaultBranches(cwd: string): Promise<string[]> {
  const head = await git(cwd, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  return head.code === 0 && head.out !== "" ? [head.out.replace(/^refs\/remotes\/origin\//, "")] : ["main", "master"];
}

/** `branch` as the plain name of a local branch, or a throw. `command` prefixes the message. */
export async function localBranchName(cwd: string, branch: string, command: string): Promise<string> {
  const remotes = await remoteNames(cwd);
  // Stripped first, checked second: `refs/heads/-x` must not get past the leading-dash refusal.
  const name = assertGitRevision(branch.trim().replace(/^refs\/heads\//, ""));
  if (
    name === "HEAD" ||
    name === "@" ||
    // A local branch keeps its name; anything else must not be another branch's alias.
    (!(await refExists(cwd, `refs/heads/${name}`)) && stripped(name, remotes) !== name) ||
    (await git(cwd, ["check-ref-format", `refs/heads/${name}`])).code !== 0
  ) {
    throw new Error(`${command}: "${branch}" is not a local branch name.`);
  }
  return name;
}

/**
 * What a local branch name is, when a flow or a lane may not take it: the
 * flow's recorded base, else the repository's default branch.
 * A recorded base does not free the default branch: task pull requests would
 * then merge straight into it.
 */
export async function baseBranchRole(
  cwd: string,
  flow: Pick<FlowState, "baseBranch">,
  name: string,
): Promise<"recorded-base" | "default-branch" | undefined> {
  if (flow.baseBranch !== undefined && (await meanings(cwd, flow.baseBranch, await remoteNames(cwd))).includes(name)) {
    return "recorded-base";
  }
  return (await defaultBranches(cwd)).includes(name) ? "default-branch" : undefined;
}

/**
 * `branch` as the flow branch: the stored spelling, or a throw saying why it
 * cannot be one. `command` prefixes the message.
 */
export async function checkFlowBranch(
  cwd: string,
  flow: Pick<FlowState, "id" | "baseBranch">,
  branch: string,
  command: string,
): Promise<string> {
  const name = await localBranchName(cwd, branch, command);
  const role = await baseBranchRole(cwd, flow, name);
  if (role !== undefined) {
    const isBase = role === "recorded-base";
    const why = isBase
      ? `the recorded base branch of flow ${flow.id}, and the flow branch cannot be the base branch`
      : "the default branch of the repository, and task pull requests would merge straight into it";
    throw new Error(
      `${command}: "${name}" is ${why}. Switch to a branch of its own ` +
        `(git switch -c <branch>) and retry, or name one with \`keryx flow branch set ${flow.id} --branch <branch> --reason "<why>"\`` +
        `${isBase ? `; if the recorded base is wrong, change it with \`keryx flow base set ${flow.id}\`` : ""}.`,
    );
  }
  return name;
}

/**
 * The branch `flow start` records in `task-prs` mode: one already set with
 * `flow branch set`, else the checkout's current branch.
 */
export async function resolveStartBranch(
  cwd: string,
  flow: Pick<FlowState, "id" | "baseBranch" | "branch">,
): Promise<string> {
  const command = "flow start";
  if (flow.branch !== undefined) return checkFlowBranch(cwd, flow, flow.branch, command);
  const head = await git(cwd, ["symbolic-ref", "--quiet", "HEAD"]);
  if (head.code !== 0 || !head.out.startsWith("refs/heads/")) {
    throw new Error(
      `${command}: flow ${flow.id} delivers as task-prs and needs a branch of its own, but this checkout is not on one ` +
        "(HEAD is detached, or this is not a git repository). Switch to the flow's branch (git switch <branch>) and retry, " +
        `or record it with \`keryx flow branch set ${flow.id} --branch <branch> --reason "<why>"\`.`,
    );
  }
  return checkFlowBranch(cwd, flow, head.out, command);
}
