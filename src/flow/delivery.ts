/**
 * Flow 571: how a flow's code tasks are delivered, and the flow's own branch.
 *
 * `single-pr` (also what a package without the field reads as) is the delivery
 * every flow had before: tasks committed to one branch, one pull request.
 * `task-prs` gives each code task its own branch and pull request into the
 * flow branch, so the flow has to know which branch that is.
 */
import { assertGitRevision } from "../lib/git-revision";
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

/** The first task that has an attempt, which fixes the mode (its work already landed somewhere). */
export function attemptedTask(tasks: readonly FlowTask[]): FlowTask | undefined {
  return tasks.find((task) => (task.attempts?.count ?? 0) > 0);
}

/** `refs/heads/x` and `x` name the same local branch; the stored form is `x`. */
function localName(branch: string): string {
  return branch.trim().replace(/^refs\/heads\//, "");
}

/** A base may be written `origin/main`; for "is this the base?" that is `main`. */
function comparableBase(branch: string): string {
  return localName(branch).replace(/^(refs\/remotes\/)?origin\//, "");
}

async function git(cwd: string, args: string[]): Promise<{ code: number; out: string }> {
  try {
    const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "ignore" });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return { code, out: out.trim() };
  } catch {
    return { code: -1, out: "" };
  }
}

/** Whether a base written any way (`main`, `origin/main`) is the flow branch. */
export function isFlowBranch(flow: Pick<FlowState, "branch">, base: string): boolean {
  return flow.branch !== undefined && comparableBase(base) === flow.branch;
}

/**
 * The branches that count as the base: the recorded one, or — when none was
 * recorded — the remote's default branch, falling back to `main` and `master`.
 * Without the fallback a flow with no recorded base could take `main` as its
 * own branch, and task pull requests would merge straight into it.
 */
async function baseBranches(cwd: string, recorded: string | undefined): Promise<{ names: string[]; recorded: boolean }> {
  if (recorded !== undefined) return { names: [comparableBase(recorded)], recorded: true };
  const head = await git(cwd, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  const names =
    head.code === 0 && head.out !== "" ? [head.out.replace(/^refs\/remotes\/origin\//, "")] : ["main", "master"];
  return { names, recorded: false };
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
  const name = localName(assertGitRevision(branch));
  if (
    name === "HEAD" ||
    /^(refs|origin)\//.test(name) ||
    (await git(cwd, ["check-ref-format", `refs/heads/${name}`])).code !== 0
  ) {
    throw new Error(`${command}: "${branch}" is not a local branch name.`);
  }
  const base = await baseBranches(cwd, flow.baseBranch);
  if (base.names.includes(name)) {
    throw new Error(
      `${command}: "${name}" is ${base.recorded ? "the recorded base branch" : "the default branch"} of flow ${flow.id}, ` +
        "and the flow branch cannot be the base branch. Switch to a branch of its own " +
        `(git switch -c <branch>) and retry, or name one with \`keryx flow branch set ${flow.id} --branch <branch> --reason "<why>"\`` +
        `${base.recorded ? `; if the recorded base is wrong, change it with \`keryx flow base set ${flow.id}\`` : ""}.`,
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
