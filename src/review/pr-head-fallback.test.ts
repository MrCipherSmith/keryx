import { expect, test } from "bun:test";
import { completeHeadGate, type PrLookup } from "./complete-head-gate";
import type { GitRunner } from "./git-base";
import { gitPullHead, withGitHeadFallback } from "./pr-head-fallback";

const HEAD = "a".repeat(40);
const MOVED = "b".repeat(40);
const PR = "https://github.com/acme/app/pull/7";

function git(answers: Record<string, { stdout: string; exitCode?: number }>): GitRunner & { calls: string[] } {
  const calls: string[] = [];
  const run = (async (args: string[]) => {
    calls.push(args.join(" "));
    const answer = answers[args.join(" ")];
    return answer === undefined ? { stdout: "", exitCode: 1 } : { stdout: answer.stdout, exitCode: answer.exitCode ?? 0 };
  }) as GitRunner & { calls: string[] };
  run.calls = calls;
  return run;
}

test("the head is read from origin's pull ref when origin is the pull request's repository", async () => {
  for (const origin of ["https://github.com/acme/app.git", "git@github.com:Acme/App.git", "ssh://git@github.com/acme/app"]) {
    const run = git({ "remote get-url origin": { stdout: `${origin}\n` }, "ls-remote --end-of-options origin refs/pull/7/head": { stdout: `${MOVED}\trefs/pull/7/head\n` } });
    expect(await gitPullHead(run, PR)).toBe(MOVED);
  }
});

test("another origin, a failed read, a short answer or a ref that is no pull request gives no head", async () => {
  const fork = git({ "remote get-url origin": { stdout: "https://github.com/someone/app.git\n" }, "ls-remote --end-of-options origin refs/pull/7/head": { stdout: `${MOVED}\trefs/pull/7/head\n` } });
  expect(await gitPullHead(fork, PR)).toBeNull();
  expect(fork.calls).toEqual(["remote get-url origin"]);
  const origin = { "remote get-url origin": { stdout: "https://github.com/acme/app.git\n" } };
  expect(await gitPullHead(git({ ...origin, "ls-remote --end-of-options origin refs/pull/7/head": { stdout: "", exitCode: 128 } }), PR)).toBeNull();
  expect(await gitPullHead(git({ ...origin, "ls-remote --end-of-options origin refs/pull/7/head": { stdout: "" } }), PR)).toBeNull();
  expect(await gitPullHead(git({ ...origin, "ls-remote --end-of-options origin refs/pull/7/head": { stdout: "abc1234\trefs/pull/7/head\n" } }), PR)).toBeNull();
  const none = git({});
  expect(await gitPullHead(none, "feature/branch")).toBeNull();
  expect(none.calls).toEqual([]);
});

test("a tracker that answers is not second-guessed", async () => {
  let read = 0;
  const lookup = withGitHeadFallback(async () => ({ exists: true, state: "OPEN", headSha: HEAD }), async () => { read += 1; return MOVED; });
  expect(await lookup(PR)).toEqual({ exists: true, state: "OPEN", headSha: HEAD });
  expect(read).toBe(0);
});

test("a tracker with no answer, or one that throws, takes the head from git with the state unknown", async () => {
  const silent: PrLookup[] = [async () => null, async () => ({ exists: false }), async () => { throw new Error("gh: not logged in"); }];
  for (const tracker of silent) {
    expect(await withGitHeadFallback(tracker, async () => MOVED)(PR)).toEqual({ exists: true, state: null, headSha: MOVED });
  }
});

test("with no head from git either, the tracker's own result or error comes back", async () => {
  expect(await withGitHeadFallback(async () => null, async () => null)(PR)).toBeNull();
  expect(await withGitHeadFallback(async () => ({ exists: false }), async () => { throw new Error("git"); })(PR)).toEqual({ exists: false });
  await expect(withGitHeadFallback(async () => { throw new Error("gh: not logged in"); }, async () => null)(PR)).rejects.toThrow("gh: not logged in");
});

test("the completion gate refuses a moved head it learned from git, where it used to skip the check", async () => {
  const manifest = { target: { kind: "pr" as const, ref: PR, head: HEAD } };
  const report = "# Review\nNo findings.";
  const skipped = await completeHeadGate({ manifest, report, lookup: async () => null });
  expect(skipped.warnings.join(" ")).toContain("the head and merge check was skipped");
  const lookup = withGitHeadFallback(async () => null, async () => MOVED);
  await expect(completeHeadGate({ manifest, report, lookup })).rejects.toThrow(/head moved/);
  const same = withGitHeadFallback(async () => null, async () => HEAD);
  expect((await completeHeadGate({ manifest, report, lookup: same })).warnings).toEqual([]);
});
