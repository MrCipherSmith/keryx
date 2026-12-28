import type { Transport } from "../acp/client";
import { invoke, listen, type Unlisten } from "./backend";
import type { ExitInfo, StartInfo } from "./commands";

/** The shapes `keryx assistant status --json` and `keryx assistant pending --json` print. Field names match the CLI. */
export interface PendingView {
  id: string;
  sessionId: string;
  project: string;
  class: string;
  kind: string;
  tool: string;
  raisedAt: string;
  status: string;
  /** The fields below are absent from a keryx older than the answerable pending list: the card is then display-only. */
  sessionName?: string;
  requestKind?: "permission" | "question";
  summary?: string;
  detail?: string;
  verbs?: ("allow" | "deny" | "answer")[];
  options?: { id: string; label: string; description: string; recommended: boolean }[];
  allowFreeform?: boolean;
  /** The call follows content from outside: the card and the dialog warn. */
  untrustedOrigin?: boolean;
}
export interface AssistantSessionView {
  sessionId: string;
  name: string;
  project: string;
  source: string;
  pendingCount: number;
}
/** A session the assistant chat created in a project. */
export interface CreatedSessionView {
  sessionId: string;
  name: string;
  /** The project's folder, exact. */
  projectPath: string;
  state: "waiting" | "working" | "idle";
  createdAt: string;
  updatedAt: string;
}
export type AssistantTelegramView = "not-configured" | "configured" | { lastError?: { kind: string; host: string } };
/** The assistant chat the background process hosts (the `service` switch). */
export interface ChatServiceView {
  state: "starting" | "running" | "restarting" | "waiting-for-desktop-chat" | "stopped";
  restarts: number;
  lastExit?: string;
  attached: number;
}
export interface AssistantStatusView {
  running: boolean;
  pid: number | null;
  /** Null when Desktop runs the chat itself; absent from a keryx that does not report it. */
  chatService?: ChatServiceView | null;
  telegram: AssistantTelegramView;
  /** The Telegram chat id the assistant uses; null when none is set. Absent from a keryx older than review r1. */
  chatId?: number | null;
  sourcesCovered: string[];
  /** The live sessions, for display: `project` is redacted and clipped, so it is never a rights key. */
  sessions: AssistantSessionView[];
  /** The sessions the assistant created, the last active first. Absent from a keryx that does not keep them. */
  createdSessions?: CreatedSessionView[];
  /**
   * The projects keryx knows, raw: the exact keys a rights override matches (every registered project and every live
   * session's project). Null when keryx could not read its project registry; absent from a keryx older than review
   * 2026-12-16 (security-code-w3 F-001).
   */
  projects?: string[] | null;
  pending: PendingView[];
}

export const assistantStatus = () => invoke<AssistantStatusView>("assistant_status");
/** `keryx assistant pending --json`: the cheap list the status panel polls faster than the full status. */
export const assistantPending = () => invoke<PendingView[]>("assistant_pending");

/** `keryx assistant history --json`: the relayed requests, newest first. */
export interface AssistantHistoryEntry {
  id: string;
  at: string;
  project: string;
  projectPath: string;
  session: string | null;
  what: string;
  tool: string;
  outcome: "waiting" | "allowed" | "denied" | "dismissed" | "answered" | "settled" | "expired" | "undelivered" | "closed";
  answeredBy: "you" | "assistant" | null;
  via: "Telegram" | "Keryx Desktop" | "assistant chat" | "session" | null;
  answerText: string | null;
  revoked: boolean;
}
export interface AssistantHistoryView {
  entries: AssistantHistoryEntry[];
}
export const assistantHistory = () => invoke<AssistantHistoryView>("assistant_history");

// ---- the assistant chat's own keryx (flow 541, T10) ------------------------------------------------------------
//
// One `keryx acp --profile assistant` process for the whole app, on a host channel apart from project sessions (see
// src-tauri/src/assistant_chat.rs). The view that last called `assistantChatStart` drives it: it alone receives the
// `assistant://` events and may send. When another view takes the chat, this one hears `onDetached`.

export interface AssistantStartInfo extends StartInfo {
  /**
   * The process was already running (another view, or this one before a reload, drove it). Send `initialize` again,
   * then `session/load` the chat's session: keryx replays its transcript.
   */
  attached: boolean;
  /** Agent → client requests nobody answered yet, as keryx sent them: hand each line to the client after the load. */
  pendingRequests: string[];
  /**
   * The longest the host takes to answer a send to a project whose text no session took, in ms: stated to keryx at
   * `initialize`, which derives its wait from it (review r1 F-034). Absent from a host that does not bound it.
   */
  sendToProjectAnswerMs?: number;
}

/**
 * Start the assistant chat's keryx, or attach this view to the running one. `background`: nobody opened the chat here, so
 * the host only attaches to the assistant service, takes the chat from no other view, and refuses otherwise.
 */
export const assistantChatStart = (background = false) => invoke<AssistantStartInfo>("assistant_acp_start", { background });
/** Whether a background start would be taken now: the assistant service listens and no other view has the chat. */
export const assistantBackgroundAvailable = () => invoke<boolean>("assistant_background_available");
/** This view no longer shows the chat: another one may attach on its own. */
export const assistantChatRelease = () => invoke<void>("assistant_acp_release");
/** Stop it (Stop, or the first half of a restart: stop, then `assistantChatStart` starts exactly one new process). */
export const assistantChatStop = () => invoke<void>("assistant_acp_stop");

export const assistantChatTransport: Transport = {
  send: (message) => invoke<void>("assistant_acp_send", { message }),
};

export interface AssistantChatListeners {
  onMessage(line: string): void;
  onExit(info: ExitInfo): void;
  onError(message: string): void;
  /** Another view took the chat; this one no longer receives or sends. */
  onDetached(owner: string): void;
}

/** Subscribe this view to the assistant chat's keryx. Returns an unsubscribe function. */
export async function listenAssistantChat(l: AssistantChatListeners): Promise<Unlisten> {
  const offs = await Promise.all([
    listen<string>("assistant://message", l.onMessage),
    listen<ExitInfo>("assistant://exit", l.onExit),
    listen<string>("assistant://error", l.onError),
    listen<{ owner: string }>("assistant://detached", (p) => l.onDetached(p.owner)),
  ]);
  return () => offs.forEach((off) => off());
}

/**
 * keryx's answer to `_keryx/assistant/send_to_project`. `queued`: the session was running a turn and the text waits in
 * its queue, sent once that turn ends; `paused` beside it: that queue is paused, and the text waits until the operator
 * resumes it. `reason` starts with a stable word: `invalid`, `path-missing`, `open-failed`, `queue-full`, `not-ready`,
 * `cancelled`, `closed` or `timeout`.
 */
export type SendToProjectAnswer =
  | { opened: true; sessionId?: string; queued?: true; paused?: true; model?: ModelOutcome; ask?: AskReport; stop?: StopReport; sent?: false; sendReason?: string }
  | { opened: false; reason: string };

/**
 * The model a new session the assistant opened was asked to run on (`value`, `provider/model`), and whether it does:
 * `applied: false` with `reason` when the project could not run it, and the session stays on the project's default.
 */
export interface ModelOutcome {
  value: string;
  applied: boolean;
  reason?: string;
}

/** The JSON-RPC id of an agent → client request, as keryx sent it. */
export type RequestId = string | number;

/**
 * Hand `send_to_project` request `requestId` to the host: it opens or brings forward `project`, has its session take
 * `text`, and answers keryx itself, whichever view drives the chat by then (only the view that drives it now may ask).
 * True when this call ran the send; false when the request is already answered or being answered (a replay of it).
 */
export const assistantSendToProject = (
  project: string,
  text: string,
  newSession: boolean,
  requestId: RequestId,
  mode?: string,
  model?: string,
  switchModel?: ModelSwitch,
  control?: SessionControl,
) =>
  invoke<boolean>("assistant_send_to_project", {
    project,
    text,
    newSession,
    requestId,
    ...(mode !== undefined ? { mode } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(switchModel !== undefined ? { setModel: true, targetSession: switchModel.projectSessionId } : {}),
    ...(control?.ask !== undefined ? { ask: true, question: control.ask } : {}),
    ...(control?.stop === true ? { stop: true } : {}),
    ...(control?.workOrigin !== undefined ? { workOrigin: control.workOrigin } : {}),
    ...(control?.projectSessionId !== undefined ? { targetSession: control.projectSessionId } : {}),
  });

/**
 * A send that controls a session instead: `ask` (a question for its Side path) or `stop` (its running turn; the send's
 * text, when there is one, goes next). The host answers these only from a view that already shows the project.
 * `projectSessionId` alone: a plain text for that session only.
 */
export interface SessionControl {
  ask?: string;
  stop?: true;
  projectSessionId?: string;
  /** Where the work of the send's text began (`SendToProjectParams.workOrigin`). */
  workOrigin?: string;
}

/** A send that carries no text: it switches held project session `projectSessionId` to the send's model (`project_session_set_model`). */
export interface ModelSwitch {
  projectSessionId: string;
}

/** Approvals and questions waiting in the chat, and whether a turn runs: the rail's Assistant item shows them. */
export interface AssistantAttention {
  pending: number;
  turn: boolean;
}

export const assistantAttention = () => invoke<AssistantAttention | null>("assistant_attention");
/** Every view hears each change of the chat's attention state. */
export const onAssistantAttention = (handler: (attention: AssistantAttention) => void) =>
  listen<AssistantAttention>("assistant://attention", handler);

// ---- the project side of a send ------------------------------------------------------------------------------

/** A text the assistant sent to this project view's session. */
export interface AssistantDelivery {
  id: number;
  text: string;
  newSession: boolean;
  /** The assistant chat's mode, for a new session to start in (owner decision 2026-12-18). Absent: the session's default. */
  mode?: string;
  /** The model a new session runs on: the assistant chat's, or one the assistant named. Absent: the session's default. */
  model?: string;
  /**
   * No text: switch session `targetSession` to `model`, between turns and for that session only
   * (`project_session_set_model`). Its report names the session and the model outcome; no reply is watched.
   */
  setModel?: true;
  /** The session a switch or stop is for; on a plain text, the only session that may take it. */
  targetSession?: string;
  /**
   * No text: ask the shown session `question` on its Side path (`project_session_ask`). The report carries the answer
   * and the session's status; nothing is sent, queued or watched.
   */
  ask?: true;
  question?: string;
  /**
   * Stop the running turn of `targetSession` (the shown session when absent) as Stop does, or, with `text`, as Send now
   * does: the text goes first (`project_session_stop`). Only a stop with a text that was taken is watched for a reply.
   */
  stop?: true;
  /** Where the work of `text` began: sent to the project's keryx with the prompt. */
  workOrigin?: string;
}

/** The session's state as the assistant hears it with an ask or a stop. */
export interface SessionStatusReport {
  busy: boolean;
  /** How long the running turn has run, ms; only while busy and known. */
  turnRunningMs?: number;
  /** The title of the last tool the running turn called. */
  lastTool?: string;
  queueLength: number;
  queuePaused: boolean;
  waitingOnCard: boolean;
}

/** An ask's outcome: the Side answer, or why there is none; with the session's status either way. */
export type AskReport = { answer: string; status: SessionStatusReport } | { error: string; status: SessionStatusReport };

/** A stop's outcome: whether a turn was running and was stopped, and the queue as it is left. */
export interface StopReport {
  stopped: boolean;
  queueLength: number;
  queuePaused: boolean;
}

/**
 * The session took the text (`queued`: into its queue, behind the running turn; `paused`: that queue is paused, so it
 * waits until the operator resumes it), or why nothing was sent.
 */
export type AssistantDeliveryReport =
  | {
      sessionId: string;
      queued?: true;
      paused?: true;
      model?: ModelOutcome;
      ask?: AskReport;
      stop?: StopReport;
      /** A stop's text was not sent (`sendReason` says why); the stop itself still happened as `stop` says. */
      sent?: false;
      sendReason?: string;
    }
  | { error: string };

/**
 * The oldest delivery waiting for this view, if any, taken by page `mount`. It stays until `assistantDeliveryResult`
 * reports on it; a take from another page of the view (it reloaded) settles it as unknown and takes the next.
 */
export const assistantTakeDelivery = (mount?: string) =>
  invoke<AssistantDelivery | null>("assistant_take_delivery", mount === undefined ? undefined : { mount });
/**
 * Whether delivery `id`, which this view took, is still wanted: false once the assistant chat that sent it ended (its
 * process exited, was stopped or restarted). Asked just before the text is submitted.
 */
export const assistantDeliveryWanted = (id: number) => invoke<boolean>("assistant_delivery_wanted", { id });
export const assistantDeliveryResult = (id: number, report: AssistantDeliveryReport) =>
  invoke<boolean>("assistant_delivery_result", "sessionId" in report
    ? {
        id,
        sessionId: report.sessionId,
        ...(report.queued ? { queued: true } : {}),
        ...(report.paused ? { paused: true } : {}),
        ...(report.model ? { model: report.model } : {}),
        ...(report.ask ? { ask: report.ask } : {}),
        ...(report.stop ? { stop: report.stop } : {}),
        ...(report.sent === false ? { sent: false, sendReason: report.sendReason ?? "the session did not take the text" } : {}),
      }
    : { id, error: report.error });
/**
 * The turn delivery `id` started in this view's session ended (or never will): the host sends keryx
 * `_keryx/assistant/project_reply` for the send it came from, so the assistant hears the session's reply. False when the
 * host waits on no reply for it (answered already, the chat that sent it ended, another view).
 */
export const assistantProjectReply = (id: number, report: { sessionId: string; status: string; text?: string; reason?: string }) =>
  invoke<boolean>("assistant_project_reply", {
    id,
    sessionId: report.sessionId,
    status: report.status,
    ...(report.text !== undefined ? { text: report.text } : {}),
    ...(report.reason !== undefined ? { reason: report.reason } : {}),
  });
/** A delivery is waiting for this view. */
export const onAssistantDelivery = (handler: () => void) => listen<unknown>("assistant://delivery", () => handler());

// ---- Settings → Assistant (the bundled `keryx assistant` verbs) ------------------------------------------------

export type AssistantSettingsAction =
  | { type: "start" }
  | { type: "stop" }
  /** `config set`, with `--expected` when `expected` (the value the tab read) is given. */
  | { type: "configSet"; key: string; value: string; expected?: string }
  /** `config set-chat-model`: the chat's provider and model in one locked edit, over the pair `expected` read. */
  | { type: "configSetChatModel"; provider: string; model: string; expectedProvider: string; expectedModel: string }
  | { type: "configShow" }
  | { type: "telegramSetToken"; token: string }
  /**
   * The Telegram writes carry what the tab read (review r1 F-011): keryx refuses a write whose stored values moved.
   * A null chat id and an empty user list are "not set", as `config show` prints them.
   */
  | { type: "telegramSetChat"; chatId: number; userIds: number[]; expectedChatId: number | null; expectedUserIds: number[] }
  | { type: "telegramSetUsers"; userIds: number[]; expectedUserIds: number[] }
  /** `expectedTopic` "" is "not set" (the default topic name). */
  | { type: "telegramSetTopic"; name: string; expectedTopic: string }
  | { type: "rightsShow" }
  /** `autostart status|on|off`: whether the system (launchd, systemd) starts the assistant at login. */
  | { type: "loginStatus" }
  | { type: "loginOn" }
  | { type: "loginOff" }
  /** `rights set`, with `--expected-revision` when `expectedRevision` is given. */
  | { type: "rightsSet"; rights: string; expectedRevision?: number }
  /** `answer <requestId> <decision>`; `text` (an option id or free text) goes on stdin and only with `answer`. */
  | { type: "answer"; requestId: string; decision: "allow" | "deny" | "answer"; text?: string };

/** What the CLI did. `stdout` and `stderr` never carry the bot token. */
export interface AssistantCliOutput {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

/**
 * A verb that failed. `exitCode` is the CLI's (1: refused, 2: cannot tell), or null when it did not run (an input
 * Desktop refused, no bundled keryx, a timeout). `message` is the CLI's own stderr, for an inline error.
 */
export class AssistantCliError extends Error {
  constructor(message: string, readonly exitCode: number | null, readonly stdout = "") {
    super(message);
    this.name = "AssistantCliError";
  }
}

/**
 * Whether `error` is the CLI's refusal of a conditional write whose expected state moved: another editor saved since
 * this tab read it (`rights set --expected-revision`, `config set-chat-model --expected-*`, `config set --expected`,
 * `telegram set-chat|set-users|set-topic --expected-*`). Nothing was written. The CLI marks it with "(stale)" in its
 * message and exit code 1.
 */
export function isStaleRefusal(error: unknown): boolean {
  return error instanceof AssistantCliError && error.exitCode === 1 && error.message.includes("(stale)");
}

function hostMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return "The assistant settings command failed.";
}

/** Run one verb; resolves with its output when it exits 0, else rejects with an `AssistantCliError`. */
export async function assistantSettings(action: AssistantSettingsAction): Promise<AssistantCliOutput> {
  let output: AssistantCliOutput;
  try {
    output = await invoke<AssistantCliOutput>("assistant_settings", { action });
  } catch (error) {
    throw new AssistantCliError(hostMessage(error), null);
  }
  if (!output.ok) {
    const message = output.stderr.trim() || output.stdout.trim() || `keryx assistant exited with code ${output.exitCode ?? "unknown"}.`;
    throw new AssistantCliError(message, output.exitCode, output.stdout);
  }
  return output;
}

/** `keryx assistant rights show --json` (schemaVersion 1); an unusable file still has a view (`outcome` says why). */
export type AssistantRightsView =
  | {
      schemaVersion: 1;
      outcome: "ok";
      path: string;
      source: "defaults" | "file";
      revision: number | null;
      rightsVersion: number;
      floorClasses: string[];
      rights: { default: string; classes: Record<string, string>; projects: Record<string, Record<string, string>>; revision?: number };
    }
  | { schemaVersion: 1; outcome: "writable" | "invalid" | "unreadable"; path: string; detail: string };

/** Answers a pending request; a refusal ("already answered", ...) rejects with the CLI's own message. */
export const assistantAnswer = (requestId: string, decision: "allow" | "deny" | "answer", text?: string) =>
  assistantSettings(text === undefined ? { type: "answer", requestId, decision } : { type: "answer", requestId, decision, text });

export const assistantStart = () => assistantSettings({ type: "start" });
export const assistantStop = () => assistantSettings({ type: "stop" });

/** `keryx assistant autostart status --json`: the login unit (a LaunchAgent, or a systemd user unit). */
export interface AssistantLoginView {
  backend: "launchd" | "systemd";
  file: string;
  /** The unit file exists and is keryx's. */
  installed: boolean;
  /** The system has it now: it runs it, or will at the next login. */
  loaded: boolean;
  /** The keryx it runs still exists. */
  programFound: boolean;
}

/** Reads the login unit; rejects with the CLI's own words where the machine has neither launchd nor systemd. */
export async function assistantLoginStatus(): Promise<AssistantLoginView> {
  const { stdout } = await assistantSettings({ type: "loginStatus" });
  try {
    return JSON.parse(stdout) as AssistantLoginView;
  } catch {
    throw new AssistantCliError("keryx assistant autostart returned an invalid response.", null, stdout);
  }
}

/** Installs (`on`) or removes the login unit through the bundled keryx. The caller reads the state back with `assistantLoginStatus`. */
export const assistantSetLogin = (on: boolean) => assistantSettings({ type: on ? "loginOn" : "loginOff" });
/** With `expected` (the value this tab read for `key`), a value changed since is refused as stale and nothing is written. */
export const assistantConfigSet = (key: string, value: string, expected?: string) =>
  assistantSettings(expected === undefined ? { type: "configSet", key, value } : { type: "configSet", key, value, expected });
/** The assistant chat's provider and model as one choice ("" for not chosen), written only over the pair `expected`. */
export const assistantConfigSetChatModel = (pair: { provider: string; model: string }, expected: { provider: string; model: string }) =>
  assistantSettings({ type: "configSetChatModel", provider: pair.provider, model: pair.model, expectedProvider: expected.provider, expectedModel: expected.model });
/** The token reaches the CLI on stdin only. */
export const assistantTelegramSetToken = (token: string) => assistantSettings({ type: "telegramSetToken", token });
/** What a Telegram chat write expects to find stored: what this tab read (null and [] for not set). */
export interface TelegramChatExpected {
  chatId: number | null;
  userIds: number[];
}
/** The chat and its users in one write, only over the chat and users `expected` (review r1 F-011). */
export const assistantTelegramSetChat = (chatId: number, userIds: number[], expected: TelegramChatExpected) =>
  assistantSettings({ type: "telegramSetChat", chatId, userIds, expectedChatId: expected.chatId, expectedUserIds: expected.userIds });
/** The users, only over the list `expectedUserIds` ([] for not set). */
export const assistantTelegramSetUsers = (userIds: number[], expectedUserIds: number[]) =>
  assistantSettings({ type: "telegramSetUsers", userIds, expectedUserIds });
/** The topic name, only over the name `expectedTopic` ("" for not set). */
export const assistantTelegramSetTopic = (name: string, expectedTopic: string) => assistantSettings({ type: "telegramSetTopic", name, expectedTopic });
/**
 * The rights document is piped to the CLI. A refusal (a floor class set to `answer`) names the class in its message.
 * With `expectedRevision` (the revision this tab read; 0 for none) a file at another revision is refused as stale.
 */
export const assistantRightsSet = (rights: string, expectedRevision?: number) =>
  assistantSettings(expectedRevision === undefined ? { type: "rightsSet", rights } : { type: "rightsSet", rights, expectedRevision });

/** The rights view; an unusable rights file resolves too (exit 1 or 2 with its view on stdout), with `outcome` saying why. */
export async function assistantRightsShow(): Promise<AssistantRightsView> {
  let stdout: string;
  try {
    stdout = (await assistantSettings({ type: "rightsShow" })).stdout;
  } catch (error) {
    if (!(error instanceof AssistantCliError) || !error.stdout.trim()) throw error;
    stdout = error.stdout;
  }
  try {
    return JSON.parse(stdout) as AssistantRightsView;
  } catch {
    throw new AssistantCliError("keryx assistant rights show returned an invalid response.", null, stdout);
  }
}

/**
 * `keryx assistant config show --json` (schemaVersion 1): the settings as the assistant loads `config.json`.
 * Never the bot token (it is not in that file). `chatId`/`topicName` are null and `allowedUserIds` empty when
 * not set; a null topic means the default `<hostname> assistant`.
 */
export type AssistantConfigView =
  | {
      schemaVersion: 1;
      outcome: "ok";
      path: string;
      source: "defaults" | "file";
      config: {
        deadlineSeconds: number;
        /** Whether app sessions relay requests to Telegram. Absent from a keryx older than the setting. */
        relayDesktopSessions?: boolean;
        /** Parts of the assistant turned on and off, read by keryx at start. Absent from a keryx older than them. */
        switches?: { addressBook: boolean; service: boolean; capabilities: boolean; /** The last two: absent with a keryx before 0.8. */ doneCard?: boolean; approvalCard?: boolean };
        /** The switches an environment variable decides, whatever `switches` says. */
        switchesFromEnv?: Partial<Record<"addressBook" | "service" | "capabilities" | "doneCard" | "approvalCard", boolean>>;
        tiers: { triage: string; judgement: string };
        breaker: { consecutive: number; flood: number };
        telegram: { chatId: number | null; allowedUserIds: number[]; topicName: string | null };
        /** The assistant chat's own provider and model; null: not chosen. Absent from a keryx older than review r1. */
        chat?: { provider: string | null; model: string | null };
      };
    }
  | { schemaVersion: 1; outcome: "invalid" | "unreadable"; path: string; detail: string };

/** The config view; a file the loader refuses resolves too (exit 1 or 2 with its view on stdout), `outcome` saying why. */
export async function assistantConfigShow(): Promise<AssistantConfigView> {
  let stdout: string;
  try {
    stdout = (await assistantSettings({ type: "configShow" })).stdout;
  } catch (error) {
    if (!(error instanceof AssistantCliError) || !error.stdout.trim()) throw error;
    stdout = error.stdout;
  }
  try {
    return JSON.parse(stdout) as AssistantConfigView;
  } catch {
    throw new AssistantCliError("keryx assistant config show returned an invalid response.", null, stdout);
  }
}
