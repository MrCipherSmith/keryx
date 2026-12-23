// A gated `claude` child (keryx-external-child-channel specification §5.6, D-19).
//
// One process per turn on the STREAMING argv: `buildClaudeStreamingArgv` with
// `--permission-prompts host` and `--permission-prompt-tool stdio`, `--safe-mode`
// kept. The prompt is the first stdin line; keryx holds stdin for the whole
// turn and answers every `control_request` of subtype `can_use_tool` with a
// `control_response` (lane 1B, `evidence/claude-cli.md`, OQ-1, recorded in
// `fixtures/external/live/claude-cli/2026-12-07/permission-prompt-tool-stdio.*`).
//
// The roster is the codec's write roster plus `Bash`: edits inside the
// worktree run under `--permission-mode acceptEdits` and are decided by claude
// itself (it never sends them); a command, and anything outside the worktree,
// is sent here. A denial goes back as `behavior: "deny"` with keryx's message,
// and claude goes on with the turn (D-22).
//
// Pure: argv and wire shapes only. The turn runner is in
// `child-channel-adapters.ts`.

import { buildClaudeStreamingArgv } from "../harness/external/codec/claude-cli";
import type { ExternalRunInput } from "../harness/external/types";
import type { ChildGateVerdict, ChildPermissionRequest, ChildRequestKind } from "./child-channel-gate";

/** The flags that make claude hand its permission requests to keryx on stdio (OQ-1). */
export const CLAUDE_GATED_PERMISSION_FLAGS: readonly string[] = ["--permission-prompt-tool", "stdio"];

/**
 * The argv of one gated claude turn: a launch with `--session-id` when
 * `resume` is null, a resume with `--resume` otherwise. No positional prompt:
 * on the streaming argv the prompt is the first stdin line, and a positional
 * one would be ignored (`buildClaudeStreamingArgv`). `asksForEdits` drops `acceptEdits`, so claude sends its edits
 * inside the worktree too instead of deciding them. Pure.
 */
export function buildGatedClaudeArgv(run: ExternalRunInput, resume: string | null, asksForEdits = false): string[] {
  const { sessionId, ...rest } = run;
  const argv = [...buildClaudeStreamingArgv({ ...rest, sandbox: "worktree-write" })];
  const mode = argv.indexOf("--permission-mode");
  if (asksForEdits) {
    if (mode >= 0) argv[mode + 1] = "default";
    else argv.push("--permission-mode", "default");
  }
  const prompts = argv.indexOf("--permission-prompts");
  if (prompts >= 0) argv[prompts + 1] = "host";
  else argv.push("--permission-prompts", "host");
  const roster = argv.indexOf("--strict-mcp-config");
  if (!argv.includes("Bash")) argv.splice(roster >= 0 ? roster : argv.length, 0, "Bash");
  argv.push(...CLAUDE_GATED_PERMISSION_FLAGS);
  if (resume !== null) argv.push("--resume", resume);
  else if (sessionId !== undefined && sessionId.length > 0) argv.push("--session-id", sessionId);
  return argv;
}

/** One `control_request` line of claude's stdout, or undefined when the line is something else. */
export interface ClaudeControlRequest {
  readonly requestId: string;
  readonly subtype: string;
  readonly toolName?: string;
  readonly input?: unknown;
}

export function parseClaudeControlRequest(line: string): ClaudeControlRequest | undefined {
  if (!line.includes('"control_request"')) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const obj = parsed as Record<string, unknown>;
  if (obj["type"] !== "control_request" || typeof obj["request_id"] !== "string") return undefined;
  const request = (typeof obj["request"] === "object" && obj["request"] !== null ? obj["request"] : {}) as Record<string, unknown>;
  return {
    requestId: obj["request_id"],
    subtype: typeof request["subtype"] === "string" ? request["subtype"] : "unknown",
    ...(typeof request["tool_name"] === "string" ? { toolName: request["tool_name"] } : {}),
    ...("input" in request ? { input: request["input"] } : {}),
  };
}

const EDIT_TOOLS: ReadonlySet<string> = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const READ_TOOLS: ReadonlySet<string> = new Set(["Read", "Grep", "Glob", "LS"]);
const FETCH_TOOLS: ReadonlySet<string> = new Set(["WebFetch", "WebSearch"]);

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** A `can_use_tool` request as the gate's request. Pure. */
export function claudeRequestOf(request: ClaudeControlRequest): ChildPermissionRequest {
  const tool = request.toolName ?? "unknown";
  const input = (typeof request.input === "object" && request.input !== null ? request.input : {}) as Record<string, unknown>;
  const paths = [str(input["file_path"]), str(input["notebook_path"]), str(input["path"])].filter((p): p is string => p !== undefined);
  let kind: ChildRequestKind = "other";
  if (tool === "Bash") kind = "execute";
  else if (EDIT_TOOLS.has(tool)) kind = "edit";
  else if (READ_TOOLS.has(tool)) kind = "read";
  else if (FETCH_TOOLS.has(tool)) kind = "fetch";
  const command = kind === "execute" ? str(input["command"]) : undefined;
  return { tool, kind, ...(command !== undefined ? { command } : {}), paths, input: request.input ?? null };
}

/** The stdin line that answers a `can_use_tool` request. */
export function claudePermissionResponse(request: ClaudeControlRequest, verdict: ChildGateVerdict): string {
  const response = verdict.allow ? { behavior: "allow", updatedInput: request.input ?? {} } : { behavior: "deny", message: verdict.message };
  return `${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: request.requestId, response } })}\n`;
}

/** The stdin line that refuses a control request keryx does not serve (no hook or MCP callback runs under `--safe-mode`). */
export function claudeControlError(request: ClaudeControlRequest): string {
  return `${JSON.stringify({ type: "control_response", response: { subtype: "error", request_id: request.requestId, error: `keryx does not answer ${request.subtype} for a child` } })}\n`;
}
