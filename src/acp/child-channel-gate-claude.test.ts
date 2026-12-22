// A gated claude child: its argv and its stdio permission protocol (specification
// §5.6, D-19; lane 3A), pinned to what claude 2.1.332 recorded in wave 1
// (`fixtures/external/live/claude-cli/2026-12-07/permission-prompt-tool-stdio.*`
// and the argv of that run in `child-channel.versions.json`).

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ChildGateVerdict } from "./child-channel-gate";
import { buildGatedClaudeArgv, claudeControlError, claudePermissionResponse, claudeRequestOf, parseClaudeControlRequest } from "./child-channel-gate-claude";
import { LIVE, recorded } from "./child-channel-gate.test-helpers";

const DIR = "claude-cli/2026-12-07";
const versions = JSON.parse(readFileSync(path.join(LIVE, DIR, "child-channel.versions.json"), "utf8")) as { fixtures: Record<string, { argv: string[] }> };
const SKIP_FLAGS = ["--dangerously-skip-permissions", "bypassPermissions", "--allow-dangerously-skip-permissions"];

describe("the gated claude argv (D-19)", () => {
  test("AC17 a resumed gated turn has exactly the argv recorded with --permission-prompt-tool stdio, --safe-mode kept", () => {
    const recordedArgv = versions.fixtures["permission-prompt-tool-stdio"]!.argv;
    const argv = buildGatedClaudeArgv({ prompt: "ignored: the prompt goes on stdin", cwd: "<scratch>/repo-claude", sandbox: "worktree-write" }, "ae28d6fa-f0e2-45d3-a05a-8939ede38906");
    expect(argv).toEqual(recordedArgv);
    expect(argv).toContain("--safe-mode");
    for (const flag of SKIP_FLAGS) expect(argv.join(" ")).not.toContain(flag);
  });

  test("a first turn assigns its session with --session-id, carries the inline report schema and no positional prompt", () => {
    const argv = buildGatedClaudeArgv({ prompt: "PROMPT", cwd: "/w", sandbox: "read-only", sessionId: "sid-1", resultSchema: '{"type":"object"}' }, null);
    expect(argv.slice(-2)).toEqual(["--session-id", "sid-1"]);
    expect(argv).not.toContain("--resume");
    expect(argv).not.toContain("PROMPT");
    expect(argv[argv.indexOf("--json-schema") + 1]).toBe('{"type":"object"}');
    // Always the write roster plus Bash: a gated child's commands are what the gate is for.
    expect(argv.slice(argv.indexOf("--tools") + 1, argv.indexOf("--strict-mcp-config"))).toEqual(["Read", "Grep", "Glob", "Edit", "Write", "Bash"]);
  });
});

describe("the stdio permission protocol on the recorded transcript", () => {
  const requests = recorded(`${DIR}/permission-prompt-tool-stdio.stream.jsonl`)
    .map(parseClaudeControlRequest)
    .filter((r) => r !== undefined);
  const stdin = recorded(`${DIR}/permission-prompt-tool-stdio.stdin.jsonl`);

  test("AC17 each recorded can_use_tool request becomes the gate's request: a Bash command", () => {
    expect(requests.map((r) => r!.subtype)).toEqual(["can_use_tool", "can_use_tool"]);
    expect(claudeRequestOf(requests[0]!)).toEqual({
      tool: "Bash",
      kind: "execute",
      command: "git add notes.txt",
      paths: [],
      input: { command: "git add notes.txt", description: "Stage notes.txt" },
    });
    expect(claudeRequestOf(requests[1]!).command).toBe("python3 -c 'print(6*7)'");
    expect(claudeRequestOf({ requestId: "r", subtype: "can_use_tool", toolName: "Edit", input: { file_path: "/etc/hosts" } })).toMatchObject({ kind: "edit", paths: ["/etc/hosts"] });
    expect(claudeRequestOf({ requestId: "r", subtype: "can_use_tool", toolName: "WebFetch", input: { url: "https://example.test" } }).kind).toBe("fetch");
  });

  test("AC17 keryx's answers are byte for byte the control responses claude accepted in the recording", () => {
    const allow: ChildGateVerdict = { allow: true, by: "policy", message: "" };
    const deny: ChildGateVerdict = { allow: false, by: "policy", message: "denied by stdio gate: Bash python3 -c 'print(6*7)'" };
    expect(claudePermissionResponse(requests[0]!, allow).trim()).toBe(stdin[1]!);
    expect(claudePermissionResponse(requests[1]!, deny).trim()).toBe(stdin[2]!);
    expect(JSON.parse(claudeControlError({ requestId: "x", subtype: "hook_callback" }))).toMatchObject({ type: "control_response", response: { subtype: "error", request_id: "x" } });
  });
});
