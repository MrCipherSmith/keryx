// Subagents of one session (spec 3.9.4): the shell's fleet events applied to a list. Pure.
// A managed child of the External Child Channel is a subagent too (its spec §7.2, §8): the same list,
// with the child's fields beside the ones every subagent has.

import type { ChildBrief, ChildEnvelope, ChildTier } from "../acp/types";
import { readBrief, readCost, readEnvelope, readTier } from "./children";

export const MAX_SUBAGENT_ENTRIES = 200;
export const MAX_SUBAGENT_ENTRY_CHARS = 2000;

/**
 * `idle`: a terminal `/delegate` run finished a turn; the CLI is still open and waits for the user. For a
 * managed child: its last turn ended and it can take a message. `approval`: a managed child's turn waits on
 * a permission request a human has to answer.
 */
export type SubagentStatus = "running" | "idle" | "approval" | "done" | "failed" | (string & {});

/** The status as the user reads it. */
export const statusLabel = (status: string): string =>
  status === "idle" ? "waiting for you" : status === "approval" ? "waiting for approval" : status;

/** The status to draw: a child that stopped because its turn was stopped did not fail. */
export const shownStatus = (a: Pick<Subagent, "status" | "detail">): SubagentStatus =>
  a.status === "failed" && a.detail?.toLowerCase() === "interrupted" ? "stopped" : a.status;

/** The harness's audit line for the model it picked: a decision hash the reader cannot use, and the model is on the card. */
export const isRoutingAudit = (e: SubagentEntry): boolean => e.kind === "system" && /^routing [0-9a-f]{64}: \S+ -> \S+$/.test(e.text.trim());

export type EntryKind = "task" | "text" | "reasoning" | "tool" | "result" | "system" | (string & {});

export interface SubagentEntry {
  kind: EntryKind;
  text: string;
  /** Public final answer from the parent’s spawn return. */
  returned?: true;
  /** A managed child's entry: its line in the child's `events.jsonl` (child channel §7.2), as `_keryx/child_log` numbers it. */
  seq?: number;
}

export interface Subagent {
  id: string;
  label: string;
  status: SubagentStatus;
  detail?: string;
  model?: string;
  task?: string;
  runtime?: string;
  /** Registry id of an external agent (`claude-cli`). */
  agentId?: string;
  parentToolCallId?: string;
  /** Parent prompt ordinal at the child’s first event. */
  turn?: number;
  startedAt?: number;
  entries: SubagentEntry[];
  entriesTruncated?: true;
  // ---- a managed child (child channel §7.2); absent for every other subagent ----
  /** Started by the model with `runtime.managed`: it can be sent to and stopped. */
  managed?: true;
  /** `claude-1`; a tool addresses it as `@claude-1`. */
  name?: string;
  tier?: ChildTier;
  /** Always `session` in this version; carried, not drawn (§8). */
  parent?: string;
  /** The child's branch; null when it runs in the session's own directory. */
  branch?: string | null;
  /** Commits on its branch ahead of its base. */
  ahead?: number;
  /** Its worktree holds uncommitted changes (a turn commit was refused or failed). */
  dirty?: boolean;
  turns?: number;
  /** Messages waiting for it. */
  queued?: number;
  /** USD over its turns; null when the agent reports none. */
  cost?: number | null;
  /** The brief it was started with. Not in §7.2's list: see the lane 2B report. */
  brief?: ChildBrief;
  /** The envelope of its last ended turn: the report and keryx's signals. Not in §7.2's list either. */
  envelope?: ChildEnvelope;
}

export type SubagentEvent =
  | {
      kind: "upsert";
      id: string;
      label?: string;
      status?: SubagentStatus;
      detail?: string;
      model?: string;
      task?: string;
      runtime?: string;
      agentId?: string;
      parentToolCallId?: string;
      managed?: boolean;
      name?: string;
      tier?: ChildTier;
      parent?: string;
      branch?: string | null;
      ahead?: number;
      dirty?: boolean;
      turns?: number;
      queued?: number;
      cost?: number | null;
      brief?: unknown;
      envelope?: unknown;
    }
  | { kind: "log"; id: string; entry: SubagentEntry };

/** A turn's `result` is keryx's capped answer (8 KB), so it keeps more than a log line does. */
export const MAX_SUBAGENT_RESULT_CHARS = 9000;

function clip(s: string, max: number = MAX_SUBAGENT_ENTRY_CHARS): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function count(v: unknown): number | undefined {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
}

/** The managed-child fields an upsert carries, each only when well typed; an absent one keeps `prev`'s. */
function childFields(e: Record<string, unknown>, prev: Subagent): Partial<Subagent> {
  const out: Partial<Subagent> = {};
  if (e.managed === true || prev.managed) out.managed = true;
  const name = str(e.name)?.replace(/^@/, "");
  if (name) out.name = name;
  const tier = readTier(e.tier);
  if (tier) out.tier = tier;
  if (str(e.parent)) out.parent = str(e.parent);
  if (e.branch === null || typeof e.branch === "string") out.branch = e.branch as string | null;
  for (const k of ["ahead", "turns", "queued"] as const) {
    const n = count(e[k]);
    if (n !== undefined) out[k] = n;
  }
  if (typeof e.dirty === "boolean") out.dirty = e.dirty;
  const cost = readCost(e.cost);
  if (cost !== undefined) out.cost = cost;
  const brief = readBrief(e.brief);
  if (brief) out.brief = brief;
  const envelope = readEnvelope(e.envelope);
  // A late envelope of an earlier turn never replaces a newer one.
  if (envelope && (!prev.envelope || envelope.turn >= prev.envelope.turn)) out.envelope = envelope;
  return out;
}

/**
 * Applies one event; the same list back when it changed nothing. An upsert merges the fields it carries
 * into the subagent with that id (a new one starts empty). A `text` log entry carries the whole assistant
 * text so far, so it replaces the previous entry when that one is also `text`; every other entry appends.
 */
export function applySubagentEvent(list: readonly Subagent[], ev: unknown, birth?: { turn: number; startedAt?: number }): readonly Subagent[] {
  const e = ev as Record<string, unknown> | null;
  if (!e || typeof e !== "object" || typeof e.id !== "string" || e.id === "") return list;
  const id = e.id;
  const idx = list.findIndex((s) => s.id === id);
  const prev: Subagent = idx >= 0 ? list[idx]! : { id, label: id, status: "running", entries: [], ...birth };
  let next: Subagent;
  if (e.kind === "upsert") {
    // The client decides a run's end (the process exit); a turn-done line read late must not undo it.
    const ended = prev.status === "done" || prev.status === "failed";
    const status = ended && e.status === "idle" ? prev.status : (str(e.status) ?? prev.status);
    next = {
      ...prev,
      label: str(e.label) ?? prev.label,
      status,
      // A managed child's upsert is its whole state (child channel §2.3, §7.2): no `detail` means none, so
      // "preparing worktree" goes once the child works. Every other subagent keeps the last detail it was sent.
      detail: e.managed === true || prev.managed ? str(e.detail) : (str(e.detail) ?? prev.detail),
      model: str(e.model) ?? prev.model,
      task: str(e.task) ?? prev.task,
      runtime: str(e.runtime) ?? prev.runtime,
      agentId: str(e.agentId) ?? prev.agentId,
      parentToolCallId: str(e.parentToolCallId) ?? prev.parentToolCallId,
      ...childFields(e, prev),
    };
  } else if (e.kind === "log") {
    const entry = e.entry as { kind?: unknown; text?: unknown; seq?: unknown } | null;
    if (!entry || typeof entry.kind !== "string" || typeof entry.text !== "string") return list;
    const seq = count(entry.seq);
    const item: SubagentEntry = {
      kind: entry.kind,
      text: clip(entry.text, entry.kind === "result" ? MAX_SUBAGENT_RESULT_CHARS : MAX_SUBAGENT_ENTRY_CHARS),
      ...(seq !== undefined ? { seq } : {}),
    };
    const entries = prev.entries.slice();
    const last = entries[entries.length - 1];
    if (item.kind === "text" && last?.kind === "text") entries[entries.length - 1] = item;
    else entries.push(item);
    next = entries.length > MAX_SUBAGENT_ENTRIES
      ? { ...prev, entriesTruncated: true, entries: entries.slice(-MAX_SUBAGENT_ENTRIES) }
      : { ...prev, entries };
  } else {
    return list;
  }
  if (idx < 0) return [...list, next];
  const out = list.slice();
  out[idx] = next;
  return out;
}

/** Only `running` counts: a run waiting for the user is not working. */
export const runningSubagents = (list: readonly Subagent[]): number => list.filter((s) => s.status === "running").length;

/** The subagent a `spawn_subagent` tool call started. */
export function subagentForToolCall(list: readonly Subagent[], toolCallId: string): Subagent | undefined {
  return list.find((s) => s.parentToolCallId === toolCallId);
}

export function isActiveSubagent(agent: Subagent): boolean {
  return agent.status === "running" || agent.status === "idle" || agent.status === "approval";
}

/** Creation order breaks ties, including for old history without dates. */
export function sortSubagents(list: readonly Subagent[]): Subagent[] {
  return [...list].reverse().sort((a, b) =>
    Number(isActiveSubagent(b)) - Number(isActiveSubagent(a)) ||
    (b.startedAt ?? 0) - (a.startedAt ?? 0));
}

export function partitionSubagents(list: readonly Subagent[]): { current: Subagent[]; archived: Subagent[] } {
  const latestTurn = list.reduce((latest, agent) => Math.max(latest, agent.turn ?? 0), 0);
  const current: Subagent[] = [], archived: Subagent[] = [];
  for (const agent of sortSubagents(list)) {
    (isActiveSubagent(agent) || (agent.turn ?? 0) === latestTurn ? current : archived).push(agent);
  }
  return { current, archived };
}

/** Capture only a native child's recorded public return, never its input or arbitrary tool output. */
export function replaySpawn(call: { toolCallId: string; rawOutput?: unknown; status: string }, turn: number, startedAt?: number): Subagent | undefined {
  if (typeof call.rawOutput !== "string") return;
  const output = call.rawOutput;
  const match = /^(?:status:[^\n]*\n)?subagent ([^\n]{1,180}?) \((sub:[\w.-]+)\)(?: |$)/i.exec(output);
  if (!match) return;
  const summary = /\n--- summary ---\n/.exec(output);
  const stopped = /^(?:status:|STATUS:)/.test(output) || call.status === "failed";
  const partial = stopped ? /\n--- (?:last output|submitted result \([\w-]+\)) ---\n/.exec(output) : null;
  const marker = stopped ? partial : summary;
  const result = marker ? output.slice(marker.index + marker[0].length, marker.index + marker[0].length + MAX_SUBAGENT_RESULT_CHARS) : "";
  const reason = stopped ? /^status: ([\w-]+)/i.exec(output)?.[1] : undefined;
  return {
    id: match[2]!, label: match[1]!, turn, startedAt, parentToolCallId: call.toolCallId,
    status: !stopped && summary ? "done" : "failed",
    runtime: "native", detail: reason ?? "from history",
    entries: result ? [{ kind: "result", text: result, returned: true }] : [],
  };
}

/** Restore the public log and retain the call id from the replay (live ACP call ids can differ). */
export function mergeArchivedSubagents(history: readonly Subagent[], archive: readonly Subagent[]): readonly Subagent[] {
  const merged = new Map(history.map(row => [row.id, row]));
  for (const stored of archive) {
    const replay = merged.get(stored.id);
    const returned = replay?.entries.at(-1);
    const entries = returned?.kind === "result" && !stored.entries.some(e => e.text === returned.text)
      ? [...stored.entries, returned].slice(-MAX_SUBAGENT_ENTRIES) : stored.entries;
    merged.set(stored.id, { ...stored, entries, turn: stored.turn ?? replay?.turn, startedAt: stored.startedAt ?? replay?.startedAt,
      parentToolCallId: replay?.parentToolCallId ?? stored.parentToolCallId,
      status: stored.status === "unknown" && replay ? replay.status : stored.status });
  }
  return [...merged.values()];
}
