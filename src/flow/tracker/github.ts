import type { TrackerAdapter, TrackerRef } from "../types";
import { githubEnv } from "../../lib/github-env-scope";

// GitHub tracker adapter backed by the `gh` CLI (spec section 10).

/** How long one `gh` call of a pull request read may take, so a dead connection cannot hang the command. */
const PR_READ_TIMEOUT_MS = 20_000;

/** First line of a message, printable and short: it goes into a one-line refusal. */
function firstLine(text: string): string {
  return (text.trim().split("\n")[0] ?? "").replace(/\p{Cc}/gu, " ").trim().slice(0, 300);
}

async function gh(args: string[], timeoutMs?: number): Promise<{ stdout: string; stderr: string; exitCode: number; stopped: boolean }> {
  // Inside a project card the project's account (./lib/github-env-scope.ts); elsewhere this process's environment.
  const env = githubEnv();
  const proc = Bun.spawn(["gh", ...args], {
    stdout: "pipe",
    stderr: "pipe",
    ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
    ...(env === undefined ? {} : { env: env as Record<string, string> }),
  });
  const output = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const exitCode = await proc.exited;
  // Its output is not waited for: a child it left behind can hold the pipes open.
  if (proc.signalCode) return { stdout: "", stderr: `gh was stopped before it answered (${proc.signalCode})`, exitCode, stopped: true };
  const [stdout, stderr] = await output;
  return { stdout, stderr, exitCode, stopped: false };
}

export const githubAdapter: TrackerAdapter = {
  id: "github",

  async detect(): Promise<boolean> {
    if (!Bun.which("gh")) {
      return false;
    }
    try {
      const result = await gh(["auth", "status"]);
      return result.exitCode === 0;
    } catch {
      return false;
    }
  },

  parseRef(input: string): TrackerRef | null {
    const match = input.match(
      /github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)/,
    );
    if (!match?.[1] || !match[2]) {
      return null;
    }
    return { repo: match[1], number: Number(match[2]) };
  },

  async fetchIssue(ref: TrackerRef): Promise<{ title: string; body: string } | null> {
    try {
      const result = await gh([
        "issue",
        "view",
        String(ref.number),
        "--repo",
        ref.repo,
        "--json",
        "title,body",
      ]);
      if (result.exitCode !== 0) {
        return null;
      }
      const parsed = JSON.parse(result.stdout) as { title?: string; body?: string };
      return { title: parsed.title ?? "", body: parsed.body ?? "" };
    } catch {
      return null;
    }
  },

  async prStatus(url: string, { checks = true, timeoutMs = PR_READ_TIMEOUT_MS } = {}): Promise<{
    exists: boolean;
    isDraft: boolean;
    checksGreen: boolean | null;
    headSha: string | null;
    baseRefName: string | null;
    state: string | null;
    headRefName?: string | null;
    error?: string;
    missing?: boolean;
  }> {
    const unread = (error: string) => ({
      exists: false,
      isDraft: false,
      checksGreen: null,
      headSha: null,
      baseRefName: null,
      state: null,
      error,
    });
    try {
      // `headRefOid` is the head COMMIT of the PR branch, which is what the
      // review gate compares a round's SHA against — not `headRefName`, which is
      // a branch name and moves under the round.
      //
      // `baseRefName` IS a branch name, and that is what it is for: the
      // completion gate compares where the merge landed against the base the
      // flow recorded, and both sides of that comparison are names.
      const view = await gh(["pr", "view", "--json", "isDraft,state,headRefOid,baseRefName,headRefName", "--", url], timeoutMs);
      if (view.exitCode !== 0) {
        const cause = firstLine(view.stderr) || `gh exited ${view.exitCode}`;
        return { ...unread(cause), missing: /could not resolve to a (?:PullRequest|Repository)\b/i.test(cause) };
      }
      const parsed = JSON.parse(view.stdout) as {
        isDraft?: boolean;
        headRefOid?: string;
        baseRefName?: string;
        headRefName?: string;
        state?: string;
      };
      // `gh pr checks` exits 0 when all checks pass, non-zero otherwise; stopped early, it said nothing.
      const checked = checks ? await gh(["pr", "checks", "--", url], timeoutMs) : undefined;
      return {
        exists: true,
        isDraft: parsed.isDraft === true,
        checksGreen: checked === undefined || checked.stopped ? null : checked.exitCode === 0,
        // `null`, never `""`: an older `gh` that does not know the field leaves
        // the head UNKNOWN, and the gate must report that rather than compare
        // against an empty string and call it a mismatch.
        headSha: typeof parsed.headRefOid === "string" && parsed.headRefOid !== "" ? parsed.headRefOid : null,
        // `null`, never `""`, for the reason above: an unread base must stay
        // distinguishable from a base that is genuinely empty, because the gate
        // fails differently for the two.
        baseRefName:
          typeof parsed.baseRefName === "string" && parsed.baseRefName !== "" ? parsed.baseRefName : null,
        // Flow 364: `OPEN`, `MERGED` or `CLOSED`; `null` when `gh` did not say, read as unknown.
        state: typeof parsed.state === "string" && parsed.state !== "" ? parsed.state : null,
        headRefName: typeof parsed.headRefName === "string" && parsed.headRefName !== "" ? parsed.headRefName : null,
      };
    } catch (error) {
      const why = firstLine(error instanceof Error ? error.message : String(error));
      return unread(error instanceof SyntaxError ? `gh answered with something that is not JSON (${why})` : why);
    }
  },

  async comment(ref: TrackerRef, body: string): Promise<boolean> {
    try {
      const result = await gh([
        "issue",
        "comment",
        String(ref.number),
        "--repo",
        ref.repo,
        "--body",
        body,
      ]);
      return result.exitCode === 0;
    } catch {
      return false;
    }
  },
};

/** The PR's own file list, from GitHub; null when `gh` cannot say. Read by the review readiness checklist. */
export async function githubPrFiles(url: string): Promise<string[] | null> {
  try {
    if (!Bun.which("gh")) return null;
    const result = await gh(["pr", "view", "--json", "files", "--jq", ".files[].path", "--", url]);
    if (result.exitCode !== 0) return null;
    return result.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  } catch {
    return null;
  }
}

/** Posts a pull-request review through `gh`; the body travels on stdin, never on the command line. */
export async function githubPostReview(url: string, event: "COMMENT" | "REQUEST_CHANGES" | "APPROVE", body: string): Promise<{ ok: boolean; detail: string }> {
  try {
    if (!Bun.which("gh")) return { ok: false, detail: "gh is not installed" };
    const flag = event === "APPROVE" ? "--approve" : event === "REQUEST_CHANGES" ? "--request-changes" : "--comment";
    const env = githubEnv();
    const proc = Bun.spawn(["gh", "pr", "review", flag, "--body-file", "-", "--", url], { stdin: new Blob([body]), stdout: "pipe", stderr: "pipe", ...(env === undefined ? {} : { env: env as Record<string, string> }) });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { ok: exitCode === 0, detail: (stderr.trim() || stdout.trim() || `gh exited ${exitCode}`).split("\n")[0]! };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}
