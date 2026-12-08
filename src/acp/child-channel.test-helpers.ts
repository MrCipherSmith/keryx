// Test helpers of the external child channel. Nothing here starts a vendor CLI:
// a turn is a scripted fake process (`scriptedSpawn`) that prints recorded or
// hand-written stream-json lines and may change files in its working directory,
// the way the real CLI would.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EXTERNAL_AGENTS_DEFAULTS, MANAGED_CHILDREN_DEFAULTS, type ExternalAgentsConfig, type ManagedChildrenConfig } from "../commands/external-agent-gates";
import type { ExternalSpawnOptions, ExternalSpawnPort, SpawnedProcess } from "../harness/external/supervise";
import type { PermissionMode } from "../commands/permission-mode";
import { ChildChannel, type ChildChannelDeps, type ChildChannelHost, type ChildFleetEvent } from "./child-channel";
import { runChildGit } from "./child-channel-git";

/** What one scripted turn does. */
export interface ScriptedTurn {
  readonly stdout?: readonly string[];
  readonly stderr?: readonly string[];
  readonly exitCode?: number;
  /** Runs before any output, in the turn's working directory: the child's edits. */
  readonly effect?: (cwd: string) => Promise<void> | void;
  /** When set, the process prints nothing until this settles or it is killed. */
  readonly hold?: Promise<void>;
}

export interface SpawnCall {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Record<string, string>;
  /** Every line written to the process's stdin (a streaming claude turn gets its prompt here). */
  readonly stdin: string[];
}

export interface ScriptedSpawn extends ExternalSpawnPort {
  readonly calls: SpawnCall[];
  kills: number;
}

/** A spawn port whose n-th process plays `script(call, n)`. A killed process ends at once with nothing more printed. */
export function scriptedSpawn(script: (call: SpawnCall, n: number) => ScriptedTurn): ScriptedSpawn {
  const port: ScriptedSpawn = {
    calls: [],
    kills: 0,
    spawn(argv: readonly string[], opts: ExternalSpawnOptions): SpawnedProcess {
      const call: SpawnCall = { argv: [...argv], cwd: opts.cwd, env: opts.env, stdin: [] };
      port.calls.push(call);
      const turn = script(call, port.calls.length - 1);
      let killed = false;
      let onKill: () => void = () => undefined;
      const killedSignal = new Promise<void>((resolve) => {
        onKill = resolve;
      });
      let exit: (code: number) => void = () => undefined;
      const exited = new Promise<number>((resolve) => {
        exit = resolve;
      });
      const ready = (async () => {
        if (turn.hold !== undefined) await Promise.race([turn.hold, killedSignal]);
        if (!killed) await turn.effect?.(opts.cwd);
      })();
      let streamsOpen = 2;
      const closeOne = (): void => {
        streamsOpen -= 1;
        if (streamsOpen === 0) exit(killed ? 143 : (turn.exitCode ?? 0));
      };
      async function* lines(which: readonly string[] | undefined): AsyncGenerator<string> {
        try {
          await ready;
          if (killed) return;
          for (const line of which ?? []) yield line;
        } finally {
          closeOne();
        }
      }
      return {
        stdout: lines(turn.stdout),
        stderr: lines(turn.stderr),
        writeStdin: (text: string) => {
          call.stdin.push(text);
        },
        kill: () => {
          if (killed) return;
          killed = true;
          port.kills += 1;
          onKill();
          exit(143);
        },
        exited,
      };
    },
  };
  return port;
}

/** A claude stream-json turn that ends with `text` as its answer. */
export function claudeTurn(sessionRef: string, text: string, extra: Partial<ScriptedTurn> = {}): ScriptedTurn {
  return {
    stdout: [
      JSON.stringify({ type: "system", subtype: "init", session_id: sessionRef, tools: ["Read", "Edit", "Write"] }),
      JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "working" }] }, session_id: sessionRef }),
      JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text, session_id: sessionRef, total_cost_usd: 0.01, permission_denials: [] }),
    ],
    ...extra,
  };
}

/** The `--session-id` / `--resume` value of a claude argv. */
export function claudeSessionOf(argv: readonly string[]): string | undefined {
  const i = argv.indexOf("--session-id");
  if (i >= 0) return argv[i + 1];
  const r = argv.indexOf("--resume");
  return r >= 0 ? argv[r + 1] : undefined;
}

export const BRIEF = {
  contract_version: "1.0.0",
  role: "implementer",
  title: "Add a notes file",
  objective: "Create notes.txt with one line.",
  acceptance_criteria: [
    { id: "AC1", text: "notes.txt exists." },
    { id: "AC2", text: "It has one line." },
  ],
  deliverable: { kind: "branch" },
  reporting: { checkpoint: "per_criterion" },
} as const;

/** A valid report for {@link BRIEF}. */
export function report(status: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const final = status === "DONE" || status === "DONE_WITH_CONCERNS" || status === "FAILED";
  return {
    contract_version: "1.0.0",
    status,
    summary: `status ${status}`,
    acceptance: [
      { id: "AC1", status: status === "DONE" ? "met" : "partial" },
      { id: "AC2", status: status === "DONE" ? "met" : "not_started" },
    ],
    done: ["wrote notes.txt"],
    next: final ? [] : ["check the line"],
    changed_files: [],
    verification: [],
    findings: [],
    questions: status === "NEEDS_CONTEXT" ? [{ id: "Q1", question: "Which line?", why: "The brief does not say." }] : [],
    blockers: status === "BLOCKED" || status === "FAILED" ? [{ type: "missing-input", message: "no input" }] : [],
    ...over,
  };
}

/** A temp git repository with one commit and a configured identity. */
export async function tempRepo(): Promise<{ readonly root: string; readonly cleanup: () => Promise<void> }> {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-child-channel-"));
  const git = async (...args: string[]) => {
    const r = await runChildGit(root, args);
    if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  await git("init", "-q", "-b", "main");
  await git("config", "user.name", "Test Operator");
  await git("config", "user.email", "operator@example.test");
  await git("config", "commit.gpgsign", "false");
  await writeFile(path.join(root, "README.md"), "hello\n");
  await writeFile(path.join(root, ".gitignore"), ".claude/\n");
  await git("add", "README.md", ".gitignore");
  await git("commit", "-q", "-m", "initial");
  return { root: await import("node:fs/promises").then((fs) => fs.realpath(root)), cleanup: () => rm(root, { recursive: true, force: true }) };
}

export function testConfig(managed: Partial<ManagedChildrenConfig> = {}, over: Partial<ExternalAgentsConfig> = {}): ExternalAgentsConfig {
  return {
    ...EXTERNAL_AGENTS_DEFAULTS,
    enabled: true,
    defaultTimeoutMs: 20_000,
    ...over,
    managed: { ...MANAGED_CHILDREN_DEFAULTS, prepare: ["env"], ...managed, escalation: { ...MANAGED_CHILDREN_DEFAULTS.escalation, ...(managed.escalation ?? {}) } },
  };
}

export interface Harness {
  readonly channel: ChildChannel;
  readonly fleet: ChildFleetEvent[];
  readonly inboxCalls: number[];
  mode: PermissionMode;
  showsChildren: boolean;
}

/** A channel over `root` with a session directory under it. */
export function harness(
  root: string,
  deps: ChildChannelDeps & { readonly config?: ExternalAgentsConfig },
  hostOver: Partial<ChildChannelHost> = {},
): Harness {
  const fleet: ChildFleetEvent[] = [];
  const inboxCalls: number[] = [];
  const state = { mode: "trust" as PermissionMode, showsChildren: true };
  const config = deps.config ?? testConfig();
  const sessionDir = path.join(root, ".claude", "session-dir");
  const channel = new ChildChannel(
    {
      sessionId: "sess-1234abcd",
      cwd: root,
      sessionDir: () => sessionDir,
      permissionMode: () => state.mode,
      clientShowsChildren: () => state.showsChildren,
      emitFleet: (event) => fleet.push(event),
      onInboxMessage: (pending) => inboxCalls.push(pending),
      ...hostOver,
    },
    { gate: async () => ({ ok: true, config }), env: { PATH: process.env.PATH ?? "" }, ...deps },
  );
  return {
    channel,
    fleet,
    inboxCalls,
    get mode() {
      return state.mode;
    },
    set mode(m: PermissionMode) {
      state.mode = m;
    },
    get showsChildren() {
      return state.showsChildren;
    },
    set showsChildren(v: boolean) {
      state.showsChildren = v;
    },
  };
}

/** A promise and the function that settles it. */
export function gate(): { readonly promise: Promise<void>; readonly open: () => void } {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}
