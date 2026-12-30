// The assistant chat's rules that need no React (flow 541, T11): what `initialize` sends, which keryx serves the chat,
// how a launch failure reads, which session the chat reopens, and what the composer says in each state of the chat
// panel (plan.md, "State × event matrix", assistant chat panel).

import type { InitializeResult } from "../acp/types";
import type { ExitInfo } from "../platform/commands";
import { CLIENT_INFO, isProfileUsageExit } from "../session/clientRules";
import { assistantClientMeta } from "./sendToProject";

/**
 * The `cwd` the chat sends with `session/new` and `session/load`. keryx's assistant profile binds every session to its
 * own workspace (`~/.keryx/assistant`) whatever the client names, so this only says where the chat lives.
 */
export const ASSISTANT_CWD = "~/.keryx/assistant";

/** The draft key of the chat's composer: the assistant belongs to no project. */
export const ASSISTANT_DRAFT_IDENTITY = "keryx-assistant";

/** The composer's draft key: one draft for the chat, so New chat or a fallback session never hides what was typed. */
export const ASSISTANT_REPLY_DRAFT_KEY = "assistant-chat";

/**
 * `initialize` for the chat. The interaction capabilities a project session sends (`askUser`, `operatorCards`) so
 * approval cards and `ask_user` reach the panel, plus `assistantSendToProject` so keryx may ask Desktop to submit a
 * text to a project's session, with `sendToProjectAnswerMs`, the host's answer bound for such a send from its start
 * answer, from which keryx derives its wait (review r1 F-034). The project-only ones (terminal runs, review drafts,
 * managed children, Telegram session binding, reference folders) are left out: the chat has no side panel, terminal or
 * review surface. `prepareSchedule`: the window has the Schedules screen, where a task agreed in the chat opens.
 */
export function assistantInitializeParams(sendToProjectAnswerMs?: number, prepareSchedule = false) {
  return {
    protocolVersion: 1,
    clientCapabilities: {
      fs: { readTextFile: true, writeTextFile: false },
      terminal: false,
      _meta: { keryx: { askUser: true, operatorCards: true, assistantIncoming: true, ...(prepareSchedule && { prepareSchedule }), ...assistantClientMeta(sendToProjectAnswerMs) } },
    },
    clientInfo: CLIENT_INFO,
  };
}

/** The profile the chat asks for (`--profile assistant`). */
const ASSISTANT_PROFILE = "assistant";

/**
 * This keryx serves the assistant chat: it reports the `assistant` profile. keryx reports the profile it was given, so
 * `shell` there is an old or plain shell keryx without the assistant tools (review r1 F-077): too old for the chat.
 */
export function servesAssistantChat(init: InitializeResult | null | undefined): boolean {
  return init?._meta?.keryx?.profile === ASSISTANT_PROFILE;
}

/**
 * keryx refused `--profile assistant` on its command line: a keryx older than flow 541. The same signs the project
 * window reads as "no shell profile" (`useAcpSession` onExit): exit code 2, or a usage message naming the flag.
 */
export function isProfileUsageError(exit: ExitInfo): boolean {
  return isProfileUsageExit(exit);
}

/** The state of the chat panel. `ready` covers idle, a running turn and a pending approval: those live in the session. */
export type ChatStatus =
  | { kind: "connecting" }
  | { kind: "ready" }
  /** The bundled keryx refused `--profile assistant`, or answered without a shell-behaviour profile. */
  | { kind: "tooOld"; found: string | null }
  /** The chat's keryx exited, or could not be started or reached. */
  | { kind: "exited"; code: number | null; detail: string }
  /** Another view took the chat: this one no longer receives or sends until it takes it back. */
  | { kind: "detached"; owner: string };

/** How a process exit reads: before `initialize` answered, a usage error is a keryx too old for the chat. */
export function exitStatus(exit: ExitInfo, initialized: boolean): ChatStatus {
  if (!initialized && isProfileUsageError(exit)) return { kind: "tooOld", found: null };
  return { kind: "exited", code: exit.code, detail: exit.stderrTail.trim() };
}

/** Why the composer cannot send in this state; null when it can. */
export function composerBlock(status: ChatStatus, sessionId: string | null): string | null {
  switch (status.kind) {
    case "connecting":
      return "Starting the assistant chat…";
    case "tooOld":
      return "Update keryx to chat with the assistant.";
    case "exited":
      return "The assistant chat stopped. Restart it to continue.";
    case "detached":
      return "The assistant chat is open in another window. Use it here to continue.";
    case "ready":
      return sessionId ? null : "The assistant chat has no session yet.";
  }
}

// ---- the chat's session --------------------------------------------------------------------------------------

/** Where the chat's session id is kept, so every view (and the next launch) reopens the same conversation. */
export interface ChatSessionStore {
  read(): string | null;
  write(sessionId: string): void;
}

export const CHAT_SESSION_KEY = "keryx.assistant.chatSessionId";

/** The chat's session id in `localStorage`, which every Desktop view shares. A storage failure keeps the chat working. */
export const localChatSessionStore: ChatSessionStore = {
  read() {
    try {
      const value = localStorage.getItem(CHAT_SESSION_KEY);
      return value && value.trim() ? value : null;
    } catch {
      return null; // storage unavailable: the chat opens a new session, which is correct when nothing can be remembered
    }
  },
  write(sessionId) {
    try {
      localStorage.setItem(CHAT_SESSION_KEY, sessionId);
    } catch {
      /* storage unavailable: this view still holds the session; another view opens a new one */
    }
  },
};
