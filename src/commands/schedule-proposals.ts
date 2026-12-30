// `keryx schedule proposals | publish | discard`: what the operator does with the results of a working
// schedule, and the only code that sends one to GitHub.
//
// A schedule with a matching permission calls the same `publishProposal` for its own result, so what may be
// sent, and where, is checked in one place whoever asked:
//
//   - a fix goes to the branch of the operator's own open pull request, or to a new `keryx/…` branch with a
//     draft pull request, and never to the default branch or the pull request's base;
//   - the remote branch must still hold the commit the fix was made on;
//   - the account must be the one the work was found with;
//   - a review goes through `publishReview`, with its readiness checklist and its one-publication receipt.
//
// Nothing here merges.

import { execFile } from "node:child_process";
import { cardSafe } from "../lib/card-safe";
import { revisionOperand } from "../lib/git-revision";
import { withGithubEnv } from "../lib/github-env-scope";
import { projectGithubEnvironment } from "../review/project-github-env";
import { resolveReviewPackagePath } from "../review/managed";
import { publishReview } from "../review/publish";
import { laterRoundOf, registerSessionPackageForProject, sessionPublication } from "../review/session-attempt";
import { githubFindPublished, githubPostPullReview, githubReviewedHeadInPull } from "../review/session-publish-github";
import { githubPrFiles } from "../flow/tracker/github";
import { nestedAgentScheduleRefusal, resolveOnPath } from "../trigger/schedules";
import { decideProposal, listProposals, readProposal, withPendingProposal, type WorkChange, type WorkProposal } from "../trigger/work-proposals";
import { trackerPrLookup } from "./operator-confirm-review";
import { dropWorkBranch, pushWork, remoteTip, workGit, type WorkGitOptions } from "./work-git";

/** For `../acp`, which reaches core only through a command module. */
export { listProposals, nestedAgentScheduleRefusal, readProposal };

const DIFF_LINES = 400;

export interface PublishDeps {
  readonly gh?: (args: readonly string[]) => Promise<string>;
  readonly git?: WorkGitOptions;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => Date;
  /** Publish the review package as a Comment; the URL, or undefined when the confirmation was declined. */
  readonly publishPackage?: (projectRoot: string, packageId: string, confirm: (body: string, target: string) => Promise<boolean>) => Promise<string | undefined>;
}

export interface PublishRequest {
  readonly by: "operator" | "schedule";
  /** Sees everything that will be sent. False sends nothing. */
  readonly confirm: (title: string, lines: readonly string[]) => Promise<boolean>;
}

/** What publishing `id` would send, without sending it. Throws with the reason when it may not be sent. */
export async function previewProposal(projectRoot: string, id: string, deps: PublishDeps = {}): Promise<{ readonly title: string; readonly lines: readonly string[] }> {
  let shown: { readonly title: string; readonly lines: readonly string[] } | undefined;
  await publishProposal(projectRoot, id, { by: "operator", confirm: async (title, lines) => {
    shown = { title, lines };
    return false;
  } }, deps);
  if (shown === undefined) throw new Error(`result ${id} holds nothing to publish`);
  return shown;
}

/** Send one waiting result. Returns undefined when `confirm` declined. Throws with the reason when it may not be sent. */
export async function publishProposal(projectRoot: string, id: string, request: PublishRequest, deps: PublishDeps = {}): Promise<WorkProposal | undefined> {
  return withPendingProposal(projectRoot, id, async (proposal) => {
    const env = deps.env ?? await projectGithubEnvironment(projectRoot);
    const bin = deps.git?.gh ?? resolveOnPath("gh", env["PATH"]) ?? "gh";
    const git: WorkGitOptions = deps.git ?? { gh: bin, env };
    const gh = deps.gh ?? ((args: readonly string[]) => runGh(bin, args, env));
    const now = deps.now ?? (() => new Date());
    const login = (await gh(["api", "user", "--jq", ".login"])).trim();
    if (login.toLowerCase() !== proposal.login.toLowerCase()) {
      throw new Error(`this was prepared as ${proposal.login}, and gh is signed in as ${login || "nobody"} — switch the account first`);
    }
    if (proposal.review !== undefined) {
      const url = await withGithubEnv(env, () => (deps.publishPackage ?? publishPackage)(projectRoot, proposal.review!.packageId, (body, target) =>
        request.confirm(`Publish this review to ${cardSafe(target)}?`, [`verdict: COMMENT, as ${login}`, ...body.split("\n").map(cardSafe)])));
      return url === undefined ? undefined : decideProposal(projectRoot, proposal, "published", now(), { by: request.by, url: url || proposal.url });
    }
    if (proposal.change === undefined) throw new Error(`result ${id} holds nothing to publish`);
    return publishChange(projectRoot, proposal, proposal.change, request, { gh, git, now });
  });
}

async function publishChange(
  projectRoot: string, proposal: WorkProposal, change: WorkChange, request: PublishRequest,
  { gh, git, now }: { gh: (args: readonly string[]) => Promise<string>; git: WorkGitOptions; now: () => Date },
): Promise<WorkProposal | undefined> {
  const { repo } = proposal;
  const defaultBranch = (await gh(["api", `repos/${repo}`, "--jq", ".default_branch"])).trim();
  if (defaultBranch === "" || [defaultBranch, change.baseBranch, "main", "master"].includes(change.target)) {
    throw new Error(`refusing to push to ${change.target}: a schedule's result never goes to a default or base branch`);
  }
  const tip = (await workGit(projectRoot, ["rev-parse", "--verify", "--quiet", ...revisionOperand(`refs/heads/${change.branch}`)], git).catch(() => "")).trim();
  if (tip !== change.commit) {
    throw new Error(`the local branch ${change.branch} no longer holds the prepared commit ${change.commit.slice(0, 8)} — push it yourself, or run keryx schedule discard ${proposal.id}`);
  }
  if (proposal.kind === "pr-fix") await requireOpenPull(gh, proposal, change);
  const remote = await remoteTip(projectRoot, repo, change.target, git);
  const expected = proposal.kind === "pr-fix" ? change.base : undefined;
  // Equal: an earlier try pushed it and was cut off before the result was recorded.
  if (remote !== change.commit && remote !== expected) {
    throw new Error(`${change.target} on GitHub has changed since this was prepared, so nothing was pushed. The next run looks at the new state.`);
  }
  const title = change.message.split("\n")[0]!;
  const body = [`Fixes #${proposal.number}`, "", proposal.summary.replace(/(?<![\w`])@[\w/-]+/g, "`$&`")].join("\n");
  const diff = (await workGit(projectRoot, ["show", "--format=", "--cc", "--no-ext-diff", "--no-textconv", "--no-color", ...revisionOperand(change.commit), "--"], git)).trimEnd().split("\n");
  const failed = change.commands.filter((command) => !command.ok).length;
  const confirmed = await request.confirm(
    proposal.kind === "pr-fix" ? `Push this fix to pull request #${proposal.number}?` : `Push this fix and open a draft pull request for issue #${proposal.number}?`,
    [
      `${proposal.url} — ${proposal.title}`,
      `why: ${proposal.reason}`,
      `push: ${change.commit.slice(0, 12)} to ${repo}, branch ${change.target}, as ${proposal.login}; nothing is merged`,
      `commit message: ${change.message}`,
      ...(proposal.kind === "issue-fix" ? [`draft pull request into ${change.baseBranch}: ${title}`, ...body.split("\n").map((line) => `  | ${line}`)] : ["what the agent says:", ...proposal.summary.split("\n").map((line) => `  | ${line}`)]),
      `commands the agent ran: ${change.commands.length}${failed > 0 ? `, ${failed} failed` : ""}`,
      ...change.commands.map((command) => `  ${command.ok ? "ok" : "FAILED"}: ${command.command}`),
      `files (${change.files.length}): ${change.files.join(", ")}`,
      ...diff.slice(0, DIFF_LINES),
      ...(diff.length > DIFF_LINES ? [`… ${diff.length - DIFF_LINES} more lines: git show ${change.commit}`] : []),
    ].map(cardSafe),
  );
  if (!confirmed) return undefined;
  if (remote !== change.commit) await pushWork({ projectRoot, repo, commit: change.commit, base: change.base, target: change.target, expected, options: git });
  const url = proposal.kind === "pr-fix" ? proposal.url : await openDraft(gh, repo, change, title, body);
  const done = await decideProposal(projectRoot, proposal, "published", now(), { by: request.by, url });
  await dropWorkBranch(projectRoot, change, git);
  return done;
}

/** The pull request must still be the operator's own, open, and at the commit the fix was made on. */
async function requireOpenPull(gh: (args: readonly string[]) => Promise<string>, proposal: WorkProposal, change: WorkChange): Promise<void> {
  const pull = JSON.parse(await gh(["pr", "view", String(proposal.number), "--repo", proposal.repo, "--json", "state,headRefName,headRefOid,isCrossRepository,author"])) as {
    state?: string; headRefName?: string; headRefOid?: string; isCrossRepository?: boolean; author?: { login?: string };
  };
  if (pull.state !== "OPEN") throw new Error(`pull request #${proposal.number} is no longer open`);
  if (pull.isCrossRepository !== false || pull.headRefName !== change.target || pull.author?.login?.toLowerCase() !== proposal.login.toLowerCase()) {
    throw new Error(`pull request #${proposal.number} is not your own branch ${change.target} any more`);
  }
  if (pull.headRefOid !== change.base && pull.headRefOid !== change.commit) {
    throw new Error(`pull request #${proposal.number} has new commits since this was prepared, so nothing was pushed. The next run looks at the new state.`);
  }
}

async function openDraft(gh: (args: readonly string[]) => Promise<string>, repo: string, change: WorkChange, title: string, body: string): Promise<string> {
  const owner = repo.split("/")[0]!;
  const existing = (await gh(["api", "--method", "GET", `repos/${repo}/pulls`, "-f", `head=${owner}:${change.target}`, "-f", "state=open", "--jq", ".[0].html_url // empty"])).trim();
  if (existing !== "") return existing;
  const url = (await gh(["api", `repos/${repo}/pulls`, "-f", `title=${title}`, "-f", `head=${change.target}`, "-f", `base=${change.baseBranch}`, "-f", `body=${body}`, "-F", "draft=true", "--jq", ".html_url"])).trim();
  if (!url.startsWith("https://github.com/")) throw new Error(`the branch ${change.target} was pushed, but GitHub did not confirm the pull request; publish again to retry`);
  return url;
}

/** The same acceptance as `keryx review publish`: a review whose checklist fails is refused, never posted as partial. */
async function publishPackage(projectRoot: string, packageId: string, confirm: (body: string, target: string) => Promise<boolean>): Promise<string | undefined> {
  const dir = await resolveReviewPackagePath(projectRoot, packageId);
  const readiness = { prLookup: trackerPrLookup, prFiles: githubPrFiles };
  const publication = await sessionPublication(dir, (packageDir) => registerSessionPackageForProject(projectRoot, packageDir, readiness), () => undefined);
  const result = await publishReview(dir, {
    event: "COMMENT", readiness, publication,
    ...(publication !== undefined && { laterRound: async () => laterRoundOf(publication.id) }),
    reviewedHeadInPull: (ref, reviewed, current) => githubReviewedHeadInPull(ref, reviewed, current),
    post: githubPostPullReview, findPublished: githubFindPublished,
    confirm: (body, target) => confirm(body, target),
  });
  return result.posted ? result.url ?? "" : undefined;
}

/** Drop one waiting result: its local branch goes, a review package stays where reviews are kept. */
export async function discardProposal(projectRoot: string, id: string, now: Date = new Date()): Promise<WorkProposal> {
  return withPendingProposal(projectRoot, id, async (proposal) => {
    const done = await decideProposal(projectRoot, proposal, "discarded", now);
    if (proposal.change !== undefined) await dropWorkBranch(projectRoot, proposal.change, { gh: "gh", env: process.env });
    return done;
  });
}

export function proposalLine(proposal: WorkProposal): string {
  const what = proposal.kind === "review" ? "review of PR" : proposal.kind === "pr-fix" ? "fix for PR" : "fix for issue";
  const sent = proposal.sentBy === "schedule" ? " by the schedule itself" : "";
  return cardSafe(`${proposal.id}  [${proposal.status}${sent}]  ${what} #${proposal.number} "${proposal.title}"  (${proposal.schedule}, ${proposal.createdAt})${proposal.resultUrl !== undefined ? `  ${proposal.resultUrl}` : ""}`);
}

/** `keryx schedule proposals [--all] [--json]`. */
export async function proposalsSubcommand(cwd: string, args: readonly string[]): Promise<void> {
  const reads = await listProposals(cwd);
  const shown = reads.filter((read) => !read.ok || args.includes("--all") || read.proposal.status === "pending");
  if (args.includes("--json")) {
    console.log(JSON.stringify(shown.map((read) => (read.ok ? read.proposal : { id: read.id, status: "unreadable", reason: read.reason })), null, 2));
    return;
  }
  if (shown.length === 0) {
    console.log("keryx schedule proposals: no results wait for your decision.");
    return;
  }
  for (const read of shown) {
    if (!read.ok) {
      console.log(`  - ${read.id}  [unreadable]  ${read.reason}`);
      continue;
    }
    console.log(`  - ${proposalLine(read.proposal)}`);
    for (const line of read.proposal.summary.split("\n").slice(0, 6)) console.log(`      ${cardSafe(line)}`);
  }
  console.log("Send one with `keryx schedule publish <id>` (it shows everything first), or drop it with `keryx schedule discard <id>`.");
}

function runGh(bin: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, [...args], { env: { ...env, GH_PROMPT_DISABLED: "1" }, timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error !== null) reject(new Error(`gh: ${stderr.trim().slice(0, 400) || "the request failed"}`));
      else resolve(stdout);
    });
  });
}
