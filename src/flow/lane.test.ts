// Flow 571, AC6 and AC7: a task's lane and the `flow task done` gate. The rules run
// through the real service with the pull request reader replaced; the last block
// drives the real command and the real reader against a stand-in `gh`. No test
// reaches GitHub.

import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { uniqueTestRoot } from "../lib/test-tmp";
import { createFlowService } from "./service";
import type { FlowService, FlowState, FlowTask, TrackerAdapter } from "./types";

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
  const service = createFlowService({
    tracker: {
      id: "fake",
      detect: async () => true,
      parseRef: () => null,
      fetchIssue: async () => null,
      prStatus: async (url) => {
        asked.push(url);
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

  test.each(["#7", "7", "-Rother/repo", "https://github.com/acme/app/issues/7", "http://github.com/acme/app/pull/7"])(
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
    ["main", "is the base branch"],
    ["HEAD", "is not a local branch name"],
    ["two words", "is not a local branch name"],
  ])("refuses %s as a lane branch", async (branch, why) => {
    const s = await started();
    expect(await refusal(lane(s, { branch }))).toContain(why);
    expect((await s.task()).lane).toBeUndefined();
  });

  test("refuses an unknown task and a task that is already done", async () => {
    const s = await started();
    expect(await refusal(s.service.taskLane({ cwd: s.root, id: s.id, taskId: "T99", branch: LANE }))).toContain("Task not found: T99");
    await done(s);
    expect(await refusal(lane(s))).toContain("T2 is already done");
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
    "",
  ])("remote %p does not", async (remote) => {
    const s = await started("task-prs", remote);
    s.reads(() => MERGED);
    expect(await refusal(lane(s, { pr: PR }))).toContain("belongs to another repository");
    expect(s.asked).toEqual([]);
  });
});

describe("flow task done with a lane (AC7)", () => {
  test("refuses until the pull request is merged into the flow branch, then closes", async () => {
    const s = await started();
    await lane(s, { pr: PR });
    expect(await refusal(done(s))).toContain(`${PR} is still open`);
    s.reads(() => answer({ state: "CLOSED" }));
    expect(await refusal(done(s))).toContain("closed without being merged");
    const before = await s.task();
    expect(before.status).toBe("todo");
    expect(before.disposition).toBeUndefined();

    s.reads(() => MERGED);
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
    expect((await bare.task()).status).toBe("todo");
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
    const proc = Bun.spawn([process.execPath, CLI, ...args], {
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
  const says = (state: string, base = FLOW_BRANCH): string =>
    `echo '${JSON.stringify({ isDraft: false, state, headRefOid: "abc", baseRefName: base, headRefName: LANE })}'`;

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
        ["echo 'HTTP 401: Bad credentials' >&2; exit 1", "HTTP 401: Bad credentials"],
        ["exit 4", "gh exited 4"],
        ["echo '<html>'", "not JSON"],
        ["echo '{}'", "names no base branch"],
      ] as const) {
        const refused = await keryx(s, gh, "flow", "task", "done", s.id, "T2");
        expect(refused.code).toBe(1);
        expect(refused.out).toContain("could not be read");
        expect(refused.out).toContain(cause);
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
