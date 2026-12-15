// The session publish path's GitHub port (flow 521 T7). Like Desktop it posts through the reviews API, so the review is
// pinned to `commit_id` and GitHub's answer carries the review's URL for the receipt; a lost response is told apart from
// a certain refusal, and the duplicate marker is looked up among the viewer's reviews of the pull request.

import { githubPostReview } from "../flow/tracker/github";
import { githubEnv } from "../lib/github-env-scope";
import { withCurrentGithubBinding, type GithubConnection } from "./board-github";
import { reviewCommandOptions, reviewTool } from "./github-cli";
import { publicationReviewId } from "./publication-guard";
import { parseGhJson } from "./pr-comments";
import type { HeadInPull, PostResult, ReviewEvent } from "./publish";

const PR_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/;

/** `owner/name` and the number of a GitHub pull request URL, or undefined for anything else. */
export function pullRequestPath(url: string): { repo: string; number: number } | undefined {
  const match = PR_URL.exec(url.trim());
  return match ? { repo: match[1]!, number: Number(match[2]) } : undefined;
}

export type GhRun = (args: string[], stdin?: string) => Promise<{ stdout: string; stderr: string; exitCode: number }>;

/** Runners this module made itself: they spawn the real `gh`, so a missing `gh` is checked and a bare ref falls back. */
const realRunners = new WeakSet<GhRun>();

/**
 * A runner for the real `gh`, with `env` when given. An agent session's own process does not take the project's
 * selected GitHub account (only `keryx review …` commands do), so a publish from a session card ran with whichever
 * account `gh` had active globally: another account got HTTP 404 from a private repository it cannot see.
 */
export function ghRunner(env?: NodeJS.ProcessEnv): GhRun {
  const run: GhRun = async (args, stdin) => {
    // An explicit environment wins; else the enclosing project card's (../lib/github-env-scope.ts); else this process's.
    const use = env ?? githubEnv();
    const proc = Bun.spawn(["gh", ...args], { stdin: stdin === undefined ? "ignore" : new Blob([stdin]), stdout: "pipe", stderr: "pipe",
      ...(use === undefined ? {} : { env: use as Record<string, string> }) });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { stdout, stderr, exitCode };
  };
  realRunners.add(run);
  return run;
}

const runGh: GhRun = ghRunner();

/** The bound runner pins the verified viewer and fences CLI spawn against a project-account switch. */
export function publicationGh(cwd: string, connection: GithubConnection): GhRun {
  return async (args, stdin) => {
    const options = reviewCommandOptions(cwd, connection.env);
    const proc = withCurrentGithubBinding(connection, () => Bun.spawn([reviewTool("gh", connection.env), ...args], {
      cwd, env: options.env, stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
      stdout: "pipe", stderr: "pipe", signal: AbortSignal.timeout(options.timeout),
    }));
    try {
      const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      return { stdout, stderr, exitCode };
    } catch {
      return { stdout: "", stderr: "", exitCode: 1 }; // The subprocess started; its result cannot be established.
    }
  };
}

/** The account `gh` answers as with this runner, for a refusal's message; undefined when it cannot be read. */
async function viewerOf(gh: GhRun): Promise<string | undefined> {
  try {
    const result = await gh(["api", "--hostname", "github.com", "user", "--jq", ".login"]);
    const login = result.stdout.trim();
    return result.exitCode === 0 && /^[A-Za-z0-9-]{1,39}$/.test(login) ? login : undefined;
  } catch {
    return undefined;
  }
}

const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** POST one pull request review. `uncertain` is set when the request may have reached GitHub and its answer was lost. */
export async function githubPostPullReview(ref: string, event: ReviewEvent, body: string, commitId?: string, gh: GhRun = runGh): Promise<PostResult> {
  const pr = pullRequestPath(ref);
  // A ref the reviews API cannot address (a number, a branch, another GitHub host) posts as before flow 521, unpinned.
  if (pr === undefined) return gh === runGh ? githubPostReview(ref, event, body) : { ok: false, detail: `not a GitHub pull request URL: ${ref}` };
  if (realRunners.has(gh) && !Bun.which("gh")) return { ok: false, detail: "gh is not installed" };
  const payload = JSON.stringify({ event, body, ...(commitId === undefined ? {} : { commit_id: commitId }) });
  let result: Awaited<ReturnType<GhRun>>;
  try {
    result = await gh(["api", "--hostname", "github.com", "-X", "POST", `repos/${pr.repo}/pulls/${pr.number}/reviews`, "--input", "-"], payload);
  } catch (error) {
    // gh did not start: nothing reached GitHub.
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
  if (result.exitCode !== 0) {
    // GitHub answered with a refusal only when gh reports a 4xx status; anything else may have landed.
    const status = /\(HTTP (400|401|403|404|422)\)/.exec(result.stderr)?.[1];
    if (status === undefined) return { ok: false, detail: `gh exited ${result.exitCode}`, uncertain: true };
    // GitHub answers 404, not 403, to an account that cannot see a private repository: name the account it answered as,
    // so "HTTP 404" is not read as a missing pull request.
    if (status === "404") {
      const login = await viewerOf(gh);
      return { ok: false, detail: `HTTP 404: GitHub answered as ${login === undefined ? "an account keryx could not read" : `@${login}`}, which cannot see ${pr.repo} or its pull request ${pr.number}. Select the project's account in Settings → Integrations and publish again.` };
    }
    return { ok: false, detail: `HTTP ${status}` };
  }
  let posted: Record<string, unknown> | undefined;
  try {
    posted = object(JSON.parse(result.stdout));
  } catch {
    posted = undefined;
  }
  const id = posted?.id;
  const linkId = publicationReviewId(posted?.html_url, pr);
  const url = linkId !== undefined && (id === undefined || id === linkId) ? posted?.html_url as string
    : posted?.html_url === undefined && typeof id === "number" && Number.isSafeInteger(id) && id > 0
      ? `https://github.com/${pr.repo}/pull/${pr.number}#pullrequestreview-${id}` : undefined;
  return { ok: true, detail: "posted", ...(url === undefined ? {} : { url }) };
}

/**
 * The URL of the viewer's review of `ref` whose body carries `marker`; undefined when none does; null when GitHub could
 * not be read, so the caller cannot tell.
 */
export async function githubFindPublished(ref: string, marker: string, gh: GhRun = runGh, reviewedHead?: string): Promise<string | undefined | null> {
  const pr = pullRequestPath(ref);
  if (pr === undefined || (realRunners.has(gh) && !Bun.which("gh"))) return null;
  try {
    const viewer = await gh(["api", "--hostname", "github.com", "user", "--jq", ".login"]);
    const login = viewer.stdout.trim().toLowerCase();
    if (viewer.exitCode !== 0 || login === "") return null;
    const reviews = await gh(["api", "--hostname", "github.com", "--paginate", `repos/${pr.repo}/pulls/${pr.number}/reviews?per_page=100`]);
    if (reviews.exitCode !== 0) return null;
    const data = parseGhJson(reviews.stdout);
    if (!Array.isArray(data)) return null;
    const matches: string[] = [];
    for (const item of data) {
      const row = object(item);
      const author = object(row?.user)?.login;
      if (typeof author === "string" && author.toLowerCase() === login && typeof row?.body === "string" && row.body.includes(marker)) {
        if (reviewedHead !== undefined && (row.commit_id !== reviewedHead || row.body.trimEnd().split(/\r?\n/).at(-1) !== marker ||
            publicationReviewId(row.html_url, pr) !== row.id || publicationReviewId(row.html_url, pr) === undefined)) continue;
        matches.push(typeof row.html_url === "string" ? row.html_url : `https://github.com/${pr.repo}/pull/${pr.number}`);
      }
    }
    return matches.length === 1 ? matches[0] : matches.length === 0 ? undefined : null;
  } catch {
    return null;
  }
}

/**
 * Whether `reviewed` is still in the pull request's history: GitHub reports `current` ahead of it (`yes`); diverged,
 * behind or identical is `no`. A failed read is `unknown`, never `no`: it is not evidence of a force-push. A ref the
 * compare API cannot address (a number, a branch, another host) is `skip`.
 */
export async function githubReviewedHeadInPull(ref: string, reviewed: string, current: string, gh: GhRun = runGh): Promise<HeadInPull> {
  const pr = pullRequestPath(ref);
  if (pr === undefined) return "skip";
  if (!/^[0-9a-f]{40}$/i.test(reviewed) || !/^[0-9a-f]{40}$/i.test(current)) return "unknown";
  try {
    const result = await gh(["api", "--hostname", "github.com", `repos/${pr.repo}/compare/${reviewed}...${current}?per_page=1`, "--jq", ".status"]);
    const status = result.stdout.trim();
    if (result.exitCode !== 0 || !["ahead", "behind", "diverged", "identical"].includes(status)) return "unknown";
    return status === "ahead" ? "yes" : "no";
  } catch {
    return "unknown";
  }
}
