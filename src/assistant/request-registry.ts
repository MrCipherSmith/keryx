// The request registry (assistant v2, P2; docs/decisions/assistant-v2/ADR-0001-request-registry.md).
//
// One record per question or approval that reaches the owner, one state machine, one append-only journal.
// A record goes `open → answered | withdrawn | expired` exactly once; the transition is recorded with who settled it,
// where and when, written to the journal before it is announced, and announced once to every subscriber. Settling a
// record that is no longer open changes nothing and returns a refusal that names the state and where it was settled
// (AV-2.4). `load` replays the journal, so open records survive a restart of the process that keeps the registry
// (AV-2.5); the first `settle` line for an id wins, the way the first writer does when two processes race.
//
// The store is a seam: `fileRequestStore` is the real one (`<config dir>/assistant/journal/requests.jsonl`), tests
// pass an in-memory pair. Nothing here knows ACP, Desktop or Telegram; adapters do (src/requests/acp-ask-user.ts).

import { randomUUID } from "node:crypto";
import { appendOwnerOnlyLine, isDefiniteAbsence, readTurnFile } from "../lib/config-dir";
import { assistantRequestsJournalPath, ensureAssistantDir, JOURNAL_DIRNAME } from "./paths";
import { redactSensitiveText } from "../security/service";

export type RequestState = "open" | "answered" | "withdrawn" | "expired";
export type SettledState = Exclude<RequestState, "open">;
export type RequestKind = "question" | "permission";
export type RequestSourceKind = "assistant-chat" | "project-session" | "relay" | "telegram-escalation";

export interface RequestSource {
  readonly kind: RequestSourceKind;
  readonly sessionId: string;
  readonly project?: string;
  /** The id the source raised the request with on its own wire (an ACP client request id), when it has one. */
  readonly clientRequestId?: string;
}

export interface RequestQuestion {
  readonly text: string;
  readonly options: readonly { readonly id: string; readonly label: string }[];
}

/** What a permission answer decided: the kind of the option picked (`allow_*` or `reject_*`). Questions carry none. */
export type RequestDecision = "allow" | "deny";

/** One step of a record's life: who moved it, where, when, and why. The first step is always `open`. */
export interface RequestHistoryEntry {
  readonly to: RequestState;
  readonly by: string;
  readonly where: string;
  readonly at: string;
  readonly reason?: string;
  /** An `answered` permission: whether the answer allowed the call or denied it (slice 5). */
  readonly decision?: RequestDecision;
}

export interface RequestRecord {
  readonly id: string;
  readonly source: RequestSource;
  readonly kind: RequestKind;
  readonly question?: RequestQuestion;
  readonly permission?: { readonly title: string };
  /** `<pid>/<instance>` of the process that opened it. */
  readonly owner: string;
  readonly state: RequestState;
  readonly history: readonly RequestHistoryEntry[];
}

export interface OpenRequestInput {
  readonly id?: string;
  readonly source: RequestSource;
  readonly kind: RequestKind;
  readonly question?: RequestQuestion;
  readonly permission?: { readonly title: string };
  readonly by?: string;
  readonly where?: string;
}

export interface SettleActor {
  readonly by: string;
  readonly where: string;
  readonly reason?: string;
  /** An answered permission's decision; recorded on `answered` only. */
  readonly decision?: RequestDecision;
}

export type SettleResult =
  | { readonly ok: true; readonly record: RequestRecord }
  | {
      readonly ok: false;
      readonly code: "unknown" | "not-open";
      /** The record as it stands, when there is one. */
      readonly record?: RequestRecord;
      /** True when the refused call repeats the recorded transition (same state, same place): a no-op for the caller. */
      readonly duplicate: boolean;
      /** For the person whose answer was refused: names the state and where and when it was settled. */
      readonly message: string;
    };

export type RequestEvent =
  | { readonly type: "opened"; readonly record: RequestRecord }
  | { readonly type: "settled"; readonly record: RequestRecord };

export type RequestListener = (event: RequestEvent) => void;

/** Where the journal lives. `load` returns its lines, or why it could not be read; `append` writes one line. */
export interface RequestStore {
  load(): { readonly lines: readonly string[]; readonly problem?: string };
  append(line: string): void;
}

export interface RequestRegistryOptions {
  readonly now?: () => Date;
  /** This process's identity in `owner`. `<pid>/<random>` by default. */
  readonly owner?: string;
  /** A journal write failed: the transition still stands in memory (ADR-0001, open question 4). */
  readonly onJournalError?: (message: string) => void;
}

const QUESTION_MAX = 2_000;
const LABEL_MAX = 200;
const REASON_MAX = 500;
const FIELD_MAX = 200;
const JOURNAL_VERSION = 1;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function clean(text: string, max: number): string {
  return clip(redactSensitiveText(text), max);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isState = (value: unknown): value is RequestState => value === "open" || value === "answered" || value === "withdrawn" || value === "expired";
const isString = (value: unknown): value is string => typeof value === "string" && value.length > 0;

function cloneRecord(record: RequestRecord): RequestRecord {
  return structuredClone(record) as RequestRecord;
}

function entryOf(value: unknown): RequestHistoryEntry | undefined {
  if (!isRecord(value) || !isState(value["to"]) || !isString(value["by"]) || !isString(value["where"]) || !isString(value["at"])) return undefined;
  const reason = value["reason"];
  const decision = value["decision"];
  return {
    to: value["to"],
    by: value["by"],
    where: value["where"],
    at: value["at"],
    ...(typeof reason === "string" ? { reason } : {}),
    ...(decision === "allow" || decision === "deny" ? { decision } : {}),
  };
}

function sourceOf(value: unknown): RequestSource | undefined {
  if (!isRecord(value) || !isString(value["sessionId"])) return undefined;
  const kind = value["kind"];
  if (kind !== "assistant-chat" && kind !== "project-session" && kind !== "relay" && kind !== "telegram-escalation") return undefined;
  return {
    kind,
    sessionId: value["sessionId"],
    ...(isString(value["project"]) ? { project: value["project"] } : {}),
    ...(isString(value["clientRequestId"]) ? { clientRequestId: value["clientRequestId"] } : {}),
  };
}

function questionOf(value: unknown): RequestQuestion | undefined {
  if (!isRecord(value) || typeof value["text"] !== "string" || !Array.isArray(value["options"])) return undefined;
  const options = value["options"].filter((option): option is { id: string; label: string } => isRecord(option) && typeof option["id"] === "string" && typeof option["label"] === "string");
  return { text: value["text"], options: options.map(({ id, label }) => ({ id, label })) };
}

/** The sentence a refused late answer gets: the state, where and when it was settled, and that nothing was delivered. */
export function refusalMessage(record: RequestRecord): string {
  const subject = record.question !== undefined ? `The question "${clip(record.question.text.replace(/\s+/g, " ").trim(), 120)}"` : record.permission !== undefined ? `The request "${clip(record.permission.title, 120)}"` : "The request";
  const settled = record.history.at(-1);
  if (record.state === "open" || settled === undefined) return `${subject} is still open.`;
  const reason = settled.reason !== undefined ? ` (${settled.reason})` : "";
  return `${subject} is no longer open: it was ${record.state} in ${settled.where} by ${settled.by} at ${settled.at}${reason}. The late answer was not delivered.`;
}

export class RequestRegistry {
  private readonly records = new Map<string, RequestRecord>();
  private readonly listeners = new Set<RequestListener>();
  private readonly now: () => Date;
  readonly owner: string;

  private constructor(private readonly store: RequestStore, private readonly options: RequestRegistryOptions) {
    this.now = options.now ?? (() => new Date());
    this.owner = options.owner ?? `${process.pid}/${randomUUID()}`;
  }

  /**
   * A registry with the store's journal replayed. Lines that cannot be read are skipped and reported in `problems`;
   * a second `open` of an id and a `settle` of a record already settled are ignored, so the first line wins.
   */
  static load(store: RequestStore, options: RequestRegistryOptions = {}): { registry: RequestRegistry; problems: string[] } {
    const registry = new RequestRegistry(store, options);
    const problems: string[] = [];
    const read = store.load();
    if (read.problem !== undefined) problems.push(read.problem);
    read.lines.forEach((line, index) => {
      if (line.trim() === "") return;
      const problem = registry.replay(line);
      if (problem !== undefined) problems.push(`line ${index + 1}: ${problem}`);
    });
    return { registry, problems };
  }

  /** Opens a record, or returns the one already open under `input.id` (no second journal line, no second event). */
  open(input: OpenRequestInput): RequestRecord {
    const id = input.id ?? randomUUID();
    const existing = this.records.get(id);
    if (existing !== undefined) return cloneRecord(existing);
    const entry: RequestHistoryEntry = { to: "open", by: clip(input.by ?? input.source.kind, FIELD_MAX), where: clip(input.where ?? "keryx", FIELD_MAX), at: this.now().toISOString() };
    const record: RequestRecord = {
      id,
      source: { ...input.source },
      kind: input.kind,
      ...(input.question !== undefined ? { question: { text: clean(input.question.text, QUESTION_MAX), options: input.question.options.map((option) => ({ id: clip(option.id, LABEL_MAX), label: clean(option.label, LABEL_MAX) })) } } : {}),
      ...(input.permission !== undefined ? { permission: { title: clean(input.permission.title, QUESTION_MAX) } } : {}),
      owner: this.owner,
      state: "open",
      history: [entry],
    };
    const stored = { id: record.id, source: record.source, kind: record.kind, question: record.question, permission: record.permission, owner: record.owner };
    this.write({ v: JOURNAL_VERSION, type: "open", record: stored, entry });
    this.records.set(id, record);
    this.emit({ type: "opened", record });
    return cloneRecord(record);
  }

  /** The one transition out of `open`. Refused, with the reason, for an unknown id or a record already settled. */
  settle(id: string, to: SettledState, actor: SettleActor): SettleResult {
    const record = this.records.get(id);
    if (record === undefined) return { ok: false, code: "unknown", duplicate: false, message: "That request is not known here; the answer was not delivered." };
    if (record.state !== "open") {
      const last = record.history.at(-1);
      return { ok: false, code: "not-open", record: cloneRecord(record), duplicate: last?.to === to && last.where === actor.where, message: refusalMessage(record) };
    }
    const entry: RequestHistoryEntry = {
      to,
      by: clip(actor.by, FIELD_MAX),
      where: clip(actor.where, FIELD_MAX),
      at: this.now().toISOString(),
      ...(actor.reason !== undefined ? { reason: clean(actor.reason, REASON_MAX) } : {}),
      ...(to === "answered" && actor.decision !== undefined ? { decision: actor.decision } : {}),
    };
    this.write({ v: JOURNAL_VERSION, type: "settle", id, entry });
    const settled: RequestRecord = { ...record, state: to, history: [...record.history, entry] };
    this.records.set(id, settled);
    this.emit({ type: "settled", record: settled });
    return { ok: true, record: cloneRecord(settled) };
  }

  get(id: string): RequestRecord | undefined {
    const record = this.records.get(id);
    return record === undefined ? undefined : cloneRecord(record);
  }

  /** Every record, oldest first; only those in `state` when given. A reconnecting surface catches up from this. */
  list(filter: { readonly state?: RequestState } = {}): RequestRecord[] {
    return [...this.records.values()].filter((record) => filter.state === undefined || record.state === filter.state).map(cloneRecord);
  }

  /**
   * Expires every open record of `kinds` whose owner `isLive` says is gone: its source can no longer take an answer.
   * Returns the records it expired.
   */
  expireOrphans(kinds: readonly RequestSourceKind[], isLive: (owner: string) => boolean): RequestRecord[] {
    const expired: RequestRecord[] = [];
    for (const record of [...this.records.values()]) {
      if (record.state !== "open" || !kinds.includes(record.source.kind) || record.owner === this.owner || isLive(record.owner)) continue;
      const result = this.settle(record.id, "expired", { by: "keryx", where: "restart", reason: "the process that asked it has ended" });
      if (result.ok) expired.push(result.record);
    }
    return expired;
  }

  /** Hears every `opened` and `settled` event from now on; returns the unsubscribe. A throwing listener is isolated. */
  subscribe(listener: RequestListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: RequestEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener({ type: event.type, record: cloneRecord(event.record) });
      } catch {
        // One surface failing must not stop the others from hearing the transition.
      }
    }
  }

  private write(line: unknown): void {
    try {
      this.store.append(JSON.stringify(line));
    } catch (error) {
      this.options.onJournalError?.(`request journal write failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Applies one journal line to memory, without writing or announcing it. Returns why it was skipped, if it was. */
  private replay(line: string): string | undefined {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return "not JSON";
    }
    if (!isRecord(parsed) || parsed["v"] !== JOURNAL_VERSION) return "unknown version";
    if (parsed["type"] === "open") {
      const value = parsed["record"];
      const entry = entryOf(parsed["entry"]);
      if (!isRecord(value) || !isString(value["id"]) || !isString(value["owner"]) || entry === undefined || entry.to !== "open") return "malformed open";
      const source = sourceOf(value["source"]);
      const kind = value["kind"];
      if (source === undefined || (kind !== "question" && kind !== "permission")) return "malformed open";
      if (this.records.has(value["id"])) return undefined;
      const question = questionOf(value["question"]);
      const permission = isRecord(value["permission"]) && typeof value["permission"]["title"] === "string" ? { title: value["permission"]["title"] } : undefined;
      this.records.set(value["id"], {
        id: value["id"],
        source,
        kind,
        ...(question !== undefined ? { question } : {}),
        ...(permission !== undefined ? { permission } : {}),
        owner: value["owner"],
        state: "open",
        history: [entry],
      });
      return undefined;
    }
    if (parsed["type"] === "settle") {
      const id = parsed["id"];
      const entry = entryOf(parsed["entry"]);
      if (!isString(id) || entry === undefined || entry.to === "open") return "malformed settle";
      const record = this.records.get(id);
      if (record === undefined) return "settle of an unknown request";
      if (record.state !== "open") return undefined;
      this.records.set(id, { ...record, state: entry.to, history: [...record.history, entry] });
      return undefined;
    }
    return "unknown line type";
  }
}

/** The journal at `<config dir>/assistant/journal/requests.jsonl` (`dir` is the `keryxConfigDir` seam). */
export function fileRequestStore(dir?: string): RequestStore {
  const file = assistantRequestsJournalPath(dir);
  return {
    load: () => {
      const read = readTurnFile(file);
      if (read.ok) return { lines: read.text.split("\n") };
      return isDefiniteAbsence(read.reason) ? { lines: [] } : { lines: [], problem: `the request journal could not be read (${read.reason})` };
    },
    append: (line) => {
      ensureAssistantDir(dir, JOURNAL_DIRNAME);
      appendOwnerOnlyLine(file, line);
    },
  };
}

/** An in-memory store, for tests and for a process that must not write. */
export function memoryRequestStore(lines: string[] = []): RequestStore & { readonly lines: string[] } {
  return { lines, load: () => ({ lines: [...lines] }), append: (line) => { lines.push(line); } };
}
