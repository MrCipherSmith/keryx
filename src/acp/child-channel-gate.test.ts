// The gate of the external child channel (specification §2.4, lane 3A).
//
// Two layers. The first pins the gate's decision itself (floors and the mapping
// onto `resolveApprovalDecision`) for every permission mode. The second drives
// a real channel with a gated `claude-cli` child whose process replays the
// transcript claude 2.1.332 recorded with `--permission-prompt-tool stdio`
// (`fixtures/external/live/claude-cli/2026-12-07/permission-prompt-tool-stdio.stream.jsonl`):
// the fake process stops after each `control_request` until keryx answers on
// stdin, as the real CLI does. No vendor CLI is started.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { resolveApprovalDecision, type PermissionMode } from "../commands/permission-mode";
import { isDestructiveCommand } from "../lib/command-risk";
import type { ChildEnvelope } from "../harness/external/child/contract";
import type { ChildFleetEvent } from "./child-channel";
import {
  childPublishes,
  classifyChildRequest,
  commandPaths,
  createChildPermissionGate,
  decideChildRequest,
  gitHistoryWrite,
  type ChildGateContext,
  type ChildPermissionRequest,
} from "./child-channel-gate";
import { ALLOW, claudeAnswers, claudeCommands, fakeClient, interactiveClaude, recorded, REJECT } from "./child-channel-gate.test-helpers";
import { BRIEF, harness, report, scriptedSpawn, tempRepo, testConfig } from "./child-channel.test-helpers";

const T = 60_000;
const MODES: readonly PermissionMode[] = ["ask", "trust", "auto"];
const STDIO = "claude-cli/2026-12-07/permission-prompt-tool-stdio.stream.jsonl";
/** The two requests of the recording, in order. */
const GIT_ADD_ID = "c0569622-7c8e-4528-9d4b-b76a00728bfe";
const PYTHON_ID = "2f71a854-d348-48d8-881e-4cc702000c0e";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function scratch(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-child-gate-")));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function repo(): Promise<string> {
  const r = await tempRepo();
  cleanups.push(r.cleanup);
  return r.root;
}

async function until(ready: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > end) throw new Error("condition not reached");
    await Bun.sleep(5);
  }
}

const exec = (command: string): ChildPermissionRequest => ({ tool: "Bash", kind: "execute", command, paths: [], input: { command } });

function context(worktree: string, mode: PermissionMode, over: Partial<ChildGateContext> = {}): ChildGateContext {
  return { name: "claude-1", runId: "run-1", agent: "claude-cli", worktree, mode, approvalTimeoutMs: 1_000, signal: new AbortController().signal, ...over };
}

// ---------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------

describe("the owner's memory and the assistant's rights (ADR-0006)", () => {
  test("a command that names them is flagged, one that leaves the worktree is refused outright, and a mention is neither", async () => {
    const worktree = await scratch();
    const up = path.relative(worktree, path.join(homedir(), ".keryx", "memory", "decisions", "x.md"));
    for (const command of ["rm ~/.keryx/memory/decisions/x.md", `rm ${up}`]) expect(classifyChildRequest(exec(command), worktree).floor).toContain("outside the child's worktree");
    expect(classifyChildRequest(exec("cp a keryx/assistant/rights.json"), worktree).credentials).toBe(true);
    for (const command of ["rg '.keryx/memory' src", "rm notes.txt"]) {
      const { floor, credentials } = classifyChildRequest(exec(command), worktree);
      expect({ command, floor, credentials }).toEqual({ command, floor: undefined, credentials: false });
    }
  });

  test("an edit that lands there is flagged, whatever the folder it is made from", () => {
    const edit = (file: string): ChildPermissionRequest => ({ tool: "Edit", kind: "edit", paths: [file], input: {} });
    expect(classifyChildRequest(edit(".keryx/memory/decisions/x.md"), homedir()).credentials).toBe(true);
    expect(classifyChildRequest(edit("notes.txt"), homedir()).credentials).toBe(false);
  });
});

describe("the gate's floors and its decision (§2.4)", () => {
  test("AC18 a child's publish command is denied in every mode, without a prompt", async () => {
    const worktree = await scratch();
    const client = fakeClient(() => ALLOW);
    const gate = createChildPermissionGate(client);
    const publishes = [
      "git push origin keryx/child/x",
      "git tag v1 && git push --tags",
      "gh release create v1",
      "gh pr merge 12 --squash",
      "npm publish",
      "bun publish",
      // What codex sends: the command inside the shell it runs it with.
      "/bin/zsh -lc 'git push origin main'",
      "env GIT_TRACE=1 git -C . push",
      "bash -c \"cd sub && npm publish\"",
    ];
    for (const mode of MODES) {
      for (const command of publishes) {
        expect(childPublishes(command)).toBe(true);
        const verdict = await gate.decide(exec(command), context(worktree, mode));
        expect({ command, mode, allow: verdict.allow, by: verdict.by }).toEqual({ command, mode, allow: false, by: "floor" });
        expect(verdict.message).toContain("never publishes");
      }
    }
    expect(client.asked).toHaveLength(0);
    expect(childPublishes("echo 'git push'")).toBe(false);
  });

  test("AC39 a child's request to write git history is denied in every mode, without a prompt; reading git is not", async () => {
    const worktree = await scratch();
    const client = fakeClient(() => ALLOW);
    const gate = createChildPermissionGate(client);
    const writes = [
      "git commit -m wip",
      "git commit --amend --no-edit",
      "git merge main",
      "git rebase main",
      "git reset --hard HEAD~1",
      "git stash",
      "git stash push -m x",
      "git tag v1",
      "git branch feature",
      "git branch -D feature",
      "git checkout -b feature",
      "git checkout main",
      "git switch -c feature",
      "git worktree add ../other",
      "git cherry-pick abc123",
      "git -C . commit -m x",
      "git -c core.hooksPath=/tmp/h commit -m x",
      "git config core.hooksPath hooks",
      "/bin/zsh -lc 'git add -A && git commit -m done'",
      "timeout 30 git pull",
    ];
    for (const mode of MODES) {
      for (const command of writes) {
        expect({ command, why: gitHistoryWrite(command) === undefined ? "none" : "write" }).toEqual({ command, why: "write" });
        const verdict = await gate.decide(exec(command), context(worktree, mode));
        expect({ command, mode, allow: verdict.allow, by: verdict.by }).toEqual({ command, mode, allow: false, by: "floor" });
      }
    }
    expect(client.asked).toHaveLength(0);
    for (const read of ["git status --short", "git diff HEAD", "git log --oneline -5", "git show HEAD", "git branch", "git branch -a", "git tag -l", "git stash list", "git worktree list", "git checkout -- notes.txt", "git config user.name"]) {
      expect({ read, why: gitHistoryWrite(read) }).toEqual({ read, why: undefined });
      // Decided like any other command: in trust mode a plain one runs without a prompt.
      expect((await gate.decide(exec(read), context(worktree, "trust"))).allow).toBe(true);
    }
  });

  test("AC18 a request for a path outside the child's worktree is denied in every mode, without a prompt", async () => {
    const worktree = await scratch();
    const client = fakeClient(() => ALLOW);
    const gate = createChildPermissionGate(client);
    const outside: ChildPermissionRequest[] = [
      { tool: "Edit", kind: "edit", paths: ["/etc/hosts"], input: { file_path: "/etc/hosts" } },
      { tool: "Write", kind: "edit", paths: [path.join(worktree, "..", "sibling.txt")], input: {} },
      { tool: "Read", kind: "read", paths: ["../secret.txt"], input: {} },
      exec("cat ~/.ssh/config"),
      exec("echo hi > /tmp/escape.txt"),
      exec("cd /tmp && ls"),
      exec("cp notes.txt $HOME/notes.txt"),
      { tool: "commandExecution", kind: "execute", command: "ls", cwd: "/tmp", paths: [], input: {} },
      { tool: "fileChange", kind: "edit", paths: ["notes.txt", "/Users/someone/.zshrc"], input: {} },
    ];
    for (const mode of MODES) {
      for (const request of outside) {
        const verdict = await gate.decide(request, context(worktree, mode));
        expect({ tool: request.tool, mode, allow: verdict.allow, by: verdict.by }).toEqual({ tool: request.tool, mode, allow: false, by: "floor" });
        expect(verdict.message).toContain("outside the child's worktree");
      }
    }
    expect(client.asked).toHaveLength(0);
    // Inside the worktree, and harmless devices, are not outside.
    expect(commandPaths("printf 'alpha\\n' > notes.txt 2>/dev/null")).toEqual(["/dev/null"]);
    expect((await gate.decide(exec("printf 'alpha\\n' > notes.txt 2>/dev/null"), context(worktree, "trust"))).allow).toBe(true);
    expect((await gate.decide({ tool: "Edit", kind: "edit", paths: [path.join(worktree, "src", "a.ts")], input: {} }, context(worktree, "trust"))).allow).toBe(true);
  });

  test("AC17 every other request is decided by resolveApprovalDecision with the session's mode", async () => {
    const worktree = await scratch();
    const cases: { request: ChildPermissionRequest; risk: "read" | "write" | "shell" | "destructive"; destructive: boolean; credentials: boolean; losesWork?: boolean }[] = [
      { request: { tool: "Read", kind: "read", paths: ["notes.txt"], input: {} }, risk: "read", destructive: false, credentials: false },
      { request: { tool: "Edit", kind: "edit", paths: ["notes.txt"], input: {} }, risk: "write", destructive: false, credentials: false },
      { request: exec("python3 -c 'print(6*7)'"), risk: "shell", destructive: false, credentials: false },
      // Whatever the classifier makes of it: the gate passes its class on unchanged.
      { request: exec("rm -rf build"), risk: isDestructiveCommand("rm -rf build") ? "destructive" : "shell", destructive: isDestructiveCommand("rm -rf build"), credentials: false, losesWork: true },
      { request: exec("ls -la src"), risk: "shell", destructive: false, credentials: false },
      { request: exec("cat .claude/permissions.json"), risk: "shell", destructive: false, credentials: true },
    ];
    for (const mode of MODES) {
      for (const { request, risk, destructive, credentials, losesWork = false } of cases) {
        const classification = classifyChildRequest(request, worktree);
        expect(classification.floor).toBeUndefined();
        const expected = resolveApprovalDecision({ mode, risk, destructive, credentials, losesWork, sacReviewConfirmation: false, readOnly: false });
        expect({ tool: request.tool, command: request.command, mode, decision: decideChildRequest(classification, mode) }).toEqual({ tool: request.tool, command: request.command, mode, decision: expected });
      }
    }
    // A network tool is denied as the parent's own network risk is.
    expect(decideChildRequest(classifyChildRequest({ tool: "WebFetch", kind: "fetch", paths: [], input: {} }, worktree), "auto")).toBe("deny");
  });

  test("AC17 a request that needs a human is asked with the child's name; an answer decides it; no answer within approvalTimeoutMs is a denial", async () => {
    const worktree = await scratch();
    const waits: boolean[] = [];
    const answers = [ALLOW, REJECT, "never", undefined] as const;
    const client = fakeClient((_r, n) => answers[n]!);
    const gate = createChildPermissionGate(client);
    const ctx = context(worktree, "ask", { approvalTimeoutMs: 40, onHumanWait: (w) => waits.push(w) });
    const allowed = await gate.decide(exec("python3 -c 'print(6*7)'"), ctx);
    expect(allowed).toMatchObject({ allow: true, by: "human" });
    const asked = client.asked[0]!;
    expect(asked.toolCall.title).toBe("@claude-1: run python3 -c 'print(6*7)'");
    expect(asked.toolCall.kind).toBe("execute");
    expect(asked.toolCall.rawInput).toEqual({ child: "claude-1", agent: "claude-cli", request: { command: "python3 -c 'print(6*7)'" } });
    expect(asked.options.map((o) => o.kind)).toEqual(["allow_once", "reject_once"]);
    expect((await gate.decide(exec("make"), ctx)).allow).toBe(false);
    const timedOut = await gate.decide(exec("make test"), ctx);
    expect(timedOut).toMatchObject({ allow: false, by: "timeout" });
    expect(client.withdrawn).toEqual([{ requestId: "perm-3", reason: "no answer within approvalTimeoutMs" }]);
    expect(await gate.decide(exec("make lint"), ctx)).toMatchObject({ allow: false, by: "unanswerable" });
    expect(waits).toEqual([true, false, true, false, true, false, true, false]);
  });

  test("a client that keeps the time itself is not cut short, and says itself when it ran out", async () => {
    const worktree = await scratch();
    const slow = { ...fakeClient(() => ALLOW), keepsTime: () => true, ask: async () => { await Bun.sleep(60); return ALLOW; } };
    const ctx = context(worktree, "ask", { approvalTimeoutMs: 10 });
    expect(await createChildPermissionGate(slow).decide(exec("make"), ctx)).toMatchObject({ allow: true, by: "human" });
    const expired = { ...slow, ask: async () => "expired" as const };
    expect(await createChildPermissionGate(expired).decide(exec("make"), ctx)).toMatchObject({ allow: false, by: "timeout" });
  });
});

// ---------------------------------------------------------------------------
// A gated claude child, on the recorded transcript
// ---------------------------------------------------------------------------

/** The recorded result line, answering with a valid report instead of the recorded prose, so the turn ends cleanly. */
function answering(status: string, rewrite: (line: string) => string = (l) => l): (line: string) => string {
  return (line) => {
    const msg = JSON.parse(line) as Record<string, unknown>;
    if (msg["type"] !== "result") return rewrite(line);
    return JSON.stringify({ ...msg, result: JSON.stringify(report(status)), structured_output: undefined });
  };
}

const CLAUDE = { kind: "external", agent: "claude", managed: true } as const;

function upserts(fleet: readonly ChildFleetEvent[]): Extract<ChildFleetEvent, { kind: "upsert" }>[] {
  return fleet.filter((e): e is Extract<ChildFleetEvent, { kind: "upsert" }> => e.kind === "upsert");
}

function lastEnvelope(fleet: readonly ChildFleetEvent[]): ChildEnvelope | undefined {
  return upserts(fleet)
    .map((e) => e.envelope)
    .filter((e): e is ChildEnvelope => e !== undefined)
    .at(-1);
}

describe("a gated claude child on the recorded stdio transcript (D-19)", () => {
  test("AC17 in trust mode keryx allows plain commands itself and answers claude on stdin; the client is not asked", async () => {
    const root = await repo();
    const spawn = interactiveClaude(() => ({ lines: recorded(STDIO), transform: answering("NEEDS_CONTEXT") }));
    const client = fakeClient(() => ALLOW);
    const h = harness(root, { spawn, permissions: createChildPermissionGate(client), config: testConfig({ isolation: "shared" }) });
    const started = await h.channel.start({ runtime: { ...CLAUDE }, brief: BRIEF, workerId: "run-a", workOrigin: "session" });
    expect(started.ok && started.output).toContain("started @claude-1 (gated)");
    await h.channel.settled();
    const call = spawn.calls[0]!;
    expect(call.argv[call.argv.indexOf("--permission-prompt-tool") + 1]).toBe("stdio");
    const answers = claudeAnswers(call);
    expect(answers.get(GIT_ADD_ID)).toMatchObject({ subtype: "success", behavior: "allow" });
    expect(answers.get(PYTHON_ID)).toMatchObject({ subtype: "success", behavior: "allow" });
    expect(client.asked).toHaveLength(0);
    expect(lastEnvelope(h.fleet)?.measured).toMatchObject({ permission_requests: 2, permission_denials: 0 });
  }, T);

  test("AC17 a request that needs a human goes to the client with the child's name, the child is in approval, and no answer within approvalTimeoutMs is a denial", async () => {
    const root = await repo();
    const spawn = interactiveClaude(() => ({ lines: recorded(STDIO), transform: answering("NEEDS_CONTEXT") }));
    // The first request is answered; the second is never answered.
    const client = fakeClient((_r, n) => (n === 0 ? ALLOW : "never"));
    const h = harness(root, { spawn, permissions: createChildPermissionGate(client), config: testConfig({ isolation: "shared", approvalTimeoutMs: 300 }) });
    await h.channel.start({ runtime: { ...CLAUDE }, brief: BRIEF, workerId: "run-b", workOrigin: "session" });
    // The session's mode is read when each request arrives (§2.4): the operator moved the session to ask.
    h.mode = "ask";
    await until(() => upserts(h.fleet).some((e) => e.status === "approval"));
    await h.channel.settled();
    expect(client.asked).toHaveLength(2);
    expect(client.asked[0]!.toolCall.title).toBe("@claude-1: run git add notes.txt");
    expect(client.asked[0]!.toolCall.rawInput).toEqual({ child: "claude-1", agent: "claude-cli", request: { command: "git add notes.txt", description: "Stage notes.txt" } });
    expect(client.asked[1]!.toolCall.title).toBe("@claude-1: run python3 -c 'print(6*7)'");
    const answers = claudeAnswers(spawn.calls[0]!);
    expect(answers.get(GIT_ADD_ID)?.behavior).toBe("allow");
    expect(answers.get(PYTHON_ID)?.behavior).toBe("deny");
    expect(answers.get(PYTHON_ID)?.message).toContain("nobody answered");
    expect(client.withdrawn.map((w) => w.requestId)).toEqual(["perm-2"]);
    // approval while asked, back to running, then idle.
    const statuses = upserts(h.fleet).map((e) => e.status);
    expect(statuses.indexOf("approval")).toBeGreaterThan(0);
    expect(statuses.at(-1)).toBe("idle");
    expect(lastEnvelope(h.fleet)?.measured).toMatchObject({ permission_requests: 2, permission_denials: 1 });
  }, T);

  test("AC18 a child's publish command and a command outside its worktree are denied in auto mode without a prompt", async () => {
    const root = await repo();
    const spawn = interactiveClaude(() => ({ lines: recorded(STDIO), transform: answering("NEEDS_CONTEXT", claudeCommands(["git push origin main", "cat /etc/hosts"])) }));
    const client = fakeClient(() => ALLOW);
    const h = harness(root, { spawn, permissions: createChildPermissionGate(client), config: testConfig({ isolation: "shared" }) });
    h.mode = "auto";
    await h.channel.start({ runtime: { ...CLAUDE }, brief: BRIEF, workerId: "run-c", workOrigin: "session" });
    await h.channel.settled();
    const answers = claudeAnswers(spawn.calls[0]!);
    expect(answers.get(GIT_ADD_ID)).toMatchObject({ behavior: "deny" });
    expect(answers.get(GIT_ADD_ID)?.message).toContain("never publishes");
    expect(answers.get(PYTHON_ID)).toMatchObject({ behavior: "deny" });
    expect(answers.get(PYTHON_ID)?.message).toContain("outside the child's worktree");
    expect(client.asked).toHaveLength(0);
    expect(lastEnvelope(h.fleet)?.measured).toMatchObject({ permission_requests: 2, permission_denials: 2 });
  }, T);

  test("AC39 a child's git commit and git stash are denied in auto mode without a prompt", async () => {
    const root = await repo();
    const spawn = interactiveClaude(() => ({ lines: recorded(STDIO), transform: answering("NEEDS_CONTEXT", claudeCommands(["git commit -am wip", "git stash"])) }));
    const client = fakeClient(() => ALLOW);
    const h = harness(root, { spawn, permissions: createChildPermissionGate(client), config: testConfig({ isolation: "shared" }) });
    h.mode = "auto";
    await h.channel.start({ runtime: { ...CLAUDE }, brief: BRIEF, workerId: "run-d", workOrigin: "session" });
    await h.channel.settled();
    const answers = claudeAnswers(spawn.calls[0]!);
    expect(answers.get(GIT_ADD_ID)?.message).toContain("never writes git history");
    expect(answers.get(PYTHON_ID)?.message).toContain("never writes git history");
    expect(client.asked).toHaveLength(0);
  }, T);

  test("AC8 child_stop withdraws a permission request still waiting for a human, and the child is stopped", async () => {
    const root = await repo();
    const spawn = interactiveClaude(() => ({ lines: recorded(STDIO), transform: answering("NEEDS_CONTEXT") }));
    const client = fakeClient(() => "never");
    const h = harness(root, { spawn, permissions: createChildPermissionGate(client), config: testConfig({ isolation: "shared", approvalTimeoutMs: 60_000 }) });
    await h.channel.start({ runtime: { ...CLAUDE }, brief: BRIEF, workerId: "run-e", workOrigin: "session" });
    h.mode = "ask";
    await until(() => client.asked.length === 1);
    expect((await h.channel.list())[0]!.state).toBe("approval");
    expect(await h.channel.stop("@claude-1")).toEqual({ state: "stopped" });
    expect(client.withdrawn).toEqual([{ requestId: "perm-1", reason: "the child was stopped" }]);
    expect(spawn.calls[0]!.killed).toBe(true);
  }, T);
});

describe("the restricted tier (§2.4)", () => {
  test("AC19 an agent with no request path is started restricted and its turns never reach the gate", async () => {
    const root = await repo();
    const lines = (rel: string): string[] => recorded(rel);
    const spawn = scriptedSpawn((call) => ({
      stdout: call.argv.includes("--mode") ? lines("antigravity-cli/2026-12-07/resume-accept-edits-command-denied.stream.jsonl") : lines("grok-build/2026-12-07/report-enforced-1.stream.jsonl"),
    }));
    let consulted = 0;
    const h = harness(root, { spawn, permissions: { decide: async () => ((consulted += 1), { allow: true, by: "policy", message: "" }) }, config: testConfig({ isolation: "shared" }) });
    h.mode = "auto";
    const agy = await h.channel.start({ runtime: { kind: "external", agent: "antigravity-cli", managed: true }, brief: BRIEF, workerId: "run-f", workOrigin: "session" });
    const grok = await h.channel.start({ runtime: { kind: "external", agent: "grok-build", managed: true }, brief: BRIEF, workerId: "run-g", workOrigin: "session" });
    expect(agy.ok && agy.output).toContain("started @antigravity-1 (restricted)");
    expect(grok.ok && grok.output).toContain("started @grok-build-1 (restricted)");
    await h.channel.stop("@antigravity-1");
    await h.channel.stop("@grok-build-1");
    const agyArgv = spawn.calls.find((c) => c.argv.includes("--mode"))!.argv;
    expect(agyArgv[agyArgv.indexOf("--mode") + 1]).toBe("accept-edits");
    const grokArgv = spawn.calls.find((c) => c.argv.includes("--allow"))!.argv;
    expect(grokArgv.flatMap((p, i) => (p === "--allow" ? [grokArgv[i + 1]] : []))).toEqual(["Edit", "Write"]);
    for (const argv of [agyArgv, grokArgv]) for (const flag of ["--dangerously-skip-permissions", "--yolo", "--always-approve", "bypassPermissions"]) expect(argv.join(" ")).not.toContain(flag);
    expect(consulted).toBe(0);
    expect((await h.channel.list()).map((c) => c.tier)).toEqual(["restricted", "restricted"]);
  }, T);
});
