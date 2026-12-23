/**
 * Flow 571: a task's lane (its own branch and pull request) and the rule that a
 * task with a lane closes only once that pull request is in the flow branch.
 *
 * The pull request is read through `TrackerAdapter.prStatus`, the reader the
 * completion gates already use. Every path that cannot establish a fact refuses
 * and names the cause: an unread pull request is never taken as a merged one.
 */
import { git, isBaseBranch, localBranchName, readDelivery } from "./delivery";
import type { FlowState, FlowTask, TaskDisposition, TrackerAdapter } from "./types";

export type TaskLane = {
  /** The task's own branch, cut from the flow branch. */
  branch: string;
  /** Its pull request into the flow branch, as `https://<host>/<owner>/<repo>/pull/<n>`. */
  pr?: string | undefined;
};

type PullRequestUrl = { host: string; repo: string; url: string };

/** A pull request URL in its canonical form, or `undefined` for anything else (`#12`, an issue, an option). */
function parsePullRequestUrl(raw: string): PullRequestUrl | undefined {
  const match = /^https:\/\/([\w.-]+)\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(raw.trim());
  if (!match) return undefined;
  const [, host, owner, name, number] = match as unknown as [string, string, string, string, string];
  return {
    host: host.toLowerCase(),
    repo: `${owner}/${name}`.toLowerCase(),
    url: `https://${host}/${owner}/${name}/pull/${number}`,
  };
}

/** `owner/name` of a remote URL. No host for SSH: it may be an alias from the user's SSH config. */
function parseRemoteUrl(raw: string): { host?: string; repo: string } | undefined {
  const web = /^https?:\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\/([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(raw);
  if (web) return { host: (web[1] as string).toLowerCase(), repo: (web[2] as string).toLowerCase() };
  const ssh = /^(?:ssh:\/\/[^/]+\/|[^/:]+:)([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(raw);
  return ssh ? { repo: (ssh[1] as string).toLowerCase() } : undefined;
}

/** Whether the pull request belongs to a repository this checkout has a remote for. */
async function isOwnRepository(cwd: string, pr: PullRequestUrl): Promise<boolean> {
  const listed = await git(cwd, ["remote", "-v"]);
  return listed.out.split("\n").some((line) => {
    const remote = parseRemoteUrl((line.split("\t")[1] ?? "").replace(/ \((?:fetch|push)\).*$/, ""));
    return remote !== undefined && remote.repo === pr.repo && (remote.host === undefined || remote.host === pr.host);
  });
}

function noFlowBranch(flow: Pick<FlowState, "id">, command: string): string {
  return (
    `${command}: flow ${flow.id} has no recorded flow branch. ` +
    `Record it with \`keryx flow branch set ${flow.id} --branch <branch> --reason "<why>"\`.`
  );
}

/**
 * The lane's pull request, checked against the flow: it was read, it belongs to
 * this repository, it goes into the flow branch and it comes from the lane's
 * branch. Returns its state; throws with the cause otherwise.
 */
async function checkLanePr(
  cwd: string,
  tracker: TrackerAdapter | null,
  flow: Pick<FlowState, "id" | "branch">,
  lane: { branch: string; pr: string },
  command: string,
): Promise<{ state: "OPEN" | "MERGED" | "CLOSED"; url: string }> {
  if (flow.branch === undefined) throw new Error(noFlowBranch(flow, command));
  const pr = parsePullRequestUrl(lane.pr);
  if (!pr) {
    throw new Error(`${command}: "${lane.pr}" is not a pull request URL (https://<host>/<owner>/<repo>/pull/<number>).`);
  }
  if (!(await isOwnRepository(cwd, pr))) {
    throw new Error(
      `${command}: ${pr.url} belongs to another repository: no git remote of this checkout points at ${pr.repo}.`,
    );
  }
  const unread = (cause: string): Error => new Error(`${command}: the state of ${pr.url} could not be read: ${cause}`);
  if (!tracker) throw unread("no pull request reader is available here");
  let status: Awaited<ReturnType<TrackerAdapter["prStatus"]>>;
  try {
    status = await tracker.prStatus(pr.url);
  } catch (error) {
    throw unread(error instanceof Error ? error.message : String(error));
  }
  if (!status.exists) throw unread(status.error ?? "it was not found or is not accessible");
  if (!status.baseRefName) throw unread("the answer names no base branch");
  if (!status.headRefName) throw unread("the answer names no head branch");
  const state = status.state?.toUpperCase();
  if (state !== "OPEN" && state !== "MERGED" && state !== "CLOSED") {
    throw unread(state ? `the answer gives an unknown state "${state}"` : "the answer names no state");
  }
  if (status.baseRefName !== flow.branch) {
    throw new Error(`${command}: ${pr.url} goes into "${status.baseRefName}", not into the flow branch "${flow.branch}".`);
  }
  if (status.headRefName !== lane.branch) {
    throw new Error(`${command}: ${pr.url} comes from "${status.headRefName}", not from the lane's branch "${lane.branch}".`);
  }
  return { state, url: pr.url };
}

/**
 * The lane `flow task lane` records. Without `--pr` the recorded pull request
 * stays while the branch does; a new branch drops it, since it is another's.
 */
export async function resolveLane(
  cwd: string,
  tracker: TrackerAdapter | null,
  flow: FlowState,
  task: FlowTask,
  input: TaskLane,
): Promise<TaskLane> {
  const command = "flow task lane";
  if (readDelivery(flow) !== "task-prs") {
    throw new Error(`${command}: flow ${flow.id} delivers as single-pr, and only a task-prs flow has lanes.`);
  }
  if (flow.branch === undefined) throw new Error(noFlowBranch(flow, command));
  if (task.status === "done" && (task.disposition ?? "completed") === "completed") {
    throw new Error(`${command}: ${task.id} is already done, so its lane is fixed.`);
  }
  const branch = await localBranchName(cwd, input.branch, command);
  if (branch === flow.branch) {
    throw new Error(`${command}: "${branch}" is the flow branch; a lane needs a branch of its own.`);
  }
  if (await isBaseBranch(cwd, flow, branch)) {
    throw new Error(`${command}: "${branch}" is the base branch of flow ${flow.id}; a lane needs a branch of its own.`);
  }
  if (input.pr !== undefined) {
    return { branch, pr: (await checkLanePr(cwd, tracker, flow, { branch, pr: input.pr }, command)).url };
  }
  return task.lane?.branch === branch && task.lane.pr !== undefined ? { branch, pr: task.lane.pr } : { branch };
}

/**
 * The gate of `flow task done`: throws unless the task's lane has landed. Only a
 * reasoned skip closes a task whose work is not in the flow branch.
 */
export async function assertLaneLanded(
  cwd: string,
  tracker: TrackerAdapter | null,
  flow: FlowState,
  task: FlowTask,
  closing: { disposition: TaskDisposition; reason: string | undefined },
): Promise<void> {
  if (readDelivery(flow) !== "task-prs" || task.lane === undefined) return;
  if (closing.disposition === "skipped" && closing.reason?.trim()) return;
  const command = `flow task done ${task.id}: refused`;
  const hint =
    " A task with a lane closes once its pull request is merged into the flow branch. To drop the work, close it with " +
    `--disposition skipped --reason "<why>"; to record a failed try, use \`keryx flow task attempt ${flow.id} ${task.id} --outcome failed\`.`;
  const { branch, pr } = task.lane;
  if (!pr) {
    throw new Error(
      `${command}: its lane ${branch} has no pull request. ` +
        `Record it with \`keryx flow task lane ${flow.id} ${task.id} --branch ${branch} --pr <url>\`.${hint}`,
    );
  }
  const { state, url } = await checkLanePr(cwd, tracker, flow, { branch, pr }, command);
  if (state !== "MERGED") {
    throw new Error(`${command}: ${url} is ${state === "OPEN" ? "still open" : "closed without being merged"}.${hint}`);
  }
}
