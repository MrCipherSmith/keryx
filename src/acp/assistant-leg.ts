// The seam between an ACP session and the operator assistant (flow 540, task T6, plan A1.1).
//
// A session that opted in gains one more leg in the races the server already runs: the permission
// race (`raceProjectedApproval`) and the `_keryx/ask_user` question. The leg hands the request to the
// assistant's inbox (src/assistant/broker.ts) and resolves when the OPERATOR's answer arrives there.
// In this phase the assistant never answers by itself, so the leg is one more place a human can answer
// from, next to the desktop and Telegram legs. It says nothing at a deadline or on any failure, and the
// human legs carry on exactly as they did.
//
// Desktop app sessions (the `shell` profile) are also relayed by the `relayDesktopSessions` setting.
// Otherwise opt-in is a flag, `KERYX_ASSISTANT=1`, read ONCE when the server starts (one ACP server serves one
// client connection, so this is per connection and, in practice, per session). A session without it
// gets `createAssistantSeam() === undefined`: the server builds no leg, makes no call into the
// assistant and touches no file of it. The race is then the code that was there before.
//
// What a leg may claim: for a permission, `allow_once` or `reject_once` only (the race enforces it, a
// remote answer can never reach `allow_always`). For a question: Allow selects the single recommended
// option the Telegram message named (never for a floor class, never when not exactly one is recommended);
// Deny is the question's cancel (`ASK_USER_CANCEL`); Other text names an option by id or label, or is an
// own answer when the question allows one. These are the same rules the buttons and the press check use
// (src/assistant/escalation.ts `askAllowTarget`, `matchAskText`), so an answer recorded as given is an
// answer the session acts on. Anything else is not claimed.
//
// A row the session settled elsewhere is closed `dropped` here and journaled (`journalDropped`), like
// every other way a row leaves the assistant's hands; the assistant takes the buttons away on its next
// poll. The session is the only writer that knows the race settled, so the drop is written here.
//
// The relay (flow 541, R22). A session of the `assistant` profile is the assistant's own chat. The server
// builds its seam with `asker: "assistant-chat"` (`assistantSeamOptionsFor`), which needs no
// `KERYX_ASSISTANT` flag. Its rows carry the asker and classify as `self-request`, a floor class, so the
// assistant posts them to its Telegram topic as they are, without a model call, and never answers them.
// When the relay cannot reach the operator (the assistant process is not running, or its Telegram is not
// configured) the leg says nothing at once and writes nothing: only the chat card decides, and the
// assistant records no allow and no deny (R6). When the chat card answers first, the row is closed
// `dropped` with the reason `answered-in-chat`, and the assistant edits the Telegram message into its
// answered state on its next poll (src/assistant/callbacks.ts).

import { randomBytes } from "node:crypto";
import type { ApprovalMeta } from "../commands/agent";
import { ASSISTANT_MAY_NOT_ANSWER, askViaAssistant, type AskViaAssistantResult } from "../assistant/answer-provider";
import { resolveRequest } from "../assistant/broker";
import { classifyRequest } from "../assistant/classifier";
import { summarizeEdit } from "../assistant/diff-summary";
import { askAllowTarget, askArgsOf, hasHiddenChars, matchAskText } from "../assistant/escalation";
import { loadAssistantConfig } from "../assistant/config";
import { journalDropped } from "../assistant/journal";
import { editTargets } from "../assistant/edit-paths";
import { redactSensitiveLines } from "../security/service";
import { assistantRelayAvailable } from "../assistant/telegram-runtime";
import { ANSWERED_CONFIRMED_IN_CHAT_REASON, ANSWERED_IN_CHAT_REASON, ANSWERED_IN_DESKTOP_REASON, ASSISTANT_CHAT_ASKER, CLOSED_UNANSWERED_REASON, REQUEST_ARGS_MAX, SETTLED_BY_SESSION_REASON, type AssistantAsker, type AssistantRequest, type EditSummary } from "../assistant/types";
import { ASK_USER_CANCEL, type AskUserAnswer, type AskUserRequest } from "../lib/ask-user-contract";
import { switchIsOn } from "../lib/switch-value";
import { toolKindFor } from "./agent-io";
import type { AcpToolKind } from "./protocol";
import type { AcpProfile } from "./profile";

export const ASSISTANT_ENV_FLAG = "KERYX_ASSISTANT";

/**
 * The abort reason a race gives the assistant leg when the desktop's own card (the chat card) answered the
 * request. Any other abort (a cancel, a turn end, an answer given through the assistant) carries none.
 */
export const DESKTOP_ANSWERED = "desktop-answered";
/** The abort reason when the desktop's own card ended first with no answer (a decline, a timed-out wait, a turn end). */
export const DESKTOP_UNANSWERED = "desktop-unanswered";

export interface AcpAssistantOptions {
  /** Test seam for the environment the flag is read from. `process.env` otherwise. */
  readonly env?: Record<string, string | undefined>;
  /** Test seam for the assistant directory seam (`keryxConfigDir(dir)`). */
  readonly dir?: string;
  /** Test seam: how long a leg waits. The assistant's configured deadline otherwise. */
  readonly deadlineMs?: number;
  readonly pollMs?: number;
  /** Test seam: whether the pid in `assistant.pid` is a running assistant process. */
  readonly processIsAlive?: (pid: number) => boolean;
  /**
   * Set by the server for the `assistant` profile only (`assistantSeamOptionsFor`): the session is the
   * assistant's own chat. Builds the relay seam without the flag; every row carries this asker.
   */
  readonly asker?: AssistantAsker;
  /**
   * Set by the server for the `shell` profile (the desktop app): without the flag its requests are relayed when the
   * `relayDesktopSessions` setting is on and the relay can reach the operator, both read per request.
   */
  readonly desktop?: true;
  /** Test seam: whether the relay can reach the operator now. `assistantRelayAvailable(dir)` otherwise. */
  readonly relayAvailable?: () => boolean;
  /**
   * Assistant profile: how long a permission ask waits inside a turn a driven project session's request started,
   * before it is denied and the operator told. `KERYX_ASSISTANT_PERMISSION_WAIT_SEC` (in `env`), else 5 minutes.
   */
  readonly permissionWaitMs?: number;
  /**
   * Assistant profile: how long one Telegram message handed to the app (`_keryx/assistant/incoming`) may wait for the
   * app's answer before the hand-off is withdrawn and the message stays in the inbox for the next try. 30 s by default.
   */
  readonly incomingDeliverTimeoutMs?: number;
  /**
   * Assistant profile: how long a project's follow-up waits after a turn ends before it takes the session, so a
   * message the app queued meanwhile goes first. 1.5 s by default.
   */
  readonly followUpGraceMs?: number;
}

/** The env variable that sets the permission wait of a project request's turn, in seconds. */
export const PERMISSION_WAIT_ENV = "KERYX_ASSISTANT_PERMISSION_WAIT_SEC";
export const DEFAULT_PERMISSION_WAIT_MS = 5 * 60_000;
/** The bounds the env variable is held to: a wait under a second denies before anyone can look, one over a day is no bound. */
export const PERMISSION_WAIT_MIN_MS = 1_000;
export const PERMISSION_WAIT_MAX_MS = 24 * 60 * 60_000;
export const DEFAULT_FOLLOW_UP_GRACE_MS = 1_500;
export const DEFAULT_INCOMING_DELIVER_TIMEOUT_MS = 30_000;

/**
 * The permission wait of a turn nobody watches in the app: the option, else the env variable (seconds > 0, held to
 * [1 s, 24 h]), else 5 min.
 */
export function permissionWaitMsOf(options: AcpAssistantOptions = {}): number {
  if (options.permissionWaitMs !== undefined) return options.permissionWaitMs;
  const raw = (options.env ?? process.env)[PERMISSION_WAIT_ENV]?.trim();
  const seconds = raw === undefined || raw === "" ? Number.NaN : Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_PERMISSION_WAIT_MS;
  return Math.min(PERMISSION_WAIT_MAX_MS, Math.max(PERMISSION_WAIT_MIN_MS, Math.round(seconds * 1000)));
}

/** A permission wait as the chat note says it: whole seconds under a minute, whole minutes from a minute on. */
export function permissionWaitText(ms: number): string {
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} s`;
  return `${Math.round(ms / 60_000)} min`;
}

/** The timers a permission wait runs on; the real ones by default, a recording pair in tests. */
export interface PermissionWaitTimers<H> {
  set(fire: () => void, ms: number): H;
  clear(handle: H): void;
}

const REAL_TIMERS: PermissionWaitTimers<ReturnType<typeof setTimeout>> = {
  set: (fire, ms) => {
    const handle = setTimeout(fire, ms);
    // A wait must never keep the process alive on its own.
    handle.unref?.();
    return handle;
  },
  clear: (handle) => clearTimeout(handle),
};

/**
 * One permission ask of a project request's turn, raced against its wait. `ask` records its own client request id
 * in `own` once minted; on expiry only that request is closed (`closeOwn`): the turn's other open requests (another
 * ask, an ask_user, a project send) are not this ask's to close. The timer is cleared on every exit, a throw included.
 */
export async function raceWithPermissionWait<T, H = ReturnType<typeof setTimeout>>(input: {
  readonly ms: number;
  readonly ask: (own: { requestId?: string }) => Promise<T>;
  readonly closeOwn: (requestId: string) => void;
  readonly timedOut: () => void;
  readonly timers?: PermissionWaitTimers<H>;
}): Promise<T | undefined> {
  // The default pair's handle type is the real one; a caller that passes its own pair names its own.
  const timers = (input.timers ?? REAL_TIMERS) as PermissionWaitTimers<H>;
  let timer: H | undefined;
  try {
    const expired = new Promise<"expired">((resolve) => {
      timer = timers.set(() => resolve("expired"), input.ms);
    });
    const own: { requestId?: string } = {};
    const asked = input.ask(own);
    const first = await Promise.race([asked, expired]);
    if (first !== "expired") return first;
    if (own.requestId !== undefined) input.closeOwn(own.requestId);
    void asked.catch(() => undefined);
    input.timedOut();
    return undefined;
  } finally {
    if (timer !== undefined) timers.clear(timer);
  }
}

/** The seam options the server uses for a connection of `profile`: the assistant profile is the relay, `shell` is the desktop app. */
export function assistantSeamOptionsFor(profile: AcpProfile, options: AcpAssistantOptions = {}): AcpAssistantOptions {
  if (profile === "assistant") return { ...options, asker: ASSISTANT_CHAT_ASKER };
  return profile === "shell" ? { ...options, desktop: true } : options;
}

export function assistantOptedIn(env: Record<string, string | undefined>): boolean {
  return switchIsOn(env[ASSISTANT_ENV_FLAG]);
}

/** `KERYX_ASSISTANT=0`: this process relays nothing, whatever the setting says. */
export function assistantOptedOut(env: Record<string, string | undefined>): boolean {
  const value = env[ASSISTANT_ENV_FLAG]?.trim().toLowerCase();
  return value === "0" || value === "false" || value === "off";
}

let turnCounter = 0;
const turnRefs = new WeakMap<object, string>();
/** A stable reference to "this turn of this session", for `sessionStateRef`: a new turn is a new state. */
export function stateRefOf(sessionId: string, turn: object | undefined): string {
  if (turn === undefined) return `${sessionId}:idle`;
  let ref = turnRefs.get(turn);
  if (ref === undefined) {
    turnCounter += 1;
    ref = `${sessionId}:turn-${turnCounter}`;
    turnRefs.set(turn, ref);
  }
  return ref;
}

export interface ApprovalLegContext {
  sessionId: string;
  project: string;
  sessionName?: string | undefined;
  /** What the session's current turn was asked to do; display only. */
  sessionTask?: string | undefined;
  tool: string;
  /** What kind of call it is, for a `tool` that is not one of keryx's own (a child agent's). */
  kind?: AcpToolKind;
  input: string;
  meta?: ApprovalMeta;
  /** The call belongs to work that began with a message from outside: only the operator answers it. */
  operatorOnly?: true;
  /** The call belongs to work the owner asked the assistant for with their own Telegram message. */
  ownerAsked?: true;
  reason: string;
  stateRef: string;
  /** Registry on (ADR-0001): the record of the session's own request for this call; the row is linked to it. */
  registryId?: () => string | undefined;
  /** Registry on: who answered through the broker and where, told just before the leg claims the decision. */
  onAnswered?: (actor: RegistryAnswerActor) => void;
}

/** `choice`: the operator pressed the card's second yes (`ApprovalMeta.cardChoice`). */
export type ApprovalLeg = (signal: AbortSignal, claim: (answer: { decision: "allow" | "deny"; choice?: true }) => boolean) => void;

export interface AskLegContext {
  sessionId: string;
  project: string;
  sessionName?: string | undefined;
  /** What the session's current turn was asked to do; display only. */
  sessionTask?: string | undefined;
  request: AskUserRequest;
  stateRef: string;
  /** Registry on (ADR-0001): the record of the session's own question; the row is linked to it. */
  registryId?: () => string | undefined;
  /** Registry on: who answered through the broker and where, told just before the leg yields the answer. */
  onAnswered?: (actor: RegistryAnswerActor) => void;
}

/** Who settled a request and where, as the request registry records it. */
export interface RegistryAnswerActor {
  readonly by: string;
  readonly where: string;
}

/**
 * Where a broker answer was given, as a registry transition: the operator in Telegram, in Keryx Desktop's Status
 * panel, or through the assistant chat's confirmation card; the assistant chat on its own. The broker's resolution
 * names the place (`reason`); an answer that names none is recorded as given through the assistant.
 */
export function brokerAnswerActor(result: { decidedBy: "operator" | "assistant"; via?: string }): RegistryAnswerActor {
  if (result.decidedBy === "assistant") return { by: "assistant", where: "assistant-chat" };
  if (result.via === "telegram") return { by: "owner", where: "telegram" };
  if (result.via === ANSWERED_IN_DESKTOP_REASON) return { by: "owner", where: "desktop" };
  if (result.via === ANSWERED_CONFIRMED_IN_CHAT_REASON) return { by: "owner", where: "assistant-chat" };
  return { by: "owner", where: "assistant" };
}

/** The registry id a row carries, when the session linked one. */
function registryField(registryId: (() => string | undefined) | undefined): { registryId?: string } {
  const id = registryId?.();
  return id === undefined ? {} : { registryId: id };
}

export interface AssistantSeam {
  approvalLeg(context: ApprovalLegContext): ApprovalLeg;
  askLeg(context: AskLegContext): (signal: AbortSignal) => Promise<AskUserAnswer | undefined>;
}

/** Titles a session has before it is named; they say nothing to the operator. */
const UNNAMED_TITLES: ReadonlySet<string> = new Set(["", "New session", "Untitled session", "Untitled"]);

/**
 * The session title as the row's display name. A title holding something secret-shaped is left out: the
 * broker refuses a whole row that does, and the request matters more than its name.
 */
function sessionNameField(title: string | undefined): { sessionName?: string } {
  const name = clip(title?.trim() ?? "", 200);
  return UNNAMED_TITLES.has(name) || redactSensitiveLines(name) !== name ? {} : { sessionName: name };
}

/** Longest {@link AssistantRequest.ownerRisk} a row carries, in characters. */
const OWNER_RISK_MAX = 300;

/** Longest task text a card carries, in characters. */
export const SESSION_TASK_MAX = 280;

const taskLine = (task: string | undefined): string => redactSensitiveLines(task ?? "").replace(/\s+/g, " ").trim();

/** Whether `sessionTaskField` cuts `task`: the field alone cannot tell, since a text may end with an ellipsis of its own. */
export const sessionTaskClipped = (task: string): boolean => taskLine(task).length > SESSION_TASK_MAX;

/**
 * The turn's prompt as a short "working on" line: redacted, whitespace collapsed, clipped with an ellipsis.
 * Left out when nothing is left. Display only; it never reaches the model proposal.
 */
/** The `sessionTask` a row raised in a turn started by `task` carries (exported: the assistant chat matches it). */
export function sessionTaskField(task: string | undefined): { sessionTask?: string } {
  const text = taskLine(task);
  if (text.length === 0) return {};
  return { sessionTask: text.length > SESSION_TASK_MAX ? `${text.slice(0, SESSION_TASK_MAX - 1).trimEnd()}…` : text };
}

/**
 * The paths an edit call names (`apply_patch`'s diff targets, or a `path`, `file_path` or `paths` argument), so the
 * classifier can tell an edit inside the project (`project-write`) from one it cannot place (`unknown`). A call whose
 * input names none gives none.
 */
export function editPathsField(input: string): { paths?: string[] } {
  const paths = editTargets(input);
  return paths.length > 0 ? { paths } : {};
}

/**
 * What the relayed row shows as the call's arguments. A call with an operator card (`ApprovalMeta.card`, e.g. the
 * assistant chat's `project_request_answer`) shows the card's lines first, as Keryx Desktop does, then the raw input:
 * the operator answering in Telegram confirms the same text as on Desktop, not a bare `{"requestId":…,"option":"2"}`.
 * A row that no longer parses as the call's input fails closed in every check that reads it (`assistantMayAnswer`).
 */
/**
 * Tools whose card already shows every argument whole (ADR-0006): the call's JSON would only repeat them, and could push
 * a card that fits a message over its limit, which takes Allow away.
 */
const CARD_SHOWS_CALL: ReadonlySet<string> = new Set(["preference_save", "preference_remove", "errand_start"]);

function relayedArgs(context: ApprovalLegContext): string {
  const card = context.meta?.card;
  if (card === undefined || card.length === 0) return context.input;
  if (CARD_SHOWS_CALL.has(context.tool)) return card.join("\n");
  return [...card, "", `Call: ${context.tool} ${context.input}`].join("\n");
}

/** A patch too long for the row is summarised here, where it is still whole; a row that holds all of it needs no copy. */
function editSummaryField(context: ApprovalLegContext): { edit?: EditSummary } {
  if (relayedArgs(context).length <= REQUEST_ARGS_MAX) return {};
  const edit = summarizeEdit(context.tool, context.input, hasHiddenChars);
  return edit === undefined ? {} : { edit };
}

/**
 * A request id from random bytes: `ast` and two letters (a-p) per byte, at most 40 bytes of `[A-Za-z0-9_-]` (store.ts).
 * It holds no digit: about one hex id in 8,000 read as a card number, so the inbox refused the whole request
 * (`secret-in-request`) and it never reached the operator.
 */
export function requestIdFrom(bytes: Uint8Array): string {
  const letter = (nibble: number): string => String.fromCharCode(97 + nibble);
  return `ast${Array.from(bytes, (byte) => letter(byte >> 4) + letter(byte & 15)).join("")}`;
}

function newRequestId(): string {
  return requestIdFrom(randomBytes(15));
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

/** A config that cannot be used sends nothing. */
function desktopRelayOn(dir: string | undefined): boolean {
  const loaded = loadAssistantConfig(dir);
  return loaded.ok && loaded.config.relayDesktopSessions;
}

/** The row a permission request is to the assistant: its class, and what a card may show of it. */
export function approvalRow(context: ApprovalLegContext, asker?: AssistantAsker): AssistantRequest {
  const askerField = asker === undefined ? {} : { asker };
  const kind = context.kind ?? toolKindFor(context.tool);
  return {
    id: newRequestId(),
    sessionId: context.sessionId,
    project: context.project,
    class: classifyRequest({
      tool: context.tool,
      kind,
      project: context.project,
      ...(context.meta === undefined ? {} : { meta: context.meta }),
      ...(context.tool === "shell_exec" ? { command: context.input } : {}),
      ...(kind === "edit" ? editPathsField(context.input) : {}),
      ...askerField,
    }),
    kind,
    tool: context.tool,
    args: clip(relayedArgs(context), REQUEST_ARGS_MAX),
    ...editSummaryField(context),
    reason: clip(context.meta?.card !== undefined ? context.meta.cardTitle ?? context.reason : context.reason, 1_000),
    ...(context.meta?.ownerRisk === undefined ? {} : { ownerRisk: clip(context.meta.ownerRisk, OWNER_RISK_MAX) }),
    raisedAt: new Date().toISOString(),
    sessionStateRef: context.stateRef,
    ...(context.meta?.card !== undefined && context.meta.cardChoice !== undefined ? { cardChoice: context.meta.cardChoice } : {}),
    ...(context.meta?.untrustedOrigin === true ? { untrustedOrigin: true as const } : {}),
    ...(context.operatorOnly === true ? { operatorOnly: true as const } : {}),
    ...(context.ownerAsked === true ? { ownerAsked: true as const } : {}),
    ...sessionNameField(context.sessionName),
    ...sessionTaskField(context.sessionTask),
    ...askerField,
    ...registryField(context.registryId),
  };
}

/**
 * The seam for a session that opted in, is the assistant's own chat, or belongs to the desktop app; `undefined`
 * otherwise. Reads the flag once.
 */
export function createAssistantSeam(options: AcpAssistantOptions = {}): AssistantSeam | undefined {
  const env = options.env ?? process.env;
  const asker = options.asker;
  const flagged = assistantOptedIn(env);
  if (asker === undefined && !flagged && (options.desktop !== true || assistantOptedOut(env))) return undefined;
  const relayAvailable = options.relayAvailable ?? (() => assistantRelayAvailable(options.dir));
  /**
   * The relay says nothing when nobody can answer it in Telegram, and a desktop session also when the setting is off;
   * a flagged session's leg always runs.
   */
  const relayUnavailable = (): boolean => {
    if (asker === undefined && flagged) return false;
    try {
      if (asker === undefined && !desktopRelayOn(options.dir)) return true;
      return !relayAvailable();
    } catch {
      return true;
    }
  };
  const askerField = asker === undefined ? {} : { asker };
  const base = {
    optedIn: true as const,
    ...(options.dir === undefined ? {} : { dir: options.dir }),
    ...(options.deadlineMs === undefined ? {} : { deadlineMs: options.deadlineMs }),
    ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
  };

  /** A request nobody is waiting for any more must not stay pending for the operator. */
  const closeWhenSettledElsewhere = (request: AssistantRequest, signal: AbortSignal): void => {
    const close = (): void => {
      // Only the relay says where it was settled: the chat card's answer is one the operator gave in the chat.
      const inChat = asker !== undefined && signal.reason === DESKTOP_ANSWERED;
      try {
        // A card that ended with no answer must never read as answered elsewhere (AV-1.2 scenario 4).
        const unanswered = signal.reason === DESKTOP_UNANSWERED;
        const reason = inChat ? ANSWERED_IN_CHAT_REASON : unanswered ? CLOSED_UNANSWERED_REASON : SETTLED_BY_SESSION_REASON;
        const closed = resolveRequest(request.id, { status: "dropped", reason }, options.dir);
        // Only the call that closed the row journals it; an answered or already-closed row has its own record.
        if (closed.ok) {
          journalDropped({ request, ruleMatched: null, rightsVersion: null, model: null, note: inChat ? "answered in the assistant chat" : unanswered ? "closed in Keryx Desktop without an answer" : "settled by the session elsewhere" }, options.dir);
        }
      } catch {
        // The row stays pending (or closed without its line); the operator's press then finds nobody waiting.
      }
    };
    if (signal.aborted) close();
    else signal.addEventListener("abort", close, { once: true });
  };

  /** An answer the relay recorded that the session did not act on: the race had already settled. Best effort. */
  const journalSuperseded = (request: AssistantRequest): void => {
    try {
      journalDropped({ request, ruleMatched: null, rightsVersion: null, model: null, note: "superseded: the session settled the request elsewhere before this answer arrived; it was not acted on" }, options.dir);
    } catch {
      // The row keeps its answered record; only the note is missing.
    }
  };

  /**
   * Relay `request` and wait for its answer. An answer the assistant chat gave that this session refuses
   * (`assistant-may-not-answer`) closed the row, so the request is raised again under a new id: the operator's card and
   * Telegram buttons come back live instead of the row staying shown as answered (review m1). The new row is
   * `operatorOnly`, so the assistant cannot answer it again and it stays the operator's until they do. A refused
   * answer on an `operatorOnly` row can only be a hand-written resolution file; that is raised again at most twice.
   */
  const relay = async (request: AssistantRequest, signal: AbortSignal): Promise<AskViaAssistantResult> => {
    let row = request;
    for (let raised = 0; ; raised += 1) {
      const pending = askViaAssistant(row, { ...base, signal });
      closeWhenSettledElsewhere(row, signal);
      const result = await pending;
      if (result.kind !== "fall-back-to-human" || result.reason !== ASSISTANT_MAY_NOT_ANSWER || signal.aborted || raised >= 2) return result;
      row = { ...request, id: newRequestId(), raisedAt: new Date().toISOString(), operatorOnly: true };
    }
  };

  return {
    approvalLeg(context) {
      return (signal, claim) => {
        if (relayUnavailable()) return;
        const request = approvalRow(context, asker);
        void relay(request, signal).then((result) => {
          if (result.kind !== "answered" || signal.aborted) return;
          const { answer } = result;
          if (answer.decision !== "allow" && answer.decision !== "deny") return;
          context.onAnswered?.(brokerAnswerActor(result));
          // Only the choice this row offered is the second yes; one it did not offer claims nothing below.
          const second = answer.decision === "allow" && answer.choice !== undefined;
          const known = !second || answer.choice === request.cardChoice?.id;
          // The race settled elsewhere first: the row's answer did not decide the call, and the journal says so.
          if (!known || !claim({ decision: answer.decision, ...(second ? { choice: true as const } : {}) })) journalSuperseded(request);
        }).catch(() => undefined);
      };
    },

    askLeg(context) {
      return async (signal) => {
        if (relayUnavailable()) return undefined;
        const { request: ask } = context;
        // A cut is marked (`…`) and recorded on the row: a row whose text was cut never offers Allow, because
        // the operator would allow an option whose full text they never saw (logic F-001, SEC-R2-001).
        let truncated = false;
        const cut = (text: string, max: number): string => {
          if (text.length <= max) return text;
          truncated = true;
          return `${text.slice(0, max - 1)}…`;
        };
        const question = cut(ask.question, 2_000);
        const options = ask.options.map((o) => ({ id: o.id, label: cut(o.label, 200), description: cut(o.description, 500), recommended: o.recommended === true }));
        const request: AssistantRequest = {
          id: newRequestId(),
          sessionId: context.sessionId,
          project: context.project,
          class: classifyRequest({
            tool: "_keryx/ask_user",
            kind: "ask",
            project: context.project,
            askUser: {
              options: ask.options.length,
              allowFreeform: ask.allowFreeform === true,
              irreversible: ask.irreversible === true,
              untrustedContent: ask.untrustedContent === true,
            },
            ...askerField,
          }),
          kind: "ask",
          tool: "_keryx/ask_user",
          // `recommended` and `allowFreeform` travel with the row: the message shows them, and Allow selects the shown option.
          args: {
            question,
            options,
            allowFreeform: ask.allowFreeform === true,
            ...(truncated ? { truncated: true } : {}),
            // Read by request-answer.ts: a question raised after untrusted content is never the assistant's to answer.
            ...(ask.untrustedContent === true ? { untrustedContent: true } : {}),
          },
          reason: clip(ask.question, 1_000),
          raisedAt: new Date().toISOString(),
          sessionStateRef: context.stateRef,
          ...sessionNameField(context.sessionName),
          ...sessionTaskField(context.sessionTask),
          ...askerField,
          ...registryField(context.registryId),
        };
        const result = await relay(request, signal);
        if (result.kind !== "answered" || signal.aborted) return undefined;
        context.onAnswered?.(brokerAnswerActor(result));
        const answer = result.answer;
        if (answer.decision === "deny") return ASK_USER_CANCEL;
        if (answer.decision === "allow") {
          const target = askAllowTarget(request);
          return target.ok ? target.option.id : undefined;
        }
        if (answer.decision !== "other") return undefined;
        const args = askArgsOf(request);
        if (args === undefined) return undefined;
        const match = matchAskText(args, answer.text);
        // Ids in the row are the session's own option ids, so a matched id is one the question offers.
        if (match.kind === "option") return match.id;
        if (match.kind === "own") return { kind: "own", text: match.text };
        return undefined;
      };
    },
  };
}

export type AssistantRace<D> = { from: "desktop"; value: D } | { from: "assistant"; answer: AskUserAnswer };

/**
 * The desktop's question raced against the assistant leg. The desktop's own outcome wins unless the
 * assistant leg yields an answer first; an assistant leg that yields nothing never ends the wait.
 */
export async function raceWithAssistant<D>(options: {
  desktop: Promise<D>;
  assistant: (signal: AbortSignal) => Promise<AskUserAnswer | undefined>;
  cancelDesktop: () => void;
  /**
   * Whether the desktop's outcome is an answer (not a cancel or an error); the leg is told so (`DESKTOP_ANSWERED`).
   * Undefined: the question was answered elsewhere, and the desktop's request ended because of that.
   */
  desktopAnswered?: (value: D) => boolean | undefined;
}): Promise<AssistantRace<D>> {
  const controller = new AbortController();
  // Until somebody answers, nobody has: a desktop request that ends by failing (its app quit) is closed without an answer.
  let settledBy: string | undefined = DESKTOP_UNANSWERED;
  const assistant = options.assistant(controller.signal).catch(() => undefined).then((answer) =>
    answer === undefined ? new Promise<AssistantRace<D>>(() => undefined) : ({ from: "assistant", answer } as AssistantRace<D>),
  );
  const desktop = options.desktop.then((value): AssistantRace<D> => ({ from: "desktop", value }));
  try {
    const first = await Promise.race([desktop, assistant]);
    settledBy = undefined;
    if (first.from === "assistant") {
      options.cancelDesktop();
      // The desktop request settles as cancelled; its late result is dropped.
      void desktop.catch(() => undefined);
    } else if (options.desktopAnswered !== undefined) {
      const answered = options.desktopAnswered(first.value);
      settledBy = answered === undefined ? undefined : answered ? DESKTOP_ANSWERED : DESKTOP_UNANSWERED;
    }
    return first;
  } finally {
    controller.abort(settledBy);
  }
}
