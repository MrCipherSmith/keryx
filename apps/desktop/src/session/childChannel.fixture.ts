// Dev fixture for the External Child Channel's Desktop surface. The messages are in the shapes keryx's server
// sends (src/acp/child-channel.ts `emitUpsert`, src/acp/child-channel-gate.ts `askHuman`, server.ts
// `handleChild*`), which follow spec keryx-external-child-channel §7 and its four schemas
// (docs/requirements/keryx-external-child-channel/schemas/). Imported by tests only; no production module
// imports it.

import {
  CHILD_LOG,
  CHILD_RESUME_COMMAND,
  CHILD_SEND,
  CHILD_STOP,
  type ChildLogEntry,
  type PermissionRequest,
} from "../acp/types";

export const CHILD_EXTENSIONS = [CHILD_SEND, CHILD_STOP, CHILD_LOG, CHILD_RESUME_COMMAND];

/** `child-task.schema.json`, valid. */
export const BRIEF = {
  contract_version: "1.0.0",
  role: "implementer",
  title: "Add retry to the fetch helper",
  objective: "fetchJson retries a failed request twice with backoff and reports the last error.",
  acceptance_criteria: [
    { id: "AC1", text: "A 503 is retried twice before the error is thrown.", check: "bun test src/lib/fetch.test.ts" },
    { id: "AC2", text: "A 404 is not retried." },
    { id: "AC3", text: "The backoff doubles each time." },
  ],
  scope: { paths_in: ["src/lib/"], paths_out: ["src/acp/"] },
  constraints: ["No new dependency."],
  deliverable: { kind: "branch" },
  verification: [{ command: "bun test src/lib/fetch.test.ts" }],
  reporting: { checkpoint: "per_criterion" },
};

/** `child-report.schema.json`, valid, status IN_PROGRESS. */
export const REPORT = {
  contract_version: "1.0.0",
  status: "IN_PROGRESS",
  summary: "Retry with backoff added; the 404 case is next.",
  acceptance: [
    { id: "AC1", status: "met", evidence: "src/lib/fetch.ts:41, test passes" },
    { id: "AC2", status: "not_started" },
    { id: "AC3", status: "partial", evidence: "doubling written, no test yet" },
  ],
  done: ["Added retry loop"],
  next: ["Skip retry on 4xx"],
  changed_files: [{ path: "src/lib/fetch.ts", change: "modified" }],
  verification: [{ command: "bun test src/lib/fetch.test.ts", outcome: "not_run", detail: "restricted child" }],
  findings: [],
  questions: [],
  blockers: [],
};

/** `child-envelope.schema.json`, valid: turn 2, not escalated. */
export function envelope(over: { turn?: number; report?: unknown; escalated?: boolean; reasons?: string[]; signals?: Record<string, unknown>; measured?: Record<string, unknown> } = {}) {
  const escalated = over.escalated ?? false;
  return {
    contract_version: "1.0.0",
    child: { name: "claude-1", run_id: "run-1", agent: "claude-cli", tier: "gated", branch: "keryx/child/ab12/claude-1" },
    turn: over.turn ?? 2,
    kind: "turn",
    report_valid: over.report !== null,
    report: over.report === undefined ? REPORT : over.report,
    ...(over.report === null ? { report_errors: ["/status: must be one of IN_PROGRESS, …"], raw_text: "I think I am done" } : {}),
    measured: {
      duration_ms: 42000, tool_calls: 9, new_commits: 1, commit: "3f2a9c1d", commits_ahead: 2, files_changed: 1,
      dirty: false, permission_requests: 1, permission_denials: 0, cost_usd: 0.42, ...over.measured,
    },
    signals: {
      no_change: false, consecutive_no_change: 0, repeated_report: false, acceptance_regressed: [],
      claims_mismatch: [], out_of_scope_paths: [], ...over.signals,
    },
    escalation: { escalated, reasons: over.reasons ?? (escalated ? ["needs_context"] : []), auto_continued_turns: escalated ? 3 : 0 },
    timestamp_utc: "2026-12-08T10:00:00Z",
  };
}

/**
 * `_keryx/subagent` upserts of a managed child, in the order keryx sends them (§2.3, §7.2). Every upsert is the
 * child's whole state; `detail` is present only when the state has one (`starting` → "preparing worktree").
 */
export function childUpserts(runId = "run-1") {
  const base = {
    kind: "upsert", id: runId, label: "claude-1", task: BRIEF.title, runtime: "external", agentId: "claude-cli", parentToolCallId: "call-7",
    managed: true, name: "claude-1", tier: "gated", parent: "session", branch: "keryx/child/ab12/claude-1", dirty: false, queued: 0, brief: BRIEF,
  };
  return [
    { ...base, status: "running", detail: "preparing worktree", ahead: 0, turns: 0, cost: null },
    { ...base, status: "running", ahead: 0, turns: 1, cost: null },
    { ...base, status: "approval", ahead: 0, turns: 1, cost: null },
    { ...base, status: "idle", ahead: 2, turns: 2, cost: 0.42, envelope: envelope() },
  ];
}

/** A live feed entry of a managed child; keryx numbers it by its line in `events.jsonl` (`seq`). */
export const childLog = (runId: string, text: string, seq?: number) => ({ kind: "log", id: runId, entry: { kind: "tool", text, ...(seq !== undefined ? { seq } : {}) } });

/** A stopped child: fleet status `done`, detail `stopped` (§2.3), the rest of the upsert as keryx sends it. */
export const stoppedUpsert = (runId = "run-1") => ({ ...childUpserts(runId).at(-1)!, status: "done", detail: "stopped" });

/** The record `events.jsonl` holds for the child, `seq` 0..n-1; `_keryx/child_log` pages it from the end. */
export function childRecord(n: number): ChildLogEntry[] {
  return Array.from({ length: n }, (_, seq) => ({ seq, kind: "tool", text: `event ${seq}` }));
}

/** A refusal as keryx sends it (§9): the name, and a message that starts with it. */
export const refusal = (name: string, why: string) => ({ refused: name, message: `${name}: ${why}` });

/** A fake keryx for the four client requests, answering in the shapes of §7.3. */
export function fakeChildServer(record: ChildLogEntry[], opts: { sendAnswer?: unknown; stopAnswer?: unknown; resumeAnswer?: unknown; cwd?: string } = {}) {
  return (method: string, params: Record<string, unknown>): unknown => {
    if (method === CHILD_SEND) return opts.sendAnswer ?? { queued: true, position: 1 };
    if (method === CHILD_STOP) return opts.stopAnswer ?? { state: "stopped" };
    if (method === CHILD_RESUME_COMMAND) return opts.resumeAnswer ?? { argv: ["claude", "--resume", "c0ffee00-0000-4000-8000-000000000001"], cwd: opts.cwd ?? "/repo/.keryx/worktrees/child-ab12-claude-1" };
    if (method === CHILD_LOG) {
      const before = typeof params.before === "number" ? params.before : record.length;
      const limit = typeof params.limit === "number" ? params.limit : 100;
      const end = record.findIndex((e) => e.seq >= before);
      const upTo = end < 0 ? record.length : end;
      const from = Math.max(0, upTo - limit);
      return { entries: record.slice(from, upTo), more: from > 0 };
    }
    return {};
  };
}

/** A gated child's request that needs a human (§2.4, §7.2), as the gate sends it: titled `@<name>: <what>`. */
export const CHILD_PERMISSION: PermissionRequest = {
  sessionId: "s1",
  toolCall: {
    toolCallId: "child-run-1-1",
    title: "@claude-1: run bun test src/lib/fetch.test.ts",
    kind: "execute",
    status: "pending",
    rawInput: { child: "claude-1", agent: "claude-cli", request: { command: "bun test src/lib/fetch.test.ts", description: "run the tests" } },
    _meta: {
      keryx: {
        child: { name: "claude-1", runId: "run-1", agent: "claude-cli" },
        reasons: { untrustedOrigin: true },
        notes: [],
      },
    },
  },
  options: [
    { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
    { optionId: "reject_once", name: "Deny", kind: "reject_once" },
  ],
};

/** `_keryx/child_wake` (§6.3): `started: true` opens a wake turn, the same with `finished: true` ends it. */
export const wake = (started: boolean, pending = 2) => ({ sessionId: "s1", pending, started });
export const wakeFinished = (pending = 0) => ({ sessionId: "s1", pending, started: true, finished: true });
