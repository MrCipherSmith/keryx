// Flow 565: `.metaproject/tasks.config.json` `flow.package_storage` ("committed" |
// "local") and the `folder-committed` gate that reads it. Covers `readPackageStorage`,
// what `flow init` stamps and journals, the 7-step decision order of the gate on real
// temporary git repositories (with `.metaproject/` in `.gitignore` where the case
// needs it), `flow check`'s `untracked` warning, and `flow status`'s `storage:` line.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { flowCommand } from "../commands/flow";
import { reservedIds, resolveAllocationScope } from "./allocation";
import { flowFoldersInHead } from "./folder-committed";
import { readPackageStorage } from "./package-storage";
import { commitAll, gitRepo } from "./remote-fixtures";
import { writeCleanReviewPackage } from "./review-fixtures";
import { completionFixHint, createFlowService } from "./service";
import * as store from "./store";
import type { FlowService, FlowServiceDeps, FlowState, GateOutcome, TrackerAdapter } from "./types";

const ROOTS: string[] = [];
const HEAD = "cafe1cafe2cafe3cafe4cafe5cafe6cafe7cafe8";
const PR_URL = "https://github.com/acme/app/pull/1";
const ORIGINAL_CWD = process.cwd();
const realLog = console.log;
let logs: string[] = [];

const LOCAL_DETAIL = "flow packages are local in this project (tasks.config.json flow.package_storage: local)";

beforeEach(() => {
  logs = [];
});

afterEach(async () => {
  console.log = realLog;
  process.chdir(ORIGINAL_CWD);
  process.exitCode = 0;
  await Promise.all(ROOTS.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function fakeTracker(): TrackerAdapter {
  return {
    id: "fake",
    detect: async () => true,
    parseRef: () => null,
    fetchIssue: async () => ({ title: "Issue title", body: "body" }),
    prStatus: async () => ({ exists: true, isDraft: true, checksGreen: true, headSha: HEAD }),
    comment: async () => true,
  };
}

function makeService(): FlowService {
  const deps: FlowServiceDeps = {
    tracker: fakeTracker(),
    healthGate: async () => ({ status: "pass", reasons: [] }),
    now: () => new Date("2026-12-22T10:00:00Z"),
  };
  return createFlowService(deps);
}

async function repo(): Promise<string> {
  const root = await gitRepo("keryx-package-storage-");
  ROOTS.push(root);
  return root;
}

async function plainDir(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-package-storage-plain-"));
  ROOTS.push(root);
  await mkdir(path.join(root, ".metaproject"), { recursive: true });
  return root;
}

async function writeConfig(root: string, body: unknown): Promise<void> {
  const text = typeof body === "string" ? body : JSON.stringify(body, null, 2);
  await writeFile(path.join(root, ".metaproject", "tasks.config.json"), `${text}\n`, "utf8");
}

async function setStorage(root: string, value: string): Promise<void> {
  await writeConfig(root, { flow: { package_storage: value } });
}

/** Ignore the whole `.metaproject/` tree, the way a project that keeps flow packages out of git does. */
async function ignoreMetaproject(root: string): Promise<void> {
  await writeFile(path.join(root, ".gitignore"), ".metaproject/\n", "utf8");
}

async function writeAc(root: string, dir: string): Promise<void> {
  await writeFile(
    path.join(root, ".metaproject", "flows", dir, "acceptance-criteria.md"),
    "# Acceptance Criteria\n\n## Criteria\n\n- AC1: Only criterion\n",
    "utf8",
  );
}

/** Drive a fresh flow to the point where `complete` runs its gates. */
async function driveToGates(root: string, service: FlowService): Promise<{ id: string; dir: string }> {
  const { flow, dir: created } = await service.init({ cwd: root, title: "Gate fixture", owner: "Aleks" });
  const dir = path.basename(created);
  await writeAc(root, dir);
  await service.freeze({ cwd: root, id: flow.id });
  await service.start({ cwd: root, id: flow.id });
  await service.implemented({ cwd: root, id: flow.id, prUrl: PR_URL });
  await service.acConfirm({ cwd: root, id: flow.id, criterion: "AC1" });
  await writeCleanReviewPackage({ cwd: root, flowDir: dir, head: HEAD, prUrl: PR_URL });
  for (const taskId of ["T1", "T2", "T3", "T4"]) {
    await service.taskDone({ cwd: root, id: flow.id, taskId });
  }
  return { id: flow.id, dir };
}

async function readFlow(root: string, dir: string): Promise<FlowState> {
  return JSON.parse(await readFile(path.join(root, ".metaproject", "flows", dir, "flow.json"), "utf8")) as FlowState;
}

function gateOf(gates: GateOutcome[]): GateOutcome | undefined {
  return gates.find((entry) => entry.name === "folder-committed");
}

/** The failure text `folder-committed` gives today, when the folder is simply not committed. */
function uncommittedDetail(dir: string): string {
  return (
    `flow folder ${dir} is not committed. Commit it (git add .metaproject/flows/${dir} && git commit) ` +
    "in the PR that carries the code, then run flow complete again"
  );
}

// --- readPackageStorage ------------------------------------------------------

test("readPackageStorage defaults to committed when there is no tasks.config.json", async () => {
  const root = await plainDir();
  expect(await readPackageStorage(root)).toBe("committed");
});

test("readPackageStorage defaults to committed when the config has no flow section or no package_storage", async () => {
  const root = await plainDir();
  await writeConfig(root, { completion: { requireConfirmation: false } });
  expect(await readPackageStorage(root)).toBe("committed");

  await writeConfig(root, { flow: {} });
  expect(await readPackageStorage(root)).toBe("committed");
});

test("readPackageStorage reads an explicit committed", async () => {
  const root = await plainDir();
  await setStorage(root, "committed");
  expect(await readPackageStorage(root)).toBe("committed");
});

test("readPackageStorage reads local", async () => {
  const root = await plainDir();
  await setStorage(root, "local");
  expect(await readPackageStorage(root)).toBe("local");
});

test("readPackageStorage treats any other value as committed", async () => {
  const root = await plainDir();
  for (const value of ["remote", "LOCAL", "", " local"]) {
    await setStorage(root, value);
    expect(await readPackageStorage(root)).toBe("committed");
  }
  await writeConfig(root, { flow: { package_storage: true } });
  expect(await readPackageStorage(root)).toBe("committed");
  await writeConfig(root, { flow: { package_storage: null } });
  expect(await readPackageStorage(root)).toBe("committed");
});

test("readPackageStorage falls back to committed on a config it cannot read", async () => {
  const root = await plainDir();
  await writeConfig(root, "{ not json");
  expect(await readPackageStorage(root)).toBe("committed");

  await writeConfig(root, "[]");
  expect(await readPackageStorage(root)).toBe("committed");

  await writeConfig(root, { flow: "local" });
  expect(await readPackageStorage(root)).toBe("committed");
});

// --- flow init ---------------------------------------------------------------

test("AC1: flow init in local mode writes gates.folderCommitted false and journals 'package storage: local'", async () => {
  const root = await repo();
  await setStorage(root, "local");

  const { flow, dir } = await makeService().init({ cwd: root, title: "Local package" });

  expect(flow.gates?.folderCommitted).toBe(false);
  expect((await readFlow(root, path.basename(dir))).gates?.folderCommitted).toBe(false);
  const journal = await readFile(path.join(root, ".metaproject", "flows", path.basename(dir), "journal.md"), "utf8");
  expect(journal).toContain("package storage: local");
});

test("flow init in committed mode (explicit or default) still writes folderCommitted true and journals no storage line", async () => {
  const defaulted = await repo();
  const first = await makeService().init({ cwd: defaulted, title: "Default mode" });
  expect(first.flow.gates?.folderCommitted).toBe(true);

  const explicit = await repo();
  await setStorage(explicit, "committed");
  const second = await makeService().init({ cwd: explicit, title: "Explicit mode" });
  expect(second.flow.gates?.folderCommitted).toBe(true);

  for (const [root, dir] of [
    [defaulted, first.dir],
    [explicit, second.dir],
  ] as const) {
    const journal = await readFile(path.join(root, ".metaproject", "flows", path.basename(dir), "journal.md"), "utf8").catch(() => "");
    expect(journal).not.toContain("package storage: local");
  }
});

// --- the gate: a local package ------------------------------------------------

test("AC1: flow complete in local mode reaches done although flow.json is not in HEAD; folder-committed is skipped with the local reason", async () => {
  const root = await repo();
  await setStorage(root, "local");
  const service = makeService();
  const { id, dir } = await driveToGates(root, service);
  expect([...((await flowFoldersInHead(root, [dir])) ?? [])]).toEqual([]);

  const result = await service.complete({ cwd: root, id });

  const gate = gateOf(result.gates);
  expect(gate?.status).toBe("skipped");
  expect(gate?.detail).toBe(LOCAL_DETAIL);
  expect(result.gates.some((entry) => entry.status === "fail")).toBe(false);
  expect(result.passed).toBe(true);
  expect(result.flow.status).toBe("done");
});

test("AC1: a local package is skipped whether or not .metaproject/ is ignored (step 2 comes before any git question)", async () => {
  const root = await repo();
  await setStorage(root, "local");
  await ignoreMetaproject(root);
  const service = makeService();
  const { id } = await driveToGates(root, service);

  const checked = await service.checkComplete({ cwd: root, id });

  expect(gateOf(checked.gates)?.status).toBe("skipped");
  expect(gateOf(checked.gates)?.detail).toBe(LOCAL_DETAIL);
});

test("a local package outside a git repository reports the local reason, not 'not a git repository' (step 2 before step 3)", async () => {
  const root = await plainDir();
  await setStorage(root, "local");
  const service = makeService();
  const { id } = await driveToGates(root, service);

  const result = await service.complete({ cwd: root, id });

  expect(gateOf(result.gates)?.status).toBe("skipped");
  expect(gateOf(result.gates)?.detail).toBe(LOCAL_DETAIL);
  expect(result.flow.status).toBe("done");
});

test("a package with no gates flag stays skipped with the 'created before the gate' reason, also in local mode (step 1)", async () => {
  const root = await repo();
  const service = makeService();
  const { id, dir } = await driveToGates(root, service);
  await setStorage(root, "local");
  const raw = await readFlow(root, dir);
  raw.gates = { tasks: true, review: true, owner: true };
  await writeFile(path.join(root, ".metaproject", "flows", dir, "flow.json"), `${JSON.stringify(raw, null, 2)}\n`, "utf8");

  const result = await service.complete({ cwd: root, id });

  expect(gateOf(result.gates)?.status).toBe("skipped");
  expect(gateOf(result.gates)?.detail).toContain("created before the gate");
});

// --- the gate: a package created committed, mode switched to local -----------

test("AC1: a folderCommitted:true package in local mode is skipped only when git check-ignore confirms the folder is ignored", async () => {
  const root = await repo();
  const service = makeService();
  const { id, dir } = await driveToGates(root, service);
  expect((await readFlow(root, dir)).gates?.folderCommitted).toBe(true);
  await setStorage(root, "local");
  await ignoreMetaproject(root);

  const result = await service.checkComplete({ cwd: root, id });

  const gate = gateOf(result.gates);
  expect(gate?.status).toBe("skipped");
  expect(gate?.detail).toContain(LOCAL_DETAIL);
  expect(gate?.detail).toContain("package created before local mode");
});

test("AC1: a folderCommitted:true package in local mode that is NOT ignored still fails, with today's text (step 7)", async () => {
  const root = await repo();
  const service = makeService();
  const { id, dir } = await driveToGates(root, service);
  await setStorage(root, "local");

  const result = await service.complete({ cwd: root, id });

  const gate = gateOf(result.gates);
  expect(gate?.status).toBe("fail");
  expect(gate?.detail).toBe(uncommittedDetail(dir));
  expect(result.passed).toBe(false);
  expect(result.flow.status).toBe("in-progress");
});

test("a folderCommitted:true package whose flow.json is in HEAD passes in local mode, even if the folder is later ignored (step 4 before step 5)", async () => {
  const root = await repo();
  const service = makeService();
  const { id, dir } = await driveToGates(root, service);
  await commitAll(root);
  await setStorage(root, "local");
  await ignoreMetaproject(root);

  const result = await service.checkComplete({ cwd: root, id });

  expect(gateOf(result.gates)?.status).toBe("pass");
  expect(gateOf(result.gates)?.detail).toContain(dir);
});

test("a folderCommitted:true package outside a git repository is skipped as 'not a git repository' in local mode (step 3 before step 5)", async () => {
  const root = await plainDir();
  const service = makeService();
  const { id } = await driveToGates(root, service);
  await setStorage(root, "local");

  const result = await service.checkComplete({ cwd: root, id });

  expect(gateOf(result.gates)?.status).toBe("skipped");
  expect(gateOf(result.gates)?.detail).toContain("not a git repository");
});

// --- the gate: an ignored folder in committed mode ----------------------------

test("AC2: an ignored flow folder in committed mode fails folder-committed and names flow.package_storage and keryx flow close, without git add or -f", async () => {
  const root = await repo();
  const service = makeService();
  const { id, dir } = await driveToGates(root, service);
  await ignoreMetaproject(root);

  const result = await service.complete({ cwd: root, id });

  const gate = gateOf(result.gates);
  expect(gate?.status).toBe("fail");
  expect(gate?.detail).toContain(dir);
  expect(gate?.detail).toContain("is ignored by git");
  expect(gate?.detail).toContain("flow.package_storage");
  expect(gate?.detail).toContain("keryx flow close");
  expect(gate?.detail).not.toContain("git add");
  expect(gate?.detail).not.toMatch(/(^|\s)-f(\s|$)/);
  expect(gate?.detail).not.toContain("--force");
  expect(result.passed).toBe(false);
  expect(result.flow.status).toBe("in-progress");
});

test("AC2: an explicit committed mode with an ignored folder fails the same way", async () => {
  const root = await repo();
  await setStorage(root, "committed");
  const service = makeService();
  const { id } = await driveToGates(root, service);
  await ignoreMetaproject(root);

  const result = await service.checkComplete({ cwd: root, id });

  const gate = gateOf(result.gates);
  expect(gate?.status).toBe("fail");
  expect(gate?.detail).toContain("flow.package_storage");
  expect(gate?.detail).toContain("keryx flow close");
});

test("AC2: when the folder is not ignored the failure text is unchanged from today", async () => {
  const root = await repo();
  const service = makeService();
  const { id, dir } = await driveToGates(root, service);

  const result = await service.complete({ cwd: root, id });

  const gate = gateOf(result.gates);
  expect(gate?.status).toBe("fail");
  expect(gate?.detail).toBe(uncommittedDetail(dir));
  expect(gate?.detail).not.toContain("flow.package_storage");
  expect(gate?.detail).not.toContain("keryx flow close");
});

test("AC2: an ignored folder that is already in HEAD still passes (step 4 before step 6)", async () => {
  const root = await repo();
  const service = makeService();
  const { id } = await driveToGates(root, service);
  await commitAll(root);
  await ignoreMetaproject(root);

  const result = await service.checkComplete({ cwd: root, id });

  expect(gateOf(result.gates)?.status).toBe("pass");
});

test("completionFixHint for the ignored-folder failure points at tasks.config.json and keryx flow close, never git add", async () => {
  const root = await repo();
  const service = makeService();
  const { id } = await driveToGates(root, service);
  await ignoreMetaproject(root);
  const gate = gateOf((await service.checkComplete({ cwd: root, id })).gates);
  expect(gate?.status).toBe("fail");

  const hint = completionFixHint(gate as GateOutcome, id);

  expect(hint).toContain("tasks.config.json");
  expect(hint).toContain("package_storage");
  expect(hint).toContain(`keryx flow close ${id}`);
  expect(hint).not.toContain("git add");
});

test("completionFixHint for the plain not-committed failure keeps the git add instruction", async () => {
  const root = await repo();
  const service = makeService();
  const { id, dir } = await driveToGates(root, service);
  const gate = gateOf((await service.checkComplete({ cwd: root, id })).gates);

  expect(completionFixHint(gate as GateOutcome, id)).toBe(`git add .metaproject/flows/${dir} && git commit`);
});

// --- flow check ----------------------------------------------------------------

test("AC1: flow check in local mode emits no untracked warning for a flow folder that is not in HEAD", async () => {
  const root = await repo();
  await setStorage(root, "local");
  const service = makeService();
  await service.init({ cwd: root, title: "Local, never committed" });

  const result = await service.check({ cwd: root });

  expect(result.ok).toBe(true);
  expect(result.issues).toEqual([]);
  expect(result.warnings.filter((warning) => warning.kind === "untracked")).toEqual([]);
});

test("flow check in local mode drops the untracked warning for a package created while the project was committed", async () => {
  const root = await repo();
  const service = makeService();
  await service.init({ cwd: root, title: "Created committed" });
  expect((await service.check({ cwd: root })).warnings.map((warning) => warning.kind)).toEqual(["untracked"]);

  await setStorage(root, "local");

  expect((await service.check({ cwd: root })).warnings.filter((warning) => warning.kind === "untracked")).toEqual([]);
});

test("flow check in committed mode keeps the untracked warning (control)", async () => {
  const root = await repo();
  const service = makeService();
  const { dir } = await service.init({ cwd: root, title: "Committed, not yet in HEAD" });
  const localDir = path.basename(dir);

  const result = await service.check({ cwd: root });

  expect(result.warnings).toEqual([
    {
      flow: localDir,
      kind: "untracked",
      message: `flow folder ${localDir} is not committed: commit it in the same PR as the code`,
    },
  ]);
});

// --- flow status ----------------------------------------------------------------

async function statusOutput(root: string, id: string): Promise<string> {
  process.chdir(root);
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  await flowCommand(["status", id]);
  return logs.join("\n");
}

test("AC1: flow status shows 'storage: local' in local mode", async () => {
  const root = await repo();
  await setStorage(root, "local");
  const { flow } = await makeService().init({ cwd: root, title: "Local status" });

  expect(await statusOutput(root, flow.id)).toContain("storage: local");
});

test("flow status shows no storage line in committed mode (control)", async () => {
  const root = await repo();
  const { flow } = await makeService().init({ cwd: root, title: "Committed status" });

  expect(await statusOutput(root, flow.id)).not.toContain("storage: local");
});

test("local: a failed journal line still leaves the number reserved for the clone's other worktrees", async () => {
  const root = await repo();
  await setStorage(root, "local");
  const append = spyOn(store, "appendJournal").mockRejectedValue(new Error("disk full"));
  try {
    await expect(makeService().init({ cwd: root, title: "Reserved" })).rejects.toThrow("disk full");
  } finally {
    append.mockRestore();
  }
  // The package is valid on disk and git-ignored, so only the ledger can tell a sibling worktree.
  const [dir] = await store.listFlowDirs(root);
  expect(await reservedIds(await resolveAllocationScope(root))).toContain(Number(store.flowIdOf(dir!)));
});
