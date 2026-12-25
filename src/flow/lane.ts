/**
 * Flow 571: a task's lane (its own branch and pull request) and the rule that a
 * task with a lane closes only once that pull request is in the flow branch.
 *
 * The pull request is read through `TrackerAdapter.prStatus`, the reader the
 * completion gates already use. Every path that cannot establish a fact refuses
 * and names the cause: an unread pull request is never taken as a merged one.
 */
import { branchConflict, caseNote, git, localBranchName, readDelivery } from "./delivery";
import type { FlowState, FlowTask, TaskDisposition, TrackerAdapter } from "./types";

export type TaskLane = {
  /** The task's own branch, cut from the flow branch. */
  branch: string;
  /** Its pull request into the flow branch, as `https://<host>/<owner>/<repo>/pull/<n>`. */
  pr?: string | undefined;
};

type PullRequestUrl = { host: string; repo: string; number: number; url: string };
/** A pull request as a reference names it: what the reference does not say is absent. */
export type PullRequestName = { host?: string; repo?: string; number: number };

/** A pull request URL in its canonical form, or `undefined` for anything else (`#12`, an issue, an option). */
function parsePullRequestUrl(raw: string): PullRequestUrl | undefined {
  const match = /^https:\/\/([\w.-]+)\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(raw.trim());
  if (!match) return undefined;
  const [, host, owner, name, number] = match as unknown as [string, string, string, string, string];
  return {
    host: host.toLowerCase(),
    repo: `${owner}/${name}`.toLowerCase(),
    number: Number(number),
    url: `https://${host}/${owner}/${name}/pull/${number}`,
  };
}

/**
 * What a reference says of a pull request: `11`, `#11`, `pull/11` and `PR 11` name neither a repository nor a host,
 * `acme/app#11` no host. A user name and a port in the address are left out: they say how a host is reached, not which
 * pull request it is.
 */
export function parsePullRequestRef(raw: string): PullRequestName | undefined {
  const ref = raw.trim();
  const short = /^(?:([^\s/#]+\/[^\s/#]+)#|#|pull\/|pr\s*#?\s*)?(\d+)$/i.exec(ref);
  if (short) return { ...(short[1] === undefined ? {} : { repo: short[1].toLowerCase() }), number: Number(short[2]) };
  return parsePullRequestUrl(
    ref.replace(/^(?:https?:\/\/)?(?:[^\s/@]*@)?(?:www\.(?=github\.com(?::\d+)?\/))?/i, "https://").replace(/^(https:\/\/[^\s/:]+):\d+(?=\/)/, "$1"),
  );
}

/** Whether two readings can be the same pull request: what one of them leaves out is not held against the other. */
export function pullRequestNamesAgree(left: PullRequestName, right: PullRequestName): boolean {
  const agree = (x: string | undefined, y: string | undefined): boolean => x === undefined || y === undefined || x === y;
  return left.number === right.number && agree(left.repo, right.repo) && agree(left.host, right.host);
}

/**
 * Whether two references name the same pull request, however each is written and
 * on any host. What a reference leaves out is not held against the other one.
 * The caller decides that both are pull requests: a branch may be called "11".
 */
export function samePullRequest(a: string, b: string): boolean {
  const [left, right] = [parsePullRequestRef(a), parsePullRequestRef(b)];
  return left !== undefined && right !== undefined && pullRequestNamesAgree(left, right);
}

/** A pull request address on any host, also inside other text: a report's ref may be a sentence. */
const PR_ADDRESS = /(?:https?:\/\/[^\s/]+|github\.com)\/[^/\s]+\/[^/\s#?]+\/pull\/\d+/i;

/**
 * The part of a review target's ref that names a pull request, or undefined when it names none. Only a target that says
 * it is a pull request may name one by a bare number or an address without a scheme: a branch called "7" is a branch.
 */
export function pullRequestPart(kind: string | undefined, ref: string): string | undefined {
  const value = ref.trim();
  return PR_ADDRESS.exec(value)?.[0] ?? (kind === "pr" || /^[^/\s]+\/[^/\s#]+#\d+$/.test(value) ? value : undefined);
}

/** Host and `owner/name` of a remote URL. */
function parseRemoteUrl(raw: string): { host: string; repo: string; ssh: boolean } | undefined {
  const web = /^https?:\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\/([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(raw);
  const match = web ?? /^(?:ssh:\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\/|(?:[^/@:]*@)?([^/:]+):)([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(raw);
  if (!match) return undefined;
  const host = (match[1] ?? match[2]) as string;
  return { host: host.toLowerCase(), repo: (match.at(-1) as string).toLowerCase(), ssh: !web };
}

/**
 * An SSH remote may name an alias from the user's SSH config (`github-work`,
 * `github.com-work`) instead of the host. Such an alias stands for github.com
 * only: read as any host, it would let a URL send `gh` to a foreign one.
 * `github.company.com` is another host and not an alias.
 */
function isGithubAlias(host: string): boolean {
  return !host.includes(".") || /^(?:ssh\.)?github\.com(?:$|[-_])/.test(host);
}

/**
 * The repository a remote URL stands for, for a reference that names a number alone. The host of an SSH remote other
 * than github.com is left out: it may be an alias from the user's SSH config, for any host.
 */
export function remoteRepository(url: string): { host?: string; repo: string } | undefined {
  const remote = parseRemoteUrl(url.trim());
  if (remote === undefined) return undefined;
  const { host, repo, ssh } = remote;
  if (!ssh) return { host: host.replace(/^www\.(?=github\.com$)/, ""), repo };
  return /^(?:ssh\.)?github\.com$/.test(host) ? { host: "github.com", repo } : { repo };
}

/** Why the pull request is not one of a repository this checkout has a remote for, or `undefined` when it is. */
async function foreignRepository(cwd: string, pr: PullRequestUrl): Promise<string | undefined> {
  const listed = await git(cwd, ["remote", "-v"]);
  if (listed.code !== 0) {
    return `the repository of ${pr.url} could not be checked: \`git remote -v\` ${listed.code < 0 ? "did not start" : `exited ${listed.code}`}.`;
  }
  const own = listed.out.split("\n").some((line) => {
    const remote = parseRemoteUrl((line.split("\t")[1] ?? "").replace(/ \((?:fetch|push)\).*$/, ""));
    if (remote?.repo !== pr.repo) return false;
    return remote.host === pr.host || (remote.ssh && pr.host === "github.com" && isGithubAlias(remote.host));
  });
  return own
    ? undefined
    : `${pr.url} belongs to another repository: no git remote of this checkout points at ${pr.host}/${pr.repo}.`;
}

type PrFacts = { state: "OPEN" | "MERGED" | "CLOSED"; base: string; head: string };

/** What reading one pull request established: its facts, or why there are none. */
export type LaneReading = { asked: string; url: string } & ({ refusal: string } | { facts: PrFacts });

/**
 * Read a pull request of this repository. It asks GitHub, so it runs BEFORE the
 * flow lock is taken: other writers wait for that lock a few seconds only. What
 * it says is judged under the lock, against the flow as it is then.
 */
export async function readLanePr(cwd: string, tracker: TrackerAdapter | null, asked: string): Promise<LaneReading> {
  const pr = parsePullRequestUrl(asked);
  if (!pr) {
    return { asked, url: asked, refusal: `"${asked}" is not a pull request URL (https://<host>/<owner>/<repo>/pull/<number>).` };
  }
  const { url } = pr;
  const foreign = await foreignRepository(cwd, pr);
  if (foreign !== undefined) return { asked, url, refusal: foreign };
  const unread = (cause: string): LaneReading => ({ asked, url, refusal: `the state of ${url} could not be read: ${cause}` });
  if (!tracker) return unread("no pull request reader is available here");
  let status: Awaited<ReturnType<TrackerAdapter["prStatus"]>>;
  try {
    status = await tracker.prStatus(url, { checks: false });
  } catch (error) {
    return unread(error instanceof Error ? error.message : String(error));
  }
  if (!status.exists) return unread(status.error ?? "it was not found or is not accessible");
  if (!status.baseRefName) return unread("the answer names no base branch");
  if (!status.headRefName) return unread("the answer names no head branch");
  const state = status.state?.toUpperCase();
  if (state !== "OPEN" && state !== "MERGED" && state !== "CLOSED") {
    return unread(state ? `the answer gives an unknown state "${state}"` : "the answer names no state");
  }
  return { asked, url, facts: { state, base: status.baseRefName, head: status.headRefName } };
}

function noFlowBranch(flow: Pick<FlowState, "id">, command: string): string {
  return (
    `${command}: flow ${flow.id} has no recorded flow branch. ` +
    `Record it with \`keryx flow branch set ${flow.id} --branch <branch> --reason "<why>"\`.`
  );
}

/**
 * The lane's pull request, checked against the flow: it was read, it goes into
 * the flow branch and it comes from the lane's branch. Throws with the cause
 * otherwise, also when the reading is of another pull request or was never made.
 */
function checkLanePr(
  flow: Pick<FlowState, "id" | "branch">,
  lane: { branch: string; pr: string },
  reading: LaneReading | undefined,
  command: string,
): { state: PrFacts["state"]; url: string } {
  if (flow.branch === undefined) throw new Error(noFlowBranch(flow, command));
  if (reading?.asked !== lane.pr) {
    throw new Error(`${command}: the lane changed while its pull request was being read. Run the command again.`);
  }
  if ("refusal" in reading) throw new Error(`${command}: ${reading.refusal}`);
  const { url, facts } = reading;
  if (facts.base !== flow.branch) {
    throw new Error(`${command}: ${url} goes into "${facts.base}", not into the flow branch "${flow.branch}".`);
  }
  if (facts.head !== lane.branch) {
    throw new Error(`${command}: ${url} comes from "${facts.head}", not from the lane's branch "${lane.branch}".`);
  }
  return { state: facts.state, url };
}

/** Whether closing this task as completed waits for a lane: a `task-prs` flow and a recorded lane. */
export function hasLaneToLand(flow: Pick<FlowState, "delivery">, task: Pick<FlowTask, "lane">): boolean {
  return readDelivery(flow) === "task-prs" && task.lane !== undefined;
}

function isCompleted(task: FlowTask): boolean {
  return task.status === "done" && (task.disposition ?? "completed") === "completed";
}

/** The pull requests that carried the flow's completed tasks into the flow branch. None in a `single-pr` flow. */
export function landedLanes(flow: Pick<FlowState, "delivery" | "tasks">): Array<{ taskId: string; url: string }> {
  return flow.tasks.flatMap((task) =>
    task.lane?.pr !== undefined && hasLaneToLand(flow, task) && isCompleted(task) ? [{ taskId: task.id, url: task.lane.pr }] : [],
  );
}

/** A completed task keeps its lane: it is the record of where its work landed. */
function refuseCompleted(task: FlowTask, command: string): void {
  if (isCompleted(task)) {
    throw new Error(`${command}: ${task.id} is already done, so its lane is fixed.`);
  }
}

/** The lane `flow task lane --clear` takes off a task it was recorded on by mistake. */
export function laneToClear(task: FlowTask): TaskLane {
  const command = "flow task lane --clear";
  if (task.lane === undefined) throw new Error(`${command}: ${task.id} has no lane.`);
  refuseCompleted(task, command);
  return task.lane;
}

/**
 * The lane `flow task lane` records. Without `--pr` the recorded pull request
 * stays while the branch does; a new branch drops it, since it is another's.
 */
export async function resolveLane(
  cwd: string,
  flow: FlowState,
  task: FlowTask,
  input: TaskLane,
  reading: LaneReading | undefined,
): Promise<TaskLane> {
  const command = "flow task lane";
  if (readDelivery(flow) !== "task-prs") {
    throw new Error(`${command}: flow ${flow.id} delivers as single-pr, and only a task-prs flow has lanes.`);
  }
  if (flow.branch === undefined) throw new Error(noFlowBranch(flow, command));
  refuseCompleted(task, command);
  // Whatever its outcome: `flow next --ready` reads a done task as finished, so its lane would hold no files.
  if (task.status === "done") {
    throw new Error(
      `${command}: ${task.id} is already done (${task.disposition}), and only an open task takes a lane. ` +
        `To do the work again, add a task for it: keryx flow task add ${flow.id} --title "<title>" --kind ${task.kind}.`,
    );
  }
  const branch = await localBranchName(cwd, input.branch, command);
  const conflict = await branchConflict(cwd, flow, "lane", [branch], task);
  if (conflict !== undefined && conflict.with !== "lane") {
    const what = {
      "flow-branch": "the flow branch",
      "recorded-base": `the recorded base branch of flow ${flow.id}`,
      "default-branch": "the default branch of the repository",
    }[conflict.with];
    throw new Error(`${command}: "${branch}" is ${what}; a lane needs a branch of its own${caseNote(conflict.asked, conflict.held)}.`);
  }
  // Two tasks on one branch would both close on one merge, whichever of them it held.
  if (conflict !== undefined) {
    const holder = conflict.task;
    throw new Error(
      `${command}: "${branch}" is already the lane of ${holder.id}; a lane needs a branch of its own${caseNote(conflict.asked, conflict.held)}.` +
        (isCompleted(holder)
          ? ""
          : ` If it was recorded there by mistake: keryx flow task lane ${flow.id} ${holder.id} --clear --reason "<why>".`),
    );
  }
  if (input.pr !== undefined) {
    return { branch, pr: checkLanePr(flow, { branch, pr: input.pr }, reading, command).url };
  }
  return task.lane?.branch === branch && task.lane.pr !== undefined ? { branch, pr: task.lane.pr } : { branch };
}

type Closing = { disposition?: TaskDisposition | undefined; reason?: string | undefined };

/**
 * Whether this close waits for the lane. Only a reasoned skip does not. A kept
 * disposition keeps its recorded reason; a new one needs a reason of its own.
 */
function waitsForLane(flow: FlowState, task: FlowTask, closing: Closing): boolean {
  if (!hasLaneToLand(flow, task)) return false;
  const disposition = closing.disposition ?? task.disposition ?? "completed";
  const reason = closing.reason?.trim() || (disposition === task.disposition ? task.dispositionReason?.trim() : undefined);
  return !(disposition === "skipped" && reason);
}

/** Before the lock: the reading `assertLaneLanded` will need, if it will need one. */
export async function readLaneToClose(
  cwd: string,
  tracker: TrackerAdapter | null,
  flow: FlowState,
  taskId: string,
  closing: Closing,
): Promise<LaneReading | undefined> {
  const task = flow.tasks.find((item) => item.id.toUpperCase() === taskId.toUpperCase());
  if (flow.status === "closed" || !task?.lane?.pr || !waitsForLane(flow, task, closing)) return undefined;
  return readLanePr(cwd, tracker, task.lane.pr);
}

/**
 * The gate of `flow task done`, under the lock: throws unless the task's lane has
 * landed. Only a reasoned skip closes a task whose work is not in the flow branch.
 */
export function assertLaneLanded(flow: FlowState, task: FlowTask, closing: Closing, reading: LaneReading | undefined): void {
  if (task.lane === undefined || !waitsForLane(flow, task, closing)) return;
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
  const { state, url } = checkLanePr(flow, { branch, pr }, reading, command);
  if (state !== "MERGED") {
    throw new Error(`${command}: ${url} is ${state === "OPEN" ? "still open" : "closed without being merged"}.${hint}`);
  }
}
