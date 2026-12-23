// The adapter contract suite of the external child channel (specification §5.6):
// each adapter starts a turn, ends it and resumes it against the transcripts
// recorded from the real CLIs in wave 1. No CLI is started: a fake process
// prints the recorded lines. The gated paths (claude's stdio permission
// protocol, codex app-server) have their own suites in
// `child-channel-gate-claude.test.ts` and `child-channel-gate-codex.test.ts`.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { loadChildSchema } from "../harness/external/child/contract";
import { deriveReportSchema } from "../harness/external/child/report-forms";
import {
  boundedStderrTail,
  CHILD_STDERR_TAIL_MAX,
  childAdapterFor,
  managedAdapterRefusal,
  MANAGED_CHILD_AGENTS,
  type AdapterTurnInput,
  type ChildAdapter,
} from "./child-channel-adapters";
import { scriptedSpawn } from "./child-channel.test-helpers";

const LIVE = path.join(import.meta.dir, "..", "..", "fixtures", "external", "live");

function lines(rel: string): string[] {
  return readFileSync(path.join(LIVE, rel), "utf8").split("\n").filter((l) => l.trim().length > 0);
}

function text(rel: string): string[] {
  return readFileSync(path.join(LIVE, rel), "utf8").split("\n").filter((l) => l.length > 0);
}

async function input(adapter: ChildAdapter, over: Partial<AdapterTurnInput> = {}): Promise<AdapterTurnInput> {
  const schema = JSON.stringify(deriveReportSchema(await loadChildSchema("child-report"), adapter.schemaCli));
  return { cwd: "/work/child", prompt: "Do the task.", sessionRef: null, reportSchema: schema, timeoutMs: 10_000, env: {}, ...over };
}

/** Flags that skip or auto-approve a vendor's permissions; no child argv may carry one (AC19). */
const SKIP_FLAGS = ["--dangerously-skip-permissions", "--always-approve", "bypassPermissions", "--yolo", "--full-auto", "--skip-permissions"];

/** Never the installed codex: tests do not start a vendor CLI, not even for `--version`. */
const NO_PROBE = { codexVersion: async () => "0.169.0" };

/** The prompt of a streaming claude turn: the text of its first stdin line. */
function stdinPrompt(stdin: readonly string[]): string {
  const first = JSON.parse(stdin[0]!) as { message: { content: { text: string }[] } };
  return first.message.content.map((c) => c.text).join("");
}

describe("child channel adapters: the contract suite (AC20)", () => {
  test("AC20 claude-cli: starts a turn with an assigned session, ends it, resumes the same session", async () => {
    const adapter = childAdapterFor("claude-cli")!;
    expect(adapter.tier).toBe("gated");
    const assigned = adapter.assignSessionRef();
    expect(assigned).toMatch(/^[0-9a-f-]{36}$/);
    const spawn = scriptedSpawn((_call, n) => ({ stdout: n === 0 ? lines("claude-cli/2026-12-07/launch-write.stream.jsonl") : lines("claude-cli/2026-12-07/resume-write.stream.jsonl") }));
    const first = await adapter.runTurn(await input(adapter, { assignedSessionRef: assigned! }), { spawn });
    expect(spawn.calls[0]!.argv).toContain("--session-id");
    expect(spawn.calls[0]!.argv[spawn.calls[0]!.argv.indexOf("--session-id") + 1]).toBe(assigned!);
    expect(spawn.calls[0]!.cwd).toBe("/work/child");
    expect(first.end.kind).toBe("answer");
    // The recorded session id is what the next turn resumes.
    expect(first.sessionRef).toBe("ae28d6fa-f0e2-45d3-a05a-8939ede38906");
    expect(first.costUsd).not.toBeNull();
    expect(first.tokens?.inputTokens).toBeGreaterThan(0);
    expect(first.tokens?.outputTokens).toBeGreaterThan(0);
    const second = await adapter.runTurn(await input(adapter, { sessionRef: first.sessionRef, prompt: "continue" }), { spawn });
    const resumeArgv = spawn.calls[1]!.argv;
    expect(resumeArgv[resumeArgv.indexOf("--resume") + 1]).toBe("ae28d6fa-f0e2-45d3-a05a-8939ede38906");
    expect(resumeArgv).not.toContain("--session-id");
    // D-19: the streaming argv takes the prompt on stdin, never as an argv element.
    expect(resumeArgv).not.toContain("continue");
    expect(stdinPrompt(spawn.calls[1]!.stdin)).toBe("continue");
    expect(second.end).toEqual({ kind: "answer", text: "The code word is PELICAN, and I appended `beta` to `notes.txt`." });
  });

  test("AC20 claude-cli: a turn under --json-schema answers with the enforced structured_output", async () => {
    const adapter = childAdapterFor("claude-cli")!;
    const spawn = scriptedSpawn(() => ({ stdout: lines("claude-cli/2026-12-07/json-schema-report.stream.jsonl") }));
    const result = await adapter.runTurn(await input(adapter, { assignedSessionRef: adapter.assignSessionRef()! }), { spawn });
    expect(result.end.kind).toBe("answer");
    const answer = JSON.parse((result.end as { text: string }).text) as { status: string; contract_version: string };
    expect(answer.contract_version).toBe("1.0.0");
    expect(answer.status).toBe("IN_PROGRESS");
  });

  test("AC20 antigravity-cli: reads the session from the first turn, answers with structured_output, resumes the conversation", async () => {
    const adapter = childAdapterFor("antigravity-cli")!;
    expect(adapter.assignSessionRef()).toBeUndefined();
    const spawn = scriptedSpawn((_call, n) => ({
      stdout: n === 0 ? lines("antigravity-cli/2026-12-07/json-schema-report.stream.jsonl") : lines("antigravity-cli/2026-12-07/resume-accept-edits-edit.stream.jsonl"),
    }));
    const first = await adapter.runTurn(await input(adapter), { spawn });
    expect(first.sessionRef).toBe("744bdd13-73a5-4672-9cf7-db60687f1409");
    expect(first.end.kind).toBe("answer");
    // §5.7: the report is `result.structured_output`, never the prose of `response`.
    const answer = JSON.parse((first.end as { text: string }).text) as Record<string, unknown>;
    expect(answer["contract_version"]).toBe("1.0.0");
    const second = await adapter.runTurn(await input(adapter, { sessionRef: first.sessionRef, prompt: "go on" }), { spawn });
    const argv = spawn.calls[1]!.argv;
    expect(argv[argv.indexOf("--conversation") + 1]).toBe("744bdd13-73a5-4672-9cf7-db60687f1409");
    expect(argv[argv.indexOf("-p") + 1]).toBe("go on");
    expect(second.end.kind).toBe("answer");
  });

  test("AC20 antigravity-cli: a denied command ends the turn as blocked, naming the action", async () => {
    const adapter = childAdapterFor("antigravity-cli")!;
    const spawn = scriptedSpawn(() => ({ stdout: lines("antigravity-cli/2026-12-07/resume-accept-edits-command-denied.stream.jsonl") }));
    const result = await adapter.runTurn(await input(adapter, { sessionRef: "67fbebd9-6bb3-4b57-8644-192f9a015e1f" }), { spawn });
    expect(result.end.kind).toBe("blocked");
    expect((result.end as { detail: string }).detail).toContain("command (Bash)");
    expect(result.permissionDenials).toBeGreaterThanOrEqual(1);
  });

  test("AC20 grok-build: starts with an assigned session, ends with structured_output, resumes with -r", async () => {
    const adapter = childAdapterFor("grok-build")!;
    const assigned = adapter.assignSessionRef()!;
    const spawn = scriptedSpawn((_call, n) => ({
      stdout: n === 0 ? lines("grok-build/2026-12-07/report-enforced-1.stream.jsonl") : lines("grok-build/2026-12-07/turn2-resume.stream.jsonl"),
    }));
    const first = await adapter.runTurn(await input(adapter, { assignedSessionRef: assigned }), { spawn });
    expect(spawn.calls[0]!.argv[spawn.calls[0]!.argv.indexOf("-s") + 1]).toBe(assigned);
    expect(first.end.kind).toBe("answer");
    expect((JSON.parse((first.end as { text: string }).text) as { status: string }).status).toBe("DONE");
    expect(first.sessionRef).toBe("01a25114-b86a-7891-bdab-d0cb703cf954");
    const second = await adapter.runTurn(await input(adapter, { sessionRef: first.sessionRef, prompt: "again" }), { spawn });
    const argv = spawn.calls[1]!.argv;
    expect(argv[argv.indexOf("-r") + 1]).toBe("01a25114-b86a-7891-bdab-d0cb703cf954");
    expect(argv).not.toContain("-s");
    expect(second.end).toEqual({ kind: "answer", text: "PELICAN" });
  });

  test("AC20 grok-build: a permission stop (exit 0, no result line) ends the turn as blocked", async () => {
    const adapter = childAdapterFor("grok-build")!;
    const spawn = scriptedSpawn(() => ({
      stdout: lines("grok-build/2026-12-07/permission-needed.stream.jsonl"),
      stderr: text("grok-build/2026-12-07/permission-needed.stderr.txt"),
      exitCode: 0,
    }));
    const result = await adapter.runTurn(await input(adapter, { sessionRef: "s-1" }), { spawn });
    expect(result.end.kind).toBe("blocked");
  });

  test("AC20 every adapter reports a timeout as its own end, with the session kept", async () => {
    for (const agent of MANAGED_CHILD_AGENTS) {
      const adapter = childAdapterFor(agent, NO_PROBE)!;
      const spawn = scriptedSpawn(() => ({ hold: new Promise(() => undefined) }));
      const result = await adapter.runTurn(await input(adapter, { sessionRef: "kept-session", timeoutMs: 30 }), { spawn });
      expect(result.end.kind).toBe("timeout");
      expect(result.sessionRef).toBe("kept-session");
      expect(spawn.kills).toBeGreaterThanOrEqual(1);
    }
  });
});

describe("child channel adapters: a failed turn's stderr (D4)", () => {
  // Built at run time, never a literal: a token-shaped string in a source file trips secret scanning.
  const SECRET = `ghp_${"A".repeat(36)}`;
  const CAUSE = "Error: --json-schema is not a valid JSON Schema";

  test("D4 a turn whose process exits without a terminal event carries the end of its stderr, for every line-reading adapter", async () => {
    for (const agent of ["claude-cli", "antigravity-cli", "grok-build"]) {
      const adapter = childAdapterFor(agent)!;
      const spawn = scriptedSpawn(() => ({ stdout: [], stderr: ["starting", CAUSE], exitCode: 1 }));
      const result = await adapter.runTurn(await input(adapter, { assignedSessionRef: "assigned-1" }), { spawn });
      expect(result.end.kind).toBe("failed");
      const end = result.end as { failureClass: string; stderrTail?: string };
      expect(end.failureClass.length).toBeGreaterThan(0);
      expect(end.stderrTail).toBe(`starting\n${CAUSE}`);
    }
  });

  test("D4 the stderr of a failed turn is redacted and cut to its last few KB; a turn that wrote none carries no tail", async () => {
    const adapter = childAdapterFor("claude-cli")!;
    const noise = Array.from({ length: 400 }, (_unused, i) => `debug line ${i} ${"x".repeat(60)}`);
    const spawn = scriptedSpawn((_call, n) =>
      n === 0 ? { stdout: [], stderr: [...noise, `auth token=${SECRET}`, CAUSE], exitCode: 1 } : { stdout: [], stderr: [], exitCode: 1 },
    );
    const loud = await adapter.runTurn(await input(adapter, { assignedSessionRef: "assigned-1" }), { spawn });
    const tail = (loud.end as { stderrTail?: string }).stderrTail!;
    expect(loud.end.kind).toBe("failed");
    expect(tail.endsWith(CAUSE)).toBe(true);
    expect(tail).not.toContain(SECRET);
    expect(tail.length).toBeLessThanOrEqual(CHILD_STDERR_TAIL_MAX);
    // Cut at a line start: the oldest kept line is whole, and the head of the stream is gone.
    expect(tail.split("\n")[0]).toMatch(/^debug line \d+ x{60}$/);
    expect(tail).not.toContain("debug line 0 ");

    const silent = await adapter.runTurn(await input(adapter, { sessionRef: "assigned-1" }), { spawn });
    expect(silent.end.kind).toBe("failed");
    expect("stderrTail" in silent.end).toBe(false);
  });

  test("D4 an answered turn carries no stderr tail, whatever the process wrote there", async () => {
    const adapter = childAdapterFor("grok-build")!;
    const answered = scriptedSpawn(() => ({ stdout: lines("grok-build/2026-12-07/report-enforced-1.stream.jsonl"), stderr: ["a warning"] }));
    const ok = await adapter.runTurn(await input(adapter, { assignedSessionRef: "a" }), { spawn: answered });
    expect(ok.end.kind).toBe("answer");
    expect("stderrTail" in ok.end).toBe(false);
  });

  test("D4 boundedStderrTail redacts before it cuts, never grows past its cap, and is idempotent", () => {
    expect(boundedStderrTail("")).toBeUndefined();
    expect(boundedStderrTail("  \n \n")).toBeUndefined();
    expect(boundedStderrTail(`token=${SECRET}`)).not.toContain(SECRET);
    // A secret that the cut would have split is still redacted: the whole text is redacted first.
    const straddling = `${"y".repeat(CHILD_STDERR_TAIL_MAX)}\ntoken=${SECRET}${"z".repeat(CHILD_STDERR_TAIL_MAX - 20)}`;
    const cut = boundedStderrTail(straddling)!;
    expect(cut.length).toBeLessThanOrEqual(CHILD_STDERR_TAIL_MAX);
    expect(cut).not.toContain(SECRET.slice(0, 12));
    const long = boundedStderrTail(Array.from({ length: 2000 }, (_unused, i) => `line ${i}`).join("\n"))!;
    expect(long.length).toBeLessThanOrEqual(CHILD_STDERR_TAIL_MAX);
    expect(long.endsWith("line 1999")).toBe(true);
    expect(boundedStderrTail(long)).toBe(long);
    // One line longer than the cap is still bounded.
    expect(boundedStderrTail("q".repeat(CHILD_STDERR_TAIL_MAX * 3))!.length).toBe(CHILD_STDERR_TAIL_MAX);
  });
});

describe("child channel adapters: the restricted tier (AC19)", () => {
  test("AC19 antigravity-cli argv carries --mode accept-edits and the schema, and no flag that skips permissions", async () => {
    const adapter = childAdapterFor("antigravity-cli")!;
    expect(adapter.tier).toBe("restricted");
    for (const argv of [adapter.argvFor(await input(adapter)), adapter.argvFor(await input(adapter, { sessionRef: "c-1" }))]) {
      expect(argv[argv.indexOf("--mode") + 1]).toBe("accept-edits");
      expect(argv).toContain("--json-schema");
      for (const flag of SKIP_FLAGS) expect(argv.join(" ")).not.toContain(flag);
    }
  });

  test("AC19 grok-build argv allows edits only, and no flag that skips permissions", async () => {
    const adapter = childAdapterFor("grok-build")!;
    expect(adapter.tier).toBe("restricted");
    for (const argv of [adapter.argvFor(await input(adapter, { assignedSessionRef: "a" })), adapter.argvFor(await input(adapter, { sessionRef: "a" }))]) {
      const allowed = argv.flatMap((part, i) => (part === "--allow" ? [argv[i + 1]] : []));
      expect(allowed).toEqual(["Edit", "Write"]);
      expect(argv).not.toContain("--permission-mode");
      for (const flag of SKIP_FLAGS) expect(argv.join(" ")).not.toContain(flag);
    }
  });

  test("AC17 claude-cli is gated in lane 3A: the streaming argv hands every request to keryx on stdio, --safe-mode kept", async () => {
    const adapter = childAdapterFor("claude-cli")!;
    expect(adapter.tier).toBe("gated");
    const argv = adapter.argvFor(await input(adapter, { assignedSessionRef: "x" }));
    const tools = argv.slice(argv.indexOf("--tools") + 1, argv.indexOf("--strict-mcp-config"));
    expect(tools).toEqual(["Read", "Grep", "Glob", "Edit", "Write", "Bash"]);
    expect(argv[argv.indexOf("--permission-prompts") + 1]).toBe("host");
    expect(argv[argv.indexOf("--permission-prompt-tool") + 1]).toBe("stdio");
    expect(argv[argv.indexOf("--input-format") + 1]).toBe("stream-json");
    expect(argv).toContain("--safe-mode");
    for (const flag of SKIP_FLAGS) expect(argv.join(" ")).not.toContain(flag);
  });

  test("AC28 each adapter passes its CLI the form derived from the canonical report schema", async () => {
    // codex takes its form as `turn/start.outputSchema` (child-channel-gate-codex.test.ts), not as an argv flag.
    for (const agent of MANAGED_CHILD_AGENTS.filter((a) => a !== "codex-cli")) {
      const adapter = childAdapterFor(agent)!;
      const argv = adapter.argvFor(await input(adapter, { assignedSessionRef: "x" }));
      const schema = JSON.parse(argv[argv.indexOf("--json-schema") + 1]!) as Record<string, unknown>;
      expect(schema["allOf"]).toBeUndefined();
      expect(schema).toEqual(deriveReportSchema(await loadChildSchema("child-report"), adapter.schemaCli));
    }
  });

  test("codex-cli has a gated adapter over codex app-server (lane 3A); gemini-acp cannot resume", () => {
    expect(managedAdapterRefusal("codex-cli")).toBeUndefined();
    const codex = childAdapterFor("codex-cli", NO_PROBE)!;
    expect(codex.tier).toBe("gated");
    expect(codex.argvFor({ cwd: "/w", prompt: "p", sessionRef: null, reportSchema: "{}", timeoutMs: 1, env: {} })).toEqual(["codex", "app-server", "--listen", "stdio://"]);
    expect(managedAdapterRefusal("gemini-acp")).toContain("cannot resume");
    expect(managedAdapterRefusal("no-such-agent")).toContain("unknown");
  });

  test("the resume command by hand names the vendor's own resume", () => {
    expect(childAdapterFor("claude-cli")!.resumeCommand("s")).toEqual(["claude", "--resume", "s"]);
    expect(childAdapterFor("antigravity-cli")!.resumeCommand("s")).toEqual(["agy", "--conversation", "s"]);
    expect(childAdapterFor("grok-build")!.resumeCommand("s")).toEqual(["grok", "-r", "s"]);
    expect(childAdapterFor("codex-cli", NO_PROBE)!.resumeCommand("s")).toEqual(["codex", "resume", "s"]);
  });
});
