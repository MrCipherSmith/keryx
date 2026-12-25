// The request registry (assistant v2, P2; docs/decisions/assistant-v2/ADR-0001-request-registry.md).
//
// One record per question or approval that reaches the owner, one state machine, one append-only journal.
// A record goes `open → answered | withdrawn | expired` exactly once; the transition is recorded with who settled it,
// where and when, written to the journal before it is announced, and announced once to every subscriber. Settling a
// record that is no longer open changes nothing and returns a refusal that names the state and where it was settled
// (AV-2.4). `load` replays the journal, so open records survive a restart of the process that keeps the registry
// (AV-2.5); the first `settle` line for an id wins, the way the first writer does when two processes race.
//
// Several processes share the journal (the daemon, each Desktop connection, the assistant service). `follow` tails it:
// a line another process appends reaches this registry as the same `opened` / `settled` event its own writes give,
// without polling the broker (AV-2.3). `settle` reads the journal's new lines first, so a copy that went stale in
// memory cannot settle a record another process has already settled: it refuses with that record's state instead.
//
// The store is a seam: `fileRequestStore` is the real one (`<config dir>/assistant/journal/requests.jsonl`), tests
// pass an in-memory pair. Nothing here knows ACP, Desktop or Telegram; adapters do (src/requests/acp-ask-user.ts).

import { randomUUID } from "node:crypto";
import { watch as watchDirectory } from "node:fs";
import path from "node:path";
import { appendOwnerOnlyLine, isDefiniteAbsence, readTurnFileFrom } from "../lib/config-dir";
import { assistantRequestsJournalPath, ensureAssistantDir, JOURNAL_DIRNAME } from "./paths";
import { redactSensitiveLines } from "../security/service";

export type RequestState = "open" | "answered" | "withdrawn" | "expired";
export type SettledState = Exclude<RequestState, "open">;
export type RequestKind = "question" | "permission";
export type RequestSourceKind = "assistant-chat" | "project-session" | "relay" | "telegram-escalation" | "spend-limit";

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
      /** `unreadable`: the journal could not be read, so whether another process settled the record is unknown. */
      readonly code: "unknown" | "not-open" | "unreadable";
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

/** What a store read: whole lines, and where the next read starts (`cursor`, for `readSince`). */
export interface RequestStoreRead {
  readonly lines: readonly string[];
  readonly problem?: string;
  /** Where the lines read end; a store that cannot be tailed leaves it out. */
  readonly cursor?: number;
}

/**
 * Where the journal lives. `load` returns its lines, or why it could not be read; `append` writes one line. A store
 * other processes also write may be tailed: `readSince` returns the whole lines after `cursor` (from the start again,
 * with `reset`, when the journal was replaced by a shorter one), `watch` calls back when it may have grown.
 */
export interface RequestStore {
  /** Where the journal is, for a message that must name it (a journal that cannot be read refuses every answer). */
  readonly path?: string;
  load(): RequestStoreRead;
  append(line: string): void;
  readSince?(cursor: number): RequestStoreRead & { readonly cursor: number; readonly reset?: boolean };
  /** `onProblem` hears why the store cannot watch for changes (it then falls back to checking now and then). */
  watch?(onChange: () => void, onProblem?: (message: string) => void): () => void;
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
  return clip(redactSensitiveLines(text), max);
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
  if (kind !== "assistant-chat" && kind !== "project-session" && kind !== "relay" && kind !== "telegram-escalation" && kind !== "spend-limit") return undefined;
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
  /** Where the next read of the journal starts; undefined for a store that cannot be tailed. */
  private cursor: number | undefined;
  /** Per settled record, the nonce of the settle line that won it (the first one in the journal). */
  private readonly settledBy = new Map<string, string | undefined>();
  /** The last read problem reported, so a journal that stays unreadable is reported once, not every second. */
  private lastReadProblem: string | undefined;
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
    registry.cursor = read.cursor;
    read.lines.forEach((line, index) => {
      if (line.trim() === "") return;
      const { problem } = registry.replay(line);
      if (problem !== undefined) problems.push(`line ${index + 1}: ${problem}`);
    });
    return { registry, problems };
  }

  /**
   * Reads the lines other processes appended since the last read and announces what they changed: a record this
   * registry did not hold is `opened`, an open one they settled is `settled`. This process's own lines change nothing
   * (already applied). Returns how many records changed. A store that cannot be tailed changes nothing.
   */
  refresh(): number {
    return this.readNew().changed;
  }

  /** `refresh`, and whether the journal could be read (`ok` is false when it exists and could not be). */
  private readNew(): { readonly ok: boolean; readonly changed: number } {
    const { store } = this;
    if (store.readSince === undefined || this.cursor === undefined) return { ok: true, changed: 0 };
    let read: ReturnType<NonNullable<RequestStore["readSince"]>>;
    try {
      read = store.readSince(this.cursor);
    } catch (error) {
      this.reportRead(`request journal read failed: ${error instanceof Error ? error.message : String(error)}`);
      return { ok: false, changed: 0 };
    }
    this.reportRead(read.problem);
    this.cursor = read.cursor;
    let changed = 0;
    for (const line of read.lines) {
      if (line.trim() === "") continue;
      const { problem, event } = this.replay(line);
      if (problem !== undefined && !read.reset) this.options.onJournalError?.(`request journal: ${problem}`);
      if (event === undefined) continue;
      changed += 1;
      this.emit(event);
    }
    return { ok: read.problem === undefined, changed };
  }

  private reportRead(problem: string | undefined): void {
    if (problem !== undefined && problem !== this.lastReadProblem) this.options.onJournalError?.(problem);
    this.lastReadProblem = problem;
  }

  /**
   * Tails the journal from now on: each time the store says it may have grown, `refresh` reads the new lines and the
   * subscribers hear what another process did. Returns the stop. A store that cannot be watched follows nothing.
   */
  follow(): () => void {
    const { store } = this;
    if (store.watch === undefined || store.readSince === undefined) return () => undefined;
    this.refresh();
    return store.watch(
      () => {
        this.refresh();
      },
      (message) => this.options.onJournalError?.(message),
    );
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
    // In memory before the write: a follower of this same store that reads the line back finds it already applied.
    this.records.set(id, record);
    this.write({ v: JOURNAL_VERSION, type: "open", record: stored, entry });
    this.emit({ type: "opened", record });
    return cloneRecord(record);
  }

  /**
   * The one transition out of `open`. Refused, with the reason, for an unknown id or a record already settled.
   *
   * Across processes it is first-line-wins: the journal is read, the settle line appended, and the journal read again;
   * the transition stands only if this line is the first settle of the record there. A process that lost the race is
   * refused with the winner's state and place, exactly as if it had read the winner's line before writing.
   *
   * A journal that cannot be read refuses an `answered` (whether another process settled the record is then unknown,
   * so nothing is granted); `withdrawn` and `expired` grant nothing, so they are written and applied here anyway.
   */
  settle(id: string, to: SettledState, actor: SettleActor): SettleResult {
    // Fresh, not from memory: a transition another process wrote since the last read must refuse this one.
    const readable = this.readNew().ok;
    if (!readable && to === "answered") return this.unreadable();
    const record = this.records.get(id);
    if (record === undefined) return { ok: false, code: "unknown", duplicate: false, message: "That request is not known here; the answer was not delivered." };
    if (record.state !== "open") return this.refusal(record, to, actor);
    const entry: RequestHistoryEntry = {
      to,
      by: clip(actor.by, FIELD_MAX),
      where: clip(actor.where, FIELD_MAX),
      at: this.now().toISOString(),
      ...(actor.reason !== undefined ? { reason: clean(actor.reason, REASON_MAX) } : {}),
      ...(to === "answered" && actor.decision !== undefined ? { decision: actor.decision } : {}),
    };
    const nonce = randomUUID();
    const line = { v: JOURNAL_VERSION, type: "settle", id, entry, n: nonce };
    const tailable = readable && this.store.readSince !== undefined && this.cursor !== undefined;
    if (!tailable) {
      // No journal to arbitrate (a store that cannot be tailed, or a close the journal cannot confirm): memory decides.
      this.write(line);
      return this.applySettle(record, to, entry, nonce);
    }
    // Written first, applied when read back: the journal decides which of two concurrent settles stands. A line that
    // ran into a crashed writer's unfinished last line is unreadable; it is written once more, on a line of its own.
    for (const prefix of ["", "\n"]) {
      if (!this.write(line, prefix)) return this.applySettle(record, to, entry, nonce);
      if (!this.readNew().ok) return to === "answered" ? this.unreadable() : this.applySettle(record, to, entry, nonce);
      const now = this.records.get(id) ?? record;
      if (now.state !== "open") return this.settledBy.get(id) === nonce ? { ok: true, record: cloneRecord(now) } : this.refusal(now, to, actor);
    }
    // Read back twice and still not there: the journal no longer arbitrates this record, so memory decides.
    return this.applySettle(record, to, entry, nonce);
  }

  private applySettle(record: RequestRecord, to: SettledState, entry: RequestHistoryEntry, nonce: string): SettleResult {
    const settled: RequestRecord = { ...record, state: to, history: [...record.history, entry] };
    this.records.set(record.id, settled);
    this.settledBy.set(record.id, nonce);
    this.emit({ type: "settled", record: settled });
    return { ok: true, record: cloneRecord(settled) };
  }

  private unreadable(): SettleResult {
    const where = this.store.path !== undefined ? ` (${this.store.path})` : "";
    return {
      ok: false,
      code: "unreadable",
      duplicate: false,
      message: `The request journal${where} could not be read, so the answer was not recorded and was not delivered. Every answer is refused until it can be read again.`,
    };
  }

  private refusal(record: RequestRecord, to: SettledState, actor: SettleActor): SettleResult {
    const last = record.history.at(-1);
    return { ok: false, code: "not-open", record: cloneRecord(record), duplicate: last?.to === to && last.where === actor.where, message: refusalMessage(record) };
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

  /** Appends one line; false (reported) when the write failed. */
  private write(line: unknown, prefix = ""): boolean {
    try {
      this.store.append(prefix + JSON.stringify(line));
      return true;
    } catch (error) {
      this.options.onJournalError?.(`request journal write failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /**
   * Applies one journal line to memory, without writing or announcing it. Returns why it was skipped, if it was, and
   * the event the change would give, when it changed a record (a line already applied changes nothing).
   */
  private replay(line: string): { readonly problem?: string; readonly event?: RequestEvent } {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { problem: "not JSON" };
    }
    if (!isRecord(parsed) || parsed["v"] !== JOURNAL_VERSION) return { problem: "unknown version" };
    if (parsed["type"] === "open") {
      const value = parsed["record"];
      const entry = entryOf(parsed["entry"]);
      if (!isRecord(value) || !isString(value["id"]) || !isString(value["owner"]) || entry === undefined || entry.to !== "open") return { problem: "malformed open" };
      const source = sourceOf(value["source"]);
      const kind = value["kind"];
      if (source === undefined || (kind !== "question" && kind !== "permission")) return { problem: "malformed open" };
      if (this.records.has(value["id"])) return {};
      const question = questionOf(value["question"]);
      const permission = isRecord(value["permission"]) && typeof value["permission"]["title"] === "string" ? { title: value["permission"]["title"] } : undefined;
      const record: RequestRecord = {
        id: value["id"],
        source,
        kind,
        ...(question !== undefined ? { question } : {}),
        ...(permission !== undefined ? { permission } : {}),
        owner: value["owner"],
        state: "open",
        history: [entry],
      };
      this.records.set(record.id, record);
      return { event: { type: "opened", record } };
    }
    if (parsed["type"] === "settle") {
      const id = parsed["id"];
      const entry = entryOf(parsed["entry"]);
      if (!isString(id) || entry === undefined || entry.to === "open") return { problem: "malformed settle" };
      const record = this.records.get(id);
      if (record === undefined) return { problem: "settle of an unknown request" };
      if (record.state !== "open") return {};
      const settled: RequestRecord = { ...record, state: entry.to, history: [...record.history, entry] };
      this.records.set(id, settled);
      this.settledBy.set(id, typeof parsed["n"] === "string" ? parsed["n"] : undefined);
      return { event: { type: "settled", record: settled } };
    }
    return { problem: "unknown line type" };
  }
}

/** The journal at `<config dir>/assistant/journal/requests.jsonl` (`dir` is the `keryxConfigDir` seam). */
export function fileRequestStore(dir?: string): RequestStore {
  const file = assistantRequestsJournalPath(dir);
  const readSince = (cursor: number): RequestStoreRead & { readonly cursor: number; readonly reset?: boolean } => {
    const read = readTurnFileFrom(file, cursor);
    if (!read.ok) {
      // No journal yet, or it went away: nothing new; the next line written starts it again from the top.
      if (isDefiniteAbsence(read.reason)) return { lines: [], cursor: 0, ...(cursor > 0 ? { reset: true } : {}) };
      return { lines: [], cursor, problem: `the request journal could not be read (${read.reason})` };
    }
    return { lines: read.text === "" ? [] : read.text.split("\n"), cursor: read.end, ...(read.reset ? { reset: true } : {}) };
  };
  return {
    path: file,
    load: () => {
      const read = readTurnFileFrom(file, 0);
      if (read.ok) return { lines: read.text === "" ? [] : read.text.split("\n"), cursor: read.end };
      if (isDefiniteAbsence(read.reason)) return { lines: [], cursor: 0 };
      // Past the read bound the registry starts empty and follows from the end; otherwise it reads it again later.
      return { lines: [], cursor: read.reason === "too-large" ? (read.size ?? 0) : 0, problem: `the request journal could not be read (${read.reason})` };
    },
    append: (line) => {
      ensureAssistantDir(dir, JOURNAL_DIRNAME);
      appendOwnerOnlyLine(file, line);
    },
    readSince,
    watch: (onChange, onProblem) => {
      // The directory, not the file: the journal may not exist yet, and a watch on a file is lost when it is replaced.
      // Neither a folder that cannot be created (a read-only data folder) nor one without file events (some network
      // file systems) stops anything: the timer below is then the only follower.
      const name = path.basename(file);
      let watcher: ReturnType<typeof watchDirectory> | undefined;
      try {
        const folder = ensureAssistantDir(dir, JOURNAL_DIRNAME);
        watcher = watchDirectory(folder, { persistent: false }, (_event, changed) => {
          if (changed === null || changed === name) onChange();
        });
        watcher.on("error", () => undefined);
      } catch (error) {
        onProblem?.(`the request journal is checked every ${FOLLOW_CHECK_MS} ms instead of watched (${error instanceof Error ? error.message : String(error)})`);
      }
      // File events can be missed or coalesced; a cheap size check now and then bounds the lag either way (AV-2.3: 2 s).
      const timer = setInterval(onChange, FOLLOW_CHECK_MS);
      timer.unref?.();
      return () => {
        clearInterval(timer);
        watcher?.close();
      };
    },
  };
}

/** How often a followed journal is checked when no file event came: the upper bound of a follower's lag. */
export const FOLLOW_CHECK_MS = 1_000;

/** An in-memory store, for tests and for a process that must not write. */
export function memoryRequestStore(lines: string[] = []): RequestStore & { readonly lines: string[] } {
  const watchers = new Set<() => void>();
  return {
    lines,
    load: () => ({ lines: [...lines], cursor: lines.length }),
    append: (line) => {
      lines.push(line);
      for (const watcher of [...watchers]) watcher();
    },
    readSince: (cursor) => (cursor > lines.length ? { lines: [...lines], cursor: lines.length, reset: true } : { lines: lines.slice(cursor), cursor: lines.length }),
    watch: (onChange) => {
      watchers.add(onChange);
      return () => {
        watchers.delete(onChange);
      };
    },
  };
}
