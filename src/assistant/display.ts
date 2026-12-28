// The JSON shapes the Shell and the Desktop panel both render (flow 540, task T8, AC1, AC14, R17, R18).
//
// `keryx assistant status --json` prints an `AssistantStatusView` and `keryx assistant pending --json`
// prints a `PendingView[]`, exactly. The Shell `/assistant` command builds its text from the same
// builders, and the Desktop panel parses the same JSON, so the same state reads the same on every
// surface. The shapes carry no secret: no token (only whether one is set), no Telegram user id; the
// saved chat id is shown (flow 541 AC15), as the operator's own setting. A pending row carries what the request asks
// (`summary`, `detail`, a question's options) so Desktop can show and answer it, as the Telegram message shows it: a
// row holding a credential-shaped string never got into the inbox (broker.ts), and the text is redacted again here. The free
// text fields that do come from a session (name, project, tool, kind) are redacted and clipped. The one exception is
// `projects`: the raw project paths the rights file is keyed by, which the operator's own Settings needs exact; a created
// session's `projectPath` is raw for the same reason, Desktop opens the session by it.

import { listProjects } from "../lib/project-registry";
import { redactSensitiveLines } from "../security/service";
import { listPending } from "./broker";
import { type CreatedSessionState, listCreatedSessions } from "./created-sessions";
import { requestDetailView, type RequestDetailView } from "./request-answer";
import { loadAssistantConfig } from "./config";
import { type LimitDeps, limitVerdict, limitWords } from "./limits";
import { assistantStatus, type AssistantStatusOptions } from "./process";
import { readServiceState, type ServiceChildState } from "./service-state";
import type { TelegramStatus } from "./telegram-config";
import { sameBotReason } from "../remote/bot-identity";
import { processIsAlive } from "./telegram-runtime";
import type { AssistantRequest } from "./types";

/** Longest free text a view carries per field. */
export const VIEW_TEXT_MAX = 200;
/** The host the Telegram connection talks to; named so a failure view says where it failed. */
export const TELEGRAM_HOST = "api.telegram.org";

export interface PendingView {
  id: string;
  sessionId: string;
  project: string;
  class: string;
  kind: string;
  tool: string;
  raisedAt: string;
  status: string;
  /** The session's title, redacted; absent when it had none. */
  sessionName?: string;
  /** What the request is, how it reads and how Desktop may answer it (`keryx assistant answer`). */
  requestKind: RequestDetailView["requestKind"];
  summary: string;
  detail: string;
  verbs: RequestDetailView["verbs"];
  options?: RequestDetailView["options"];
  allowFreeform?: boolean;
  /** The call follows content from outside: the card warns, as the app's own card and the Telegram message do. */
  untrustedOrigin?: true;
}

export interface SessionView {
  sessionId: string;
  name: string;
  project: string;
  source: string;
  pendingCount: number;
}

/** A session the assistant chat created in a project (created-sessions.ts). */
export interface CreatedSessionView {
  sessionId: string;
  name: string;
  /** The project's folder, raw like `projects`: Desktop opens the session by it. */
  projectPath: string;
  state: CreatedSessionState;
  createdAt: string;
  updatedAt: string;
}

export type TelegramView = "not-configured" | "configured" | { lastError?: { kind: string; host: string } };

/** The assistant chat the background process hosts (ADR-0002, `KERYX_ASSISTANT_SERVICE=1`). */
export interface ChatServiceView {
  state: ServiceChildState;
  /** How many times the chat process was started again since the service started. */
  restarts: number;
  /** How the last chat process ended (an exit code or a signal); absent when none has. */
  lastExit?: string;
  /** The apps showing this chat now (Keryx Desktop windows). */
  attached: number;
}

export interface AssistantStatusView {
  running: boolean;
  pid: number | null;
  /** The chat the background process hosts, or null when none is hosted: the chat then lives in Keryx Desktop. */
  chatService: ChatServiceView | null;
  telegram: TelegramView;
  /**
   * Whether the bot token file holds a usable token (owner-only, token-shaped). Yes or no only: the token
   * itself never travels. True before the chat is set too, which `telegram` cannot say (flow 541, T12).
   */
  tokenSet: boolean;
  /**
   * The Telegram chat id saved in config.json, or null when none is saved or the file cannot be used. Shown from
   * the moment it is saved, before the token too (flow 541 AC15, review r1 F-017). A chat id, never a user id.
   */
  chatId: number | null;
  sourcesCovered: string[];
  sessions: SessionView[];
  /** The sessions the assistant chat created, live or not, the last active first; at most 30. */
  createdSessions: CreatedSessionView[];
  /**
   * The projects keryx knows, as the exact keys a rights override matches (src/assistant/rights.ts): every registered
   * project and every live session's project, raw and sorted. Not redacted or clipped, unlike `sessions[].project`: an
   * override picked from a display copy would match no project (review 2026-12-16 security-code-w3 F-001). They are the
   * operator's own paths, shown back to the operator. Null when the project registry could not be read, so a reader
   * cannot tell a project keryx does not know from one it failed to list.
   */
  projects: string[] | null;
  pending: PendingView[];
  /** Today's spend against the daily limit, in words. Absent when limits are off in this process or none is set. */
  dailyLimit?: string;
}

function clean(text: string): string {
  const redacted = redactSensitiveLines(text);
  return redacted.length > VIEW_TEXT_MAX ? `${redacted.slice(0, VIEW_TEXT_MAX - 1)}…` : redacted;
}

export function pendingViewOf(request: AssistantRequest): PendingView {
  return {
    id: request.id,
    sessionId: clean(request.sessionId),
    project: clean(request.project),
    class: request.class,
    kind: clean(request.kind),
    tool: clean(request.tool),
    raisedAt: request.raisedAt,
    // Only rows with no resolution file are listed, so every row shown here is still waiting.
    status: "pending",
    ...(request.sessionName !== undefined && request.sessionName.trim().length > 0 ? { sessionName: clean(request.sessionName) } : {}),
    ...requestDetailView(request),
    ...(request.untrustedOrigin === true ? { untrustedOrigin: true as const } : {}),
  };
}

/** The pending requests, oldest first. */
export function buildPendingView(dir?: string): PendingView[] {
  return listPending(dir).map(pendingViewOf);
}

/** A configured connection that last failed keeps its classified failure (proxy-blocked, tls-untrusted, ...); no remedy text or secret travels. */
export function telegramViewOf(telegram: TelegramStatus): TelegramView {
  if (telegram.state === "invalid") return { lastError: { kind: "config-invalid", host: TELEGRAM_HOST } };
  if (telegram.state === "same-bot") return { lastError: { kind: "same-bot", host: TELEGRAM_HOST } };
  if (telegram.state === "configured" && telegram.lastError !== undefined) {
    return { lastError: { kind: clean(telegram.lastError.kind), host: clean(telegram.lastError.host) } };
  }
  return telegram.state;
}

/** The chat id config.json holds, or null. A file that cannot be used shows as no chat; `telegram` names that failure. */
function savedChatId(dir: string | undefined): number | null {
  const config = loadAssistantConfig(dir);
  return config.ok ? (config.config.telegram.chatId ?? null) : null;
}

/** The chat service `service.json` describes, or null when the file is absent or left by a process that is gone. */
export function chatServiceViewOf(dir?: string, isAlive: (pid: number) => boolean = processIsAlive): ChatServiceView | null {
  const service = readServiceState(dir);
  if (service?.child === undefined || !isAlive(service.pid)) return null;
  const { state, restarts, lastExit } = service.child;
  return { state, restarts, ...(lastExit === undefined ? {} : { lastExit: clean(lastExit) }), attached: service.attached ?? 0 };
}

/** Every registered project's path and every live session's project, raw; null when the registry could not be read. */
function knownProjects(dir: string | undefined, sessionProjects: readonly string[]): string[] | null {
  let unreadable = false;
  const registered = listProjects(dir, () => {
    unreadable = true;
  }).map((entry) => entry.path);
  if (unreadable) return null;
  return [...new Set([...registered, ...sessionProjects])].sort();
}

/** Read-only snapshot for the Shell and the Desktop: running, Telegram, sources, sessions, pending. */
export async function buildStatusView(dir?: string, options: Omit<AssistantStatusOptions, "dir"> & { readonly limits?: Omit<LimitDeps, "dir">; readonly dataDir?: string } = {}): Promise<AssistantStatusView> {
  const status = await assistantStatus({ ...options, ...(dir === undefined ? {} : { dir }) });
  const dailyLimit = limitWords(limitVerdict({ ...options.limits, dir }));
  return {
    running: status.running,
    pid: status.pid,
    chatService: chatServiceViewOf(dir),
    telegram: telegramViewOf(status.telegram),
    tokenSet: status.telegram.tokenSet,
    chatId: savedChatId(dir),
    sourcesCovered: [...status.sourcesCovered],
    sessions: status.sessions.map((row) => ({
      sessionId: clean(row.sessionId),
      name: clean(row.name),
      project: clean(row.project),
      source: row.source,
      pendingCount: row.pendingCount,
    })),
    createdSessions: listCreatedSessions(dir, options.dataDir).map(({ sessionId, name, project, state, createdAt, updatedAt }) => ({ sessionId, name: clean(name), projectPath: project, state, createdAt, updatedAt })),
    projects: knownProjects(dir, status.sessions.map((row) => row.project)),
    pending: status.pending.map(pendingViewOf),
    ...(dailyLimit === undefined ? {} : { dailyLimit }),
  };
}

const CHAT_SERVICE_STATES: Record<ServiceChildState, string> = {
  starting: "starting",
  running: "running",
  restarting: "restarting",
  "waiting-for-desktop-chat": "waiting for Keryx Desktop to close its own assistant chat",
  stopped: "stopped",
};

function chatServiceLine(service: ChatServiceView | null): string {
  if (service === null) return "Assistant chat: in Keryx Desktop, while its Assistant screen is open";
  const parts = [CHAT_SERVICE_STATES[service.state], `apps attached: ${service.attached}`];
  if (service.restarts > 0) parts.push(`restarts: ${service.restarts}${service.lastExit === undefined ? "" : ` (last exit: ${service.lastExit})`}`);
  return `Assistant chat: in the background process, ${parts.join(", ")}`;
}

function telegramErrorLine(error: { kind: string; host: string } | undefined): string {
  if (error === undefined) return "configured";
  if (error.kind === "same-bot") return `off. ${sameBotReason("assistant")}`;
  if (error.kind === "config-invalid") return `configuration invalid (${error.host})`;
  return `last delivery failed: ${error.kind} (${error.host})`;
}

/** Plain text of a status view, one line per fact. No emojis. */
export function renderStatusText(view: AssistantStatusView): string {
  const lines: string[] = [];
  lines.push(`Assistant: ${view.running ? `running (pid ${view.pid ?? "unknown"})` : "not running"}`);
  lines.push(chatServiceLine(view.chatService));
  if (typeof view.telegram === "string") {
    lines.push(`Telegram: ${view.telegram}`);
  } else {
    const error = view.telegram.lastError;
    lines.push(`Telegram: ${telegramErrorLine(error)}`);
  }
  lines.push(`Telegram chat: ${view.chatId ?? "(not set)"}`);
  if (view.dailyLimit !== undefined) lines.push(`Daily limit: ${view.dailyLimit}`);
  lines.push(`Sources covered: ${view.sourcesCovered.length === 0 ? "none" : view.sourcesCovered.join(", ")}`);
  lines.push(`Sessions: ${view.sessions.length}`);
  for (const session of view.sessions) {
    lines.push(`  ${session.name} (${session.sessionId}) ${session.project} [${session.source}] pending ${session.pendingCount}`);
  }
  if (view.createdSessions.length > 0) {
    lines.push(`Created by the assistant: ${view.createdSessions.length}`);
    for (const session of view.createdSessions) lines.push(`  ${session.name} (${session.sessionId}) ${clean(session.projectPath)} ${session.state}`);
  }
  lines.push(`Pending requests: ${view.pending.length}`);
  for (const row of view.pending) lines.push(`  ${pendingLine(row)}`);
  return `${lines.join("\n")}\n`;
}

function pendingLine(row: PendingView): string {
  return `${row.id}  ${row.raisedAt}  ${row.class}  ${row.tool}  ${row.project}  session ${row.sessionId}`;
}

/** Plain text of the pending list. */
export function renderPendingText(rows: readonly PendingView[]): string {
  if (rows.length === 0) return "No pending requests.\n";
  return `Pending requests: ${rows.length}\n${rows.map((row) => `  ${pendingLine(row)}`).join("\n")}\n`;
}
