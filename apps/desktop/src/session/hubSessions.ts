// The sessions stored on the Team Hub, as the window sees them: keryx's `_keryx/hub_sessions` list and
// `_keryx/hub_session_pull` restore. Mirrors `KERYX_ACP_EXTENSION_METHODS.hubSessions` / `.hubSessionPull` and the
// answer shapes of src/acp/hub-sessions.ts (the wire is the contract, so these are copies, not imports). The window
// talks to keryx only; it never calls the Hub itself. No React here.

import { errMessage } from "../lib/format";

/** The two requests, and the extensions keryx lists in `initialize._meta.keryx.extensions` when it serves them. */
export const HUB_SESSIONS = "_keryx/hub_sessions";
export const HUB_SESSION_PULL = "_keryx/hub_session_pull";

/** The list reads the Hub once; a restore downloads a whole history, checks it and writes a session. */
export const hubSessionsTimeouts = { listMs: 30_000, pullMs: 180_000 };

/** One stored session, as `_keryx/hub_sessions` lists it. */
export interface HubSessionRow {
  /** The Hub session id: what the restore takes. */
  id: string;
  title: string;
  ownerLabel: string;
  visibility: "private" | "project";
  /** The machine the session was written on. */
  machineLabel: string;
  /** The project path on that machine. */
  projectPath: string;
  syncedAt: string;
  git: { remote: string; branch: string; head: string; dirty: boolean };
  lineCount: number;
  /** Uploaded by the installation this keryx runs in. */
  fromThisInstallation: boolean;
  /** The local session it was uploaded from; only with `fromThisInstallation`. */
  localSessionId?: string;
}

/** Why keryx did not list or restore: `reason` is a short code, `message` one line for a person. */
export interface HubRefusal {
  reason: string;
  message: string;
}

/** The session was recorded in another repository than the project's; `current` is null for no known repository. */
export interface HubRepositoryQuestion {
  recorded: string;
  current: string | null;
}

export type HubSessionsAnswer = { sessions: HubSessionRow[] } | { unavailable: HubRefusal };
export type HubSessionPullAnswer = { sessionId: string } | { confirm: HubRepositoryQuestion } | { refused: HubRefusal };

/** What the group needs of one keryx connection. A new connection is a new object. */
export interface HubConnection {
  /** `initialize._meta.keryx.extensions` of this connection. */
  readonly extensions: readonly string[];
  request<T>(method: string, params?: unknown, timeoutMs?: number): Promise<T>;
}

export function supportsHubSessions(extensions: readonly string[]): boolean {
  return extensions.includes(HUB_SESSIONS) && extensions.includes(HUB_SESSION_PULL);
}

/**
 * The rows the group shows: a session this installation uploaded whose local session is in the local list is that
 * local session, not a second row. One that was uploaded elsewhere, or whose local session is gone, stays.
 */
export function visibleHubRows(rows: readonly HubSessionRow[], localIds: ReadonlySet<string>): HubSessionRow[] {
  return rows.filter((row) => !(row.fromThisInstallation && row.localSessionId !== undefined && localIds.has(row.localSessionId)));
}

export type HubSessionsStatus = "hidden" | "loading" | "loaded" | "empty" | "unavailable";

export interface HubSessionsState {
  status: HubSessionsStatus;
  rows: readonly HubSessionRow[];
  /** Why the list is unavailable, in words; null in every other status. */
  reason: string | null;
  /** The row being restored; one at a time. */
  restoringId: string | null;
  /** Why the last restore did not happen, kept until that row is chosen again or the list is read again. */
  refusal: { rowId: string; reason: string; message: string } | null;
  /** The restore of `row` waits for the person: it was recorded in another repository. `answer` settles it. */
  question: { row: HubSessionRow; question: HubRepositoryQuestion } | null;
}

export interface HubSessionsDeps {
  /** The session was restored: read the session list again and show it. */
  opened(sessionId: string): Promise<unknown>;
}

const HIDDEN: HubSessionsState = { status: "hidden", rows: [], reason: null, restoringId: null, refusal: null, question: null };
const UNKNOWN_FORM = "keryx answered in a form this app does not know.";

/** keryx's line as the window shows it: without the backticks that mark a command in a terminal. */
const plain = (line: string): string => line.replaceAll("`", "");

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";

function readRefusal(value: unknown): HubRefusal | null {
  if (!isRecord(value) || !isText(value.reason) || !isText(value.message)) return null;
  return { reason: value.reason, message: plain(value.message) };
}

/** One row of the list; null for anything that is not in the wire shape. */
function readRow(value: unknown): HubSessionRow | null {
  if (!isRecord(value) || !isRecord(value.git)) return null;
  const { id, title, ownerLabel, visibility, machineLabel, projectPath, syncedAt, lineCount, fromThisInstallation, localSessionId } = value;
  const { remote, branch, head, dirty } = value.git;
  if (!isText(id) || id.length === 0 || !isText(title) || !isText(ownerLabel) || !isText(machineLabel) || !isText(projectPath) || !isText(syncedAt)) return null;
  if (visibility !== "private" && visibility !== "project") return null;
  if (!isText(remote) || !isText(branch) || !isText(head) || typeof dirty !== "boolean") return null;
  if (typeof lineCount !== "number" || typeof fromThisInstallation !== "boolean") return null;
  return {
    id, title, ownerLabel, visibility, machineLabel, projectPath, syncedAt, lineCount, fromThisInstallation,
    git: { remote, branch, head, dirty },
    ...(isText(localSessionId) && localSessionId.length > 0 ? { localSessionId } : {}),
  };
}

type ReadList = { rows: HubSessionRow[] } | { unavailable: string };

function readList(answer: unknown): ReadList {
  if (isRecord(answer) && Array.isArray(answer.sessions)) {
    return { rows: answer.sessions.map(readRow).filter((row): row is HubSessionRow => row !== null) };
  }
  const refusal = isRecord(answer) ? readRefusal(answer.unavailable) : null;
  return { unavailable: refusal?.message ?? `Could not read the sessions on the Hub: ${UNKNOWN_FORM}` };
}

type ReadPull = { sessionId: string } | { confirm: HubRepositoryQuestion } | { refused: HubRefusal };

function readPull(answer: unknown): ReadPull {
  const unknownForm: ReadPull = { refused: { reason: "invalid-answer", message: `Could not restore the session: ${UNKNOWN_FORM}` } };
  if (!isRecord(answer)) return unknownForm;
  if (isText(answer.sessionId) && answer.sessionId.length > 0) return { sessionId: answer.sessionId };
  const { confirm } = answer;
  if (isRecord(confirm) && isText(confirm.recorded) && (confirm.current === null || isText(confirm.current))) {
    return { confirm: { recorded: confirm.recorded, current: confirm.current } };
  }
  const refused = readRefusal(answer.refused);
  return refused === null ? unknownForm : { refused };
}

type Target = { connection: HubConnection; cwd: string };

/**
 * The "From Hub" group's state for one window. It belongs to the window, not to the group on screen: a restore runs
 * to its end and the list is kept while the group is not drawn. `show` reads the list for a connection and a project
 * once, `load` reads it again; `pull` restores one row into that project. Every answer is checked against the load
 * it belongs to: once the project or the connection changed, an answer still on its way draws nothing and opens
 * nothing.
 */
export class HubSessions {
  private current: HubSessionsState = HIDDEN;
  private readonly listeners = new Set<() => void>();
  /** Counts loads: an answer belongs to the load whose number it captured. */
  private generation = 0;
  private target: Target | null = null;
  /** Settles the question in `state.question`. */
  private decide: ((restore: boolean) => void) | null = null;
  /** The restores in flight, by project and Hub session: a list read again does not make a row free for a second one. */
  private readonly pulling = new Set<string>();
  /** The local session each restored Hub session became, by project and Hub session, for as long as the window lives. */
  private readonly restored = new Map<string, string>();

  constructor(private readonly deps: HubSessionsDeps) {}

  get state(): HubSessionsState {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** The list for `cwd` over `connection`: kept when it is the one already held, read otherwise. */
  show(connection: HubConnection | null, cwd: string): Promise<void> {
    const held = this.target;
    const same = held !== null && connection !== null && held.cwd === cwd
      && held.connection.request === connection.request && held.connection.extensions === connection.extensions;
    return same ? Promise.resolve() : this.load(connection, cwd);
  }

  /** Reads the list for `cwd` over `connection`; hidden when there is none or it does not serve the two requests. */
  async load(connection: HubConnection | null, cwd: string): Promise<void> {
    const generation = (this.generation += 1);
    // A question of the list before this one is a no: nothing was created for it.
    const decide = this.decide;
    this.decide = null;
    decide?.(false);
    if (connection === null || !supportsHubSessions(connection.extensions)) {
      this.target = null;
      this.set(HIDDEN);
      return;
    }
    this.target = { connection, cwd };
    // A restore that was running belongs to the list before this one: its answer is dropped, so it is not shown as busy.
    this.set({ status: "loading", rows: [], reason: null, restoringId: null, refusal: null, question: null });
    let list: ReadList;
    try {
      list = readList(await connection.request<unknown>(HUB_SESSIONS, { cwd }, hubSessionsTimeouts.listMs));
    } catch (error) {
      list = { unavailable: `Could not read the sessions on the Hub: ${errMessage(error)}` };
    }
    if (generation !== this.generation) return;
    if ("unavailable" in list) this.set({ ...this.current, status: "unavailable", rows: [], reason: list.unavailable });
    else this.set({ ...this.current, status: list.rows.length > 0 ? "loaded" : "empty", rows: list.rows, reason: null });
  }

  /**
   * Restores `row` into the project of the last load and asks the caller to open it. One restore at a time, and one
   * per row: a row that was restored opens the session it became.
   */
  async pull(row: HubSessionRow): Promise<void> {
    const { target, generation } = this;
    if (target === null || this.current.restoringId !== null) return;
    const key = `${target.cwd}\n${row.id}`;
    if (this.pulling.has(key)) return;
    this.pulling.add(key);
    this.set({ ...this.current, restoringId: row.id, refusal: null });
    const refusal = await this.restore(target, row, key, () => generation === this.generation);
    this.pulling.delete(key);
    if (generation !== this.generation) return;
    this.set({ ...this.current, restoringId: null, refusal: refusal === null ? null : { rowId: row.id, ...refusal } });
  }

  /** The person's answer to `state.question`. */
  answer(restore: boolean): void {
    const decide = this.decide;
    if (decide === null) return;
    this.decide = null;
    this.set({ ...this.current, question: null });
    decide(restore);
  }

  private ask(question: HubRepositoryQuestion, row: HubSessionRow): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      this.decide = resolve;
      this.set({ ...this.current, question: { row, question } });
    });
  }

  /** One restore to its end; the reason it did not happen, or null when it did or the person declined. */
  private async restore(target: Target, row: HubSessionRow, key: string, live: () => boolean): Promise<HubRefusal | null> {
    const known = this.restored.get(key);
    if (known !== undefined) {
      try {
        await this.deps.opened(known);
        return null;
      } catch (error) {
        // That session may be gone from this machine: the next choice of the row restores it anew.
        this.restored.delete(key);
        return { reason: "open-failed", message: `The restored session could not be opened; choose it again to restore it anew: ${errMessage(error)}` };
      }
    }
    const send = async (confirmed: boolean): Promise<ReadPull> => {
      const params = { cwd: target.cwd, hubSessionId: row.id, ...(confirmed ? { confirmRepositoryMismatch: true } : {}) };
      try {
        return readPull(await target.connection.request<unknown>(HUB_SESSION_PULL, params, hubSessionsTimeouts.pullMs));
      } catch (error) {
        return { refused: { reason: "request-failed", message: `Could not restore the session: ${errMessage(error)}` } };
      }
    };
    let answer = await send(false);
    if ("confirm" in answer) {
      // Nothing was created yet. Only a yes, for the list the row was chosen from, sends the pull again.
      if (!live() || !(await this.ask(answer.confirm, row)) || !live()) return null;
      answer = await send(true);
      if ("confirm" in answer) answer = { refused: { reason: "invalid-answer", message: `Could not restore the session: ${UNKNOWN_FORM}` } };
    }
    if ("refused" in answer) return answer.refused;
    // keryx has written the session, whatever became of the list since: the row must not make a second copy.
    this.restored.set(key, answer.sessionId);
    if (!live()) return null;
    try {
      await this.deps.opened(answer.sessionId);
      return null;
    } catch (error) {
      return { reason: "open-failed", message: `The session was restored, but it could not be opened: ${errMessage(error)}` };
    }
  }

  private set(next: HubSessionsState): void {
    this.current = next;
    for (const listener of [...this.listeners]) listener();
  }
}
