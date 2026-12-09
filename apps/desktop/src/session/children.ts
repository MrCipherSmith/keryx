// Managed children of the External Child Channel (spec keryx-external-child-channel §7, §8): what the client
// reads from keryx's messages for them, kept apart from the views. Pure: no React, no platform.
//
// Every reader here is defensive. The wire is keryx's, the report text inside it is a child's: a field of
// the wrong type is dropped, never trusted, and nothing here is rendered as markup.

import type {
  ChildBrief,
  ChildEnvelope,
  ChildLogEntry,
  ChildLogResult,
  ChildReport,
  ChildResumeCommandResult,
  ChildTier,
  ChildWakeParams,
  PermissionRequest,
} from "../acp/types";
import type { Subagent, SubagentEntry } from "./activity";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const int = (v: unknown): number | undefined => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const objects = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);

export function readTier(v: unknown): ChildTier | undefined {
  return v === "gated" || v === "restricted" ? v : undefined;
}

/** A cost in USD; null is "the agent reports none" (§5.7: never zero for unknown). */
export function readCost(v: unknown): number | null | undefined {
  if (v === null) return null;
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
  return undefined;
}

/** The brief (`child-task.schema.json`) as far as the client shows it; undefined without a title, objective or criteria. */
export function readBrief(v: unknown): ChildBrief | undefined {
  if (!isObj(v)) return undefined;
  const title = str(v.title), objective = str(v.objective);
  const criteria = objects(v.acceptance_criteria)
    .map((c) => ({ id: str(c.id), text: str(c.text), check: str(c.check) }))
    .filter((c): c is { id: string; text: string; check: string | undefined } => !!c.id && c.text !== undefined)
    .map(({ check, ...c }) => (check ? { ...c, check } : c));
  if (!title || objective === undefined || criteria.length === 0) return undefined;
  const scope = isObj(v.scope) ? { paths_in: strings(v.scope.paths_in), paths_out: strings(v.scope.paths_out) } : undefined;
  const deliverable = isObj(v.deliverable) ? { kind: str(v.deliverable.kind) ?? "", ...(str(v.deliverable.description) ? { description: str(v.deliverable.description)! } : {}) } : { kind: "" };
  const reporting = isObj(v.reporting) ? v.reporting : {};
  const escalation = isObj(reporting.escalation) ? reporting.escalation : undefined;
  return {
    contract_version: str(v.contract_version) ?? "",
    role: str(v.role) ?? "",
    title,
    objective,
    acceptance_criteria: criteria,
    ...(scope ? { scope } : {}),
    constraints: strings(v.constraints),
    deliverable,
    verification: objects(v.verification).flatMap((c) => (str(c.command) ? [{ command: str(c.command)!, ...(typeof c.required === "boolean" ? { required: c.required } : {}) }] : [])),
    reporting: {
      checkpoint: str(reporting.checkpoint) ?? "",
      ...(escalation ? { escalation: {
        ...(typeof escalation.every_turn === "boolean" ? { every_turn: escalation.every_turn } : {}),
        ...(int(escalation.max_auto_turns) !== undefined ? { max_auto_turns: int(escalation.max_auto_turns)! } : {}),
      } } : {}),
    },
  };
}

function readReport(v: unknown): ChildReport | null {
  if (!isObj(v) || typeof v.status !== "string" || typeof v.summary !== "string") return null;
  return {
    contract_version: str(v.contract_version) ?? "",
    status: v.status,
    summary: v.summary,
    acceptance: objects(v.acceptance).flatMap((a) => (str(a.id) && str(a.status) ? [{ id: str(a.id)!, status: str(a.status)!, ...(str(a.evidence) ? { evidence: str(a.evidence)! } : {}) }] : [])),
    done: strings(v.done),
    next: strings(v.next),
    changed_files: objects(v.changed_files).flatMap((f) => (str(f.path) ? [{ path: str(f.path)!, change: str(f.change) ?? "" }] : [])),
    verification: objects(v.verification).flatMap((c) => (str(c.command) ? [{ command: str(c.command)!, outcome: str(c.outcome) ?? "", ...(str(c.detail) ? { detail: str(c.detail)! } : {}) }] : [])),
    findings: objects(v.findings).flatMap((f) => (str(f.id) && str(f.title) ? [{ id: str(f.id)!, severity: str(f.severity) ?? "", title: str(f.title)!, detail: str(f.detail) ?? "" }] : [])),
    questions: objects(v.questions).flatMap((q) => (str(q.id) && str(q.question) ? [{ id: str(q.id)!, question: str(q.question)!, why: str(q.why) ?? "" }] : [])),
    blockers: objects(v.blockers).flatMap((b) => (str(b.message) ? [{ type: str(b.type) ?? "unknown", message: str(b.message)! }] : [])),
  };
}

/** The last envelope (`child-envelope.schema.json`); undefined without a turn, measured facts and signals. */
export function readEnvelope(v: unknown): ChildEnvelope | undefined {
  if (!isObj(v) || int(v.turn) === undefined || !isObj(v.measured) || !isObj(v.signals) || !isObj(v.escalation)) return undefined;
  const m = v.measured, s = v.signals, e = v.escalation;
  const child = isObj(v.child) ? v.child : {};
  const n = (x: unknown) => int(x) ?? 0;
  const since = isObj(e.since_last_escalation) ? e.since_last_escalation : undefined;
  const report = v.report_valid === true ? readReport(v.report) : null;
  return {
    contract_version: str(v.contract_version) ?? "",
    child: { name: str(child.name) ?? "", run_id: str(child.run_id) ?? "", agent: str(child.agent) ?? "", tier: readTier(child.tier) ?? "restricted", branch: str(child.branch) ?? null },
    turn: int(v.turn)!,
    kind: str(v.kind) ?? "turn",
    report_valid: report !== null,
    report,
    ...(report === null ? { report_errors: strings(v.report_errors), ...(str(v.raw_text) ? { raw_text: str(v.raw_text)! } : {}) } : {}),
    measured: {
      duration_ms: n(m.duration_ms), tool_calls: n(m.tool_calls), new_commits: n(m.new_commits),
      commit: str(m.commit) ?? null, commits_ahead: n(m.commits_ahead), files_changed: n(m.files_changed),
      dirty: m.dirty === true, permission_requests: n(m.permission_requests), permission_denials: n(m.permission_denials),
      cost_usd: readCost(m.cost_usd) ?? null,
      ...(int(m.undelivered) !== undefined ? { undelivered: int(m.undelivered)! } : {}),
    },
    signals: {
      no_change: s.no_change === true,
      consecutive_no_change: n(s.consecutive_no_change),
      repeated_report: s.repeated_report === true,
      acceptance_regressed: strings(s.acceptance_regressed),
      claims_mismatch: strings(s.claims_mismatch),
      out_of_scope_paths: strings(s.out_of_scope_paths),
    },
    escalation: {
      escalated: e.escalated === true,
      reasons: strings(e.reasons),
      auto_continued_turns: n(e.auto_continued_turns),
      ...(since ? { since_last_escalation: { new_commits: n(since.new_commits), files_changed: n(since.files_changed), duration_ms: n(since.duration_ms), cost_usd: readCost(since.cost_usd) ?? null } } : {}),
    },
    timestamp_utc: str(v.timestamp_utc) ?? "",
  };
}

// ---- what the views say ------------------------------------------------------------------------

/** A managed child the operator stopped: fleet status `done` with detail `stopped` (§2.3). */
export function isStoppedChild(a: Subagent): boolean {
  return a.managed === true && a.status === "done" && a.detail === "stopped";
}

/**
 * A child that can take a message (§6.2: not `stopped`, not `failed`): starting and working are `running`,
 * then `approval` and `idle` (§2.3). `done` is only ever sent for a stopped child; `unknown` is a lost connection.
 */
export function isMessageableChild(a: Subagent): boolean {
  return a.managed === true && (a.status === "running" || a.status === "idle" || a.status === "approval");
}

/** The child's name as a tool addresses it, `@claude-1`; the label for a child without one. */
export function childHandle(a: Subagent): string {
  return a.name ? `@${a.name}` : a.label;
}

/** The branch state in a few words: `3 ahead`, `3 ahead · uncommitted`, `no branch`. */
export function branchState(a: Pick<Subagent, "branch" | "ahead" | "dirty">): string {
  if (a.branch === undefined && a.ahead === undefined && a.dirty === undefined) return "";
  const parts: string[] = [];
  if (a.branch === null) parts.push("no branch");
  else if (a.ahead !== undefined) parts.push(a.ahead === 0 ? "nothing ahead" : `${a.ahead} ahead`);
  if (a.dirty === true) parts.push("uncommitted");
  return parts.join(" · ");
}

export function formatCost(cost: number | null | undefined): string {
  if (cost === undefined) return "";
  if (cost === null) return "cost not reported";
  return cost < 0.01 && cost > 0 ? "< $0.01" : `$${cost.toFixed(2)}`;
}

/** Criterion rows of the last report, in the brief's order; a criterion the report leaves out is "not reported". */
export function criteriaRows(brief: ChildBrief | undefined, report: ChildReport | null | undefined): Array<{ id: string; text: string; status: string; evidence?: string }> {
  const byId = new Map((report?.acceptance ?? []).map((a) => [a.id, a]));
  const rows: Array<{ id: string; text: string; status: string; evidence?: string }> = [];
  for (const c of brief?.acceptance_criteria ?? []) {
    const a = byId.get(c.id);
    byId.delete(c.id);
    rows.push({ id: c.id, text: c.text, status: a?.status ?? "not reported", ...(a?.evidence ? { evidence: a.evidence } : {}) });
  }
  // A criterion the brief does not hold (added by an `extend`): still shown, after the brief's own.
  for (const a of byId.values()) rows.push({ id: a.id, text: "", status: a.status, ...(a.evidence ? { evidence: a.evidence } : {}) });
  return rows;
}

/** keryx's signals as short sentences; empty when none fired. */
export function signalLines(env: ChildEnvelope): string[] {
  const s = env.signals, m = env.measured;
  const out: string[] = [];
  if (s.no_change) out.push(s.consecutive_no_change > 1 ? `No file changed for ${s.consecutive_no_change} turns in a row.` : "This turn changed no file.");
  if (s.repeated_report) out.push("The report repeats the previous one.");
  if (s.acceptance_regressed.length) out.push(`Criteria worse than before: ${s.acceptance_regressed.join(", ")}.`);
  for (const c of s.claims_mismatch) out.push(`Claim does not match: ${c}`);
  if (s.out_of_scope_paths.length) out.push(`Changed out of scope: ${s.out_of_scope_paths.join(", ")}`);
  if (m.permission_denials > 0) out.push(`${m.permission_denials} permission request${m.permission_denials === 1 ? "" : "s"} denied.`);
  if (m.dirty) out.push("Uncommitted changes: keryx could not commit this turn.");
  if (!env.report_valid) out.push("The report did not validate.");
  return out;
}

// ---- requests ----------------------------------------------------------------------------------

/** What `_keryx/child_send` answered, as the message box says it. */
export function sendOutcome(r: unknown): { ok: boolean; text: string } {
  if (isObj(r) && r.started === true) return { ok: true, text: int(r.turn) !== undefined ? `Sent: turn ${r.turn} started.` : "Sent: a turn started." };
  if (isObj(r) && r.queued === true) return { ok: true, text: int(r.position) !== undefined ? `Queued at position ${r.position}.` : "Queued: it starts when the current turn ends." };
  const refusal = refusalText(r);
  if (refusal !== undefined) return { ok: false, text: refusal };
  return { ok: false, text: "keryx gave no usable answer." };
}

/** The refusal names of spec §9 that a client request can meet, for an answer that carries no message. */
const REFUSALS: Record<string, string> = {
  "unknown-child": "keryx does not know this child.",
  "child-ended": "the child has ended.",
  "queue-full": "too many messages already wait for this child.",
  "invalid-message": "the message is not valid.",
  "agent-not-resumable": "the child has no session to resume.",
  "worktree-removed": "the child's worktree was removed when it ended.",
};

/**
 * `Refused: <why>` for a `{ refused, message? }` answer (§9), undefined for anything else. keryx's own
 * `message` is shown when it sends one; the client's sentence for the name otherwise.
 */
function refusalText(r: unknown): string | undefined {
  if (!isObj(r) || r.refused === undefined) return undefined;
  const name = typeof r.refused === "string" ? r.refused : isObj(r.refused) ? (str(r.refused.reason) ?? "") : "";
  const message = str(r.message)?.trim() || (isObj(r.refused) ? str(r.refused.message)?.trim() : undefined);
  const why = message || (name ? (REFUSALS[name] ?? name) : "");
  return `Refused${why ? `: ${why}` : "."}`;
}

/** What `_keryx/child_stop` answered: `{ state }`, or a refusal with keryx's reason. */
export function stopOutcome(r: unknown): { ok: boolean; text: string } {
  const state = isObj(r) ? str(r.state) : undefined;
  if (state) return { ok: true, text: `Stopped (${state}).` };
  return { ok: false, text: refusalText(r) ?? "keryx gave no usable answer." };
}

/** Why `_keryx/child_resume_command` gave no command, when keryx refused it (§9); undefined otherwise. */
export function resumeRefusal(r: unknown): string | undefined {
  return refusalText(r);
}

export function readChildLog(r: unknown): ChildLogResult {
  if (!isObj(r)) return { entries: [], more: false };
  const entries = objects(r.entries).flatMap((e): ChildLogEntry[] =>
    typeof e.seq === "number" && Number.isSafeInteger(e.seq) && str(e.kind) && typeof e.text === "string" ? [{ seq: e.seq, kind: str(e.kind)!, text: e.text }] : []);
  entries.sort((a, b) => a.seq - b.seq);
  return { entries, more: r.more === true };
}

/**
 * The `before` of the first `_keryx/child_log` page: the live feed's oldest `seq` (keryx numbers its live
 * entries by their line in `events.jsonl`), so the page ends where the live feed starts. Undefined when the
 * live feed carries no `seq` (an older keryx).
 */
export function liveLogStart(live: readonly SubagentEntry[]): number | undefined {
  let min: number | undefined;
  for (const e of live) if (e.seq !== undefined && (min === undefined || e.seq < min)) min = e.seq;
  return min;
}

/**
 * Older entries joined to the ones already loaded: `page` goes before `held`, oldest first, no `seq` twice.
 * The first page is the end of the record, which the live feed also holds. When the live entries carry their
 * `seq`, every page entry at or after the live feed's first one is dropped; without it (an older keryx), the
 * page's trailing entries that equal the live feed's first ones are dropped so the join does not show them twice.
 */
export function prependChildLog(held: readonly ChildLogEntry[], page: readonly ChildLogEntry[], live: readonly SubagentEntry[] = []): ChildLogEntry[] {
  const seen = new Set(held.map((e) => e.seq));
  let fresh = page.filter((e) => !seen.has(e.seq));
  const liveStart = liveLogStart(live);
  if (liveStart !== undefined) {
    fresh = fresh.filter((e) => e.seq < liveStart);
  } else if (held.length === 0 && live.length > 0) {
    // The longest tail of the page that is a prefix of the live feed.
    for (let k = Math.min(fresh.length, live.length); k > 0; k--) {
      const tail = fresh.slice(fresh.length - k);
      if (tail.every((e, i) => e.kind === live[i]!.kind && e.text === live[i]!.text)) {
        fresh = fresh.slice(0, fresh.length - k);
        break;
      }
    }
  }
  return [...fresh, ...held].sort((a, b) => a.seq - b.seq);
}

export function readResumeCommand(r: unknown): ChildResumeCommandResult | undefined {
  if (!isObj(r) || !Array.isArray(r.argv) || typeof r.cwd !== "string" || !r.cwd) return undefined;
  const argv = r.argv.filter((a): a is string => typeof a === "string");
  return argv.length > 0 && argv.length === r.argv.length ? { argv, cwd: r.cwd } : undefined;
}

export function readChildWake(p: unknown): ChildWakeParams | undefined {
  if (!isObj(p) || typeof p.sessionId !== "string" || typeof p.started !== "boolean") return undefined;
  return { sessionId: p.sessionId, pending: int(p.pending) ?? 0, started: p.started, ...(p.finished === true ? { finished: true } : {}) };
}

/** What the transcript says for a wake notice that did not start a turn (§6.3 step 4). */
export function wakeNotice(w: ChildWakeParams): string {
  const n = w.pending;
  const what = n === 1 ? "A message from a child agent waits" : `${n || "Some"} messages from child agents wait`;
  return `${what}. keryx did not start a turn for ${n === 1 ? "it" : "them"} (its limit of automatic turns in a row is reached); ${n === 1 ? "it arrives" : "they arrive"} with your next message.`;
}

/** A child's permission request (§7.2): `_meta.keryx.child` (set only by keryx's gate) names the child; `rawInput.request` is the request itself. */
export interface ChildPermission {
  child: string;
  agent?: string;
  /** What the child asks to do: the input the dialog shows. */
  request: unknown;
}

export function childPermission(req: Pick<PermissionRequest, "toolCall">): ChildPermission | null {
  // Only keryx's gate sets `_meta.keryx.child`; `rawInput` of an ordinary tool call is the model's own
  // arguments, so it may carry a `child` key and must never mark a request as a child's.
  const marker = (req.toolCall._meta as { keryx?: { child?: unknown } } | undefined)?.keryx?.child;
  if (!isObj(marker) || typeof marker.name !== "string" || !marker.name.trim()) return null;
  const raw = isObj(req.toolCall.rawInput) ? req.toolCall.rawInput : {};
  const agent = str(marker.agent) ?? str(raw.agent);
  return { child: marker.name.replace(/^@/, ""), ...(agent ? { agent } : {}), request: raw.request };
}

/** Whether the params of a request keryx sent are a managed child's permission request (§2.4, §7.2). */
export function isChildPermissionParams(params: unknown): boolean {
  if (!isObj(params) || !isObj(params.toolCall)) return false;
  return childPermission({ toolCall: params.toolCall as unknown as PermissionRequest["toolCall"] }) !== null;
}
