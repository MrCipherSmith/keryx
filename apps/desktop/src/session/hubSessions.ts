// The sessions stored on the Team Hub, as the window sees them: keryx's `_keryx/hub_sessions` list and
// `_keryx/hub_session_pull` restore. Mirrors `KERYX_ACP_EXTENSION_METHODS.hubSessions` / `.hubSessionPull` and the
// answer shapes of src/acp/hub-sessions.ts (the wire is the contract, so these are copies, not imports;
// hubContract.test.ts holds the copies to keryx's own names). The window talks to keryx only; it never calls the Hub
// itself. No React here.

import { errMessage } from "../lib/format";

/** The two requests, and the extensions keryx lists in `initialize._meta.keryx.extensions` when it serves them. */
export const HUB_SESSIONS = "_keryx/hub_sessions";
export const HUB_SESSION_PULL = "_keryx/hub_session_pull";

/**
 * The list reads the Hub once and is given up after `listMs`. A restore downloads a whole history, checks it and
 * writes a session: after `pullMs` its row stops holding the others back, and its answer is still awaited.
 */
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

/** `truncated` is true when the Hub holds more sessions than keryx listed. */
export type HubSessionsAnswer = { sessions: HubSessionRow[]; truncated?: boolean } | { unavailable: HubRefusal };
export type HubSessionPullAnswer = { sessionId: string } | { confirm: HubRepositoryQuestion } | { refused: HubRefusal };

/** What the list and the restore need of one keryx connection. A new connection is a new `extensions` array. */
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
  /** The Hub holds more sessions than `rows` lists. */
  truncated: boolean;
  /** How many listed sessions this app could not read, so they are not in `rows`. */
  skipped: number;
  /** The row being restored; one at a time. */
  restoringId: string | null;
  /** The rows whose restore keryx has not answered within the wait, or since the list was read again: still awaited. */
  overdueIds: readonly string[];
  /** The rows this window restored into the project whose Hub copy is the one it restored: choosing one opens that session. */
  restoredIds: readonly string[];
  /** Why the last restore did not happen, kept until that row is chosen again or the list is read again. */
  refusal: { rowId: string; reason: string; message: string } | null;
  /**
   * The restore of `row` waits for the person: it was recorded in another repository. `answer` settles it. When two
   * restores wait, this is the earlier one; the other is asked once this one is answered.
   */
  question: { row: HubSessionRow; question: HubRepositoryQuestion } | null;
}

export interface HubSessionsDeps {
  /** The session was restored: read the session list again and show it. */
  opened(sessionId: string): Promise<unknown>;
  /** Runs `run` after `ms`; the function it returns calls that off. The clock when absent. */
  later?(run: () => void, ms: number): () => void;
}

const HIDDEN: HubSessionsState = {
  status: "hidden", rows: [], reason: null, truncated: false, skipped: 0, restoringId: null, overdueIds: [], restoredIds: [], refusal: null, question: null,
};
const UNKNOWN_FORM = "keryx answered in a form this app does not know.";
const UNCONFIRMED = "Could not restore the session: keryx did not take the answer for the repositories it asked about.";

/** The reason keryx gives for a project that has no Team Hub: not a fault, so the group is not drawn for it. */
const NOT_CONNECTED = "not-connected";

/** Control and format characters, and the line and paragraph separators: what a value could break a line or hide text with. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;

/**
 * Text another person or machine wrote (a title, a label, a path, a branch, a repository), as the window shows it:
 * on one line, with no control or format character (a bidirectional override among them) and at most `maxChars`
 * characters. The same cleaning keryx's terminal picker does (`oneLineText` in src/lib/printable-text.ts).
 */
export function shownText(value: string, maxChars: number): string {
  const clean = value.replace(UNPRINTABLE, " ").replace(/\s+/g, " ").trim();
  const characters = Array.from(clean);
  return characters.length > maxChars ? `${characters.slice(0, maxChars - 1).join("")}…` : clean;
}

const MAX_TITLE = 200;
const MAX_NAME = 80;
const MAX_PATH = 240;
const MAX_MESSAGE = 400;

/** keryx's line as the window shows it: cleaned, and without the backticks that mark a command in a terminal. */
const plain = (line: string): string => shownText(line.replaceAll("`", ""), MAX_MESSAGE);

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
  // The id and the synced time are keryx's own values and go back to it as they came; the rest is drawn.
  return {
    id, visibility, syncedAt, lineCount, fromThisInstallation,
    title: shownText(title, MAX_TITLE) || "Untitled session",
    ownerLabel: shownText(ownerLabel, MAX_NAME) || "unknown owner",
    machineLabel: shownText(machineLabel, MAX_NAME) || "unknown machine",
    projectPath: shownText(projectPath, MAX_PATH),
    git: { remote: shownText(remote, MAX_PATH), branch: shownText(branch, MAX_NAME), head, dirty },
    ...(isText(localSessionId) && localSessionId.length > 0 ? { localSessionId } : {}),
  };
}

type ReadList = { rows: HubSessionRow[]; truncated: boolean; skipped: number } | { unavailable: HubRefusal };

function readList(answer: unknown): ReadList {
  if (isRecord(answer) && Array.isArray(answer.sessions)) {
    const rows = answer.sessions.map(readRow).filter((row): row is HubSessionRow => row !== null);
    return { rows, truncated: answer.truncated === true, skipped: answer.sessions.length - rows.length };
  }
  const refusal = isRecord(answer) ? readRefusal(answer.unavailable) : null;
  return { unavailable: refusal ?? { reason: "invalid-answer", message: `Could not read the sessions on the Hub: ${UNKNOWN_FORM}` } };
}

type ReadPull = { sessionId: string } | { confirm: HubRepositoryQuestion } | { refused: HubRefusal };

function readPull(answer: unknown): ReadPull {
  const unknownForm: ReadPull = { refused: { reason: "invalid-answer", message: `Could not restore the session: ${UNKNOWN_FORM}` } };
  if (!isRecord(answer)) return unknownForm;
  if (isText(answer.sessionId) && answer.sessionId.length > 0) return { sessionId: answer.sessionId };
  const { confirm } = answer;
  if (isRecord(confirm) && isText(confirm.recorded) && (confirm.current === null || isText(confirm.current))) {
    return { confirm: { recorded: shownText(confirm.recorded, MAX_PATH), current: confirm.current === null ? null : shownText(confirm.current, MAX_PATH) } };
  }
  const refused = readRefusal(answer.refused);
  return refused === null ? unknownForm : { refused };
}

type Target = { connection: HubConnection; cwd: string };

const sameTarget = (a: Target | null, b: Target | null): boolean =>
  a === b || (a !== null && b !== null && a.cwd === b.cwd
    && a.connection.request === b.connection.request && a.connection.extensions === b.connection.extensions);

/** One restore's question to the person, with the way to settle it. */
type Asked = { row: HubSessionRow; question: HubRepositoryQuestion; resolve(restore: boolean): void };

/** What the window restored a Hub session into: the local session, and the Hub copy it was made from. */
type Restored = { sessionId: string; version: string };

/** The fields of a row that change when its Hub copy does. */
const versionOf = (row: HubSessionRow): string => `${row.syncedAt}\n${row.lineCount}`;

const onTheClock = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/**
 * The "From Hub" group's state for one window. It belongs to the window, not to the group on screen: a restore runs
 * to its end and the list is kept while the group is not drawn.
 *
 * The window's owner names the connection and the project (`point`); the group only says that it is on screen
 * (`present`) and asks for the list again (`reload`). The Hub is asked only while the group is on screen, and that
 * rule lives here. `show` and `load` are what those three are made of. `pull` restores one row into the project.
 * Every answer is checked against the load it belongs to: once the project or the connection changed, an answer
 * still on its way draws nothing and opens nothing.
 */
export class HubSessions {
  private current: HubSessionsState = HIDDEN;
  private readonly listeners = new Set<() => void>();
  /** Counts loads: an answer belongs to the load whose number it captured. */
  private generation = 0;
  /** What the list in `state` was read for. */
  private target: Target | null = null;
  /** What the owner pointed the store at; read when the group is on screen. */
  private aimed: Target | null = null;
  /** How many groups are on screen. */
  private shown = 0;
  /** The list held says the project has no Team Hub: `recheck` asks again, quietly. */
  private unconnected = false;
  private rechecking = false;
  /** The questions of the restores that wait for the person, oldest first; `state.question` is the first. */
  private readonly asking: Asked[] = [];
  /**
   * The restores keryx has not answered, by project and Hub session. Neither a list read again nor a wait that ran
   * out makes a row free for a second one: keryx may still write the first.
   */
  private readonly pulling = new Set<string>();
  /** What each restored Hub session became, by project and Hub session, for as long as the window lives. */
  private readonly restored = new Map<string, Restored>();

  constructor(private readonly deps: HubSessionsDeps) {}

  get state(): HubSessionsState {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /**
   * The owner's connection and project; null for none. Another one voids what was listed and asked for the one
   * before. The new list is read now when the group is on screen, and when it next is otherwise.
   */
  point(connection: HubConnection | null, cwd: string): void {
    const next = connection === null ? null : { connection, cwd };
    if (sameTarget(this.aimed, next)) return;
    this.aimed = next;
    if (next !== null && this.shown > 0) void this.load(next.connection, next.cwd);
    else void this.load(null, "");
  }

  /** The group is on screen: the list is read unless it is the one held. The function it returns says the group left. */
  present(): () => void {
    this.shown += 1;
    void this.show(this.aimed?.connection ?? null, this.aimed?.cwd ?? "");
    let left = false;
    return () => {
      if (left) return;
      left = true;
      this.shown -= 1;
    };
  }

  /** Reads the list again for what the owner pointed at. */
  reload(): Promise<void> {
    return this.load(this.aimed?.connection ?? null, this.aimed?.cwd ?? "");
  }

  /** The list for `cwd` over `connection`: kept when it is the one already held, read otherwise. */
  show(connection: HubConnection | null, cwd: string): Promise<void> {
    const same = connection !== null && sameTarget(this.target, { connection, cwd });
    return same ? Promise.resolve() : this.load(connection, cwd);
  }

  /** Reads the list for `cwd` over `connection`; hidden when there is none or it does not serve the two requests. */
  async load(connection: HubConnection | null, cwd: string): Promise<void> {
    const generation = (this.generation += 1);
    // The questions of the list before this one are a no: nothing was created for them.
    for (const asked of this.asking.splice(0)) asked.resolve(false);
    this.unconnected = false;
    if (connection === null || !supportsHubSessions(connection.extensions)) {
      this.target = null;
      this.set(HIDDEN);
      return;
    }
    this.target = { connection, cwd };
    // A restore that was running belongs to the list before this one: its answer is dropped, so it is not shown as busy.
    this.set({ ...HIDDEN, status: "loading" });
    let list: ReadList;
    try {
      list = readList(await connection.request<unknown>(HUB_SESSIONS, { cwd }, hubSessionsTimeouts.listMs));
    } catch (error) {
      list = { unavailable: { reason: "request-failed", message: `Could not read the sessions on the Hub: ${errMessage(error)}` } };
    }
    if (generation !== this.generation) return;
    this.apply(list);
  }

  /**
   * A project that had no Team Hub may have been connected since (`keryx hub connect`): asks again, without drawing
   * anything unless the answer changed. keryx answers this from the checkout's own settings, so it is cheap; the
   * group calls it when the window takes focus. Does nothing for a list in any other state.
   */
  async recheck(): Promise<void> {
    const { target, generation } = this;
    if (!this.unconnected || this.rechecking || target === null) return;
    this.rechecking = true;
    let list: ReadList;
    try {
      list = readList(await target.connection.request<unknown>(HUB_SESSIONS, { cwd: target.cwd }, hubSessionsTimeouts.listMs));
    } catch {
      // Still hidden: a check nobody asked for reports no failure.
      return;
    } finally {
      this.rechecking = false;
    }
    if (generation !== this.generation || !this.unconnected) return;
    if ("unavailable" in list && list.unavailable.reason === NOT_CONNECTED) return;
    this.apply(list);
  }

  private apply(list: ReadList): void {
    const none = { rows: [], truncated: false, skipped: 0 };
    this.unconnected = "unavailable" in list && list.unavailable.reason === NOT_CONNECTED;
    // A project with no Team Hub has no group: the list stays held, so it is not asked for again at each draw.
    if (this.unconnected) this.set({ ...this.current, ...none, status: "hidden", reason: null });
    else if ("unavailable" in list) this.set({ ...this.current, ...none, status: "unavailable", reason: list.unavailable.message });
    else this.set({ ...this.current, ...list, status: list.rows.length > 0 ? "loaded" : "empty", reason: null });
  }

  /**
   * Restores `row` into the project of the last load and asks the caller to open it. One restore at a time, and one
   * per row: a row that was restored opens the session it became for as long as its Hub copy is the one restored.
   */
  async pull(row: HubSessionRow): Promise<void> {
    const { target, generation } = this;
    if (target === null) return;
    const key = `${target.cwd}\n${row.id}`;
    if (this.pulling.has(key)) {
      // Started before the list was read again, or past its wait: nothing is sent, and the row says it still runs.
      if (this.current.restoringId !== row.id) this.markOverdue(row.id);
      return;
    }
    if (this.current.restoringId !== null) return;
    this.pulling.add(key);
    this.set({ ...this.current, restoringId: row.id, refusal: null });
    const overdue = (): void => {
      if (generation === this.generation && this.current.restoringId === row.id) {
        this.set({ ...this.current, restoringId: null, overdueIds: [...this.current.overdueIds, row.id] });
      }
    };
    const refusal = await this.restore(target, row, key, () => generation === this.generation, overdue);
    this.pulling.delete(key);
    const overdueIds = this.current.overdueIds.filter((id) => id !== row.id);
    if (generation !== this.generation) {
      // The list was read again meanwhile: the row is free again there, and shows what it now opens.
      if (this.target?.cwd === target.cwd) this.set({ ...this.current, overdueIds });
      return;
    }
    // Past its wait the row gave way to another restore: that one's busy row and reason are not this one's to clear.
    const held = this.current.restoringId === row.id;
    this.set({
      ...this.current,
      overdueIds,
      restoringId: held ? null : this.current.restoringId,
      refusal: refusal !== null ? { rowId: row.id, ...refusal } : held ? null : this.current.refusal,
    });
  }

  /** The person's answer to `state.question`; the next restore that waits is asked then. */
  answer(restore: boolean): void {
    const asked = this.asking.shift();
    if (asked === undefined) return;
    this.set({ ...this.current, question: this.firstQuestion() });
    asked.resolve(restore);
  }

  /**
   * Two restores can wait at once: one past its wait lets another row start. Each keeps its own question, and they
   * are asked one after another, so the one on screen never changes under the person and none is left unsettled.
   */
  private ask(question: HubRepositoryQuestion, row: HubSessionRow): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      this.asking.push({ row, question, resolve });
      if (this.asking.length === 1) this.set({ ...this.current, question: this.firstQuestion() });
    });
  }

  private firstQuestion(): HubSessionsState["question"] {
    const first = this.asking[0];
    return first === undefined ? null : { row: first.row, question: first.question };
  }

  /** One restore to its end; the reason it did not happen, or null when it did or the person declined. */
  private async restore(target: Target, row: HubSessionRow, key: string, live: () => boolean, overdue: () => void): Promise<HubRefusal | null> {
    const version = versionOf(row);
    const known = this.restored.get(key);
    // A Hub copy that changed since is restored anew: the session made from the older one is not what was chosen.
    if (known !== undefined && known.version === version) {
      try {
        await this.deps.opened(known.sessionId);
        return null;
      } catch (error) {
        // That session may be gone from this machine: the next choice of the row restores it anew.
        this.restored.delete(key);
        return { reason: "open-failed", message: `The restored session could not be opened; choose it again to restore it anew: ${errMessage(error)}` };
      }
    }
    // A yes goes back as the two repositories the person was shown, so keryx restores into those and no others.
    const send = async (confirmed?: HubRepositoryQuestion): Promise<ReadPull> => {
      const params = { cwd: target.cwd, hubSessionId: row.id, ...(confirmed !== undefined ? { confirmRepositoryMismatch: { recorded: confirmed.recorded, current: confirmed.current } } : {}) };
      // The request has no deadline of its own: one that ran out would drop the answer, and keryx may still write
      // the session. It ends with the answer or with the connection.
      const stop = (this.deps.later ?? onTheClock)(overdue, hubSessionsTimeouts.pullMs);
      try {
        return readPull(await target.connection.request<unknown>(HUB_SESSION_PULL, params));
      } catch (error) {
        return { refused: { reason: "request-failed", message: `Could not restore the session: ${errMessage(error)}` } };
      } finally {
        stop();
      }
    };
    let answer = await send();
    let confirmed: HubRepositoryQuestion | undefined;
    while ("confirm" in answer) {
      const shown = answer.confirm;
      // The same two repositories again: keryx did not take the yes to them. That is the case for a name this
      // window could not show as it is written, which a person cannot confirm; asking again would never end.
      if (confirmed !== undefined && confirmed.recorded === shown.recorded && confirmed.current === shown.current) {
        answer = { refused: { reason: "invalid-answer", message: UNCONFIRMED } };
        break;
      }
      // Nothing was created yet. Only a yes, for the list the row was chosen from, sends the pull again. Other
      // repositories than the ones confirmed (the record or the checkout changed meanwhile) are a new question.
      if (!live() || !(await this.ask(shown, row)) || !live()) return null;
      confirmed = shown;
      answer = await send(shown);
    }
    if ("refused" in answer) return answer.refused;
    // keryx has written the session, whatever became of the list since: the row must not make a second copy.
    this.restored.set(key, { sessionId: answer.sessionId, version });
    if (!live()) return null;
    try {
      await this.deps.opened(answer.sessionId);
      return null;
    } catch (error) {
      return { reason: "open-failed", message: `The session was restored, but it could not be opened: ${errMessage(error)}` };
    }
  }

  private markOverdue(rowId: string): void {
    if (!this.current.overdueIds.includes(rowId)) this.set({ ...this.current, overdueIds: [...this.current.overdueIds, rowId] });
  }

  /** The rows of `rows` that choosing opens instead of restoring. */
  private unchangedSinceRestore(rows: readonly HubSessionRow[]): string[] {
    const cwd = this.target?.cwd;
    if (cwd === undefined) return [];
    return rows.filter((row) => this.restored.get(`${cwd}\n${row.id}`)?.version === versionOf(row)).map((row) => row.id);
  }

  private set(next: HubSessionsState): void {
    this.current = { ...next, restoredIds: this.unchangedSinceRestore(next.rows) };
    for (const listener of [...this.listeners]) listener();
  }
}
