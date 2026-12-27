// Flow 571, AC6 and AC7: a task's lane and the `flow task done` gate. The rules run
// through the real service with the pull request reader replaced; the last block
// drives the real command and the real reader against a stand-in `gh`. No test
// reaches GitHub.

import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { uniqueTestRoot } from "../lib/test-tmp";
import { landedLanes, readLanePr, samePullRequest } from "./lane";
import { createFlowService } from "./service";
import type { FlowService, FlowState, FlowTask, TrackerAdapter } from "./types";
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";

type PrStatus = Awaited<ReturnType<TrackerAdapter["prStatus"]>>;

const CLI = path.join(import.meta.dir, "..", "cli.ts");
const TIMEOUT = 90_000;
const FLOW_BRANCH = "feat/flow";
const LANE = "feat/flow-t2";
const PR = "https://github.com/acme/app/pull/7";
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function git(cwd: string, ...args: string[]): Promise<void> {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "ignore", stderr: "pipe" });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
}

/** The pull request the fake reader answers with: open, from the lane into the flow branch. */
function answer(over: Partial<PrStatus> = {}): PrStatus {
  return {
    exists: true,
    isDraft: false,
    checksGreen: true,
    headSha: "a".repeat(40),
    baseRefName: FLOW_BRANCH,
    headRefName: LANE,
    state: "OPEN",
    ...over,
  };
}
const MERGED = answer({ state: "MERGED" });

type Setup = {
  root: string;
  id: string;
  service: FlowService;
  /** What the reader does from now on. */
  reads: (next: () => PrStatus | Promise<PrStatus>) => void;
  /** Every URL the reader was asked for. */
  asked: string[];
  /** The options it was asked with. */
  options: unknown[];
  flow: () => Promise<FlowState>;
  task: () => Promise<FlowTask>;
  /** Rewrite flow.json: states no command reaches. */
  patch: (change: (flow: FlowState) => void) => Promise<void>;
};

/** A started flow on `feat/flow` in a repository whose origin is acme/app. */
async function started(delivery: "task-prs" | "single-pr" = "task-prs", remote = "https://github.com/acme/app.git"): Promise<Setup> {
  const root = uniqueTestRoot(tmpdir(), "keryx-lane");
  roots.push(root);
  await mkdir(path.join(root, ".metaproject"), { recursive: true });
  await git(root, "init", "-q", "-b", "main");
  await git(root, "config", "user.email", "t@example.com");
  await git(root, "config", "user.name", "t");
  await git(root, "commit", "-q", "--allow-empty", "-m", "base");
  if (remote) await git(root, "remote", "add", "origin", remote);
  await git(root, "switch", "-q", "-c", FLOW_BRANCH);

  let read: () => PrStatus | Promise<PrStatus> = () => answer();
  const asked: string[] = [];
  const options: unknown[] = [];
  const service = createFlowService({
    tracker: {
      id: "fake",
      detect: async () => true,
      parseRef: () => null,
      fetchIssue: async () => null,
      prStatus: async (url, given) => {
        asked.push(url);
        options.push(given);
        return read();
      },
      comment: async () => false,
    },
    healthGate: async () => ({ status: "pass", reasons: [] }),
    now: () => new Date("2026-12-23T10:00:00Z"),
  });
  const created = await service.init({ cwd: root, title: "Lanes", delivery });
  const id = created.flow.id;
  const dir = path.join(root, created.dir);
  await writeFile(
    path.join(dir, "acceptance-criteria.md"),
    "# Acceptance Criteria\n\n## Criteria\n\n- AC1: it works [verify: judged]\n",
    "utf8",
  );
  await service.freeze({ cwd: root, id });
  await service.start({ cwd: root, id });
  const flow = (): Promise<FlowState> => service.get({ cwd: root, id });
  return {
    root,
    id,
    service,
    asked,
    options,
    flow,
    reads: (next) => {
      read = next;
    },
    task: async () => (await flow()).tasks.find((task) => task.id === "T2") as FlowTask,
    patch: async (change) => {
      const file = path.join(dir, "flow.json");
      const state = JSON.parse(await readFile(file, "utf8")) as FlowState;
      change(state);
      await writeFile(file, JSON.stringify(state), "utf8");
    },
  };
}

function lane(s: Setup, input: { branch?: string; pr?: string } = {}): Promise<FlowState> {
  return s.service.taskLane({ cwd: s.root, id: s.id, taskId: "T2", branch: input.branch ?? LANE, pr: input.pr });
}

/** A lane on a task that is already done: no command records one, an older package may hold it. */
function laneOnDone(s: Setup): Promise<void> {
  return s.patch((flow) => {
    (flow.tasks.find((task) => task.id === "T2") as FlowTask).lane = { branch: LANE, pr: PR };
  });
}

function done(s: Setup, input: Partial<Parameters<FlowService["taskDone"]>[0]> = {}): Promise<FlowState> {
  return s.service.taskDone({ cwd: s.root, id: s.id, taskId: "T2", ...input });
}

/** The refusal's message; fails when the call is not refused. */
async function refusal(call: Promise<unknown>): Promise<string> {
  let settled: unknown;
  try {
    settled = await call;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error(`expected a refusal, got ${JSON.stringify(settled)?.slice(0, 200)}`);
}

/** Answers that establish nothing about the pull request, each with the cause the refusal must name. */
const UNREAD: ReadonlyArray<[string, () => PrStatus | Promise<PrStatus>, string]> = [
  ["the reader throws", () => Promise.reject(new Error("network is down")), "network is down"],
  [
    "the reader gives a cause",
    () => answer({ exists: false, state: null, baseRefName: null, headRefName: null, error: "gh: no token" }),
    "gh: no token",
  ],
  // `exists: false` decides even when the rest reads as merged.
  ["the reader gives no cause", () => ({ ...MERGED, exists: false }), "not found or is not accessible"],
  ["no state", () => ({ ...MERGED, state: null }), "names no state"],
  ["an unknown state", () => ({ ...MERGED, state: "LANDED" }), 'unknown state "LANDED"'],
  ["no base branch", () => ({ ...MERGED, baseRefName: null }), "names no base branch"],
  ["no head branch", () => ({ ...MERGED, headRefName: undefined }), "names no head branch"],
];

describe("flow task lane (AC6)", () => {
  test("records the branch, then the pull request, and journals both", async () => {
    const s = await started();
    await lane(s);
    expect((await s.task()).lane).toEqual({ branch: LANE });
    expect((await s.flow()).history.at(-1)).toMatchObject({ event: "task-lane-set", detail: `T2: ${LANE}` });
    expect(s.asked).toEqual([]);

    const flow = await lane(s, { pr: `${PR}/files?w=1` });
    expect((await s.task()).lane).toEqual({ branch: LANE, pr: PR });
    expect(s.asked).toEqual([PR]);
    expect(flow.history.at(-1)).toMatchObject({ event: "task-lane-set", detail: `T2: ${LANE} -> ${PR}` });
    expect(flow.tasks.filter((task) => task.lane !== undefined).map((task) => task.id)).toEqual(["T2"]);
  });

  test("refuses a pull request whose base is not the flow branch, and keeps the record", async () => {
    const s = await started();
    await lane(s);
    s.reads(() => answer({ baseRefName: "main" }));
    expect(await refusal(lane(s, { pr: PR }))).toContain(`goes into "main", not into the flow branch "${FLOW_BRANCH}"`);
    expect((await s.task()).lane).toEqual({ branch: LANE });
  });

  test("refuses a pull request that comes from another branch", async () => {
    const s = await started();
    s.reads(() => answer({ headRefName: "feat/flow-t3" }));
    expect(await refusal(lane(s, { pr: PR }))).toContain('comes from "feat/flow-t3"');
    expect((await s.task()).lane).toBeUndefined();
  });

  test.each(UNREAD)("refuses a pull request it cannot read: %s", async (_name, read, cause) => {
    const s = await started();
    s.reads(read);
    const message = await refusal(lane(s, { pr: PR }));
    expect(message).toContain("could not be read");
    expect(message).toContain(cause);
    expect((await s.task()).lane).toBeUndefined();
  });

  test.each(["#7", "7", "-Rother/repo", "https://github.com/acme/app/issues/7", "http://github.com/acme/app/pull/7", "https://github.com/acme/app/pull/7abc"])(
    "refuses %s: not a pull request URL",
    async (pr) => {
      const s = await started();
      expect(await refusal(lane(s, { pr }))).toContain("is not a pull request URL");
      expect(s.asked).toEqual([]);
    },
  );

  test("keeps the pull request while the branch is the same and drops it with a new branch", async () => {
    const s = await started();
    await lane(s, { pr: PR });
    await lane(s);
    expect((await s.task()).lane).toEqual({ branch: LANE, pr: PR });
    await lane(s, { branch: "feat/flow-t2-again" });
    expect((await s.task()).lane).toEqual({ branch: "feat/flow-t2-again" });
  });

  test("refuses a single-pr flow and a flow without a recorded branch", async () => {
    const single = await started("single-pr");
    expect(await refusal(lane(single))).toContain("delivers as single-pr");
    expect((await single.task()).lane).toBeUndefined();

    const s = await started();
    await s.patch((flow) => {
      delete flow.branch;
    });
    expect(await refusal(lane(s))).toContain(`keryx flow branch set ${s.id}`);
    expect((await s.task()).lane).toBeUndefined();
  });

  test.each([
    [FLOW_BRANCH, "is the flow branch"],
    [`refs/heads/${FLOW_BRANCH}`, "is the flow branch"],
    ["main", "is the default branch of the repository"],
    ["MAIN", "differ only in letter case"],
    [FLOW_BRANCH.toUpperCase(), "is the flow branch"],
    ["HEAD", "is not a local branch name"],
    ["two words", "is not a local branch name"],
  ])("refuses %s as a lane branch", async (branch, why) => {
    const s = await started();
    expect(await refusal(lane(s, { branch }))).toContain(why);
    expect((await s.task()).lane).toBeUndefined();
  });

  test("with another recorded base, refuses the default branch and the base, each by its own name", async () => {
    const s = await started();
    await s.patch((flow) => {
      flow.baseBranch = "release/2";
    });
    const main = await refusal(lane(s, { branch: "main" }));
    expect(main).toContain('"main" is the default branch of the repository');
    expect(main).not.toContain("base branch");
    expect(await refusal(lane(s, { branch: "release/2" }))).toContain('"release/2" is the recorded base branch');
    expect((await s.task()).lane).toBeUndefined();
    await lane(s);
    expect((await s.task()).lane).toEqual({ branch: LANE });
  });

  test("refuses an unknown task and a task that is already done", async () => {
    const s = await started();
    expect(await refusal(s.service.taskLane({ cwd: s.root, id: s.id, taskId: "T99", branch: LANE }))).toContain("Task not found: T99");
    await done(s);
    expect(await refusal(lane(s))).toContain("T2 is already done");
    // A task closed before dispositions were recorded counts as completed.
    await s.patch((flow) => {
      delete (flow.tasks.find((item) => item.id === "T2") as FlowTask).disposition;
    });
    expect(await refusal(lane(s))).toContain("T2 is already done");
  });

  test.each(["skipped", "failed", "blocked"] as const)("a task closed as %s takes no lane", async (disposition) => {
    const s = await started();
    await done(s, { disposition, reason: "r" });
    expect(await refusal(lane(s))).toContain(`T2 is already done (${disposition})`);
    expect((await s.task()).lane).toBeUndefined();
  });

  test("refuses a closed flow and edited criteria", async () => {
    const s = await started();
    const { dir } = (await s.service.list({ cwd: s.root }))[0] as { dir: string };
    const criteria = path.join(s.root, ".metaproject", "flows", path.basename(dir), "acceptance-criteria.md");
    const text = await readFile(criteria, "utf8");
    await writeFile(criteria, `${text}\n- AC2: added [verify: judged]\n`, "utf8");
    expect(await refusal(lane(s))).toContain("Acceptance criteria do not match");
    await writeFile(criteria, text, "utf8");
    await s.patch((flow) => {
      flow.status = "closed";
    });
    expect(await refusal(lane(s))).toContain(`flow task lane: flow ${s.id} is closed`);
    expect((await s.task()).lane).toBeUndefined();
  });

  test("clears a lane recorded by mistake, with a reason in the journal; the task then closes as one without a lane", async () => {
    const s = await started();
    const clear = (reason: string) => s.service.taskLane({ cwd: s.root, id: s.id, taskId: "T2", clear: reason });
    expect(await refusal(clear("r"))).toContain("T2 has no lane");
    await lane(s, { pr: PR });
    expect(await refusal(clear(" "))).toContain("requires --reason");
    expect(await refusal(clear("two\nlines"))).toContain("line");
    expect((await s.task()).lane).toEqual({ branch: LANE, pr: PR });

    const flow = await clear("it is T3's lane");
    expect((await s.task()).lane).toBeUndefined();
    expect(flow.history.at(-1)).toMatchObject({ event: "task-lane-cleared", detail: `T2: ${LANE} -> ${PR} (it is T3's lane)` });
    await done(s);
    expect((await s.task()).status).toBe("done");
  });

  test("a completed task keeps its lane", async () => {
    const s = await started();
    await lane(s, { pr: PR });
    s.reads(() => MERGED);
    await done(s);
    expect(await refusal(s.service.taskLane({ cwd: s.root, id: s.id, taskId: "T2", clear: "r" }))).toContain("T2 is already done");
    expect((await s.task()).lane).toEqual({ branch: LANE, pr: PR });
  });

  test("a cleared lane without a pull request is journaled by its branch", async () => {
    const s = await started();
    await lane(s);
    const flow = await s.service.taskLane({ cwd: s.root, id: s.id, taskId: "T2", clear: "r" });
    expect(flow.history.at(-1)).toMatchObject({ event: "task-lane-cleared", detail: `T2: ${LANE} (r)` });
  });

  test("refuses the branch of another task's lane, so one merge cannot close two tasks", async () => {
    const s = await started();
    await lane(s, { pr: PR });
    const other = (pr?: string) => s.service.taskLane({ cwd: s.root, id: s.id, taskId: "T3", branch: LANE, pr });
    expect(await refusal(other(PR))).toContain(`"${LANE}" is already the lane of T2`);
    expect(await refusal(other())).toContain("--clear");
    expect((await s.flow()).tasks.find((task) => task.id === "T3")?.lane).toBeUndefined();
    await s.service.taskLane({ cwd: s.root, id: s.id, taskId: "T2", clear: "it is T3's" });
    await other(PR);
    expect((await s.flow()).tasks.find((task) => task.id === "T3")?.lane).toEqual({ branch: LANE, pr: PR });

    // A completed task keeps its lane, so the refusal does not send anyone to `--clear`.
    s.reads(() => MERGED);
    await done(s, { taskId: "T3" });
    const message = await refusal(lane(s));
    expect(message).toContain(`"${LANE}" is already the lane of T3`);
    expect(message).not.toContain("--clear");
  });

  test("the case of the task id does not matter, before the lock or under it", async () => {
    const s = await started();
    await s.service.taskLane({ cwd: s.root, id: s.id, taskId: "t2", branch: LANE, pr: PR });
    s.reads(() => MERGED);
    await done(s, { taskId: "t2" });
    expect((await s.task()).status).toBe("done");
  });

  test("`flow branch set` refuses a task's lane as the flow branch", async () => {
    const s = await started();
    await lane(s);
    const set = (branch: string) => s.service.branchSet({ cwd: s.root, id: s.id, branch, reason: "r" });
    expect(await refusal(set(LANE))).toContain(`"${LANE}" is the lane of T2`);
    expect((await s.flow()).branch).toBe(FLOW_BRANCH);
    await set("feat/flow-renamed");
    expect((await s.flow()).branch).toBe("feat/flow-renamed");
  });

  test("fixes the delivery mode, so the gate cannot be switched off under a lane", async () => {
    const s = await started();
    await lane(s);
    const call = s.service.deliverySet({ cwd: s.root, id: s.id, delivery: "single-pr", reason: "r" });
    expect(await refusal(call)).toContain("T2 of flow " + s.id + " already has a lane");
  });
});

describe("which repository a pull request belongs to", () => {
  test.each([
    "https://github.com/acme/app",
    "https://x-access-token@github.com/acme/app.git",
    "git@github.com:acme/app.git",
    "git@github-work:acme/app.git",
    "ssh://git@github.com/acme/app.git",
    "https://github.com/Acme/App.git",
    "https://github.com:443/acme/app.git",
    "ssh://git@ssh.github.com:443/acme/app.git",
    "git@github.com-work:acme/app.git",
    "git@github.com_work:acme/app.git",
    "https://GitHub.com/acme/app.git",
  ])("remote %s owns it", async (remote) => {
    const s = await started("task-prs", remote);
    await lane(s, { pr: PR });
    expect((await s.task()).lane?.pr).toBe(PR);
  });

  test.each([
    "https://github.com/acme/other.git",
    "https://github.com/other/app.git",
    "https://git.example.com/acme/app.git",
    "git@github.com:acme/app-two.git",
    "git@git.example.com:acme/app.git",
    "https://gitserver/acme/app.git",
    "git@mygithub.com:acme/app.git",
    "git@github.company.com:acme/app.git",
    "ssh://git@ssh.github.company.com/acme/app.git",
    "",
  ])("remote %p does not", async (remote) => {
    const s = await started("task-prs", remote);
    s.reads(() => MERGED);
    expect(await refusal(lane(s, { pr: PR }))).toContain("belongs to another repository");
    expect(s.asked).toEqual([]);
  });

  // `gh` would be pointed at the host, with whatever credentials it has for it.
  test.each(["git@github.com:acme/app.git", "git@github-work:acme/app.git"])(
    "with the SSH remote %s, a URL on another host is not asked",
    async (remote) => {
      const s = await started("task-prs", remote);
      expect(await refusal(lane(s, { pr: "https://evil.example/acme/app/pull/7" }))).toContain("belongs to another repository");
      expect(s.asked).toEqual([]);
    },
  );

  test("an SSH remote of another host owns the pull requests of that host", async () => {
    const s = await started("task-prs", "git@git.example.com:acme/app.git");
    await lane(s, { pr: "https://git.example.com/acme/app/pull/7" });
    expect(s.asked).toEqual(["https://git.example.com/acme/app/pull/7"]);
  });

  test("any remote will do, and the case of the URL does not matter", async () => {
    const s = await started("task-prs", "https://github.com/me/app.git");
    await git(s.root, "remote", "add", "upstream", "https://github.com/acme/app.git");
    await lane(s, { pr: "https://GitHub.com/Acme/App/pull/7" });
    expect(s.asked).toHaveLength(1);
  });

  test("remotes that cannot be listed are named as the cause", async () => {
    const s = await started();
    await rm(path.join(s.root, ".git"), { recursive: true, force: true });
    const reading = await readLanePr(s.root, null, PR);
    expect(reading).toMatchObject({ refusal: expect.stringContaining("`git remote -v` exited") });
    const nowhere = await readLanePr(path.join(s.root, "missing"), null, PR);
    expect(nowhere).toMatchObject({ refusal: expect.stringContaining("`git remote -v` did not start") });
  });
});

describe("samePullRequest", () => {
  const GHE = "https://git.example.com/acme/app/pull/7";
  test.each([
    [PR, `${PR}/files`],
    [PR, "http://GitHub.com/ACME/App/pull/7?w=1"],
    [PR, "github.com/acme/app/pull/7"],
    [PR, "https://www.github.com/acme/app/pull/7"],
    [PR, "acme/app#7"],
    [PR, "#7"],
    [GHE, `${GHE}/`],
    [GHE, "Acme/App#7"],
    [GHE, "https://git.example.com:8443/acme/app/pull/7"],
    ["https://git.example.com:8443/acme/app/pull/7", "https://git.example.com:8443/acme/app/pull/7/files"],
    [GHE, "https://someone@git.example.com/acme/app/pull/7"],
    [GHE, "https://someone:word@git.example.com:8443/acme/app/pull/7"],
    [PR, "https://someone@www.github.com:443/acme/app/pull/7"],
    ["7", "acme/app#7"],
  ])("%s and %s are one, asked either way", (a, b) => {
    expect(samePullRequest(a, b)).toBe(true);
    expect(samePullRequest(b, a)).toBe(true);
  });

  test.each([
    [PR, GHE],
    // What stands before the "@" is a user name, whatever it looks like: the host is git.example.com.
    [PR, "https://github.com@git.example.com/acme/app/pull/7"],
    [PR, "https://github.com:443@git.example.com/acme/app/pull/7"],
    [GHE, "https://git.example.com:8443/acme/app/pull/8"],
    [PR, "https://github.com/acme/app/pull/77"],
    [PR, "https://github.com/acme/app/issues/7"],
    [PR, "acme/other#7"],
    [PR, "8"],
    [PR, "feat/flow-t2"],
    ["feat/flow-t2", "feat/flow-t2"],
  ])("%s and %s are not", (a, b) => {
    expect(samePullRequest(a, b)).toBe(false);
    expect(samePullRequest(b, a)).toBe(false);
  });
});

test("landedLanes: only the pull requests of completed tasks of a task-prs flow", () => {
  const item = (id: string, over: Partial<FlowTask>): FlowTask => ({
    id,
    title: id,
    kind: "implement",
    status: "done",
    disposition: "completed",
    lane: { branch: id, pr: `https://github.com/acme/app/pull/${id.slice(1)}` },
    ...over,
  });
  const tasks = [
    item("T1", {}),
    item("T2", { disposition: undefined }),
    item("T3", { disposition: "skipped", dispositionReason: "dropped" }),
    item("T4", { status: "in-progress", disposition: undefined }),
    item("T5", { lane: undefined }),
    item("T6", { lane: { branch: "T6" } }),
  ];
  expect(landedLanes({ delivery: "task-prs", tasks }).map((landed) => landed.taskId)).toEqual(["T1", "T2"]);
  expect(landedLanes({ delivery: "single-pr", tasks })).toEqual([]);
  expect(landedLanes({ tasks })).toEqual([]);
});

describe("the pull request is read before the flow lock and judged under it", () => {
  test("another writer gets through while GitHub is being asked", async () => {
    const s = await started();
    const other = async (): Promise<unknown> => s.service.taskAttempt({ cwd: s.root, id: s.id, taskId: "T1", outcome: "started" });
    s.reads(async () => {
      await other();
      return answer();
    });
    await lane(s, { pr: PR });
    s.reads(async () => {
      await other();
      return MERGED;
    });
    await done(s);
    const flow = await s.flow();
    expect(flow.tasks.find((task) => task.id === "T1")?.attempts?.count).toBe(2);
    expect(flow.tasks.find((task) => task.id === "T2")).toMatchObject({ status: "done", lane: { branch: LANE, pr: PR } });
  });

  test("a lane changed meanwhile is not closed on the old answer", async () => {
    const s = await started();
    await lane(s, { pr: PR });
    const change = (next: FlowTask["lane"]) =>
      s.patch((flow) => {
        (flow.tasks.find((task) => task.id === "T2") as FlowTask).lane = next;
      });
    s.reads(async () => {
      await change({ branch: LANE, pr: "https://github.com/acme/app/pull/8" });
      return MERGED;
    });
    expect(await refusal(done(s))).toContain("changed while its pull request was being read");
    await change({ branch: LANE, pr: PR });
    s.reads(async () => {
      await change({ branch: "feat/other", pr: PR });
      return MERGED;
    });
    expect(await refusal(done(s))).toContain(`comes from "${LANE}"`);
    expect((await s.task()).status).toBe("todo");
  });

  test("a flow branch changed meanwhile is the one the base is held against", async () => {
    const s = await started();
    await lane(s, { pr: PR });
    s.reads(async () => {
      await s.service.branchSet({ cwd: s.root, id: s.id, branch: "feat/renamed", reason: "r" });
      return MERGED;
    });
    expect(await refusal(done(s))).toContain('not into the flow branch "feat/renamed"');
    expect((await s.task()).status).toBe("todo");
  });
});

describe("flow task done with a lane (AC7)", () => {
  test("refuses until the pull request is merged into the flow branch, then closes", async () => {
    const s = await started();
    await lane(s, { pr: PR });
    expect(await refusal(done(s))).toContain(`${PR} is still open`);
    // The checks say nothing about a merge, so they are not read.
    expect(s.options).toEqual([{ checks: false }, { checks: false }]);
    s.reads(() => answer({ state: "CLOSED" }));
    expect(await refusal(done(s))).toContain("closed without being merged");
    const before = await s.task();
    expect(before.status).toBe("todo");
    expect(before.disposition).toBeUndefined();

    s.reads(() => answer({ state: "merged" }));
    await done(s);
    expect(await s.task()).toMatchObject({ status: "done", disposition: "completed", lane: { branch: LANE, pr: PR } });
  });

  test.each(UNREAD)("never passes unread: %s", async (_name, read, cause) => {
    const s = await started();
    await lane(s, { pr: PR });
    s.reads(read);
    const message = await refusal(done(s));
    expect(message).toContain("could not be read");
    expect(message).toContain(cause);
    expect((await s.task()).status).toBe("todo");
  });

  test("refuses without a pull request reader", async () => {
    const s = await started();
    await lane(s, { pr: PR });
    const blind = createFlowService({
      tracker: null,
      healthGate: async () => ({ status: "pass", reasons: [] }),
      now: () => new Date(),
    });
    expect(await refusal(blind.taskDone({ cwd: s.root, id: s.id, taskId: "T2" }))).toContain("no pull request reader");
    expect((await s.task()).status).toBe("todo");
  });

  test("refuses a pull request merged into another branch, also one retargeted after it was recorded", async () => {
    const s = await started();
    await lane(s, { pr: PR });
    s.reads(() => ({ ...MERGED, baseRefName: "main" }));
    expect(await refusal(done(s))).toContain('goes into "main"');
    expect((await s.task()).status).toBe("todo");
  });

  test("refuses a recorded pull request of another repository", async () => {
    const s = await started();
    await lane(s, { pr: PR });
    await s.patch((flow) => {
      const task = flow.tasks.find((item) => item.id === "T2") as FlowTask;
      task.lane = { branch: LANE, pr: "https://github.com/other/app/pull/7" };
    });
    s.reads(() => MERGED);
    expect(await refusal(done(s))).toContain("belongs to another repository");
  });

  test("refuses when the flow has lost its recorded branch, and says how to record it", async () => {
    const s = await started();
    await lane(s, { pr: PR });
    await s.patch((flow) => {
      delete flow.branch;
    });
    s.reads(() => MERGED);
    expect(await refusal(done(s))).toContain(`keryx flow branch set ${s.id}`);
    expect((await s.task()).status).toBe("todo");
  });

  test("a closed flow is refused without asking GitHub", async () => {
    const s = await started();
    await lane(s, { pr: PR });
    s.asked.length = 0;
    await s.patch((flow) => {
      flow.status = "closed";
    });
    expect(await refusal(done(s))).toContain(`flow task done: flow ${s.id} is closed`);
    expect(s.asked).toEqual([]);
  });

  test("refuses a lane that has no pull request", async () => {
    const s = await started();
    await lane(s);
    s.reads(() => MERGED);
    expect(await refusal(done(s))).toContain("has no pull request");
    expect((await s.task()).status).toBe("todo");
  });

  test("a skip with a reason closes without reading; one without a reason does not", async () => {
    const s = await started();
    await lane(s, { pr: PR });
    s.asked.length = 0;
    await done(s, { disposition: "skipped", reason: "not needed" });
    expect(await s.task()).toMatchObject({ status: "done", disposition: "skipped", dispositionReason: "not needed" });
    expect(s.asked).toEqual([]);
    // Closing it again keeps the recorded skip and its reason.
    await done(s);
    expect((await s.task()).disposition).toBe("skipped");

    const bare = await started();
    await lane(bare, { pr: PR });
    expect(await refusal(done(bare, { disposition: "skipped" }))).toContain("still open");
    expect(await refusal(done(bare, { disposition: "skipped", reason: "  " }))).toContain("still open");
    expect((await bare.task()).status).toBe("todo");

    // Skipped without a reason before it had a lane: there is no recorded reason to keep.
    const unreasoned = await started();
    await done(unreasoned, { disposition: "skipped" });
    await laneOnDone(unreasoned);
    expect(await refusal(done(unreasoned))).toContain("still open");
    expect(await refusal(done(unreasoned, { disposition: "skipped" }))).toContain("still open");
  });

  test.each(["failed", "blocked", "completed"] as const)("--disposition %s with a reason is no way around it", async (disposition) => {
    const s = await started();
    await lane(s, { pr: PR });
    expect(await refusal(done(s, { disposition, reason: "r" }))).toContain("still open");
    expect((await s.task()).attempts?.count ?? 0).toBe(0);
  });

  test("a recorded skip does not carry over to another disposition", async () => {
    const s = await started();
    await lane(s, { pr: PR });
    await done(s, { disposition: "skipped", reason: "not needed" });
    expect(await refusal(done(s, { disposition: "completed" }))).toContain("still open");
    expect((await s.task()).disposition).toBe("skipped");
  });

  test("the reason of an earlier disposition does not justify a skip", async () => {
    const s = await started();
    await done(s, { disposition: "blocked", reason: "waiting" });
    await laneOnDone(s);
    expect(await refusal(done(s, { disposition: "skipped" }))).toContain("still open");
    expect((await s.task()).disposition).toBe("blocked");
  });

  test("a task without a lane and a single-pr flow close as before, unread", async () => {
    const s = await started();
    await done(s);
    expect((await s.task()).status).toBe("done");
    expect(s.asked).toEqual([]);

    const single = await started("single-pr");
    await single.patch((flow) => {
      (flow.tasks.find((item) => item.id === "T2") as FlowTask).lane = { branch: LANE, pr: PR };
    });
    await done(single);
    expect((await single.task()).status).toBe("done");
    expect(single.asked).toEqual([]);
  });
});

describe("the command and the gh reader", () => {
  /** Runs the CLI with a stand-in `gh` (or none on PATH) as its only way to GitHub. */
  async function keryx(s: Setup, gh: string | undefined, ...args: string[]): Promise<{ code: number; out: string }> {
    const bin = path.join(s.root, "bin");
    await rm(bin, { recursive: true, force: true });
    await mkdir(bin, { recursive: true });
    if (gh !== undefined) {
      await writeFile(path.join(bin, "gh"), `#!/bin/sh\n${gh}\n`, "utf8");
      await chmod(path.join(bin, "gh"), 0o755);
    }
    const gitDir = path.dirname(Bun.which("git") as string);
    // Without a stand-in, a `gh` installed beside git must stay out of reach.
    await writeFile(path.join(bin, "git"), `#!/bin/sh\nPATH="${gitDir}:/usr/bin:/bin" exec "${gitDir}/git" "$@"\n`, "utf8");
    await chmod(path.join(bin, "git"), 0o755);
    const proc = Bun.spawn([process.execPath, ...SAFE_BUN_SPAWN_ARGS, CLI, ...args], {
      cwd: s.root,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, PATH: gh === undefined ? bin : `${bin}:/usr/bin:/bin`, NO_COLOR: "1", KERYX_NONINTERACTIVE: "1" },
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, out: `${stdout}${stderr}` };
  }
  // Like the real one, it answers with the fields it was asked for: without `headRefName` in the request there is no answer.
  const says = (state: string, base = FLOW_BRANCH): string =>
    `case "$*" in *state*baseRefName,headRefName*) ;; *) echo "asked: $*" >&2; exit 1 ;; esac\necho '${JSON.stringify({ isDraft: false, state, headRefOid: "abc", baseRefName: base, headRefName: LANE })}'`;

  test(
    "records a lane, refuses while open and closes once merged",
    async () => {
      const s = await started();
      const args = ["flow", "task", "lane", s.id, "T2", "--branch", LANE, "--pr", PR];
      const wrong = await keryx(s, says("OPEN", "main"), ...args);
      expect(wrong.code).toBe(1);
      expect(wrong.out).toContain('goes into "main"');

      const set = await keryx(s, says("OPEN"), ...args);
      expect(set.code).toBe(0);
      expect(set.out).toContain(PR);

      const open = await keryx(s, says("OPEN"), "flow", "task", "done", s.id, "T2");
      expect(open.code).toBe(1);
      expect(open.out).toContain("still open");

      const cleared = await keryx(s, "exit 1", "flow", "task", "lane", s.id, "T2", "--clear", "--reason", "wrong task");
      expect(cleared.code).toBe(0);
      expect(cleared.out).toContain("cleared");
      expect((await s.task()).lane).toBeUndefined();
      expect((await keryx(s, says("OPEN"), ...args)).code).toBe(0);

      const merged = await keryx(s, says("MERGED"), "flow", "task", "done", s.id, "T2");
      expect(merged.code).toBe(0);
      expect((await s.task()).status).toBe("done");
    },
    TIMEOUT,
  );

  test(
    "names why gh could not read the pull request",
    async () => {
      const s = await started();
      await lane(s, { pr: PR });
      for (const [gh, cause] of [
        [undefined, "gh"],
        ["kill -9 $$", "gh was stopped before it answered"],
        ["printf 'first\\033[31m line\\nsecond line\\n' >&2; exit 1", "could not be read: first [31m line"],
        ["echo 'HTTP 401: Bad credentials' >&2; exit 1", "HTTP 401: Bad credentials"],
        ["exit 4", "gh exited 4"],
        ["echo '<html>'", "not JSON"],
        ["echo '{}'", "names no base branch"],
      ] as const) {
        const refused = await keryx(s, gh, "flow", "task", "done", s.id, "T2");
        expect(refused.code).toBe(1);
        expect(refused.out).toContain("could not be read");
        expect(refused.out).toContain(cause);
        // One printable line, and a missing `gh` is not reported as a bad answer.
        for (const stray of ["second line", "\u001b", ...(gh === undefined ? ["not JSON"] : [])]) expect(refused.out).not.toContain(stray);
      }
      expect((await s.task()).status).toBe("todo");
    },
    TIMEOUT,
  );

  test(
    "refuses arguments it does not know",
    async () => {
      const s = await started();
      for (const args of [
        [s.id, "T2"],
        [s.id, "T2", "--branch", LANE, "extra"],
        [s.id, "T2", "--branch", LANE, "--url", PR],
        [s.id, "T2", "--branch", LANE, "--branch", "other"],
        [s.id, "T2", "--branch", "--pr", PR],
        [s.id, "T2", "--branch", LANE, "--pr", " "],
        [s.id, "T2", "--branch", LANE, "--pr", PR, "--pr", PR],
        [s.id, "T2", "--branch", LANE, "--reason", "r"],
        [s.id, "T2", "--clear"],
        [s.id, "T2", "--clear", "--reason", " "],
        [s.id, "T2", "--clear", "--reason", "r", "--branch", LANE],
        [s.id, "T2", "--clear", "--reason", "r", "--pr", PR],
        [s.id, "T2", "--clear", "--reason", "r", "--reason", "r"],
      ]) {
        const refused = await keryx(s, "exit 1", "flow", "task", "lane", ...args);
        expect(refused.code).toBe(1);
        expect(refused.out).toContain("Usage: keryx flow task lane");
      }
      expect((await s.task()).lane).toBeUndefined();
    },
    TIMEOUT,
  );
});
