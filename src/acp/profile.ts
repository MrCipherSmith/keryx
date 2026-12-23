// `keryx acp --profile <editor|shell|assistant>` (Keryx Desktop Client M1, specification §3).
//
// `editor` is the narrowed editor agent flow 285–288 built, unchanged. `shell`
// is the profile the desktop client launches: the `keryx shell` roster, its
// permission modes, `ask_user`, plan/usage/title updates. `assistant` (flow 541)
// is the desktop's operator assistant chat: shell behaviour, with every session
// pinned to the assistant workspace (`assistant-workspace.ts`) and a roster the
// builder extends for the assistant.
//
// Pure: importing this reads nothing and spawns nothing.

import { SIDE_QUESTION_METHOD } from "./side-question-contract";
import { PREPARE_REVIEW_METHOD } from "./review-draft";
import { SESSION_REVIEW_REQUEST_METHOD, SESSION_REVIEWS_METHOD } from "./session-reviews-contract";
import { PERMISSION_MODES, type PermissionMode } from "../commands/permission-mode";
import { KERYX_HUB_SHARE_UPDATE, KERYX_SESSION_SYNC_UPDATE, type AcpSessionMode, type AcpSessionModeState } from "./protocol";

export type AcpProfile = "editor" | "shell" | "assistant";

export const ACP_PROFILES: readonly AcpProfile[] = ["editor", "shell", "assistant"];

export const DEFAULT_ACP_PROFILE: AcpProfile = "editor";

/**
 * The oldest Keryx desktop app (`apps/desktop`, `desktop-v*` releases) this
 * keryx works with (decision D-15). Raise it when a `shell`-profile change
 * needs a newer client; an older app then shows its update banner as
 * required. Reported in `initialize._meta.keryx` and by `keryx app status`.
 */
export const MIN_DESKTOP_VERSION = "0.1.0";

export function isAcpProfile(value: string): value is AcpProfile {
  return (ACP_PROFILES as readonly string[]).includes(value);
}

/**
 * True for a profile that behaves as `shell`: the shell roster, permission modes and extensions.
 * `assistant` is one, so the server keeps a single shell-behaviour switch rather than a third branch.
 */
export function isShellBehaviourProfile(profile: AcpProfile): boolean {
  return profile !== "editor";
}

/** keryx's own extension methods (ACP reserves the leading underscore for them). */
export const KERYX_ACP_EXTENSION_METHODS = {
  /** Agent method, any profile: `{ version, profile, profiles, extensions }`. */
  info: "_keryx/info",
  /** Agent → client request, shell profile, only when the client advertised `_meta.keryx.askUser`. */
  askUser: "_keryx/ask_user",
  /**
   * Agent → client notification, shell profile: `{ sessionId, reason }`. keryx
   * released a session the connection held (the idle cap, `reason:
   * "idle-cap"`); a later return to it needs `session/load`.
   */
  sessionReleased: "_keryx/session_released",
  /**
   * Client → agent notification, shell profile: `{ sessionId }`. The client
   * switched the session it shows to a held one locally; keryx counts it as
   * use for the idle cap. An unknown or not-held id is ignored; no reply.
   */
  sessionShown: "_keryx/session_shown",
  /**
   * Client → agent request, shell profile: `{ sessionId, name, args? }`. Runs one
   * command of the served table (`shell-commands.ts`) and answers `{ text, _meta:
   * { keryx: { effects?, refused? } } }`. Not a turn: no prompt slot, nothing added
   * to the model's history (specification §3.9.1).
   */
  command: "_keryx/command",
  /**
   * Client → agent requests, shell profile: connect a model provider without a terminal. Every
   * params and result shape, and how a client ties a challenge to its login, is the table of
   * specification §3.9.3 — the one statement of this wire; it is not restated here.
   */
  providersList: "_keryx/providers/list",
  providersTest: "_keryx/providers/test",
  providersDisconnect: "_keryx/providers/disconnect",
  providersConnect: "_keryx/providers/connect",
  /** The display name of a provider account (flow 542). */
  providersRename: "_keryx/providers/rename",
  /** Answered when the device login ends; `providersLoginChallenge` is sent while it runs. */
  providersLogin: "_keryx/providers/login",
  /** Names the login by `loginId` (from its challenge) or by the `requestId` it was sent with. */
  providersLoginCancel: "_keryx/providers/login_cancel",
  /** Agent → client notification, shell profile: a running login's code (§3.9.3). */
  providersLoginChallenge: "_keryx/providers/login_challenge",
  /** Client → agent requests, shell profile (§3.9.3): the `/search-provider` dialog. */
  searchProvidersList: "_keryx/search_providers/list",
  searchProvidersConnect: "_keryx/search_providers/connect",
  searchProvidersSelect: "_keryx/search_providers/select",
  /**
   * Client → agent requests, shell profile (§3.9.3a): the Routing tab of the client's Settings. No session:
   * `routingGet` `{ cwd? }` and `routingSet` `{ cwd?, route?, tiers?: { revision, modelPools, enabled, replaceOverrides } }`
   * both answer `{ route, tiers }`, `tiers` being what `/routing tiers` describes.
   */
  routingGet: "_keryx/routing/get",
  routingSet: "_keryx/routing/set",
  /**
   * Client → agent request, shell profile: `{ sessionId, text }` → `{ recap }`. `text` is a finished
   * reply; `recap` retells it in a few sentences of plain prose for a client that reads replies
   * aloud. One model call on the session's model, outside the session: no tools, and the session's
   * history is untouched. Its tokens count towards the session's total.
   */
  voiceRecap: "_keryx/voice_recap",
  /** Agent → client notification, shell profile (§3.9.4): `{ sessionId, event }`, `event` the shell's `SpawnSubagentFleetEvent`. */
  subagent: "_keryx/subagent",
  /** Agent → client notification, shell profile (§3.9.5): `{ sessionId, event }` for a task's start, phase and exit (never output). */
  tasksEvent: "_keryx/tasks/event",
  /** Client → agent requests, shell profile (§3.9.5): `{ sessionId }`, `{ sessionId, taskId, since? }`, `{ sessionId, taskId }`. */
  tasksList: "_keryx/tasks/list",
  tasksOutput: "_keryx/tasks/output",
  tasksKill: "_keryx/tasks/kill",
  /**
   * Client → agent request, shell profile: `{ sessionId, cwd?, archived?,
   * pinned?, flow? }` → `{ archivedAt?, pinnedAt?, flow? }`. Archives, pins or
   * links to a flow package a stored session (`<sessionDir>/flags.json`;
   * `flow: null` unlinks); `session/list` reports the flags as `_meta.keryx`.
   */
  sessionFlags: "_keryx/session_flags",
  /**
   * Client → agent request, shell profile: `{ sessionId, cwd? }` → `{ trashedTo }`.
   * Moves a stored session to the system trash. A session this connection
   * holds is released first; one with a running turn or task, or held by
   * another keryx process, is refused.
   */
  sessionTrash: "_keryx/session_trash",
  /**
   * Agent → client notification, shell profile (§3.9.5a, D-14): `{ sessionId, runId, agentId, turn, text }`.
   * A `/delegate` run in the client's terminal finished a turn; `text` is its answer (capped, untrusted).
   * keryx has put the same text in the parent session's history as a labelled note, without a turn (a
   * model-started run, `autoClose: true`, returns it as the `spawn_subagent` result instead, and the client closes the tab).
   */
  delegateResult: "_keryx/delegate_result",
  /** Client → agent notification, shell profile: `{ sessionId, runId }`. The run's terminal process ended; keryx stops watching its hook file. */
  delegateExited: "_keryx/delegate_exited",
  /**
   * Agent → client notification, shell profile (§3.9.5a, D-14): `{ sessionId, runId, agentId, title, argv, cwd, autoClose: true }`.
   * The MODEL started an external run (`spawn_subagent` with an external runtime, allowed only in trust or auto
   * mode): the client opens it in a terminal tab like a `/delegate` run, and closes the tab when the run's
   * first turn is returned (`_keryx/delegate_result` with `autoClose`) or the process exits.
   */
  delegateTerminal: "_keryx/delegate_terminal",
  /**
   * Client → agent request, shell profile (hub-session-sync specification 5.4.2): `{ cwd }` → `{ sessions: [{ id,
   * title, ownerLabel, visibility, machineLabel, projectPath, syncedAt, git, lineCount, fromThisInstallation,
   * localSessionId? }], truncated? }` (`truncated: true` when the Hub holds more than was read), or `{ unavailable: { reason, message } }` when the checkout is not connected, has no
   * token, or the Hub did not answer. The sessions stored on the Team Hub that the caller may read.
   */
  hubSessions: "_keryx/hub_sessions",
  /**
   * Client → agent request, shell profile: `{ cwd, hubSessionId, confirmRepositoryMismatch? }` → `{ sessionId }`
   * (restored as a new local session of `cwd`), `{ confirm: { recorded, current } }` (recorded in another
   * repository: nothing was created; send it again with `confirmRepositoryMismatch: { recorded, current }`, the
   * two values of that answer, and it restores only if they still are the ones found; `true` confirms whatever is
   * found), or `{ refused: { reason, message } }`.
   */
  hubSessionPull: "_keryx/hub_session_pull",
  /**
   * keryx-external-child-channel §7.3, shell profile, for a client that declared
   * `_meta.keryx.managedChildren`. Client → agent requests: `_keryx/child_send`
   * `{ sessionId, runId, text }` → `{ started, turn } | { queued, position } | { refused, message }`;
   * `_keryx/child_stop` `{ sessionId, runId }` → `{ state }`; `_keryx/child_log`
   * `{ sessionId, runId, before?, limit? }` → `{ entries: [{ seq, kind, text }], more }`;
   * `_keryx/child_resume_command` `{ sessionId, runId }` → `{ argv, cwd }` for a stopped child.
   * Each may answer `{ refused, message }` instead (§9).
   */
  childSend: "_keryx/child_send",
  childStop: "_keryx/child_stop",
  childLog: "_keryx/child_log",
  childResumeCommand: "_keryx/child_resume_command",
  /**
   * Agent → client notification (§6.3, §7.3): `{ sessionId, pending, started, finished? }`, sent by
   * `ChildWakeController` (child-channel-wake.ts): `started: true` when a wake turn starts, the same with
   * `finished: true` when it ends, `started: false` at the cap.
   */
  childWake: "_keryx/child_wake",
  /**
   * Agent → client request, assistant profile only (flow 541, R21), sent only to a client that declared
   * `initialize.clientCapabilities._meta.keryx.assistantSendToProject: true` (`assistant-tools.ts`):
   * `{ sessionId, project, text, newSession, mode?, model? }`, `project` being a path `projects_list` gave (a registry
   * entry's or a Keryx Desktop project's); `mode` and `model` are the asking chat's, for a new session to start in. Sent by the
   * `project_session_send` tool only after its approval was allowed. The client (Keryx Desktop) opens or
   * focuses that project's window, opening it when closed, submits `text` to its session (a new one with
   * `newSession: true`) and answers `{ opened: true, sessionId? }`, or `{ opened: false, reason }` having sent
   * nothing. Any other answer, an error or no answer is a tool error.
   */
  assistantSendToProject: "_keryx/assistant/send_to_project",
  /**
   * Client → agent notification, assistant profile, from a client that declared
   * `initialize.clientCapabilities._meta.keryx.assistantProjectReplies: true` (`assistant-project-replies.ts`):
   * `{ requestId, status, projectSessionId?, text?, reason? }`. The turn a `send_to_project` request (`requestId`, the
   * id keryx gave it) started in the project's session has ended: `status` `answered` with that session's final
   * message in `text`, or `failed`, `cancelled` or `closed` (the session or its view closed first) with `reason`.
   * keryx starts a turn of the asking assistant session on it, the reply framed as untrusted data, once that session
   * is free. An id keryx is not waiting on is ignored.
   */
  assistantProjectReply: "_keryx/assistant/project_reply",
  /**
   * Client → agent notification, assistant profile (`assistant-projects.ts`):
   * `{ projects: [{ path, name? }] }`, Keryx Desktop's local projects (its recent and saved ones), sent after
   * `initialize` and again whenever the list changes. Each statement replaces the last. The assistant tools offer these
   * projects beside the project registry's; an entry that is not an absolute path is dropped.
   */
  assistantDesktopProjects: "_keryx/assistant/desktop_projects",
  /**
   * Client → agent notification, only from the assistant service (ADR-0002 slice 5): `{ capabilities }`, the
   * `_meta.keryx` flags for project sends of the one attached app that does project work, or null when none is attached.
   * Each statement replaces the last, and the ones in the service's own `initialize`. Not listed as an extension: no app
   * sends it.
   */
  assistantProjectClient: "_keryx/assistant/project_client",
  /**
   * Client → agent request, assistant profile (ADR-0005 slice 3): no params. Answers what Desktop's `@` popup lists:
   * `{ enabled, projects: [{ handle, name, path, worktree?, stale? }], sessions: [{ sessionId, project, source }] }`.
   * With `KERYX_ASSISTANT_ADDRESS_BOOK` off it is `{ enabled: false, projects: [], sessions: [] }`. A session is named by
   * id, project and source only: its name is other processes' text and is never sent.
   */
  assistantAddressBook: "_keryx/assistant/address_book",
  /**
   * Agent → client request, assistant profile, only when the client advertised `_meta.keryx.assistantIncoming`:
   * `{ id, text, at }`, a message an allowed user wrote in the assistant's Telegram topic. The client sends it into
   * its chat like a typed message and answers `{ accepted: true }`, or `false` while it cannot yet.
   */
  assistantIncoming: "_keryx/assistant/incoming",
  /**
   * Client → agent notification, assistant profile: `{ id }`, the id of an `assistantIncoming` message the client
   * accepted but could not send after all (its chat stayed busy past the client's retries). keryx tells the Telegram
   * topic it came from to send it again. An unknown id is ignored.
   */
  assistantIncomingUndelivered: "_keryx/assistant/incoming_undelivered",
} as const;

/**
 * The child-channel methods a client that declared `managedChildren` is told about: its four requests, and
 * `_keryx/child_wake`, the notification keryx sends it (listed as the other notifications are, §7.3).
 */
export const CHILD_CHANNEL_EXTENSIONS: readonly string[] = [
  KERYX_ACP_EXTENSION_METHODS.childSend,
  KERYX_ACP_EXTENSION_METHODS.childStop,
  KERYX_ACP_EXTENSION_METHODS.childLog,
  KERYX_ACP_EXTENSION_METHODS.childResumeCommand,
  KERYX_ACP_EXTENSION_METHODS.childWake,
];

/**
 * The extensions a profile speaks, as `initialize._meta.keryx.extensions` and `_keryx/info` list them: the
 * shell profile's, plus the assistant's own (`send_to_project`, `incoming`, `project_reply`) for the assistant profile.
 */
export function acpProfileExtensions(profile: AcpProfile): string[] {
  return profile === "assistant"
    ? [
        ...shellProfileExtensions(profile),
        KERYX_ACP_EXTENSION_METHODS.assistantSendToProject,
        KERYX_ACP_EXTENSION_METHODS.assistantIncoming,
        KERYX_ACP_EXTENSION_METHODS.assistantIncomingUndelivered,
        KERYX_ACP_EXTENSION_METHODS.assistantProjectReply,
        KERYX_ACP_EXTENSION_METHODS.assistantDesktopProjects,
        KERYX_ACP_EXTENSION_METHODS.assistantAddressBook,
      ]
    : shellProfileExtensions(profile);
}

function shellProfileExtensions(profile: AcpProfile): string[] {
  return isShellBehaviourProfile(profile)
    ? [
        KERYX_ACP_EXTENSION_METHODS.info,
        KERYX_ACP_EXTENSION_METHODS.askUser,
        SIDE_QUESTION_METHOD,
        KERYX_ACP_EXTENSION_METHODS.sessionReleased,
        KERYX_ACP_EXTENSION_METHODS.sessionShown,
        KERYX_ACP_EXTENSION_METHODS.command,
        KERYX_ACP_EXTENSION_METHODS.providersList,
        KERYX_ACP_EXTENSION_METHODS.providersTest,
        KERYX_ACP_EXTENSION_METHODS.providersDisconnect,
        KERYX_ACP_EXTENSION_METHODS.providersConnect,
        KERYX_ACP_EXTENSION_METHODS.providersRename,
        KERYX_ACP_EXTENSION_METHODS.providersLogin,
        KERYX_ACP_EXTENSION_METHODS.providersLoginCancel,
        KERYX_ACP_EXTENSION_METHODS.providersLoginChallenge,
        KERYX_ACP_EXTENSION_METHODS.searchProvidersList,
        KERYX_ACP_EXTENSION_METHODS.searchProvidersConnect,
        KERYX_ACP_EXTENSION_METHODS.searchProvidersSelect,
        KERYX_ACP_EXTENSION_METHODS.subagent,
        KERYX_ACP_EXTENSION_METHODS.tasksEvent,
        KERYX_ACP_EXTENSION_METHODS.tasksList,
        KERYX_ACP_EXTENSION_METHODS.tasksOutput,
        KERYX_ACP_EXTENSION_METHODS.tasksKill,
        KERYX_ACP_EXTENSION_METHODS.sessionFlags,
        KERYX_ACP_EXTENSION_METHODS.sessionTrash,
        KERYX_ACP_EXTENSION_METHODS.delegateResult,
        KERYX_ACP_EXTENSION_METHODS.delegateExited,
        KERYX_ACP_EXTENSION_METHODS.delegateTerminal,
        KERYX_HUB_SHARE_UPDATE,
        KERYX_SESSION_SYNC_UPDATE,
        KERYX_ACP_EXTENSION_METHODS.hubSessions,
        KERYX_ACP_EXTENSION_METHODS.hubSessionPull,
        KERYX_ACP_EXTENSION_METHODS.routingGet,
        KERYX_ACP_EXTENSION_METHODS.routingSet,
        KERYX_ACP_EXTENSION_METHODS.voiceRecap,
      ]
    : [KERYX_ACP_EXTENSION_METHODS.info];
}

/**
 * What `initialize._meta.keryx` and `_keryx/info` report for a profile.
 * `liveSessions` (shell profile only): every session a connection opens stays
 * held and running until the idle cap releases it (`_keryx/session_released`)
 * or the connection ends — switching between them releases nothing.
 * `terminalResults` (shell profile only, flow 523): `session/prompt` accepts
 * `_meta.keryx.terminalResults` (the result of a Run in the client's terminal) only from a
 * client that advertised `initialize.clientCapabilities._meta.keryx.terminalResults: true`
 * (`clientTakesTerminalResults` in `terminal-result.ts`); `_meta.keryx.terminal` alone is the
 * `/delegate` capability and is refused. A client sends none to a keryx without it.
 */
export interface KeryxAcpProfileMeta {
  readonly profile: AcpProfile;
  readonly profiles: readonly AcpProfile[];
  readonly extensions: readonly string[];
  readonly liveSessions?: true;
  readonly issuePreparation?: true;
  readonly minDesktopVersion?: string;
  readonly terminalResults?: true;
  readonly reviewDeadline?: true;
}

export interface KeryxAcpInfo extends KeryxAcpProfileMeta {
  readonly version: string;
}

export function keryxAcpProfileMeta(profile: AcpProfile, prepareReview = false, managedChildren = false): KeryxAcpProfileMeta {
  return {
    profile,
    profiles: [...ACP_PROFILES],
    extensions: [
      ...acpProfileExtensions(profile),
      ...(isShellBehaviourProfile(profile) && prepareReview ? [PREPARE_REVIEW_METHOD, SESSION_REVIEWS_METHOD, SESSION_REVIEW_REQUEST_METHOD] : []),
      ...(isShellBehaviourProfile(profile) && managedChildren ? CHILD_CHANNEL_EXTENSIONS : []),
    ],
    ...(isShellBehaviourProfile(profile)
      ? { liveSessions: true as const, issuePreparation: true as const, minDesktopVersion: MIN_DESKTOP_VERSION, terminalResults: true as const, reviewDeadline: true as const }
      : {}),
  };
}

export function keryxAcpInfo(version: string, profile: AcpProfile, prepareReview = false, managedChildren = false): KeryxAcpInfo {
  return { version, ...keryxAcpProfileMeta(profile, prepareReview, managedChildren) };
}

/** The shell's three postures, as ACP session modes (`.metaproject/wiki/architecture/permission-modes.md`). */
const MODE_TEXT: Readonly<Record<PermissionMode, { name: string; description: string }>> = {
  ask: { name: "Ask", description: "Ask before every shell command, file write and other gated call" },
  trust: {
    name: "Trust",
    description: "Run gated calls without asking, except destructive, credential-touching and other escalated ones",
  },
  auto: {
    name: "Auto",
    description: "Run every gated call without asking, except credential-touching ones; questions are answered by the model",
  },
};

export const ACP_SESSION_MODES: readonly AcpSessionMode[] = PERMISSION_MODES.map((id) => ({
  id,
  name: MODE_TEXT[id].name,
  description: MODE_TEXT[id].description,
}));

export function acpModeState(current: PermissionMode): AcpSessionModeState {
  return { currentModeId: current, availableModes: ACP_SESSION_MODES };
}
