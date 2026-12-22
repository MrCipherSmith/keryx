// The review floor of the external child channel (keryx-external-child-channel
// specification §2.6, D-13, D-25; lane 3B). Git is real, in temporary
// repositories; stored reviews are real `.metaproject/reviews/pr/*/review.json`
// files written by the review store's own functions. No vendor CLI and no
// network: a child turn is a scripted fake process.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { runAgentTurn, type AgentDeps, type AgentIO, type ApprovalMeta } from "../commands/agent";
import type { PermissionMode } from "../commands/permission-mode";
import type { NormalizedEvent, NormalizedMessage, ProviderDescription, ProviderPort } from "../harness/provider/types";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import { openReviewRound, updateReviewRound } from "../review/review-state";
import { runChildGit } from "./child-channel-git";
import { ChildReviewFloor, storedPullRequestReviews, type ChildWorkSource } from "./child-channel-review";
import { BRIEF, claudeSessionOf, claudeTurn, harness, report, scriptedSpawn, tempRepo, type SpawnCall } from "./child-channel.test-helpers";

const T = 60_000;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function repo(): Promise<string> {
  const r = await tempRepo();
  cleanups.push(r.cleanup);
  return r.root;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await runChildGit(cwd, args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

async function commitFile(cwd: string, file: string, content: string, message: string): Promise<string> {
  await mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await writeFile(path.join(cwd, file), content);
  await git(cwd, "add", "--", file);
  await git(cwd, "commit", "-q", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
}

const BRANCH = "keryx/child/sess1234/notes";

/** A child branch cut from main's HEAD with `n` commits, made the way keryx's turn commits are: on the branch, not on main. */
async function childBranch(root: string, n = 2): Promise<{ base: string; commits: string[]; child: ChildWorkSource }> {
  const base = await git(root, "rev-parse", "HEAD");
  await git(root, "checkout", "-q", "-b", BRANCH);
  const commits: string[] = [];
  for (let i = 1; i <= n; i += 1) commits.push(await commitFile(root, `notes-${i}.txt`, `line ${i}\n`, `Add notes (turn ${i}): wrote notes-${i}.txt`));
  await git(root, "checkout", "-q", "main");
  return { base, commits, child: { name: "notes", branch: BRANCH, base } };
}

function floorFor(root: string, children: () => readonly ChildWorkSource[], dir = path.join(root, ".claude", "session-dir", "children")): ChildReviewFloor {
  return new ChildReviewFloor({ cwd: root, dir: () => dir, children, reviews: storedPullRequestReviews });
}

/** A stored, finished pull-request review of `baseSha..headSha` in `root`, written by the review store itself. */
async function storeReview(root: string, baseSha: string, headSha: string, options: { number?: number; finished?: boolean } = {}): Promise<void> {
  const number = options.number ?? 7;
  const { review } = await openReviewRound(root, {
    pr: { repo: "owner/name", number, url: `https://github.com/owner/name/pull/${number}` },
    baseSha,
    headSha,
  });
  if (options.finished !== false) await updateReviewRound(root, review.id, { state: "ready", verdict: "approve" });
}

describe("the unreviewed-child-work record (§2.6, AC32)", () => {
  test("AC32: a merged child commit records unreviewed child work and sets the floor", async () => {
    const root = await repo();
    const { child, commits } = await childBranch(root);
    const floor = floorFor(root, () => [child]);
    expect(await floor.publishFloor()).toBeUndefined();

    await git(root, "merge", "-q", "--no-ff", "-m", "merge notes", BRANCH);
    const detail = await floor.publishFloor();
    expect(detail).toBeDefined();
    expect(detail).toContain("unreviewed child work in main");
    expect(detail).toContain(`notes (${BRANCH})`);
    for (const sha of commits) expect(detail).toContain(sha.slice(0, 12));
    expect(detail).toContain("pull-request review");
    const record = await floor.record();
    expect(record.map((e) => [e.commit, e.via])).toEqual(commits.map((sha) => [sha, "ancestry"]));
  });

  test("AC32: a fast-forward done outside keryx (any route that makes the commit reachable) is recorded", async () => {
    const root = await repo();
    const { child, commits } = await childBranch(root, 1);
    // Not a merge command at all: the session's branch is moved to the child's tip by a plumbing update.
    await git(root, "update-ref", "refs/heads/main", commits[0]!);
    await git(root, "reset", "-q", "--hard");
    const open = await floorFor(root, () => [child]).scan();
    expect(open.map((e) => e.commit)).toEqual(commits);
  });

  test("a squashed merge is recorded by its patch: the squash commit holds the floor", async () => {
    const root = await repo();
    const { child } = await childBranch(root, 3);
    await git(root, "merge", "-q", "--squash", BRANCH);
    const squash = await (async () => {
      await git(root, "commit", "-q", "-m", "squashed notes");
      return git(root, "rev-parse", "HEAD");
    })();
    const open = await floorFor(root, () => [child]).scan();
    expect(open.map((e) => [e.commit, e.via])).toEqual([[squash, "patch"]]);
  });

  test("a cherry-picked child commit is recorded by its patch", async () => {
    const root = await repo();
    const { child, commits } = await childBranch(root, 2);
    await git(root, "cherry-pick", "-x", commits[1]!);
    const picked = await git(root, "rev-parse", "HEAD");
    const open = await floorFor(root, () => [child]).scan();
    expect(open.map((e) => [e.commit, e.via])).toEqual([[picked, "patch"]]);
  });

  test("a child branch that is not merged sets no floor", async () => {
    const root = await repo();
    const { child } = await childBranch(root);
    await commitFile(root, "own.txt", "the parent's own work\n", "own work");
    const floor = floorFor(root, () => [child]);
    expect(await floor.publishFloor()).toBeUndefined();
    expect(await floor.record()).toEqual([]);
  });

  test("a turn commit keryx noted is found after the parent deleted the child's branch", async () => {
    const root = await repo();
    const { child, commits } = await childBranch(root, 1);
    const floor = floorFor(root, () => []);
    await floor.noteChildCommit(child, commits[0]!);
    await git(root, "merge", "-q", "--no-ff", "-m", "merge notes", BRANCH);
    await git(root, "branch", "-D", BRANCH);
    const open = await floor.scan();
    expect(open.map((e) => e.commit)).toEqual(commits);
  });

  test("the record is stored with the session and restored on load", async () => {
    const root = await repo();
    const { child, commits } = await childBranch(root, 1);
    const dir = path.join(root, ".claude", "session-dir", "children");
    await git(root, "merge", "-q", "--no-ff", "-m", "merge notes", BRANCH);
    await floorFor(root, () => [child], dir).scan();
    expect(existsSync(path.join(dir, "review.json"))).toBe(true);
    const stored = JSON.parse(readFileSync(path.join(dir, "review.json"), "utf8")) as { entries: { commit: string }[] };
    expect(stored.entries.map((e) => e.commit)).toEqual(commits);

    // A loaded session with no live child and the child's branch gone: the floor still stands from the record.
    await git(root, "branch", "-D", BRANCH);
    const reloaded = floorFor(root, () => [], dir);
    expect((await reloaded.record()).map((e) => e.commit)).toEqual(commits);
    expect(await reloaded.publishFloor()).toContain(commits[0]!.slice(0, 12));
  });
});

describe("clearing the record (§2.6, AC43)", () => {
  test("AC43: a stored pull-request review whose range contains the merged commits clears the record", async () => {
    const root = await repo();
    const { child, base } = await childBranch(root);
    await git(root, "merge", "-q", "--no-ff", "-m", "merge notes", BRANCH);
    await commitFile(root, "after.txt", "after\n", "work after the merge");
    const head = await git(root, "rev-parse", "HEAD");
    const floor = floorFor(root, () => [child]);
    expect(await floor.publishFloor()).toBeDefined();

    // The pull request's range is wider than the merge: base..head contains it, by ancestry, not by an equal range.
    await storeReview(root, base, head);
    expect(await floor.publishFloor()).toBeUndefined();
    const record = await floor.record();
    expect(record.length).toBe(2);
    for (const entry of record) expect(entry.reviewedBy).toContain("https://github.com/owner/name/pull/7 round 1 (approve)");
  });

  test("AC43: a review of a range that does not contain the merged commits clears nothing", async () => {
    const root = await repo();
    const { child, base } = await childBranch(root);
    const before = base;
    await commitFile(root, "own.txt", "own\n", "own work before the merge");
    const ownHead = await git(root, "rev-parse", "HEAD");
    await git(root, "merge", "-q", "--no-ff", "-m", "merge notes", BRANCH);
    const merged = await git(root, "rev-parse", "HEAD");
    await commitFile(root, "after.txt", "after\n", "work after the merge");
    const after = await git(root, "rev-parse", "HEAD");
    const floor = floorFor(root, () => [child]);

    // Before the merge: its head does not have the child's commits.
    await storeReview(root, before, ownHead, { number: 1 });
    // After the merge: its base already has them, so they are not in the range.
    await storeReview(root, merged, after, { number: 2 });
    // The right range, but the round has no verdict: not a stored review yet.
    await storeReview(root, before, after, { number: 3, finished: false });

    const detail = await floor.publishFloor();
    expect(detail).toBeDefined();
    expect((await floor.record()).every((e) => e.reviewedBy === undefined)).toBe(true);
  });

  test("AC43: nothing but a review clears it — later commits, a deleted branch and a reset leave the floor", async () => {
    const root = await repo();
    const { child, base } = await childBranch(root, 1);
    const floor = floorFor(root, () => [child]);
    await git(root, "merge", "-q", "--no-ff", "-m", "merge notes", BRANCH);
    expect(await floor.publishFloor()).toBeDefined();
    await commitFile(root, "more.txt", "more\n", "more work");
    expect(await floor.publishFloor()).toBeDefined();
    await git(root, "branch", "-D", BRANCH);
    expect(await floor.publishFloor()).toBeDefined();
    await git(root, "reset", "-q", "--hard", base);
    expect(await floor.publishFloor()).toBeDefined();
  });

  test("a review of the first merge leaves the floor on a second, unreviewed merge", async () => {
    const root = await repo();
    const { child, base, commits } = await childBranch(root, 1);
    const floor = floorFor(root, () => [child]);
    await git(root, "merge", "-q", "--no-ff", "-m", "merge notes", BRANCH);
    const firstMerge = await git(root, "rev-parse", "HEAD");
    await storeReview(root, base, firstMerge);
    expect(await floor.publishFloor()).toBeUndefined();

    await git(root, "checkout", "-q", BRANCH);
    const second = await commitFile(root, "notes-2.txt", "second\n", "Add notes (turn 2): more");
    await git(root, "checkout", "-q", "main");
    await git(root, "merge", "-q", "--no-ff", "-m", "merge notes again", BRANCH);
    const detail = await floor.publishFloor();
    expect(detail).toContain(second.slice(0, 12));
    expect(detail).not.toContain(commits[0]!.slice(0, 12));
  });
});

// ---------------------------------------------------------------------------
// The floor on the session's publish (§2.6): `AgentDeps.publishFloor` through the real `runAgentTurn`.
// ---------------------------------------------------------------------------

const DESCRIPTION: ProviderDescription = {
  capabilities: {
    streaming: true,
    toolCalls: true,
    parallelToolCalls: false,
    structuredOutput: false,
    reasoningMetadata: false,
    promptCaching: false,
    vision: false,
    tokenCounting: false,
    modelListing: false,
  },
  descriptor: { providerId: "scripted" },
};

/** A provider that calls `shell_exec` with `command` once, then answers. */
function shellOnce(command: string): ProviderPort {
  const rounds: Partial<NormalizedEvent>[][] = [
    [
      { kind: "tool_call_start", toolCallId: "c1", toolName: "shell_exec" },
      { kind: "tool_call_end", toolCallId: "c1", input: JSON.stringify({ command }) },
      { kind: "model_end" },
    ],
    [{ kind: "text_delta", text: "done" }, { kind: "model_end" }],
  ];
  let call = 0;
  return {
    describe: () => DESCRIPTION,
    stream: (_request, opts) => {
      const events = rounds[call] ?? [{ kind: "text_delta", text: "done" }, { kind: "model_end" }];
      call += 1;
      return (async function* (): AsyncGenerator<NormalizedEvent> {
        let sequence = 0;
        for (const partial of events) yield { sequence: sequence++, attemptId: opts.attemptId, kind: "model_end", ...partial } as NormalizedEvent;
      })();
    },
  };
}

function shellTool(): { tool: InteractiveTool; ran: () => boolean } {
  let invoked = false;
  return {
    ran: () => invoked,
    tool: {
      definition: {
        name: "shell_exec",
        description: "test shell",
        inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"], additionalProperties: false },
        risk: "shell",
      },
      invoke: async () => {
        invoked = true;
        return { output: "ran", isError: false };
      },
    },
  };
}

let seq = 0;
const idSeq = (): string => `id-${seq++}`;

async function publishTurn(
  mode: PermissionMode,
  command: string,
  publishFloor: AgentDeps["publishFloor"],
  answer: boolean,
): Promise<{ asked: (ApprovalMeta | undefined)[]; ran: boolean; floorCalls: number; outputs: string[] }> {
  const { tool, ran } = shellTool();
  const asked: (ApprovalMeta | undefined)[] = [];
  let floorCalls = 0;
  const io: AgentIO = {
    write: () => {},
    requestApproval: async (_name, _input, meta) => {
      asked.push(meta);
      return answer;
    },
    permissionMode: () => mode,
  };
  const history: NormalizedMessage[] = [];
  await runAgentTurn(
    io,
    {
      provider: shellOnce(command),
      providerId: "s",
      modelId: "m",
      tools: [tool],
      systemInstruction: "sys",
      idSeq,
      ...(publishFloor !== undefined
        ? {
            publishFloor: async (cmd: string) => {
              floorCalls += 1;
              return publishFloor(cmd);
            },
          }
        : {}),
    },
    history,
    "go",
  );
  const outputs = JSON.stringify(history).match(/command not approved[^"]*/g) ?? [];
  return { asked, ran: ran(), floorCalls, outputs };
}

describe("the floor on the session's publish (§2.6)", () => {
  test("AC32: while the record stands, a publish asks in every permission mode, auto included, and names the work", async () => {
    const root = await repo();
    const { child } = await childBranch(root, 1);
    await git(root, "merge", "-q", "--no-ff", "-m", "merge notes", BRANCH);
    const floor = floorFor(root, () => [child]);
    for (const mode of ["ask", "trust", "auto"] as const) {
      const turn = await publishTurn(mode, "git push origin main", () => floor.publishFloor(), true);
      expect(turn.asked.length).toBe(1);
      expect(turn.asked[0]?.publishLease).toBe(true);
      expect(turn.asked[0]?.publishLeaseDetail).toContain("unreviewed child work in main");
      expect(turn.ran).toBe(true);
    }
  });

  test("the first push of merged child work always asks: no pull request, so no review, so auto still asks", async () => {
    const root = await repo();
    const { child } = await childBranch(root, 1);
    await git(root, "merge", "-q", "--no-ff", "-m", "merge notes", BRANCH);
    const turn = await publishTurn("auto", "git push -u origin main", () => floorFor(root, () => [child]).publishFloor(), false);
    expect(turn.asked.length).toBe(1);
    expect(turn.ran).toBe(false);
  });

  test("a refused publish tells the parent what is unreviewed and how to clear it", async () => {
    const detail = "unreviewed child work in main: 1 commit(s) from notes — abc. push the branch, open a pull request and review it";
    const turn = await publishTurn("auto", "git push origin main", async () => detail, false);
    expect(turn.ran).toBe(false);
    expect(turn.outputs.join("\n")).toContain("unreviewed child work in main");
    expect(turn.outputs.join("\n")).toContain("open a pull request and review it");
  });

  test("with no record, auto runs a publish silently; a command that does not publish never asks the floor", async () => {
    const quiet = await publishTurn("auto", "git push origin main", async () => undefined, true);
    expect(quiet.asked.length).toBe(0);
    expect(quiet.ran).toBe(true);
    const status = await publishTurn("auto", "git status", async () => "should not be read", true);
    expect(status.floorCalls).toBe(0);
    expect(status.asked.length).toBe(0);
  });

  test("a floor that cannot be read asks rather than lifts", async () => {
    const turn = await publishTurn("auto", "git push origin main", async () => {
      throw new Error("git is gone");
    }, true);
    expect(turn.asked.length).toBe(1);
    expect(turn.asked[0]?.publishLease).toBe(true);
    expect(turn.asked[0]?.publishLeaseDetail).toContain("could not check");
  });

  test("after a covering review the same publish runs under auto without a prompt", async () => {
    const root = await repo();
    const { child, base } = await childBranch(root, 1);
    await git(root, "merge", "-q", "--no-ff", "-m", "merge notes", BRANCH);
    const head = await git(root, "rev-parse", "HEAD");
    await storeReview(root, base, head);
    const turn = await publishTurn("auto", "git push origin main", () => floorFor(root, () => [child]).publishFloor(), true);
    expect(turn.asked.length).toBe(0);
    expect(turn.ran).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The channel's wiring: a real managed child, its turn commit, a merge by the parent, a reload of the session.
// ---------------------------------------------------------------------------

describe("the channel's review floor (§2.6, §3)", () => {
  function doneTurn(call: SpawnCall) {
    const sid = claudeSessionOf(call.argv) ?? "s-0";
    return claudeTurn(sid, JSON.stringify(report("DONE", { changed_files: [{ path: "notes.txt", change: "added" }] })), {
      effect: async (cwd: string) => {
        await writeFile(path.join(cwd, "notes.txt"), "a\n");
      },
    });
  }

  test(
    "AC32: a child's turn commit merged into the session's branch sets the channel's floor, and a reloaded session keeps it",
    async () => {
      const root = await repo();
      const h = harness(root, { spawn: scriptedSpawn((call) => doneTurn(call)) });
      cleanups.push(() => h.channel.release());
      const started = await h.channel.start({ runtime: { kind: "external", agent: "claude", managed: true }, brief: BRIEF, workerId: "run-review-1", workOrigin: "session" });
      expect("refused" in started).toBe(false);
      const end = Date.now() + 20_000;
      let branch: string | null = null;
      while (Date.now() < end) {
        const [entry] = await h.channel.list();
        if (entry !== undefined && entry.state === "idle" && entry.ahead > 0) {
          branch = entry.branch;
          break;
        }
        await Bun.sleep(20);
      }
      expect(branch).not.toBeNull();
      expect(await h.channel.publishFloor()).toBeUndefined();

      await git(root, "merge", "-q", "--no-ff", "-m", "merge the child", branch!);
      const detail = await h.channel.publishFloor();
      expect(detail).toContain("unreviewed child work in main");
      expect(detail).toContain(branch!);

      // The session is loaded again in a new process: a new channel over the same session directory.
      const reloaded = harness(root, { spawn: scriptedSpawn((call) => doneTurn(call)) });
      cleanups.push(() => reloaded.channel.release());
      await reloaded.channel.restore();
      expect((await reloaded.channel.review.record()).length).toBe(1);
      expect(await reloaded.channel.publishFloor()).toContain(branch!);
    },
    T,
  );
});
