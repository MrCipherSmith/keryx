import { modelOption, sessionInfoEffort } from "../acp/types";
import type { WaitingFor } from "./dialogQueue";
import type {
  AvailableCommand,
  CommandView,
  ConfigOption,
  ContentBlock,
  PlanEntry,
  SessionFlags,
  SessionInfo,
  SessionModeState,
  SessionUpdate,
  ToolCallContent,
  ToolCallFields,
  ToolCallStatus,
  ToolKind,
} from "../acp/types";
import type { TaskInfo } from "../acp/providers";
import { wakeNotice } from "./children";
import { applySubagentEvent, isActiveSubagent, mergeArchivedSubagents, replaySpawn, MAX_SUBAGENT_RESULT_CHARS, runningSubagents, type Subagent } from "./activity";
import { isLegacySystemText, isSystemMeta, parseSystemNote } from "./systemNote";
import { keryxPlanStatus } from "./planStaleness";
import { readTelegramAttachment, TELEGRAM_SESSION, TELEGRAM_TURN, type TelegramAttachment } from "./telegramSession";
import { HUB_SHARE, HUB_SHARE_IDLE, HUB_SHARE_TURN, readHubShareState, type HubShareDirection, type HubShareView } from "./hubShare";
import { SESSION_SYNC, readSessionSyncState, sameSessionSync, type SessionSyncView } from "./sessionSync";
import { isMessageSource, PROJECT_REPLY_TURN, readProjectRequest, readRemoteTurn, remoteTurnMessageId, sameRemoteTurn, type MessageSource as SourceOfMessage, type ProjectRequestMark, type RemoteTurn } from "./remoteTurn";

/** Where a user message came from when not typed in this window (`remoteTurn.ts`). */
export type MessageSource = SourceOfMessage;

export type Item =
  | { kind: "user"; id: number; text: string; messageId?: string | null; context?: import("./userPrompt").UserPromptContext; failed?: boolean; sendId?: number; source?: MessageSource | undefined; projectRequest?: ProjectRequestMark }
  | { kind: "agent"; id: number; text: string; messageId?: string | null }
  | { kind: "thought"; id: number; text: string; messageId?: string | null }
  | {
      kind: "tool";
      id: number;
      toolCallId: string;
      title: string;
      toolKind: ToolKind;
      status: ToolCallStatus;
      content: ToolCallContent[];
      rawInput?: unknown;
      rawOutput?: unknown;
      autoApproved: boolean;
      /** ms timestamps from the client clock, for a derived duration. */
      startedAt: number;
      endedAt: number | null;
      spawnBirth?: { turn: number; startedAt?: number };
    }
  | {
      kind: "notice";
      id: number;
      level: "info" | "warn" | "error";
      text: string;
      /** keryx's own note (gate, budget, recovery…), rendered as Markdown under its `[tag]`; absent for the app's own notices. */
      system?: { tag: string | null };
    }
  /** A non-text content block (image, resource link, embedded resource) of a message, shown as itself. */
  | { kind: "block"; id: number; role: "user" | "agent"; block: ContentBlock }
  | DelegateResultItem
  | CommandItem
  | TerminalRunItem;

/** Where a Run click's run stands (flow 523), as its card says it. */
export type TerminalRunState =
  | "starting"
  | "running"
  /** Its result is ready and waits for the session's turn to end. */
  | "waiting"
  | "sent"
  /** "Send output now" sent a snapshot; the process kept running. */
  | "sent-while-running"
  | "closed"
  | "start-failed"
  | "not-sent";

/**
 * A Run click in this session's transcript (flow 523): the command in a terminal tab of its own and,
 * once it ends or on "Send output now", its result sent to the agent, which continues on its own.
 * A live run is the window's (`terminalRuns.ts`); a replayed note (`_meta.keryx.terminalResult`) draws it
 * again in a sent state, with no actions. The output is the command's, untrusted: shown as text only.
 */
export interface TerminalRunItem {
  kind: "terminalRun";
  id: number;
  runId: string;
  command: string;
  state: TerminalRunState;
  /** The process's exit code once it ended, null when it ended by a signal; absent while it runs. */
  exitCode?: number | null;
  /** How long it ran, once it ended. */
  durationMs?: number;
  /** The output tail as sent (or as it would have been). */
  output?: string;
  /** Why it could not start, or why its result was not sent. */
  error?: string;
  /** The run's tab is still in the terminal panel. */
  tabOpen: boolean;
  /** Drawn from the session's history on load. */
  replayed?: boolean;
  /**
   * A reload put this live card in the place of its replayed note, a note of this kind (`keepLiveRuns`). When
   * the result the run sends next is of the same kind, keryx holds it already and answers a duplicate: the
   * card stays there, before the agent's reply to the note. A result of the other kind (the exit after a
   * "still running" snapshot) is a new note at the end of keryx's history with a turn of its own:
   * `terminalSent` moves the card to the end and drops the mark.
   */
  inHistory?: RunNoteKind;
}

/** The kind of note keryx stores for a run's result (flow 523): a "still running" snapshot, or the final result. */
export type RunNoteKind = "running" | "final";

/** The note a sent card stands for, a replayed one included: a snapshot is the one sent while its process ran. */
function noteKindOf(state: TerminalRunState): RunNoteKind {
  return state === "sent-while-running" ? "running" : "final";
}

/** A run card's fields as the run store or a replayed note gives them; the reducer keeps the card's id and place mark. */
export type TerminalRunView = Omit<TerminalRunItem, "kind" | "id" | "inHistory">;

/** A live run card whose result has not gone to the agent (yet, or ever): not a turn of its own. */
export function isUndeliveredRun(item: Item | undefined): boolean {
  return item?.kind === "terminalRun" && item.replayed !== true && item.state !== "sent" && item.state !== "sent-while-running";
}

/** States a run leaves only through its tab or its process (flow 523): the run store and the reducer read them alike. */
export const FINAL_RUN_STATES: ReadonlySet<TerminalRunState> = new Set<TerminalRunState>(["sent", "sent-while-running", "closed", "start-failed", "not-sent"]);

/**
 * The run store's rule: a live run its tab or its process can still change, so the store keeps it
 * (`terminalRuns.ts` forgetIfDone). Its state is not final, or its tab is still open (its exit, Show tab, the
 * tab's close), a "not sent" run included: its Show tab works and its tab's close reaches its card.
 */
export function runCanChange(run: Pick<TerminalRunItem, "state" | "tabOpen">): boolean {
  return !FINAL_RUN_STATES.has(run.state) || run.tabOpen;
}

/**
 * The reload's rule, stricter than the store's (R2-UX-001): a live run whose card a reload keeps at the end
 * (`keepLiveRuns`) is one that can still change, unless it is "not sent". That card goes whatever its tab
 * does: its result will never go, so nothing the tab does changes what the card is for, and a reload drops it
 * as it drops a closed or could-not-start one. The store still holds the run until its tab closes; the
 * updates that follow do not draw the card again (`terminalRun`).
 */
function keptOnReload(run: Pick<TerminalRunItem, "state" | "tabOpen">): boolean {
  return run.state !== "not-sent" && runCanChange(run);
}

/**
 * A `/delegate` terminal run finished a turn: its answer as keryx put it in the parent's history, shown
 * as a collapsed card. Untrusted text (rendered verbatim, never as markup). Client-only, like a command card.
 */
export interface DelegateResultItem {
  kind: "delegate";
  id: number;
  runId: string;
  agentId: string;
  turn: number;
  text: string;
}

/**
 * The card a slash command leaves in the transcript. Client-only: it is never sent to the model and a
 * session/load replay does not bring it back.
 */
export interface CommandItem {
  kind: "command";
  id: number;
  /** The command line as shown (a secret field's value is already masked). */
  line: string;
  text: string;
  /** keryx (or the app, while a turn runs) refused the command: shown as a notice. */
  refused: boolean;
  /** The request itself failed (not a keryx refusal): shown as an error. */
  error?: boolean;
  view: CommandView | null;
}

/** A prompt typed while the turn runs; sent in order when it ends. */
export interface QueuedPrompt {
  /** While present, this message stays in its queue position and waits for Save or Cancel. */
  editDraft?: string;
  issueLaunchId?: string;
  resumeIssueQuestions?: true;
  /** The assistant chat sent this text (flow 542, review r1 F-024); dropped when the operator rewords it. */
  source?: "assistant";
  /** Beside `source`: where the work of the text began, sent to keryx with it. */
  workOrigin?: string;
  /** The assistant chat: the Telegram message this text came from, so its topic can be told if it never goes out. */
  incomingId?: string;
  /**
   * The assistant's stop with a text (`project_session_stop`, confirmed on its card): at the front, it goes out even
   * while the queue is paused, and the prompts behind it keep waiting for the operator's resume.
   */
  skipsPause?: true;
  id: number;
  text: string;
}

export type QueueEdit = "begin" | "save" | "cancel" | { draft: string };

export interface Banner {
  id: number;
  level: "info" | "warn" | "error";
  text: string;
}

export interface TokenPair {
  inputTokens: number;
  outputTokens: number;
  /** Prompt-cache hits: a PART of `inputTokens`, never added to it. Absent from a keryx that does not report it. */
  cacheReadTokens?: number;
  /** Prompt-cache writes: also a part of `inputTokens`. */
  cacheWriteTokens?: number;
}

/** One turn's tokens, and when its last model call reported them (ms). */
export interface TurnUsage extends TokenPair {
  at: number;
}

/** The item a turn answers: the last message from the user. Its id keys that turn's usage. */
export function turnOpenerId(items: readonly Item[]): number | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind === "user" || (item.kind === "block" && item.role === "user")) return item.id;
  }
  return null;
}

export interface Usage {
  /** This model call's input + output tokens. */
  used: number;
  /** Context window; 0 when unknown. */
  size: number;
  cost?: { amount: number; currency: string } | null;
  call: TokenPair | null;
  turn: TokenPair | null;
  session: TokenPair | null;
}

export type Phase = "starting" | "ready" | "exited";

// ---- one session ----------------------------------------------------------

/** Everything the window keeps for one session it holds (or held: see `held`). */
export interface ConvState {
  sessionId: string;
  items: Item[];
  nextId: number;
  busy: boolean;
  telegram?: TelegramAttachment | null;
  /** The turn keryx runs for a message from Telegram or the Team Hub: the session is busy until it ends. */
  remoteTurn?: RemoteTurn | null;
  /** The session's Team Hub share; absent while it is off and nothing was asked. */
  hubShare?: HubShareView;
  /** How the copy of the session's history to the Team Hub stands; absent until keryx reports it. */
  sessionSync?: SessionSyncView;
  /** keryx started a turn by itself for child messages (`_keryx/child_wake`, child channel §6.3). */
  childWake?: { pending: number } | null;
  /** Its session/load replay is running. */
  replaying: boolean;
  commands: AvailableCommand[];
  modes: SessionModeState | null;
  configOptions: ConfigOption[];
  plan: PlanEntry[];
  /** When the plan last changed (ms), as this window received it; null before any plan. */
  planUpdatedAt: number | null;
  /** When the current (or last) turn started (ms): the plan's staleness is counted from here at the earliest. */
  turnStartedAt: number | null;
  usage: Usage | null;
  /** Each turn's tokens, by the id of the user message it answers (`turnOpenerId`). Turns run in this window only. */
  turnUsage?: Readonly<Record<number, TurnUsage>>;
  title: string | null;
  /** Prompts waiting for the running turn to end. Client-side only. */
  queue: QueuedPrompt[];
  /** An explicit Stop holds unsent messages until the user resumes the queue. */
  queuePaused?: boolean;
  /** keryx holds it on this connection. False after `_keryx/session_released` or a lost connection: read-only until reloaded. */
  held: boolean;
  /** Why it is not held: keryx's idle cap released it, or the connection was lost. Null while held. */
  lostReason: LostReason | null;
  /** The CLI found an accepted but incomplete Issue Flow when loading this conversation. */
  pendingIssuePreparation?: boolean;
  interrupted?: boolean;
  /** Number of operator prompts observed in this parent. */
  parentTurn: number;
  /** After a rewind the archive keeps its own turn numbering. Membership of pre-existing
   * children in the replayed last turn is known from the transcript. New live children still
   * use parentTurn, and the override expires on the next parent prompt. */
  replayedTurn?: { archiveTurn: number; members: ReadonlyMap<string, boolean> };
  /** Children of the parent, including previous turns. */
  subagents: readonly Subagent[];
  /** Background tasks, as last listed by keryx. */
  tasks: readonly TaskInfo[];
}

/**
 * A session nothing happened in yet: held, no turn running or waiting, nothing queued, no child or task, and nothing in
 * its transcript but notices. It counts as new, as an empty session does when the view picks one to open on start.
 */
export function isUntouched(conv: ConvState): boolean {
  return (
    conv.held &&
    !conv.busy &&
    !conv.replaying &&
    !conv.remoteTurn &&
    !conv.childWake &&
    conv.queue.length === 0 &&
    conv.subagents.length === 0 &&
    conv.tasks.length === 0 &&
    conv.items.every((item) => item.kind === "notice")
  );
}

/**
 * An untouched session held for one assistant delivery (useAcpSession's `reserveForAssistant`): while it lasts, the
 * operator's composer, sends and mode/model switches wait, so the text and the operator's own turn never share it.
 */
export interface AssistantReservation {
  readonly sessionId: string;
  /** The session is still untouched (re-read after each wait): it may take the text as a new session. */
  untouched(): boolean;
  /** Ends the reservation; a second call does nothing. */
  release(): void;
}

export type LostReason = "idle-cap" | "connection";

/** What the window says about a session it no longer holds. */
export function lostText(reason: LostReason | null): string {
  return reason === "connection" ? "The connection to keryx was lost" : "keryx closed this idle session to save memory";
}

const NO_SUBAGENTS: readonly Subagent[] = [];
const NO_TASKS: readonly TaskInfo[] = [];

export function newConv(
  sessionId: string,
  opts: { replaying: boolean; modes?: SessionModeState | null; configOptions?: ConfigOption[] | null },
): ConvState {
  return {
    sessionId,
    items: [],
    nextId: 1,
    busy: false,
    replaying: opts.replaying,
    commands: [],
    modes: opts.modes ?? null,
    configOptions: opts.configOptions ?? [],
    plan: [],
    planUpdatedAt: null,
    turnStartedAt: null,
    usage: null,
    title: null,
    queue: [],
    held: true,
    lostReason: null,
    parentTurn: 0,
    subagents: NO_SUBAGENTS,
    tasks: NO_TASKS,
  };
}

export interface QueuedUpdate {
  update: SessionUpdate;
  at: number;
}

/** A session/update with the session it names. */
export interface RoutedUpdate extends QueuedUpdate {
  sessionId: string;
}

export function blockText(block: ContentBlock): string {
  switch (block.type) {
    case "text":
      return typeof block.text === "string" ? block.text : "";
    case "image":
      return "\n[image]\n";
    case "resource_link":
      return `\n[${String((block as { name?: unknown }).name ?? "resource")}]\n`;
    case "resource": {
      const r = (block as { resource?: { uri?: string } }).resource;
      return `\n[${r?.uri ?? "resource"}]\n`;
    }
    default:
      return "";
  }
}

/**
 * Where a turn's stream ends in `items` (flow 523): the end, except, while a turn streams, before the
 * undelivered Run cards that trail it. A Run clicked while the agent writes adds its card at the end; the
 * rest of the reply still joins the message it belongs to, and the card stays after the turn's stream
 * until its result goes (`terminalSent` then moves it, and the follow-up turn starts after it). The
 * reducer inserts streamed items here and the transcript marks the item before it as the one streaming.
 */
export function streamEndOf(items: readonly Item[], streaming: boolean): number {
  let at = items.length;
  if (!streaming) return at;
  while (at > 0 && isUndeliveredRun(items[at - 1])) at -= 1;
  return at;
}

/** Where the running turn's next streamed item goes. */
function streamEnd(d: ConvState): number {
  return streamEndOf(d.items, d.busy || !!d.remoteTurn || !!d.childWake);
}

/**
 * The update helpers below mutate a draft: a shallow copy of the conversation whose `items` array is
 * already a private copy. Item objects themselves are never mutated (memoised rows compare them).
 */
function appendChunk(
  d: ConvState,
  kind: "user" | "agent" | "thought",
  text: string,
  messageId: string | null | undefined,
  source?: MessageSource,
  projectRequest?: ProjectRequestMark,
): boolean {
  if (text === "") return false;
  const items = d.items;
  // A user chunk opens a turn: it goes at the very end.
  const end = kind === "user" ? items.length : streamEnd(d);
  const last = items[end - 1];
  if (last && last.kind === kind && (last.kind !== "user" || last.source === source) &&
    (messageId == null || last.messageId == null || last.messageId === messageId)) {
    items[end - 1] = { ...last, text: last.text + text, messageId: last.messageId ?? messageId };
    return true;
  }
  items.splice(end, 0, { kind, id: d.nextId, text, messageId, ...(kind === "user" && source ? { source } : {}), ...(kind === "user" && projectRequest ? { projectRequest } : {}) });
  d.nextId += 1;
  return true;
}

function isAutoApproved(meta: unknown): boolean {
  const keryx = (meta as { keryx?: { autoApproved?: unknown } } | undefined)?.keryx;
  return keryx?.autoApproved === true;
}

export function findTool(items: readonly Item[], toolCallId: string): number {
  // Updates almost always touch a recent call: search from the end.
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it?.kind === "tool" && it.toolCallId === toolCallId) return i;
  }
  return -1;
}

function upsertTool(d: ConvState, u: ToolCallFields, isNew: boolean, at: number): true {
  const idx = findTool(d.items, u.toolCallId);
  const prev = idx >= 0 ? (d.items[idx] as Extract<Item, { kind: "tool" }>) : null;
  const next: Extract<Item, { kind: "tool" }> = {
    kind: "tool",
    id: prev?.id ?? d.nextId,
    toolCallId: u.toolCallId,
    title: u.title ?? prev?.title ?? u.toolCallId,
    toolKind: u.kind ?? prev?.toolKind ?? "other",
    status: u.status ?? prev?.status ?? (isNew ? "pending" : "in_progress"),
    content: u.content ?? prev?.content ?? [],
    rawInput: u.rawInput !== undefined ? u.rawInput : prev?.rawInput,
    rawOutput: u.rawOutput !== undefined ? u.rawOutput : prev?.rawOutput,
    autoApproved: (prev?.autoApproved ?? false) || isAutoApproved(u._meta),
    startedAt: prev?.startedAt ?? at,
    endedAt: prev?.endedAt ?? null,
  };
  if (next.title === "spawn_subagent") {
    next.spawnBirth = prev?.spawnBirth ?? { turn: d.parentTurn, startedAt: d.replaying ? replayDate(u._meta) : at };
    const child = replaySpawn(next, next.spawnBirth.turn, next.spawnBirth.startedAt);
    if (child) {
      const observed = d.subagents.find(row => row.id === child.id);
      if (!observed) d.subagents = [...d.subagents, child];
      else if (child.entries.length && !observed.entries.some(e => e.kind === "result" && e.text === child.entries[0]!.text)) {
        d.subagents = d.subagents.map(row => row.id === child.id ? { ...row, entries: [...row.entries, ...child.entries].slice(-200) } : row);
      }
    }
  }
  // A replayed call has no real timing; leave its duration unknown.
  if (!d.replaying && next.endedAt === null && (next.status === "completed" || next.status === "failed")) next.endedAt = at;
  if (prev) {
    d.items[idx] = next;
    return true;
  }
  d.items.splice(streamEnd(d), 0, next);
  d.nextId += 1;
  return true;
}

/** `_meta.keryx.delegateResult` of a replayed user chunk: a `/delegate` run's turn answer kept in the history. */
function delegateNoteOf(meta: unknown): { runId: string; agentId: string; turn: number; text: string } | null {
  const n = (meta as { keryx?: { delegateResult?: Record<string, unknown> } } | null | undefined)?.keryx?.delegateResult;
  if (!n || typeof n.runId !== "string" || typeof n.text !== "string") return null;
  return { runId: n.runId, agentId: typeof n.agentId === "string" ? n.agentId : "agent", turn: typeof n.turn === "number" ? n.turn : 1, text: n.text };
}

/**
 * A replayed delegate note: the "returned" card, and the run as a finished subagent, so the sidebar's
 * Activity list can restore the public return even without a local child-event cache.
 */
function replayDate(meta: unknown): number | undefined {
  const value = (meta as { keryx?: { recordedAt?: unknown } } | null)?.keryx?.recordedAt;
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : undefined;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * `_meta.keryx.terminalResult` of a replayed user chunk (flow 523): a Run's result as keryx stored it,
 * drawn as a sent run card. Null for anything else.
 */
function terminalNoteOf(meta: unknown): TerminalRunView | null {
  const keryx = isRecord(meta) ? meta["keryx"] : undefined;
  const n = isRecord(keryx) ? keryx["terminalResult"] : undefined;
  if (!isRecord(n) || typeof n.runId !== "string" || typeof n.command !== "string" || typeof n.output !== "string") return null;
  if (n.state !== "exited" && n.state !== "running") return null;
  const base: TerminalRunView = { runId: n.runId, command: n.command, output: n.output, tabOpen: false, replayed: true, state: "sent-while-running" };
  if (n.state === "running") return base;
  const durationMs = typeof n.durationMs === "number" && Number.isFinite(n.durationMs) && n.durationMs >= 0 ? { durationMs: n.durationMs } : {};
  return { ...base, ...durationMs, state: "sent", exitCode: typeof n.exitCode === "number" ? n.exitCode : null };
}

/** `_meta.keryx.terminalContinuation`: keryx's own user line of a terminal-results turn, never drawn. */
function isTerminalContinuation(meta: unknown): boolean {
  const keryx = isRecord(meta) ? meta["keryx"] : undefined;
  return isRecord(keryx) && keryx["terminalContinuation"] === true;
}

/** `_meta.keryx.typedElsewhere`: the assistant service's line that began a turn this window did not send. */
function isTypedElsewhere(meta: unknown): boolean {
  const keryx = isRecord(meta) ? meta["keryx"] : undefined;
  return isRecord(keryx) && keryx["typedElsewhere"] === true;
}

function replayDelegateNote(d: ConvState, n: { runId: string; agentId: string; turn: number; text: string }, startedAt?: number): boolean {
  d.items.push({ kind: "delegate", id: d.nextId, runId: n.runId, agentId: n.agentId, turn: n.turn, text: n.text });
  d.nextId += 1;
  const restored: Subagent = {
    id: n.runId,
    turn: d.parentTurn,
    startedAt,
    label: n.agentId,
    status: "done",
    detail: "from history",
    runtime: "external",
    agentId: n.agentId,
    entries: [{ kind: "result", text: n.text.slice(0, MAX_SUBAGENT_RESULT_CHARS) }],
  };
  const at = d.subagents.findIndex((a) => a.id === n.runId);
  d.subagents = at < 0 ? [...d.subagents, restored] : d.subagents.map((a, i) => (i === at ? { ...a, entries: restored.entries } : a));
  return true;
}

interface ChunkUpdate {
  content: ContentBlock;
  messageId?: string | null;
  _meta?: unknown;
}

/** Content blocks a message shows as themselves rather than as text. */
const MEDIA_BLOCKS = new Set(["image", "resource_link", "resource"]);

/** A message's image or resource: its own item, so the text around it stays two separate messages. */
function pushBlock(d: ConvState, role: "user" | "agent", block: ContentBlock): true {
  d.items.splice(role === "user" ? d.items.length : streamEnd(d), 0, { kind: "block", id: d.nextId, role, block });
  d.nextId += 1;
  return true;
}

/** keryx's own note: a notice of its own, never appended to the model's reply. */
function pushSystemNote(d: ConvState, text: string): boolean {
  const note = parseSystemNote(text);
  if (note.body === "" && note.tag === null) return false;
  d.items.splice(streamEnd(d), 0, { kind: "notice", id: d.nextId, level: note.level, text: note.body, system: { tag: note.tag } });
  d.nextId += 1;
  return true;
}

function tokenPair(v: unknown): TokenPair | null {
  const o = v as { inputTokens?: unknown; outputTokens?: unknown; cacheReadTokens?: unknown; cacheWriteTokens?: unknown } | null | undefined;
  if (!o || typeof o.inputTokens !== "number" || typeof o.outputTokens !== "number") return null;
  return {
    inputTokens: o.inputTokens,
    outputTokens: o.outputTokens,
    ...(typeof o.cacheReadTokens === "number" ? { cacheReadTokens: o.cacheReadTokens } : {}),
    ...(typeof o.cacheWriteTokens === "number" ? { cacheWriteTokens: o.cacheWriteTokens } : {}),
  };
}

/**
 * Whether two plans are the same as keryx wrote them: titles, keryx's own item ids and statuses. The ACP status folds
 * proposed/blocked into pending and skipped into completed, so comparing it alone would miss those writes.
 */
function samePlan(a: readonly PlanEntry[], b: readonly PlanEntry[]): boolean {
  return a.length === b.length && a.every((entry, i) => {
    const other = b[i]!;
    return entry.content === other.content && keryxPlanStatus(entry) === keryxPlanStatus(other) &&
      entry._meta?.keryx?.id === other._meta?.keryx?.id;
  });
}

/**
 * Apply one update to the draft. False only when the update certainly changed nothing; the branches
 * that replace a whole field (commands, config options, usage) report true without comparing. The plan branch
 * replaces the plan too and also reports true, but compares it to decide whether the plan's clock moves.
 */
function applyUpdate(d: ConvState, u: SessionUpdate, at: number): boolean {
  switch (u.sessionUpdate) {
    case TELEGRAM_SESSION: {
      const attachment = readTelegramAttachment(u.telegram, d.sessionId);
      if (!d.held || !attachment) return false;
      d.telegram = attachment;
      return true;
    }
    case TELEGRAM_TURN:
    case HUB_SHARE_TURN:
    // The assistant chat: keryx's own turn relaying a project's reply holds the chat busy, as any remote turn does.
    case PROJECT_REPLY_TURN: {
      const event = readRemoteTurn(u);
      if (!d.held || !event) return false;
      if (event.phase === "started") {
        if (d.remoteTurn) return false;
        d.remoteTurn = event.turn;
        d.turnStartedAt = at;
        return true;
      }
      // A `finished` with no turn of its own (its `started` never came, or named another turn) changes nothing.
      if (!d.remoteTurn || !sameRemoteTurn(d.remoteTurn, event.turn)) return false;
      d.remoteTurn = null;
      return true;
    }
    case HUB_SHARE: {
      const state = readHubShareState(u);
      if (!d.held || !state) return false;
      const share = d.hubShare ?? HUB_SHARE_IDLE;
      // A share that started answers the last command: what it said about a failure no longer holds. The note of a
      // command that is not over (held after a lost answer) is the window's to end, with the command.
      const note = share.pending || state === "off" ? share.note : null;
      if (share.state === state && share.note === note) return false;
      d.hubShare = { ...share, state, note };
      return true;
    }
    case SESSION_SYNC: {
      const sync = readSessionSyncState(u);
      if (!d.held || !sync || sameSessionSync(d.sessionSync, sync)) return false;
      d.sessionSync = sync;
      return true;
    }
    case "user_message_chunk": {
      const c = u as ChunkUpdate;
      // Desktop user text is added locally on send.
      if (!d.replaying && !d.remoteTurn && !(d.held && isTypedElsewhere(c._meta))) return false;
      const note = delegateNoteOf((u as { _meta?: unknown })._meta);
      const terminal = terminalNoteOf(c._meta);
      const parentTurn = (c._meta as { keryx?: { parentTurn?: number } } | undefined)?.keryx?.parentTurn;
      if (typeof parentTurn === "number" && Number.isSafeInteger(parentTurn) && parentTurn >= 0) d.parentTurn = parentTurn;
      else if (!note && !terminal && d.items.at(-1)?.kind !== "user") d.parentTurn++;
      if (note) return replayDelegateNote(d, note, replayDate(c._meta));
      if (terminal) {
        d.items.push({ ...terminal, kind: "terminalRun", id: d.nextId });
        d.nextId += 1;
        return true;
      }
      // The turn it starts is counted above; the line itself is keryx's, not the operator's: no bubble.
      if (isTerminalContinuation(c._meta)) return true;
      if (MEDIA_BLOCKS.has(c.content?.type)) return pushBlock(d, "user", c.content);
      // On a replay there is no live turn: the mark comes from what keryx stored with the message, for every source
      // the window can name. keryx stores it for Telegram today; a Hub mark is replayed once keryx stores that too.
      const stored = (c._meta as { keryx?: { source?: unknown } } | undefined)?.keryx?.source;
      const source = d.remoteTurn?.source ?? (isMessageSource(stored) ? stored : undefined);
      const messageId = c.messageId ?? (d.remoteTurn ? remoteTurnMessageId(d.remoteTurn) : undefined);
      return appendChunk(d, "user", blockText(c.content), messageId, source, source === "project" ? readProjectRequest(c._meta) : undefined);
    }
    case "agent_message_chunk": {
      const c = u as ChunkUpdate;
      if (MEDIA_BLOCKS.has(c.content?.type)) return pushBlock(d, "agent", c.content);
      const text = blockText(c.content);
      if (isSystemMeta(c._meta) || isLegacySystemText(text)) return pushSystemNote(d, text);
      return appendChunk(d, "agent", text, c.messageId);
    }
    case "agent_thought_chunk": {
      const c = u as ChunkUpdate;
      return appendChunk(d, "thought", blockText(c.content), c.messageId);
    }
    case "tool_call":
      return upsertTool(d, u as ToolCallFields, true, at);
    case "tool_call_update":
      return upsertTool(d, u as ToolCallFields, false, at);
    case "plan": {
      const entries = (u as { entries?: PlanEntry[] }).entries ?? [];
      // keryx re-sends an unchanged plan when a session loads: that is not progress, so the clock keeps running.
      if (!samePlan(d.plan, entries)) d.planUpdatedAt = at;
      d.plan = entries;
      return true;
    }
    case "available_commands_update":
      d.commands = (u as { availableCommands?: AvailableCommand[] }).availableCommands ?? [];
      return true;
    case "current_mode_update": {
      const id = (u as { currentModeId: string }).currentModeId;
      if (!d.modes || d.modes.currentModeId === id) return false;
      d.modes = { ...d.modes, currentModeId: id };
      return true;
    }
    case "config_option_update":
      d.configOptions = (u as { configOptions?: ConfigOption[] }).configOptions ?? [];
      return true;
    case "session_info_update": {
      const title = u.title;
      const titleChanged = (typeof title === "string" || title === null) && title !== d.title;
      if (titleChanged) d.title = title;
      const effort = sessionInfoEffort(u);
      if (!effort) return titleChanged;
      const model = modelOption(d.configOptions);
      if (!model || model._meta?.keryx?.reasoningEffort === effort) return titleChanged;
      const updated = { ...model, _meta: { ...model._meta, keryx: { ...model._meta?.keryx, reasoningEffort: effort } } };
      d.configOptions = d.configOptions.map(option => option === model ? updated : option);
      return true;
    }
    case "usage_update": {
      const x = u as { used?: number; size?: number; cost?: Usage["cost"]; _meta?: { keryx?: Record<string, unknown> } };
      const k = x._meta?.keryx;
      d.usage = {
        used: typeof x.used === "number" ? x.used : 0,
        size: typeof x.size === "number" ? x.size : 0,
        cost: x.cost,
        call: tokenPair(k?.call),
        turn: tokenPair(k?.turn) ?? d.usage?.turn ?? null,
        session: tokenPair(k?.session) ?? d.usage?.session ?? null,
      };
      // keryx sums the running turn's calls itself; the latest sum is that turn's.
      const turn = tokenPair(k?.turn);
      const opener = turnOpenerId(d.items);
      if (turn && opener !== null && !d.replaying) d.turnUsage = { ...d.turnUsage, [opener]: { ...turn, at } };
      return true;
    }
    default:
      return false; // an update kind this client does not know: ignore
  }
}

/** A batch of updates for one session in one render; the same conversation back when none of them changed anything. */
export function applyUpdates(conv: ConvState, updates: readonly QueuedUpdate[]): ConvState {
  if (updates.length === 0) return conv;
  // One copy of the item list per batch, however many updates it carries.
  const d: ConvState = { ...conv, items: conv.items.slice() };
  let changed = false;
  for (const q of updates) if (applyUpdate(d, q.update, q.at)) changed = true;
  return changed ? d : conv;
}

/**
 * The queued prompt to send now: the front one, once the session is idle (no turn, held, not replaying).
 * One per call: sending it makes the session busy again, so the next waits for that turn to end.
 */
export function pendingQueueSend(conv: ConvState, turnRunning: boolean): QueuedPrompt | null {
  if (conv.busy || conv.remoteTurn || conv.childWake || turnRunning || !conv.held || conv.replaying) return null;
  const first = conv.queue[0];
  // A paused queue sends nothing, except the assistant's stop text the operator confirmed at its front.
  if (conv.queuePaused && !first?.skipsPause) return null;
  return first && first.editDraft === undefined ? first : null;
}

// ---- the window -----------------------------------------------------------

/**
 * The window over one keryx connection. It keeps a conversation for every session it holds and routes
 * every update by its sessionId; which one is on screen is `shownId`, a local choice.
 */
export interface WindowState {
  phase: Phase;
  exit: { code: number | null; stderrTail: string } | null;
  profile: "shell" | "editor";
  agentVersion: string | null;
  /** keryx serves `_keryx/session_flags` and `_keryx/session_trash`. */
  canOrganize: boolean;
  /** Sessions the window holds, or held and was told it no longer holds (read-only). */
  convs: Readonly<Record<string, ConvState>>;
  /** A session/load in flight: its replay lands here, off screen, and moves to `convs` on success. */
  loading: Readonly<Record<string, ConvState>>;
  /** session/new requests in flight. */
  creating: number;
  shownId: string | null;
  sessions: SessionInfo[];
  banners: Banner[];
  nextBannerId: number;
}

export const initialState: WindowState = {
  phase: "starting",
  exit: null,
  profile: "editor",
  agentVersion: null,
  canOrganize: false,
  convs: {},
  loading: {},
  creating: 0,
  shownId: null,
  sessions: [],
  banners: [],
  nextBannerId: 1,
};

export type Action =
  /** Session updates coalesced into one render, each routed to the session it names. */
  | { t: "updates"; updates: readonly RoutedUpdate[] }
  | { t: "userSent"; sessionId: string; text: string; context?: import("./userPrompt").UserPromptContext; replaces?: number; sendId?: number; source?: "assistant" }
  /** session/prompt was rejected: flags the optimistic user item (`itemId`, default the last user item) as failed. */
  | { t: "userSendFailed"; sessionId: string; itemId?: number; sendId?: number; busyRefusal?: boolean }
  | { t: "notice"; sessionId: string; level: "info" | "warn" | "error"; text: string }
  | { t: "busy"; sessionId: string; busy: boolean; /** When the turn started (ms); stamps `turnStartedAt`. */ at?: number }
  | { t: "telegramStatus"; sessionId: string; previous: TelegramAttachment | null; value: TelegramAttachment }
  /**
   * A `hub on` / `hub off` command went out (`pending`), or was answered: `note` is its answer when it did not
   * do what was asked, null otherwise. The share's state itself only ever comes from keryx's updates.
   */
  | { t: "hubShareCommand"; sessionId: string; pending: true; command: HubShareDirection; note?: string | null }
  | { t: "hubShareCommand"; sessionId: string; pending: false; note?: string | null }
  /** A held command's backstop: the switch is free, the note stays as the user has it. */
  | { t: "hubShareFreed"; sessionId: string }
  | { t: "hubShareNoteDismissed"; sessionId: string }
  /** A command card; with `replaceId` it takes the place of that card (a view acting on itself). */
  /** `_keryx/delegate_result`: a terminal run's turn answer, shown in the session it was delegated from. */
  | { t: "delegateResult"; sessionId: string; runId: string; agentId: string; turn: number; text: string }
  /** A Run's run changed (flow 523): its card is added, or replaced in place (same runId). */
  | { t: "terminalRun"; sessionId: string; run: TerminalRunView }
  /**
   * Run results went to the agent in one prompt and its follow-up turn begins: their cards move to the
   * end, so the reply that streams in comes after them (as after a note on reload), and the turn is counted.
   */
  | { t: "terminalSent"; sessionId: string; runIds: readonly string[] }
  /** keryx stored nothing of a results prompt (busy, refused, wait): the turn `terminalSent` counted did not start. */
  | { t: "terminalUnsent"; sessionId: string }
  | { t: "command"; sessionId: string; card: Omit<CommandItem, "kind" | "id">; replaceId?: number }
  /** `front`: the prompt goes first and is sent even from a paused queue, whose pause holds the rest (the assistant's stop with a text). */
  | { t: "queueAdd"; sessionId: string; text: string; issueLaunchId?: string; resumeIssueQuestions?: true; source?: "assistant"; workOrigin?: string; incomingId?: string; front?: true }
  | { t: "queueEdit"; sessionId: string; id: number; edit: QueueEdit }
  | { t: "queueRemove"; sessionId: string; index: number }
  | { t: "queuePause"; sessionId: string; paused: boolean }
  /** The prompt at the front was sent. */
  | { t: "queueShift"; sessionId: string }
  /** Make entry `index` the next one sent. */
  | { t: "queueFront"; sessionId: string; index: number }
  /** A `_keryx/subagent` fleet event for the session it names. */
  | { t: "subagent"; sessionId: string; event: unknown; at?: number }
  /** `_keryx/child_wake`: keryx started a turn for child messages, did not (its cap), or (`finished`) the turn ended. */
  | { t: "childWake"; sessionId: string; pending: number; started: boolean; finished?: boolean }
  /** The session's task list, as `_keryx/tasks/list` returned it. */
  | { t: "tasks"; sessionId: string; tasks: readonly TaskInfo[] }
  | { t: "config"; sessionId: string; configOptions: ConfigOption[] }
  | { t: "creating"; delta: 1 | -1 }
  | { t: "created"; sessionId: string; modes?: SessionModeState | null; configOptions?: ConfigOption[] | null; show: boolean }
  | { t: "loadStart"; sessionId: string }
  | { t: "loadDone"; sessionId: string; archive?: readonly Subagent[]; modes?: SessionModeState | null; configOptions?: ConfigOption[] | null; pendingIssuePreparation?: boolean; interrupted?: boolean; show: boolean }
  | { t: "loadFailed"; sessionId: string }
  | { t: "issuePreparationPending"; sessionId: string; pending: boolean }
  /** Show a session the window already has: local, no request. */
  | { t: "show"; sessionId: string }
  | { t: "released"; sessionId: string }
  /** The connection is gone or restarting: every conversation stays visible, read-only. */
  | { t: "connectionReset" }
  | { t: "banner"; level: Banner["level"]; text: string }
  | { t: "clearBanners" }
  | { t: "dismissBanner"; id: number }
  | { t: "phase"; phase: Phase; exit?: WindowState["exit"] }
  | { t: "agent"; profile: "shell" | "editor"; version: string | null; canOrganize: boolean }
  | { t: "sessions"; sessions: SessionInfo[] }
  /** keryx stored new flags (archived, pinned) for a listed session. */
  | { t: "flags"; sessionId: string; flags: SessionFlags }
  /** The session went to the trash. */
  | { t: "removed"; sessionId: string };

function withConv(state: WindowState, sessionId: string, f: (c: ConvState) => ConvState): WindowState {
  const c = state.convs[sessionId];
  if (!c) return state;
  const next = f(c);
  return next === c ? state : { ...state, convs: { ...state.convs, [sessionId]: next } };
}

function without<T>(rec: Readonly<Record<string, T>>, key: string): Record<string, T> {
  const out = { ...rec };
  delete out[key];
  return out;
}

function routeUpdates(state: WindowState, updates: readonly RoutedUpdate[]): WindowState {
  const bySession = new Map<string, QueuedUpdate[]>();
  for (const u of updates) {
    const list = bySession.get(u.sessionId);
    if (list) list.push(u);
    else bySession.set(u.sessionId, [u]);
  }
  let convs = state.convs;
  let loading = state.loading;
  for (const [sid, list] of bySession) {
    const target = loading[sid] ?? convs[sid];
    // A session the window does not hold, or no longer holds, is not narrated into.
    if (!target || (!loading[sid] && !target.held)) continue;
    const next = applyUpdates(target, list);
    if (next === target) continue;
    if (loading[sid]) loading = { ...loading, [sid]: next };
    else convs = { ...convs, [sid]: next };
  }
  return convs === state.convs && loading === state.loading ? state : { ...state, convs, loading };
}

/**
 * A reload (after /compact or /rewind, a return to a session keryx released, a restart) keeps the cards of
 * the runs the window still tracks (flow 523): a replayed note of such a run shows the live card in the
 * note's place, marked with the note's kind (`inHistory`), and a run that can still change (starting,
 * running, waiting, or its tab still open: its exit and Show tab change it), unless it is "not sent", keeps
 * its card at the end, unmarked (`keptOnReload`). Any other card goes with the history it was in: a delivered
 * run's card comes back from keryx's note, as the history now has it, and a run that ended without
 * reaching the agent (closed, could not start, not sent) has no note, so it is not drawn again below newer
 * messages, nor brought back from a turn /rewind removed.
 */
function keepLiveRuns(loaded: ConvState, previous: readonly Item[]): ConvState {
  const live = new Map<string, TerminalRunItem>();
  for (const i of previous) if (i.kind === "terminalRun" && i.replayed !== true) live.set(i.runId, i);
  if (live.size === 0) return loaded;
  // keryx can hold two notes for one run (a "still running" snapshot, then its exit): the live card takes the
  // place of the newest one, and the older stays a replayed note.
  const newestNote = new Map<string, number>();
  loaded.items.forEach((i, n) => {
    if (i.kind === "terminalRun" && live.has(i.runId)) newestNote.set(i.runId, n);
  });
  const items = loaded.items.map((i, n): Item => {
    if (i.kind !== "terminalRun" || newestNote.get(i.runId) !== n) return i;
    const run = live.get(i.runId)!;
    live.delete(i.runId);
    return { ...run, id: i.id, inHistory: noteKindOf(i.state) };
  });
  let nextId = loaded.nextId;
  // At the end, in no note's place: a mark an earlier reload set does not hold here.
  for (const { inHistory: _earlierPlace, ...run } of live.values()) {
    if (keptOnReload(run)) items.push({ ...run, id: nextId++ });
  }
  return { ...loaded, items, nextId };
}

/** Detached children have no verified live runtime in this connection. */
function releaseConversation(c: ConvState, reason: LostReason): ConvState {
  if (!c.held && !c.busy) return c;
  // Nothing of a share outlives the hold: keryx ends it with the session, and a new connection shares nothing.
  // The sync state is keryx's report about a session it holds: a released session shows none until it is loaded again.
  return { ...c, held: false, busy: false, telegram: null, remoteTurn: null, childWake: null, hubShare: undefined, sessionSync: undefined, lostReason: c.held ? reason : c.lostReason,
    interrupted: c.interrupted || (reason === "connection" && c.busy),
    subagents: c.subagents.map(row => isActiveSubagent(row) ? { ...row, status: "unknown" } : row) };
}

/**
 * The share of a held session after its reload: keryx's state from the replay (`loaded`), with the pending command and
 * the note the window showed before it (`before`). A note with no command pending follows the state as in an update.
 */
function reloadedHubShare(loaded: HubShareView | undefined, before: HubShareView | undefined): HubShareView | undefined {
  if (!before || (!before.pending && before.note === null)) return loaded;
  const state = loaded?.state ?? HUB_SHARE_IDLE.state;
  if (before.pending) return { state, note: before.note, pending: true, command: before.command };
  return { state, note: state === "off" ? before.note : null, pending: false };
}

export function reducer(state: WindowState, a: Action): WindowState {
  switch (a.t) {
    case "updates":
      return routeUpdates(state, a.updates);
    case "userSent":
      // A "not sent" flag clears only when this send delivers that message again: an edit that names it (`replaces`),
      // or the same text sent again from the composer. An unrelated later message leaves it.
      return withConv(state, a.sessionId, (c) => ({
        ...c,
        parentTurn: c.parentTurn + 1,
        nextId: c.nextId + 1,
        items: [
          ...c.items.map((i) => {
            if (i.kind !== "user" || !i.failed) return i;
            if (a.replaces !== undefined ? i.id !== a.replaces : i.text !== a.text) return i;
            const { failed: _failed, ...rest } = i;
            return rest;
          }),
          { kind: "user", id: c.nextId, text: a.text, ...(a.context ? { context: a.context } : {}),
            ...(a.sendId === undefined ? {} : { sendId: a.sendId }), ...(a.source ? { source: a.source } : {}) },
        ],
      }));
    case "userSendFailed":
      return withConv(state, a.sessionId, (c) => {
        const at = a.sendId !== undefined
          ? c.items.findIndex(i => i.kind === "user" && i.sendId === a.sendId)
          : a.itemId !== undefined
          ? c.items.findIndex((i) => i.kind === "user" && i.id === a.itemId)
          : c.items.map((i) => i.kind).lastIndexOf("user");
        // A busy refusal proves this send failed, regardless of another turn's output.
        if (at < 0 || (!a.busyRefusal && c.items.slice(at + 1).some((i) => i.kind !== "user"))) return c;
        return { ...c, items: c.items.map((i, n) => (n === at && i.kind === "user" ? { ...i, failed: true } : i)) };
      });
    case "notice":
      return withConv(state, a.sessionId, (c) => ({
        ...c,
        nextId: c.nextId + 1,
        items: [...c.items, { kind: "notice", id: c.nextId, level: a.level, text: a.text }],
      }));
    case "command":
      return withConv(state, a.sessionId, (c) => {
        if (a.replaceId !== undefined && c.items.some((i) => i.kind === "command" && i.id === a.replaceId)) {
          return { ...c, items: c.items.map((i) => (i.kind === "command" && i.id === a.replaceId ? { ...a.card, kind: "command" as const, id: i.id } : i)) };
        }
        return { ...c, nextId: c.nextId + 1, items: [...c.items, { ...a.card, kind: "command", id: c.nextId }] };
      });
    case "delegateResult":
      return withConv(state, a.sessionId, (c) => ({
        ...c,
        nextId: c.nextId + 1,
        items: [...c.items, { kind: "delegate", id: c.nextId, runId: a.runId, agentId: a.agentId, turn: a.turn, text: a.text }],
      }));
    case "terminalRun":
      return withConv(state, a.sessionId, (c) => {
        // The live card, never a replayed note of the same run (keryx can hold a snapshot and its exit).
        const at = c.items.findIndex((i) => i.kind === "terminalRun" && i.runId === a.run.runId && i.replayed !== true);
        // A "not sent" card a reload dropped is not drawn again by a late update of the store (the process's
        // exit, the tab's close: the store holds such a run until its tab closes).
        if (at < 0 && a.run.state === "not-sent") return c;
        if (at < 0) return { ...c, nextId: c.nextId + 1, items: [...c.items, { ...a.run, kind: "terminalRun", id: c.nextId }] };
        // The store's view carries no place mark: the card keeps its own.
        return { ...c, items: c.items.map((i, n) => (n === at ? { ...a.run, kind: "terminalRun" as const, id: i.id, ...(i.kind === "terminalRun" && i.inHistory ? { inHistory: i.inHistory } : {}) } : i)) };
      });
    case "terminalSent":
      return withConv(state, a.sessionId, (c) => {
        const sent = new Set(a.runIds);
        // A card a reload put in its note's place stays there when keryx holds that note for this send already
        // (the same kind: a duplicate), so the agent's reply to the note follows it. Any other sent card goes to
        // the end, unmarked: keryx stores its result as a new note at the end, and the turn's reply follows it.
        // A replayed note is history and never moves.
        const moves = (i: Item): i is TerminalRunItem =>
          i.kind === "terminalRun" && sent.has(i.runId) && i.replayed !== true && i.inHistory !== noteKindOf(i.state);
        const cards = a.runIds
          .flatMap((id) => c.items.filter((i): i is TerminalRunItem => moves(i) && i.runId === id))
          .map(({ inHistory: _movedFrom, ...card }) => card);
        return { ...c, parentTurn: c.parentTurn + 1, items: [...c.items.filter((i) => !moves(i)), ...cards] };
      });
    case "terminalUnsent":
      return withConv(state, a.sessionId, (c) => (c.parentTurn > 0 ? { ...c, parentTurn: c.parentTurn - 1 } : c));
    case "queueAdd":
      return withConv(state, a.sessionId, c => {
        if (!a.text.trim() || (a.issueLaunchId && c.queue.some(prompt => prompt.issueLaunchId === a.issueLaunchId)) || (a.resumeIssueQuestions && c.queue.some(prompt => prompt.resumeIssueQuestions))) return c;
        const prompt: QueuedPrompt = { id: c.nextId, text: a.text, ...(a.issueLaunchId ? { issueLaunchId: a.issueLaunchId } : {}), ...(a.resumeIssueQuestions ? { resumeIssueQuestions: true as const } : {}),
          ...(a.source ? { source: a.source } : {}), ...(a.source && a.workOrigin !== undefined ? { workOrigin: a.workOrigin } : {}), ...(a.incomingId ? { incomingId: a.incomingId } : {}) };
        if (a.front) return { ...c, nextId: c.nextId + 1, queue: [{ ...prompt, skipsPause: true }, ...c.queue] };
        return { ...c, nextId: c.nextId + 1, queue: [...c.queue, prompt] };
      });
    case "queueEdit":
      return withConv(state, a.sessionId, (c) => {
        const index = c.queue.findIndex(entry => entry.id === a.id);
        const entry = c.queue[index];
        if (!entry || entry.issueLaunchId || entry.resumeIssueQuestions) return c;
        const queue = c.queue.slice();
        if (a.edit === "begin") {
          if (entry.editDraft !== undefined) return c;
          queue[index] = { ...entry, editDraft: entry.text };
        } else {
          const { editDraft, ...original } = entry;
          if (editDraft === undefined) return c;
          if (typeof a.edit === "object") queue[index] = { ...entry, editDraft: a.edit.draft };
          else if (a.edit === "cancel") queue[index] = original;
          else if (editDraft.trim()) {
            // Reworded by the operator, the text is no longer the assistant's: its mark goes.
            const { source: _assistant, workOrigin: _origin, ...operator } = original;
            queue[index] = editDraft === original.text ? original : { ...operator, text: editDraft };
          }
          else return c;
        }
        return { ...c, queue };
      });
    case "queueRemove":
      return withConv(state, a.sessionId, c => {
        if (a.index < 0 || a.index >= c.queue.length) return c;
        const queue = c.queue.filter((_, i) => i !== a.index);
        return { ...c, queue, queuePaused: queue.length > 0 && c.queuePaused };
      });
    case "queuePause":
      return withConv(state, a.sessionId, c => (Boolean(c.queuePaused) === a.paused ? c : { ...c, queuePaused: a.paused }));
    case "queueShift":
      return withConv(state, a.sessionId, (c) => (c.queue.length ? { ...c, queue: c.queue.slice(1) } : c));
    case "queueFront":
      return withConv(state, a.sessionId, (c) => {
        if (a.index < 0 || a.index >= c.queue.length) return c;
        const picked = c.queue[a.index]!;
        return { ...c, queue: [picked, ...c.queue.filter((_, i) => i !== a.index)], queuePaused: false };
      });
    case "subagent":
      return withConv(state, a.sessionId, (c) => {
        const next = applySubagentEvent(c.subagents, a.event, { startedAt: a.at, turn: c.parentTurn });
        return next === c.subagents ? c : { ...c, subagents: next };
      });
    case "childWake":
      return withConv(state, a.sessionId, (c) => {
        if (a.finished) return c.childWake ? { ...c, childWake: null } : c;
        if (!c.held) return c;
        const n = a.pending;
        const text = a.started
          ? `keryx started a turn for ${n === 1 ? "a message" : `${n || "the"} messages`} from child agents.`
          : wakeNotice({ sessionId: a.sessionId, pending: n, started: false });
        return {
          ...c,
          ...(a.started ? { childWake: { pending: n } } : {}),
          nextId: c.nextId + 1,
          items: [...c.items, { kind: "notice", id: c.nextId, level: "info", text }],
        };
      });
    case "tasks":
      return withConv(state, a.sessionId, (c) => ({ ...c, tasks: a.tasks }));
    case "busy":
      // A turn this client starts supersedes a wake mark whose end keryx never announced; a turn that
      // ends (or a refused send) leaves a running wake turn marked.
      return withConv(state, a.sessionId, (c) => (c.busy === a.busy ? c
        : { ...c, busy: a.busy, ...(a.busy && { childWake: null }), ...(a.busy && { interrupted: false }), ...(a.busy && a.at !== undefined ? { turnStartedAt: a.at } : {}) }));
    case "telegramStatus":
      return withConv(state, a.sessionId, (c) => c.held && (c.telegram ?? null) === a.previous ? { ...c, telegram: a.value } : c);
    case "hubShareCommand":
      return withConv(state, a.sessionId, (c) => {
        if (!c.held) return c;
        const share = c.hubShare ?? HUB_SHARE_IDLE;
        const note = a.note ?? null;
        const command = a.pending ? a.command : undefined;
        if (share.pending === a.pending && share.note === note && (share.pending ? share.command : undefined) === command) return c;
        return { ...c, hubShare: { state: share.state, note, ...(a.pending ? { pending: true, command: a.command } : { pending: false }) } };
      });
    case "hubShareFreed":
      return withConv(state, a.sessionId, (c) => (c.hubShare?.pending
        ? { ...c, hubShare: { state: c.hubShare.state, note: c.hubShare.note, pending: false } } : c));
    case "hubShareNoteDismissed":
      return withConv(state, a.sessionId, (c) => (c.hubShare?.note ? { ...c, hubShare: { ...c.hubShare, note: null } } : c));
    case "config":
      return withConv(state, a.sessionId, (c) => ({ ...c, configOptions: a.configOptions }));
    case "creating":
      return { ...state, creating: Math.max(0, state.creating + a.delta) };
    case "created": {
      const conv = newConv(a.sessionId, { replaying: false, modes: a.modes, configOptions: a.configOptions });
      return { ...state, convs: { ...state.convs, [a.sessionId]: conv }, shownId: a.show ? a.sessionId : state.shownId };
    }
    case "loadStart": {
      // A reload (after /compact or /rewind, or of a session the window held) starts from the plan the window
      // already shows, so keryx's re-send of that plan after the load compares equal and its clock keeps running.
      const held = state.convs[a.sessionId];
      const fresh = newConv(a.sessionId, { replaying: true });
      const conv = held ? { ...fresh, plan: held.plan, planUpdatedAt: held.planUpdatedAt, turnStartedAt: held.turnStartedAt } : fresh;
      return { ...state, loading: { ...state.loading, [a.sessionId]: conv } };
    }
    case "loadDone": {
      const replayed = state.loading[a.sessionId];
      if (!replayed) return state;
      const held = state.convs[a.sessionId];
      const loaded = keepLiveRuns(replayed, held?.items ?? []);
      const subagents = mergeArchivedSubagents(loaded.subagents, held?.subagents ?? a.archive ?? []);
      const parentTurn = Math.max(loaded.parentTurn, held?.parentTurn ?? 0, ...(a.archive ?? []).map(row => row.turn ?? 0));
      let replayedTurn: ConvState["replayedTurn"];
      if (parentTurn > loaded.parentTurn) {
        const current = new Set(loaded.subagents.filter(agent => agent.turn === loaded.parentTurn).map(agent => agent.id));
        replayedTurn = { archiveTurn: parentTurn, members: new Map(subagents.map(agent => [agent.id, current.has(agent.id)])) };
      }
      // A reload is not a release: the window's command for the session is still not over, so the switch stays
      // pending with its note. The state is the one keryx re-sent during the load.
      const share = held?.held ? reloadedHubShare(loaded.hubShare, held.hubShare) : loaded.hubShare;
      const conv: ConvState = {
        ...loaded,
        replaying: false,
        held: true,
        lostReason: null,
        pendingIssuePreparation: a.pendingIssuePreparation,
        interrupted: a.interrupted,
        // A reload (after /compact or /rewind) keeps what the window itself holds.
        queue: held?.queue ?? [],
        queuePaused: held?.queuePaused,
        nextId: Math.max(loaded.nextId, held?.nextId ?? 0),
        subagents, parentTurn, replayedTurn,
        tasks: held?.tasks ?? [],
        ...(share ? { hubShare: share } : {}),
        modes: a.modes ?? loaded.modes,
        configOptions: a.configOptions ?? loaded.configOptions,
      };
      return {
        ...state,
        loading: without(state.loading, a.sessionId),
        convs: { ...state.convs, [a.sessionId]: conv },
        shownId: a.show ? a.sessionId : state.shownId,
      };
    }
    case "loadFailed":
      // The view, and any read-only copy of the session, stay as they were.
      return state.loading[a.sessionId] ? { ...state, loading: without(state.loading, a.sessionId) } : state;
    case "show":
      return state.convs[a.sessionId] && state.shownId !== a.sessionId ? { ...state, shownId: a.sessionId } : state;
    case "released":
      return withConv(state, a.sessionId, (c) => releaseConversation(c, "idle-cap"));
    case "issuePreparationPending":
      return withConv(state, a.sessionId, (c) => ({ ...c, pendingIssuePreparation: a.pending }));
    case "connectionReset": {
      const convs: Record<string, ConvState> = {};
      for (const [sid, c] of Object.entries(state.convs)) convs[sid] = releaseConversation(c, "connection");
      return { ...state, convs, loading: {}, creating: 0 };
    }
    case "banner":
      return {
        ...state,
        nextBannerId: state.nextBannerId + 1,
        banners: [...state.banners.filter((b) => b.text !== a.text), { id: state.nextBannerId, level: a.level, text: a.text }],
      };
    case "clearBanners":
      return state.banners.length === 0 ? state : { ...state, banners: [] };
    case "dismissBanner":
      return { ...state, banners: state.banners.filter((b) => b.id !== a.id) };
    case "phase":
      return { ...state, phase: a.phase, exit: a.exit ?? null };
    case "agent":
      return { ...state, profile: a.profile, agentVersion: a.version, canOrganize: a.canOrganize };
    case "sessions":
      return { ...state, sessions: a.sessions };
    case "flags":
      return {
        ...state,
        // New flags replace the old ones; the message count keryx listed stays.
        sessions: state.sessions.map((s) => {
          if (s.sessionId !== a.sessionId) return s;
          const count = s._meta?.keryx?.messageCount;
          return { ...s, _meta: { ...s._meta, keryx: count === undefined ? a.flags : { ...a.flags, messageCount: count } } };
        }),
      };
    case "removed": {
      // Moved to the trash: gone from the list and the window. The shown one leaves nothing shown.
      const { [a.sessionId]: _gone, ...convs } = state.convs;
      return {
        ...state,
        convs,
        loading: without(state.loading, a.sessionId),
        sessions: state.sessions.filter((s) => s.sessionId !== a.sessionId),
        shownId: state.shownId === a.sessionId ? null : state.shownId,
      };
    }
  }
}

// ---- what the UI reads ----------------------------------------------------

/** The sidebar's marks for one session the window has. */
export interface SessionMark {
  busy: boolean;
  /** A permission or ask_user dialog waits for the user. */
  waiting: boolean;
  waitingFor?: WaitingFor;
  held: boolean;
  lostReason: LostReason | null;
  title: string | null;
  /** Running subagents plus running tasks. */
  running: number;
  /** Observed native and external children of the held session. */
  subagents: readonly Subagent[];
}

/** The shown session flattened with the window's own fields: what SessionView and App render. */
export interface SessionState {
  phase: Phase;
  exit: WindowState["exit"];
  profile: "shell" | "editor";
  agentVersion: string | null;
  /** keryx serves `_keryx/session_flags` and `_keryx/session_trash`. */
  canOrganize: boolean;
  sessions: SessionInfo[];
  banners: Banner[];
  sessionId: string | null;
  items: Item[];
  busy: boolean;
  telegram?: TelegramAttachment | null;
  /** The shown session's Team Hub share; absent while it is off and nothing was asked. */
  hubShare?: HubShareView;
  /** How the copy of the shown session's history to the Team Hub stands; absent until keryx reports it. */
  sessionSync?: SessionSyncView;
  replaying: boolean;
  /** The shown session is still held by keryx; false means read-only until it is reopened. */
  held: boolean;
  lostReason: LostReason | null;
  pendingIssuePreparation?: boolean;
  interrupted?: boolean;
  commands: AvailableCommand[];
  modes: SessionModeState | null;
  configOptions: ConfigOption[];
  plan: PlanEntry[];
  planUpdatedAt: number | null;
  parentTurn: number;
  replayedTurnMembers?: ReadonlyMap<string, boolean>;
  turnStartedAt: number | null;
  usage: Usage | null;
  /** The shown session's per-turn tokens (`ConvState.turnUsage`). */
  turnUsage?: Readonly<Record<number, TurnUsage>>;
  title: string | null;
  queue: QueuedPrompt[];
  queuePaused?: boolean;
  subagents: readonly Subagent[];
  tasks: readonly TaskInfo[];
  /** A session/new or session/load is in flight. */
  opening: boolean;
  /** Session ids whose session/load is in flight. */
  loadingIds: readonly string[];
}

const NO_ITEMS: Item[] = [];
const NO_COMMANDS: AvailableCommand[] = [];
const NO_CONFIG: ConfigOption[] = [];
const NO_PLAN: PlanEntry[] = [];
const NO_QUEUE: QueuedPrompt[] = [];

export function shownView(w: WindowState): SessionState {
  const c = w.shownId ? w.convs[w.shownId] : undefined;
  const loadingIds = Object.keys(w.loading);
  return {
    phase: w.phase,
    exit: w.exit,
    profile: w.profile,
    agentVersion: w.agentVersion,
    canOrganize: w.canOrganize,
    sessions: w.sessions,
    banners: w.banners,
    sessionId: c?.sessionId ?? null,
    items: c?.items ?? NO_ITEMS,
    busy: (c?.busy ?? false) || !!c?.remoteTurn || !!c?.childWake,
    ...(c?.telegram ? { telegram: c.telegram } : {}),
    ...(c?.hubShare ? { hubShare: c.hubShare } : {}),
    ...(c?.sessionSync ? { sessionSync: c.sessionSync } : {}),
    replaying: c?.replaying ?? false,
    held: c?.held ?? false,
    lostReason: c?.lostReason ?? null,
    ...(c?.pendingIssuePreparation ? { pendingIssuePreparation: true } : {}),
    ...(c?.interrupted ? { interrupted: true } : {}),
    commands: c?.commands ?? NO_COMMANDS,
    modes: c?.modes ?? null,
    configOptions: c?.configOptions ?? NO_CONFIG,
    plan: c?.plan ?? NO_PLAN,
    planUpdatedAt: c?.planUpdatedAt ?? null,
    parentTurn: c?.parentTurn ?? 0,
    replayedTurnMembers: c && c.replayedTurn?.archiveTurn === c.parentTurn ? c.replayedTurn.members : undefined,
    turnStartedAt: c?.turnStartedAt ?? null,
    usage: c?.usage ?? null,
    ...(c?.turnUsage ? { turnUsage: c.turnUsage } : {}),
    title: c?.title ?? null,
    queue: c?.queue ?? NO_QUEUE,
    ...(c?.queuePaused ? { queuePaused: true } : {}),
    subagents: c?.subagents ?? NO_SUBAGENTS,
    tasks: c?.tasks ?? NO_TASKS,
    opening: w.creating > 0 || loadingIds.length > 0,
    loadingIds,
  };
}

/** Running subagents plus running tasks of one session. */
export function activityCount(c: Pick<ConvState, "subagents" | "tasks">): number {
  return runningSubagents(c.subagents) + c.tasks.filter((t) => t.status === "running").length;
}

/** Marks for every session the window has, for the sidebar. */
export function sessionMarks(w: WindowState, waiting: ReadonlyMap<string, WaitingFor>): Record<string, SessionMark> {
  const out: Record<string, SessionMark> = {};
  for (const [sid, c] of Object.entries(w.convs)) {
    const waitingFor = waiting.get(sid);
    out[sid] = {
      busy: c.busy || !!c.remoteTurn || !!c.childWake, waiting: !!waitingFor, waitingFor, held: c.held,
      lostReason: c.lostReason, title: c.title, running: activityCount(c), subagents: c.held ? c.subagents : NO_SUBAGENTS,
    };
  }
  return out;
}
