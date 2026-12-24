// `keryx agents external run` (flow 292, AC8/AC11).
//
// The command drives one registry ACP agent through `runExternalChild`, behind
// the same gates every external run has. Every refusal here is NAMED — a silent
// no-op would leave the operator believing an agent ran.

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CI_ENV_VARS, ENV_KERYX_TRANSPORT, EXTERNAL_AGENTS_DEFAULTS, type ExternalAgentsConfig } from "../capability/external-agents";
import type { CreatedWorktree, WorktreeMergeResult, WorktreePort } from "../harness/child/worktree";
import type { ExternalChildOutcome } from "../harness/external/runtime";
import { withoutGitDiscoveryOverrides } from "../lib/git-env";
import { PassThrough } from "node:stream";
import type { Interface } from "node:readline";
import { answerAcpPermission, clampForeignMode } from "../harness/external/acp-permission";
import type { ExternalSpawnOptions, ExternalSpawnPort, SpawnedProcess } from "../harness/external/supervise";
import { agentsExternalCommand, renderWriteRun, terminalApprover, type AgentsExternalDeps } from "./agents-external";

const FAKE_AGENT = fileURLToPath(new URL("../../fixtures/external/acp/fake-acp-agent.ts", import.meta.url));
const ENABLED: ExternalAgentsConfig = { ...EXTERNAL_AGENTS_DEFAULTS, enabled: true };

let root = "";
let errors: string[] = [];
let errorSpy: ReturnType<typeof spyOn> | undefined;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-ext-run-")));
  errors = [];
  errorSpy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  process.exitCode = 0;
});

afterEach(() => {
  errorSpy?.mockRestore();
  process.exitCode = 0;
  rmSync(root, { recursive: true, force: true });
});

function fakeWorktree(): { port: WorktreePort; created: string[]; removed: string[] } {
  const created: string[] = [];
  const removed: string[] = [];
  return {
    created,
    removed,
    port: {
      async create(id): Promise<CreatedWorktree> {
        created.push(id);
        return { worktreeId: id, path: path.join(root, id) };
      },
      async remove(id): Promise<void> {
        removed.push(id);
      },
      async merge(id): Promise<WorktreeMergeResult> {
        return { worktreeId: id, ok: true };
      },
    },
  };
}

async function* toLines(items: readonly string[]): AsyncIterable<string> {
  for (const item of items) yield item;
}

/** A fake process seam for a line-stream (codec) agent — flow 357, AC8. */
function fakeSpawn(stdout: readonly string[], exitCode = 0): { port: ExternalSpawnPort; calls: Array<{ argv: readonly string[]; opts: ExternalSpawnOptions }> } {
  const calls: Array<{ argv: readonly string[]; opts: ExternalSpawnOptions }> = [];
  const port: ExternalSpawnPort = {
    spawn(argv, opts): SpawnedProcess {
      calls.push({ argv, opts });
      return {
        stdout: toLines(stdout),
        stderr: toLines([]),
        writeStdin: () => undefined,
        kill: () => undefined,
        exited: Promise.resolve(exitCode),
      };
    },
  };
  return { port, calls };
}

function deps(overrides: Partial<AgentsExternalDeps> = {}): AgentsExternalDeps & { lines: string[] } {
  const lines: string[] = [];
  return { lines, cwd: root, env: {}, configDir: root, log: (line) => lines.push(line), ...overrides };
}

describe("AC8 — named refusals before anything runs", () => {
  test("the capability disabled (the default) is refused by name, and nothing is created", async () => {
    const wt = fakeWorktree();
    await agentsExternalCommand(["run", "gemini-acp", "--task", "look"], deps({ run: { worktree: wt.port } }));
    expect(process.exitCode).toBe(1);
    expect(errors.join("\n")).toContain("refused:");
    expect(errors.join("\n")).toContain("keryx agents external enable");
    expect(errors.join("\n")).toContain("/external-agents on");
    expect(wt.created).toEqual([]);
  });

  test("in CI the capability is hard-disabled even when configured on", async () => {
    const wt = fakeWorktree();
    await agentsExternalCommand(
      ["run", "gemini-acp", "--task", "look"],
      deps({ env: { CI: "true" }, run: { config: ENABLED, worktree: wt.port } }),
    );
    expect(process.exitCode).toBe(1);
    expect(errors.join("\n")).toMatch(/refused: .*CI/);
    expect(wt.created).toEqual([]);
  });

  test("a disabled agent is refused by name", async () => {
    await agentsExternalCommand(
      ["run", "gemini-acp", "--task", "look"],
      deps({ run: { config: { ...ENABLED, agents: { "gemini-acp": { enabled: false, model: null } } } } }),
    );
    expect(process.exitCode).toBe(1);
    expect(errors.join("\n")).toContain('external agent "gemini-acp" is disabled');
  });

  test("an alias never weakens a per-agent setting: `run claude` is refused exactly as `run claude-cli` (flow 373, AC4)", async () => {
    const config: ExternalAgentsConfig = { ...ENABLED, agents: { "claude-cli": { enabled: false, model: null } } };
    for (const name of ["claude-cli", "claude", "Claude"]) {
      errors = [];
      process.exitCode = 0;
      const wt = fakeWorktree();
      const sp = fakeSpawn([]);
      await agentsExternalCommand(["run", name, "--task", "look"], deps({ run: { config, worktree: wt.port, spawn: sp.port } }));
      expect(process.exitCode).toBe(1);
      expect(errors.join("\n")).toContain('external agent "claude-cli" is disabled');
      expect(wt.created).toEqual([]);
      expect(sp.calls).toHaveLength(0);
    }
  });

  test("an alias resolves for a normal run: `run codex` spawns codex-cli (flow 373, AC3)", async () => {
    const wt = fakeWorktree();
    const sp = fakeSpawn([
      JSON.stringify({ type: "thread.started", thread_id: "t-1" }),
      JSON.stringify({ type: "item.completed", item: { id: "item_0", type: "agent_message", text: "ok" } }),
      JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }),
    ]);
    await agentsExternalCommand(
      ["run", "codex", "--task", "look"],
      deps({ run: { config: ENABLED, worktree: wt.port, spawn: sp.port, detect: async () => ({ binaryFound: true }) } }),
    );
    expect(sp.calls).toHaveLength(1);
    expect(sp.calls[0]?.argv[0]).toBe("codex");
  });

  test("an unknown name is still refused with the known agents", async () => {
    await agentsExternalCommand(["run", "nonexistent", "--task", "look"], deps({ run: { config: ENABLED } }));
    expect(process.exitCode).toBe(1);
    expect(errors.join("\n")).toContain('Unknown external agent "nonexistent"');
    expect(errors.join("\n")).toContain("claude-cli");
  });

  test("a line-stream agent IS driven by `run` (flow 357 widened this from ACP-only)", async () => {
    const wt = fakeWorktree();
    const sp = fakeSpawn([
      JSON.stringify({ type: "thread.started", thread_id: "t-1" }),
      JSON.stringify({ type: "item.completed", item: { id: "item_0", type: "agent_message", text: "ok" } }),
      JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }),
    ]);
    let outcome: ExternalChildOutcome | undefined;
    await agentsExternalCommand(
      ["run", "codex-cli", "--task", "look"],
      deps({
        run: {
          config: ENABLED,
          worktree: wt.port,
          spawn: sp.port,
          detect: async () => ({ binaryFound: true }),
          onOutcome: (o) => {
            outcome = o;
          },
        },
      }),
    );
    // Reaches the spawn port — the ACP-only refusal this used to hit is gone.
    expect(sp.calls).toHaveLength(1);
    expect(sp.calls[0]?.argv[0]).toBe("codex");
    expect(outcome).toBeDefined();
    expect(errors.join("\n")).not.toContain("drives ACP agents only");
  });

  test("a run is one line of the spend ledger with the agent and its tokens, never a price keryx guessed (ADR-0006)", async () => {
    const run = (env: Record<string, string>, spawn: ExternalSpawnPort, detect = async () => ({ binaryFound: true })) =>
      agentsExternalCommand(["run", "codex-cli", "--task", "SECRET-TASK"], deps({ env, run: { config: ENABLED, worktree: fakeWorktree().port, spawn, detect, dataDir: root } }));
    const spawn = (): ExternalSpawnPort => fakeSpawn([
      JSON.stringify({ type: "thread.started", thread_id: "t-1" }),
      JSON.stringify({ type: "item.completed", item: { id: "item_0", type: "agent_message", text: "SECRET-REPLY" } }),
      JSON.stringify({ type: "turn.completed", usage: { input_tokens: 70, output_tokens: 9 } }),
    ]).port;
    const ledger = path.join(root, "spend");
    await run({ KERYX_SPEND_LEDGER: "0" }, spawn());
    expect(existsSync(ledger)).toBe(false);
    // Refused before the agent started: nothing was spent.
    await run({ KERYX_SPEND_LEDGER: "1" }, spawn(), async () => ({ binaryFound: false }));
    expect(existsSync(ledger)).toBe(false);
    await run({ KERYX_SPEND_LEDGER: "1" }, spawn());
    const text = readdirSync(ledger).map((name) => readFileSync(path.join(ledger, name), "utf8")).join("");
    expect(JSON.parse(text)).toMatchObject({ sessionId: null, projectRoot: root, surface: "external", provider: "codex-cli", tokens: { in: 70, out: 9 }, costUsd: null, costBasis: "unknown" });
    expect(text).not.toContain("SECRET");
  });

  test("a missing binary is Denied with a named reason, and the worktree is never cut", async () => {
    const wt = fakeWorktree();
    let outcome: ExternalChildOutcome | undefined;
    await agentsExternalCommand(
      ["run", "gemini-acp", "--task", "look"],
      deps({
        run: {
          config: ENABLED,
          worktree: wt.port,
          detect: async () => ({ binaryFound: false }),
          onOutcome: (o) => {
            outcome = o;
          },
        },
      }),
    );
    expect(outcome?.status).toBe("Denied");
    expect(outcome?.output).toContain("not installed");
    expect(outcome?.output).toContain("`gemini`");
    expect(process.exitCode).toBe(1);
    expect(wt.created).toEqual([]);
  });

  test("--help anywhere is a question, never a run", async () => {
    const wt = fakeWorktree();
    await agentsExternalCommand(
      ["run", "gemini-acp", "--task", "look", "--help"],
      deps({ run: { config: ENABLED, worktree: wt.port, detect: null } }),
    );
    expect(process.exitCode).toBe(0);
    expect(wt.created).toEqual([]);
  });

  test("missing --task is a usage error", async () => {
    await agentsExternalCommand(["run", "gemini-acp"], deps({ run: { config: ENABLED } }));
    expect(process.exitCode).toBe(1);
    expect(errors.join("\n")).toContain("Usage: keryx agents external run");
  });
});

describe("AC8 — the command drives an ACP agent end to end", () => {
  test("without a TTY the run is unattended, and the outcome, mode and session are reported", async () => {
    const project = path.join(root, "project");
    mkdirSync(project, { recursive: true });
    writeFileSync(path.join(project, "README.md"), "hello\n");
    const git = (args: string[]): void => {
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
        cwd: project,
        env: withoutGitDiscoveryOverrides(process.env),
      });
    };
    git(["init", "-q"]);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "init"]);

    const result = JSON.stringify({
      contract_version: "1.0.0",
      run_id: "r",
      dispatch_id: "d",
      status: "DONE",
      summary: "ok",
      acceptance: [],
      artifacts: [],
      changed_files: [],
      findings: [],
      questions: [],
      errors: [],
      metrics: {},
      timestamp_utc: "2026-09-23T00:00:00.000Z",
    });
    const scenario = path.join(root, "scenario.json");
    writeFileSync(
      scenario,
      JSON.stringify({
        log: path.join(root, "agent.log.jsonl"),
        agentInfo: { name: "fake-acp-agent", version: "9.9.9" },
        steps: [
          {
            permission: {
              toolCall: { toolCallId: "x", title: "rm", kind: "execute", rawInput: { command: "ls" } },
              options: [
                { optionId: "a", name: "Allow", kind: "allow_once" },
                { optionId: "r", name: "Reject", kind: "reject_once" },
              ],
            },
          },
          { say: result },
        ],
      }),
    );

    let outcome: ExternalChildOutcome | undefined;
    const d = deps({
      cwd: project,
      // This test must pass ON a CI runner, where the capability is hard-disabled
      // by design (the CI refusal is asserted above): strip the markers here.
      env: Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !CI_ENV_VARS.includes(key) && key !== ENV_KERYX_TRANSPORT),
      ),
      run: {
        config: ENABLED,
        detect: null,
        isTTY: false,
        acp: {
          argv: [process.execPath, FAKE_AGENT, scenario],
          dataDir: path.join(root, "data"),
          context: { offered: false, reason: "test" },
          mode: "trust",
        },
        onOutcome: (o) => {
          outcome = o;
        },
      },
    });
    await agentsExternalCommand(["run", "gemini-acp", "--task", "look around", "--timeout", "30000"], d);

    expect(outcome?.status).toBe("Completed");
    expect(process.exitCode).toBe(0);
    expect(outcome?.acp?.unattended).toBe(true);
    expect(outcome?.acp?.decisions[0]).toMatchObject({ verdict: "deny", reason: "unattended" });
    const text = d.lines.join("\n");
    expect(text).toContain("status: Completed");
    expect(text).toContain("agent: gemini-acp (fake-acp-agent 9.9.9)");
    expect(text).toContain("lowered from trust");
    expect(text).toContain("unattended");
    expect(text).toContain("permissions: 1 asked, 1 refused");
    expect(text).toContain("cost: missing");
    expect(text).toContain(`session: ${outcome?.acp?.sessionId ?? "?"}`);
  }, 60_000);
});

describe("AC11 — list shows the transport", () => {
  test("ACP entries are listed with transport acp, codec entries with line-stream", async () => {
    const d = deps();
    await agentsExternalCommand(["list", "--no-probe", "--json"], d);
    const doc = JSON.parse(d.lines.join("\n")) as { agents: Array<{ id: string; transport: string }> };
    expect(doc.agents.find((agent) => agent.id === "gemini-acp")?.transport).toBe("acp");
    expect(doc.agents.find((agent) => agent.id === "codex-cli")?.transport).toBe("line-stream");

    const text = deps();
    await agentsExternalCommand(["list", "--no-probe"], text);
    expect(text.lines.join("\n")).toContain("transport: acp");
  });
});

describe("flow 292 T13 — the terminal approver never leaks its readline", () => {
  function approverUnderTest(): { approver: ReturnType<typeof terminalApprover>; input: PassThrough; interfaces: Interface[]; closed: () => number } {
    const input = new PassThrough();
    const output = new PassThrough();
    const interfaces: Interface[] = [];
    let closed = 0;
    const approver = terminalApprover({
      input,
      output,
      onInterface: (rl) => {
        interfaces.push(rl);
        rl.on("close", () => {
          closed += 1;
        });
      },
    });
    return { approver, input, interfaces, closed: () => closed };
  }

  test("an answered prompt closes its readline and carries the fingerprint", async () => {
    const t = approverUnderTest();
    const answer = t.approver("acp:x", "{}", { fingerprint: "fp-1", destructive: false });
    t.input.write("y\n");
    expect(await answer).toEqual({ approved: true, fingerprint: "fp-1" });
    expect(t.closed()).toBe(1);
  });

  test("when the bridge's approval timeout wins, the readline is closed and nothing waits on stdin", async () => {
    const t = approverUnderTest();
    const { decision } = await answerAcpPermission(
      {
        requestId: 1,
        toolCall: { toolCallId: "c", kind: "edit", title: "edit" },
        options: [
          { optionId: "a", name: "Allow", kind: "allow_once" },
          { optionId: "r", name: "Reject", kind: "reject_once" },
        ],
      },
      { worktree: root, mode: clampForeignMode("ask"), unattended: false, requestApproval: t.approver, approvalTimeoutMs: 30 },
    );
    expect(decision).toMatchObject({ verdict: "deny", reason: "timeout", timedOut: true });
    expect(t.interfaces).toHaveLength(1);
    expect(t.closed()).toBe(1);
    // A late keystroke reaches nobody: the interface is gone.
    t.input.write("y\n");
    expect(t.closed()).toBe(1);
  });

  test("an already-aborted question never opens a prompt it cannot close", async () => {
    const t = approverUnderTest();
    const controller = new AbortController();
    controller.abort();
    const answer = await t.approver("acp:x", "{}", { fingerprint: "fp", destructive: false, signal: controller.signal });
    expect(answer).toEqual({ approved: false, fingerprint: "fp" });
    expect(t.closed()).toBe(1);
  });
});

describe("flow 370 — `run claude-cli --write` stores a patch for review", () => {
  function gitProject(): string {
    const project = path.join(root, "project");
    mkdirSync(project, { recursive: true });
    writeFileSync(path.join(project, "README.md"), "hello\n");
    const git = (args: string[]): void => {
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
        cwd: project,
        env: withoutGitDiscoveryOverrides(process.env),
      });
    };
    git(["init", "-q"]);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "init"]);
    return project;
  }

  function editingSpawn(edit: (cwd: string) => void): ExternalSpawnPort {
    return {
      spawn(_argv, opts): SpawnedProcess {
        edit(opts.cwd);
        return { stdout: toLines([]), stderr: toLines([]), writeStdin: () => undefined, kill: () => undefined, exited: Promise.resolve(0) };
      },
    };
  }

  test("prints the patch path, hash, files, flagged paths and the review line, and leaves the checkout untouched", async () => {
    const project = gitProject();
    const d = deps({
      cwd: project,
      run: {
        config: ENABLED,
        detect: null,
        isTTY: false,
        dataDir: path.join(root, "data"),
        spawn: editingSpawn((cwd) => {
          writeFileSync(path.join(cwd, "README.md"), "hello\nworld\n");
          mkdirSync(path.join(cwd, ".github"), { recursive: true });
          writeFileSync(path.join(cwd, ".github", "ci.yml"), "name: x\n");
        }),
      },
    });
    await agentsExternalCommand(["run", "claude-cli", "--task", "edit the readme", "--write"], d);
    const text = d.lines.join("\n");
    expect(text).toMatch(/patch \(never applied\): .*acp-worktree\.patch/);
    expect(text).toMatch(/patch hash \(sha256\): [0-9a-f]{64}/);
    expect(text).toContain("modified     README.md");
    expect(text).toContain("added        .github/ci.yml");
    expect(text).toContain("flagged paths (1)");
    expect(text).toMatch(/review with: keryx agents external review [0-9a-f-]{36}/);
    expect(readFileSync(path.join(project, "README.md"), "utf8")).toBe("hello\n");
  });

  test("a run that changes nothing says so and prints no review line", async () => {
    const project = gitProject();
    const d = deps({
      cwd: project,
      run: { config: ENABLED, detect: null, isTTY: false, dataDir: path.join(root, "data"), spawn: editingSpawn(() => undefined) },
    });
    await agentsExternalCommand(["run", "claude-cli", "--task", "look", "--write"], d);
    const text = d.lines.join("\n");
    expect(text).toContain("no changes");
    expect(text).not.toContain("review with:");
  });

  test("a SIGINT before the child spawns aborts the run: no child, no leftover worktree, handler removed", async () => {
    // Do not process.emit("SIGINT"): under the full release suite that notifies
    // Bun's own suite handler and kills `bun run check` with exit 130 (v0.5.6
    // and v0.5.7). Invoke only the production listener this command registered.
    const project = gitProject();
    const sp = fakeSpawn([]);
    const listenersBefore = process.listenerCount("SIGINT");
    let outcome: ExternalChildOutcome | undefined;
    const tracked = new Set<() => void>();
    const originalOn = process.on.bind(process);
    const originalOff = process.off.bind(process);
    const onSpy = spyOn(process, "on").mockImplementation(((event: string | symbol, listener: (...args: unknown[]) => void) => {
      if (event === "SIGINT") tracked.add(listener as () => void);
      return originalOn(event, listener as never);
    }) as typeof process.on);
    const offSpy = spyOn(process, "off").mockImplementation(((event: string | symbol, listener: (...args: unknown[]) => void) => {
      if (event === "SIGINT") tracked.delete(listener as () => void);
      return originalOff(event, listener as never);
    }) as typeof process.off);
    try {
      await agentsExternalCommand(
        ["run", "claude-cli", "--task", "edit", "--write"],
        deps({
          cwd: project,
          run: {
            config: ENABLED,
            isTTY: false,
            dataDir: path.join(root, "data"),
            spawn: sp.port,
            detect: async () => {
              const handlers = [...tracked];
              for (const h of handlers) h();
              for (const h of handlers) h();
              return { binaryFound: true };
            },
            onOutcome: (o) => {
              outcome = o;
            },
          },
        }),
      );
      expect(sp.calls).toHaveLength(0);
      expect(outcome?.status).not.toBe("Completed");
      expect(process.exitCode).toBe(1);
      expect(process.listenerCount("SIGINT")).toBe(listenersBefore);
      const worktrees = execFileSync("git", ["worktree", "list", "--porcelain"], { cwd: project, env: withoutGitDiscoveryOverrides(process.env), encoding: "utf8" });
      expect(worktrees.match(/^worktree /gm)).toHaveLength(1);
    } finally {
      onSpy.mockRestore();
      offSpy.mockRestore();
    }
  });

  test("renderWriteRun prints agent-controlled paths with control characters escaped and says so", () => {
    const lines = renderWriteRun({
      outcome: { status: "Completed" } as ExternalChildOutcome,
      run: {
        runId: "r1",
        agentId: "claude-cli",
        baseCommit: "abc",
        patchPath: "/tmp/p.patch",
        patchHash: "f".repeat(64),
        files: [{ path: "a\x1b[2Jb.txt", status: "added" }],
        flaggedPaths: [".github/x\x1b[H"],
        refusedPaths: [],
        state: "pending-review",
        redacted: false,
        runStatus: "Completed",
        projectRoot: "/tmp",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    });
    const text = lines.join("\n");
    expect(text).not.toContain("\x1b");
    expect(text).toContain("a\\x1b[2Jb.txt");
    expect(text).toContain(`patch hash (sha256): ${"f".repeat(64)}`);
    expect(text).toContain("shown as \\xNN escapes");
  });

  test("codex-cli --write with no readable version is refused before any spawn, naming the required version", async () => {
    const agent = "codex-cli";
    const project = gitProject();
    let outcome: ExternalChildOutcome | undefined;
    const sp = fakeSpawn([]);
    await agentsExternalCommand(
      ["run", agent, "--task", "edit", "--write"],
      deps({
        cwd: project,
        run: {
          config: { ...ENABLED, agents: { [agent]: { enabled: true, model: null } } },
          detect: null,
          isTTY: false,
          spawn: sp.port,
          onOutcome: (o) => {
            outcome = o;
          },
        },
      }),
    );
    expect(outcome?.status).toBe("Denied");
    expect(outcome?.output).toContain("0.159.2");
    expect(outcome?.output).not.toContain("claude-only");
    expect(sp.calls).toHaveLength(0);
    expect(process.exitCode).toBe(1);
  });

  test("codex-cli --write on a verified version stores a patch through the same path as claude", async () => {
    const agent = "codex-cli";
    const project = gitProject();
    const d = deps({
      cwd: project,
      run: {
        config: { ...ENABLED, agents: { [agent]: { enabled: true, model: null } } },
        detect: async () => ({ binaryFound: true, detectOutput: "codex-cli 0.159.2" }),
        isTTY: false,
        dataDir: path.join(root, "data"),
        spawn: editingSpawn((cwd) => writeFileSync(path.join(cwd, "README.md"), "hello\nworld\n")),
      },
    });
    await agentsExternalCommand(["run", agent, "--task", "edit the readme", "--write"], d);
    const text = d.lines.join("\n");
    expect(text).toMatch(/patch \(never applied\): .*acp-worktree\.patch/);
    expect(text).toContain("README.md");
    expect(readFileSync(path.join(project, "README.md"), "utf8")).toBe("hello\n");
  });

  test("antigravity-cli --write is still refused, naming why", async () => {
    const agent = "antigravity-cli";
    const project = gitProject();
    let outcome: ExternalChildOutcome | undefined;
    const sp = fakeSpawn([]);
    await agentsExternalCommand(
      ["run", agent, "--task", "edit", "--write"],
      deps({
        cwd: project,
        run: {
          config: { ...ENABLED, agents: { [agent]: { enabled: true, model: null } } },
          detect: null,
          isTTY: true,
          // antigravity-cli carries a vendor-consent gate that runs before the sandbox check.
          requestConsent: async () => true,
          spawn: sp.port,
          onOutcome: (o) => {
            outcome = o;
          },
        },
      }),
    );
    expect(outcome?.status).toBe("Denied");
    expect(outcome?.output).toContain("edit tool writes outside the worktree");
    expect(sp.calls).toHaveLength(0);
    expect(process.exitCode).toBe(1);
  });
});
