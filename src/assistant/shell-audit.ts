// The assistant chat's shell audit journal (assistant v2 P4, AV-4.3; docs/decisions/assistant-v2/ADR-0003-shell-audit-journal.md).
//
// Every `shell_exec` the assistant chat runs, or a subagent it spawned runs under its gate, leaves two lines, keyed by an audit id: `start` when it was let run (by the
// permission mode, or answered on a card) and `end` when its result came back. A command the owner refused leaves a
// `start` and an `end` whose status is `refused`. The journal is append-only and owner-only, one JSON document per line,
// so a torn write damages one line, and replay skips what it cannot read.
//
// Nothing secret is stored: the command and the output tail are redacted through the security facade and clipped
// before they are written; the output is kept as a byte count and a bounded tail, never in full. A journal write that
// fails is reported through `onError` and never reaches the command: the audit is additive.
//
// The store is a seam: `fileShellAuditStore` is the real one (`<config dir>/assistant/journal/shell-audit.jsonl`),
// tests pass an in-memory one. Nothing here knows ACP; the tap in src/acp/assistant-shell-audit.ts does.

import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { appendOwnerOnlyLine, isDefiniteAbsence, readTurnFile } from "../lib/config-dir";
import { redactSensitiveLines } from "../security/service";
import { assistantShellAuditJournalPath, ensureAssistantDir, JOURNAL_DIRNAME } from "./paths";

const JOURNAL_VERSION = 1;
/** The longest command kept, after redaction. */
export const SHELL_AUDIT_COMMAND_MAX_CHARS = 4_000;
/** The longest output tail kept, after redaction. */
export const SHELL_AUDIT_TAIL_MAX_CHARS = 2_000;
/**
 * The tail is redacted over a window this many times wider than what is kept, then cut: a secret cut in half at the
 * window's start is far from the kept part, so a pattern that needs the whole secret still sees it.
 */
const TAIL_WINDOW_FACTOR = 4;

/** How a command was let run, or refused. */
export interface ShellAuditApproval {
  /** `mode`: the permission mode let it run unasked. `card`: a permission card was answered (or went unanswered). */
  readonly via: "mode" | "card";
  /** The ACP client request id of the card (per process); with the registry off it is the only link. */
  readonly requestId?: string;
  /** The request registry record of the card (ADR-0001), when the registry is on. */
  readonly recordId?: string;
  /** Who settled the card and where (the record's settled entry), e.g. owner / desktop, owner / telegram. */
  readonly by?: string;
  readonly where?: string;
  readonly decision?: "allow" | "deny";
  /** When the card was settled. */
  readonly at?: string;
}

/** The subagent that ran a command under the chat's gate (P4 slice 2). Absent: the chat ran it itself. */
export interface ShellAuditSubagent {
  /** Its worker id in the process that ran it (`sub:<n>`). */
  readonly id: string;
  readonly label: string;
  readonly mode: string;
  /** The `spawn_subagent` call the client was shown for it, in the chat turn `turnId`. */
  readonly spawnToolCallId?: string;
}

export interface ShellAuditStart {
  readonly id: string;
  readonly sessionId: string;
  /** The chat turn the command ran in (a subagent's: the turn that spawned it). Absent in records before P4 slice 2. */
  readonly turnId?: string;
  readonly subagent?: ShellAuditSubagent;
  /** The process that ran it. */
  readonly pid: number;
  /** The command, redacted and clipped. */
  readonly command: string;
  readonly commandTruncated?: boolean;
  /** The folder the command ran in (the chat's workspace, or the subagent's folder). */
  readonly cwd: string;
  /** The folder a leading `cd <dir> &&` moves to, else `cwd`. */
  readonly project: string;
  /** The permission mode the call was judged under. */
  readonly mode: string;
  readonly approval: ShellAuditApproval;
  readonly startedAt: string;
}

export type ShellAuditStatus = "exited" | "killed" | "timed-out" | "aborted" | "running" | "not-started" | "unknown" | "refused";

export interface ShellAuditEnd {
  readonly endedAt: string;
  readonly status: ShellAuditStatus;
  readonly isError: boolean;
  readonly exitCode?: number;
  readonly killReason?: string;
  /** The background task id, when the command was left running as one (or ran as a task). */
  readonly taskId?: string;
  /** Bytes of output (both streams when the tool counted them, else the result shown), and its redacted tail. */
  readonly outputBytes: number;
  readonly outputTail: string;
  readonly outputTruncated: boolean;
  /** The card as it read once the command ended, when it was not settled yet at start. */
  readonly approval?: ShellAuditApproval;
}

/** One command, as listed. `end` is absent when none was recorded (still running, or the process ended first). */
export interface ShellAuditRecord extends ShellAuditStart {
  readonly end?: ShellAuditEnd;
}

export interface ShellAuditStore {
  load(): { lines: string[]; problem?: string };
  append(line: string): void;
}

/** The journal at `<config dir>/assistant/journal/shell-audit.jsonl` (`dir` is the `keryxConfigDir` seam). */
export function fileShellAuditStore(dir?: string): ShellAuditStore {
  const file = assistantShellAuditJournalPath(dir);
  return {
    load: () => {
      const read = readTurnFile(file);
      if (read.ok) return { lines: read.text.split("\n") };
      return isDefiniteAbsence(read.reason) ? { lines: [] } : { lines: [], problem: `the shell audit journal could not be read (${read.reason})` };
    },
    append: (line) => {
      ensureAssistantDir(dir, JOURNAL_DIRNAME);
      appendOwnerOnlyLine(file, line);
    },
  };
}

/** An in-memory store, for tests. */
export function memoryShellAuditStore(lines: string[] = []): ShellAuditStore & { readonly lines: string[] } {
  return { lines, load: () => ({ lines: [...lines] }), append: (line) => { lines.push(line); } };
}

/** The command as stored: redacted, then clipped. */
export function auditCommand(command: string): { command: string; truncated: boolean } {
  const redacted = redactSensitiveLines(command);
  return redacted.length > SHELL_AUDIT_COMMAND_MAX_CHARS
    ? { command: `${redacted.slice(0, SHELL_AUDIT_COMMAND_MAX_CHARS)}…`, truncated: true }
    : { command: redacted, truncated: false };
}

/** The output as stored: its last `max` characters, redacted over a wider window first. */
export function auditOutputTail(output: string, max = SHELL_AUDIT_TAIL_MAX_CHARS): { tail: string; truncated: boolean } {
  const window = output.length > max * TAIL_WINDOW_FACTOR ? output.slice(-max * TAIL_WINDOW_FACTOR) : output;
  const redacted = redactSensitiveLines(window);
  const truncated = output.length > max || redacted.length > max;
  return { tail: redacted.length > max ? redacted.slice(-max) : redacted, truncated };
}

/**
 * The folder a command works in: a leading `cd <dir>` joined by `&&` or `;` moves it (resolved against `cwd`, `~`
 * expanded), else `cwd`. A best effort for the `--project` filter, never a security boundary.
 */
export function projectOfCommand(command: string, cwd: string, home: string = os.homedir()): string {
  const match = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))\s*(?:&&|;)/.exec(command);
  const target = match?.[1] ?? match?.[2] ?? match?.[3];
  if (target === undefined) return cwd;
  const expanded = target === "~" ? home : target.startsWith("~/") ? path.join(home, target.slice(2)) : target;
  return path.resolve(cwd, expanded);
}

export interface ShellAuditStartInput {
  readonly sessionId: string;
  readonly turnId?: string;
  readonly subagent?: ShellAuditSubagent;
  readonly command: string;
  readonly cwd: string;
  readonly mode: string;
  readonly approval: ShellAuditApproval;
}

export interface ShellAuditEndInput {
  readonly status: ShellAuditStatus;
  readonly isError: boolean;
  readonly output: string;
  readonly outputBytes?: number;
  readonly exitCode?: number;
  readonly killReason?: string;
  readonly taskId?: string;
  readonly approval?: ShellAuditApproval;
}

export interface ShellAuditJournalOptions {
  readonly store: ShellAuditStore;
  /** A write that failed; the command is not affected. */
  readonly onError: (message: string) => void;
  readonly now?: () => Date;
  readonly newId?: () => string;
  readonly pid?: number;
}

/** The writer one ACP connection holds. Never throws. */
export class ShellAuditJournal {
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly pid: number;

  constructor(private readonly options: ShellAuditJournalOptions) {
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? randomUUID;
    this.pid = options.pid ?? process.pid;
  }

  /** Writes the `start` line and returns its id (the id is returned even when the write failed). */
  start(input: ShellAuditStartInput): string {
    const id = this.newId();
    const { command, truncated } = auditCommand(input.command);
    const record: ShellAuditStart = {
      id,
      sessionId: input.sessionId,
      ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
      ...(input.subagent !== undefined ? { subagent: input.subagent } : {}),
      pid: this.pid,
      command,
      ...(truncated ? { commandTruncated: true } : {}),
      cwd: input.cwd,
      project: projectOfCommand(input.command, input.cwd),
      mode: input.mode,
      approval: input.approval,
      startedAt: this.now().toISOString(),
    };
    this.write({ v: JOURNAL_VERSION, type: "start", record });
    return id;
  }

  /** Writes the `end` line of `id`. */
  end(id: string, input: ShellAuditEndInput): void {
    const { tail, truncated } = auditOutputTail(input.output);
    const end: ShellAuditEnd = {
      endedAt: this.now().toISOString(),
      status: input.status,
      isError: input.isError,
      ...(input.exitCode !== undefined ? { exitCode: input.exitCode } : {}),
      ...(input.killReason !== undefined ? { killReason: input.killReason } : {}),
      ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
      outputBytes: input.outputBytes ?? Buffer.byteLength(input.output),
      outputTail: tail,
      outputTruncated: truncated,
      ...(input.approval !== undefined ? { approval: input.approval } : {}),
    };
    this.write({ v: JOURNAL_VERSION, type: "end", id, end });
  }

  private write(line: object): void {
    try {
      this.options.store.append(JSON.stringify(line));
    } catch (error) {
      this.options.onError(`shell audit: the journal write failed (${error instanceof Error ? error.message : String(error)}); the command was not affected`);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSubagent(value: unknown): value is ShellAuditSubagent {
  return isRecord(value) && typeof value["id"] === "string" && typeof value["label"] === "string" && typeof value["mode"] === "string";
}

function isStartRecord(value: unknown): value is ShellAuditStart {
  return isRecord(value) && typeof value["id"] === "string" && typeof value["sessionId"] === "string" && typeof value["command"] === "string" &&
    typeof value["cwd"] === "string" && typeof value["project"] === "string" && typeof value["mode"] === "string" &&
    typeof value["startedAt"] === "string" && isRecord(value["approval"]) && (value["approval"]["via"] === "mode" || value["approval"]["via"] === "card") &&
    (value["subagent"] === undefined || isSubagent(value["subagent"]));
}

function isEnd(value: unknown): value is ShellAuditEnd {
  return isRecord(value) && typeof value["endedAt"] === "string" && typeof value["status"] === "string" && typeof value["isError"] === "boolean" &&
    typeof value["outputBytes"] === "number" && typeof value["outputTail"] === "string";
}

/** Every record in the journal, in the order they started; lines it could not use are counted as problems. */
export function readShellAudit(store: ShellAuditStore): { records: ShellAuditRecord[]; problems: string[] } {
  const loaded = store.load();
  const problems: string[] = loaded.problem === undefined ? [] : [loaded.problem];
  const records = new Map<string, ShellAuditRecord>();
  let skipped = 0;
  for (const line of loaded.lines) {
    if (line.trim().length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      skipped += 1;
      continue;
    }
    if (!isRecord(parsed) || parsed["v"] !== JOURNAL_VERSION) {
      skipped += 1;
      continue;
    }
    if (parsed["type"] === "start" && isStartRecord(parsed["record"])) {
      if (!records.has(parsed["record"].id)) records.set(parsed["record"].id, parsed["record"]);
      continue;
    }
    if (parsed["type"] === "end" && typeof parsed["id"] === "string" && isEnd(parsed["end"])) {
      const record = records.get(parsed["id"]);
      // The first end wins; an end for an unknown start (its start line was torn) is skipped.
      if (record === undefined) skipped += 1;
      else if (record.end === undefined) records.set(record.id, { ...record, end: parsed["end"] });
      continue;
    }
    skipped += 1;
  }
  if (skipped > 0) problems.push(`${skipped} line(s) of the shell audit journal could not be read and were skipped`);
  return { records: [...records.values()], problems };
}

export interface ShellAuditFilter {
  /** Only commands started at or after this time. */
  readonly since?: Date;
  /** A folder (the record's project or cwd is it or inside it), or a bare name (the project folder's name). */
  readonly project?: string;
  /** Who ran it: `chat` (the chat itself), `subagent` (any subagent), else one subagent's label or worker id. */
  readonly from?: string;
  readonly limit?: number;
}

/** Whether `record` was run by `from` ({@link ShellAuditFilter.from}). */
function ranBy(record: ShellAuditRecord, from: string): boolean {
  if (from === "chat") return record.subagent === undefined;
  if (from === "subagent") return record.subagent !== undefined;
  return record.subagent !== undefined && (record.subagent.label === from || record.subagent.id === from);
}

/** True for `--project` values that name a folder rather than a project's bare name. */
function isPathLike(value: string): boolean {
  return value.includes("/") || value.includes(path.sep) || value === "." || value === ".." || value.startsWith("~");
}

function within(candidate: string, folder: string): boolean {
  return candidate === folder || candidate.startsWith(folder.endsWith(path.sep) ? folder : `${folder}${path.sep}`);
}

/** The records `filter` keeps, newest first. A relative `project` folder is resolved against `cwd`. */
export function listShellAudit(records: readonly ShellAuditRecord[], filter: ShellAuditFilter = {}, cwd: string = process.cwd(), home: string = os.homedir()): ShellAuditRecord[] {
  const since = filter.since?.getTime();
  const project = filter.project;
  const folder = project !== undefined && isPathLike(project)
    ? path.resolve(cwd, project === "~" ? home : project.startsWith("~/") ? path.join(home, project.slice(2)) : project)
    : undefined;
  const kept = records.filter((record) => {
    if (since !== undefined && !(Date.parse(record.startedAt) >= since)) return false;
    if (filter.from !== undefined && !ranBy(record, filter.from)) return false;
    if (project === undefined) return true;
    if (folder !== undefined) return within(record.project, folder) || within(record.cwd, folder);
    return path.basename(record.project) === project;
  });
  kept.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  return filter.limit === undefined ? kept : kept.slice(0, filter.limit);
}

const DURATION_UNITS_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** `--since`: an ISO date or time, or a duration back from `now` (`30m`, `24h`, `7d`, `2w`). Undefined when unreadable. */
export function parseSince(value: string, now: Date = new Date()): Date | undefined {
  const duration = /^(\d+)([mhdw])$/.exec(value.trim());
  if (duration !== null) {
    const amount = Number(duration[1]);
    const unit = DURATION_UNITS_MS[duration[2] as string] as number;
    return new Date(now.getTime() - amount * unit);
  }
  if (!/^\d{4}-\d{2}-\d{2}/.test(value.trim())) return undefined;
  const parsed = Date.parse(value.trim());
  return Number.isNaN(parsed) ? undefined : new Date(parsed);
}

/** The approval the record ended with: the card as read at the end wins over the card as read at the start. */
export function finalApproval(record: ShellAuditRecord): ShellAuditApproval {
  return record.end?.approval ?? record.approval;
}

function resultWords(end: ShellAuditEnd | undefined): string {
  if (end === undefined) return "no end recorded";
  switch (end.status) {
    case "exited": return `exit ${end.exitCode ?? "?"}`;
    case "killed": return end.killReason === undefined ? "killed" : `killed (${end.killReason})`;
    case "timed-out": return "timed out";
    case "aborted": return "aborted";
    case "running": return end.taskId === undefined ? "left running" : `left running as task ${end.taskId}`;
    case "not-started": return "not started";
    case "refused": return "refused";
    default: return "exit unknown";
  }
}

function approvalWords(record: ShellAuditRecord): string {
  const approval = finalApproval(record);
  if (approval.via === "mode") return `auto (${record.mode})`;
  const decided = approval.decision === "deny" ? "denied" : approval.decision === "allow" ? "allowed" : record.end?.status === "refused" ? "not allowed" : "allowed";
  const place = approval.where === undefined ? "" : ` in ${approval.where}`;
  const link = approval.recordId === undefined ? "" : ` [request ${approval.recordId}]`;
  return `card: ${decided}${place}${link} (${record.mode})`;
}

function bytesWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function subagentWords(subagent: ShellAuditSubagent, turnId: string | undefined): string {
  const call = subagent.spawnToolCallId === undefined ? "" : ` from spawn_subagent call ${subagent.spawnToolCallId}`;
  const turn = turnId === undefined ? "" : ` in turn ${turnId}`;
  return `subagent ${subagent.label} (${subagent.id}, ${subagent.mode})${call}${turn}`;
}

/** The text `keryx assistant audit` prints. */
export function renderShellAuditText(records: readonly ShellAuditRecord[], problems: readonly string[] = []): string {
  const lines: string[] = [];
  if (records.length === 0) lines.push("No shell commands of the assistant chat are recorded.");
  for (const record of records) {
    const end = record.end;
    const took = end === undefined ? "" : ` · ${Math.max(0, Date.parse(end.endedAt) - Date.parse(record.startedAt))} ms`;
    const output = end === undefined || end.status === "refused" ? "" : ` · ${bytesWords(end.outputBytes)} output`;
    lines.push(`${record.startedAt}  ${resultWords(end)}  ${approvalWords(record)}${took}${output}`);
    lines.push(`  in ${record.project}${record.project === record.cwd ? "" : ` (cwd ${record.cwd})`}`);
    if (record.subagent !== undefined) lines.push(`  by ${subagentWords(record.subagent, record.turnId)}`);
    lines.push(`  $ ${record.command.replace(/\n/g, "\n    ")}`);
  }
  for (const problem of problems) lines.push(`note: ${problem}`);
  return `${lines.join("\n")}\n`;
}
