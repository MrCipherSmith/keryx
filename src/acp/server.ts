import { loadLinkedProjectsPromptBlock } from "../lib/linked-projects";
import { readProcessIdentity } from "../lib/hub-machine/process-identity";
import { callerSessionEnv } from "../lib/caller-session";
// The ACP agent server loop (flow 285, T7/T8): wires the framer + dispatcher
// + keryx session/turn handlers over one stdio connection.
//
// Nothing but protocol frames reaches `options.write` — every diagnostic goes
// through `options.logError` instead, per the transport's own MUST NOT
// (`context.md` §0: "a stray console.log corrupts the stream").
//
// One call to `runAcpServer` is one connection, matching how a real ACP
// client launches the agent: a fresh subprocess per session. `initialized`
// and `clientCapabilities` are therefore connection-scoped local state, never
// module-level globals — two connections in the same test process (or two
// launches of the CLI) never see each other's state.

import { randomBytes, randomUUID } from "node:crypto";
import { basename, resolve as resolvePath } from "node:path";
import { RemoteClient, type ChoiceClaim } from "../remote/client";
import { MAX_APPROVAL_TIMEOUT_MS, MIN_APPROVAL_TIMEOUT_MS } from "../remote/protocol";
import { ChannelsClient } from "../remote/channels-client";
import { raceProjectedApproval } from "./telegram-approval";
import { topicApproval, type TopicApproval, type TopicCard } from "./topic-approval";
import { topicQuestion } from "./topic-question";
import { createChatBridge } from "./assistant-chat-bridge";
import { createDoneCards } from "./assistant-done-cards";
import { createLimitCards, followUpStoppedNote, type ToolLimit, turnLimit, turnLimitMark, withSpendLimit } from "./assistant-limits";
import type { JudgedCall } from "../assistant/owner-risk";
import { answerRequest, checkAnswer, ownerMustAnswer, type AnswerInput } from "../assistant/request-answer";
import { readRequest } from "../assistant/store";
import { listPending } from "../assistant/broker";
import { sanitizeForDisplay } from "../lib/project-registry";
import { DRIVEN_POLL_MS, DrivenSessions, OPERATOR_TURN_REASON, operatorRelayCard, pendingRequestsOfProject, relayedQuestionNotice, projectRequestMark, projectRequestNotice, projectRequestReplayMark, projectRequestRow, projectRequestSummary, readPendingRows } from "./assistant-project-requests";
import { assistantSeamOptionsFor, createAssistantSeam, DEFAULT_FOLLOW_UP_GRACE_MS, permissionWaitMsOf, permissionWaitText, raceWithAssistant, raceWithPermissionWait, sessionTaskClipped, sessionTaskField, stateRefOf, type AcpAssistantOptions, type ApprovalLegContext, type RegistryAnswerActor } from "./assistant-leg";
import { AcpHubShares, trackHubPreview } from "./hub-share";
import { acpSessionSyncUpdates } from "./session-sync-status";
import { createHubSessionsHandlers, type AcpHubSessionsHost } from "./hub-sessions";
import { addRestoreOriginNote, isRestoreOriginNoteLine } from "../session/sync/restore-note";
import { redactSensitiveLines } from "../security/service";
import { ACP_TELEGRAM_SESSION_METHOD, modelFailureNotice, TelegramSessionBindings, parseTelegramSessionRequest, unavailableTelegramSession, type TelegramBindingDependencies } from "./telegram-session";
import {
  agentContextWindow,
  buildAgentSystemInstruction,
  endsInInterruptedCopy,
  generateControlNonce,
  harnessEnvelopePrefix,
  interruptedTurnEntry,
  isReasoningEffortLevel,
  REASONING_EFFORT_LEVELS,
  resolveMaxAutoWake,
  runAgentTurn,
  scrubControlNonce,
  type AgentDeps,
  type AgentFinishReason,
  type ReasoningEffortLevel,
} from "../commands/agent";
import { buildShellHookRuntime, type ShellHookContext } from "../commands/agent-hooks";
import { resolveReferenceFolders, type InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import type { NormalizedMessage, ProviderPort } from "../harness/provider/types";
import { isInjectedUserMessage, listedTitle, listSessions, persistHistory, renameSession, requestFromPrompt, resolveProjectRoot, titleFromPrompt } from "../session";
import type { SessionRecordedModel } from "../session/store";
import { describeLeaseHolder, describeLeaseLoss, journalSaveRefused, resolveSessionLeaseTiming, SessionLeasedError, sessionLeaseState } from "../session/lease";
import {
  readSessionFlags,
  setSessionFlagsAsync,
  trashSession,
  type FlagsLockTiming,
  type SessionFlags,
  type SessionFlagsChange,
  type TrashOptions,
} from "../session/organize";
import { isOperatorMessage } from "../session/compact";
import { sessionDir } from "../session/paths";
import { isRestoredSystemLine, restoredSystemLineText } from "../session/restored-history";
import { hubSessionLinkOf } from "../session/sync/hub-link";
import { storedCopyOf } from "../session/sync/stored-copy";
import { emitSessionSyncSignal } from "../session/sync/signal";

/** Titles a session carries before anything has named it. */
const UNNAMED_SESSION_TITLES = new Set(["New session", "Untitled session", "Untitled", ""]);
import { selfAnsweredLine } from "../lib/terminal-safe";
import { sessionTurnMarker } from "../lib/session-turn-mark";
import { AcpPermissionUnanswered, createAcpAgentIo, toolKindFor, tryParseJson, type AcpPermissionAsker } from "./agent-io";
import { createShellAuditTap, withSubagentToolObserver } from "./assistant-shell-audit";
import { errandStops } from "../assistant/errand-book";
import type { WorkCall } from "../assistant/errand-limit";
import { carryOverCreatedSessions, rememberCreatedSession } from "../assistant/created-sessions";
import { errandsEnabled, releaseLimitPauses } from "../assistant/errands";
import { spendLedgerOn } from "../assistant/spend-ledger";
import { type ChatErrands, createErrandLinks, type RestoredErrandSession } from "./assistant-errands";
import { modeBlock } from "../assistant/mode-block";
import { preferencesBlock, preferencesEnabled, type PreferenceDeps } from "../assistant/preferences";
import { rebindReviewDispatch } from "../harness/tool/builtin/review-dispatch-tool";
import { fileShellAuditStore, ShellAuditJournal, type ShellAuditStore } from "../assistant/shell-audit";
import type { AcpFsReader } from "./capability-tools";
import {
  ACP_SHELL_SLASH_COMMANDS,
  ACP_SLASH_COMMANDS,
  acpAvailableCommands,
  acpCommandHelpText,
  acpCommandInputProblem,
  parseAcpSlashPrompt,
  unknownAcpCommandText,
} from "./commands";
import {
  ACP_MODEL_CONFIG_ID,
  ACP_THOUGHT_LEVEL_CONFIG_ID,
  acpModelChoice,
  acpModelConfigOption,
  acpThoughtLevelConfigOption,
  acpModelValue,
  findAcpModelChoice,
  isRecordedModelAChoice,
  type AcpModelBinding,
  type AcpModelChoice,
  type AcpModelSource,
  type AcpTurnSettings,
} from "./models";
import { buildAcpSessionTools } from "./roster";
import { AcpClientRequests, type AcpClientRequestOutcome, type LateAnswerListener } from "./client-requests";
import { AcpDispatcher, type AcpDispatchOutcome } from "./dispatch";
import { AcpLineFramer, encodeAcpMessage } from "./framing";
import {
  AcpError,
  JSON_RPC_ERROR_CODES,
  invalidParams,
  invalidRequest,
  notificationMessage,
  type JsonRpcErrorObject,
  type JsonRpcNotificationMessage,
  type JsonRpcResponseMessage,
} from "./jsonrpc";
import {
  ACP_AGENT_METHODS,
  ACP_CLIENT_METHODS,
  KERYX_AGENT_CAPABILITIES,
  KERYX_AUTH_METHODS,
  negotiateProtocolVersion,
  requireObjectParams,
  requireStringField,
  SYSTEM_NOTE_META,
  textBlock,
  type AcpClientCapabilities,
  type AcpImplementation,
  type AcpInitializeResponse,
  type AcpListSessionsResponse,
  type AcpLoadSessionResponse,
  type AcpNewSessionResponse,
  type AcpPlanEntry,
  type AcpPromptResponse,
  type AcpReadTextFileRequest,
  type AcpReadTextFileResponse,
  type AcpRequestPermissionRequest,
  type AcpRequestPermissionResponse,
  type AcpSessionInfo,
  type AcpSessionNotification,
  type AcpSessionConfigOption,
  type AcpSessionUpdate,
  type AcpSetSessionConfigOptionResponse,
  type AcpStopReason,
  ACP_CANCEL_REQUEST_METHOD,
  KERYX_ASSISTANT_PROJECT_TURN_UPDATE,
  KERYX_HUB_SHARE_TURN_UPDATE,
  KERYX_HUB_SHARE_UPDATE,
  KERYX_SESSION_SYNC_UPDATE,
  KERYX_REQUESTS_METHOD,
  type AcpRequestsResult,
} from "./protocol";
import { REQUEST_QUERY_MAX_IDS, startClientRequestBridge, type BridgeSettleActor } from "./request-registry";
import type { SettledState } from "../assistant/request-registry";
import { acceptIssueTurn, issuePreparationIncomplete, issuePreparationPrompt, issueTurnWorking, startIssueSessionActivity, answerIssueQuestion, issueContextForSession, issueQuestionsToRestore, finishIssueQuestionRecovery, rememberIssueQuestion, settleIssueTurn } from "../session/issues/runtime";
import { renderAcpPrompt } from "./prompt-content";
import { AcpSessionRegistry, AcpSessionTranscriptUnreadableError, syncAcpArchive, type AcpSessionState } from "./session";
import { SessionMcpGrants } from "./mcp-grants";
import { catalogDestructiveResolver, catalogFingerprintResolver } from "../mcp-servers/approval-render";
import {
  acpMcpSetKey,
  firstPartyFloorExempt,
  firstPartyShowsOnly,
  parseAcpMcpServers,
  startAcpSessionMcp,
  type AcpMcpServerProblem,
  type AcpSessionMcp,
  type ParsedAcpMcpServers,
} from "./session-mcp";
import type { ConnectFn } from "../mcp-servers/manager";
import type { JsonRpcId } from "./jsonrpc";
import type { McpToolBinding } from "../commands/interactive-agent-tools";
import { DEFAULT_PERMISSION_MODE, isPermissionMode, type PermissionMode } from "../commands/permission-mode";
import { createDefaultSearchProviderController, type SearchProviderController } from "../harness/search";
import { ASK_USER_CANCEL, type AskUserAnswer, type AskUserFn } from "../harness/tool/builtin/ask-user-tool";
import { ASK_USER_ALREADY_SHOWN } from "../lib/ask-user-contract";
import { createJobRegistry, type JobRegistry } from "../harness/tool/builtin/background-job-registry";
import type { NormalizedUsage } from "../harness/provider/types";
import { getProjectPermissionMode } from "../lib/permission-mode-config";
import { mergeCatalogs } from "../mcp-servers/catalog";
import { createMcpRuntime, within, type McpRuntime } from "../mcp-servers/runtime";
import { acpMcpBinds, mergeAcpMcp } from "./merged-mcp";
import { getExecutionPlan, subscribeExecutionPlans, type ExecutionPlan } from "../session/execution-plan";
import { askUserAnswerFromResult, askUserParams, clientAnswersAskUser, desktopAskAnswered } from "./ask-user";
import { createNativeQuestionJournal, DESKTOP_DECISION_CHANNEL } from "../session/question-journal";
import {
  acpModeState,
  DEFAULT_ACP_PROFILE,
  isShellBehaviourProfile,
  KERYX_ACP_EXTENSION_METHODS,
  keryxAcpInfo,
  keryxAcpProfileMeta,
  type AcpProfile,
} from "./profile";
import { ensureAssistantWorkspace } from "./assistant-workspace";
import {
  clientSendsToProject,
  clientSetsSessionModel,
  clientTargetsSession,
  lateSendToProjectNote,
  sendToProjectWaitMs,
  type AcpAssistantToolsInput,
  type NewSessionModel,
  type ProjectRequestRoute,
  type ProjectRequestsPort,
  type ProjectClient,
  type SendToProjectFn,
  unknownAsClosed,
  type SetSessionModelFn,
  resolveProject,
} from "./assistant-tools";
import { loadShellConfig } from "../lib/shell-config";
import {
  clientReturnsProjectReplies,
  parseProjectReply,
  projectFollowUpHeadline,
  projectFollowUpReplayHeadline,
  projectFollowUpPrompt,
  ProjectReplyWaits,
  type ProjectFollowUp,
  type ProjectReply,
  projectName,
} from "./assistant-project-replies";
import { type AnsweredTurn, ReplyRecovery, REPLY_RECOVERY_POLL_MS, sessionHolder, startedBy } from "./assistant-reply-recovery";
import { AWAITED_REPLY_TRIES_MAX, type AwaitedReply, dropAwaitedReply, excludeAnsweredTurn, keepAwaitedReply, takeAwaitedReplies, updateAwaitedReply } from "../assistant/awaited-replies";
import { assistantWorkspaceDir } from "../lib/keryx-home";
import { lastKnownAssistantProjects, listAssistantProjects, type AssistantProject, type ProjectRefreshSeams } from "./assistant-project-refresh";
import { ADDRESS_BOOK_CHAT_WAIT_MS, type AddressBook, addressBookDue, addressBookEnabled, readAddressBook, refreshAddressBook, storeDesktopProjects } from "../assistant/address-book";
import { findMentions, isMentionNote, mentionNote, resolveMention, type MentionResolution } from "../assistant/mentions";
import { withAddressBook } from "./assistant-address-book";
import { parseDesktopProjects, type DesktopProject } from "./assistant-projects";
import { listLiveSessions, type SessionFeedDeps } from "../assistant/session-feed";
import { buildAcpShellSessionTools, clientOpensScheduleEditor, clientShowsOperatorCards, withHostToolCallId, withWorkOrigin, type AcpShellRosterInput } from "./shell-roster";
import { alwaysAsks, beganInTelegram, beganOutside, joinOrigins, modeForOrigin, storedOrigin, type WorkOrigin, type WorkOriginRef } from "../harness/tool/builtin/work-origin";
import type { ShellConfirmAction, ShellView } from "./shell-views";
import type { FlatPickerProvider } from "../harness/routing/table";
import { createSessionRoutingCatalogue } from "../harness/routing/session-catalogue";
import { decideTurnReasoningEffort, modelOwnDefaultEffort, type ReasoningEffortTier } from "../harness/routing/reasoning-effort-turn";
import { createModelProfileReader } from "../harness/routing/session-capability";
import { effectiveReasoningEffort } from "../harness/routing/model-capability-resolve";
import type { ModelCapabilityProfile } from "../harness/routing/model-capability";
import { reasoningCommandModelOf, reasoningCommandReport, type ReasoningCommandReport } from "../commands/reasoning-report";
import { withSessionProvider } from "../commands/spawn-deps";
import { createProvidersHandlers, type AcpProvidersSeams } from "./providers";
import { createRoutingHandlers } from "./shell-routing";
import { createTasksHandlers, taskEventSink } from "./shell-tasks";
import { createVoiceRecapHandlers } from "./shell-voice-recap";
import { clientPreparesReview, type RequestReviewDraft } from "./prepare-review";
import { PREPARE_REVIEW_METHOD } from "./review-draft";
import { PREPARE_SCHEDULE_METHOD } from "./schedule-draft";
import { managedReviewTarget, SESSION_REVIEW_REQUEST_METHOD, SESSION_REVIEWS_METHOD } from "./session-reviews-contract";
import { hostedReviewForTurn, readHostedSessionReview, reviewLaunchOptions, writeHostedSessionReview, type HostedSessionReview } from "./session-review-store";
import { hasReadySoloReview, resumeSessionReview, settleSessionReviews, stopManagedReviewRound, SESSION_REVIEW_HOSTED_ENV, SESSION_REVIEW_OPTIONS_ENV, type DeskReviewOptions } from "../review/session/service";
import { recordSessionReviewRequest, readSessionReviewSummaries, readVisibleSessionReviews, sessionReviewsTool } from "./session-reviews";
import { loadExternalAgentsConfig } from "../commands/external-agent-gates";
import { briefRefusal, ChildChannel, clientManagesChildren, refusalText, type ChildChannelDeps } from "./child-channel";
import { childEditPatch } from "./child-edit-patch";
import { hcAgentLaunchesOf } from "../lib/command-risk";
import { childCommandArgs, createChildPermissionGate, type ChildGateContext, type ChildPermissionRequest } from "./child-channel-gate";
import { assistantAnswersFirst, releaseToOwner } from "../assistant/assistant-hold";
import { readChatMode, writeChatMode } from "../assistant/chat-mode";
import { continueTargetOf } from "../assistant/done-card";
import { type LimitDeps, limitsOn } from "../assistant/limits";
import { assistantProcessIsAlive, runningPid } from "../assistant/telegram-runtime";
import { forwardedReplayText, splitForwarded } from "../assistant/forwarded-message";
import { markOutsideText } from "./assistant-outside-text";
import { childChannelTools } from "./child-channel-tools";
import { ChildWakeController } from "./child-channel-wake";
import { clientRunsTerminal, createSessionExternalRuns, externalRunOriginRefusal, type DelegateTerminalLaunch, type DelegateTurnResult, type SessionExternalRuns } from "./shell-delegate";
import { answerSideQuestion, SideQuestions } from "./side-question";
import { createAcpSpend, type AcpSpendSession } from "./spend-tap";
import { clientControlsSessions, type AskProjectFn, type StopProjectFn } from "./assistant-session-control";
import { MAX_SIDE_QUESTION_LENGTH, SIDE_QUESTION_METHOD } from "./side-question-contract";
import { capResultText, delegateResultNote, parseDelegateNote } from "./delegate-turn-hook";
import {
  clientTakesTerminalResults,
  isStoredTerminalResult,
  parseTerminalResultNote,
  parseTerminalResults,
  storedTerminalRuns,
  TERMINAL_RESULTS_PROMPT,
  trailingNotesAwaitingTurn,
  terminalResultNonce,
  terminalResultNote,
  terminalResultsMeta,
  terminalResultText,
  type TerminalResult,
} from "./terminal-result";
import type { RunExternalFn, CreateRunExternalOptions } from "../harness/run-external-factory";
import type { SlateSessionRef } from "../session/slate-lifecycle";
import { busyRefusalText, findShellCommand, shellAvailableCommands, viewNotServedText } from "./shell-commands";
import {
  createAcpSessionRewind,
  runShellTextCommand,
  type AcpSessionRewind,
  type ShellCommandEffect,
  type ShellCommandHost,
  type ShellCommandOutcome,
} from "./shell-command-runners";
import { subagentMaxPausedWarning } from "../harness/tool/builtin/reviewer-activity";
import { permissionTimeoutNote, resolveAcpPermissionTimeoutMs } from "./permission-timeout";
import { createMetaprojectAdapter } from "../harness/tool/metaproject-adapter";
import type { MetaprojectPort } from "../harness/tool/metaproject-port";

export interface AcpServerOptions {
  /** Test-only binding seam. Production keeps Telegram session control disabled. */
  readonly telegramBindingTestOnly?: { create?: TelegramBindingDependencies["create"] };
  /** Trusted host composition gate; absent by default, never set from an ACP request. */
  readonly telegramSessionEnabled?: boolean;
  /** Operator assistant seam (flow 540). Opt-in is `KERYX_ASSISTANT=1`; these are test seams. */
  readonly assistant?: AcpAssistantOptions;
  /**
   * Wall-clock cap on one `session/request_permission` of a turn the app watches; past it the request is withdrawn
   * and the call denied. `KERYX_ACP_PERMISSION_TIMEOUT_MS` otherwise, else 30 minutes (`resolveAcpPermissionTimeoutMs`).
   */
  readonly permissionTimeoutMs?: number;
  readonly input: AsyncIterable<Uint8Array | string>;
  readonly write: (chunk: string) => void;
  readonly logError: (line: string) => void;
  /**
   * The provider every turn runs against. Absent only together with
   * `providerUnavailable` (flow 287, AC2): the connection still initialises,
   * and every `session/new`/`session/load` is refused with that message —
   * never answered by a stand-in.
   */
  readonly provider?: ProviderPort;
  /** Why there is no provider, naming what to configure and how. Sent as the refusal. */
  readonly providerUnavailable?: string;
  readonly providerId: string;
  readonly modelId: string;
  /** The endpoint `provider` was built with, when it is not the provider's default: a session's children run there too. */
  readonly baseUrl?: string;
  readonly agentInfo?: AcpImplementation;
  /** Test seam: makes the control-nudge nonce of a session on its first prompt (default: `generateControlNonce`). */
  readonly newControlNonce?: () => string;
  readonly dataDir?: string;
  /** Test seam for `_keryx/session_trash`: where the trash is (default: the user's real one). */
  readonly trash?: Pick<TrashOptions, "home" | "platform" | "env">;
  /** Test seam for `_keryx/voice_recap`: how long the recap's model call may take (default: `VOICE_RECAP_TIMEOUT_MS`). */
  readonly voiceRecapTimeoutMs?: number;
  /** Test seam for `_keryx/session_flags`: how long a write waits for another process's flags lock (default: the store's). */
  readonly sessionFlagsLock?: FlagsLockTiming;
  readonly idSeq?: () => string;
  /** Test seam: how a client-supplied MCP server is dialled. The shared dial procedure otherwise. */
  readonly mcpConnect?: ConnectFn;
  /** Parent environment for client-supplied MCP servers (secrets stripped). `process.env` otherwise. */
  readonly mcpEnv?: Record<string, string | undefined>;
  /**
   * The per-turn settings `keryx shell` would apply to this provider
   * (`resolveAcpTurnSettings` in `../commands/acp.ts`). Empty = the agent's
   * own defaults.
   */
  readonly turnSettings?: AcpTurnSettings;
  /**
   * Where the models a session can switch to come from, and how one is built
   * (flow 288, AC5/AC6) — `shellModelSource` in `../commands/acp.ts`, which is
   * `keryx shell`'s picker source and provider factory. Absent: the launch
   * model is the only choice.
   */
  readonly models?: AcpModelSource;
  /** Live routing evidence, distinct from cached picker choices. */
  readonly routingProviders?: (force: boolean) => Promise<readonly FlatPickerProvider[]>;
  /**
   * Called after an EXPLICIT model switch (`session/set_config_option` or
   * `/model`) took effect: never per turn, never on a load's restore. The CLI
   * saves it as `keryx shell`'s saved provider/model, so the terminal and the
   * desktop agree on the default. Best-effort: a throw is logged, not raised.
   */
  readonly rememberModel?: (choice: AcpModelChoice) => void;
  /**
   * Called when a session's reasoning level is set (`/reasoning <level>` or the `thought_level` option), as the
   * terminal's `/reasoning` saves it: the CLI writes keryx shell's saved `reasoningEffort` and answers what a session
   * resolves below its own level now (env > saved > off). Sessions opened afterwards start from that answer; sessions
   * already open keep theirs. Absent: the level is the session's only. Best-effort: a throw is logged, not raised.
   */
  readonly rememberReasoningEffort?: (level: ReasoningEffortLevel) => Pick<AcpTurnSettings, "reasoningEffort" | "reasoningEffortSource">;
  /**
   * The model a NEW session starts on, read again for every `session/new` (the assistant profile:
   * `chat.provider`/`chat.model` of the assistant config, review r2 F-006), so a save made while the process
   * runs applies to the next session without a restart. It wins over the model last picked on this connection
   * when it changed since that pick; an in-chat pick it has not been changed since carries over as before.
   * Undefined, or a reader that throws: the remembered pick, else the launch model. Absent: never consulted.
   */
  readonly newSessionModel?: () => AcpModelChoice | undefined;
  /**
   * The longest a `session/new`/`session/load` waits for the model list
   * (flow 288, T14). `DEFAULT_MODEL_LIST_TIMEOUT_MS` otherwise.
   */
  readonly modelListTimeoutMs?: number;
  /**
   * Environment `buildShellHookRuntime` (flow 306, W6, T15) reads
   * `KERYX_HOOKS`/config-dir overrides from, for each ACP session's hook
   * runtime — `process.env` by default, matching every other real entry
   * point. Exists as its own seam (rather than reusing `mcpEnv`, which is
   * about a DIFFERENT concern — the parent env client-supplied MCP servers
   * inherit) so an in-process test harness can force `KERYX_HOOKS: "off"`:
   * `resolveKeryxArgv`'s `[execPath, scriptPath, ...rest]` fallback resolves
   * `scriptPath` from `process.argv[1]`, which for `bun test` running
   * `runAcpServer` in-process is the TEST RUNNER's own entry, not `keryx`'s
   * — a real subprocess launch of `keryx acp` (`AcpProcessClient`'s
   * `*.process.test.ts` suites) has no such problem and leaves this unset.
   */
  readonly hooksEnv?: NodeJS.ProcessEnv;
  /**
   * Aborted to stop the connection now (SIGTERM/SIGINT in the CLI): input is
   * no longer awaited, running turns are aborted, and every client MCP server
   * is stopped before `runAcpServer` resolves.
   */
  readonly shutdown?: AbortSignal;
  /**
   * `keryx acp --profile` (Keryx Desktop Client M1, specification §3). `editor`
   * (the default) is the narrowed editor agent, unchanged; `shell` adds the
   * `keryx shell` roster, permission modes, `ask_user`, and plan/usage/title
   * updates. `assistant` (flow 541) is the shell profile with every session
   * bound to `assistantWorkspace` and the roster built with the assistant's tools (`assistant-tools.ts`).
   */
  readonly profile?: AcpProfile;
  /**
   * Assistant profile: the workspace every session is bound to, whatever `cwd` the client sends;
   * created on the first `session/new`. `assistantWorkspaceDir()` (`~/.keryx/assistant`) otherwise.
   * Ignored by the other profiles. Test seam.
   */
  readonly assistantWorkspace?: string;
  /**
   * Assistant profile test seam: the sources `sessions_list` reads (`listLiveSessions`), over the defaults
   * (`shellConfigDir` and `dataDir`). The real sources otherwise. `projects_list` reads the registry in
   * `shellConfigDir`.
   */
  readonly assistantSessionFeed?: SessionFeedDeps;
  /** Assistant profile test seam: how and how long `projects_list` / `project_session_send` check the registered paths. */
  readonly assistantProjectRefresh?: ProjectRefreshSeams;
  /**
   * Assistant profile: the `<provider>/<model>` a project session starts on by default (keryx shell's saved selection,
   * the one a project session's model pick saves), read for each send that opens a new session; undefined when none is
   * saved. A new session the call names no model for runs on it, so a project kept on a model on purpose stays on it;
   * the chat's model only when there is none. `loadShellConfig(shellConfigDir)`'s provider/model otherwise. Test seam.
   */
  readonly projectDefaultModel?: () => string | undefined;
  /** Shell profile: a project's stored default mode. `getProjectPermissionMode` otherwise. */
  readonly permissionModeDefault?: (projectRoot: string) => PermissionMode | undefined;
  /**
   * Shell profile: keryx's own configured MCP servers for a project root, built
   * the way `keryx shell` builds them (`createMcpRuntime`). One per root per
   * connection, started lazily by the first turn and closed when the
   * connection ends. `configured` answers whether `start` would give a
   * runtime WITHOUT starting one (`/status` asks it). `KERYX_MCP_RUNTIME`
   * otherwise: every root gets a runtime. Test seam.
   */
  readonly keryxMcp?: AcpKeryxMcpSource;
  /** Shell profile: `web_search`/`web_fetch`'s controller. `createDefaultSearchProviderController()` otherwise. */
  readonly searchController?: SearchProviderController;
  /**
   * Shell profile: builds the provider a `spawn_subagent` child runs on, the way `keryx shell`'s
   * factory does (`realMakeProvider`). Absent: a child can run only on its parent's own model.
   */
  readonly makeProvider?: (providerId: string, modelId: string, baseUrl?: string) => ProviderPort;
  /** Shell profile test seam: builds a session's roster. `buildAcpShellSessionTools` otherwise. */
  readonly buildShellRoster?: (input: AcpShellRosterInput) => InteractiveTool[];
  /** Shell profile: the user-global config directory `_keryx/command`'s settings commands read and write. The default one otherwise. Test seam. */
  readonly shellConfigDir?: string;
  /** Test seam: the poll interval of a session's Hub share. The transport's own interval otherwise. */
  readonly hubSharePollMsTestOnly?: number;
  /** Assistant profile test seam: the shell audit journal's store (ADR-0003). The file under `assistant.dir` otherwise. */
  readonly shellAuditStoreTestOnly?: ShellAuditStore;
  /** Shell profile test seam for `/delegate`: the external-run port. `createLazyRunExternal` otherwise. */
  /** Test seam: the environment the external-agent gate reads for `/delegate` in a terminal (transport, CI markers). */
  readonly externalGateEnv?: Readonly<Record<string, string | undefined>>;
  readonly makeRunExternal?: (options: CreateRunExternalOptions) => RunExternalFn;
  /** Shell profile test seam for the external child channel: its process, git and worktree ports and its gate. */
  readonly childChannelDeps?: ChildChannelDeps;
  /** Shell profile test seams for `_keryx/providers/*`: the config directory, environment and network it uses. */
  readonly providers?: AcpProvidersSeams;
  /** Shell profile test seams for `_keryx/hub_sessions` and `_keryx/hub_session_pull`: the binding, environment and transport they use. */
  readonly hubSessions?: Omit<AcpHubSessionsHost, "requireInitialized" | "dataDir">;
  /** Shell profile test seam for the child channel's idle wake (§6.3): the environment `resolveMaxAutoWake()` reads. */
  readonly childWakeEnv?: Readonly<Record<string, string | undefined>>;
}

export type { AcpTurnSettings } from "./models";

/** Where the shell profile gets keryx's own MCP runtime for a project root. */
export interface AcpKeryxMcpSource {
  /** Whether `start(root)` would give a runtime. Starts nothing. */
  readonly configured: (projectRoot: string) => boolean;
  readonly start: (projectRoot: string) => McpRuntime | undefined;
}

/** The production source: `keryx shell`'s runtime, which every root has (it may list no servers). */
const KERYX_MCP_RUNTIME: AcpKeryxMcpSource = {
  configured: () => true,
  start: (cwd) => createMcpRuntime({ cwd, gitRoot: cwd }),
};

/**
 * How long a shutdown waits for the turns it aborted to unwind and persist
 * before the sessions are released (PR #1213 review logic-w8 LOGIC-W8-001). A
 * turn still running past it loses its persist, as the process is exiting.
 */
const SHUTDOWN_TURN_GRACE_MS = 2_000;

/** Retries of one model round before a provider failure ends a Desktop turn, and the most time they take, whatever the provider asks for. */
const DESKTOP_RECOVERY_MAX_RETRIES = 12;
const DESKTOP_RECOVERY_MAX_MS = 5 * 60_000;

/** `raceProjectedApproval`'s Desktop answer that its claim could not use (slice 5): the record follows what the tool got. */
const RACED_ANSWER_UNUSED = { by: "keryx", where: "session", reason: "the Desktop answer came after the decision was settled; it was not used" } as const;
/** Shown in the chat when the decision journal failed; the journal's own message can name local paths, so it is not passed on. */
const DESKTOP_JOURNAL_NOTE = "The decision journal could not record this question; it was asked without a journal record.";

/**
 * Shell profile: the most sessions one connection holds before an idle one is
 * released (PR #1213 r04, live sessions). Only a session with no running turn,
 * no running shell task and no request working on it is released; when every
 * held session is busy, all stay held and the new one is still opened.
 */
export const MAX_HELD_SESSIONS = 8;

/** The reason, and `SessionEnd` reason, of a session the idle cap released. */
export const IDLE_CAP_RELEASE_REASON = "idle-cap";

/** The `SessionEnd` reason of a session whose shell-profile `session/new`/`session/load` failed. */
const OPEN_FAILED_END_REASON = "session-open-failed";

/** The `SessionEnd` reason of a held session the client moved to the trash. */
const TRASHED_END_REASON = "session-trashed";

/** The ACP plan status for one keryx execution-plan status. */
function acpPlanStatus(status: string): AcpPlanEntry["status"] {
  if (status === "in_progress") return "in_progress";
  if (status === "completed" || status === "skipped") return "completed";
  return "pending";
}

/** A keryx execution plan as ACP `plan` entries; the keryx status rides in `_meta.keryx`. */
export function acpPlanEntries(plan: ExecutionPlan): AcpPlanEntry[] {
  return plan.items.map((item) => ({
    content: item.title,
    priority: "medium",
    status: acpPlanStatus(item.status),
    _meta: { keryx: { id: item.id, status: item.status } },
  }));
}

/** Token sums for `usage_update`. The cache counts are SUBSETS of `inputTokens` (see `NormalizedUsage`), never added to it. */
interface TokenTally {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

const NO_TOKENS: TokenTally = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

const addUsage = (tally: TokenTally, usage: NormalizedUsage): TokenTally => ({
  inputTokens: tally.inputTokens + (usage.inputTokens ?? 0),
  outputTokens: tally.outputTokens + (usage.outputTokens ?? 0),
  cacheReadTokens: tally.cacheReadTokens + (usage.cacheReadTokens ?? 0),
  cacheWriteTokens: tally.cacheWriteTokens + (usage.cacheWriteTokens ?? 0),
});

const DEFAULT_AGENT_INFO: AcpImplementation = { name: "keryx", version: "0" };

/** How long a new or loaded session waits for the model list before answering with the launch model only. */
export const DEFAULT_MODEL_LIST_TIMEOUT_MS = 8_000;

function finishReasonToStopReason(finishReason: AgentFinishReason | undefined): AcpStopReason {
  switch (finishReason) {
    case "budget":
      return "max_tokens";
    case "tool-call-budget":
      return "max_turn_requests";
    case "interrupted":
      return "cancelled";
    case "no-progress":
    case undefined:
      return "end_turn";
  }
}

/**
 * The turn slots of a connection, with a hook on every slot taken and released: the assistant service's turn capture
 * (ADR-0002, slice 2) follows them without touching the places that take a slot.
 */
class TurnSlots<V> extends Map<string, V> {
  onTake: ((sessionId: string) => void) | undefined;
  onRelease: ((sessionId: string) => void) | undefined;
  override set(sessionId: string, slot: V): this {
    this.onTake?.(sessionId);
    return super.set(sessionId, slot);
  }
  override delete(sessionId: string): boolean {
    this.onRelease?.(sessionId);
    return super.delete(sessionId);
  }
}

/** The most updates of one running turn kept for a client that attaches to the assistant service during it. */
const TURN_CAPTURE_MAX_UPDATES = 5_000;

function refuse(error: JsonRpcErrorObject): never {
  throw new AcpError(error.code, error.message, error.data);
}

/** Runs one ACP agent-server connection to completion (until `input` ends). */
/** The least time between two rebuilds of the address book for an unknown @handle (ADR-0005 decision 2). */
const MENTION_REFRESH_MS = 30_000;

export async function runAcpServer(options: AcpServerOptions): Promise<void> {
  let initialized = false;
  let clientCapabilities: AcpClientCapabilities | undefined;
  const profile: AcpProfile = options.profile ?? DEFAULT_ACP_PROFILE;
  // One shell-behaviour switch: the assistant profile is the shell profile with a pinned root.
  const shellProfile = isShellBehaviourProfile(profile);
  // Absolute, so the registry's root and the held-session check (`resolveProjectRoot`) compare one path.
  const assistantWorkspace = profile === "assistant" ? resolvePath(options.assistantWorkspace ?? assistantWorkspaceDir()) : undefined;
  const slashCommands = shellProfile ? ACP_SHELL_SLASH_COMMANDS : ACP_SLASH_COMMANDS;
  const idSeq = options.idSeq ?? (() => randomUUID());
  const registry = new AcpSessionRegistry({
    providerId: options.providerId,
    modelId: options.modelId,
    ...(options.dataDir !== undefined ? { dataDir: options.dataDir } : {}),
    ...(assistantWorkspace !== undefined ? { pinnedRoot: () => ensureAssistantWorkspace(assistantWorkspace) } : {}),
  });

  /**
   * The directory a request's `cwd` names for the session store: the assistant workspace when pinned. The workspace
   * is created (and its root pin written) first, so a request that arrives before the first `session/new` is not
   * resolved by walking up from `~/.keryx/assistant` to a git home. Idempotent.
   */
  function storeCwd(requested: string): string {
    return assistantWorkspace === undefined ? requested : ensureAssistantWorkspace(assistantWorkspace);
  }

  /** `_keryx/hub_sessions`, `_keryx/hub_session_pull` and `_keryx/routing/get|set` in the assistant profile: always the workspace, never the client's cwd. */
  const pinnedProjectCwd = assistantWorkspace === undefined ? undefined : (): string => ensureAssistantWorkspace(assistantWorkspace);

  const writeMessage = (message: JsonRpcResponseMessage | JsonRpcNotificationMessage): void => {
    options.write(encodeAcpMessage(message));
  };

  // Operator assistant (flow 540): undefined unless this connection opted in, read once here. The assistant
  // profile is the assistant's own chat (flow 541): its approvals always race a relay leg to the assistant's bot.
  const assistant = createAssistantSeam(assistantSeamOptionsFor(profile, options.assistant));
  /** The assistant chat mirrored into its Telegram topic, both ways. */
  // A reply to a voice note is retold for the ear by the voice-recap request of this same server (set below).
  let spokenRecap: ((params: unknown) => Promise<unknown>) | undefined;
  const chatBridge =
    profile === "assistant"
      ? createChatBridge(options.assistant, process.pid, {
          recap: async (reply, sessionId) => {
            if (sessionId === undefined || spokenRecap === undefined) return undefined;
            const answer = (await spokenRecap({ sessionId, text: reply })) as { recap?: unknown } | null;
            return typeof answer?.recap === "string" ? answer.recap : undefined;
          },
        })
      : undefined;

  const captureVoiceRecap = <T extends { readonly requests: Readonly<Record<string, (params: unknown) => Promise<unknown>>> }>(handlers: T): T => {
    spokenRecap = handlers.requests[KERYX_ACP_EXTENSION_METHODS.voiceRecap];
    return handlers;
  };

  // This integration is not advertised and defaults closed until delegated turns,
  // permissions and question projection have their own trusted execution boundary.
  const telegramBindings = new TelegramSessionBindings({
    incarnation: randomUUID(),
    generation: () => randomUUID(),
    held: (sessionId) => {
      const state = registry.get(sessionId);
      return state === undefined ? undefined : { project: state.resolvedRoot, lease: state.lease };
    },
    owns: (sessionId, lease) => registry.get(sessionId)?.lease === lease && registry.canPersist(sessionId),
    create: options.telegramBindingTestOnly?.create ?? ((input) => new RemoteClient({
      sessionId: input.sessionId, project: input.project, owner: input.owner,
      ...(input.topicName === undefined ? {} : { name: input.topicName }),
      ...(options.shellConfigDir === undefined ? {} : { dir: options.shellConfigDir }),
      onLine: input.onLine, onStatus: input.onStatus, onChannelRevoked: input.onChannelRevoked, hubLink: input.hubLink,
    })),
    hubLink: (sessionId) => {
      const dir = registry.get(sessionId)?.handle.dir;
      return dir === undefined ? undefined : hubSessionLinkOf(dir);
    },
    onStop: (sessionId, generation) => stopTelegramTurn(sessionId, generation),
    isBusy: (sessionId) => activeTurns.has(sessionId),
    onInput: async (input) => {
      if (activeTurns.has(input.sessionId) || opening.has(input.sessionId) || childWakes.isWaking(input.sessionId)) return "busy";
      if (stopping || inputEnded || !registry.canPersist(input.sessionId)) return "refused";
      const task = tracked(handleSessionPrompt({ sessionId: input.sessionId, prompt: [{ type: "text", text: input.text }] }, { source: "telegram", ...input }));
      void task.catch(() => telegramBindings.send(input.sessionId, input.generation, "The Telegram turn failed.").catch(() => false));
      return "accepted";
    },
    onState: (state) => {
      writeMessage(notificationMessage(ACP_CLIENT_METHODS.sessionUpdate, { sessionId: state.sessionId, update: { sessionUpdate: "_keryx/telegram/session", telegram: state } }));
    },
  });

  function desktopTelegramOptedIn(): boolean {
    const keryx = clientCapabilities?._meta?.["keryx"];
    return typeof keryx === "object" && keryx !== null && (keryx as Record<string, unknown>).telegramSession === true;
  }

  function telegramControlEnabled(): boolean {
    return shellProfile && (options.telegramBindingTestOnly !== undefined || (options.telegramSessionEnabled === true && desktopTelegramOptedIn()));
  }

  async function handleTelegramSession(params: unknown): Promise<import("./telegram-session").TelegramSessionState> {
    requireInitialized(ACP_TELEGRAM_SESSION_METHOD);
    refuseIfStopping(ACP_TELEGRAM_SESSION_METHOD);
    const request = parseTelegramSessionRequest(params);
    if (request === undefined) refuse(invalidParams(`${ACP_TELEGRAM_SESSION_METHOD}: invalid request`));
    const state = registry.get(request.sessionId);
    if (state === undefined || !registry.canPersist(request.sessionId)) {
      return { sessionId: request.sessionId, state: "unavailable", reason: "lease-lost" };
    }
    if (!telegramControlEnabled()) return unavailableTelegramSession(request.sessionId);
    const current = telegramBindings.status(request.sessionId);
    // A session that is not shared says already in its status what sharing it needs, not only once somebody tries.
    const checks = request.operation === "attach" || (request.operation === "status" && current.state === "detached" && current.reason === undefined);
    if (checks && options.telegramBindingTestOnly === undefined) {
      const status = await new ChannelsClient({ dir: options.shellConfigDir }).status();
      if (!status.ok) return { sessionId: request.sessionId, state: "unavailable", reason: "serve-unavailable" };
      const capability = (status.value as unknown as { capabilities?: { desktopTelegram?: unknown } }).capabilities?.desktopTelegram;
      if (capability !== 1) return unavailableTelegramSession(request.sessionId);
      const bot = status.value.telegram.state;
      if (bot !== "connected") return { sessionId: request.sessionId, state: "unavailable", reason: bot === "off" ? "bot-not-running" : "pairing-required" };
      if (registry.get(request.sessionId) !== state || !registry.canPersist(request.sessionId)) return { sessionId: request.sessionId, state: "unavailable", reason: "lease-lost" };
    }
    // Read again: the check above waited.
    if (request.operation === "status") return telegramBindings.status(request.sessionId);
    if (request.operation === "detach") return telegramBindings.detach(request.sessionId);
    return telegramBindings.attach(request.sessionId, request.topicName);
  }

  /**
   * Work to run right AFTER the reply to one request id has been written.
   *
   * A `session/update` for a session is only meaningful to a client that has
   * been told the session exists, i.e. after `session/new`'s response. The
   * MCP start-up report below is the one notification keryx emits outside a
   * turn, so it is ordered by this hook rather than by a timer.
   */
  const afterReply = new Map<string, (() => void)[]>();
  const replyKey = (id: JsonRpcId): string => JSON.stringify(id);
  const onReplied = (id: JsonRpcId, work: () => void): void => {
    const key = replyKey(id);
    afterReply.set(key, [...(afterReply.get(key) ?? []), work]);
  };

  /**
   * Client-supplied MCP servers (flow 287, AC3), SHARED per connection.
   *
   * Zed keeps one agent process and sends its whole `mcpServers` list with
   * every `session/new` — every new thread. Starting a set per session would
   * hold N threads × M servers child processes until stdin closed. So a
   * running set is keyed by the CONTENT of the list it was started from
   * (`acpMcpSetKey`: every entry's name, command, args, env and working
   * directory, hashed), and every session that sends the same list binds to
   * the one set.
   *
   * Reference-counted by binding rather than kept for the whole connection:
   * ACP gives a session no end (keryx advertises no `session/close`), so the
   * unbinds are an editor-profile `session/load` rebinding a session to a
   * different list and, in the shell profile, the idle cap releasing a session
   * (`teardownSession`) — and when that leaves a set with no session, it is
   * stopped then instead of lingering. Everything still running is stopped when
   * the connection ends.
   */
  interface SharedMcpSet {
    readonly key: string;
    readonly mcp: AcpSessionMcp;
    readonly sessions: Set<string>;
  }
  const mcpSets = new Map<string, SharedMcpSet>();
  const sessionMcp = new Map<string, SharedMcpSet>();
  /** Closes started by an unbind, awaited at connection close with the rest. */
  const retiring: Promise<void>[] = [];

  /**
   * Assistant service (ADR-0002, slice 2): the client is the service, which hands this one connection to every app that
   * attaches to it. Only then is a running turn captured, a held session's reload allowed while it runs, and a replay
   * marked; any other client sees none of it.
   */
  const servesAssistantService = (): boolean =>
    profile === "assistant" && (clientCapabilities?._meta?.["keryx"] as { assistantService?: unknown } | undefined)?.assistantService === true;
  /** Behind the assistant service: what the one attached app that does project work declared, as the service last said. */
  let attachedProjectClient: AcpClientCapabilities | undefined;
  /** The capabilities project sends go by: the attached app's behind the service, else the session's own client's. */
  const projectCapabilities = (sessionId: string): AcpClientCapabilities | undefined =>
    servesAssistantService() ? attachedProjectClient : registry.get(sessionId)?.clientCapabilities;
  /** `_keryx/assistant/project_client`: taken only from the assistant service, which speaks for the apps attached to it. */
  function handleProjectClient(params: unknown): void {
    if (!servesAssistantService()) {
      options.logError(`acp: ${KERYX_ACP_EXTENSION_METHODS.assistantProjectClient} ignored: the client is not the assistant service`);
      return;
    }
    const flags = typeof params === "object" && params !== null ? (params as { capabilities?: unknown }).capabilities : undefined;
    attachedProjectClient = typeof flags === "object" && flags !== null && !Array.isArray(flags) ? { _meta: { keryx: flags as Record<string, unknown> } } : undefined;
  }
  /** The running turn of a session, as an app attaching mid-turn is shown it: where history stood, and what it streamed. */
  const turnCaptures = new Map<string, { historyLength: number; updates: AcpSessionUpdate[]; dropped: number }>();
  /** Set while a reload replays: the updates sent are marked `_meta.keryx.replay` for the service to route. */
  let replaying = false;
  const markedReplay = (update: AcpSessionUpdate): AcpSessionUpdate => {
    const meta = (update as { _meta?: Record<string, unknown> })._meta;
    const keryx = meta?.["keryx"] as Record<string, unknown> | undefined;
    return { ...update, _meta: { ...meta, keryx: { ...keryx, replay: true } } } as AcpSessionUpdate;
  };
  const sendUpdate = (sessionId: string, update: AcpSessionUpdate): void => {
    const capture = replaying ? undefined : turnCaptures.get(sessionId);
    if (capture !== undefined) {
      if (capture.updates.length < TURN_CAPTURE_MAX_UPDATES) capture.updates.push(update);
      else capture.dropped += 1;
    }
    const notification: AcpSessionNotification = { sessionId, update: replaying ? markedReplay(update) : update };
    writeMessage(notificationMessage(ACP_CLIENT_METHODS.sessionUpdate, notification));
  };

  const clientRequests = new AcpClientRequests({
    send: (message) => {
      options.write(encodeAcpMessage(message));
    },
    // `withdraw`'s `$/cancel_request` (a child's permission request, external child channel §7.3).
    notify: (message) => writeMessage(message),
    idSeq,
  });

  /**
   * Assistant v2 P2 (`request-registry.ts`, ADR-0001): every `_keryx/ask_user` and `session/request_permission` this
   * connection raises opens, settles and closes through the request registry: the assistant chat's own and a project
   * session's alike. There is no other close path (AV-2.6): the registry's `settled` event is what reaches the client.
   */
  const requestBridge = startClientRequestBridge({
    ...(options.assistant?.dir !== undefined ? { dir: options.assistant.dir } : {}),
    sourceKind: profile === "assistant" ? "assistant-chat" : "project-session",
    sendUpdate,
    refused: (sessionId, message) => {
      sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: textBlock(`${message}\n`), _meta: SYSTEM_NOTE_META });
      options.logError(`acp: session ${sessionId}: ${message}`);
    },
    // A record settled by another process withdraws the client request it raised here (ACP's `$/cancel_request`).
    withdraw: (requestId, reason, late) => clientRequests.withdraw(requestId, reason, late),
    logError: (message) => options.logError(`acp: ${message}`),
  });
  /** Assistant profile (assistant v2 P5): the "done" card of each driven turn that ends, in Telegram and in the chat. */
  const doneCards = profile === "assistant"
    ? createDoneCards({
        ...(options.assistant === undefined ? {} : { assistant: options.assistant }),
        registry: requestBridge.registry,
        canAsk: (sessionId) => !stopping && registry.canPersist(sessionId) && clientAnswersAskUser(registry.get(sessionId)?.clientCapabilities),
        ask: (params, onId) => clientRequests.request(KERYX_ACP_EXTENSION_METHODS.askUser, params, onId),
        withdraw: (requestId, reason, late) => clientRequests.withdraw(requestId, reason, late),
        sendUpdate,
        refused: (sessionId, message) => sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: textBlock(`${message}\n`), _meta: SYSTEM_NOTE_META }),
        logError: (message) => options.logError(`acp: ${message}`),
      })
    : undefined;

  /** Assistant profile: where the daily spend limit (ADR-0006 §3) is read, and its card in the chat. */
  const limitDeps: LimitDeps = { dir: options.assistant?.dir, dataDir: options.dataDir ?? options.shellConfigDir, env: options.assistant?.env ?? process.env };
  const limitCards = profile === "assistant"
    ? createLimitCards({
        registry: requestBridge.registry,
        canAsk: (sessionId) => !stopping && registry.canPersist(sessionId) && clientAnswersAskUser(registry.get(sessionId)?.clientCapabilities),
        ask: (params, onId) => clientRequests.request(KERYX_ACP_EXTENSION_METHODS.askUser, params, onId),
        withdraw: (requestId, reason, late) => clientRequests.withdraw(requestId, reason, late),
        sendUpdate,
        refused: (sessionId, message) => sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: textBlock(`${message}\n`), _meta: SYSTEM_NOTE_META }),
        logError: (message) => options.logError(`acp: ${message}`),
      })
    : undefined;

  /**
   * Assistant v2 P4 (AV-4.3, ADR-0003): the assistant chat's own `shell_exec` is written to the shell audit journal.
   * Only the assistant profile; a project session's commands are not. A failed write is logged, never the command's.
   */
  const shellAudit = profile === "assistant"
    ? new ShellAuditJournal({
        store: options.shellAuditStoreTestOnly ?? fileShellAuditStore(options.assistant?.dir),
        onError: (message) => options.logError(`acp: ${message}`),
      })
    : undefined;

  /** The spend ledger (ADR-0006 S1, on unless `KERYX_SPEND_LEDGER=0`): one line per model call of this connection's sessions. */
  const spend = createAcpSpend({
    assistant: profile === "assistant",
    env: options.assistant?.env ?? process.env,
    brokerDir: options.assistant?.dir,
    dataDir: options.dataDir,
    configDir: options.shellConfigDir,
    onError: (message) => options.logError(`acp: ${message}`),
  });
  /** The assistant chat's errands (ADR-0006 S4): undefined with the flag off, and then nothing reads or writes any. */
  const errandStore = profile === "assistant" && errandsEnabled(options.assistant?.env ?? process.env)
    ? { dir: options.assistant?.dir, dataDir: options.dataDir, env: options.assistant?.env ?? process.env }
    : undefined;
  const errandLinks = errandStore === undefined ? undefined : createErrandLinks(errandStore, (message) => options.logError(`acp: ${message}`));
  /** Why an errand's own limit stops work (ADR-0006 S5); undefined with errands or limits off. */
  const errandLimit = errandStore === undefined ? undefined : errandStops(errandStore);
  // Limits are off, and no assistant process is there to take the pauses back: a running one does it itself, or checks the limits.
  if (errandStore !== undefined && !limitsOn(errandStore.env) && runningPid(errandStore.dir, options.assistant?.processIsAlive ?? assistantProcessIsAlive) === null) releaseLimitPauses(errandStore);
  /** What the turn costs is the errand's too: the ledger knows the turn by its id. A turn counts for one errand, the first. */
  const countTurnFor = (turn: AcpActiveTurn, errandId: string): void => {
    if (turn.hubTurnId === undefined || turn.countedFor !== undefined || !spendLedgerOn(options.assistant?.env ?? process.env)) return;
    turn.countedFor = errandId;
    errandLinks?.turn(errandId, turn.hubTurnId);
  };
  /** Where a call that puts work into a project session goes, as far as it says. A new session is no errand's yet. */
  const workCallOf = (sessionId: string, tool: string, input: Record<string, unknown>): WorkCall => {
    const turn = activeTurns.get(sessionId);
    const about: WorkCall = { turnErrand: turn?.errandId };
    if (!tool.startsWith("project_session_")) return about;
    const text = (key: string): string | undefined => (typeof input[key] === "string" ? input[key].trim() : undefined);
    const named = tool === "project_session_send" ? text("errand") : undefined;
    if (tool === "project_session_send" && input["newSession"] === true) return { ...about, named };
    const resolved = resolveProject(withStoredBook(lastKnownAssistantProjects(options.shellConfigDir, desktopProjects, () => undefined)), text("project") ?? "");
    return {
      ...about,
      named,
      sessionId: tool === "project_session_ask" ? undefined : text("sessionId") ?? (tool === "project_session_send" ? continueTargetOf(turn?.task)?.sessionId : undefined),
      project: resolved.ok ? resolved.value.path : undefined,
    };
  };
  const chatErrandsFor = (sessionId: string): { errands?: ChatErrands } =>
    errandStore === undefined ? {} : { errands: { store: errandStore, finished: (id) => void activeTurns.get(sessionId)?.finishedErrands?.add(id) } };
  /** The session a call outside the turn loop belongs to, with the turn that is running, if any. */
  const spendSession = (sessionId: string, projectRoot: string): AcpSpendSession => {
    const turnId = activeTurns.get(sessionId)?.hubTurnId;
    return { sessionId, projectRoot, ...(turnId === undefined ? {} : { turnId }) };
  };

  /**
   * Set false the first time this client proves it cannot answer a permission
   * request (it refused the method, or answered something that is not an
   * answer).
   *
   * ACP v1 has NO client capability for permissions — `ClientCapabilities` is
   * `fs`, `terminal`, `session`, `auth`, `elicitation` and nothing else, and
   * the spec simply requires every client to implement
   * `session/request_permission`. So "this client cannot be asked" is not
   * something keryx can read off `initialize`; it is something it DISCOVERS,
   * once, from the first answer. After that every gated call is denied
   * locally: asking again would flood a client that already said it has no
   * such method, and — the part that matters for AC3 — a call nobody can
   * authorise must not run. Denied, never approved-by-default.
   */
  let clientAnswersPermissions = true;

  /**
   * One `session/prompt` in flight for one session (flow 285, T10 — AC4).
   *
   * `controller` is the `AbortSignal` source `runAgentTurn` runs with — the
   * SAME mechanism a local UI hard-stop uses (`RunAgentTurnOptions.signal`,
   * `context.md` §"the mapping"). `cancelled` is what makes the outcome
   * distinguishable from an ordinary finish: F-5 of context.md is that
   * `RunAgentTurnResult.finishReason` is `undefined` on most abort paths,
   * identical to a clean toolless finish at the return-value level (only an
   * abort during a subagent's `submit_result` wrap-up reports `"interrupted"`,
   * flow 347 R2-4) — the adapter has to remember the abort itself rather than
   * read it off the result. `permissionRequestIds` is the live set of this turn's own
   * `session/request_permission` requests (usually 0 or 1; never another
   * session's) — F-14's seam for settling only THIS turn's pending ask on
   * cancel, not every question on the connection (`AcpClientRequests.close`
   * would do that, and is reserved for stdin actually ending).
   */
  interface AcpActiveTurn {
    readonly controller: AbortController;
    cancelled: boolean;
    operatorStopped?: boolean;
    /** keryx's own end cut the turn short, not a Stop: its message is marked as unanswered. */
    interrupted?: true;
    readonly permissionRequestIds: Set<string>;
    readonly telegramGeneration?: string;
    /** The user prompt this turn is working on: the assistant card's context, and the session a Continue is held to. */
    readonly task?: string;
    /** A Continue's turn: its send was tried, and what became of it is on the card. */
    continueReported?: true;
    readonly managedReview?: NonNullable<ReturnType<typeof managedReviewTarget>>;
    /** A model turn's id for a shared Hub session (its Stop names it). Absent on a command's slot. */
    readonly hubTurnId?: string;
    /** Assistant message text since the last tool call, for a shared Hub session. Never reasoning text. */
    hubPreview?: string;
    /** What started the turn, when the server knows better than the share: a wake from a child agent is nobody's. */
    readonly hubTurnOrigin?: "automatic";
    /** Assistant profile: the errands this turn finished; each one's report is the message about it. */
    readonly finishedErrands?: Set<string>;
    /** Assistant profile: the errand of the project follow-up that started this turn. */
    readonly errandId?: string;
    /** Assistant profile: the errand whose spend this turn's calls are. */
    countedFor?: string;
    /** Assistant profile: the owner allowed this one turn over the daily spend limit. */
    readonly overLimit?: boolean;
    /** Where the turn's work began, as its own asks are held to it (`work-origin.ts`). Absent: the turn asks by the session's mode. */
    origin?: () => WorkOrigin;
    /** Its asks go to the app and the session's own topic only: not to the assistant's inbox, not to a shared Hub session. */
    readonly topicOnly?: true;
    /**
     * Assistant profile, a turn a driven project session's request started: a permission ask waits at most `ms`, then
     * is denied and `timedOut` tells the operator, so one unanswered ask does not hold the chat for hours.
     */
    permissionWait?: { readonly ms: number; readonly timedOut: (subject: string, kind?: "permission" | "question") => void };
  }
  const sideQuestions = new SideQuestions();
  const activeTurns = new TurnSlots<AcpActiveTurn>();
  activeTurns.onTake = (sessionId) => {
    if (servesAssistantService()) turnCaptures.set(sessionId, { historyLength: registry.get(sessionId)?.history.length ?? 0, updates: [], dropped: 0 });
  };
  activeTurns.onRelease = (sessionId) => turnCaptures.delete(sessionId);

  /** Who started a turn, when it was not the client's own `session/prompt`. */
  type PromptOrigin =
    | { source: "telegram"; sessionId: string; generation: string; actorId: number; updateId: number; text: string }
    | { source: "hub"; text: string }
    // Assistant profile: a project session's reply to the assistant's `project_session_send` came back.
    | { source: "project-reply"; followUp: ProjectFollowUp };

  // Shell profile, per session, off until `/remote-control hub on`: nothing is sent and no preview text is kept
  // before that. A model turn's `hubTurnId` is minted either way, so a share opened mid-turn can name the turn.
  const hubShares = new AcpHubShares({
    configDir: options.shellConfigDir,
    pollMs: options.hubSharePollMsTestOnly,
    session: (sessionId) => {
      const state = registry.get(sessionId);
      return state === undefined
        ? undefined
        : { cwd: state.resolvedRoot, history: state.history, lease: state.lease, storedCopy: () => storedCopyOf(state.handle.dir) };
    },
    owns: (sessionId, lease) => registry.get(sessionId)?.lease === lease && registry.canPersist(sessionId),
    turn: (sessionId) => activeTurns.get(sessionId),
    opening: (sessionId) => opening.has(sessionId),
    stopping: () => stopping || inputEnded,
    submit: (sessionId, text) => tracked(handleSessionPrompt({ sessionId, prompt: [{ type: "text", text }] }, { source: "hub", text })),
    stop: (sessionId, turn) => {
      const active = activeTurns.get(sessionId);
      if (active === turn) cancelTurn(active);
    },
    sendState: (sessionId, state) => sendUpdate(sessionId, { sessionUpdate: KERYX_HUB_SHARE_UPDATE, hubShare: { state } }),
    logError: options.logError,
  });

  // Shell profile: the sync indicator of the sessions this connection holds, from the process's status feed.
  const sessionSyncUpdates = shellProfile
    ? acpSessionSyncUpdates({
        dataDir: options.dataDir,
        sessionIdOf: (dir) => registry.ids().find((sessionId) => registry.get(sessionId)?.handle.dir === dir),
        sessionDirOf: (sessionId) => registry.get(sessionId)?.handle.dir,
        send: (sessionId, sessionSync) => { if (!stopping) sendUpdate(sessionId, { sessionUpdate: KERYX_SESSION_SYNC_UPDATE, sessionSync }); },
      })
    : undefined;

  /**
   * Flow 306 (W6, T15): one `keryx shell` lifecycle hook runtime per ACP
   * session, bound to the session's `resolvedRoot` and built `interactive:
   * true` — ACP has a permission-requesting client on the other end of this
   * connection (`session/request_permission`, `permission.ts`), the same
   * "an operator is present, just over a different transport" reasoning
   * `handleSessionPrompt` already gives for leaving `AgentDeps.unattended`
   * unset. `monitored-trusted-local` mirrors `keryx shell`'s own fixed
   * construction-time profile (`commands/shell.ts`'s `getShellHooks`) rather
   * than tracking a live `/plan`-style toggle — ACP has no such toggle today.
   *
   * Built once per session (`session/new` or `session/load`), not per turn:
   * a fresh `HookRuntime` per turn would re-read both config files and reset
   * `inheritedHookIds()`'s dedup/first-edit-in-session state for no reason,
   * exactly like the interactive shell's own reasoning. `session/load`
   * REPLACES the registry entry for its `sessionId` (same hazard as
   * `AcpSessionState.history`, see `AcpActiveTurn`'s doc above), so it also
   * replaces this session's hook runtime, keyed by the same id.
   */
  const shellHooksBySession = new Map<string, ShellHookContext>();
  /**
   * Flow 347 T17: one control-nudge nonce per ACP session, created on its first
   * prompt and reused by every later turn, so nudges already in its history
   * keep matching the marker its instruction states. Never pruned per session:
   * ACP gives a session no end (keryx advertises no `session/close`, see the
   * `SharedMcpSet` doc above), so like `shellHooksBySession` the map lives for
   * the connection and goes with `runAcpServer`'s scope.
   */
  const controlNonceBySession = new Map<string, string>();
  const controlNonceFor = (sessionId: string): string => {
    let nonce = controlNonceBySession.get(sessionId);
    if (nonce === undefined) {
      nonce = (options.newControlNonce ?? generateControlNonce)();
      controlNonceBySession.set(sessionId, nonce);
    }
    return nonce;
  };

  // -------------------------------------------------------------------------
  // Shell profile state (Keryx Desktop Client M1, specification §3.3–§3.6).
  // Every map below stays empty in the editor profile.
  // -------------------------------------------------------------------------

  /** Each session's permission mode — read fresh on every gated call (`AgentIO.permissionMode`). */
  const sessionModes = new Map<string, PermissionMode>();
  const permissionModeDefault = options.permissionModeDefault ?? ((root: string) => getProjectPermissionMode(root));
  const initialModeFor = (root: string): PermissionMode => {
    try {
      // The background chat runs in the mode its owner chose last, over a restart of its process (chat-mode.ts).
      return (servesAssistantService() ? readChatMode(options.assistant?.dir) : undefined) ?? permissionModeDefault(root) ?? DEFAULT_PERMISSION_MODE;
    } catch {
      return DEFAULT_PERMISSION_MODE;
    }
  };
  const modeOf = (sessionId: string): PermissionMode => sessionModes.get(sessionId) ?? DEFAULT_PERMISSION_MODE;
  /** The owner chose `mode` for the session. */
  const chooseMode = (sessionId: string, mode: PermissionMode): void => {
    sessionModes.set(sessionId, mode);
    if (!servesAssistantService()) return;
    try {
      writeChatMode(options.assistant?.dir, mode);
    } catch (error) {
      options.logError(`acp: the assistant chat's mode was not kept for its next start: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  /** The turn of assistant chat `sessionId` is work the owner asked for with their own Telegram message. */
  const ownerAskedTurn = (sessionId: string): boolean => activeTurns.get(sessionId)?.origin?.() === "assistant";

  /**
   * One shell-task supervisor per ACP session, kept across `session/load` of the
   * same id (a load replaces the history, not the tasks it started), and swept —
   * every task killed — only when the session is released: by the idle cap,
   * which never picks a session with a running task, or when the connection
   * ends (`teardownSession`). Opening or loading another session leaves it running.
   */
  const sessionJobs = new Map<string, JobRegistry>();
  /**
   * The review each session is running, as its Desktop host said with the review's turn: that there is one, and the
   * launch settings when the host sent them. Reviewer dispatch resolves the Review category on this word, and it and
   * `keryx review tier` take the operator's model pools from here and from nowhere else: the copy in `review.json` is
   * written by the agent, and a model or a wave the agent names selects nothing by itself.
   */
  const sessionReviews = new Map<string, HostedSessionReview | null>();
  /**
   * The review the session runs. What the host said is also recorded beside the session's transcript, so a session held
   * again after keryx restarted, or after the idle cap released it, still has it: the turn that continues a review
   * names neither the review nor its settings. Read from the record once per hold; `null` remembers there is none.
   */
  const sessionReviewOf = (sessionId: string): HostedSessionReview | undefined => {
    const held = sessionReviews.get(sessionId);
    if (held !== undefined) return held ?? undefined;
    const dir = registry.get(sessionId)?.handle.dir;
    if (dir === undefined) return undefined;
    const stored = readHostedSessionReview(dir);
    sessionReviews.set(sessionId, stored ?? null);
    return stored;
  };
  const jobsFor = (sessionId: string, root: string): JobRegistry => {
    let jobs = sessionJobs.get(sessionId);
    if (jobs === undefined) {
      // Shell profile: the Tasks panel hears of a task starting, going to the background and
      // exiting (`_keryx/tasks/event`, specification §3.9.5). The editor profile has no panel.
      const created: { registry?: JobRegistry } = {};
      jobs = createJobRegistry({
        cwd: root,
        // Read at each spawn, so a command the agent runs sees the model its session is on now. `keryx shell` publishes the
        // same pair through its own process environment (`exportCallerSession`); this process serves several sessions, each
        // on its own model, so the pair is bound per session here. Without it `keryx review tier` has no baseline.
        childEnv: () => ({ KERYX_REVIEW_SESSION_ID: sessionId, KERYX_REVIEW_SESSION_OWNER: JSON.stringify(readProcessIdentity(process.pid)),
          KERYX_REVIEW_SESSION_DATA_DIR: options.dataDir ?? "", KERYX_REVIEW_SESSION_PROJECT_ROOT: root,
          ...callerSessionEnv(sessionModels.get(sessionId)?.binding ?? options),
          ...(sessionReviewOf(sessionId) && { [SESSION_REVIEW_HOSTED_ENV]: "1" }),
          ...(sessionReviewOf(sessionId)?.options && { [SESSION_REVIEW_OPTIONS_ENV]: JSON.stringify(sessionReviewOf(sessionId)?.options) }) }),
        ...(shellProfile
          ? {
              onEvent: taskEventSink(
                sessionId,
                () => created.registry,
                (method, params) => {
                  if (!stopping) writeMessage(notificationMessage(method, params));
                },
              ),
            }
          : {}),
      });
      created.registry = jobs;
      jobs.onCompletion(() => {
        if (activeTurns.has(sessionId)) return;
        void settleSessionReviews(root, sessionId, jobs?.activeTaskTokens?.());
      });
      sessionJobs.set(sessionId, jobs);
    }
    return jobs;
  };

  /** `/plan`: each session's read-only flag, read fresh by every gated call (`AgentIO.readOnly`). */
  const sessionReadOnly = new Map<string, boolean>();
  /** `/rewind`: one snapshot recorder and readline state machine per session, built on first use. */
  const sessionRewinds = new Map<string, AcpSessionRewind>();
  /** `/delegate`: each session's external runs (§3.9.4), built on first use; stopped by a cancel or a release. */
  const sessionExternalRuns = new Map<string, SessionExternalRuns>();
  /** keryx-external-child-channel: each shell session's managed children, made on first use or on `session/load`. */
  const sessionChildChannels = new Map<string, ChildChannel>();
  /**
   * keryx-external-child-channel §6.3 (lane 3C): the idle wake. An escalated envelope for a session with no running
   * turn starts a turn of origin `child-message` here, through `handleSessionPrompt`, as a Telegram line does; the
   * client is told with `_keryx/child_wake`. Consecutive wakes are capped by `resolveMaxAutoWake()`.
   */
  const childWakes = new ChildWakeController({
    canStart: (sessionId) => !stopping && !inputEnded && !activeTurns.has(sessionId) && !opening.has(sessionId)
      && registry.get(sessionId) !== undefined && registry.canPersist(sessionId),
    pending: (sessionId) => sessionChildChannels.get(sessionId)?.pending() ?? 0,
    maxAutoWake: () => resolveMaxAutoWake({ ...(options.childWakeEnv ?? process.env) }),
    startTurn: (sessionId) => tracked(handleSessionPrompt({ sessionId, prompt: [] }, undefined, { origin: "child-message" })),
    notify: (notice) => {
      const state = registry.get(notice.sessionId);
      if (stopping || state === undefined || !clientManagesChildren(state.clientCapabilities)) return;
      writeMessage(notificationMessage(KERYX_ACP_EXTENSION_METHODS.childWake, notice));
    },
    logError: (message) => options.logError(`acp: ${message}`),
  });
  /**
   * Assistant profile (`assistant-project-replies.ts`): the sends whose project session's reply keryx waits on, and the
   * replies that wait for their assistant session to be free. A reply starts a turn of origin `project-reply`.
   */
  const projectReplies = new ProjectReplyWaits();
  /**
   * Assistant profile (`assistant-project-requests.ts`): the project sessions working on a text this server's assistant
   * sessions sent, and the inbox requests already handed over. Read every `DRIVEN_POLL_MS` while anything is watched.
   */
  const drivenSessions = new DrivenSessions();
  const brokerDir = options.assistant?.dir;
  let drivenPoll: ReturnType<typeof setInterval> | undefined;
  /** Assistant profile: the awaited replies as the disk has them (`assistant/awaited-replies.ts`), those of chats open here. */
  const awaitedReplies = new Map<string, AwaitedReply>();
  /** The disk may refuse a write: the chat goes on, and only a restart would lose what was not kept. */
  const onAwaited = (what: string, run: () => void): void => {
    try {
      run();
    } catch (error) {
      options.logError(`acp: an awaited reply was not ${what}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  /** The list of sessions the assistant created (`assistant/created-sessions.ts`): one it cannot write never stops a send. */
  const onCreatedSessions = (run: () => void): void => {
    try {
      run();
    } catch (error) {
      options.logError(`acp: the created sessions were not kept: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  if (profile === "assistant") onCreatedSessions(() => carryOverCreatedSessions(brokerDir, options.dataDir));
  let awaitedDamaged = false;
  /** Said once: the damage stays until a write replaces the file, and the file is read again and again until then. */
  const damagedAwaited = (): void => {
    if (awaitedDamaged) return;
    awaitedDamaged = true;
    options.logError("acp: awaited-replies.json in the assistant folder is damaged; replies it kept may not be told, and the next write drops what cannot be read");
  };
  /** The replies Desktop will not bring any more, looked for in the project sessions' own files. */
  const replyRecovery = new ReplyRecovery({ dataDir: options.dataDir, found: (reply, turn) => settleProjectReply(reply, turn), logError: (message) => options.logError(`acp: ${message}`) });
  let recoveryPoll: ReturnType<typeof setInterval> | undefined;
  const recoverReply = (wait: AwaitedReply, closed?: ProjectReply): void => {
    replyRecovery.watch(wait, closed);
    recoveryPoll ??= setInterval(() => {
      if (!stopping && !inputEnded) replyRecovery.look();
      if (!stopping && replyRecovery.watching()) return;
      clearInterval(recoveryPoll);
      recoveryPoll = undefined;
    }, REPLY_RECOVERY_POLL_MS);
    recoveryPoll.unref?.();
  };
  /** The chat's turn about this reply is over, or it will have none: nothing brings it again. */
  const replyDone = (requestId: string | undefined): void => {
    if (requestId === undefined || !awaitedReplies.delete(requestId)) return;
    onAwaited("removed", () => dropAwaitedReply(brokerDir, requestId));
  };
  /** Chat `sessionId` is not open here any more. What it waits on stays on disk for the process that opens it next. */
  const leaveReplies = (sessionId: string): void => {
    for (const [requestId, { chatSession }] of awaitedReplies) {
      if (chatSession !== sessionId) continue;
      awaitedReplies.delete(requestId);
      replyRecovery.forget(requestId);
    }
  };
  /** A follow-up that will have no turn: the done card that waited for it goes out. */
  const followUpDropped = (followUp: ProjectFollowUp): void => {
    options.logError(`acp: session ${followUp.wait.sessionId}: too many project follow-ups waiting; the oldest was dropped`);
    doneCards?.followUpEnded(followUp, false);
    replyDone(followUp.reply?.requestId);
    requestToOwner(followUp);
  };
  /** The chat will not answer (any more) what `followUp` handed it: a request still open goes to the owner now, not after its hold. */
  const requestToOwner = (followUp: ProjectFollowUp): boolean => {
    const request = followUp.request?.request;
    if (request === undefined || !assistantAnswersFirst(request, brokerDir) || !projectRequestStillPending(request.id)) return false;
    try {
      releaseToOwner(brokerDir, request.id);
    } catch (error) {
      options.logError(`acp: request ${request.id} waits for its hold to run out: ${error instanceof Error ? error.message : String(error)}`);
    }
    return true;
  };
  /** Hand every new request of a driven session to its assistant session, as a follow-up turn. */
  const pollDriven = (): void => {
    if (stopping || !drivenSessions.watching()) {
      if (drivenPoll !== undefined) clearInterval(drivenPoll);
      drivenPoll = undefined;
      return;
    }
    for (const { wait, request } of drivenSessions.collect(readPendingRows(brokerDir))) {
      const errand = errandLinks?.ofRequest(request.sessionId, request.sessionTask);
      const dropped = projectReplies.hold({ wait, request: projectRequestNotice(request, brokerDir), ...(errand === undefined ? {} : { errand }) });
      if (dropped !== undefined) followUpDropped(dropped);
      followUpArrived(wait.sessionId);
    }
  };
  const watchDriven = (): void => {
    if (drivenPoll !== undefined) return;
    drivenPoll = setInterval(pollDriven, DRIVEN_POLL_MS);
    drivenPoll.unref?.();
  };
  /** Whether the broker still holds request `id` pending; a read that fails counts as pending, so nothing is skipped on doubt. */
  const projectRequestStillPending = (id: string): boolean => {
    let rows: readonly { readonly id: string }[];
    try {
      rows = listPending(brokerDir);
    } catch {
      return true;
    }
    return rows.some((row) => row.id === id);
  };
  /** One retry per session that was opening or waking when its follow-up came: one session's wait never holds another's. */
  const followUpRetries = new Map<string, ReturnType<typeof setTimeout>>();
  /**
   * Start the oldest reply held for `sessionId` when the session is free. A running turn starts it when it ends; a
   * session that is only opening (a load) is looked at again shortly.
   */
  const startFollowUp = (sessionId: string): void => {
    if (stopping || inputEnded || !projectReplies.holds(sessionId)) return;
    const state = registry.get(sessionId);
    if (state === undefined || !registry.canPersist(sessionId)) {
      drivenSessions.dropAssistantSession(sessionId);
      leaveReplies(sessionId);
      const dropped = projectReplies.dropSession(sessionId);
      for (const followUp of dropped) {
        doneCards?.followUpEnded(followUp, false);
        requestToOwner(followUp);
      }
      if (dropped.length > 0) options.logError(`acp: session ${sessionId}: ${dropped.length} project repl${dropped.length === 1 ? "y" : "ies"} dropped: the session is not held here`);
      return;
    }
    if (activeTurns.has(sessionId)) return;
    if (opening.has(sessionId) || childWakes.isWaking(sessionId)) {
      if (!followUpRetries.has(sessionId)) {
        const retry = setTimeout(() => {
          followUpRetries.delete(sessionId);
          startFollowUp(sessionId);
        }, 1000);
        retry.unref?.();
        followUpRetries.set(sessionId, retry);
      }
      return;
    }
    let followUp = projectReplies.next(sessionId);
    // A held project request that was answered meanwhile (in the app, in Telegram, by another turn) starts no turn.
    while (followUp !== undefined && followUp.request !== undefined && !projectRequestStillPending(followUp.request.request.id)) {
      followUp = projectReplies.next(sessionId);
    }
    if (followUp === undefined) return;
    const awaited = awaitedReplies.get(followUp.reply?.requestId ?? "");
    if (awaited !== undefined) onAwaited("updated", () => updateAwaitedReply(brokerDir, awaited.requestId, { tries: (awaited.tries ?? 0) + 1 }));
    // The prologue up to the turn's slot runs synchronously: the client hears the turn start before any later line.
    void tracked(handleSessionPrompt({ sessionId, prompt: projectFollowUpPrompt(followUp) }, { source: "project-reply", followUp })).catch((error: unknown) => {
      // Refused before it was a turn; one that ran has told the card already.
      doneCards?.followUpEnded(followUp, false);
      requestToOwner(followUp);
      options.logError(`acp: session ${sessionId}: the project reply turn failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  };

  /** The chats open here that may drive errands, and the ones elsewhere that looked gone at the last look. */
  const errandChats = new Set<string>();
  let agedChats: ReadonlySet<string> = new Set();
  let errandTakeOver: ReturnType<typeof setInterval> | undefined;
  const leaseStaleMs = resolveSessionLeaseTiming().staleMs;
  /**
   * Whether another chat still drives what it linked: two chats must not both answer one session. `aged`: its process
   * may live, but its lease was not renewed in time, or carries a time still to come, which no renewal gave it.
   */
  const chatHold = (root: string, chat: string): "held" | "aged" | "gone" => {
    if (registry.get(chat) !== undefined) return "held";
    const { state, holder } = sessionLeaseState(root, chat, options.dataDir);
    if (state === "free") return "gone";
    if (state === "stale" || (state === "live" && holder !== undefined && Date.parse(holder.heartbeatAt) - Date.now() > leaseStaleMs)) return "aged";
    return "held";
  };
  /**
   * Chat `sessionId` drives again what it drove before a restart: the sessions of its open errands, and those whose reply
   * it awaits. The process that heard from Desktop is gone, so each reply is looked for on disk; one that Desktop, or the
   * assistant service for it, still brings counts as well, whichever is first.
   */
  const driveAgain = (sessionId: string, errandSessions: readonly RestoredErrandSession[], kept: readonly AwaitedReply[]): void => {
    const sessions = new Map(errandSessions.map((session) => [session.projectSessionId, session]));
    const waits = new Map(kept.map((wait) => [wait.requestId, wait]));
    for (const { projectSessionId, project, sends } of errandSessions) {
      // An errand's send that has no record of its own: an earlier version made it.
      for (const send of sends) if (!waits.has(send.requestId)) waits.set(send.requestId, { ...send, chatSession: sessionId, projectSessionId, project });
    }
    for (const wait of kept) {
      const { projectSessionId, project, requestId, at, task, origin } = wait;
      const known = sessions.get(projectSessionId) ?? { projectSessionId, project, linkedAt: Date.parse(at), sends: [] };
      const send = { requestId, at, ...(task === undefined ? {} : { task }), ...(origin === undefined ? {} : { origin }) };
      sessions.set(projectSessionId, { ...known, linkedAt: Math.min(known.linkedAt, Date.parse(at)), sends: [...known.sends.filter((other) => other.requestId !== requestId), send] });
    }
    for (const { projectSessionId, project, linkedAt, sends } of sessions.values()) drivenSessions.restore(projectSessionId, { sessionId, project }, linkedAt, sends);
    for (const wait of waits.values()) {
      if (awaitedReplies.has(wait.requestId)) continue;
      awaitedReplies.set(wait.requestId, wait);
      if ((wait.tries ?? 0) >= AWAITED_REPLY_TRIES_MAX) {
        options.logError(`acp: session ${sessionId}: the reply of session ${wait.projectSessionId} ended the chat's process ${wait.tries} times; it is not told again`);
        const note = `The chat was stopped ${wait.tries} times while telling you what came of the work it sent to ${projectName(wait.project)}. It will not try again: look in that session.`;
        sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: textBlock(`${note}\n`), _meta: SYSTEM_NOTE_META });
        chatBridge?.followUpStarted(undefined, true).note(`⚠️ ${note}`);
        drivenSessions.release(wait.requestId);
        replyDone(wait.requestId);
        continue;
      }
      projectReplies.expect(wait.requestId, { sessionId, project: wait.project, origin: storedOrigin(wait.origin) });
      recoverReply(wait);
    }
    if (sessions.size > 0) watchDriven();
  };
  const awaitedBy = (sessionId: string, held: (chat: string) => boolean): readonly AwaitedReply[] => {
    let kept: readonly AwaitedReply[] = [];
    onAwaited("read", () => (kept = takeAwaitedReplies(brokerDir, sessionId, held, damagedAwaited)));
    return kept;
  };
  /**
   * A chat that was killed keeps its lease until it ages out, and one may go while this one is open: looked for again
   * at every lease age. A live process that slept looks aged until its next renewal, so `aged` must hold for two looks.
   */
  const takeOverErrands = (): void => {
    for (const chat of errandChats) if (!registry.canPersist(chat)) errandChats.delete(chat);
    if (stopping || errandChats.size === 0) {
      clearInterval(errandTakeOver);
      errandTakeOver = undefined;
      return;
    }
    const before = agedChats;
    const aged = new Set<string>();
    for (const sessionId of [...errandChats].reverse()) {
      const root = registry.get(sessionId)?.resolvedRoot;
      if (root === undefined) continue;
      const held = (chat: string): boolean => {
        const hold = chatHold(root, chat);
        if (hold === "aged") aged.add(chat);
        return hold === "held" || (hold === "aged" && !before.has(chat));
      };
      driveAgain(sessionId, errandLinks?.takeOver(sessionId, held) ?? [], awaitedBy(sessionId, held));
    }
    agedChats = aged;
  };
  /**
   * The chat's session opened: the sessions it drove before a restart are driven again, so what they ask still reaches
   * it, and so does the reply to each text sent before the restart.
   */
  const restoreDriven = (sessionId: string): void => {
    const state = registry.get(sessionId);
    if (profile !== "assistant" || state === undefined) return;
    const held = (chat: string): boolean => chatHold(state.resolvedRoot, chat) === "held";
    driveAgain(sessionId, [...(errandLinks?.restore(sessionId) ?? []), ...(errandLinks?.takeOver(sessionId, held) ?? [])], awaitedBy(sessionId, held));
    errandChats.delete(sessionId);
    errandChats.add(sessionId);
    errandTakeOver ??= setInterval(takeOverErrands, leaseStaleMs);
    errandTakeOver.unref?.();
  };

  /** The session finished opening: its held follow-up, if any, starts right after the open's answer is written. */
  const followUpAfterOpen = (sessionId: string): void => {
    doneCards?.reopened(sessionId);
    restoreDriven(sessionId);
    limitCards?.reopened(sessionId);
    if (!projectReplies.holds(sessionId)) return;
    const pending = followUpRetries.get(sessionId);
    if (pending !== undefined) clearTimeout(pending);
    const soon = setTimeout(() => {
      followUpRetries.delete(sessionId);
      startFollowUp(sessionId);
    }, 0);
    soon.unref?.();
    followUpRetries.set(sessionId, soon);
  };

  const followUpGraceMs = options.assistant?.followUpGraceMs ?? DEFAULT_FOLLOW_UP_GRACE_MS;
  /**
   * After a turn or a command freed the session: a held follow-up starts once the grace has passed, if the session is
   * still free then. A queued operator message that took the slot meanwhile goes first; its own end defers again.
   */
  /** When each session was last freed by a turn or a command: a follow-up arriving within the grace waits it out. */
  const freedAt = new Map<string, number>();
  const startFollowUpAfter = (sessionId: string, ms: number): void => {
    if (ms <= 0) {
      startFollowUp(sessionId);
      return;
    }
    const timer = setTimeout(() => startFollowUp(sessionId), ms);
    timer.unref?.();
  };
  const deferFollowUp = (sessionId: string): void => {
    freedAt.set(sessionId, Date.now());
    if (!projectReplies.holds(sessionId)) return;
    startFollowUpAfter(sessionId, followUpGraceMs);
  };
  /**
   * A follow-up that arrives on its own (a project's reply, a driven session's request): it starts now, unless the
   * session was freed less than the grace ago — then it waits out the rest, so the app's queued message goes first.
   */
  const followUpArrived = (sessionId: string): void => {
    const freed = freedAt.get(sessionId);
    const left = freed === undefined ? 0 : followUpGraceMs - (Date.now() - freed);
    if (left <= 0) freedAt.delete(sessionId);
    startFollowUpAfter(sessionId, left);
  };

  /**
   * `_keryx/assistant/project_reply` (assistant profile): the turn a send started in a project's session ended. A reply
   * to a send keryx is not waiting on (never sent, already answered, a client that did not declare the capability) is
   * ignored.
   */
  function handleProjectReply(params: unknown): void {
    const reply = parseProjectReply(params);
    if ("invalid" in reply) {
      options.logError(`acp: ${KERYX_ACP_EXTENSION_METHODS.assistantProjectReply} ignored: ${reply.invalid}`);
      return;
    }
    const awaited = awaitedReplies.get(reply.requestId);
    if (reply.status === "closed" && awaited !== undefined && projectReplies.awaits(reply.requestId)) {
      // Desktop only stopped watching: the session may work on, or have answered. Its files say which.
      recoverReply(awaited, { ...reply, projectSessionId: awaited.projectSessionId });
      return;
    }
    settleProjectReply(reply, awaited !== undefined && projectReplies.awaits(reply.requestId) ? replyRecovery.answeredElsewhere(awaited) : undefined);
  }

  /** How the turn of a send ended, from Desktop or from the session's files: taken once, whichever comes first. `turn`: the one in the session's history, when it is there. */
  function settleProjectReply(reply: ProjectReply, turn?: AnsweredTurn): void {
    replyRecovery.forget(reply.requestId);
    // A request the session raised just before its turn ended is handed over before the reply, then the watch ends.
    if (drivenPoll !== undefined) pollDriven();
    // A view that closed or reloaded no longer knows which session it was; the send's own answer named it.
    const drivenId = drivenSessions.sessionOf(reply.requestId);
    const task = drivenSessions.taskOf(reply.requestId);
    drivenSessions.release(reply.requestId);
    const settled = projectReplies.settle(reply.projectSessionId === undefined && drivenId !== undefined ? { ...reply, projectSessionId: drivenId } : reply);
    // The send names the errand: a session may work for two.
    const awaited = awaitedReplies.get(reply.requestId);
    const errand = settled === undefined ? undefined : (errandLinks?.replied(reply.requestId, reply.status) ?? errandLinks?.ref(awaited?.errand));
    const followUp = settled === undefined ? undefined : { ...settled, ...(errand === undefined ? {} : { errand }), ...(task === undefined ? {} : { task }) };
    if (followUp === undefined) {
      options.logError(`acp: ${KERYX_ACP_EXTENSION_METHODS.assistantProjectReply} ignored: no send ${reply.requestId} waits for a reply`);
      return;
    }
    // Before the chat's turn: a process that starts after this one must not give this turn to another send of the same text.
    if (awaited !== undefined && turn !== undefined) onAwaited("updated", () => excludeAnsweredTurn(brokerDir, awaited, turn.at, (other) => startedBy(turn.content, other)));
    const card = doneCards?.ended(followUp, awaited?.card);
    if (card !== undefined && awaited !== undefined) onAwaited("updated", () => updateAwaitedReply(brokerDir, awaited.requestId, { card }));
    const dropped = projectReplies.hold(followUp);
    if (dropped !== undefined) followUpDropped(dropped);
    followUpArrived(followUp.wait.sessionId);
  }

  /** Delegate-result notes that arrived while the session's turn was running; they join the history when it ends. */
  const pendingDelegateNotes = new Map<string, string[]>();
  /**
   * `/goal`: each session's slate ref, as the shells keep one per session (`opened: false` until the
   * goal opens it) and the goal turn text a turn must carry to skip the close-phrase check once.
   */
  const sessionSlates = new Map<string, { ref: SlateSessionRef; goalPrompt?: string }>();

  let searchController: SearchProviderController | undefined = options.searchController;
  const searchControllerFor = (): SearchProviderController => (searchController ??= createDefaultSearchProviderController());

  /** Where keryx's own MCP runtime comes from: the test seam, else `KERYX_MCP_RUNTIME`. */
  const keryxMcpSource = options.keryxMcp ?? KERYX_MCP_RUNTIME;
  /** keryx's configured MCP servers, one runtime per project root, built lazily as `keryx shell` does. */
  const keryxMcpRuntimes = new Map<string, McpRuntime | undefined>();
  /**
   * Whether `keryxMcpFor(root)` gives a runtime — answered without starting
   * one. The one owner of that rule: `keryxMcpFor` builds by it, and `/status`
   * reports by it.
   */
  const keryxMcpWouldBind = (root: string): boolean => {
    if (keryxMcpRuntimes.has(root)) return keryxMcpRuntimes.get(root) !== undefined;
    if (stopping) return false;
    return keryxMcpSource.configured(root);
  };
  const keryxMcpFor = (root: string): McpRuntime | undefined => {
    if (!keryxMcpRuntimes.has(root)) {
      keryxMcpRuntimes.set(root, keryxMcpWouldBind(root) ? keryxMcpSource.start(root) : undefined);
    }
    return keryxMcpRuntimes.get(root);
  };

  /** How keryx closes a request it raised: the record's one transition and who made it. */
  type RequestClose = BridgeSettleActor & { readonly to: SettledState };

  /**
   * Closes one outstanding client request this server raised (a question or a permission card) because it was settled
   * elsewhere, its wait ran out or its turn stopped. Through the registry only (AV-2.6): the client request is withdrawn
   * (ACP's `$/cancel_request`) and the record takes its one transition, whose `_keryx/request` update closes the card on
   * every view. False when nothing open is tracked under `requestId` or it is no longer pending.
   */
  function closeRequest(requestId: string, reason: string, settled: RequestClose = { to: "withdrawn", by: "keryx", where: "keryx", reason }): boolean {
    const { to, ...actor } = settled;
    return requestBridge.close(requestId, to, actor, reason);
  }

  /**
   * How a request closed by a projected decision is recorded (registry only): answered by the owner where they gave the
   * answer (Telegram, the Hub), or by the assistant; with no answer, withdrawn by keryx, naming whether the wait ran out.
   */
  function registrySettledAs(source: string | undefined, kind: "answered" | "expired" | "cancelled", turnCancelled = false, viaBroker?: RegistryAnswerActor, optionId?: string): RequestClose {
    // The option a remote permission answer picked: the record names the decision it made (slice 5).
    const picked = optionId === undefined ? {} : { optionId };
    // An answer that came through the assistant's broker names where it was given (Telegram, Desktop, the chat).
    if (source === "assistant") return { to: "answered", ...(viaBroker ?? { by: "assistant", where: "assistant" }), ...picked };
    if (source !== undefined) return { to: "answered", by: "owner", where: source, ...picked };
    if (kind === "expired") return deadlineSettled("the decision wait timed out");
    return { to: "withdrawn", by: "keryx", where: "keryx", reason: turnCancelled ? "the turn was cancelled" : "the decision was cancelled" };
  }

  /** A wait that ran out (slice 3): the record expires at its deadline, so every surface closes it as expired. */
  function deadlineSettled(reason: string): RequestClose {
    return { to: "expired", by: "keryx", where: "deadline", reason };
  }

  /** Registry only: one open record for the `session/request_permission` `requestId` raised for `toolCall`. */
  function openPermissionRecord(sessionId: string, requestId: string, request: Pick<AcpRequestPermissionRequest, "toolCall" | "options">): void {
    const { toolCall } = request;
    requestBridge.openedPermission(sessionId, requestId, toolCall.title ?? toolCall.name ?? "a tool call", registryProjectOf(sessionId), request.options);
  }

  /**
   * A child's or an external run's `session/request_permission` (`/delegate`, external child channel): the plain
   * request, plus one registry record when the registry is on. `withdrawChildPermission` closes it.
   */
  async function requestChildPermission(sessionId: string, request: AcpRequestPermissionRequest, onSent?: (id: string) => void): Promise<AcpClientRequestOutcome> {
    let requestId: string | undefined;
    const outcome = await clientRequests.request(ACP_CLIENT_METHODS.sessionRequestPermission, request, (id) => {
      requestId = id;
      openPermissionRecord(sessionId, id, request);
      onSent?.(id);
    });
    // An answer the registry refuses (settled elsewhere first) comes back `closed`: the child's call is denied.
    return requestId !== undefined ? requestBridge.settleFromOutcome(requestId, outcome) : outcome;
  }

  /**
   * A question of a managed child whose work began with a message from outside: asked the way that turn's own questions
   * are (the app's card, the session's topic, the assistant's Telegram topic, a shared Hub session), though no turn may be
   * running any more. The first valid answer wins; past the wait it is denied and the chat and the topic are told.
   * For work started in the app (`topicOnly`) it reaches the app and the session's topic, and nothing else.
   */
  async function askForRemoteChild(
    sessionId: string,
    params: AcpRequestPermissionRequest,
    request: ChildPermissionRequest,
    context: ChildGateContext,
    risk: { readonly destructive: boolean; readonly credentials: boolean; readonly hcAgentLaunch: boolean; readonly ownerRisk?: string },
    topicOnly = false,
  ): Promise<AcpRequestPermissionResponse | "expired" | undefined> {
    // Its edit is read off the same card as keryx's own, so it goes to the assistant's broker as one.
    const patch = childEditPatch(request, context.worktree);
    const asking: AcpActiveTurn = {
      controller: new AbortController(),
      cancelled: false,
      permissionRequestIds: new Set(),
      task: `@${context.name}, a child agent`,
      ...(topicOnly ? { topicOnly: true as const } : {}),
      permissionWait: {
        ms: Math.max(1, context.approvalTimeoutMs),
        timedOut: (subject) => {
          const note = `Permission for ${subject} was not answered within ${permissionWaitText(context.approvalTimeoutMs)}, so it was denied.`;
          sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: textBlock(`${note}\n`), _meta: SYSTEM_NOTE_META });
          options.logError(`acp: session ${sessionId}: ${note}`);
          const generation = telegramBindings.currentGeneration(sessionId);
          if (generation !== undefined) void telegramBindings.send(sessionId, generation, "A child agent's permission request was not answered in time, so it was denied.").catch(() => false);
        },
      },
    };
    const stop = (): void => cancelTurn(asking);
    context.signal.addEventListener("abort", stop, { once: true });
    try {
      const answer = await askPermissionFor(sessionId, asking, undefined, () => !context.signal.aborted && !stopping)({
        toolCall: params.toolCall,
        options: params.options,
        child: `@${context.name}`,
        approval: {
          tool: request.kind === "execute" ? "shell_exec" : patch !== undefined ? "apply_patch" : request.tool,
          ...(request.kind === "edit" ? { kind: "edit" as const } : {}),
          input: JSON.stringify(patch !== undefined ? { patch } : request.kind === "execute" && request.command !== undefined ? childCommandArgs(request, context.worktree) : request.paths.length > 0 ? { paths: request.paths, request: request.input } : request.input),
          // A child's request is its own text: only the operator answers it, whatever the assistant may answer itself.
          meta: { fingerprint: params.toolCall.toolCallId, destructive: risk.destructive, ...(risk.credentials ? { credentials: true } : {}), ...(risk.hcAgentLaunch ? { hcLaunch: hcAgentLaunchesOf(request.command ?? "").join(", ") } : {}), ...(risk.ownerRisk === undefined ? {} : { ownerRisk: risk.ownerRisk }), untrustedOrigin: true, subagent: true, subagentId: context.runId },
        },
      });
      return answer instanceof AcpPermissionUnanswered ? "expired" : answer;
    } finally {
      context.signal.removeEventListener("abort", stop);
    }
  }

  /** What asks the owner in every mode for work they asked the assistant for from Telegram, for this session and all it starts. */
  function ownerRiskFor(sessionId: string): (call: JudgedCall, folder: string, cwd?: string) => string | undefined {
    const settings = {
      project: registry.get(sessionId)?.resolvedRoot ?? "",
      ...(options.assistant?.dir === undefined ? {} : { dir: options.assistant.dir }),
      ...(options.assistant?.env === undefined ? {} : { env: options.assistant.env }),
    };
    return (call, folder, cwd) => ownerMustAnswer(call, { root: folder, ...(cwd === undefined ? {} : { cwd }) }, settings);
  }

  /** A session's name on its cards. The assistant chat has none: its title is its first message, which may be days old. */
  const cardSessionName = (sessionId: string): string | undefined => (profile === "assistant" ? undefined : registry.get(sessionId)?.handle.summary.title);

  /** Closes a child's permission request: through the registry when it tracks it, else as `fallback` did before. */
  function withdrawChildPermission(requestId: string, reason: string, fallback: "withdraw" | "cancel"): void {
    if (requestBridge.tracks(requestId)) closeRequest(requestId, reason);
    else if (fallback === "withdraw") clientRequests.withdraw(requestId, reason);
    else clientRequests.cancel(requestId, reason);
  }

  /**
   * Links the broker row an assistant leg posts to the record of the client request `requestId()` names (one record per
   * owner question, ADR-0001 slice 3), and hears where a broker answer was given.
   */
  function registryLink(
    requestId: () => string | undefined,
    onAnswered: (actor: RegistryAnswerActor) => void,
  ): { registryId?: () => string | undefined; onAnswered?: (actor: RegistryAnswerActor) => void } {
    return {
      registryId: () => {
        const id = requestId();
        return id === undefined ? undefined : requestBridge.recordIdOf(id);
      },
      onAnswered,
    };
  }

  /** The project a project session's registry record names; the assistant chat's records name none. */
  function registryProjectOf(sessionId: string): string | undefined {
    return profile === "assistant" ? undefined : registry.get(sessionId)?.resolvedRoot;
  }

  /**
   * Asks `request` in the session's topic beside the app's card, or tells the topic that it waits in Desktop and why. An
   * answer there is recorded first, as an approval's is, which withdraws the app's card; `answer` then holds it. `close`
   * ends the topic's copy and says where the question was answered; it does nothing after an answer given there.
   */
  function askInTopic(sessionId: string, request: Parameters<AskUserFn>[0], turn: AcpActiveTurn | undefined, requestId: () => string | undefined): { answer?: AskUserAnswer; readonly close: (by: "desktop" | "assistant" | "cancelled") => void } {
    const projection = new AbortController();
    const asked: ReturnType<typeof askInTopic> = { close: (by) => { if (asked.answer === undefined) projection.abort(by); } };
    const generation = telegramBindings.currentGeneration(sessionId);
    if (generation === undefined) return asked;
    const shown = topicQuestion(request);
    if (shown.kind === "desktop") {
      sayWaits("question", sessionId, generation, shown.why);
      return asked;
    }
    const undelivered = (): void => sayWaits("question", sessionId, generation, "It could not be shown here.");
    const claim: ChoiceClaim = (given) => {
      const id = requestId();
      if (projection.signal.aborted || asked.answer !== undefined || id === undefined || !requestBridge.tracks(id)) return false;
      if (turn !== undefined && (turn.cancelled || activeTurns.get(sessionId) !== turn)) return false;
      if (!registry.canPersist(sessionId) || !telegramBindings.isCurrent(sessionId, generation)) return false;
      const answer = given.kind === "index" ? request.options[given.index]?.id : shown.own ? { kind: "own" as const, text: given.text } : undefined;
      if (answer === undefined) return false;
      if (requestBridge.answer(id, { by: "owner", where: "telegram" }, "the question was answered in Telegram").kind !== "recorded") return false;
      asked.answer = answer;
      return true;
    };
    if (!telegramBindings.projectQuestion(sessionId, generation, shown, { ...topicButtonsLife(turn, Number.POSITIVE_INFINITY), signal: projection.signal, claim, undelivered })) undelivered();
    return asked;
  }

  /** `_keryx/ask_user` for one session; every non-answer is a declined question. */
  const askClientFor = (sessionId: string): AskUserFn => async (request) => {
    const turn = activeTurns.get(sessionId);
    if (turn?.cancelled === true) return ASK_USER_CANCEL;
    const wait = turn?.permissionWait;
    if (wait === undefined) return askClientOnce(sessionId, request, turn, {});
    // A turn nobody watches in the app: the question waits as long as a permission does, then counts as declined.
    const answered = await raceWithPermissionWait({
      ms: wait.ms,
      ask: (own) => askClientOnce(sessionId, request, turn, own),
      closeOwn: (id) => {
        closeRequest(id, "the question wait timed out", deadlineSettled("the question wait timed out"));
      },
      timedOut: () => wait.timedOut(questionLabel(request.question), "question"),
    });
    return answered ?? ASK_USER_CANCEL;
  };

  /** The question as a chat note quotes it: one line, at most 120 characters. */
  const questionLabel = (question: string): string => {
    const line = sanitizeForDisplay(question).replace(/\s+/g, " ").trim();
    return line.length <= 120 ? line : `${line.slice(0, 119)}…`;
  };

  /** One `_keryx/ask_user` to the client (raced against the assistant leg when there is one); `own` learns its request id. */
  const askClientOnce = async (
    sessionId: string,
    request: Parameters<AskUserFn>[0],
    turn: AcpActiveTurn | undefined,
    own: { requestId?: string },
  ): Promise<AskUserAnswer> => {
    let requestId: string | undefined;
    const desktopAsk = clientRequests.request(KERYX_ACP_EXTENSION_METHODS.askUser, askUserParams(sessionId, request), (id) => {
      requestId = id;
      own.requestId = id;
      // Settled by `session/cancel` exactly like a pending permission ask.
      turn?.permissionRequestIds.add(id);
      requestBridge.opened(sessionId, id, request, registryProjectOf(sessionId));
    });
    const topic = askInTopic(sessionId, request, turn, () => requestId);
    // An opted-in session also lets the operator answer through the assistant (flow 540); without it this is the plain await.
    let viaBroker: RegistryAnswerActor | undefined;
    /** The record refused the answer given through the assistant (review r3): the question counts as declined. */
    let assistantRefused = false;
    const assistantAsk = assistant?.askLeg({
      sessionId,
      project: registry.get(sessionId)?.resolvedRoot ?? "",
      sessionName: cardSessionName(sessionId),
      sessionTask: turn?.task,
      request,
      stateRef: stateRefOf(sessionId, turn),
      ...registryLink(() => requestId, (actor) => { viaBroker = actor; }),
    });
    const raced = assistantAsk === undefined ? undefined : await raceWithAssistant({
      desktop: desktopAsk,
      assistant: assistantAsk,
      desktopAnswered: (outcome) => topic.answer !== undefined ? undefined : desktopAskAnswered(outcome, request),
      // Like the sibling sites: the client is told, so the card it raised for this question closes.
      // The record takes the answer first: one it refuses (settled elsewhere, its journal unreadable) is not used.
      cancelDesktop: () => {
        if (requestId === undefined) return;
        assistantRefused = requestBridge.answer(requestId, viaBroker ?? { by: "assistant", where: "assistant" }, "the question was answered through the assistant").kind === "refused";
      },
    });
    const desktopOutcome = raced === undefined ? await desktopAsk : raced.from === "desktop" ? raced.value : undefined;
    if (requestId !== undefined) turn?.permissionRequestIds.delete(requestId);
    if (topic.answer !== undefined) return topic.answer;
    // An answer the registry refuses (settled elsewhere first) comes back `closed`: the question counts as declined.
    const outcome = requestId !== undefined && desktopOutcome !== undefined ? requestBridge.settleFromOutcome(requestId, desktopOutcome) : desktopOutcome;
    topic.close(outcome === undefined ? (assistantRefused ? "cancelled" : "assistant") : desktopAskAnswered(outcome, request) ? "desktop" : "cancelled");
    if (outcome === undefined) return raced?.from === "assistant" && !assistantRefused ? raced.answer : ASK_USER_CANCEL;
    if (outcome.kind === "error") {
      options.logError(
        `acp: ${KERYX_ACP_EXTENSION_METHODS.askUser} refused by the client (${outcome.error.code}: ${outcome.error.message}); ` +
          "the question counts as declined",
      );
      return ASK_USER_CANCEL;
    }
    if (outcome.kind === "closed") {
      options.logError(`acp: ${KERYX_ACP_EXTENSION_METHODS.askUser} went unanswered (${outcome.reason}); the question counts as declined`);
      return ASK_USER_CANCEL;
    }
    return askUserAnswerFromResult(outcome.result, request);
  };

  /**
   * `askClientFor` through the recommendation journal, as the TUI and native sessions journal theirs: the record is opened,
   * with its arm, before the card is raised; the arm sets the options' order, the mark and `_meta.keryx.preselected`; the
   * answer is recorded after it. The assistant chat has no project to keep a journal in, so its questions go unrecorded.
   */
  const journaledClientFor = (sessionId: string): AskUserFn => {
    const ask = askClientFor(sessionId);
    const cwd = registryProjectOf(sessionId);
    if (cwd === undefined) return ask;
    const systemNote = (text: string): void => sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: textBlock(`${text}\n`), _meta: SYSTEM_NOTE_META });
    return createNativeQuestionJournal({
      cwd,
      session: sessionId,
      channel: DESKTOP_DECISION_CHANNEL,
      ask,
      // A question to a cancelled turn is declined unshown, so it opens no record.
      admissible: () => activeTurns.get(sessionId)?.cancelled !== true,
      // The reveal after an answer. `/decisions change` is not offered over ACP, so the blind arm's hint to it is left out.
      notify: (text) => systemNote(text.replace(/\s*To change your answer: \/decisions change <option>\.$/, "")),
      note: () => systemNote(DESKTOP_JOURNAL_NOTE),
    }).ask;
  };

  const openIssueAsks = new Map<string, ReturnType<AskUserFn>>();
  const askUserFor = (sessionId: string): AskUserFn => async (request) => {
    // AV-0.5: the assistant chat repeating a project question it was handed (already shown to the operator) opens no second card.
    if (profile === "assistant") {
      const notice = relayedQuestionNotice(drivenSessions, readPendingRows(brokerDir), sessionId, request);
      if (notice !== undefined) return ASK_USER_ALREADY_SHOWN + notice;
    }
    const state = registry.get(sessionId);
    const bound = state && issueContextForSession(state.handle.dir, options.dataDir);
    if (!state || !bound?.launch.flow) return journaledClientFor(sessionId)(request);
    const saved = rememberIssueQuestion(state.handle.dir, bound, request);
    if (saved.answer !== undefined) return saved.answer;
    const key = sessionId + "/" + saved.id;
    const waiting = openIssueAsks.get(key);
    if (waiting) return waiting;
    const ask = journaledClientFor(sessionId)(request);
    openIssueAsks.set(key, ask);
    try {
      const answer = await ask;
      if (registry.canPersist(sessionId)) answerIssueQuestion(state.handle.dir, saved, answer);
      return answer;
    } finally { openIssueAsks.delete(key); }
  };

  /** Asks the client to open one of its own screens for `sessionId`; true when it says it did. Only while the turn that asks runs. */
  const askClientToPrepare = async (sessionId: string, method: string, fields: object): Promise<boolean> => {
    const turn = activeTurns.get(sessionId);
    if (!turn || turn.cancelled || stopping) return false;
    let requestId: string | undefined;
    try {
      const outcome = await clientRequests.request(method, { sessionId, ...fields }, id => {
        requestId = id;
        turn.permissionRequestIds.add(id);
      });
      return outcome.kind === "result" && (outcome.result as { prepared?: unknown } | null)?.prepared === true;
    } finally {
      if (requestId !== undefined) turn.permissionRequestIds.delete(requestId);
    }
  };
  const reviewDraftFor = (sessionId: string): RequestReviewDraft => hints => askClientToPrepare(sessionId, PREPARE_REVIEW_METHOD, hints);

  /**
   * `_keryx/assistant/send_to_project` for one assistant session (flow 541). Called by `project_session_send`
   * only after its approval was allowed. Settled by `session/cancel` like a pending ask; an aborted `signal`
   * (the turn's stop, or the tool's wait running out) withdraws it, which tells the client too. The client may have
   * delivered the text before the withdrawal reached it: its late answer is reported in this session's thread and on
   * stderr, never dropped (owner decision 2026-12-16, review r1 F-034).
   */
  const sendToProjectFor = (sessionId: string): SendToProjectFn => async (request, signal, errandId) => {
    const turn = activeTurns.get(sessionId);
    let requestId: string | undefined;
    const sentAt = new Date();
    // Only what the note needs: the listener lives as long as the withdrawn entry, and must not hold the sent text.
    const { project, newSession, workOrigin } = request;
    // What a request raised in the turn this text starts carries as its task: only those are handed to this chat.
    const sentTask = sessionTaskField(request.text).sessionTask;
    // A client that returns the project session's reply: keryx waits on it from the moment the request has an id, so
    // a reply cannot overtake the answer. Forgotten again when the send came to nothing.
    const repliesFollow = clientReturnsProjectReplies(projectCapabilities(sessionId));
    const settleWait = (outcome: AcpClientRequestOutcome): void => {
      if (requestId === undefined) return;
      const answer = outcome.kind === "result" && typeof outcome.result === "object" && outcome.result !== null ? (outcome.result as Record<string, unknown>) : undefined;
      // `sent: false`: a stop's text that the session did not take (review r1 m1): nothing to wait on or to drive.
      if (outcome.kind === "error" || (outcome.kind === "result" && (answer?.["opened"] !== true || answer?.["sent"] === false))) {
        if (repliesFollow) projectReplies.forget(requestId);
        return;
      }
      // The session took the text, now or into its queue: its pending requests are this chat's to list, and those of the
      // turns this chat's texts start are its to answer (`assistant-project-requests.ts`). A row the session raises before
      // a queued text is sent belongs to the turn it waits behind: its task tells them apart (`DrivenSessions.ownerOf`).
      const projectSessionId = answer?.["sessionId"];
      if (outcome.kind !== "result" || typeof projectSessionId !== "string") return;
      const wait = { sessionId, project, origin: workOrigin };
      const awaited = repliesFollow && projectReplies.awaits(requestId);
      // Before anything the session raises is handed over: its errand is read from this link.
      const errand = errandLinks?.sent({ errandId, turnErrand: turn?.errandId, chatSession: sessionId, projectSessionId, project, at: sentAt, ...(awaited ? { requestId, task: sentTask, origin: workOrigin } : {}) });
      spend.driven(sentAt, projectSessionId, project, errand);
      if (errand !== undefined && turn !== undefined) countTurnFor(turn, errand);
      // The digest and the cards name the sessions the chat drives.
      const title = typeof answer?.["title"] === "string" ? answer["title"] : undefined;
      onCreatedSessions(() => rememberCreatedSession(brokerDir, { sessionId: projectSessionId, project, text: request.text, sentAt, newSession }, options.dataDir));
      chatBridge?.drivenSession({ sessionId: projectSessionId, project, ...(title === undefined ? {} : { title }) });
      if (awaited) {
        const holder = sessionHolder(project, projectSessionId, options.dataDir);
        // Turns answered while Desktop took this text: another send's.
        const notTurns = replyRecovery.answeredSince(projectSessionId, sentAt.getTime());
        const kept: AwaitedReply = {
          requestId, chatSession: sessionId, projectSessionId, project, at: sentAt.toISOString(),
          ...(sentTask === undefined ? {} : { task: sentTask, clipped: sessionTaskClipped(request.text) }),
          ...(notTurns.length === 0 ? {} : { notTurns }),
          ...(workOrigin === undefined ? {} : { origin: workOrigin }),
          ...(errand === undefined ? {} : { errand }),
          ...(holder === undefined ? {} : { holder }),
        };
        awaitedReplies.set(requestId, kept);
        onAwaited("kept", () => keepAwaitedReply(brokerDir, kept, damagedAwaited));
        drivenSessions.drive(projectSessionId, requestId, wait, sentTask);
        watchDriven();
      } else {
        drivenSessions.remember(projectSessionId, wait, sentTask);
      }
    };
    const reportLate: LateAnswerListener = (late) => {
      settleWait(late);
      const note = lateSendToProjectNote(project, late, newSession);
      options.logError(`acp: session ${sessionId}: ${note}`);
      sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: textBlock(`${note}\n`), _meta: SYSTEM_NOTE_META });
    };
    const withdraw = (): void => {
      if (requestId !== undefined) clientRequests.withdraw(requestId, "the send to the project was withdrawn", reportLate);
    };
    // The chat's permission mode travels with the send: Keryx Desktop starts a new session in it (owner decision 2026-12-18),
    // for work the owner asked for in Telegram never past Trust.
    // The new session's model is already in the request (`newSessionModelFor`).
    const params = { sessionId, ...request, mode: workOrigin === "assistant" ? modeForOrigin(workOrigin, modeOf(sessionId)) : modeOf(sessionId) };
    const pending = clientRequests.request(KERYX_ACP_EXTENSION_METHODS.assistantSendToProject, params, (id) => {
      requestId = id;
      turn?.permissionRequestIds.add(id);
      if (repliesFollow) projectReplies.expect(id, { sessionId, project, origin: workOrigin });
    });
    if (signal.aborted) withdraw();
    else signal.addEventListener("abort", withdraw, { once: true });
    try {
      const outcome = await pending;
      settleWait(outcome);
      return unknownAsClosed(outcome);
    } finally {
      signal.removeEventListener("abort", withdraw);
      if (requestId !== undefined) turn?.permissionRequestIds.delete(requestId);
    }
  };

  /**
   * `project_session_set_model` for one assistant session: the same agent → client request as a send
   * (`_keryx/assistant/send_to_project`), marked `setModel`, with no text. Keryx Desktop switches the held project session
   * `projectSessionId` to `model` for that session only (`rememberModel: false`), and only between turns. Nothing is
   * watched and no reply follows. An aborted `signal` withdraws it; a late answer is logged and noted in the chat.
   */
  const setSessionModelFor = (sessionId: string): SetSessionModelFn => async (request, signal) => {
    const turn = activeTurns.get(sessionId);
    let requestId: string | undefined;
    const reportLate: LateAnswerListener = (late) => {
      const answer = late.kind === "result" && typeof late.result === "object" && late.result !== null ? (late.result as Record<string, unknown>) : {};
      const model = typeof answer["model"] === "object" && answer["model"] !== null ? (answer["model"] as Record<string, unknown>) : {};
      const name = basename(request.project) || request.project;
      const note =
        model["applied"] === true
          ? `The model switch for ${name} was applied after all: the session runs on ${request.model}.`
          : `[warning] The model switch for ${name} got a late answer; the session may still run on its earlier model.`;
      options.logError(`acp: session ${sessionId}: ${note}`);
      sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: textBlock(`${note}\n`), _meta: SYSTEM_NOTE_META });
    };
    const withdraw = (): void => {
      if (requestId !== undefined) clientRequests.withdraw(requestId, "the model switch was withdrawn", reportLate);
    };
    const params = { sessionId, project: request.project, text: "", newSession: false, setModel: true, projectSessionId: request.projectSessionId, model: request.model };
    const pending = clientRequests.request(KERYX_ACP_EXTENSION_METHODS.assistantSendToProject, params, (id) => {
      requestId = id;
      turn?.permissionRequestIds.add(id);
    });
    if (signal.aborted) withdraw();
    else signal.addEventListener("abort", withdraw, { once: true });
    try {
      return unknownAsClosed(await pending);
    } finally {
      signal.removeEventListener("abort", withdraw);
      if (requestId !== undefined) turn?.permissionRequestIds.delete(requestId);
    }
  };

  /**
   * `project_session_ask` and `project_session_stop` without a text for one assistant session: the same agent → client
   * request as a send (`_keryx/assistant/send_to_project`), marked `ask` or `stop`, with no text. Keryx Desktop answers
   * it from the project's open view (`assistant-session-control.ts`); nothing is watched and no reply follows. An aborted
   * `signal` withdraws it; a late answer is logged and noted in the chat.
   */
  const sessionControlFor = (sessionId: string, what: "ask" | "stop", params: Record<string, unknown>, signal: AbortSignal): Promise<AcpClientRequestOutcome> => {
    const turn = activeTurns.get(sessionId);
    let requestId: string | undefined;
    const reportLate: LateAnswerListener = (late) => {
      // No answer to a question that touched nothing: there is nothing to add to what the tool said.
      if (what === "ask" && late.kind === "error") return;
      const answer = late.kind === "result" && typeof late.result === "object" && late.result !== null ? (late.result as Record<string, unknown>) : {};
      const name = basename(String(params["project"])) || String(params["project"]);
      const stopped = what === "stop" && (answer["stop"] as Record<string, unknown> | undefined)?.["stopped"] === true;
      const note =
        what === "ask"
          ? `[warning] The question to ${name} was answered after keryx stopped waiting; ask again if you still need it.`
          : stopped
            ? `[warning] The stop for ${name} took effect after keryx stopped waiting: its running turn was stopped.`
            : `[warning] The stop for ${name} got a late answer; its turn may still be running.`;
      options.logError(`acp: session ${sessionId}: ${note}`);
      sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: textBlock(`${note}\n`), _meta: SYSTEM_NOTE_META });
    };
    const withdraw = (): void => {
      if (requestId !== undefined) clientRequests.withdraw(requestId, `the ${what} was withdrawn`, reportLate);
    };
    const pending = clientRequests.request(KERYX_ACP_EXTENSION_METHODS.assistantSendToProject, { sessionId, text: "", newSession: false, ...params, [what]: true }, (id) => {
      requestId = id;
      turn?.permissionRequestIds.add(id);
    });
    if (signal.aborted) withdraw();
    else signal.addEventListener("abort", withdraw, { once: true });
    return pending.then(unknownAsClosed).finally(() => {
      signal.removeEventListener("abort", withdraw);
      if (requestId !== undefined) turn?.permissionRequestIds.delete(requestId);
    });
  };
  const askProjectFor = (sessionId: string): AskProjectFn => (request, signal) =>
    sessionControlFor(sessionId, "ask", { project: request.project, question: request.question }, signal);
  /**
   * A stop with `thenSend` is a send too (Send now): it goes as one, so the text's turn is watched and its reply
   * follows like any other send's; a plain stop carries no text.
   */
  const stopProjectFor = (sessionId: string): StopProjectFn => (request, signal) =>
    request.thenSend !== undefined
      ? sendToProjectFor(sessionId)(
          { project: request.project, text: request.thenSend, newSession: false, workOrigin: request.workOrigin, stop: true, projectSessionId: request.projectSessionId },
          signal,
        )
      : sessionControlFor(sessionId, "stop", { project: request.project, projectSessionId: request.projectSessionId }, signal);

  /**
   * Keryx Desktop's local projects, as the assistant chat's client last stated them (`_keryx/assistant/desktop_projects`):
   * the assistant tools offer them beside the registry's. Undefined until a client states them. One list per connection:
   * the views that drive the chat in turn share the app's one process and send the same list.
   */
  let desktopProjects: readonly DesktopProject[] | undefined;

  /** `_keryx/assistant/desktop_projects` (assistant profile): the client's list replaces the last one. */
  function handleDesktopProjects(params: unknown): void {
    const parsed = parseDesktopProjects(params);
    if ("invalid" in parsed) {
      options.logError(`acp: ${KERYX_ACP_EXTENSION_METHODS.assistantDesktopProjects} ignored: ${parsed.invalid}`);
      return;
    }
    if (parsed.dropped > 0) {
      options.logError(`acp: ${KERYX_ACP_EXTENSION_METHODS.assistantDesktopProjects}: ${parsed.dropped} entries were not absolute local paths or over the limit, and were dropped`);
    }
    desktopProjects = parsed.projects;
    // Kept for the address book (ADR-0005), so the daemon still knows Desktop's projects after Desktop closes.
    if (addressBookEnabled()) {
      try {
        storeDesktopProjects(addressBookDir(), parsed.projects);
      } catch (error) {
        options.logError(`acp: Desktop's project list could not be kept for the address book: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** The assistant's broker folder, where the daemon keeps the address book (ADR-0005); `shellConfigDir` without one. */
  const addressBookDir = (): string | undefined => options.assistant?.dir ?? options.shellConfigDir;

  /** The tools' projects with the stored address book folded in, when it is on (ADR-0005); unchanged otherwise. */
  function withStoredBook(rows: readonly AssistantProject[]): readonly AssistantProject[] {
    if (!addressBookEnabled()) return rows;
    const read = readAddressBook(addressBookDir());
    return withAddressBook(rows, read.ok ? read.book : undefined);
  }

  /** When this chat last rebuilt the address book for an unknown @handle (ADR-0005 decision 2): at most every 30 s. */
  let mentionRefreshAt = 0;

  /**
   * keryx's note on the @handles in an operator's message (ADR-0005 decision 4), or undefined when it mentions none.
   * Resolved in code against the stored book; an unknown handle rebuilds the book once (rate-limited) before it is
   * called unknown. Live sessions come from the session feed, by id and source only (a session's name is not keryx's text).
   */
  async function projectMentionNote(sessionId: string, state: AcpSessionState, text: string): Promise<string | undefined> {
    const handles = findMentions(text);
    if (handles.length === 0) return undefined;
    const dir = addressBookDir();
    const read = readAddressBook(dir);
    let book: AddressBook | undefined = read.ok ? read.book : undefined;
    const resolveAll = (current: AddressBook | undefined): MentionResolution[] => handles.map((handle) => resolveMention(handle, current?.projects ?? []));
    let resolutions = resolveAll(book);
    if (resolutions.some((resolution) => resolution.kind === "unknown") && Date.now() - mentionRefreshAt >= MENTION_REFRESH_MS) {
      mentionRefreshAt = Date.now();
      try {
        book = await refreshAddressBook(dir === undefined ? {} : { dir });
        resolutions = resolveAll(book);
      } catch (error) {
        options.logError(`acp: the address book could not be rebuilt for an @mention: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    let live: readonly { sessionId: string; project: string; source: string }[] = [];
    if (resolutions.some((resolution) => resolution.kind === "project")) {
      try {
        live = (await assistantToolsFor(sessionId, state).listSessions()).sessions;
      } catch (error) {
        options.logError(`acp: live sessions could not be read for an @mention: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return mentionNote({
      resolutions,
      liveSessions: (entry) => live.filter((row) => resolvePath(row.project) === resolvePath(entry.path)).map((row) => ({ sessionId: row.sessionId, source: row.source })),
      canSend: clientSendsToProject(projectCapabilities(sessionId)),
      opensUnasked: ownerAskedTurn(sessionId) && modeOf(sessionId) !== "ask",
    });
  }

  /** The live sessions of this machine, from the session feed. */
  const liveSessionFeed = () => {
    const bookDir = addressBookDir();
    return listLiveSessions({
      ...(options.shellConfigDir !== undefined ? { dir: options.shellConfigDir } : {}),
      ...(bookDir !== undefined ? { bookDir } : {}),
      ...(options.dataDir !== undefined ? { dataDir: options.dataDir } : {}),
      // Desktop's projects as this connection's client stated them, so `sessions_list` walks what `projects_list` offers.
      desktop: () => desktopProjects,
      ...options.assistantSessionFeed,
    });
  };

  /** Where the owner's preferences are kept (ADR-0006 S2): the assistant chat with the flag on only. */
  const preferencesEnv = options.assistant?.env ?? process.env;
  const ownerPreferences: PreferenceDeps | undefined = profile === "assistant" && preferencesEnabled(preferencesEnv)
    ? { env: preferencesEnv, ...(options.assistant?.dir === undefined ? {} : { dir: options.assistant.dir }) }
    : undefined;

  /** `instruction` with the owner's confirmed preferences after it, read for each turn; unchanged when there are none. */
  const withPreferences = (instruction: string): string => {
    const block = ownerPreferences === undefined ? undefined : preferencesBlock(ownerPreferences);
    return block === undefined ? instruction : `${instruction}\n\n${block}`;
  };

  /**
   * `instruction` with the assistant chat's permission mode after it, for a turn that began at `origin`. It comes last, so
   * a changed mode leaves the text before it as it was.
   */
  const withMode = (instruction: string, sessionId: string, origin: WorkOrigin): string => {
    if (profile !== "assistant") return instruction;
    const chosen = modeOf(sessionId);
    return `${instruction}\n\n${modeBlock(modeForOrigin(origin, chosen), chosen)}`;
  };

  /** The rebuild in flight for the `@` popup; opening it again joins that one. */
  let bookRebuild: Promise<AddressBook | undefined> | undefined;

  /**
   * The book the `@` popup lists. The daemon keeps it fresh; without a running daemon this chat rebuilds it: with no
   * readable book it waits for the rebuild, with one that is due it waits briefly and then shows what it has, so the
   * next opening is current.
   */
  async function currentAddressBook(): Promise<AddressBook | undefined> {
    const dir = addressBookDir();
    const read = readAddressBook(dir);
    const stored = read.ok ? read.book : undefined;
    if (stored !== undefined && !(await addressBookDue(stored, dir))) return stored;
    bookRebuild ??= refreshAddressBook(dir === undefined ? {} : { dir })
      .catch((error: unknown) => {
        options.logError(`acp: the address book could not be rebuilt: ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
      })
      .finally(() => {
        bookRebuild = undefined;
      });
    if (stored === undefined) return bookRebuild;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), ADDRESS_BOOK_CHAT_WAIT_MS);
    });
    try {
      return (await Promise.race([bookRebuild, waited])) ?? stored;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * `_keryx/assistant/address_book` (assistant profile, ADR-0005 slice 3): what Desktop's `@` popup lists. Projects come
   * from the book ({@link currentAddressBook}); sessions from the session feed by id, project and source only (a session's name is other
   * processes' text and is not sent). With the flag off the lists are empty.
   */
  async function handleAddressBook(): Promise<{
    enabled: boolean;
    projects: { handle: string; name: string; path: string; worktree?: true; stale?: true }[];
    sessions: { sessionId: string; project: string; source: string }[];
  }> {
    if (!addressBookEnabled()) return { enabled: false, projects: [], sessions: [] };
    const book = await currentAddressBook();
    const projects = (book?.projects ?? []).map((entry) => ({
      handle: entry.handle,
      name: entry.name,
      path: entry.path,
      ...(entry.worktree ? { worktree: true as const } : {}),
      ...(entry.stale ? { stale: true as const } : {}),
    }));
    let sessions: { sessionId: string; project: string; source: string }[] = [];
    try {
      sessions = (await liveSessionFeed()).sessions.map((row) => ({ sessionId: row.sessionId, project: row.project, source: row.source }));
    } catch (error) {
      options.logError(`acp: live sessions could not be read for the address book: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { enabled: true, projects, sessions };
  }

  /** The assistant tools' sources for one session; the send only for a client that advertised it. */
  const assistantToolsFor = (sessionId: string, state: AcpSessionState): AcpAssistantToolsInput => ({
    ...(ownerPreferences === undefined ? {} : { preferences: ownerPreferences }),
    ...chatErrandsFor(sessionId),
    listProjects: (onWarn) => withStoredBook(lastKnownAssistantProjects(options.shellConfigDir, desktopProjects, onWarn)),
    refreshProjects: async (onWarn) => withStoredBook(await listAssistantProjects(options.shellConfigDir, desktopProjects, onWarn, options.assistantProjectRefresh)),
    ...(addressBookEnabled() ? { addressBook: true, opensUnasked: () => ownerAskedTurn(sessionId) && modeOf(sessionId) !== "ask" } : {}),
    listSessions: liveSessionFeed,
    // A turn a done card's Continue started sends to that card's session only.
    continueTarget: () => continueTargetOf(activeTurns.get(sessionId)?.task),
    continueSent: (target, refusal) => {
      const turn = activeTurns.get(sessionId);
      if (turn !== undefined) turn.continueReported = true;
      doneCards?.continueSent(sessionId, target.cardId, refusal);
    },
    // Files of the broker and this chat's own record: they need no app, so they stay while Desktop is away.
    ...(servesAssistantService() || clientSendsToProject(state.clientCapabilities)
      ? {
          newSessionModel: () => newSessionModelFor(sessionId),
          projectRequests: projectRequestsFor(sessionId),
          drivenSessionsOf: (project: string) => drivenSessions.sessionsSentTo(sessionId, project),
        }
      : {}),
    projectClient: () => projectClientFor(sessionId),
  });

  /** What the client that opens project sessions can do for this session now ({@link projectCapabilities}). */
  const projectClientFor = (sessionId: string): ProjectClient => {
    const capabilities = projectCapabilities(sessionId);
    if (!clientSendsToProject(capabilities)) return servesAssistantService() ? { noDesktop: true } : {};
    return {
      sendToProject: sendToProjectFor(sessionId),
      ...(clientTargetsSession(capabilities) ? { sendTargetsSession: true } : {}),
      // The wait comes from the answer bound the client stated at `initialize` (review r1 F-034).
      sendTimeoutMs: sendToProjectWaitMs(capabilities),
      // The switch rides the send method, so only a client that says it understands it gets it (an older one would
      // take it for an empty send).
      ...(clientSetsSessionModel(capabilities) ? { setSessionModel: setSessionModelFor(sessionId) } : { setSessionModelTooOld: true }),
      ...(clientControlsSessions(capabilities) ? { askProject: askProjectFor(sessionId), stopProject: stopProjectFor(sessionId) } : {}),
      ...(clientReturnsProjectReplies(capabilities) ? { repliesFollow: true } : {}),
    };
  };

  /**
   * The model a new project session the call names none for starts on (owner decision 2026-12-18): the project's saved
   * default when there is one (`projectDefaultModel`, read now, so a default saved after a project's keryx started
   * still counts), else this chat's own. The tool checks the value; a reader that throws is reported, never guessed past.
   */
  const newSessionModelFor = (sessionId: string): NewSessionModel => {
    let saved: string | undefined;
    try {
      saved = options.projectDefaultModel !== undefined ? options.projectDefaultModel() : savedShellModel(options.shellConfigDir);
    } catch (error) {
      return { dropped: `the project's saved default model could not be read (${error instanceof Error ? error.message : String(error)})` };
    }
    return saved !== undefined ? { value: saved, source: "project-default" } : { value: chatModelValue(sessionId), source: "chat" };
  };

  /**
   * `project_requests_list` and `project_request_answer` for one assistant session: only requests of project sessions this
   * chat sent to. A request of a turn this chat started, which `assistantMayAnswer` lets it answer, it answers itself; any
   * other is answered only as the operator, after they confirmed the chat's approval card (owner decision 2026-12-18).
   */
  const projectRequestsFor = (sessionId: string): ProjectRequestsPort => {
    const deps = brokerDir === undefined ? {} : { dir: brokerDir };
    const route = (requestId: string, input: AnswerInput): ProjectRequestRoute => {
      const read = readRequest(requestId, brokerDir);
      if (!read.ok) return { ok: false, reason: read.reason === "malformed" ? "the request cannot be read" : `${requestId} is not a pending request` };
      const owner = drivenSessions.ownerOf(read.request, sessionId);
      if (owner === undefined) return { ok: false, reason: `${requestId} is not a request of a project session this chat sent work to` };
      // Every check of the answer itself (pending, still waited for, the verb and option fit) comes first.
      const asOperator = checkAnswer(requestId, input, "operator-via-chat", deps);
      if (!asOperator.ok) return asOperator;
      const asAssistant = owner === "chat" ? checkAnswer(requestId, input, "assistant", deps) : undefined;
      if (asAssistant?.ok === true) return { ok: true, by: "assistant", ...(read.request.ownerAsked === true && ownerAskedTurn(sessionId) ? { ownerAsked: true as const } : {}) };
      // The operator's card shows the request whole and the answer resolved; a request cut before it reached keryx is
      // not confirmed here except as a deny (the Telegram card refuses Allow on it too).
      const card = operatorRelayCard(read.request, asOperator);
      if (!card.ok) return card;
      const why = asAssistant !== undefined && !asAssistant.ok ? asAssistant.reason : OPERATOR_TURN_REASON;
      return { ok: true, by: "operator-via-chat", why, answerShown: card.answerShown, detail: card.detail };
    };
    return {
      route,
      answer: (requestId, input, by) => {
        const now = route(requestId, input);
        if (!now.ok) return now;
        if (now.by !== by) return { ok: false, reason: "who may answer this request changed since it was approved; call project_request_answer again" };
        return answerRequest(requestId, input, by, deps);
      },
      summary: (requestId) => {
        const read = readRequest(requestId, brokerDir);
        if (!read.ok || drivenSessions.ownerOf(read.request, sessionId) === undefined) return undefined;
        return projectRequestSummary(read.request);
      },
      list: () => drivenSessions.rowsOf(readPendingRows(brokerDir), sessionId).map(({ request, owner }) => projectRequestRow(request, owner, brokerDir)),
      // Only the session a send would go to holds it: the one of that project this chat sent to last (Desktop sends to the
      // session it shows, which is that one unless the operator switched). A card of any other session (one the operator
      // opened, say) does not hold the send; with no session sent to yet, nothing is known to hold it.
      pendingForProject: (project) => {
        const target = drivenSessions.sessionsSentTo(sessionId, project).at(-1);
        if (target === undefined) return [];
        return pendingRequestsOfProject(readPendingRows(brokerDir), project).filter((pending) => pending.sessionId === target);
      },
    };
  };

  async function recoveryMeta(state: AcpSessionState): Promise<Pick<AcpLoadSessionResponse, "_meta">> {
    if (!shellProfile || !clientAnswersAskUser(state.clientCapabilities)) return {};
    const { dir } = state.handle;
    const bound = issueContextForSession(dir, options.dataDir);
    if (!bound?.launch.flow) return {};
    if (issueQuestionsToRestore(dir).length) return { _meta: { keryx: { pendingIssueQuestions: true } } };
    if (!activeTurns.has(state.sessionId) && !issueTurnWorking(dir, bound, options.dataDir) && await issuePreparationIncomplete(dir, bound)) {
      return { _meta: { keryx: { pendingIssuePreparation: true } } };
    }
    return {};
  }

  /** Entered only by a client-owned prompt after the load reply and session admission. */
  async function resumeIssueQuestions(state: AcpSessionState): Promise<AcpPromptResponse> {
    const { sessionId } = state;
    if (!shellProfile || !clientAnswersAskUser(state.clientCapabilities) || !issueContextForSession(state.handle.dir, options.dataDir)?.launch.flow)
      throw new Error("This session cannot resume issue questions.");
    const questions = issueQuestionsToRestore(state.handle.dir);
    if (!questions.length) return { stopReason: "end_turn" };
    const slot: AcpActiveTurn = { controller: new AbortController(), cancelled: false, permissionRequestIds: new Set() };
    activeTurns.set(sessionId, slot);
    const answers = [];
    try {
      for (const q of questions) {
        const answer = q.answer ?? await journaledClientFor(sessionId)(q.request);
        if (answer === ASK_USER_CANCEL || slot.cancelled || stopping || !registry.canPersist(sessionId)) return { stopReason: "cancelled" };
        if (q.answer === undefined) answerIssueQuestion(state.handle.dir, q, answer, true);
        answers.push({ question: q.request.question, answer });
      }
    } finally { if (activeTurns.get(sessionId) === slot) activeTurns.delete(sessionId); }
    const ids = new Set(questions.map(q => q.id));
    const uri = "keryx:issue-questions/" + [...ids].join("/");
    // If the process stopped after the conversation persisted this handoff, the existing turn owns the answers.
    if (state.history.some(message => message.role === "user" && message.content.includes(uri))) {
      finishIssueQuestionRecovery(state.handle.dir, ids);
      return { stopReason: "end_turn" };
    }
    const response = await handleSessionPrompt({ sessionId, prompt: [
      textBlock("Continue preparing the existing issue Flow using my saved answers. Check existing artifacts before resuming work."),
      { type: "resource", _meta: { keryx: { untrusted: true } }, resource: { uri, text: JSON.stringify(answers) } },
    ] });
    if (registry.canPersist(sessionId) && state.history.some(message => message.role === "user" && message.content.includes(uri)))
      finishIssueQuestionRecovery(state.handle.dir, ids);
    return response;
  }

  /** Token totals per session, for `usage_update`. */
  const sessionUsage = new Map<string, TokenTally>();

  /**
   * Execution-plan changes, from the plan tools' own store notification, mapped
   * back to the session whose directory they were written in.
   */
  const planDirSessions = new Map<string, string>();
  const unsubscribePlans = shellProfile
    ? subscribeExecutionPlans((dir, plan) => {
        const sessionId = planDirSessions.get(dir);
        if (sessionId !== undefined && !stopping) {
          sendUpdate(sessionId, { sessionUpdate: "plan", entries: acpPlanEntries(plan) });
        }
      })
    : () => {};

  /** One metaproject adapter per project root, as `keryx shell` builds one per session (its staleness cache lives in it). */
  const metaprojectAdapters = new Map<string, MetaprojectPort>();
  const metaprojectFor = (root: string): MetaprojectPort => {
    let port = metaprojectAdapters.get(root);
    if (port === undefined) {
      port = createMetaprojectAdapter(root);
      metaprojectAdapters.set(root, port);
    }
    return port;
  };

  /**
   * Each session's built roster (performance review F-001), reused by every turn
   * and `/status` until one of its inputs changes. The other inputs are fixed for
   * the session's registration: its job registry, the connection's search
   * controller, and closures that read the registry or the client live.
   */
  interface ShellRoster {
    readonly root: string;
    readonly clientCapabilities: AcpClientCapabilities | undefined;
    readonly clientMcp: SharedMcpSet | undefined;
    readonly keryxMcp: McpRuntime | undefined;
    readonly tools: InteractiveTool[];
  }
  const shellRosters = new Map<string, ShellRoster>();
  const buildShellRoster = options.buildShellRoster ?? buildAcpShellSessionTools;
  /** The cached roster when its inputs still hold. Never starts keryx's MCP runtime. */
  function cachedShellRoster(sessionId: string, state: AcpSessionState): InteractiveTool[] | undefined {
    const cached = shellRosters.get(sessionId);
    const root = state.resolvedRoot;
    if (
      cached === undefined ||
      cached.root !== root ||
      cached.clientCapabilities !== state.clientCapabilities ||
      cached.clientMcp !== sessionMcp.get(sessionId) ||
      !keryxMcpRuntimes.has(root) ||
      cached.keryxMcp !== keryxMcpRuntimes.get(root)
    ) {
      return undefined;
    }
    return cached.tools;
  }

  /**
   * Shell profile: live sessions (PR #1213 r04, owner decision on review
   * ui-ux-w3 UX-W3-R3-002). Every session a `session/new` or `session/load`
   * opens is HELD by the connection, beside the others: each keeps its own
   * turn, mode, model, usage, MCP set, plan routing, hook runtime and shell
   * tasks, and a turn in a session the client is not showing keeps running and
   * keeps sending its updates and requests, each with its `sessionId`. Opening
   * one session never releases another.
   *
   * Memory is bounded by the idle cap instead: past `MAX_HELD_SESSIONS`, the
   * least recently used session that is idle (`sessionIsBusy`) is released
   * (`teardownSession`) and the client is told with
   * `_keryx/session_released`, so a return to it does `session/load`. A
   * session is released only by that cap or by the connection's end.
   *
   * The editor profile holds every session until the connection ends, as
   * before: no cap, and its `session/load` still rebuilds the session.
   */
  /** Recency for the idle cap: a session is used when it is opened, prompted or configured. */
  const lastUsed = new Map<string, number>();
  let useClock = 0;
  const touch = (sessionId: string): void => {
    useClock += 1;
    lastUsed.set(sessionId, useClock);
  };
  /**
   * Requests working on a session outside its turn slot — a `session/new` or
   * `session/load` opening it, a `session/set_config_option` building its
   * provider. The idle cap never releases a session with one in flight.
   */
  const sessionWork = new Map<string, number>();
  async function withSessionWork<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    // Counted synchronously, before the first await, so a cap run that lands
    // during `work` already sees it.
    sessionWork.set(sessionId, (sessionWork.get(sessionId) ?? 0) + 1);
    try {
      return await work();
    } finally {
      const left = (sessionWork.get(sessionId) ?? 1) - 1;
      if (left > 0) sessionWork.set(sessionId, left);
      else sessionWork.delete(sessionId);
    }
  }
  /** Shell profile: sessions a `session/new`/`session/load` is still opening. A second load of one is refused. */
  const opening = new Set<string>();
  /** Teardowns the idle cap or a failed open started, awaited with the rest when the connection ends. */
  const releasing = new Set<Promise<void>>();
  const track = (work: Promise<void>): void => {
    releasing.add(work);
    void work.finally(() => releasing.delete(work));
  };

  /**
   * Whether the idle cap must keep `sessionId`: a turn or slash command holds
   * its slot (every client request keryx sends — a permission, an ask_user, a
   * file read — belongs to one), a request is working on it, or one of its
   * shell tasks is still running.
   */
  function sessionIsBusy(sessionId: string): boolean {
    if (activeTurns.has(sessionId) || sessionWork.has(sessionId)) return true;
    const jobs = sessionJobs.get(sessionId);
    return jobs !== undefined && jobs.list({ includePrivate: true }).some((job) => job.status === "running");
  }

  /**
   * Shell profile, after a `session/new`/`session/load` succeeded: while the
   * connection holds more than `MAX_HELD_SESSIONS`, release the least recently
   * used idle one and tell the client. Every held session busy: all are kept.
   */
  function enforceIdleCap(): void {
    if (!shellProfile) return;
    for (;;) {
      const held = registry.ids();
      if (held.length <= MAX_HELD_SESSIONS) return;
      let victim: string | undefined;
      for (const sessionId of held) {
        if (sessionIsBusy(sessionId)) continue;
        if (victim === undefined || (lastUsed.get(sessionId) ?? 0) < (lastUsed.get(victim) ?? 0)) victim = sessionId;
      }
      if (victim === undefined) return;
      track(teardownSession(victim, IDLE_CAP_RELEASE_REASON));
      writeMessage(
        notificationMessage(KERYX_ACP_EXTENSION_METHODS.sessionReleased, { sessionId: victim, reason: IDLE_CAP_RELEASE_REASON }),
      );
    }
  }

  /**
   * Shell profile: a `session/new`, or a `session/load` of a session the
   * connection did not hold, failed. The session it opened goes back; the
   * client was never told it is open. The editor profile keeps it, as before.
   */
  function abandonOpen(sessionId: string): void {
    if (!shellProfile) return;
    track(teardownSession(sessionId, OPEN_FAILED_END_REASON));
  }

  /** `SessionEnd` for one session's hook runtime; a failing hook is logged, never thrown. */
  async function fireSessionEnd(hooks: ShellHookContext, endReason: string): Promise<void> {
    try {
      await hooks.runtime.fire("SessionEnd", { sessionId: hooks.sessionId, runId: hooks.runId, endReason });
    } catch (error) {
      options.logError(`acp: SessionEnd hook fire failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Everything this connection holds for one session, given back: the lease
   * and registry entry, its client MCP binding, its shell tasks (swept), its
   * plan routing, cached roster and model binding, and its hook runtime, whose
   * `SessionEnd` is fired with `endReason`. Synchronous up to the returned
   * sweep, so the lease is free when this returns. Idempotent. Runs on the
   * idle cap, a failed shell-profile open, and the connection's end.
   *
   * Kept, because they are small and the session's own if the client loads it
   * again (PR #1213 review degradation-w1 DEG-R2-001): its permission mode, its
   * usage tally, its reasoning override, its control nonce, and the model it
   * was on — as a choice only (`releasedModelChoices`); the provider binding is
   * dropped and rebuilt by `restoreRecordedModel` on the next load. The model
   * switch sequence is connection-wide and a reload is a new hold
   * (`holdGeneration`), so a switch from before the release never applies to
   * the reloaded session (review logic-w11 LOGIC-W11R3-001, logic-w7
   * LOGIC-W7-R3-001).
   */
  function teardownSession(sessionId: string, endReason: string): Promise<void> {
    const held = registry.get(sessionId);
    const lease = held?.lease;
    const telegramRelease = lease === undefined ? undefined : telegramBindings.release(sessionId, lease);
    // Bounded and never rejecting: a Hub that does not answer cannot hold a release. A share does not hold its
    // session against the idle cap (`sessionIsBusy` reads turns and work only), as a Telegram binding does not:
    // a shared session nobody used for longer than the cap allows is released here and its share ends.
    const hubRelease = hubShares.release(sessionId);
    // Session sync: read before the release forgets the session. A session on its way to the trash is not announced,
    // nor is one whose open failed: the client was never told it is open.
    if (shellProfile && held !== undefined && endReason !== TRASHED_END_REASON && endReason !== OPEN_FAILED_END_REASON && registry.canPersist(sessionId)) {
      emitSessionSyncSignal({ type: "session-finalized", handle: held.handle, surface: "desktop", interactive: true });
    }
    registry.release(sessionId);
    // The chat no longer runs here: the project sessions it drove are not watched for it, and the requests handed to it
    // can no longer be answered by it (review m3).
    drivenSessions.dropAssistantSession(sessionId);
    leaveReplies(sessionId);
    lastUsed.delete(sessionId);
    for (const [dir, owner] of planDirSessions) {
      if (owner === sessionId) planDirSessions.delete(dir);
    }
    shellRosters.delete(sessionId);
    mcpGrants.delete(sessionId);
    unbindSessionMcp(sessionId);
    const model = sessionModels.get(sessionId);
    if (model !== undefined) releasedModelChoices.set(sessionId, model.choice.value);
    sessionModels.delete(sessionId);
    sessionReviews.delete(sessionId);
    switchApplied.delete(sessionId);
    pendingLateModelList.delete(sessionId);
    sentModelChoices.delete(sessionId);
    sessionStartReasoning.delete(sessionId);
    sessionReadOnly.delete(sessionId);
    sessionRewinds.delete(sessionId);
    sessionExternalRuns.get(sessionId)?.stop("the session was released");
    sessionExternalRuns.get(sessionId)?.dispose();
    sessionExternalRuns.delete(sessionId);
    // §6.4: running child turns are killed and recorded as failed; the registry stays on disk.
    const children = sessionChildChannels.get(sessionId)?.release();
    sessionChildChannels.delete(sessionId);
    childWakes.forget(sessionId);
    pendingDelegateNotes.delete(sessionId);
    sessionSlates.delete(sessionId);
    const jobs = sessionJobs.get(sessionId);
    sessionJobs.delete(sessionId);
    const hooks = shellHooksBySession.get(sessionId);
    shellHooksBySession.delete(sessionId);
    return Promise.all([telegramRelease, hubRelease, jobs?.sweepAll(), children, hooks !== undefined ? fireSessionEnd(hooks, endReason) : undefined]).then(() => undefined);
  }

  /**
   * Bind a new or loaded shell-profile session: its mode, its plan directory, and what the client is told after the
   * reply. A loaded session is always told its plan, as an empty list when it has none (or its file is unreadable):
   * a client that kept the plan it held across the reload must hear that it is gone. A new session has no plan to say.
   */
  function bindShellSession(state: AcpSessionState, requestId: JsonRpcId, loaded: boolean): PermissionMode {
    const sessionId = state.sessionId;
    if (!sessionModes.has(sessionId)) sessionModes.set(sessionId, initialModeFor(state.resolvedRoot));
    const dir = state.handle.dir;
    planDirSessions.set(dir, sessionId);
    onReplied(requestId, () => {
      // keryx-external-child-channel §3, AC24: a loaded session's children come back from `registry.json`.
      if (loaded && clientManagesChildren(state.clientCapabilities)) void childChannelFor(sessionId, state).restore();
      const title = state.handle.summary.title;
      if (typeof title === "string" && title.length > 0) {
        sendUpdate(sessionId, { sessionUpdate: "session_info_update", title, updatedAt: state.handle.summary.updatedAt, ...requestMeta(state.handle.summary.request) });
      }
      const sendPlan = (plan: ExecutionPlan | undefined): void => {
        if (stopping) return;
        if (plan !== undefined && plan.items.length > 0) {
          sendUpdate(sessionId, { sessionUpdate: "plan", entries: acpPlanEntries(plan) });
        } else if (loaded) {
          sendUpdate(sessionId, { sessionUpdate: "plan", entries: [] });
        }
      };
      void getExecutionPlan(dir)
        .then(sendPlan)
        // An unreadable plan file is shown as no plan, as the plan tools themselves treat it.
        .catch(() => sendPlan(undefined));
    });
    return modeOf(sessionId);
  }

  /** Switch a session's mode (`session/set_mode` or `/mode`) and tell the client. */
  function setSessionMode(sessionId: string, mode: PermissionMode): void {
    chooseMode(sessionId, mode);
    sendUpdate(sessionId, { sessionUpdate: "current_mode_update", currentModeId: mode });
  }

  /**
   * Build (or rebuild) THIS session's hook runtime and fire `SessionStart`
   * — called once from `handleSessionNew` and once from `handleSessionLoad`,
   * both "session creation" for hook-runtime purposes (a `session/load` binds
   * a durable session to a brand new in-process `HookRuntime`, just like a
   * restarted `keryx shell` resuming a session would).
   *
   * `KERYX_HOOKS=off` makes `buildShellHookRuntime` return `undefined` —
   * this session then simply has no entry in `shellHooksBySession`, and
   * `AgentDeps.hooks` stays unset for its turns (byte-identical to today).
   */
  async function ensureShellHooksAndFireStart(sessionId: string, resolvedRoot: string, requestId: JsonRpcId): Promise<void> {
    const shellHooks = buildShellHookRuntime({
      projectRoot: resolvedRoot,
      sessionId,
      runId: idSeq(),
      interactive: true,
      profileId: "monitored-trusted-local",
      // R700-01: ACP has no terminal to ask "trust this?" in — the notice
      // text must say so instead of pointing at a prompt no one will see.
      noticeSurface: "headless",
      ...(options.hooksEnv !== undefined ? { env: options.hooksEnv } : {}),
    });
    if (shellHooks === undefined) {
      shellHooksBySession.delete(sessionId);
      return;
    }
    shellHooksBySession.set(sessionId, shellHooks);
    // After the reply, like the MCP problems and the command list: a client
    // learns a new session's id from the `session/new` reply, so an update
    // sent before it is for a session the client does not know yet (PR #1213
    // review frontend-w3 FE-S03-002, logic-w4 LOGIC-W4R2-002).
    const notices = shellHooks.notices ?? [];
    onReplied(requestId, () => reportHookNotices(sessionId, notices));
    // SessionStart is never gate-capable (`GATE_CAPABLE_EVENTS` excludes it —
    // `harness/hooks/semantics.ts`'s own comment) — a hook here cannot refuse
    // the session, so this is fired for its side effects only and never
    // blocks `session/new`/`session/load` on a slow/failing hook beyond the
    // hook's own timeout.
    await shellHooks.runtime.fire("SessionStart", {
      sessionId: shellHooks.sessionId,
      runId: shellHooks.runId,
      projectRoot: resolvedRoot,
      policyProfile: "monitored-trusted-local",
    });
  }

  /**
   * ONE turn per session, at a time (flow 285, T16).
   *
   * A session's `history` array is mutated IN PLACE by `runAgentTurn` for the
   * session's whole lifetime (`session.ts`, `AcpSessionState.history`), so two
   * overlapping turns on one session id do not run "in parallel": they
   * interleave writes into the same transcript, persist each other's partial
   * state, and leave `activeTurns` holding one `AcpActiveTurn` where two are
   * live — which `session/cancel` could then only ever reach the newer of
   * (and whose `finally` would delete the other turn's slot). `session/load`
   * is the same hazard from the other side: it REPLACES the registry entry,
   * and therefore the history array a turn already running against the old
   * entry keeps writing to.
   *
   * Refused rather than queued: a client that sent a second prompt has not
   * been told the first one finished, and silently serialising would look like
   * a hung request. `invalidRequest` is the code this file already uses for a
   * request that is well-formed but not legal in the connection's current
   * state (`requireInitialized`), as opposed to `invalidParams` for a
   * malformed field or `resourceNotFound` for a session that does not exist.
   */
  function refuseIfBusy(method: string, sessionId: string, wakeTurn = false): void {
    // §6.3 step 5: a wake turn keryx is starting is busy too, from the moment it is decided, before it takes its slot.
    if (!activeTurns.has(sessionId) && (wakeTurn || !childWakes.isWaking(sessionId))) {
      return;
    }
    refuse(
      invalidRequest({
        // The remedy names WAITING, not just cancelling: `session/cancel`
        // aborts the turn but does not free the slot by itself — the turn's own
        // `finally` does that once it observes the abort, which for a turn
        // parked in a long tool call is not immediate. A client told merely to
        // "cancel first" would re-prompt straight away and be refused again.
        reason:
          `${method}: a turn is already running for session ${sessionId}; ` +
          "wait for its session/prompt response — send session/cancel first if you do not want to wait for it to finish, " +
          "then prompt again once the cancelled turn has replied",
        method,
        sessionId,
        condition: "session-busy",
      }),
    );
  }

  /** Shell profile: refuses a request for a session whose open may still fail and tear it down. */
  function refuseIfOpening(method: string, sessionId: string): void {
    if (!opening.has(sessionId)) return;
    refuse(
      invalidRequest({
        reason: `${method}: session ${sessionId} is still being opened by an earlier session/new or session/load; wait for its reply`,
        method,
        sessionId,
        condition: "session-opening",
      }),
    );
  }

  /** Tells the topic that a request or a question waits in Desktop and why it has no buttons there; never what it holds. */
  function sayWaits(what: "permission request" | "question", sessionId: string, generation: string, why: string): void {
    void telegramBindings.send(sessionId, generation, `A ${what} waits in Keryx Desktop. ${why}`).catch(() => false);
  }

  /**
   * Buttons in the topic expire with the request, or before it (`outlives`): it waits in Desktop as long as it would without a
   * topic. `unboundedMs` is that wait in a turn the app watches: the Desktop cap for a permission, no limit for a question.
   */
  function topicButtonsLife(turn: AcpActiveTurn | undefined, unboundedMs: number): { timeoutMs: number; outlives: boolean } {
    const limit = turn?.permissionWait?.ms ?? unboundedMs;
    const timeoutMs = Math.min(MAX_APPROVAL_TIMEOUT_MS, Math.max(MIN_APPROVAL_TIMEOUT_MS, limit));
    return { timeoutMs, outlives: limit > timeoutMs };
  }

  /** The question the session's topic gets for a request, or undefined once the topic was told that it waits in Desktop. */
  function topicCardFor(sessionId: string, generation: string, context: ApprovalLegContext | undefined, ask: Parameters<AcpPermissionAsker>[0]): TopicCard | undefined {
    const shown: TopicApproval = context === undefined
      ? { kind: "desktop", why: "It cannot be shown here." }
      : topicApproval({ context, options: ask.options, child: ask.child });
    const why = shown.kind === "desktop" ? shown.why
      : telegramBindings.canAskApproval(sessionId, generation) ? undefined
      : "Update the Keryx background service to answer requests here.";
    if (why !== undefined) sayWaits("permission request", sessionId, generation, why);
    return why === undefined && shown.kind === "card" ? shown : undefined;
  }

  const desktopPermissionTimeoutMs = resolveAcpPermissionTimeoutMs(options.permissionTimeoutMs, process.env, (message) => options.logError(`acp: ${message}`));
  const pausedCapWarning = subagentMaxPausedWarning();
  if (pausedCapWarning !== undefined) options.logError(`acp: ${pausedCapWarning}`);
  /** The permission wait of a watched turn: the Desktop cap, with the operator told why the call was denied. */
  const desktopPermissionWait = (sessionId: string): NonNullable<AcpActiveTurn["permissionWait"]> => ({
    ms: desktopPermissionTimeoutMs,
    timedOut: (subject) => {
      const note = permissionTimeoutNote(subject, desktopPermissionTimeoutMs);
      sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: textBlock(`${note}\n`), _meta: SYSTEM_NOTE_META });
      options.logError(`acp: session ${sessionId}: ${note}`);
    },
  });

  /**
   * Shapes, sends and interprets one `session/request_permission`. `undefined` = could not be asked.
   * `cardRaised` hears the client request id of every card this asker raises (the shell audit links it, ADR-0003).
   * `live`: whether an answer can still be used; by default, while `turn` holds the session's slot.
   */
  const askPermissionFor = (
    sessionId: string,
    turn: AcpActiveTurn,
    cardRaised?: (tool: string, input: string, requestId: string) => void,
    live: () => boolean = () => activeTurns.get(sessionId) === turn,
  ): AcpPermissionAsker => {
    /** `own.requestId` is this ask's own client request id, once minted: the permission wait closes that one only. */
    const askClient = async (ask: Parameters<AcpPermissionAsker>[0], hub: ReturnType<AcpHubShares["present"]>, own: { requestId?: string } = {}): Promise<AcpRequestPermissionResponse | undefined> => {
      // Flow 306 (W6, T15): wiring a real `HookRuntime` into `AgentDeps.hooks`
      // (above) puts a genuine process spawn — `firePreToolUseHook`'s built-in
      // command hooks — between `io.onToolCall`'s `tool_call` announcement and
      // THIS ask, where before there was none. That gap is exactly what
      // `session/cancel` racing right after the announcement (as a client
      // reasonably does: it has been shown the call, so it can act on it) can
      // now land inside: `handleSessionCancel` already ran and found nothing
      // in `turn.permissionRequestIds` to settle, because this call had not
      // registered itself yet. Checked here, before this id is even minted,
      // so a turn already cancelled by the time its gate resolves asks
      // nothing — it denies the same way an unanswerable client does, rather
      // than sending a `session/request_permission` no one will ever answer.
      if (turn.cancelled) {
        return undefined;
      }
      if (!clientAnswersPermissions) {
        options.logError(
          `acp: ${ACP_CLIENT_METHODS.sessionRequestPermission} not asked for ${ask.toolCall.name ?? "a tool call"}: ` +
            "this client already refused the method; the call is denied",
        );
        return undefined;
      }
      const params: AcpRequestPermissionRequest = {
        sessionId,
        toolCall: ask.toolCall,
        options: [...ask.options],
      };
      let requestId: string | undefined;
      /** Registry on: where the answer that came through the assistant's broker was given. */
      let viaBroker: RegistryAnswerActor | undefined;
      const approval: ApprovalLegContext | undefined = ask.approval === undefined ? undefined : {
        sessionId,
        project: registry.get(sessionId)?.resolvedRoot ?? "",
        sessionName: cardSessionName(sessionId),
        sessionTask: turn.task,
        tool: ask.approval.tool,
        ...(ask.approval.kind === undefined ? {} : { kind: ask.approval.kind }),
        input: ask.approval.input,
        ...(ask.approval.meta === undefined ? {} : { meta: ask.approval.meta }),
        reason: ask.toolCall.title ?? ask.approval.tool,
        stateRef: stateRefOf(sessionId, turn),
        // Work from outside asks its owner: the assistant that may have passed it on does not answer for them.
        // So does what the owner is asked in every mode.
        ...(alwaysAsks(turn.origin?.() ?? "session") || ask.approval.meta?.ownerRisk !== undefined ? { operatorOnly: true } : {}),
        // A call made after outside text was read is not covered by the owner's message.
        ...(profile !== "assistant" && turn.origin?.() === "assistant" && ask.approval.meta?.untrustedOrigin !== true ? { ownerAsked: true } : {}),
        ...registryLink(() => requestId, (actor) => { viaBroker = actor; }),
      };
      const assistantLeg = assistant === undefined || approval === undefined || turn.topicOnly === true ? undefined : assistant.approvalLeg(approval);
      const generation = telegramBindings.currentGeneration(sessionId);
      const topicCard = generation === undefined ? undefined : topicCardFor(sessionId, generation, approval, ask);
      if (topicCard !== undefined || hub?.answerable === true || assistantLeg !== undefined) {
        try {
          return await raceProjectedApproval({
            desktop: async () => {
              const outcome = await clientRequests.request(ACP_CLIENT_METHODS.sessionRequestPermission, params, (id) => { requestId = id; own.requestId = id; turn.permissionRequestIds.add(id); openPermissionRecord(sessionId, id, params); });
              // The record is written once the race has claimed (or refused) this outcome: `desktopSettled` below.
              // Shared with the Hub only: a client that cannot be asked latches as it does for an unshared ask.
              if (outcome.kind === "error" && topicCard === undefined) {
                clientAnswersPermissions = false;
                options.logError(`acp: ${ACP_CLIENT_METHODS.sessionRequestPermission} refused by the client (${outcome.error.code}: ${outcome.error.message}); the call is denied`);
              }
              return outcome;
            },
            cancelDesktop: (settledBy, kind, optionId) => {
              if (requestId !== undefined) closeRequest(requestId, "the decision was settled elsewhere", registrySettledAs(settledBy, kind, turn.controller.signal.aborted, viaBroker, optionId));
            },
            // Before the claim (review r2): an answer the record refuses (another process settled it first, its journal
            // could not be read) does not become the decision, so the tool never runs on it. A remote answer
            // withdraws the Desktop request first, as `cancelDesktop` would have.
            admit: (source, response) => {
              if (requestId === undefined) return true;
              const picked = response.outcome.outcome === "selected" ? response.outcome.optionId : undefined;
              if (source === "desktop") return picked === undefined || requestBridge.answer(requestId, { by: "owner", where: "desktop", optionId: picked }).kind === "recorded";
              const settled = registrySettledAs(source, "answered", turn.controller.signal.aborted, viaBroker, picked);
              return requestBridge.answer(requestId, { by: settled.by, where: settled.where, ...(picked === undefined ? {} : { optionId: picked }) }, "the decision was settled elsewhere").kind === "recorded";
            },
            // After the claim (slice 5): a Desktop answer the decision could not use is not recorded as the answer.
            desktopSettled: (outcome, used) => {
              if (requestId !== undefined) requestBridge.settleFromOutcome(requestId, outcome, used ? undefined : RACED_ANSWER_UNUSED);
            },
            ...(generation === undefined || topicCard === undefined ? {} : {
              project: (signal, claim) => {
                const undelivered = (): void => sayWaits("permission request", sessionId, generation, "It could not be shown here.");
                if (!telegramBindings.projectApproval(sessionId, generation, topicCard, { ...topicButtonsLife(turn, desktopPermissionTimeoutMs), signal, claim, undelivered })) undelivered();
              },
            }),
            // One ask can reach the session's topic, the assistant's topic and the Hub at once: the race holds for any
            // mix of legs, and only the first valid claim settles.
            ...(hub?.answerable === true ? { projectHub: hub.project } : {}),
            ...(assistantLeg === undefined ? {} : { assistant: assistantLeg }),
            current: (source) => !turn.cancelled && live() && registry.canPersist(sessionId) &&
              (source !== "telegram" || (generation !== undefined && telegramBindings.isCurrent(sessionId, generation))),
            turnSignal: turn.controller.signal,
            choices: ask.options,
          });
        } finally { if (requestId !== undefined) turn.permissionRequestIds.delete(requestId); }
      }
      const answered = await clientRequests.request(
        ACP_CLIENT_METHODS.sessionRequestPermission,
        params,
        (id) => {
          requestId = id;
          own.requestId = id;
          turn.permissionRequestIds.add(id);
          openPermissionRecord(sessionId, id, params);
        },
      );
      // An allow the registry refuses (another process recorded the request first, or its journal could not be read)
      // comes back `closed`: the call is denied, never run on an answer the record does not hold.
      const outcome = requestId !== undefined ? requestBridge.settleFromOutcome(requestId, answered) : answered;
      if (requestId !== undefined) {
        // Settled one way or another (answered, errored, closed, or — F-14 —
        // cancelled out from under it by `handleSessionCancel`): it is no
        // longer a request `session/cancel` needs to reach.
        turn.permissionRequestIds.delete(requestId);
      }
      if (outcome.kind === "error") {
        // `-32601` here is a client with no permission surface at all; any
        // other error is a client that failed to answer this one. Both are
        // "not authorised", and both latch: a client that errors on the method
        // will error on the next one too.
        clientAnswersPermissions = false;
        options.logError(
          `acp: ${ACP_CLIENT_METHODS.sessionRequestPermission} refused by the client ` +
            `(${outcome.error.code}: ${outcome.error.message}); the call is denied`,
        );
        return undefined;
      }
      if (outcome.kind === "closed") {
        options.logError(
          `acp: ${ACP_CLIENT_METHODS.sessionRequestPermission} went unanswered (${outcome.reason}); the call is denied`,
        );
        return undefined;
      }
      const result = outcome.result;
      if (typeof result !== "object" || result === null || Array.isArray(result)) {
        options.logError(
          `acp: ${ACP_CLIENT_METHODS.sessionRequestPermission} answered with a non-object result; the call is denied`,
        );
        return undefined;
      }
      // The outcome's own shape is validated where it is interpreted
      // (`approvalFromPermissionResponse`), which denies anything that is not
      // an explicit allow — including a missing or malformed `outcome`.
      return result as AcpRequestPermissionResponse;
    };
    // While the session is shared, every pending ask is visible to the Hub; it may answer only an eligible one.
    return async (ask): Promise<AcpRequestPermissionResponse | AcpPermissionUnanswered | undefined> => {
      const hub = turn.cancelled || !clientAnswersPermissions || ask.approval === undefined || turn.topicOnly === true
        ? undefined
        : hubShares.present(sessionId, turn, { ...ask.approval, options: ask.options });
      let own: { requestId?: string } = {};
      try {
        // A turn the app watches waits for its operator, but not without bound (flow 567, T7): past the cap the ask
        // is denied as an unwatched turn's is. The timer is unref'd and cleared on every exit (`raceWithPermissionWait`);
        // an answer that arrives after the withdrawal is absorbed by the request table, never applied.
        const wait = turn.permissionWait ?? desktopPermissionWait(sessionId);
        // Nobody answered in time: this ask's own request is closed (the app's card too) and the call is denied.
        let unanswered: AcpPermissionUnanswered | undefined;
        const answer = await raceWithPermissionWait({
          ms: wait.ms,
          ask: (waitOwn) => {
            own = waitOwn;
            return askClient(ask, hub, waitOwn);
          },
          closeOwn: (id) => {
            closeRequest(id, "the permission wait timed out", deadlineSettled("the permission wait timed out"));
          },
          timedOut: () => {
            unanswered = new AcpPermissionUnanswered(permissionWaitText(wait.ms));
            wait.timedOut(ask.toolCall.title ?? ask.toolCall.name ?? "a tool call");
          },
        });
        return unanswered ?? answer;
      } finally {
        hub?.close();
        if (own.requestId !== undefined && ask.cardAnswered !== undefined) {
          // The registry record names the card and where it was answered.
          const record = requestBridge.states(sessionId, [own.requestId])[0]?.request;
          const where = record?.settled?.where;
          ask.cardAnswered({ requestId: record?.id ?? own.requestId, ...(where === undefined ? {} : { where }) });
        }
        if (cardRaised !== undefined && own.requestId !== undefined && ask.approval !== undefined) cardRaised(ask.approval.tool, ask.approval.input, own.requestId);
      }
    };
  };

  /**
   * Flow 287, AC2: with no usable provider, a session is refused — with the
   * message that says what to configure — rather than created and then
   * answered by a stand-in. `initialize` is untouched: a client that cannot
   * initialise shows the operator nothing at all, not even this message.
   */
  /**
   * Set the moment a shutdown begins (flow 287, T14). The read loop is raced,
   * not cancelled, so a `session/new` can still be dispatched after
   * `closeAllMcp` has run — and a set it started then would never be closed.
   * Session work is refused from here on instead.
   */
  let stopping = false;
  /** The read loop is over (end of input or shutdown): the drain below must not be handed a new Hub turn to wait for. */
  let inputEnded = false;
  function refuseIfStopping(method: string): void {
    if (stopping) {
      refuse({
        code: JSON_RPC_ERROR_CODES.invalidRequest,
        message: `${method}: keryx acp is shutting down`,
        data: { method, condition: "shutting-down" },
      });
    }
  }

  function requireProvider(method: string): ProviderPort {
    if (options.provider === undefined) {
      // The remedy goes in `message`, not only in `data`: `message` is the
      // field every client shows a person (Zed prints it in the thread), and
      // `invalidRequest`'s own message is a fixed "Invalid request".
      refuse({
        code: JSON_RPC_ERROR_CODES.invalidRequest,
        message: options.providerUnavailable ?? `${method}: keryx acp has no provider configured`,
        data: { method, condition: "provider-not-configured" },
      });
    }
    return options.provider;
  }

  /**
   * The model each session runs (flow 288, AC5/AC6).
   *
   * Per SESSION, because ACP's config options are: two threads in one editor
   * may run two models. A session that never switched runs the launch model.
   * A turn reads its session's entry ONCE, before it starts, and runs to the
   * end with that binding — so a switch that lands mid-turn (through
   * `session/set_config_option`, which is not refused while a turn runs)
   * changes the next turn, never the running one.
   */
  interface SessionModel {
    readonly choice: AcpModelChoice;
    readonly binding: AcpModelBinding;
  }
  const sessionModels = new Map<string, SessionModel>();
  /**
   * The model value a released shell-profile session was on (`teardownSession`
   * keeps the choice, not the provider binding). `restoreRecordedModel` prefers
   * it over the transcript's record when the session is loaded again.
   */
  const releasedModelChoices = new Map<string, string>();
  /**
   * Overlapping switches (flow 288, T14). Every switch — and a load's restore
   * — takes a number when it starts; a finished one is applied only if no
   * LATER-started one has been applied already. So the later request wins when
   * both succeed, and a later one that FAILS leaves the earlier one in effect
   * instead of discarding it.
   *
   * The number is connection-wide and never reset, and each switch also
   * carries the HOLD it started in: every time the connection starts holding a
   * session (`beginHold`, on a `session/new` or on a load of a session it did
   * not hold) the session gets a new hold number. A switch that finishes in a
   * later hold than its own — its session was released and loaded again
   * meanwhile — binds nothing (review logic-w11 LOGIC-W11R3-001, logic-w7
   * LOGIC-W7-R3-001).
   */
  let switchSeq = 0;
  let holdSeq = 0;
  const holdGeneration = new Map<string, number>();
  const switchApplied = new Map<string, number>();
  interface SwitchTicket {
    readonly seq: number;
    readonly hold: number | undefined;
  }
  function beginHold(sessionId: string): void {
    holdSeq += 1;
    holdGeneration.set(sessionId, holdSeq);
    // The level below its own a session starts from: the one saved on this connection, else its binding's.
    sessionStartReasoning.set(sessionId, savedReasoning);
  }
  function beginSwitch(sessionId: string): SwitchTicket {
    switchSeq += 1;
    return { seq: switchSeq, hold: holdGeneration.get(sessionId) };
  }
  /** Applies a finished switch. `false`: its session is no longer the hold it started in, and nothing was bound. */
  function applySwitch(sessionId: string, ticket: SwitchTicket, next: SessionModel): boolean {
    if (registry.get(sessionId) === undefined || holdGeneration.get(sessionId) !== ticket.hold) return false;
    if (ticket.seq > (switchApplied.get(sessionId) ?? 0)) {
      switchApplied.set(sessionId, ticket.seq);
      sessionModels.set(sessionId, next);
      clampReasoningOverride(sessionId, next);
    }
    return true;
  }
  /** `/reasoning <level>` for one session — the shell's session override (saved too, by `options.rememberReasoningEffort`). */
  const reasoningOverrides = new Map<string, ReasoningEffortLevel>();
  /** What a session resolves below its own level after a level was saved on this connection; `undefined` before. */
  let savedReasoning: Pick<AcpTurnSettings, "reasoningEffort" | "reasoningEffortSource"> | undefined;
  /** Per held session, {@link savedReasoning} as it was when the session was opened: a later save is for new sessions. */
  const sessionStartReasoning = new Map<string, Pick<AcpTurnSettings, "reasoningEffort" | "reasoningEffortSource"> | undefined>();
  const launchChoice = acpModelChoice(options.providerId, options.modelId, options.baseUrl);
  /**
   * The model an operator last switched to explicitly on this connection. A NEW
   * session starts on it (when it is still a choice and can be bound), else on
   * the launch model, which is itself the saved selection unless flags said otherwise.
   */
  let rememberedValue: string | undefined;
  /** `options.newSessionModel`'s value right after the last explicit pick: a different value later is a newer save. */
  let configuredAtRemember: string | undefined;
  function readNewSessionModel(): AcpModelChoice | undefined {
    if (options.newSessionModel === undefined) return undefined;
    try {
      return options.newSessionModel();
    } catch (error) {
      options.logError(`acp: the configured model for a new session cannot be read (${error instanceof Error ? error.message : String(error)})`);
      return undefined;
    }
  }

  function launchModel(method: string): SessionModel {
    return {
      choice: launchChoice,
      binding: {
        provider: requireProvider(method),
        providerId: options.providerId,
        modelId: options.modelId,
        turnSettings: options.turnSettings ?? {},
      },
    };
  }

  function sessionModel(sessionId: string, method: string): SessionModel {
    return sessionModels.get(sessionId) ?? launchModel(method);
  }

  /** The `<provider>/<model>` value session `sessionId` runs on, read without building a provider. */
  function chatModelValue(sessionId: string): string {
    return sessionModels.get(sessionId)?.choice.value ?? launchChoice.value;
  }

  /**
   * Every model a session can switch to (flow 288, AC5; bounded in T14).
   *
   * The source probes the network, so it is started as soon as there is a
   * provider and a SUCCESSFUL answer is kept for the connection. What a
   * session waits for it is bounded by `modelListTimeoutMs`: a list that has
   * not arrived by then is not waited for — that session is offered the launch
   * model only, stderr says so, and the next session asks again (the same
   * in-flight request, or a fresh one if it failed). A slow or hung source can
   * therefore never hold `session/new` beyond the bound, and one bad moment is
   * not cached for the process lifetime. The launch model is always a choice.
   */
  const withLaunch = (listed: readonly AcpModelChoice[]): readonly AcpModelChoice[] =>
    listed.some((choice) => choice.value === launchChoice.value) ? listed : [launchChoice, ...listed];
  const modelListTimeoutMs = options.modelListTimeoutMs ?? DEFAULT_MODEL_LIST_TIMEOUT_MS;
  let listedChoices: readonly AcpModelChoice[] | undefined;
  let listing: Promise<readonly AcpModelChoice[]> | undefined;
  /** Bumped when the providers change: a listing started before it is stale and must not become the cached list. */
  let listingGeneration = 0;
  const startListing = (source: AcpModelSource): Promise<readonly AcpModelChoice[]> => {
    const generation = listingGeneration;
    return (listing ??= source.choices().then(
      (listed) => {
        const choices = withLaunch(listed);
        if (generation === listingGeneration) listedChoices = choices;
        return choices;
      },
      (error: unknown) => {
        if (generation === listingGeneration) listing = undefined;
        throw error;
      },
    ));
  };
  /**
   * Sessions currently holding a configOptions built from the launch-only
   * list because THEIR wait timed out (flow 288, T15). Drained by
   * `armLateModelListNotify` once the specific listing they timed out on
   * settles — successfully or not — and by `modelChoices` itself the moment a
   * session's own next call sees the real list directly (nothing left to
   * notify it about).
   */
  const pendingLateModelList = new Set<string>();
  /**
   * `sessionId` timed out waiting on `listPromise` (the SAME in-flight
   * listing `modelChoices` raced against). If `listPromise` later resolves
   * with a usable list, that session is told once, with a `session/update`
   * carrying the complete `configOptions` — the one thing partial-list
   * sessions are never otherwise told (flow 288 review gap). Nothing is sent
   * when it fails (the next session simply asks again, as today), when the
   * connection has closed or shutdown began by the time it settles, or when
   * this session already got the full list some other way in the meantime
   * (`pendingLateModelList.delete` below returns `false` and this is a
   * no-op) — so a session is notified at most once per timeout.
   */
  function armLateModelListNotify(listPromise: Promise<readonly AcpModelChoice[]>, sessionId: string, method: string): void {
    pendingLateModelList.add(sessionId);
    listPromise.then(
      () => {
        if (!pendingLateModelList.delete(sessionId)) return;
        if (stopping || registry.get(sessionId) === undefined) return;
        void configOptionsFor(sessionId, method).then((configOptions) => {
          sendUpdate(sessionId, { sessionUpdate: "config_option_update", configOptions });
        });
      },
      () => {
        // The late list failed too: send nothing, same as today.
        pendingLateModelList.delete(sessionId);
      },
    );
  }
  async function modelChoices(sessionId: string, method: string): Promise<readonly AcpModelChoice[]> {
    if (listedChoices !== undefined) {
      pendingLateModelList.delete(sessionId);
      return listedChoices;
    }
    const source = options.models;
    if (source === undefined) return [launchChoice];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), modelListTimeoutMs);
    });
    try {
      const listPromise = startListing(source);
      const outcome = await Promise.race([listPromise.catch((error: unknown) => ({ error })), timedOut]);
      if (outcome === "timeout") {
        options.logError(
          `acp: the model list did not arrive within ${modelListTimeoutMs}ms; this session is offered only the launch ` +
            `model (${launchChoice.value}), and the next session asks again`,
        );
        armLateModelListNotify(listPromise, sessionId, method);
        return [launchChoice];
      }
      if ("error" in outcome) {
        const error = outcome.error;
        options.logError(
          `acp: listing models failed (${error instanceof Error ? error.message : String(error)}); ` +
            "only the launch model is offered, and the next session asks again",
        );
        pendingLateModelList.delete(sessionId);
        return [launchChoice];
      }
      pendingLateModelList.delete(sessionId);
      return outcome;
    } finally {
      clearTimeout(timer);
    }
  }
  if (options.provider !== undefined && options.models !== undefined) {
    void startListing(options.models).catch(() => {
      // Reported when a session asks for the list.
    });
  }

  /**
   * Shell profile, after `_keryx/providers/*` connected or disconnected a provider (specification
   * §3.9.3): the model list is read again from the source (`keryx shell`'s picker detection over
   * the credentials now saved) and every held session is sent a `config_option_update`, so its
   * model option reflects the providers. A session's own model is never switched. Not awaited by
   * the request: the live model lists can take seconds. A failed listing keeps the list the
   * sessions already have and says so on stderr.
   */
  function refreshModelChoicesAfterProviderChange(): void {
    const source = options.models;
    if (source === undefined || stopping) return;
    routingCatalogue?.invalidate();
    listingGeneration += 1;
    listedChoices = undefined;
    listing = undefined;
    pendingLateModelList.clear();
    const generation = listingGeneration;
    const method = KERYX_ACP_EXTENSION_METHODS.providersList;
    track(
      startListing(source).then(
        async () => {
          if (stopping || generation !== listingGeneration) return;
          for (const sessionId of registry.ids()) {
            const configOptions = await configOptionsFor(sessionId, method);
            if (stopping || generation !== listingGeneration || registry.get(sessionId) === undefined) continue;
            sendUpdate(sessionId, { sessionUpdate: "config_option_update", configOptions });
          }
        },
        (error: unknown) => {
          options.logError(
            `acp: listing models after a provider change failed (${error instanceof Error ? error.message : String(error)}); ` +
              "sessions keep the list they have",
          );
        },
      ),
    );
  }

  /** The model choices each session was last sent, so a change of its reasoning level can resend them without a new listing. */
  const sentModelChoices = new Map<string, readonly AcpModelChoice[]>();
  async function configOptionsFor(sessionId: string, method: string): Promise<AcpSessionConfigOption[]> {
    const choices = await modelChoices(sessionId, method);
    sentModelChoices.set(sessionId, choices);
    return configOptionsWith(sessionId, method, choices);
  }
  function configOptionsWith(sessionId: string, method: string, choices: readonly AcpModelChoice[]): AcpSessionConfigOption[] {
    const model = sessionModel(sessionId, method);
    const option = acpModelConfigOption(choices, model.choice);
    const thoughtLevel = thoughtLevelOption(sessionId, model);
    return [
      shellProfile ? { ...option, _meta: { keryx: { reasoningEffort: shownReasoning(sessionId, model).effort } } } : option,
      ...(thoughtLevel !== undefined ? [thoughtLevel] : []),
    ];
  }

  /** Build the binding for `choice`, or the reason it cannot run. */
  async function bindChoice(choice: AcpModelChoice, method: string, signal?: AbortSignal): Promise<AcpModelBinding | string> {
    if (choice.value === launchChoice.value) {
      return launchModel(method).binding;
    }
    try {
      return options.models === undefined ? "keryx acp has no model source" : await options.models.bind(choice, signal);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  /**
   * Switch `sessionId` to the model `requested` names, from its next turn on.
   * Refused — with the reason, and the session left on its current model —
   * when `requested` is not a choice or its provider cannot be built. An
   * explicit switch is also handed to `options.rememberModel` (the saved default for new sessions), unless `remember`
   * is false: a session Keryx Desktop opened for the assistant chat takes the chat's model without making it the
   * default of the operator's own new sessions.
   * `"cancelled"` when `signal` (a `/model` command's turn slot) was aborted
   * while the provider was being built: nothing is applied.
   */
  async function switchSessionModel(
    sessionId: string,
    requested: string,
    method: string,
    allowBareModelId: boolean,
    signal?: AbortSignal,
    remember = true,
  ): Promise<SessionModel | "cancelled"> {
    const choices = await modelChoices(sessionId, method);
    const choice = findAcpModelChoice(choices, requested, allowBareModelId);
    const available = choices.map((entry) => entry.value);
    if (choice === undefined) {
      refuse(
        invalidParams(
          `${method}: "${requested.length > 80 ? `${requested.slice(0, 80)}…` : requested}" is not a model this session can run; ` +
            `choose one of: ${available.join(", ")}`,
          { value: requested, available },
        ),
      );
    }
    const ticket = beginSwitch(sessionId);
    const current = sessionModel(sessionId, method);
    const built = choice.value === current.choice.value ? current.binding : await bindChoice(choice, method, signal);
    if (signal?.aborted === true) {
      return "cancelled";
    }
    if (typeof built === "string") {
      refuse(invalidParams(`${method}: cannot switch to ${choice.value}: ${built}`, { value: choice.value, reason: built }));
    }
    const next: SessionModel = { choice, binding: built };
    if (!applySwitch(sessionId, ticket, next)) {
      // Released while the provider was being built: say so rather than answer
      // success with a model the session does not run.
      refuse({
        code: JSON_RPC_ERROR_CODES.resourceNotFound,
        message: `${method}: session ${sessionId} was released while its model was being switched; load it again`,
        data: { sessionId, condition: "session-released" },
      });
    }
    if (!remember) return sessionModels.get(sessionId) ?? next;
    rememberedValue = choice.value;
    try {
      options.rememberModel?.(choice);
    } catch (error) {
      options.logError(`acp: could not save ${choice.value} as the default model (${error instanceof Error ? error.message : String(error)})`);
    }
    configuredAtRemember = readNewSessionModel()?.value;
    return sessionModels.get(sessionId) ?? next;
  }

  /**
   * A NEW session starts on the configured model (`options.newSessionModel`) when it changed since the last pick
   * on this connection, else on the remembered model when it is still available; otherwise it keeps the launch model.
   */
  async function startOnRememberedModel(sessionId: string, method: string): Promise<void> {
    if (sessionModels.has(sessionId)) return;
    const configured = readNewSessionModel();
    if (configured !== undefined && (rememberedValue === undefined || configured.value !== configuredAtRemember)) {
      // The launch model was built from the same selection at start, with its endpoint.
      if (configured.value === launchChoice.value) return;
      const ticket = beginSwitch(sessionId);
      // A configured model need not be in the listed choices (the launch model need not be either), but a listed
      // one brings the endpoint the picker found for it when the configured one names none.
      const listed = findAcpModelChoice(await modelChoices(sessionId, method), configured.value, false);
      const choice = configured.baseUrl === undefined && listed?.baseUrl !== undefined ? listed : configured;
      const built = await bindChoice(choice, method);
      if (typeof built !== "string") {
        applySwitch(sessionId, ticket, { choice, binding: built });
        return;
      }
      options.logError(`acp: the configured model ${configured.value} cannot run (${built}); the session starts on ${rememberedValue ?? launchChoice.value}`);
    }
    const value = rememberedValue;
    if (value === undefined || value === launchChoice.value || sessionModels.has(sessionId)) return;
    const ticket = beginSwitch(sessionId);
    const choice = findAcpModelChoice(await modelChoices(sessionId, method), value, false);
    if (choice === undefined) return;
    const built = await bindChoice(choice, method);
    if (typeof built === "string") {
      options.logError(`acp: remembered model ${value} cannot run (${built}); the session starts on ${launchChoice.value}`);
      return;
    }
    applySwitch(sessionId, ticket, { choice, binding: built });
  }

  /**
   * `session/load` of a session this connection holds no model binding for:
   * continue on the model it was switched to before the shell profile's idle
   * cap released it (`releasedModelChoices`), else on the model it last ran (its transcript
   * records it), when that is still a choice here, else on the launch model —
   * and say which, and why, once the reply is out. A session this connection
   * still holds keeps whatever it runs now.
   */
  async function restoreRecordedModel(state: AcpSessionState, requestId: JsonRpcId, method: string): Promise<void> {
    const sessionId = state.sessionId;
    const recorded = state.recordedModel;
    const kept = releasedModelChoices.get(sessionId);
    releasedModelChoices.delete(sessionId);
    if (sessionModels.has(sessionId)) return;
    const value = kept ?? (recorded !== undefined ? acpModelValue(recorded.providerId, recorded.modelId) : undefined);
    if (value === undefined || value === launchChoice.value) return;
    const ticket = beginSwitch(sessionId);
    const choice = findAcpModelChoice(await modelChoices(sessionId, method), value, false);
    const built = choice === undefined ? "it is not among the models keryx can run here" : await bindChoice(choice, method);
    if (choice !== undefined && typeof built !== "string") {
      applySwitch(sessionId, ticket, { choice, binding: built });
      return;
    }
    const reason = typeof built === "string" ? built : "it could not be restored";
    onReplied(requestId, () => {
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: textBlock(
          `keryx: this session ${kept !== undefined ? "was on" : "last ran"} ${value}, but ${reason}; it continues on ${launchChoice.value}.\n`,
        ),
        _meta: SYSTEM_NOTE_META,
      });
    });
  }

  /**
   * Flow 550: the host's effort and tier a turn of `sessionId` hands its loop: this session's `/reasoning` (tier
   * `session`), else the shell's resolution as given. The loop places the model's own default over it
   * (`resolveTurnReasoningEffort`); {@link shownReasoning} decides from this same pair with the same rule.
   */
  function turnReasoning(sessionId: string, model: SessionModel): Pick<AgentDeps, "reasoningEffort" | "reasoningEffortSource"> {
    const override = reasoningOverrides.get(sessionId);
    if (override !== undefined) return { reasoningEffort: override, reasoningEffortSource: "session" };
    const { reasoningEffort, reasoningEffortSource } = sessionStartReasoning.get(sessionId) ?? model.binding.turnSettings;
    return {
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(reasoningEffortSource !== undefined ? { reasoningEffortSource } : {}),
    };
  }

  /**
   * The model's own default effort, from the store the session's turns read (`modelProfileDir`, see `depsWith`), through
   * the shared reader that keeps one cache owner per model (a launch-model session gets a fresh binding on every read):
   * config options are built for every session on each provider change, and that costs a stat, not a
   * `model-profiles.json` load, while the store is unchanged.
   */
  const modelProfileOf = createModelProfileReader({ dir: options.shellConfigDir });
  function modelProfile(model: SessionModel): ModelCapabilityProfile | undefined {
    return modelProfileOf(model.binding.providerId, model.binding.modelId);
  }
  function modelDefaultEffort(model: SessionModel): ReasoningEffortLevel | undefined {
    return modelOwnDefaultEffort(modelProfile(model));
  }

  /**
   * After a model switch: this session's `/reasoning` level, when the new model does not accept it, becomes the level
   * that model gets for it (`effectiveReasoningEffort`), so the `thought_level` option names a level the model offers.
   * Kept as it is while the model's levels are unknown or empty: there is nothing to clamp to.
   */
  function clampReasoningOverride(sessionId: string, model: SessionModel): void {
    const override = reasoningOverrides.get(sessionId);
    if (override === undefined) return;
    const profile = modelProfile(model);
    const clamped = profile === undefined ? undefined : effectiveReasoningEffort(profile, override);
    if (clamped !== undefined && clamped !== override) reasoningOverrides.set(sessionId, clamped);
  }

  /**
   * The `thought_level` option for `model`: the levels its profile accepts, `off` first, and the level the next turn
   * sends ({@link shownReasoning}) clamped to them. `undefined` when the model's levels are unknown or empty.
   */
  function thoughtLevelOption(sessionId: string, model: SessionModel): AcpSessionConfigOption | undefined {
    const profile = modelProfile(model);
    if (profile === undefined) return undefined;
    const levels = profile.reasoning.levels.value;
    const shown = shownReasoning(sessionId, model).effort;
    return acpThoughtLevelConfigOption(levels, effectiveReasoningEffort(profile, shown) ?? shown);
  }

  /**
   * `/reasoning <level>` and `session/set_config_option` of `thought_level`: this session's own level (tier `session`),
   * from its next turn, and — as the terminal's `/reasoning` — saved as keryx shell's reasoning effort when the CLI
   * gave a saver ({@link AcpServerOptions.rememberReasoningEffort}), so sessions opened later start from it. A
   * shell-profile client is also told through `session_info_update`. `true` when the level was saved.
   */
  function setReasoningOverride(sessionId: string, level: ReasoningEffortLevel): boolean {
    reasoningOverrides.set(sessionId, level);
    if (shellProfile) sendUpdate(sessionId, { sessionUpdate: "session_info_update", _meta: { keryx: { reasoningEffort: level } } });
    if (options.rememberReasoningEffort === undefined) return false;
    try {
      savedReasoning = options.rememberReasoningEffort(level);
      return true;
    } catch (error) {
      options.logError(`acp: could not save reasoning effort ${level} as the default (${error instanceof Error ? error.message : String(error)})`);
      return false;
    }
  }

  /** What `/reasoning` speaks about: the provider, model and profile store the session's turns use (see `depsWith`). */
  function reasoningReport(model: SessionModel): ReasoningCommandReport {
    const { provider, providerId, modelId } = model.binding;
    return reasoningCommandReport(reasoningCommandModelOf({ provider, providerId, modelId, modelProfileDir: options.shellConfigDir }));
  }

  /**
   * Flow 550: the level the next turn of `sessionId` sends and its tier, decided by the rule the turn's request goes by
   * (`decideTurnReasoningEffort`) over the pair the turn hands its loop ({@link turnReasoning}). `/reasoning`, `/status`
   * and the model option's `_meta` all read it, so no view names a level the turn does not send. A turn that names no
   * level sends none: `off`.
   */
  function shownReasoning(sessionId: string, model: SessionModel): { effort: ReasoningEffortLevel; source: ReasoningEffortTier } {
    const { reasoningEffort, reasoningEffortSource } = turnReasoning(sessionId, model);
    const decided = decideTurnReasoningEffort({ effort: reasoningEffort, source: reasoningEffortSource, modelDefault: modelDefaultEffort(model) });
    return decided.effort !== undefined && isReasoningEffortLevel(decided.effort)
      ? { effort: decided.effort, source: decided.tier ?? "default" }
      : { effort: "off", source: "default" };
  }

  /** Tell the client which commands keryx handles, once the reply creating/loading the session is out. */
  function announceCommands(sessionId: string, requestId: JsonRpcId): void {
    onReplied(requestId, () => {
      sendUpdate(sessionId, {
        sessionUpdate: "available_commands_update",
        // The shell profile advertises the whole served table with `_meta.keryx`; the editor list is unchanged.
        availableCommands: shellProfile ? shellAvailableCommands() : acpAvailableCommands(slashCommands),
      });
    });
  }

  /**
   * Tell the client which of this session's MCP servers are not running, and
   * why (flow 287, AC5).
   *
   * THE CHANNEL: an `agent_message_chunk` `session/update`, plus a stderr line.
   * ACP v1 has no notification for MCP server status and no field for it in
   * the `session/new`/`session/load` response (only `_meta`, which no client
   * shows a person). An agent message is the one channel every client renders
   * in the thread the operator is looking at — Zed included — so it is the
   * most visible honest answer: the operator reads "server X was not started:
   * reason" where they would otherwise wonder why its tools never appear.
   * stderr carries the same line for the client's agent log.
   */
  function reportMcpProblems(sessionId: string, problems: readonly AcpMcpServerProblem[]): void {
    for (const problem of problems) {
      options.logError(`acp: MCP server "${problem.name}" for session ${sessionId}: ${problem.reason}`);
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: textBlock(`keryx: MCP server "${problem.name}" ${problem.reason}\n`),
        _meta: SYSTEM_NOTE_META,
      });
    }
  }

  /**
   * R700-01: tell the client (and the agent log) about this session's hook
   * config notices — untrusted/changed project hooks, a load failure,
   * tighten-only warnings, gate-off banners (`harness/hooks/notices.ts`).
   * Same channel as {@link reportMcpProblems}: an `agent_message_chunk` so
   * every client renders it in the thread, plus a stderr line.
   */
  function reportHookNotices(sessionId: string, notices: readonly string[]): void {
    for (const line of notices) {
      options.logError(`acp: session ${sessionId}: ${line}`);
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: textBlock(`${line}\n`),
        _meta: SYSTEM_NOTE_META,
      });
    }
  }

  /** Drop `sessionId`'s binding; stop the set if no session uses it any more. */
  function unbindSessionMcp(sessionId: string): void {
    const previous = sessionMcp.get(sessionId);
    if (previous === undefined) return;
    sessionMcp.delete(sessionId);
    previous.sessions.delete(sessionId);
    if (previous.sessions.size === 0 && mcpSets.get(previous.key) === previous) {
      mcpSets.delete(previous.key);
      retiring.push(previous.mcp.close());
    }
  }

  /**
   * Bind `sessionId` to the running set for `parsed` (starting it if no
   * session on this connection runs that list yet), releasing whatever it was
   * bound to before, and report the set's problems to THIS session once the
   * reply to `requestId` is on the wire — a second thread is told about a
   * failed server as the first was.
   */
  function bindSessionMcp(sessionId: string, requestId: JsonRpcId, parsed: ParsedAcpMcpServers, resolvedRoot: string): void {
    // A set started after the shutdown's close sweep would never be stopped
    // (review logic-w11 LOGIC-W11R3-002); `keryxMcpWouldBind` holds the same rule.
    if (stopping) return;
    if (parsed.stdio.length === 0 && parsed.refused.length === 0) {
      unbindSessionMcp(sessionId);
      return;
    }
    const rooted: ParsedAcpMcpServers = {
      ...parsed,
      // Each server runs in the session's resolved project root.
      stdio: parsed.stdio.map((server) => ({ ...server, cwd: resolvedRoot })),
    };
    const key = acpMcpSetKey(rooted);
    let set = mcpSets.get(key);
    if (set !== undefined) {
      // Reusing a running set: redial what failed or stopped answering, so a
      // new thread still recovers a server the way it did when every thread
      // dialled its own (flow 287, T14). The report below waits for it.
      set.mcp.revive();
    } else {
      set = {
        key,
        mcp: startAcpSessionMcp(rooted, {
          ...(options.mcpEnv !== undefined ? { env: options.mcpEnv } : {}),
          ...(options.mcpConnect !== undefined ? { connect: options.mcpConnect } : {}),
        }),
        sessions: new Set(),
      };
      mcpSets.set(key, set);
    }
    // Take the new reference BEFORE releasing the old one, so rebinding a
    // session to the list it already had never stops and restarts the set.
    set.sessions.add(sessionId);
    if (sessionMcp.get(sessionId) !== set) {
      unbindSessionMcp(sessionId);
      sessionMcp.set(sessionId, set);
    }
    const bound = set;
    onReplied(requestId, () => {
      reportMcpProblems(sessionId, bound.mcp.refused);
      void bound.mcp.ready.then(() => {
        // A session rebound before its servers settled reports nothing: the
        // client has already been told about the set that replaced it.
        if (sessionMcp.get(sessionId) === bound) {
          reportMcpProblems(sessionId, bound.mcp.failed());
        }
      });
    });
  }

  /**
   * Stop every client MCP server this connection started. Idempotent; used by
   * the normal end of input, by a read loop that throws, and by `shutdown`.
   */
  let closingAll: Promise<void> | undefined;
  const closeAllMcp = (): Promise<void> =>
    (closingAll ??= (async () => {
      const running = [...mcpSets.values()].map((set) => set.mcp.close());
      mcpSets.clear();
      sessionMcp.clear();
      await Promise.allSettled([...running, ...retiring]);
    })());

  /** AC1 / spec: a request before `initialize` is refused, not served. */
  function requireInitialized(method: string): void {
    if (!initialized) {
      refuse(invalidRequest({ reason: `${method}: call initialize before any other request`, method }));
    }
  }

  let referenceFolders: readonly string[] = [];

  function handleInitialize(params: unknown): AcpInitializeResponse {
    const obj = requireObjectParams(params, ACP_AGENT_METHODS.initialize);
    const negotiation = negotiateProtocolVersion(obj["protocolVersion"]);
    if (negotiation.kind === "refuse") {
      refuse(negotiation.error);
    }
    const rawCaps = obj["clientCapabilities"];
    const capabilities =
      typeof rawCaps === "object" && rawCaps !== null && !Array.isArray(rawCaps)
        ? (rawCaps as AcpClientCapabilities)
        : undefined;
    const meta = capabilities?._meta?.keryx as { referenceFolders?: unknown } | undefined;
    const requested = shellProfile ? meta?.referenceFolders : undefined;
    if (requested !== undefined) {
      if (initialized) refuse(invalidParams("initialize: reference folders cannot be changed on a live connection"));
      try {
        referenceFolders = resolveReferenceFolders(requested);
      } catch (cause) {
        refuse(invalidParams(cause instanceof Error ? cause.message : String(cause)));
      }
    }
    initialized = true;
    clientCapabilities = capabilities;
    // The service states its app here too, so a restarted chat process knows it before it loads the session.
    attachedProjectClient = capabilities;
    if ((capabilities?._meta?.keryx as { assistantIncoming?: unknown } | undefined)?.assistantIncoming === true) {
      chatBridge?.listen((message, attempt) => {
        let requestId: string | undefined;
        const pending = clientRequests.request(KERYX_ACP_EXTENSION_METHODS.assistantIncoming, message, (id) => {
          requestId = id;
        });
        // Withdrawn when the app did not answer in time; its late answer, if any, still reaches the bridge.
        const withdraw = (): void => {
          if (requestId !== undefined) clientRequests.withdraw(requestId, "the app did not take the message in time", attempt.late);
        };
        if (attempt.signal.aborted) withdraw();
        else attempt.signal.addEventListener("abort", withdraw, { once: true });
        return pending.finally(() => attempt.signal.removeEventListener("abort", withdraw));
      });
    }
    return {
      protocolVersion: negotiation.version,
      agentCapabilities: KERYX_AGENT_CAPABILITIES,
      authMethods: KERYX_AUTH_METHODS,
      agentInfo: options.agentInfo ?? DEFAULT_AGENT_INFO,
      // Shell profile only: the editor profile's answer stays byte-for-byte
      // what it was (AC2). `_keryx/info` answers the same in either profile.
      // `liveSessions: true` tells a client that opening a session releases none.
      ...(shellProfile ? { _meta: { keryx: { ...keryxAcpProfileMeta(profile, clientPreparesReview(clientCapabilities), clientManagesChildren(clientCapabilities)), ...(requested !== undefined ? { referenceFolders: true } : {}), ...(telegramControlEnabled() ? { extensions: [...keryxAcpProfileMeta(profile, clientPreparesReview(clientCapabilities), clientManagesChildren(clientCapabilities)).extensions, ACP_TELEGRAM_SESSION_METHOD] } : {}) } } } : {}),
    };
  }

  /**
   * `_keryx/requests` (any profile, registry on; slice 5): the registry state of this connection's requests named by
   * client request id on one session, so a view that was not attached when they settled can drop their cards.
   */
  function handleRequestStates(params: unknown): AcpRequestsResult {
    const method = KERYX_REQUESTS_METHOD;
    requireInitialized(method);
    const obj = typeof params === "object" && params !== null && !Array.isArray(params) ? (params as Record<string, unknown>) : undefined;
    const sessionId = obj?.["sessionId"];
    const ids = obj?.["requestIds"];
    if (typeof sessionId !== "string" || sessionId.length === 0) refuse(invalidParams(`${method}: sessionId must be a non-empty string`));
    if (!Array.isArray(ids) || ids.length > REQUEST_QUERY_MAX_IDS || ids.some((id) => typeof id !== "string" || id.length === 0 || id.length > 200)) {
      refuse(invalidParams(`${method}: requestIds must be at most ${REQUEST_QUERY_MAX_IDS} non-empty strings`));
    }
    return { requests: [...requestBridge.states(sessionId, ids as string[]), ...(doneCards?.states(sessionId, ids as string[]) ?? []), ...(limitCards?.states(sessionId, ids as string[]) ?? [])] };
  }

  /** `_keryx/info` (any profile): what a client checks before it relies on a keryx extension. */
  function handleKeryxInfo(): ReturnType<typeof keryxAcpInfo> {
    const info = keryxAcpInfo((options.agentInfo ?? DEFAULT_AGENT_INFO).version, profile, clientPreparesReview(clientCapabilities), clientManagesChildren(clientCapabilities));
    return telegramControlEnabled() ? { ...info, extensions: [...info.extensions, ACP_TELEGRAM_SESSION_METHOD] } : info;
  }

  /** `session/set_mode` — registered in the shell profile only; the editor profile still refuses it. */
  function handleSetMode(params: unknown, requestId: JsonRpcId): Record<string, never> {
    const method = ACP_AGENT_METHODS.sessionSetMode;
    requireInitialized(method);
    refuseIfStopping(method);
    const obj = requireObjectParams(params, method);
    const sessionId = requireStringField(obj, "sessionId", method);
    const modeId = requireStringField(obj, "modeId", method);
    refuseIfOpening(method, sessionId);
    if (registry.get(sessionId) === undefined) {
      refuse({
        code: JSON_RPC_ERROR_CODES.resourceNotFound,
        message: `Unknown ACP session: ${sessionId}`,
        data: { sessionId },
      });
    }
    if (!isPermissionMode(modeId)) {
      refuse(invalidParams(`${method}: unknown mode "${modeId}"; choose one of: ask, trust, auto`, { modeId }));
    }
    // Applied now — the next gated call reads it — and announced once the reply is out.
    chooseMode(sessionId, modeId);
    touch(sessionId);
    onReplied(requestId, () => {
      sendUpdate(sessionId, { sessionUpdate: "current_mode_update", currentModeId: modeId });
    });
    return {};
  }

  async function handleSessionNew(params: unknown, requestId: JsonRpcId): Promise<AcpNewSessionResponse> {
    requireInitialized(ACP_AGENT_METHODS.sessionNew);
    refuseIfStopping(ACP_AGENT_METHODS.sessionNew);
    requireProvider(ACP_AGENT_METHODS.sessionNew);
    const obj = requireObjectParams(params, ACP_AGENT_METHODS.sessionNew);
    const cwd = requireStringField(obj, "cwd", ACP_AGENT_METHODS.sessionNew);
    // Validated BEFORE the session exists, so a malformed list creates nothing.
    // Well-formed entries keryx will not start are refused per entry and
    // reported, not refused for the whole call (see `parseAcpMcpServers`).
    const parsed = parseAcpMcpServers(ACP_AGENT_METHODS.sessionNew, obj["mcpServers"]);
    const state = registry.create(cwd, clientCapabilities);
    const sessionId = state.sessionId;
    const method = ACP_AGENT_METHODS.sessionNew;
    beginHold(sessionId);
    touch(sessionId);
    if (shellProfile) opening.add(sessionId);
    // Shell profile: held beside every other session (live sessions); nothing
    // else is released. Each step after an await refuses once a shutdown began,
    // so nothing is bound for a session the connection's end already released
    // (review logic-w11 LOGIC-W11R3-002).
    return withSessionWork(sessionId, async () => {
      try {
        // Flow 306 (W6, T15): this session's own hook runtime, built now and
        // fired with `SessionStart` — before the response is even returned, so a
        // `session/prompt` racing in right after `session/new` answers always
        // finds `shellHooksBySession` already populated. Its notices go out
        // after the reply.
        await ensureShellHooksAndFireStart(sessionId, state.resolvedRoot, requestId);
        refuseIfStopping(method);
        // Started in the background — the session's first prompt waits for the
        // dials to settle. A client that sends the same list with every session
        // keeps one set.
        bindSessionMcp(sessionId, requestId, parsed, state.resolvedRoot);
        announceCommands(sessionId, requestId);
        const mode = shellProfile ? bindShellSession(state, requestId, false) : undefined;
        await startOnRememberedModel(sessionId, method);
        refuseIfStopping(method);
        // The model list, which the connection started resolving at launch (flow 288, AC5).
        const configOptions = await configOptionsFor(sessionId, method);
        refuseIfStopping(method);
        enforceIdleCap();
        return {
          sessionId,
          ...(mode !== undefined ? { modes: acpModeState(modeOf(sessionId)) } : {}),
          configOptions,
        };
      } catch (error) {
        abandonOpen(sessionId);
        throw error;
      } finally {
        opening.delete(sessionId);
        // A follow-up that arrived while the session was opening starts once this answer is out, not a retry later.
        followUpAfterOpen(sessionId);
      }
    });
  }

  /**
   * The tools one turn of `sessionId` is offered (`roster.ts`). `read_file`
   * goes through the client's `fs/read_text_file` when — and only when — this
   * session's client advertised `fs.readTextFile` (T11, AC6). The shell
   * profile's roster is built once per session and reused (`shellRosters`).
   */
  function sessionTools(sessionId: string, state: AcpSessionState): InteractiveTool[] {
    if (shellProfile) {
      const root = state.resolvedRoot;
      const keryxMcp = keryxMcpFor(root);
      const cached = cachedShellRoster(sessionId, state);
      if (cached !== undefined) return cached;
      const clientMcp = sessionMcp.get(sessionId);
      const merged = mergeAcpMcp(keryxMcp, clientMcp?.mcp);
      // Said once per binding: the roster is rebuilt only when the binding changes.
      reportMcpProblems(sessionId, merged.shadowed);
      const tools = shellRosterTools(sessionId, state, clientFsReader(sessionId), merged.binding);
      shellRosters.set(sessionId, { root, clientCapabilities: state.clientCapabilities, clientMcp, keryxMcp, tools });
      return tools;
    }
    return buildAcpSessionTools({
      root: state.resolvedRoot,
      clientCapabilities: state.clientCapabilities,
      readViaClient: clientFsReader(sessionId),
      // Flow 287 (AC3/AC4): the client's own MCP servers for THIS session —
      // offered only when the session has any.
      clientMcpTools: sessionMcp.get(sessionId)?.mcp.tools ?? [],
      sessionId,
    });
  }

  // The catalogue this server's sessions route their subagents from, kept current (`session-catalogue.ts`): the same
  // one `keryx review tier` reads when it plans a dispatch from inside a session.
  const routingCatalogue = options.routingProviders === undefined ? undefined
    : createSessionRoutingCatalogue(options.routingProviders, {
        onError: () => options.logError("acp: could not refresh the provider catalogue for model routing"),
      });

  /** Each session's MCP trust grants (`trustedMcpTools`), never persisted; dropped with the session. */
  const mcpGrants = new Map<string, SessionMcpGrants>();

  /** Each session's `spawn_subagent` budget reset, called at the start of every turn (the shell's `deps.resetSubagentBudget`). */
  const subagentBudgetResets = new Map<string, () => void>();

  /**
   * What `spawn_subagent` needs for one session (specification §3.9.4): its live parent model, the
   * provider factory, the providers a child may route to (the connection's model list, grouped), its
   * hook runtime, and ITS OWN fleet closure — `_keryx/subagent { sessionId, event }` — never a bridge
   * shared with another session.
   */
  function spawnInputFor(sessionId: string, ownsBudget: boolean): AcpShellRosterInput["spawn"] {
    const method = KERYX_ACP_EXTENSION_METHODS.subagent;
    const parent = (): { providerId: string; modelId: string; baseUrl?: string } => {
      const { binding, choice } = sessionModel(sessionId, method);
      return { providerId: binding.providerId, modelId: binding.modelId, ...(choice.baseUrl !== undefined ? { baseUrl: choice.baseUrl } : {}) };
    };
    const hooks = shellHooksBySession.get(sessionId)?.runtime;
    const projectRoot = registry.get(sessionId)?.resolvedRoot ?? "";
    return {
      // keryx-external-child-channel §5.1: `runtime.managed: true` goes to the session's channel, which refuses it
      // by name for a client without `managedChildren` (§7.1). No terminal capability is needed.
      startManagedChild: async (request) => {
        const state = registry.get(sessionId);
        if (state === undefined) return { status: "Error", isError: true, output: `Unknown ACP session: ${sessionId}` };
        const started = await childChannelFor(sessionId, state).start({ ...request, workOrigin: request.workOrigin ?? "unknown" });
        return started.ok
          ? { status: "Completed", isError: false, output: started.output }
          : { status: "Denied", isError: true, output: refusalText(started) };
      },
      // D-11, before the approval: in `ask` the start is refused without asking the operator to approve it first.
      // A turn that must ask before every action is also refused an agent that cannot ask.
      managedStartRefusal: ({ runtime, workOrigin }) => {
        const state = registry.get(sessionId);
        return state === undefined ? undefined : childChannelFor(sessionId, state).startRefusal(runtime, workOrigin ?? "unknown")?.message;
      },
      managedBriefRefusal: briefRefusal,
      externalStartRefusal: externalRunOriginRefusal,
      getParentModel: parent,
      getSessionReview: () => sessionReviewOf(sessionId),
      providerFactory: (providerId, modelId, baseUrl) => {
        if (options.makeProvider !== undefined) return options.makeProvider(providerId, modelId, baseUrl);
        const { binding } = sessionModel(sessionId, method);
        if (providerId === binding.providerId && modelId === binding.modelId) return binding.provider;
        throw new Error(`keryx acp has no provider factory for ${providerId}/${modelId}; a subagent runs on its parent's model here`);
      },
      ...(routingCatalogue ? { refreshRoutingProviders: routingCatalogue.refresh } : {}),
      getDetectedProviders: (lookup) => {
        // Expiry triggers refresh for new routes. Active routes still respect
        // newer probe results and explicit credential invalidation.
        const verified = routingCatalogue?.rows(parent().providerId, lookup);
        if (verified !== undefined) return verified;
        const byProvider = new Map<string, string[]>();
        for (const choice of listedChoices ?? []) byProvider.set(choice.providerId, [...(byProvider.get(choice.providerId) ?? []), choice.modelId]);
        const fallback = withSessionProvider(
          parent().providerId,
          [...byProvider].map(([name, models]) => ({ name, models })),
        );
        // Picker rows can describe models without verifying their availability.
        return options.routingProviders ? fallback.map(row => ({ ...row, offline: true })) : fallback;
      },
      onFleetEvent: (event) => {
        if (!stopping) writeMessage(notificationMessage(KERYX_ACP_EXTENSION_METHODS.subagent, { sessionId, event }));
      },
      onChildCall: (call) => spend.subagent(spendSession(sessionId, projectRoot), call),
      // Only the roster the session keeps owns the turn's budget; the throwaway `/status` builds none.
      onLedgerReady: (controls) => {
        if (ownsBudget) subagentBudgetResets.set(sessionId, controls.resetBudget);
      },
      ...(hooks !== undefined ? { hooks } : {}),
    };
  }

  /** Builds the shell-profile roster for one session with the given MCP binding. */
  function shellRosterTools(
    sessionId: string,
    state: AcpSessionState,
    readViaClient: AcpFsReader,
    mcp: McpToolBinding | undefined,
    ownsBudget = true,
  ): InteractiveTool[] {
    const root = state.resolvedRoot;
    const tools = buildShellRoster({
      root,
      clientCapabilities: state.clientCapabilities,
      readViaClient,
      searchController: searchControllerFor(),
      jobRegistry: jobsFor(sessionId, root),
      spawn: spawnInputFor(sessionId, ownsBudget),
      // A model-chosen external run needs the client's terminal (the desktop); without one it stays native-only.
      // The same capability promotes interactive nested `keryx shell` from shell_exec into a terminal child.
      ...(clientRunsTerminal(state.clientCapabilities)
        ? {
            runExternal: (request) => externalRunsFor(sessionId, state).startForModel(request),
            promoteInteractiveKeryxShell: (launch) => {
              if (!stopping) {
                writeMessage(notificationMessage(KERYX_ACP_EXTENSION_METHODS.delegateTerminal, { sessionId, ...launch }));
              }
            },
            permissionMode: (ctx) => (beganOutside(ctx?.workOrigin?.current() ?? "unknown") ? "ask" : modeOf(sessionId)),
          }
        : {}),
      // Read through the registry, not captured: `persistHistory` replaces the handle.
      getSessionDir: () => registry.get(sessionId)?.handle.dir,
      sessionId,
      ...(assistantWorkspace !== undefined ? { assistant: assistantToolsFor(sessionId, state) } : {}),
      referenceFolders,
      metaprojectPort: metaprojectFor(root),
      ...(clientAnswersAskUser(state.clientCapabilities) ? { askUser: askUserFor(sessionId) } : {}),
      ...(clientPreparesReview(state.clientCapabilities) ? {
        requestReviewDraft: reviewDraftFor(sessionId),
        sessionReviews: sessionReviewsTool(() => readVisibleSessionReviews(root, sessionId, true)),
      } : {}),
      ...(clientShowsOperatorCards(state.clientCapabilities) ? { operatorCards: true } : {}),
      ...(clientShowsOperatorCards(state.clientCapabilities) || clientOpensScheduleEditor(state.clientCapabilities)
        ? {
            scheduleDefaults: () => {
              const { binding } = sessionModel(sessionId, ACP_AGENT_METHODS.sessionPrompt);
              return { provider: binding.providerId, model: binding.modelId };
            },
            ...(clientOpensScheduleEditor(state.clientCapabilities)
              ? { openScheduleEditor: (draft) => askClientToPrepare(sessionId, PREPARE_SCHEDULE_METHOD, draft) }
              : {}),
          }
        : {}),
      ...(mcp !== undefined ? { mcp } : {}),
    });
    // keryx-external-child-channel §5: the child tools, for a client that shows children (§7.1).
    if (clientManagesChildren(state.clientCapabilities)) {
      tools.push(...childChannelTools(() => childChannelFor(sessionId, state), () => loadExternalAgentsConfig(options.shellConfigDir).defaultTimeoutMs));
    }
    // AV-4.4, last, so nothing added above escapes it: what the assistant chat's tools read back is somebody else's text
    // unless `assistant-outside-text.ts` says not.
    if (assistantWorkspace === undefined) return tools;
    const limit: ToolLimit = {
      deps: limitDeps,
      allowed: () => activeTurns.get(sessionId)?.overLimit === true,
      ...(errandLimit === undefined ? {} : { errand: (tool: string, input: Record<string, unknown>) => errandLimit.call(workCallOf(sessionId, tool, input)) }),
      // The done card whose Continue asked for the send says it was not continued.
      sendRefused: () => {
        const target = continueTargetOf(activeTurns.get(sessionId)?.task);
        if (target !== undefined) doneCards?.continueSent(sessionId, target.cardId, { why: "not-taken" });
      },
    };
    return tools.map((tool) => markOutsideText(withSpendLimit(tool, limit)));
  }

  /**
   * The tool names `/status` reports, without starting keryx's MCP runtime
   * (performance review F-002): the cached roster when there is one; otherwise
   * the roster built with an empty MCP binding wherever the real one would
   * bind — `keryxMcpWouldBind` and `acpMcpBinds` are the rules the turn's own
   * build follows, and the factory decides which names a binding adds.
   */
  function statusToolNames(sessionId: string, state: AcpSessionState): string[] {
    if (!shellProfile) return sessionTools(sessionId, state).map((tool) => tool.definition.name);
    const cached = cachedShellRoster(sessionId, state);
    if (cached !== undefined) return cached.map((tool) => tool.definition.name);
    const binds = acpMcpBinds(keryxMcpWouldBind(state.resolvedRoot), sessionMcp.get(sessionId)?.mcp);
    const namesOnly: McpToolBinding | undefined = binds ? { catalog: () => mergeCatalogs([]), servers: () => [] } : undefined;
    return shellRosterTools(sessionId, state, clientFsReader(sessionId), namesOnly, false).map((tool) => tool.definition.name);
  }

  /** `fs/read_text_file` to the client for one session; `undefined` for any non-answer. */
  function clientFsReader(sessionId: string): AcpFsReader {
    return async (path, line) => {
      const params: AcpReadTextFileRequest = {
        sessionId,
        path,
        ...(line !== undefined ? { line } : {}),
      };
      const outcome = await clientRequests.request(ACP_CLIENT_METHODS.fsReadTextFile, params);
      if (outcome.kind !== "result") {
        return undefined;
      }
      const result = outcome.result;
      if (typeof result !== "object" || result === null) {
        return undefined;
      }
      const content = (result as Partial<AcpReadTextFileResponse>).content;
      return typeof content === "string" ? content : undefined;
    };
  }

  /**
   * Run one advertised slash command (flow 288, AC4) and return the text keryx
   * answers with. An unlisted command is answered with the list — it is not
   * passed to the model as if it were a question.
   */
  async function runSlashCommand(
    sessionId: string,
    state: AcpSessionState,
    name: string,
    args: string,
    signal: AbortSignal,
  ): Promise<string> {
    const method = ACP_AGENT_METHODS.sessionPrompt;
    switch (name) {
      case "help":
        return `Commands keryx handles in this editor:\n${acpCommandHelpText(slashCommands)}`;
      case "mode": {
        if (!shellProfile) {
          return unknownAcpCommandText(name, slashCommands);
        }
        if (args.length === 0) {
          return `Permission mode: ${modeOf(sessionId)}. Set with /mode <ask|trust|auto>.`;
        }
        if (!isPermissionMode(args)) {
          return `Unknown permission mode "${args}"; choose one of: ask, trust, auto.`;
        }
        setSessionMode(sessionId, args);
        return `Permission mode: ${args}, from the next tool call.`;
      }
      case "model": {
        const current = sessionModel(sessionId, method);
        if (args.length === 0) {
          const choices = await modelChoices(sessionId, method);
          const lines = choices.map(
            (choice) => `  ${choice.value === current.choice.value ? "*" : " "} ${choice.value}`,
          );
          return `Model: ${current.choice.value}\nThis session can run:\n${lines.join("\n")}\nSwitch with /model <model>; it applies from the next turn.`;
        }
        let switched: SessionModel | "cancelled";
        try {
          switched = await switchSessionModel(sessionId, args, "/model", true, signal);
        } catch (error) {
          if (error instanceof AcpError) {
            return error.message;
          }
          throw error;
        }
        if (switched === "cancelled") {
          return "";
        }
        sendUpdate(sessionId, {
          sessionUpdate: "config_option_update",
          configOptions: await configOptionsFor(sessionId, method),
        });
        return `Model: ${switched.choice.value}, from the next turn.`;
      }
      case "reasoning": {
        const model = sessionModel(sessionId, method);
        // Flow 550: the provider, model and profile store the session's turns use (see `depsWith`).
        const report = reasoningReport(model);
        if (args.length === 0) {
          const { effort, source: tier } = shownReasoning(sessionId, model);
          const source =
            tier === "session"
              ? "set for this session"
              : tier === "model"
                ? "this model's own default"
                : "keryx shell's saved setting or KERYX_REASONING_EFFORT";
          const support = report.supportLine(effort);
          return `Reasoning effort: ${effort} (${source}). ${support !== undefined ? `${support}. ` : ""}Set with /reasoning <${REASONING_EFFORT_LEVELS.join("|")}>.`;
        }
        if (!isReasoningEffortLevel(args)) {
          return `Unknown reasoning effort "${args}"; choose one of: ${REASONING_EFFORT_LEVELS.join(", ")}.`;
        }
        const saved = setReasoningOverride(sessionId, args);
        // The `thought_level` option's current value moved. Resent with the model choices this session already has: a
        // level change starts no model listing, and a model with no option has nothing to update.
        if (thoughtLevelOption(sessionId, model) !== undefined) {
          const sent = sentModelChoices.get(sessionId);
          const configOptions = sent !== undefined ? configOptionsWith(sessionId, method, sent) : await configOptionsFor(sessionId, method);
          sendUpdate(sessionId, { sessionUpdate: "config_option_update", configOptions });
        }
        const support = report.setLines(args, { saved });
        const scope = saved ? "saved for new sessions" : "this session only";
        return `Reasoning effort: ${args}, from the next turn (${scope}).${support.length > 0 ? ` ${support.join(". ")}.` : ""}`;
      }
      case "status": {
        const model = sessionModel(sessionId, method);
        const tools = statusToolNames(sessionId, state);
        const mcp = sessionMcp.get(sessionId)?.mcp;
        const problems = mcp === undefined ? [] : [...mcp.refused, ...mcp.failed()];
        const reasoning = shownReasoning(sessionId, model);
        return [
          `Session: ${sessionId}`,
          `Project: ${state.resolvedRoot}`,
          `Model: ${model.choice.value}`,
          `Reasoning effort: ${reasoning.effort}${reasoning.source === "model" ? " (this model's own default)" : ""}`,
          ...(shellProfile ? [`Permission mode: ${modeOf(sessionId)}`] : []),
          `Tools (${tools.length}): ${tools.join(", ")}`,
          `Client MCP servers: ${
            mcp === undefined
              ? "none"
              : problems.length === 0
                ? "running"
                : `not running: ${problems.map((problem) => `${problem.name} (${problem.reason})`).join("; ")}`
          }`,
        ].join("\n");
      }
      default:
        return unknownAcpCommandText(name, slashCommands);
    }
  }

  /** `/rewind`'s per-session recorder and state machine, built on first use over the session's live registry entry. */
  function rewindFor(sessionId: string): AcpSessionRewind {
    const held = sessionRewinds.get(sessionId);
    if (held !== undefined) return held;
    const state = registry.get(sessionId);
    if (state === undefined) {
      refuse({ code: JSON_RPC_ERROR_CODES.resourceNotFound, message: `Unknown ACP session: ${sessionId}`, data: { sessionId } });
    }
    const created = createAcpSessionRewind({
      root: state.resolvedRoot,
      session: commandSession(sessionId),
      sessionDir: () => registry.get(sessionId)?.handle.dir,
      onError: (message) => options.logError(`acp: rewind: ${message}`),
    });
    sessionRewinds.set(sessionId, created);
    return created;
  }

  /**
   * A terminal `/delegate` run finished a turn (D-14, §3.9.5a): tell the client (`_keryx/delegate_result`,
   * the "returned" card) and put the answer in the parent's history as a labelled, untrusted user-role
   * note. No turn starts: the operator decides what the parent does with it. A note that arrives while
   * the session's turn runs waits for the turn to end, so it never lands between a tool call and its result.
   */
  function handOffDelegateResult(sessionId: string, result: DelegateTurnResult): void {
    if (stopping) return;
    writeMessage(notificationMessage(KERYX_ACP_EXTENSION_METHODS.delegateResult, { sessionId, ...result, text: capResultText(result.text) }));
    // The same letter-first nonce as a terminal note: the stored history is redacted whole, and an all-digit nonce
    // reads as a phone number there, so `parseDelegateNote` could no longer read the note back.
    const note = delegateResultNote({ ...result, nonce: terminalResultNonce(randomBytes(6)) });
    if (activeTurns.has(sessionId)) {
      pendingDelegateNotes.set(sessionId, [...(pendingDelegateNotes.get(sessionId) ?? []), note]);
      return;
    }
    appendDelegateNotes(sessionId, [note]);
  }

  /**
   * A session nobody has named yet (no operator message: it was opened only to run `/delegate`)
   * takes its title from the delegated task, "Claude Code: fix the login test", so the sidebar
   * does not show "Untitled session". A titled session keeps its title.
   */
  /** The full request a title was shortened from, for a `session_info_update` (shell profile only). */
  function requestMeta(request: string | undefined): { _meta?: { keryx: { request: string } } } {
    return shellProfile && request !== undefined ? { _meta: { keryx: { request } } } : {};
  }

  /**
   * A session nobody has named yet is named from the operator's request as its first turn starts, so the
   * list shows what it is doing while that turn runs. `persistHistory` names it the same way at the end.
   */
  function nameSessionFromPrompt(sessionId: string, state: AcpSessionState, prompt: string): void {
    // The editor profile's wire stays as it was: it hears no title until a client lists the sessions.
    if (!shellProfile || !UNNAMED_SESSION_TITLES.has(state.handle.summary.title) || prompt.trim().length === 0) return;
    if (!registry.canPersist(sessionId)) return;
    try {
      registry.updateHandle(sessionId, renameSession(state.handle, titleFromPrompt(redactSensitiveLines(prompt)), requestFromPrompt(prompt)));
    } catch (cause) {
      options.logError(`acp: session title not saved: ${cause instanceof Error ? cause.message : String(cause)}`);
      return;
    }
    const named = registry.get(sessionId)?.handle.summary;
    if (named !== undefined && !stopping) sendUpdate(sessionId, { sessionUpdate: "session_info_update", title: named.title, updatedAt: named.updatedAt, ...requestMeta(named.request) });
  }

  function nameSessionFromDelegate(sessionId: string, run: { label: string; task: string }): void {
    const state = registry.get(sessionId);
    if (state === undefined || !UNNAMED_SESSION_TITLES.has(state.handle.summary.title)) return;
    if (!registry.canPersist(sessionId)) return;
    try {
      registry.updateHandle(sessionId, renameSession(state.handle, titleFromPrompt(`${run.label}: ${run.task}`)));
    } catch (cause) {
      options.logError(`acp: session title not saved: ${cause instanceof Error ? cause.message : String(cause)}`);
      return;
    }
    const named = registry.get(sessionId)?.handle.summary;
    if (named !== undefined && !stopping) sendUpdate(sessionId, { sessionUpdate: "session_info_update", title: named.title, updatedAt: named.updatedAt });
  }

  function appendDelegateNotes(sessionId: string, notes: readonly string[]): void {
    appendInjectedNotes(sessionId, notes, KERYX_ACP_EXTENSION_METHODS.delegateResult, "delegate result");
  }

  /**
   * Puts harness-written notes in a session's history as user-role entries (`provenance: "harness"`,
   * `injected: true`) and persists them at once. `method` names the caller in a model-binding refusal,
   * `what` the notes in a persist failure, which is logged: the notes stay in the live history.
   */
  function appendInjectedNotes(sessionId: string, notes: readonly string[], method: string, what: string): void {
    const state = registry.get(sessionId);
    if (state === undefined || notes.length === 0) return;
    // Stamped on arrival: a message without `ts` is given the time of whichever write persists it, and again
    // on every later write, so a note would drift to the time of a later prompt.
    const arrivedAt = new Date().toISOString();
    for (const note of notes) state.history.push({ role: "user", content: note, provenance: "harness", injected: true, ts: arrivedAt });
    syncAcpArchive(state.archive, state.history);
    if (!registry.canPersist(sessionId)) return;
    try {
      const { providerId, modelId } = sessionModel(sessionId, method).binding;
      registry.updateHandle(sessionId, persistHistory(state.handle, state.history, { provider: providerId, model: modelId, archive: state.archive.messages }));
    } catch (cause) {
      options.logError(`acp: ${what} not persisted: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  /**
   * `session/prompt`'s `_meta.keryx.terminalResults` (shell profile, flow 523): the results of commands
   * the operator ran from the client's Run button, validated. `undefined` when the prompt carries none.
   * Refused as invalid params when malformed, or when combined with an issue launch or a question
   * resume (a terminal-results prompt is neither), before anything is stored or a turn starts.
   */
  function terminalResultsOf(params: Record<string, unknown>): readonly TerminalResult[] | undefined {
    const method = ACP_AGENT_METHODS.sessionPrompt;
    const raw = terminalResultsMeta(params);
    if (raw === undefined) return undefined;
    const parsed = parseTerminalResults(raw);
    if (!parsed.ok) refuse(invalidParams(`${method}: _meta.keryx.${parsed.reason}`, { field: "_meta.keryx.terminalResults" }));
    const keryx = (params["_meta"] as { keryx?: { issueLaunchId?: unknown; resumeIssueQuestions?: unknown; resumeIssuePreparation?: unknown } } | undefined)?.keryx;
    if (keryx?.issueLaunchId !== undefined || keryx?.resumeIssueQuestions !== undefined || keryx?.resumeIssuePreparation !== undefined) {
      refuse(invalidParams(`${method}: _meta.keryx.terminalResults cannot be combined with issue preparation or recovery`, { field: "_meta.keryx.terminalResults" }));
    }
    return parsed.results;
  }

  /**
   * `results` split by whether the session already stored them (reviews R2-HL-002, R3-LG-006): by run id
   * and kind, read from the notes in its live history and its archive, which keeps the notes a compaction
   * took out of the history. A final result after a stored running snapshot is fresh.
   */
  function withoutStoredRuns(state: AcpSessionState, results: readonly TerminalResult[]): { fresh: readonly TerminalResult[]; duplicates: string[] } {
    const stored = storedTerminalRuns(state.archive.messages, state.history);
    return {
      fresh: results.filter((result) => !isStoredTerminalResult(stored, result)),
      duplicates: results.filter((result) => isStoredTerminalResult(stored, result)).map((result) => result.runId),
    };
  }

  /** One labelled untrusted note per terminal result, each with its own nonce, stored before the turn they start. */
  function appendTerminalResultNotes(sessionId: string, results: readonly TerminalResult[]): void {
    const notes = results.map((result) => terminalResultNote(result, terminalResultNonce(randomBytes(6))));
    appendInjectedNotes(sessionId, notes, ACP_AGENT_METHODS.sessionPrompt, "terminal result");
  }

  /** `_keryx/delegate_exited` (shell profile): the run's terminal process ended; its hook file is read once more and removed. */
  function handleDelegateExited(params: unknown): void {
    if (typeof params !== "object" || params === null) return;
    const { sessionId, runId } = params as Record<string, unknown>;
    if (typeof sessionId === "string" && typeof runId === "string") sessionExternalRuns.get(sessionId)?.exited(runId);
  }

  /**
   * keryx-external-child-channel: the managed children of one session. Two seams are left here for the next lanes:
   * the gate (3A) passes `permissions` in the channel's deps (wired below), and the idle wake (3C) fills `onInboxMessage`.
   */
  function childChannelFor(sessionId: string, state: AcpSessionState): ChildChannel {
    const held = sessionChildChannels.get(sessionId);
    if (held !== undefined) return held;
    const created = new ChildChannel(
      {
        sessionId,
        cwd: state.resolvedRoot,
        sessionDir: () => registry.get(sessionId)?.handle.dir,
        permissionMode: () => modeOf(sessionId),
        // As long as a question of the Telegram turn itself waits.
        approvalWaitMs: (origin) => (beganInTelegram(origin) ? permissionWaitMsOf(options.assistant) : undefined),
        clientShowsChildren: () => clientManagesChildren(state.clientCapabilities),
        emitFleet: (event) => {
          if (!stopping) writeMessage(notificationMessage(KERYX_ACP_EXTENSION_METHODS.subagent, { sessionId, event }));
        },
        onTurnSpend: (turn) => spend.external(spendSession(sessionId, state.resolvedRoot), turn),
        // Lane 3C (§6.3): an escalated envelope entered the inbox. A running turn's drains deliver it; an idle
        // session gets a wake turn of origin `child-message`, below the cap of consecutive wakes.
        onInboxMessage: (pending) => {
          childWakes.inboxMessage(sessionId, pending);
        },
        ...(options.shellConfigDir !== undefined ? { configDir: options.shellConfigDir } : {}),
        ...(options.externalGateEnv !== undefined ? { gateEnv: options.externalGateEnv } : {}),
        logError: (message) => options.logError(`acp: ${message}`),
      },
      {
        // Seam of lane 3A (§2.4): a gated child's permission requests are decided by keryx's gate; one that needs a
        // human is a `session/request_permission` naming the child, withdrawn when the child is stopped.
        permissions: createChildPermissionGate({
          sessionId,
          ownerRisk: ownerRiskFor(sessionId),
          keepsTime: (context) => beganOutside(context.origin ?? "session") || telegramBindings.currentGeneration(sessionId) !== undefined,
          ask: async (request, onSent, asked) => {
            if (!clientAnswersPermissions || stopping) return undefined;
            const outside = beganOutside(asked.context.origin ?? "session");
            // An attached topic hears of a child of the app's own work as well, as it does of the session's other requests.
            if (outside || telegramBindings.currentGeneration(sessionId) !== undefined) return askForRemoteChild(sessionId, request, asked.request, asked.context, asked.classification, !outside);
            const outcome = await requestChildPermission(sessionId, request, onSent);
            if (outcome.kind !== "result") return undefined;
            const result = outcome.result;
            return typeof result === "object" && result !== null && !Array.isArray(result) ? (result as AcpRequestPermissionResponse) : undefined;
          },
          // §7.3: the withdrawal reaches the client as `$/cancel_request`, so the dialog closes with it.
          withdraw: (requestId, reason) => {
            withdrawChildPermission(requestId, reason, "withdraw");
          },
        }),
        ...(options.childChannelDeps ?? {}),
      },
    );
    sessionChildChannels.set(sessionId, created);
    return created;
  }

  /** A channel's release at shutdown or close, waited for with the turns in flight. */
  function inflightChildRelease(channel: ChildChannel): void {
    const task = channel.release();
    inflight.add(task);
    void task.finally(() => inflight.delete(task));
  }

  /** A child-channel request of the client (§7.3): the session's channel, or a refusal for an unknown session. */
  function childRequest(params: unknown, method: string): { channel: ChildChannel; runId: string; obj: Record<string, unknown> } {
    requireInitialized(method);
    const obj = requireObjectParams(params, method);
    const sessionId = requireStringField(obj, "sessionId", method);
    const runId = requireStringField(obj, "runId", method);
    const state = registry.get(sessionId);
    if (state === undefined) {
      refuse({ code: JSON_RPC_ERROR_CODES.resourceNotFound, message: `Unknown ACP session: ${sessionId}`, data: { sessionId } });
    }
    return { channel: childChannelFor(sessionId, state), runId, obj };
  }

  /** `_keryx/child_send` (§7.3): the operator's message takes the same path as the parent's `child_send` (D-09). */
  async function handleChildSend(params: unknown): Promise<unknown> {
    const method = KERYX_ACP_EXTENSION_METHODS.childSend;
    const { channel, runId, obj } = childRequest(params, method);
    const text = requireStringField(obj, "text", method);
    const result = await channel.sendOperatorText(runId, text);
    return "refused" in result ? { refused: result.refused, message: result.message } : result;
  }

  /** `_keryx/child_stop` (§7.3): `{ state }`. */
  async function handleChildStop(params: unknown): Promise<unknown> {
    const { channel, runId } = childRequest(params, KERYX_ACP_EXTENSION_METHODS.childStop);
    const result = await channel.stop(runId, "stopped by the operator");
    return "refused" in result ? { refused: result.refused, message: result.message } : result;
  }

  /** `_keryx/child_log` (§7.3): older feed entries from `events.jsonl`. */
  async function handleChildLog(params: unknown): Promise<unknown> {
    const { channel, runId, obj } = childRequest(params, KERYX_ACP_EXTENSION_METHODS.childLog);
    const before = typeof obj["before"] === "number" && Number.isSafeInteger(obj["before"]) ? obj["before"] : undefined;
    const limit = typeof obj["limit"] === "number" && Number.isSafeInteger(obj["limit"]) && obj["limit"] > 0 ? obj["limit"] : undefined;
    const result = await channel.log(runId, before, limit);
    return "refused" in result ? { refused: result.refused, message: result.message } : result;
  }

  /** `_keryx/child_resume_command` (§7.3): answered only for a stopped child. */
  async function handleChildResumeCommand(params: unknown): Promise<unknown> {
    const { channel, runId } = childRequest(params, KERYX_ACP_EXTENSION_METHODS.childResumeCommand);
    const result = await channel.resumeCommand(runId);
    return "refused" in result ? { refused: result.refused, message: result.message } : result;
  }

  /** `/delegate`'s runs for one session: the approval is a `session/request_permission`, the events `_keryx/subagent`. */
  function externalRunsFor(sessionId: string, state: AcpSessionState): SessionExternalRuns {
    const held = sessionExternalRuns.get(sessionId);
    if (held !== undefined) return held;
    const created = createSessionExternalRuns({
      cwd: state.resolvedRoot,
      configDir: options.shellConfigDir,
      sessionId,
      terminalCapable: clientRunsTerminal(state.clientCapabilities),
      sessionDir: () => registry.get(sessionId)?.handle.dir,
      onTurnResult: (result) => handOffDelegateResult(sessionId, result),
      onRunStarted: (run) => nameSessionFromDelegate(sessionId, run),
      permissionMode: () => modeOf(sessionId),
      onRunSpend: (run) => spend.external(spendSession(sessionId, state.resolvedRoot), run),
      onHookError: (message) => options.logError(`acp: ${message}`),
      gateEnv: options.externalGateEnv,
      makeRunExternal: options.makeRunExternal,
      emitFleet: (event) => {
        if (!stopping) writeMessage(notificationMessage(KERYX_ACP_EXTENSION_METHODS.subagent, { sessionId, event }));
      },
      ask: async (request, onSent) => {
        if (!clientAnswersPermissions) return undefined;
        const outcome = await requestChildPermission(sessionId, request, onSent);
        if (outcome.kind !== "result") return undefined;
        const result = outcome.result;
        return typeof result === "object" && result !== null && !Array.isArray(result) ? (result as AcpRequestPermissionResponse) : undefined;
      },
      withdraw: (requestId, reason) => {
        withdrawChildPermission(requestId, reason, "cancel");
      },
    });
    sessionExternalRuns.set(sessionId, created);
    return created;
  }

  /** The session as a transcript command sees it. Read through the registry: `session/load` and `persistHistory` replace entries. */
  function commandSession(sessionId: string): ShellCommandHost["session"] {
    const live = (): AcpSessionState => {
      const state = registry.get(sessionId);
      if (state === undefined) {
        refuse({ code: JSON_RPC_ERROR_CODES.resourceNotFound, message: `Unknown ACP session: ${sessionId}`, data: { sessionId } });
      }
      return state;
    };
    return {
      get history() {
        return live().history;
      },
      get archive() {
        return live().archive;
      },
      handle: () => live().handle,
      setHandle: (handle) => registry.updateHandle(sessionId, handle),
      canPersist: () => registry.canPersist(sessionId),
      modelIds: () => {
        const { providerId, modelId } = sessionModel(sessionId, KERYX_ACP_EXTENSION_METHODS.command).binding;
        return { providerId, modelId };
      },
    };
  }

  /** What `_keryx/command` lends a runner: this session's state and the server's own answers (`status`, `model`, `reasoning`, `mode`). */
  function commandHost(sessionId: string, state: AcpSessionState): ShellCommandHost {
    const method = KERYX_ACP_EXTENSION_METHODS.command;
    return {
      cwd: state.resolvedRoot,
      configDir: options.shellConfigDir,
      session: commandSession(sessionId),
      sessionDir: () => registry.get(sessionId)?.handle.dir,
      permissionMode: () => modeOf(sessionId),
      reasoningOverride: () => reasoningOverrides.get(sessionId),
      reasoningModel: () => {
        const { provider, providerId, modelId } = sessionModel(sessionId, method).binding;
        return reasoningCommandModelOf({ provider, providerId, modelId, modelProfileDir: options.shellConfigDir });
      },
      readOnly: () => sessionReadOnly.get(sessionId) === true,
      setReadOnly: (on) => {
        sessionReadOnly.set(sessionId, on);
      },
      jobs: () => jobsFor(sessionId, state.resolvedRoot),
      searchController: searchControllerFor,
      rewind: () => rewindFor(sessionId).command,
      slate: () => {
        const held = sessionSlates.get(sessionId);
        if (held !== undefined) return held.ref;
        const dir = registry.get(sessionId)?.handle.dir;
        if (dir === undefined) return undefined;
        const ref: SlateSessionRef = { dir, cwd: state.resolvedRoot, opened: false };
        sessionSlates.set(sessionId, { ref });
        return ref;
      },
      goalStarted: (prompt) => {
        const held = sessionSlates.get(sessionId);
        if (held !== undefined) held.goalPrompt = prompt;
      },
      externalRuns: () => externalRunsFor(sessionId, state),
      ...(shellProfile ? { hubShare: { on: () => hubShares.on(sessionId), off: () => hubShares.off(sessionId), status: () => hubShares.status(sessionId) } } : {}),
      modelChoices: () => modelChoices(sessionId, method),
      serverCommand: async (name, args): Promise<ShellCommandOutcome> => {
        const before = { mode: modeOf(sessionId), model: sessionModel(sessionId, method).choice.value, reasoning: reasoningOverrides.get(sessionId) };
        // Not tied to `session/cancel`: this is not a turn, so there is nothing for a cancel to reach.
        const reply = await runSlashCommand(sessionId, state, name, args, new AbortController().signal);
        const effects: ShellCommandEffect[] = [];
        if (modeOf(sessionId) !== before.mode) effects.push("mode");
        if (sessionModel(sessionId, method).choice.value !== before.model) effects.push("model");
        if (reasoningOverrides.get(sessionId) !== before.reasoning) effects.push("config");
        return { text: reply.length === 0 || reply.endsWith("\n") ? reply : `${reply}\n`, ...(effects.length > 0 ? { effects } : {}) };
      },
    };
  }

  /**
   * `_keryx/command` (shell profile, specification §3.9.1): runs one command of the served
   * table. Not a turn: no prompt slot, nothing added to the model's history, and it may run
   * while a turn runs, by `busy-dispatch.ts`'s rules — a command the shell would queue or
   * refuse while busy is answered `{ text, _meta.keryx.refused }` with the shell's wording.
   * The two that rewrite the transcript (`/compact`, `/rewind`) hold the session's slot while
   * they run, so a prompt cannot interleave with the rewrite.
   */
  async function handleKeryxCommand(params: unknown): Promise<{ text: string; _meta: { keryx: { effects?: ShellCommandEffect[]; refused?: true; view?: ShellView; prompt?: string; terminal?: DelegateTerminalLaunch; confirmAction?: ShellConfirmAction } } }> {
    const method = KERYX_ACP_EXTENSION_METHODS.command;
    requireInitialized(method);
    const obj = requireObjectParams(params, method);
    const sessionId = requireStringField(obj, "sessionId", method);
    const rawName = requireStringField(obj, "name", method);
    const argsField = obj["args"];
    if (argsField !== undefined && typeof argsField !== "string") {
      refuse(invalidParams(`${method}: args must be a string`, { received: argsField }));
    }
    const name = rawName.replace(/^\//, "").toLowerCase();
    const args = (argsField ?? "").trim();
    const row = findShellCommand(name);
    if (row === undefined) {
      refuse(invalidParams(`${method}: keryx does not serve /${name}`, { name }));
    }
    if (row.surface === "client" || row.surface === "dialog") {
      refuse(invalidParams(`${method}: /${name} is handled by the desktop client, not by keryx`, { name, surface: row.surface }));
    }
    const state = registry.get(sessionId);
    if (state === undefined) {
      refuse({ code: JSON_RPC_ERROR_CODES.resourceNotFound, message: `Unknown ACP session: ${sessionId}`, data: { sessionId } });
    }
    refuseIfOpening(method, sessionId);
    const refusedResult = (reason: string) => ({ text: reason, _meta: { keryx: { refused: true as const } } });
    if (activeTurns.has(sessionId) && row.busy === "refuse") {
      return refusedResult(busyRefusalText(name));
    }
    touch(sessionId);
    const rewritesTranscript = row.name === "compact" || row.name === "rewind";
    // Counted as work on the session, so the idle cap does not release it mid-command.
    return withSessionWork(sessionId, async () => {
      const slot: AcpActiveTurn | undefined = rewritesTranscript
        ? { controller: new AbortController(), cancelled: false, permissionRequestIds: new Set() }
        : undefined;
      if (slot !== undefined) activeTurns.set(sessionId, slot);
      try {
        const outcome = await runShellTextCommand(commandHost(sessionId, state), row, args);
        // A view command with no text form for these arguments: T10b's views replace this answer.
        if (outcome === undefined) return refusedResult(viewNotServedText(name));
        if (outcome.refused === true) return refusedResult(outcome.text);
        return {
          text: outcome.text,
          _meta: { keryx: { effects: [...(outcome.effects ?? [])], ...(outcome.view !== undefined ? { view: outcome.view } : {}), ...(outcome.prompt !== undefined ? { prompt: outcome.prompt } : {}), ...(outcome.terminal !== undefined ? { terminal: outcome.terminal } : {}), ...(outcome.confirmAction !== undefined ? { confirmAction: outcome.confirmAction } : {}) } },
        };
      } finally {
        if (slot !== undefined && activeTurns.get(sessionId) === slot) activeTurns.delete(sessionId);
        touch(sessionId);
      }
    });
  }

  async function handleSideQuestion(params: unknown): Promise<{ answer: string }> {
    const method = SIDE_QUESTION_METHOD;
    requireInitialized(method);
    refuseIfStopping(method);
    const obj = requireObjectParams(params, method);
    const sessionId = requireStringField(obj, "sessionId", method);
    const question = requireStringField(obj, "question", method).trim();
    if (!question || question.length > MAX_SIDE_QUESTION_LENGTH) {
      refuse(invalidParams(`${method}: question must have 1–${MAX_SIDE_QUESTION_LENGTH} characters`));
    }
    const state = registry.get(sessionId);
    // A held session answers whether a turn runs or not: the assistant's `project_session_ask` asks an idle session
    // too (owner decision 2026-12-22). The answer never touches the session's history and never starts a turn.
    if (!state || !registry.canPersist(sessionId)) {
      refuse(invalidRequest({ reason: "Side requires a session held by this client", method, sessionId }));
    }
    const { provider, providerId, modelId } = sessionModel(sessionId, method).binding;
    const recentHistory = state.history.slice(-10);
    const phase = activeTurns.has(sessionId) ? "main turn running" : "idle: no turn is running; the last turn ended";
    const answer = await withSessionWork(sessionId, () => sideQuestions.enqueue(sessionId, (signal) =>
      answerSideQuestion({ provider, providerId, modelId, recentHistory, signal, question, requestId: idSeq(),
        snapshot: { phase }, onModelCall: (call) => spend.call(spendSession(sessionId, state.resolvedRoot), call),
      })));
    return { answer };
  }

  async function handleSessionPrompt(
    params: unknown,
    origin?: PromptOrigin,
    // §6.3: a wake turn keryx starts itself for the child inbox (`childWakes`); never set by a client's prompt.
    wake?: { readonly origin: "child-message" },
  ): Promise<AcpPromptResponse> {
    const telegram = origin?.source === "telegram" ? origin : undefined;
    const hubText = origin?.source === "hub" ? origin.text : undefined;
    const projectReply = origin?.source === "project-reply" ? origin.followUp : undefined;
    requireInitialized(ACP_AGENT_METHODS.sessionPrompt);
    const obj = requireObjectParams(params, ACP_AGENT_METHODS.sessionPrompt);
    const sessionId = requireStringField(obj, "sessionId", ACP_AGENT_METHODS.sessionPrompt);
    const promptField = obj["prompt"];
    if (!Array.isArray(promptField)) {
      refuse(invalidParams(`${ACP_AGENT_METHODS.sessionPrompt}: prompt must be an array of content blocks`, {
        received: promptField,
      }));
    }
    // Flow 523: the result of a Run in the client's terminal. Validated before anything else, so a
    // malformed one is refused with nothing stored and no turn; the editor profile does not serve it.
    const terminalResults = shellProfile ? terminalResultsOf(obj) : undefined;
    const managedReview = shellProfile ? managedReviewTarget((obj["_meta"] as { keryx?: { managedReview?: unknown } } | undefined)?.keryx?.managedReview) : undefined;
    // Flow 542 (review r1 F-024): Keryx Desktop marks a text the operator's assistant chat sent to this session. The mark
    // is stored with the message and replayed, and the text never names the session. Only this value is read from a
    // client's prompt: `telegram` is keryx's own host-verified label.
    const fromAssistant = shellProfile && origin === undefined && wake === undefined && terminalResults === undefined &&
      (obj["_meta"] as { keryx?: { source?: unknown } } | undefined)?.keryx?.source === "assistant";
    // Assistant service (ADR-0002): its only client marks the turns it starts as watched by nobody in an app, so a
    // card in one waits the permission/question wait and is then declined, as in a turn a Telegram line started. Read
    // only from a client that declared itself the service; any other client's mark is ignored.
    const serviceTurn = profile === "assistant" && origin === undefined && wake === undefined &&
      (clientCapabilities?._meta?.["keryx"] as { assistantService?: unknown } | undefined)?.assistantService === true &&
      (obj["_meta"] as { keryx?: { unwatched?: unknown } } | undefined)?.keryx?.unwatched === true;
    // The service's queue checked the daily limit for this turn, or the owner allowed it over the limit. Any other client's
    // word on that is ignored, and its turn is checked like one the queue never saw.
    const limitMark = origin === undefined && wake === undefined && servesAssistantService()
      ? turnLimitMark((obj["_meta"] as { keryx?: { limit?: unknown } } | undefined)?.keryx?.limit)
      : undefined;
    const deadline = (obj["_meta"] as { keryx?: { reviewDeadline?: unknown } } | undefined)?.keryx?.reviewDeadline;
    if (deadline !== undefined && (!shellProfile || typeof deadline !== "number" || !Number.isSafeInteger(deadline)
      || deadline <= Date.now() || deadline - Date.now() > 2_147_483_647)) {
      refuse(invalidParams("The review deadline has expired or is invalid. No turn was started."));
    }
    // The host's launch settings for this review. They travel with the turn that names the review and with no other.
    const rawReviewOptions = (obj["_meta"] as { keryx?: { reviewOptions?: unknown } } | undefined)?.keryx?.reviewOptions;
    let reviewOptions: DeskReviewOptions | undefined;
    if (rawReviewOptions !== undefined) {
      if (!managedReview) refuse(invalidParams("Review launch settings need the review they belong to. No turn was started.", { field: "_meta.keryx.reviewOptions" }));
      try { reviewOptions = reviewLaunchOptions(rawReviewOptions); }
      catch { refuse(invalidParams("The review launch settings are invalid. No turn was started.", { field: "_meta.keryx.reviewOptions" })); }
    }
    const state = registry.get(sessionId);
    if (state === undefined) {
      refuse({
        code: JSON_RPC_ERROR_CODES.resourceNotFound,
        message: `Unknown ACP session: ${sessionId}`,
        data: { sessionId },
      });
    }
    // Owner 2026-11-25 (review F-001/RR-001): only a run-tracking client sends results. `terminal: true`
    // alone is /delegate's capability, which desktops released before flow 523 send as well.
    if (terminalResults !== undefined && !clientTakesTerminalResults(state.clientCapabilities)) {
      refuse(
        invalidParams(
          `${ACP_AGENT_METHODS.sessionPrompt}: _meta.keryx.terminalResults is accepted only from a client that advertised _meta.keryx.terminalResults in its initialize client capabilities`,
          { field: "_meta.keryx.terminalResults" },
        ),
      );
    }
    // Before anything mutates `state.history` (see `refuseIfBusy`). Safe to
    // check synchronously here: every entrant (the client's `session/prompt` in
    // wire order, a Hub message, a Telegram line) calls this function, and this
    // whole prologue — including the `activeTurns.set` below — runs before the
    // first `await`, so no second turn can slip between the check and the
    // registration. Anything that must be awaited to build the turn is awaited
    // inside the turn's `try`, where the slot is held and its `finally` frees it.
    refuseIfOpening(ACP_AGENT_METHODS.sessionPrompt, sessionId);
    refuseIfBusy(ACP_AGENT_METHODS.sessionPrompt, sessionId, wake !== undefined);
    refuseIfStopping(ACP_AGENT_METHODS.sessionPrompt);
    requireProvider(ACP_AGENT_METHODS.sessionPrompt);
    touch(sessionId);
    // §6.3: an operator prompt (the client's, or a Telegram line) resets the session's count of automatic wakes.
    // A Run-results continuation is keryx's turn, not the operator's.
    if (wake === undefined && terminalResults === undefined && projectReply === undefined) childWakes.operatorPrompt(sessionId);
    // A review's turn replaces what the session held for the review before it; one sent without settings holds none,
    // so an earlier review's model pools never route a later review's reviewers.
    if (managedReview) {
      // A Continue or Resume carries no settings: it keeps the ones this session holds for the same review.
      const hosted: HostedSessionReview = hostedReviewForTurn(managedReview.reviewId, reviewOptions, sessionReviewOf(sessionId));
      sessionReviews.set(sessionId, hosted);
      if (registry.canPersist(sessionId)) writeHostedSessionReview(state.handle.dir, hosted);
    }
    // Review R2-HL-002: a result is stored at most once per run id and kind (R3-LG-006: a final result
    // after a stored running snapshot is new). The desktop re-sends results whose prompt was lost with its
    // connection, so an entry the session already stored is skipped. A prompt holding nothing else stores
    // nothing and is answered as delivered, with the duplicates named. It starts no turn, unless the
    // stored notes that end the history hold a note for one of them or more (R3-LG-005, R5-LG-002: a
    // duplicate whose note sits further up, its turn recorded, does not hide them): keryx stopped before
    // the turn those notes started was persisted, so that turn runs now, on the stored notes, and its
    // answer says so (`resumed: true`, R4-AR-002). Whenever such notes end the history, the turn that runs
    // answers them too, with new results beside them or not (R4-LG-003): `resumedNotes` counts them for
    // `/rewind` below.
    const freshResults = terminalResults === undefined ? undefined : withoutStoredRuns(state, terminalResults);
    const allStored = freshResults !== undefined && freshResults.fresh.length === 0;
    const resumedNotes = freshResults === undefined ? 0 : trailingNotesAwaitingTurn(state.history, freshResults.duplicates);
    if (allStored && resumedNotes === 0) {
      return { stopReason: "end_turn", _meta: { keryx: { terminalResults: { stored: 0, duplicates: freshResults.duplicates } } } };
    }
    const storedAnswer = allStored ? { _meta: { keryx: { terminalResults: { stored: 0, duplicates: freshResults.duplicates, resumed: true } } } } : {};
    // Read ONCE, here: this turn runs with this model to its end, whatever a
    // `session/set_config_option` arriving meanwhile does (flow 288, AC6).
    const issue = (obj["_meta"] as { keryx?: {
      issueLaunchId?: unknown; resumeIssueQuestions?: unknown; resumeIssuePreparation?: unknown;
    } } | undefined)?.keryx;
    const launchId = issue?.issueLaunchId;
    const resumePreparation = issue?.resumeIssuePreparation === true;
    if (issue?.resumeIssuePreparation !== undefined && (!resumePreparation || !shellProfile || telegram ||
      launchId !== undefined || issue.resumeIssueQuestions !== undefined || managedReview || deadline !== undefined)) {
      refuse(invalidParams("Flow preparation recovery must target the linked issue session by itself."));
    }
    if (issue?.resumeIssueQuestions === true) return resumeIssueQuestions(state);
    const model = sessionModel(sessionId, ACP_AGENT_METHODS.sessionPrompt);

    // A slash command (flow 288, AC4) is keryx's to answer; it never reaches
    // the model and adds nothing to the transcript. It holds the session's
    // turn slot while it runs, like a turn: `/model` builds a provider, and a
    // prompt slipping in beside it would race the switch. A terminal-results prompt's text is the
    // client's display text, never read: it is not a command either.
    // A Hub message is literal input, as in the terminal: a remote line never runs a command. Nor does a text the assistant
    // chat sent: `/mode auto` from it would change what this session asks about, and an older Desktop sends it as typed.
    const command = terminalResults === undefined && !resumePreparation && !fromAssistant && hubText === undefined && projectReply === undefined ? parseAcpSlashPrompt(promptField) : undefined;
    if (command !== undefined) {
      const slot: AcpActiveTurn = { controller: new AbortController(), cancelled: false, permissionRequestIds: new Set() };
      activeTurns.set(sessionId, slot);
      try {
        const problem = acpCommandInputProblem(command, slashCommands);
        const reply =
          problem ?? (await runSlashCommand(sessionId, state, command.name, command.args, slot.controller.signal));
        // A cancelled command says nothing more, like a cancelled turn.
        if (!slot.cancelled && reply.length > 0) {
          sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: textBlock(`${reply}\n`) });
        }
        return { stopReason: slot.cancelled ? "cancelled" : "end_turn" };
      } finally {
        if (activeTurns.get(sessionId) === slot) {
          activeTurns.delete(sessionId);
        }
        touch(sessionId);
        // A project's reply that came while the command held the slot, after the grace a queued message gets.
        deferFollowUp(sessionId);
      }
    }

    const bound = shellProfile ? issueContextForSession(state.handle.dir, options.dataDir) : undefined;
    if (resumePreparation && !bound?.launch.flow) {
      refuse(invalidParams("Flow preparation recovery must target the linked issue session."));
    }
    const input = resumePreparation && bound ? [textBlock([
      "Continue the existing issue Flow from its saved work. Inspect current artifacts before proposing any edits.",
      "Fresh approval is needed for any gated action. Never assume an earlier request was approved.",
      issuePreparationPrompt(bound),
    ].join("\n"))] : shellProfile ? splitForwarded(promptField) : promptField;
    const includeSource = bound && (launchId !== undefined || resumePreparation || !state.history.some(message => message.role === "user" && !message.injected));
    // A terminal-results turn's user line is keryx's own continuation sentence, untrusted from its start
    // (the existing untrusted-prompt floor below), with no operator text in it.
    const rendered = terminalResults !== undefined ? TERMINAL_RESULTS_PROMPT : renderAcpPrompt(includeSource ? [...input,
      { type: "resource", _meta: { keryx: { untrusted: true } },
        resource: { uri: bound.launch.issue.url, text: `GitHub issue (updated ${bound.updatedAt})\n${bound.body}` } }] : input);
    const userLine = rendered.text;
    // The operator's own words only: a wake, a Run-results continuation and a recovery turn are keryx's text.
    if (wake === undefined && terminalResults === undefined && !resumePreparation && !fromAssistant && projectReply === undefined) nameSessionFromPrompt(sessionId, state, renderAcpPrompt(promptField).text);
    // The roster, and why it is exactly what it is: `roster.ts`.
    const tools = sessionTools(sessionId, state);
    const toolNames = tools.map((tool) => tool.definition.name);
    const { provider, providerId, modelId, turnSettings } = model.binding;
    // The pair the views decide from too (`shownReasoning`): a `/reasoning` level of this session is tier `session`, so it
    // outranks the model's own default; the shell's resolution does not.
    const reasoning = turnReasoning(sessionId, model);
    const shellHooks = shellHooksBySession.get(sessionId);
    const depsWith = (linkedProjects: string): AgentDeps => ({
      ...turnSettings,
      cwd: state.resolvedRoot,
      ...reasoning,
      // The store the model's own default is read from: the same one the views name it from.
      ...(options.shellConfigDir !== undefined ? { modelProfileDir: options.shellConfigDir } : {}),
      provider,
      providerId,
      modelId,
      tools,
      systemInstruction: withMode(withPreferences(buildAgentSystemInstruction(undefined, {
        providerId,
        modelId,
        toolNames,
        linkedProjects,
        // Flow 523: the desktop's Run button and the result note that comes back from it — for a client
        // that returns Run results, and never on a Telegram turn, whose operator has no Run button.
        ...(shellProfile && telegram === undefined && clientTakesTerminalResults(state.clientCapabilities) ? { clientReturnsRunResults: true } : {}),
      })), sessionId, turn.origin?.() ?? "session"),
      controlNonce: controlNonceFor(sessionId),
      idSeq,
      // keryx-external-child-channel §6.1: the first inbox an ACP turn drains (turn start for origin
      // `child-message`, round boundary, after a plain-text answer).
      ...(shellProfile
        ? {
            childInbox: {
              drain: () => {
                const children = sessionChildChannels.get(sessionId);
                if (children === undefined) return undefined;
                // Before the messages are taken: a turn started for the answer to a Telegram message asks as that message's did.
                workOrigin.join(children.pendingOrigin());
                return children.drain();
              },
            },
          }
        : {}),
      // keryx-external-child-channel §2.6 (lane 3B): while unreviewed child work is merged into the session's branch,
      // a publish command asks in every mode. The channel is built on demand: its record is read from the session.
      ...(shellProfile ? { publishFloor: () => childChannelFor(sessionId, state).publishFloor() } : {}),
      // Flow 306 (W6, T15): this session's own `HookRuntime` (built at
      // `session/new`/`session/load`, `ensureShellHooksAndFireStart` above),
      // absent only when `KERYX_HOOKS=off` — every existing PreToolUse/
      // PostToolUse/UserPromptSubmit/Stop wiring in `agent.ts`'s `runAgentTurn`
      // already short-circuits to a no-op the moment `deps.hooks` is
      // undefined, so this is purely additive for every call site that ran
      // before this task.
      ...(shellHooks !== undefined ? { hooks: shellHooks } : {}),
      // Deliberately NOT `unattended: true` (context.md F-4; AC3 groundwork
      // for T9). `keryx shell` never sets it either — an operator is present
      // at a real terminal there, and an ACP client is that same operator
      // here, just over a different transport. Setting `unattended: true`
      // would intercept `ask_user` and turn budget exhaustion into a silent
      // TerminalState instead of a question the client could ever be asked.
      // `requestApproval` IS now set on the `AgentIO` this turn runs with (T9,
      // below): it forwards to `session/request_permission`. `unattended` must
      // stay unset for that to mean anything — the two undo each other exactly
      // as F-4 warned, since `unattended` intercepts the very questions this
      // wire exists to carry.
    });

    // AC4 / F-5, F-12, F-14 (context.md): one `AbortController` per in-flight
    // turn, keyed by session id, so `session/cancel` — a NOTIFICATION that can
    // arrive on any later line while this handler is still suspended (F-12: the
    // read loop never awaits a handler before reading the next line) — has
    // something to reach. `RunAgentTurnResult.finishReason` does not reliably
    // distinguish an abort from a clean toolless finish (most abort paths and a
    // toolless finish both return `undefined`; only an abort during a
    // `submit_result` wrap-up returns `"interrupted"`), so `turn.cancelled` is
    // the authoritative record of "this exact turn was cancelled" and it is set
    // by `handleSessionCancel`, never inferred from the result below.
    const hubTurnId = randomUUID();
    const turn: AcpActiveTurn = {
      controller: new AbortController(),
      cancelled: false,
      permissionRequestIds: new Set(),
      ...(wake === undefined && terminalResults === undefined && !resumePreparation
        ? { task: projectReply !== undefined ? projectFollowUpHeadline(projectReply) : renderAcpPrompt(promptField).text }
        : {}),
      ...(managedReview && { managedReview }),
      ...(telegram === undefined ? {} : { telegramGeneration: telegram.generation }),
      // A turn nobody typed is `automatic` to the Hub (review LOGIC-W35-001): a wake from a child agent, the turn the
      // client starts by itself to hand back the results of commands the operator ran, and a project's reply.
      ...(wake !== undefined || terminalResults !== undefined || projectReply !== undefined ? { hubTurnOrigin: "automatic" as const } : {}),
      hubTurnId,
      ...(errandLinks === undefined ? {} : { finishedErrands: new Set<string>() }),
      ...(projectReply?.errand === undefined ? {} : { errandId: projectReply.errand.id }),
      overLimit: limitMark === "allowed",
    };
    activeTurns.set(sessionId, turn);
    if (turn.errandId !== undefined) countTurnFor(turn, turn.errandId);
    // A client's own prompt is not echoed (its app shows what it typed); an app attaching to the service mid-turn is
    // shown the line that began it with the rest of the turn.
    if (telegram === undefined && hubText === undefined && projectReply === undefined) {
      turnCaptures.get(sessionId)?.updates.push({ sessionUpdate: "user_message_chunk", messageId: hubTurnId, content: textBlock(renderAcpPrompt(promptField).text) });
    }
    let timedOut = false;
    const expire = () => {
      if (activeTurns.get(sessionId) !== turn || turn.cancelled) return;
      timedOut = true;
      cancelTurn(turn);
    };
    const timer = typeof deadline === "number" ? setTimeout(expire, Math.max(0, deadline - Date.now())) : undefined;
    const outputGeneration = telegram?.generation ?? telegramBindings.currentGeneration(sessionId);
    if (telegram !== undefined) {
      writeMessage(notificationMessage(ACP_CLIENT_METHODS.sessionUpdate, { sessionId, update: {
        sessionUpdate: "_keryx/telegram/turn", source: "telegram", phase: "started", actorId: telegram.actorId, updateId: telegram.updateId, generation: telegram.generation,
      } }));
      sendUpdate(sessionId, { sessionUpdate: "user_message_chunk", messageId: hubTurnId, content: textBlock(telegram.text) });
    }
    if (hubText !== undefined) {
      // The client did not send this turn: it is told it began, and shown the message that began it.
      sendUpdate(sessionId, { sessionUpdate: KERYX_HUB_SHARE_TURN_UPDATE, phase: "started", turnId: hubTurnId });
      sendUpdate(sessionId, { sessionUpdate: "user_message_chunk", messageId: hubTurnId, content: textBlock(hubText) });
    }
    if (projectReply !== undefined) {
      // The client did not send this turn either: it is told it began, and shown one line naming the project (the
      // reply's own text reaches the model only, inside its untrusted boundary).
      sendUpdate(sessionId, { sessionUpdate: KERYX_ASSISTANT_PROJECT_TURN_UPDATE, phase: "started", turnId: hubTurnId });
      sendUpdate(sessionId, { sessionUpdate: "user_message_chunk", messageId: hubTurnId, content: textBlock(projectFollowUpHeadline(projectReply)),
        ...(projectReply.request === undefined ? {} : { _meta: { keryx: { projectRequest: projectRequestMark(projectReply.request) } } }) });
    }
    let finishIssueActivity: (() => void) | undefined;
    // The assistant chat only: a turn the operator started, from the app or from the Telegram topic, or a project's
    // reply, which is answered in the topic the send came from.
    //
    // What the owner asked for in the assistant's topic is answered there, in the assistant's words: a done card, which is in
    // the session's own topic, does not stand in for that answer, and a request whose card the owner gets anyway needs no
    // words beside it.
    const askedByOwner = projectReply?.wait.origin === "assistant";
    const cardTells = projectReply !== undefined && doneCards?.carried(projectReply) === true;
    const chatTurn = projectReply !== undefined
      ? askedByOwner && cardTells
        ? chatBridge?.followUpStarted(undefined, "status")
        : chatBridge?.followUpStarted(
            projectReply.reply?.projectSessionId ?? projectReply.request?.request.sessionId,
            cardTells || (askedByOwner && projectReply.request?.mayAnswer.ok === false) || (projectReply.request?.request.ownerAsked === true ? "status" : false),
          )
      : wake === undefined && terminalResults === undefined && !resumePreparation
        ? chatBridge?.turnStarted(renderAcpPrompt(promptField).text, sessionId)
        : undefined;
    // A turn nobody watches in the app (a project's reply or request, a Telegram line) never holds the chat for hours on
    // a permission or a question: past the wait it is denied (or declined) and the chat told. A turn typed in the app
    // waits for its operator, who is there, up to the Desktop permission cap (`desktopPermissionWait`).
    const boundWait = (unwatchedBy: string): void => {
      const ms = permissionWaitMsOf(options.assistant);
      turn.permissionWait = {
        ms,
        timedOut: (subject, kind = "permission") => {
          const what = kind === "question" ? `The question "${subject}" was not answered within ${permissionWaitText(ms)}, so it was declined.` : `Permission for ${subject} was not answered within ${permissionWaitText(ms)}, so it was denied.`;
          const note = `${what} ${unwatchedBy} cannot keep the chat waiting longer.`;
          sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: textBlock(`${note}\n`), _meta: SYSTEM_NOTE_META });
          options.logError(`acp: session ${sessionId}: ${note}`);
          chatTurn?.note(`⏱ ${note}`);
        },
      };
    };
    // A text the assistant passed on: the assistant's keryx says where it began, and one that does not say asks.
    const promptMeta = (obj["_meta"] as { keryx?: { workOrigin?: unknown; incomingId?: unknown } } | undefined)?.keryx;
    const passedOn: WorkOrigin | undefined = fromAssistant ? storedOrigin(promptMeta?.workOrigin) : undefined;
    const unwatchedBy = projectReply?.request !== undefined ? "A project session's request" : projectReply !== undefined ? "A project's reply" : telegram !== undefined ? "A turn started from Telegram" : serviceTurn ? "A turn the assistant service started" : passedOn !== undefined && beganInTelegram(passedOn) ? "Work the assistant passed on from Telegram" : undefined;
    if (unwatchedBy !== undefined) boundWait(unwatchedBy);
    // Where this turn's work began. It belongs to the turn: a turn typed in the app keeps the session's mode whatever runs
    // beside it, and a turn keryx starts for its children takes the origin of what they answer.
    let began: WorkOrigin = telegram !== undefined ? "telegram" : hubText !== undefined ? "hub" : (passedOn ?? "session");
    turn.origin = () => began;
    /**
     * The assistant chat only: where its turn began. A message an allowed user writes in its topic is the owner's own
     * instruction (`assistant`); one that holds text they forwarded is held to asking, as text from outside.
     */
    const chatPromptOrigin = (): WorkOrigin => {
      if (projectReply !== undefined) return projectReply.wait.origin;
      if (wake !== undefined || terminalResults !== undefined || telegram !== undefined || hubText !== undefined) return "session";
      const incomingId = typeof promptMeta?.incomingId === "string" ? promptMeta.incomingId : undefined;
      const fromTopic = chatBridge?.startedByTopic(renderAcpPrompt(promptField).text, incomingId) ?? incomingId !== undefined;
      const origin: WorkOrigin = serviceTurn ? storedOrigin(promptMeta?.workOrigin) : fromTopic ? "assistant" : "session";
      return origin === "assistant" && splitForwarded(promptField).length > promptField.length ? "telegram" : origin;
    };
    if (profile === "assistant") began = joinOrigins(began, chatPromptOrigin());
    const workOrigin: WorkOriginRef = {
      current: () => began,
      join: (origin) => {
        // Only a turn nobody typed: a wake turn, or the one that takes the result of a Run.
        if (wake === undefined && terminalResults === undefined) return;
        began = joinOrigins(began, origin);
        if (beganInTelegram(began) && turn.permissionWait === undefined) boundWait("A turn that goes on with work started from Telegram");
      },
    };
    // Hub-session-sync 5.2: the session's files are written during the turn, so a sync reader in this or another
    // process must not copy them until the turn has settled. Open from here to after the turn's last write in the
    // `finally` below, on every exit path; not at all once another instance holds the lease (the files are not ours).
    const turnMark = sessionTurnMarker();
    turnMark.open(registry.canPersist(sessionId) ? state.handle.dir : undefined);
    /** Whether the turn came back without an error: the chat mirror's status says failed otherwise. */
    let turnReturned = false;
    /** What the chat said when a spend limit ended this turn. */
    let limitStop: { why: string; text: string } | undefined;
    /** The start of the turn named the session; its end tells the client. */
    let titled = false;
    try {
      // The operator continues a review that a Stop or a turn end left paused: it is in progress again, in review.json
      // and in the Reviews list. Best effort; a round this session does not own is left as it is.
      if (managedReview && registry.canPersist(sessionId)) {
        await resumeSessionReview(state.resolvedRoot, sessionId, managedReview, () => registry.canPersist(sessionId), (message) => options.logError(`acp: ${message}`));
      }
      // The dials `session/new`/`session/load` started — bounded by each
      // server's handshake budget — must have settled before the turn, or the
      // first turn would search an empty catalog. Awaited only AFTER the slot
      // is taken, so the busy guard above still holds while this waits.
      await sessionMcp.get(sessionId)?.mcp.ready;
      // Read here and not in the prologue: an await between the busy check and the slot would admit a second turn.
      const deps = depsWith(await loadLinkedProjectsPromptBlock(state.resolvedRoot));
      if (telegram !== undefined && !telegramBindings.isCurrent(sessionId, telegram.generation)) throw new Error("Telegram attachment is no longer active");
      if (launchId !== undefined || resumePreparation) {
        const missing = ["ask_user", "spawn_subagent", "shell_exec", "apply_patch"].filter(name => !toolNames.includes(name));
        if (!shellProfile || missing.length || sessionReadOnly.get(sessionId))
          throw new Error(`capability_missing: Issue preparation needs the writable shell coordinator with interactive tools (${missing.join(", ")}).`);
        const { dir } = state.handle;
        if (resumePreparation) {
          if (!bound || issueQuestionsToRestore(dir).length || issueTurnWorking(dir, bound, options.dataDir) ||
            !await issuePreparationIncomplete(dir, bound)) {
            throw new Error("There is no interrupted Flow preparation to resume. Refresh the linked issue.");
          }
          if (turn.cancelled) return { stopReason: "cancelled" };
        } else {
          if (typeof launchId !== "string") refuse(invalidParams("The issue launch ID must be a string."));
          if (!acceptIssueTurn(dir, bound, launchId, rendered.trustedText)) return { stopReason: "end_turn" };
        }
      }
      if (bound?.launch.flow) finishIssueActivity = startIssueSessionActivity(state.handle.dir, options.dataDir);
      let finalText = "";
      let progressSent = false;
      const mirror = (text: string, final = false): void => {
        if (outputGeneration === undefined) return;
        const safe = redactSensitiveLines(text).trim();
        if (safe.length === 0) return;
        void telegramBindings.enqueueMirror(sessionId, outputGeneration, safe).then((accepted) => {
          if (final && !accepted && !stopping && registry.get(sessionId)?.lease === state.lease && registry.canPersist(sessionId)) {
            sendUpdate(sessionId, { sessionUpdate: "_keryx/telegram/delivery", status: "unconfirmed" });
          }
        }).catch(() => undefined);
      };
      const turnUpdates = (id: string, update: AcpSessionUpdate): void => {
        sendUpdate(id, update);
        if (update.sessionUpdate === "tool_call") chatTurn?.tool(update.name ?? update.title, update.rawInput);
        else if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text" && update._meta === undefined) chatTurn?.text(update.content.text);
        // keryx's own `[error]` note (a model call failed): the Telegram mirror says so instead of "no reply".
        else if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text" && update._meta === SYSTEM_NOTE_META && /^\s*\[error\]/.test(update.content.text)) chatTurn?.error(update.content.text);
        else if (update.sessionUpdate === "agent_thought_chunk" && update.content.type === "text") chatTurn?.thought(update.content.text);
        // Assistant message text only: a thought chunk and keryx's own notes never reach the Hub preview.
        if (update.sessionUpdate === "tool_call") trackHubPreview(turn, hubShares.state(id) !== "off", { boundary: true });
        else if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text" && update._meta === undefined) trackHubPreview(turn, hubShares.state(id) !== "off", { text: update.content.text });
        if (outputGeneration === undefined) return;
        if (update.sessionUpdate === "tool_call") {
          finalText = "";
          if (!progressSent) { progressSent = true; mirror("Working on a tool call."); }
        } else if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text" && update._meta === undefined) {
          finalText += update.content.text;
        }
      };
      // The assistant chat's `shell_exec`, and its subagents', go to the shell audit journal (ADR-0003); nothing else is tapped.
      const shellTap = shellAudit === undefined
        ? undefined
        : createShellAuditTap({
            journal: shellAudit,
            sessionId,
            turnId: hubTurnId,
            cwd: () => deps.tools.find((tool) => tool.definition.name === "shell_exec")?.workingDirectory ?? state.resolvedRoot,
            cardRecord: (requestId) => requestBridge.states(sessionId, [requestId])[0]?.request,
          });
      const io = createAcpAgentIo(
        sessionId,
        turnUpdates,
        askPermissionFor(sessionId, turn, shellTap?.cardRaised),
        // The shell's own gate semantics (`resolveApprovalDecision`, read fresh
        // per call by `executeCall`) — the mode is the only thing ACP supplies.
        // Every ask also says why it is asked (`_meta.keryx.reasons`).
        // Work a remote surface started always asks: the mode is a grant the desktop operator gave their own prompts. What
        // the owner asked the assistant for keeps the mode, up to Trust, and asks them about what risks something.
        shellProfile ? { permissionMode: () => modeForOrigin(began, modeOf(sessionId)), permissionReasons: true, workOrigin: () => began, mcpShowsOnly: (fqn) => firstPartyShowsOnly(sessionMcp.get(sessionId)?.mcp, fqn) } : {},
      );
      shellTap?.attach(io);
      // A model call that failed half way is made again: what it had said is in no history, so no mirror repeats it.
      // A stopped turn keeps what the operator saw.
      io.onAttemptInterrupted = (discarded) => {
        if (discarded === undefined || discarded === "" || turn.cancelled) return;
        finalText = finalText.slice(0, Math.max(0, finalText.length - discarded.length));
        chatTurn?.retract(discarded.length);
        trackHubPreview(turn, hubShares.state(sessionId) !== "off", { boundary: true });
      };
      if (shellProfile) {
        // `spawn_subagent` links its subagents to THIS call: the id the client was shown is minted by
        // the turn's IO, so the tool gets it through its context (`InteractiveToolContext.toolCallId`).
        deps.tools = deps.tools.map((tool) =>
          withWorkOrigin(tool.definition.name === "spawn_subagent" ? withHostToolCallId(tool, io.toolCallIdFor) : tool, workOrigin),
        );
        // A subagent under the chat's gate reports its own calls to the turn's audit tap (ADR-0003, P4 slice 2).
        if (shellTap !== undefined) {
          deps.tools = deps.tools.map((tool) =>
            tool.definition.name === "spawn_subagent" ? withSubagentToolObserver(tool, shellTap.subagents) : tool,
          );
        }
        // `review_dispatch` spawns each reviewer through `spawn_subagent`: rebuild it over the wrapped tool above, so its
        // reviewers carry the host tool-call id and report to the audit tap like a direct spawn.
        deps.tools = rebindReviewDispatch(deps.tools);
        // A turn starts with a fresh subagent budget, as the shell's turn driver does.
        subagentBudgetResets.get(sessionId)?.();
        // `/plan on`: read fresh by every gated call, as the readline shell's own flag is.
        io.readOnly = () => sessionReadOnly.get(sessionId) === true;
        const risk = ownerRiskFor(sessionId);
        io.ownerRisk = (tool, input, folder) => (began === "assistant" ? risk({ tool, kind: toolKindFor(tool), input }, folder ?? state.resolvedRoot) : undefined);
        // The client's MCP servers: trust grants for the session, and the first-party ones
        // (the desktop side panel, D-13) exempt from the untrusted-content floor per tool.
        const clientMcpSet = sessionMcp.get(sessionId)?.mcp;
        if (clientMcpSet !== undefined) {
          let grants = mcpGrants.get(sessionId);
          if (grants === undefined) {
            grants = new SessionMcpGrants(
              () => sessionMcp.get(sessionId)?.mcp.firstParty,
              () => sessionMcp.get(sessionId)?.mcp.catalog() ?? { entries: [] },
            );
            mcpGrants.set(sessionId, grants);
          }
          io.trustedMcpTools = grants;
          io.mcpToolFingerprint = (fqn) => catalogFingerprintResolver(clientMcpSet.catalog())(fqn);
          io.mcpToolDestructive = (fqn) => catalogDestructiveResolver(clientMcpSet.catalog())(fqn);
          io.mcpFloorExempt = (fqn) => firstPartyFloorExempt(clientMcpSet.firstParty, fqn);
        }
        // `auto` mode answers ask_user itself; without this the client would
        // see the answer land in the model's context but never be told.
        io.onQuestionSelfAnswered = (question, answerLabel) => {
          sendUpdate(sessionId, {
            sessionUpdate: "agent_message_chunk",
            content: textBlock(`Auto mode answered: ${selfAnsweredLine(question, answerLabel)}\n`),
            _meta: { keryx: { selfAnsweredQuestion: true } },
          });
        };
        let turnUsage: TokenTally = NO_TOKENS;
        io.onUsage = (usage) => {
          chatTurn?.usage(usage.outputTokens ?? 0);
          turnUsage = addUsage(turnUsage, usage);
          const session = addUsage(sessionUsage.get(sessionId) ?? NO_TOKENS, usage);
          sessionUsage.set(sessionId, session);
          sendUpdate(sessionId, {
            sessionUpdate: "usage_update",
            // ACP's own pair: the context this model call occupied, and the window (0 = unknown).
            used: (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0),
            // Read per call: a local server says its window only once the turn has asked it.
            size: agentContextWindow(deps) ?? 0,
            _meta: {
              keryx: {
                call: addUsage(NO_TOKENS, usage),
                turn: { ...turnUsage },
                session: { ...session },
              },
            },
          });
        };
      }
      spend.tap(io, { sessionId, projectRoot: state.resolvedRoot, turnId: hubTurnId });
      const turnErrand = turn.errandId;
      const limited = profile === "assistant" ? turnLimit(limitMark, limitDeps, turnErrand === undefined || errandLimit === undefined ? undefined : () => errandLimit.turn(turnErrand)) : undefined;
      if (limited !== undefined) io.haltBeforeModelCall = (first) => (limitStop = limited(first))?.text;
      // Flow 387 review r1 F-001 / r2 F-021: `persistHistory` without an archive writes the
      // CONTEXT as the archive, so this host keeps the originals itself (`state.archive`). It is
      // synced on every history change (the shells' `onHistoryChange` contract) and its cursor is
      // re-pointed when the history is shortened in place (overflow compaction), so the turn that
      // triggered the compaction still reaches archive.jsonl. This host does not set `pruneArchive`.
      const archive = state.archive;
      syncAcpArchive(archive, state.history);
      // Flow 534 (hub-session-sync specification 5.4.4): the first turn a person starts in a restored session is
      // told once where the conversation came from. The server takes the note itself, in both profiles: the turn
      // is handed the session directory in the shell profile only (`planDir` below), and it names the process's
      // working directory, where the server knows the session's own root. Taking the note clears its pending
      // flag first, so the turn below finds none and the note cannot appear twice. A turn nobody typed (Run
      // results coming back) leaves it for the person's next message; nothing once another instance took the lease.
      // Taken before the turn's rewind point is recorded below, and put into the archive at once: the note is
      // then in front of the turn, so a `/rewind` of this turn keeps it (review LOGIC-W23-001). Taken after it,
      // the rewind removed both lines and, the pending flag being cleared, no later turn carried the note.
      if (terminalResults === undefined) {
        const nonce = controlNonceFor(sessionId);
        if (await addRestoreOriginNote({
          history: state.history,
          sessionDir: registry.canPersist(sessionId) ? state.handle.dir : undefined,
          cwd: state.resolvedRoot,
          requiresToolReplay: provider.describe(modelId).requiresToolReplay === true,
          // The marker goes on the server's own sentences only; what the Hub recorded is a line of data without it.
          envelope: (notice) => `${harnessEnvelopePrefix(nonce)} ${scrubControlNonce(notice, nonce)}`,
          outsideText: (record) => scrubControlNonce(record, nonce),
          now: () => new Date().toISOString(),
        }) > 0) syncAcpArchive(archive, state.history);
      }
      // A turn somebody's message began, a project's included; a wake or a Run's results bring none.
      const messageTurn = wake === undefined && terminalResults === undefined;
      const interruptedMark = () => interruptedTurnEntry(state.history, {
        outsideText: rendered.untrusted, controlNonce: controlNonceFor(sessionId), ts: new Date().toISOString(),
      });
      // keryx was killed while it answered this same reply, and nothing of that turn is left but the message: this turn
      // brings it again, so it is not kept twice.
      if (projectReply !== undefined && endsInInterruptedCopy(state.history, userLine) && endsInInterruptedCopy(archive.messages, userLine)) {
        state.history.splice(-2);
        archive.messages.splice(-2);
        archive.next = state.history.length;
      }
      const lastBefore = state.history.at(-1);
      let messageStored = !messageTurn;
      io.onHistoryChange = () => {
        syncAcpArchive(archive, state.history);
        const message = state.history.at(-1);
        if (messageStored || message === undefined || message === lastBefore || !isOperatorMessage(message) || !registry.canPersist(sessionId)) return;
        messageStored = true;
        // The message is on disk before the first model call, and marked as cut short there only: the turn's end writes
        // the file again without the mark, and a killed process leaves it for the next one to read.
        const mark = interruptedMark();
        const marked = mark === undefined ? [] : [mark];
        try {
          const stored = persistHistory(state.handle, [...state.history, ...marked], { provider: providerId, model: modelId, archive: [...archive.messages, ...marked] });
          titled = stored.summary.title !== state.handle.summary.title;
          registry.updateHandle(sessionId, stored);
        } catch (error) {
          options.logError(`acp: session ${sessionId}: the message could not be saved at the start of its turn: ${error instanceof Error ? error.message : String(error)}`);
        }
      };
      deps.onContextCompaction = (r) => {
        archive.next = state.history.length;
        if (r.kind !== "prune") io.onSystem?.(`[context] compacted ${r.removed} messages\n`);
      };
      if (shellProfile) {
        // `/rewind`: a snapshot of the files before each mutating call, and the turn's place in the archive.
        const rewind = rewindFor(sessionId);
        io.beforeMutation = () => rewind.recorder.beforeMutation();
        // A turn that answers stored notes awaiting their turn (R3-LG-005; R4-LG-003: with new results too;
        // R5-LG-002: beside a duplicate whose turn was recorded) starts at those notes, so rewinding it
        // takes them out with the new ones.
        const resumedInArchive = resumedNotes > 0 && freshResults !== undefined ? Math.min(resumedNotes, trailingNotesAwaitingTurn(archive.messages, freshResults.duplicates)) : 0;
        rewind.recorder.beginTurn({ archiveIndex: archive.messages.length - resumedInArchive, prompt: userLine });
      }
      // After a `/goal` the session keeps its slate, as the shells do; the goal's own turn skips the
      // close-phrase check once, since `/goal` has just opened the slate it would archive.
      const slate = sessionSlates.get(sessionId);
      const goalTurn = slate !== undefined && slate.goalPrompt !== undefined && slate.goalPrompt === userLine;
      if (slate !== undefined) delete slate.goalPrompt;
      // Flow 523: the results go in right before the continuation line the turn pushes, inside the
      // turn `/rewind` recorded above, so rewinding this turn takes them out with it. The turn is
      // keryx's (`origin: "terminal-results"`, review AR2-001): its line is not the operator's, so no
      // `UserPromptSubmit` hook sees or refuses it, and nothing can leave these notes without their turn.
      // Only the new results are stored: a resumed turn's notes (R3-LG-005, R4-LG-003) are the stored ones
      // before them.
      if (freshResults !== undefined) appendTerminalResultNotes(sessionId, freshResults.fresh);
      // ADR-0005 slice 2: the operator's @handles, resolved by keryx, as a note before their line. Their own words only:
      // a wake, a project's reply and a Hub line are not resolved.
      if (profile === "assistant" && addressBookEnabled() && wake === undefined && terminalResults === undefined && projectReply === undefined && hubText === undefined) {
        const note = await projectMentionNote(sessionId, state, rendered.trustedText);
        if (note !== undefined && !turn.cancelled) appendInjectedNotes(sessionId, [note], ACP_AGENT_METHODS.sessionPrompt, "project mentions");
      }
      if (typeof deadline === "number" && Date.now() >= deadline) expire();
      const result = await runAgentTurn(io, deps, state.history, userLine, {
        signal: turn.controller.signal,
        // Same-round recovery, as `keryx shell` and the TUI have: a transient provider failure (an overloaded 403, a 5xx,
        // a stream cut without model_end) is retried with backoff inside the turn instead of ending it. Without it a
        // Desktop review stopped on each 403/504 and waited for the operator to type "continue" (five times, 2026-12-22).
        // Cancelling the turn aborts the wait. Bounded, unlike the shell's: nobody may be watching a Desktop session, so
        // a provider that stays down ends the turn with its error rather than leaving it probing for good.
        recovery: { maxRetries: DESKTOP_RECOVERY_MAX_RETRIES, maxTotalMs: DESKTOP_RECOVERY_MAX_MS },
        reviewSessionId: sessionId,
        ...(managedReview && { hasReadySoloReview: async () =>
          registry.canPersist(sessionId)
          && await hasReadySoloReview(state.resolvedRoot, sessionId, managedReview)
          && registry.canPersist(sessionId) }),
        ...(terminalResults !== undefined ? { origin: "terminal-results" as const } : {}),
        ...(wake !== undefined ? { origin: wake.origin } : {}),
        ...(rendered.untrusted ? { untrustedPrompt: true, operatorText: rendered.trustedText } : {}),
        // A driven project session's request: only `project_request_answer` stays usable on it (agent.ts).
        ...(rendered.untrusted && projectReply?.request !== undefined ? { untrustedPromptSource: "managed-session" as const } : {}),
        ...(telegram === undefined ? {} : { source: "telegram", automaticReview: false }),
        ...(fromAssistant ? { source: "assistant" as const } : {}),
        ...(projectReply !== undefined ? { source: "project" as const } : {}),
        ...(slate !== undefined ? { slateSession: slate.ref, ...(goalTurn ? { skipCloseTrigger: true } : {}) } : {}),
        // The shell profile's plan tools write `plan.json` into the session dir on every turn, slate or not: the turn
        // reads it from there too, so the model sees the plan and the stale-plan note. The editor profile offers no
        // plan tools (roster.ts) and is sent no plan, so its turns read none, even of a session another profile left
        // with one. Nothing once another instance took the lease.
        ...(shellProfile ? { planDir: () => (registry.canPersist(sessionId) ? state.handle.dir : undefined) } : {}),
      });
      const cutShort = turn.interrupted === true && messageTurn ? interruptedMark() : undefined;
      if (cutShort !== undefined) state.history.push(cutShort);
      syncAcpArchive(archive, state.history);
      if (result.providerError !== undefined) {
        // Said in the chat already (its `[error]` note); stderr keeps it for the app's log, and the mirror reports the turn failed.
        options.logError(`acp: session ${sessionId}: the model call failed: ${result.providerError.message}`);
        chatTurn?.error(result.providerError.message);
      }
      if (!registry.canPersist(sessionId)) {
        // Another instance took the lease over mid-turn: its transcript is not
        // ours to rewrite. Said to the client instead of writing silently.
        journalSaveRefused(sessionId);
        refuse({
          code: JSON_RPC_ERROR_CODES.internalError,
          message: describeLeaseLoss(state.lease).trim(),
          data: { sessionId, reason: "session-lease-lost" },
        });
      }
      const updatedHandle = persistHistory(state.handle, state.history, {
        provider: providerId,
        model: modelId,
        archive: archive.messages,
      });
      registry.updateHandle(sessionId, updatedHandle);
      if (shellProfile) emitSessionSyncSignal({ type: "turn-completed", handle: updatedHandle, surface: "desktop", interactive: true });
      if (!turn.cancelled && finalText.trim()) mirror(finalText, true);
      if (!turn.cancelled && result.providerError !== undefined) mirror(modelFailureNotice(result.providerError.message), true);
      if (bound?.launch.flow) settleIssueTurn(state.handle.dir);
      const pendingIssuePreparation = bound && (launchId !== undefined || resumePreparation)
        ? !issueQuestionsToRestore(state.handle.dir).length && await issuePreparationIncomplete(state.handle.dir, bound)
        : undefined;
      if (shellProfile && (titled || updatedHandle.summary.title !== state.handle.summary.title)) {
        sendUpdate(sessionId, {
          sessionUpdate: "session_info_update",
          title: updatedHandle.summary.title,
          updatedAt: updatedHandle.summary.updatedAt,
          ...requestMeta(updatedHandle.summary.request),
        });
      }
      // `turn.cancelled` wins over whatever `finishReason` came back: a turn
      // `session/cancel` interrupted reports `cancelled` even though most of
      // `runAgentTurn`'s abort paths return `finishReason: undefined` — the
      // SAME value an ordinary toolless finish returns (F-5) — which
      // `finishReasonToStopReason` alone would read as `end_turn`. (An abort
      // during a `submit_result` wrap-up returns `"interrupted"`, which already
      // maps to `cancelled`.)
      turnReturned = true;
      return {
        stopReason: turn.cancelled ? "cancelled" : finishReasonToStopReason(result.finishReason),
        ...(timedOut || pendingIssuePreparation !== undefined ? { _meta: { keryx: { ...storedAnswer._meta?.keryx,
            ...(timedOut ? { reviewDeadlineReached: true } : {}),
          ...(pendingIssuePreparation !== undefined && { pendingIssuePreparation }),
        } } } : storedAnswer),
      };
    } finally {
      if (projectReply !== undefined) {
        const errandFinished = projectReply.errand !== undefined && turn.finishedErrands?.has(projectReply.errand.id) === true;
        // The errand's report tells Telegram of this end: the turn's own words stay in the chat.
        if (errandFinished) chatTurn?.reported();
        // The owner started no turn there, so Telegram is told what became of the session's reply, not that a turn stopped.
        // A request needs no line: its card is with the owner.
        else if (limitStop !== undefined) chatTurn?.stopped(limitStop.text.length, projectReply.request === undefined ? followUpStoppedNote(limitStop.why) : undefined);
        doneCards?.followUpEnded(projectReply, errandFinished);
        // A turn cut short because this process ends told nobody: the next process starts it again.
        if ((turnReturned && !turn.cancelled) || (!stopping && !inputEnded)) replyDone(projectReply.reply?.requestId);
        // The chat left the request open: the owner's card comes now, and says what the turn's words would.
        if (requestToOwner(projectReply)) chatTurn?.reported();
      }
      // A Continue whose turn ends with no send (held back by a waiting card, declined, never tried) is not "Continued".
      const unsent = turn.continueReported === true ? undefined : continueTargetOf(turn.task);
      if (unsent !== undefined) doneCards?.continueSent(sessionId, unsent.cardId, { why: "not-taken" });
      chatTurn?.finish(turn.cancelled, !turnReturned);
      clearTimeout(timer);
      if (registry.canPersist(sessionId)) finishIssueActivity?.();
      // Released on EVERY exit path — a normal finish, a thrown error, and a
      // cancelled turn alike — or the session would stay "busy" for the rest
      // of the connection and every later prompt would be refused.
      //
      // No further `session/cancel` for this turn is meaningful once it has
      // finished (there is nothing left running to stop, and nothing left
      // pending to settle — `askPermissionFor` already removes its own
      // request id from `turn.permissionRequestIds` as each ask settles).
      // Only THIS turn's own slot is released: deleting by id alone would, if
      // the busy guard above ever regressed, hand a later turn's slot away.
      if (activeTurns.get(sessionId) === turn) {
        if (managedReview && turn.operatorStopped && !timedOut && registry.canPersist(sessionId)) {
          try { await stopManagedReviewRound(state.resolvedRoot, sessionId, managedReview, () => registry.canPersist(sessionId)); }
          catch (error) { options.logError(`acp: could not mark the session review stopped: ${error instanceof Error ? error.message : String(error)}`); }
        }
        // A session-owned draft is active only while this turn runs. Preserve it as a partial review if abandoned.
        void settleSessionReviews(state.resolvedRoot, sessionId, sessionJobs.get(sessionId)?.activeTaskTokens?.());
        activeTurns.delete(sessionId);
        if (telegram !== undefined) {
          sendUpdate(sessionId, { sessionUpdate: "_keryx/telegram/turn", source: "telegram", phase: "finished", actorId: telegram.actorId, updateId: telegram.updateId, generation: telegram.generation });
          if (turn.cancelled) void telegramBindings.send(sessionId, telegram.generation, "The Telegram turn stopped.").catch(() => false);
        }
        if (hubText !== undefined) sendUpdate(sessionId, { sessionUpdate: KERYX_HUB_SHARE_TURN_UPDATE, phase: "finished", turnId: hubTurnId });
        if (projectReply !== undefined) sendUpdate(sessionId, { sessionUpdate: KERYX_ASSISTANT_PROJECT_TURN_UPDATE, phase: "finished", turnId: hubTurnId });
        const notes = pendingDelegateNotes.get(sessionId);
        if (notes !== undefined) {
          pendingDelegateNotes.delete(sessionId);
          appendDelegateNotes(sessionId, notes);
        }
        // The turn's last write is above: the files hold the settled turn. Closed before a wake can start the next
        // turn, whose own mark this one's close would otherwise remove.
        turnMark.close();
        // §6.3: a wake turn is announced finished; an envelope that came after this turn's last drain wakes the
        // session now, unless the operator cancelled the turn.
        if (shellProfile) childWakes.turnEnded(sessionId, { wake: wake !== undefined, cancelled: turn.cancelled });
        // §2.6 (lane 3B): child work the turn merged is recorded now, not only at the next publish.
        const children = shellProfile ? sessionChildChannels.get(sessionId) : undefined;
        if (children !== undefined) {
          const scan = children.scanReview();
          inflight.add(scan);
          void scan.finally(() => inflight.delete(scan));
        }
      }
      // A turn whose slot was no longer its own still clears its mark (a no-op once closed above).
      turnMark.close();
      touch(sessionId);
      // A project's reply that came while this turn ran starts its own turn after a short grace: a message the app
      // queued behind this turn sends when it sees this one end, and must find the session free (it is refused as
      // busy otherwise). With no grace the follow-up starts now, before this turn's answer is written.
      deferFollowUp(sessionId);
    }
  }

  /**
   * `session/cancel` (flow 285, T10 — AC4). A NOTIFICATION: no reply, ever —
   * the turn's eventual `session/prompt` response IS the acknowledgement, and
   * it carries `stopReason: "cancelled"` because this handler set
   * `turn.cancelled` before that response was computed.
   *
   * Two effects, both synchronous with respect to THIS line's dispatch (F-12:
   * this handler itself never awaits anything that could let another line's
   * dispatch interleave before both have run):
   *
   *   1. `turn.controller.abort()` — the same `AbortSignal` a local hard-stop
   *      uses. Every `isAborted()` check inside `runAgentTurn` (`commands/
   *      agent.ts`) starts returning true from here on, so no FURTHER
   *      `session/update` for this turn is emitted once the turn's current
   *      unit of work (a streaming round, or an already-dispatched tool call)
   *      finishes — exactly the local-abort shape AC4 asks to match.
   *   2. F-14: settles every one of THIS turn's own outstanding
   *      `session/request_permission` requests as a local denial
   *      (`AcpClientRequests.cancel`, scoped to this turn's own request ids —
   *      never `close()`, which would also deny every OTHER session's live
   *      questions). `askPermissionFor` already treats a "closed" outcome as
   *      a denial, so the pending `requestApproval` call this unblocks
   *      resolves `false` — the tool does not run — and the turn then stops
   *      at its next `isAborted()` check via effect 1. Per context.md F-14,
   *      keryx sends no `$/cancel_request` to the client for the request it
   *      is abandoning; a client that wants out of answering it can itself
   *      answer `cancelled`, which is already mapped to the same denial.
   *
   * An unknown or already-finished `sessionId` is not an error — the turn it
   * would have cancelled is simply not running any more (or never was), which
   * is not distinguishable from "cancel arrived one tick too late" and is
   * logged, not refused (this is a notification; there is nothing to refuse
   * TO).
   */
  /** `_keryx/session_shown` (shell profile): the client shows this held session now, so it counts as used. */
  function handleSessionShown(params: unknown): void {
    if (typeof params !== "object" || params === null) return;
    const sessionId = (params as Record<string, unknown>)["sessionId"];
    if (typeof sessionId === "string" && registry.get(sessionId) !== undefined) touch(sessionId);
  }

  function handleSessionCancel(params: unknown): void {
    const obj = requireObjectParams(params, ACP_AGENT_METHODS.sessionCancel);
    const sessionId = requireStringField(obj, "sessionId", ACP_AGENT_METHODS.sessionCancel);
    // A `/delegate` run is not a turn, but a cancel stops it all the same.
    sessionExternalRuns.get(sessionId)?.stop("cancelled by session/cancel");
    const turn = activeTurns.get(sessionId);
    if (turn === undefined) {
      options.logError(
        `acp: ${ACP_AGENT_METHODS.sessionCancel} for ${sessionId}: no turn is currently running for this session`,
      );
      return;
    }
    if (!turn.cancelled) turn.operatorStopped = true;
    cancelTurn(turn);
  }

  function cancelTurn(turn: AcpActiveTurn): void {
    turn.cancelled = true;
    turn.controller.abort();
    for (const requestId of turn.permissionRequestIds) {
      // A tracked request is withdrawn (the client hears ACP's cancel, a crossing answer is refused) and recorded once;
      // a request that is not a record (a send to the project, a model switch) is settled locally.
      if (requestBridge.tracks(requestId)) closeRequest(requestId, "the turn was cancelled");
      else clientRequests.cancel(requestId, "the turn was cancelled");
    }
    turn.permissionRequestIds.clear();
  }

  function stopTelegramTurn(sessionId: string, generation: string): boolean {
    const turn = activeTurns.get(sessionId);
    if (turn === undefined || turn.telegramGeneration !== generation) return false;
    cancelTurn(turn);
    return true;
  }

  /**
   * `session/list` (flow 285, T10 — AC5). `listSessions()`'s own store is the
   * one `keryx shell`, `keryx sessions` and `session/new`/`session/load` all
   * share — a session created through any of them is visible here.
   *
   * F-7 (context.md): ACP's `cwd` is an optional FILTER ("omit it and get
   * every session"), but `listSessions(cwd, ...)` is project-isolated by
   * construction and keryx has no cross-project listing to fall back to.
   * Recommended reading, applied here: an omitted `cwd` lists the sessions of
   * the ACP PROCESS's own project root (`resolveProjectRoot(process.cwd())`)
   * rather than refusing an optional parameter, which is its own conformance
   * break. `cursor`/pagination has no keryx equivalent either — every call
   * answers a single page and never sets `nextCursor`, which the spec allows.
   */
  function handleSessionList(params: unknown): AcpListSessionsResponse {
    requireInitialized(ACP_AGENT_METHODS.sessionList);
    const obj = requireObjectParams(params, ACP_AGENT_METHODS.sessionList);
    const rawCwd = obj["cwd"];
    if (rawCwd !== undefined && rawCwd !== null && typeof rawCwd !== "string") {
      refuse(invalidParams(`${ACP_AGENT_METHODS.sessionList}: cwd must be a string, null or omitted`, { received: rawCwd }));
    }
    const cwd = storeCwd(typeof rawCwd === "string" && rawCwd.length > 0 ? rawCwd : process.cwd());
    const summaries = listSessions(cwd, options.dataDir);
    const sessions: AcpSessionInfo[] = summaries.map((summary) => ({
      sessionId: summary.id,
      // F-6: the RESOLVED project root the session is actually bound to
      // (`summary.projectPath`), never a requested cwd this listing did not
      // even take per-session — honest, and consistent with what
      // `session/load`'s own cwd check compares against.
      cwd: summary.projectPath,
      title: listedTitle(cwd, summary, options.dataDir),
      updatedAt: summary.updatedAt,
      // Shell profile: how the person organised it (archived, pinned, flow) and how many messages it
      // holds, so a client can tell an empty session from a used one. The editor profile's wire stays as it was.
      ...(shellProfile ? listMeta(readSessionFlags(sessionDir(summary.projectPath, summary.id, options.dataDir)), summary.messageCount, summary.parentSessionId, summary.request) : {}),
    }));
    return { sessions };
  }

  /** `parentSessionId`: the session this one was forked from, so a client can show the sessions as a tree. */
  /** `request`: the full operator request the title was shortened from, for a tooltip beside the short title. */
  function listMeta(flags: SessionFlags, messageCount: number, parentSessionId?: string, request?: string): { _meta: { keryx: SessionFlags & { messageCount: number; parentSessionId?: string; request?: string } } } {
    return { _meta: { keryx: { ...flags, messageCount, ...(parentSessionId === undefined ? {} : { parentSessionId }), ...(request === undefined ? {} : { request }) } } };
  }

  /** The `sessionId` and optional `cwd` of an organise request; `cwd` defaults like `session/list`'s. */
  function organiseTarget(params: unknown, method: string): { obj: Record<string, unknown>; sessionId: string; cwd: string } {
    requireInitialized(method);
    const obj = requireObjectParams(params, method);
    const sessionId = requireStringField(obj, "sessionId", method);
    const rawCwd = obj["cwd"];
    if (rawCwd !== undefined && rawCwd !== null && typeof rawCwd !== "string") {
      refuse(invalidParams(`${method}: cwd must be a string, null or omitted`, { received: rawCwd }));
    }
    return { obj, sessionId, cwd: storeCwd(typeof rawCwd === "string" && rawCwd.length > 0 ? rawCwd : process.cwd()) };
  }

  async function handleSessionReviews(params: unknown) {
    requireInitialized(SESSION_REVIEWS_METHOD);
    const request = requireObjectParams(params, SESSION_REVIEWS_METHOD);
    const sessionId = requireStringField(request, "sessionId", SESSION_REVIEWS_METHOD);
    const state = registry.get(sessionId);
    if (!state) return [];
    try {
      const links = await readSessionReviewSummaries(state.resolvedRoot, sessionId, state.handle.dir);
      const turn = activeTurns.get(sessionId);
      return links.map(link => {
        if (link.savedRound?.state !== "running") return link;
        const target = turn?.managedReview;
        const identity = link.id.slice(0, link.id.lastIndexOf("#"));
        return target && !turn.cancelled && target.reviewId === identity &&
          target.headSha === link.revision.headSha && target.baseSha === link.revision.baseSha &&
          (target.round === undefined || target.round === link.round) ? link : { ...link, interrupted: true as const };
      });
    } catch {
      return [];
    }
  }

  async function handleSessionReviewRequest(params: unknown) {
    const method = SESSION_REVIEW_REQUEST_METHOD;
    requireInitialized(method);
    const request = requireObjectParams(params, method);
    const sessionId = requireStringField(request, "sessionId", method);
    const attemptId = requireStringField(request, "attemptId", method);
    const text = requireStringField(request, "text", method);
    const state = registry.get(sessionId);
    if (!state || !registry.canPersist(sessionId)) return null;
    return withSessionWork(sessionId, () => recordSessionReviewRequest(state.resolvedRoot, sessionId, state.handle.dir, attemptId, text));
  }

  function refuseStore(method: string, sessionId: string, error: unknown): never {
    refuse(invalidRequest({ reason: `${method}: ${error instanceof Error ? error.message : String(error)}`, method, sessionId }));
  }

  /** `_keryx/session_flags` (shell profile): archive/unarchive, pin/unpin a stored session, link it to a flow and a GitHub subject. */
  async function handleSessionFlags(params: unknown): Promise<SessionFlags> {
    const method = KERYX_ACP_EXTENSION_METHODS.sessionFlags;
    const { obj, sessionId, cwd } = organiseTarget(params, method);
    const change: SessionFlagsChange = {};
    for (const key of ["archived", "pinned"] as const) {
      const value = obj[key];
      if (value === undefined) continue;
      if (typeof value !== "boolean") refuse(invalidParams(`${method}: ${key} must be a boolean or omitted`, { received: value }));
      change[key] = value;
    }
    const flow = obj["flow"];
    if (flow !== undefined) {
      if (flow !== null && typeof flow !== "string") refuse(invalidParams(`${method}: flow must be a string, null or omitted`, { received: flow }));
      change.flow = flow;
    }
    const subject = obj["subject"];
    if (subject !== undefined) {
      if (subject !== null && (typeof subject !== "object" || Array.isArray(subject))) {
        refuse(invalidParams(`${method}: subject must be an object, null or omitted`, { received: subject }));
      }
      // Its fields are checked by the store, which refuses a subject that is not a GitHub PR or issue.
      change.subject = subject as Exclude<SessionFlagsChange["subject"], undefined>;
    }
    try {
      // Async: another process's flags lock is waited out without freezing this server's event loop.
      // The store applies this server's writes to one session in the order they arrive.
      const flags = await setSessionFlagsAsync(cwd, sessionId, change, options.dataDir, { timing: options.sessionFlagsLock });
      // Not awaited: the session is archived whether or not Telegram answers.
      if (change.archived === true) void telegramBindings.archived(sessionId);
      return flags;
    } catch (error) {
      refuseStore(method, sessionId, error);
    }
  }

  /**
   * `_keryx/session_trash` (shell profile): moves a stored session to the
   * system trash. A held session is released first (no `session_released`
   * follows: the client asked); a busy or opening one is refused.
   */
  async function handleSessionTrash(params: unknown): Promise<{ trashedTo: string }> {
    const method = KERYX_ACP_EXTENSION_METHODS.sessionTrash;
    const { sessionId, cwd } = organiseTarget(params, method);
    refuseIfOpening(method, sessionId);
    if (registry.get(sessionId) !== undefined) {
      if (sessionIsBusy(sessionId)) {
        refuse(
          invalidRequest({
            reason: `${method}: session ${sessionId} has a running turn or task; stop it first`,
            method,
            sessionId,
            condition: "session-busy",
          }),
        );
      }
      await teardownSession(sessionId, TRASHED_END_REASON);
    }
    try {
      return { trashedTo: trashSession(cwd, sessionId, { ...options.trash, dataDir: options.dataDir }) };
    } catch (error) {
      refuseStore(method, sessionId, error);
    }
  }

  /**
   * Replays one durable session's history as `session/update` notifications,
   * in order, BEFORE `session/load` responds (the spec requires the replay to
   * precede the response). Flow 285, T10 — AC5, F-9.
   *
   * The role mapping F-9 asks every implementation to decide explicitly:
   *
   *   `user`      -> `user_message_chunk` (a delegate note: its text + `_meta.keryx.delegateResult`;
   *                  a terminal-result note: `_meta.keryx.terminalResult`, keryx's continuation line
   *                  (the message marked `terminalContinuation`) `_meta.keryx.terminalContinuation`;
   *                  skipped when the content is empty —
   *                  mirrors `AgentIO.write`/`onSystem`'s own "nothing to
   *                  say" no-op below).
   *   `assistant` -> `agent_message_chunk` for the text (if any), followed by
   *                  one `tool_call` per `NormalizedToolCall` the round made
   *                  — using the SAME `toolKindFor`/`tryParseJson` a LIVE
   *                  turn's `onToolCall` uses (`agent-io.ts`), so a replayed
   *                  call and a live one look identical on the wire. Status
   *                  `pending` until the matching `tool` message (below)
   *                  updates it — it is never left there if one exists.
   *   `tool`      -> `tool_call_update` for the call it answers
   *                  (`toolCallId`), status `failed` when the stored message is
   *                  marked `isError` (a refused or broken call) and
   *                  `completed` otherwise; a message with no matching prior
   *                  `tool_call` (a transcript hand-edited or from a schema
   *                  this replay does not expect)
   *                  still gets a fresh `tool_call`/`tool_call_update` pair
   *                  rather than being dropped.
   *   `system`    -> DROPPED. F-9: system has no ACP chunk home at all, and
   *                  replaying it as a `user_message_chunk` or
   *                  `agent_message_chunk` would misattribute it as something
   *                  the human or the model said. The drop is explicit (this
   *                  comment, and `capability-tools.ts`-style documentation)
   *                  rather than an accidental fallthrough.
   *                  One exception (review HUB-D3-002): a system line that came
   *                  with a restored session. Another machine wrote it and the
   *                  model reads it, as a `user` line of quoted text
   *                  (`quoteRestoredSystemLines`); text the model reads and the
   *                  person never sees is the worse fault. It replays as a
   *                  `user_message_chunk` with exactly that text, whose header
   *                  says it is not the person's, and it starts no turn.
   */
  /** Runs a replay; on the assistant service's connection its updates are marked `_meta.keryx.replay`. */
  function replayMarked(replay: () => void): void {
    replaying = servesAssistantService();
    try {
      replay();
    } finally {
      replaying = false;
    }
  }

  function replayHistory(sessionId: string, history: readonly NormalizedMessage[]): void {
    let parentTurn = 0;
    for (const message of history) {
      if (message.role === "system") {
        if (isRestoredSystemLine(message)) {
          sendUpdate(sessionId, { sessionUpdate: "user_message_chunk", messageId: randomUUID(), content: textBlock(restoredSystemLineText(message.content)), _meta: { keryx: { parentTurn } } });
        }
        continue;
      }
      if (message.role === "user") {
        if (message.content.length === 0) continue;
        // Flow 523 review AR2-001: keryx's continuation line is injected (not the operator's), but it
        // starts the turn a Run's result began, as the desktop counts it live. Read by its marker,
        // never its text: the operator may type the same sentence, and the wording may change.
        if (message.terminalContinuation === true) {
          parentTurn++;
          sendUpdate(sessionId, {
            sessionUpdate: "user_message_chunk",
            content: textBlock(message.content),
            _meta: { keryx: { terminalContinuation: true, parentTurn, ...(message.ts ? { recordedAt: message.ts } : {}) } },
          });
          continue;
        }
        // A delegate note replays as what it is: the result text with the run it came from in `_meta`,
        // never the envelope (the model-facing history keeps it). A client that does not know the
        // meta shows the plain text.
        // The origin note of a restored session is the server's line for the model, in the user role only
        // because a provider needs it there. Like a `system` line it has no chunk of its own, and as a
        // `user_message_chunk` a client would draw it as part of what the person typed. The live turn
        // sends the client nothing for it either.
        if (isRestoreOriginNoteLine(message)) continue;
        // A plan note is keryx's own, for the model only; the live turn sends the client nothing for it either.
        if (message.planNote !== undefined) continue;
        const injected = isInjectedUserMessage(message);
        // Harness control messages are context for the model, not operator input.
        // Injected delegate and terminal notes retain their replay contracts below.
        if (message.provenance === "harness" && message.injected !== true) continue;
        // keryx's note on the operator's @handles (ADR-0005): for the model only, as in the live turn.
        if (message.provenance === "harness" && isMentionNote(message.content)) continue;
        if (!injected) parentTurn++;
        const note = injected ? parseDelegateNote(message.content) : undefined;
        if (note !== undefined) {
          sendUpdate(sessionId, {
            sessionUpdate: "user_message_chunk",
            content: textBlock(note.text),
            _meta: { keryx: { delegateResult: note, parentTurn, ...(message.ts ? { recordedAt: message.ts } : {}) } },
          });
          continue;
        }
        // Flow 523: a terminal-result note replays as its parsed fields (the desktop draws a run card),
        // never the envelope. Only an injected note: an operator line of the same shape is their text.
        const terminal = injected ? parseTerminalResultNote(message.content) : undefined;
        if (terminal !== undefined) {
          sendUpdate(sessionId, {
            sessionUpdate: "user_message_chunk",
            content: textBlock(terminalResultText(terminal)),
            _meta: { keryx: { terminalResult: terminal, parentTurn, ...(message.ts ? { recordedAt: message.ts } : {}) } },
          });
          continue;
        }
        // A project's reply replays as the line the live turn showed, never keryx's prompt with the reply inside it.
        const shown = message.source === "project" ? projectFollowUpReplayHeadline(message.content) : shellProfile ? forwardedReplayText(message.content) : message.content;
        const projectRequest = message.source === "project" ? projectRequestReplayMark(message.content) : undefined;
        // An id of its own: a message that got no reply is followed by the next one, and a client joins
        // neighbouring chunks that carry no id into one message.
          sendUpdate(sessionId, { sessionUpdate: "user_message_chunk", messageId: randomUUID(), content: textBlock(shown),
            _meta: { keryx: { parentTurn, ...(message.source === undefined ? {} : { source: message.source }), ...(projectRequest === undefined ? {} : { projectRequest }) } } });
        continue;
      }
      if (message.role === "assistant") {
        if (message.content.length > 0) {
          sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: textBlock(message.content) });
        }
        for (const call of message.toolCalls ?? []) {
          sendUpdate(sessionId, {
            sessionUpdate: "tool_call",
            toolCallId: call.id,
            title: call.name,
            name: call.name,
            kind: toolKindFor(call.name),
            status: "pending",
            rawInput: tryParseJson(call.arguments),
            ...(call.name === "spawn_subagent" ? { _meta: { keryx: { parentTurn, ...(message.ts ? { recordedAt: message.ts } : {}) } } } : {}),
          });
        }
        continue;
      }
      // message.role === "tool"
      const toolCallId = message.toolCallId ?? randomUUID();
      sendUpdate(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: message.isError === true ? "failed" : "completed",
        content: [{ type: "content", content: textBlock(message.content) }],
        rawOutput: message.content,
      });
    }
  }

  /**
   * `session/load` (flow 285, T10 — AC5). Loads a durable session created
   * through ANY entry point into that store (`keryx shell`, `keryx sessions`,
   * an earlier `session/new`) and replays it before responding.
   */
  async function handleSessionLoad(params: unknown, requestId: JsonRpcId): Promise<AcpLoadSessionResponse> {
    requireInitialized(ACP_AGENT_METHODS.sessionLoad);
    refuseIfStopping(ACP_AGENT_METHODS.sessionLoad);
    requireProvider(ACP_AGENT_METHODS.sessionLoad);
    const obj = requireObjectParams(params, ACP_AGENT_METHODS.sessionLoad);
    const sessionId = requireStringField(obj, "sessionId", ACP_AGENT_METHODS.sessionLoad);
    const cwd = requireStringField(obj, "cwd", ACP_AGENT_METHODS.sessionLoad);
    // Validated up front (same split as `session/new`); nothing is STARTED
    // until the load has succeeded, so a refused load spawns nothing.
    const parsedMcp = parseAcpMcpServers(ACP_AGENT_METHODS.sessionLoad, obj["mcpServers"]);
    // A load REPLACES the registry entry, and with it the `history` array a
    // turn in flight is still writing into — refused for the same reason a
    // second prompt is (`refuseIfBusy`), and before `registry.load` does any
    // work. The shell profile keeps a held session's entry, but a replay beside
    // a running turn would still interleave with it.
    // The assistant service's connection (ADR-0002, slice 2): an app attaching during a turn reloads the held session
    // and is shown the turn so far (`loadHeldSession`); the running turn's history is not replaced.
    const attachDuringTurn = shellProfile && turnCaptures.has(sessionId) && registry.get(sessionId) !== undefined;
    if (!attachDuringTurn) refuseIfBusy(ACP_AGENT_METHODS.sessionLoad, sessionId);
    const method = ACP_AGENT_METHODS.sessionLoad;
    if (shellProfile) {
      refuseIfOpening(method, sessionId);
      const held = registry.get(sessionId);
      if (held !== undefined) return loadHeldSession(held, cwd, requestId);
    }
    const wasHeld = registry.get(sessionId) !== undefined;
    let state: ReturnType<typeof registry.load>;
    try {
      state = registry.load(sessionId, cwd, clientCapabilities);
    } catch (cause) {
      if (cause instanceof SessionLeasedError) {
        // A live `keryx shell` (or another `keryx acp`) holds this session: loading
        // it here would let both surfaces overwrite each other's transcript.
        refuse({
          code: JSON_RPC_ERROR_CODES.internalError,
          message: `Cannot load session ${sessionId}: it is open in ${describeLeaseHolder(cause.holder)}`,
          data: {
            sessionId,
            cwd,
            reason: "session-leased",
            leaseState: cause.state,
            ...(cause.holder !== undefined ? { holder: { pid: cause.holder.pid, host: cause.holder.host } } : {}),
          },
        });
      }
      if (!(cause instanceof AcpSessionTranscriptUnreadableError)) {
        throw cause;
      }
      // The session exists but its transcript could not be read — a distinct,
      // actionable answer, not `resourceNotFound` (that would say "no such
      // session", which is false) and not a silent resume into an empty
      // history (the one thing `TranscriptUnreadableError` exists to prevent).
      refuse({
        code: JSON_RPC_ERROR_CODES.internalError,
        message: `Cannot load session ${sessionId}: ${cause.cause.message}`,
        data: { sessionId, cwd, file: cause.cause.file, reason: cause.cause.reason },
      });
    }
    if (state === undefined) {
      refuse({
        code: JSON_RPC_ERROR_CODES.resourceNotFound,
        message: `Unknown ACP session: ${sessionId}`,
        data: { sessionId, cwd },
      });
    }
    // An editor-profile reload of a session it holds is the same hold.
    if (!wasHeld) beginHold(sessionId);
    touch(sessionId);
    const loaded = state;
    if (shellProfile) opening.add(sessionId);
    return withSessionWork(sessionId, async () => {
      try {
        // Replay BEFORE responding — the spec's own ordering requirement.
        replayMarked(() => replayHistory(sessionId, loaded.history));
        // Flow 306 (W6, T15): the load REPLACES the registry entry, so it also
        // replaces (or creates, if this connection has never seen this session
        // id) this session's hook runtime — same hazard, same fix, as the MCP
        // rebind just below.
        await ensureShellHooksAndFireStart(sessionId, loaded.resolvedRoot, requestId);
        refuseIfStopping(method);
        // The load REPLACES the session's entry, so it replaces its MCP servers
        // too: whatever an earlier `session/new`/`session/load` on this connection
        // started for this id is stopped, and this request's list is started.
        bindSessionMcp(sessionId, requestId, parsedMcp, loaded.resolvedRoot);
        announceCommands(sessionId, requestId);
        // After a restart, or a release by the idle cap, continue on the model the
        // session was on, when it can run here (flow 288, T14).
        await restoreRecordedModel(loaded, requestId, method);
        refuseIfStopping(method);
        // A session this connection ran before keeps its mode, across a release
        // and reload too; otherwise the project's default.
        const mode = shellProfile ? bindShellSession(loaded, requestId, true) : undefined;
        onReplied(requestId, () => sessionSyncUpdates?.resend(sessionId));
        const configOptions = await configOptionsFor(sessionId, method);
        refuseIfStopping(method);
        const recovery = await recoveryMeta(loaded);
        refuseIfStopping(method);
        enforceIdleCap();
        return { ...(mode !== undefined ? { modes: acpModeState(modeOf(sessionId)) } : {}), configOptions, ...recovery };
      } catch (error) {
        abandonOpen(sessionId);
        throw error;
      } finally {
        opening.delete(sessionId);
        // A follow-up that arrived while the session was opening starts once this answer is out, not a retry later.
        followUpAfterOpen(sessionId);
      }
    });
  }

  /**
   * Shell profile: `session/load` of a session this connection already holds
   * (live sessions, r04). Nothing is rebuilt — its mode, model, usage, shell
   * tasks, MCP set and hook runtime stay as they are, and the `mcpServers` this
   * request names are not started. Its transcript is replayed, its title, plan
   * and commands are sent again, and the reply carries its current mode and
   * config options. A failure leaves it held.
   */
  async function loadHeldSession(state: AcpSessionState, cwd: string, requestId: JsonRpcId): Promise<AcpLoadSessionResponse> {
    const method = ACP_AGENT_METHODS.sessionLoad;
    const sessionId = state.sessionId;
    // Same answer as a not-held load of an id from another project.
    if (resolveProjectRoot(storeCwd(cwd)) !== state.resolvedRoot) {
      refuse({
        code: JSON_RPC_ERROR_CODES.resourceNotFound,
        message: `Unknown ACP session: ${sessionId}`,
        data: { sessionId, cwd },
      });
    }
    touch(sessionId);
    return withSessionWork(sessionId, async () => {
      const capture = turnCaptures.get(sessionId);
      replayMarked(() => {
        // During a turn (the service's connection only): the history before it, then what the turn streamed so far;
        // what it streams from here reaches the app live.
        replayHistory(sessionId, capture === undefined ? state.history : state.history.slice(0, capture.historyLength));
        for (const update of capture?.updates ?? []) sendUpdate(sessionId, update);
        if (capture !== undefined && capture.dropped > 0) {
          sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: textBlock(`\n[${capture.dropped} earlier updates of this turn are not shown]\n`) });
        }
      });
      announceCommands(sessionId, requestId);
      bindShellSession(state, requestId, true);
      // A client that reloads a shared session shows the switch as it is.
      onReplied(requestId, () => hubShares.resend(sessionId));
      onReplied(requestId, () => sessionSyncUpdates?.resend(sessionId));
      const configOptions = await configOptionsFor(sessionId, method);
      const recovery = await recoveryMeta(state);
      refuseIfStopping(method);
      // The view that showed the session's open done cards may be gone; this one is asked.
      onReplied(requestId, () => {
        doneCards?.reopened(sessionId);
        limitCards?.reopened(sessionId);
      });
      return { modes: acpModeState(modeOf(sessionId)), configOptions, ...recovery };
    });
  }

  /**
   * `session/set_config_option` (flow 288, AC6). keryx has one option, the
   * model. Answered with the COMPLETE option list, as the spec requires. Not
   * refused while a turn runs: that turn keeps the model it started with.
   * `_meta.keryx.rememberModel: false` switches the session only: the choice is
   * not saved as the default for new sessions (a session opened for the
   * assistant chat runs on the chat's model).
   */
  async function handleSetConfigOption(params: unknown): Promise<AcpSetSessionConfigOptionResponse> {
    const method = ACP_AGENT_METHODS.sessionSetConfigOption;
    requireInitialized(method);
    refuseIfStopping(method);
    const obj = requireObjectParams(params, method);
    const sessionId = requireStringField(obj, "sessionId", method);
    const configId = requireStringField(obj, "configId", method);
    const value = obj["value"];
    if (typeof value !== "string" || value.length === 0) {
      refuse(invalidParams(`${method}: value must be a non-empty string`, { received: value }));
    }
    refuseIfOpening(method, sessionId);
    if (registry.get(sessionId) === undefined) {
      refuse({
        code: JSON_RPC_ERROR_CODES.resourceNotFound,
        message: `Unknown ACP session: ${sessionId}`,
        data: { sessionId },
      });
    }
    if (configId === ACP_THOUGHT_LEVEL_CONFIG_ID) {
      // Exactly `/reasoning <level>`: any level it takes, this session only, from the next turn. The option then
      // shows the level the model gets for it.
      if (!isReasoningEffortLevel(value)) {
        refuse(
          invalidParams(`${method}: unknown reasoning effort "${value}"; choose one of: ${REASONING_EFFORT_LEVELS.join(", ")}`, {
            configId,
            value,
            available: [...REASONING_EFFORT_LEVELS],
          }),
        );
      }
      touch(sessionId);
      if (setReasoningOverride(sessionId, value)) {
        // The terminal's notice: a model with its own default effort takes it again after a restart.
        const ownDefault = modelDefaultEffort(sessionModel(sessionId, method));
        if (ownDefault !== undefined) {
          sendUpdate(sessionId, {
            sessionUpdate: "agent_message_chunk",
            content: textBlock(`keryx: reasoning effort ${value} saved as the global default; after a restart this model's own default (${ownDefault}) applies.\n`),
            _meta: SYSTEM_NOTE_META,
          });
        }
      }
      return { configOptions: await configOptionsFor(sessionId, method) };
    }
    if (configId !== ACP_MODEL_CONFIG_ID) {
      refuse(
        invalidParams(
          `${method}: keryx has no config option "${configId}"; its options are "${ACP_MODEL_CONFIG_ID}" and "${ACP_THOUGHT_LEVEL_CONFIG_ID}"`,
          { configId },
        ),
      );
    }
    touch(sessionId);
    // Counted as work on the session, so the idle cap does not release it while its provider is built.
    const meta = typeof obj["_meta"] === "object" && obj["_meta"] !== null ? (obj["_meta"] as Record<string, unknown>)["keryx"] : undefined;
    const remember = !(typeof meta === "object" && meta !== null && (meta as Record<string, unknown>)["rememberModel"] === false);
    return withSessionWork(sessionId, async () => {
      await switchSessionModel(sessionId, value, method, false, undefined, remember);
      return { configOptions: await configOptionsFor(sessionId, method) };
    });
  }

  /** Shell profile: `_keryx/providers/*` and `_keryx/search_providers/*` (specification §3.9.3). */
  const providers = shellProfile
    ? createProvidersHandlers({
        ...options.providers,
        ...(options.providers?.configDir === undefined && options.shellConfigDir !== undefined ? { configDir: options.shellConfigDir } : {}),
        searchController: searchControllerFor,
        requireInitialized,
        notify: (method, params) => writeMessage(notificationMessage(method, params)),
        onProvidersChanged: refreshModelChoicesAfterProviderChange,
        newId: idSeq,
      })
    : undefined;

  /** Shell profile: `_keryx/hub_sessions`, `_keryx/hub_session_pull` — the sessions stored on the Team Hub, and the restore of one. */
  /**
   * Whether a pulled session's recorded model is one of this server's choices (owner decision 3 of the hub session
   * sync review): the launch model, or a choice of the listed models. With no model source, or a listing that fails
   * or does not arrive in time, nothing is known: the check throws, the restore keeps the recorded model, and
   * `session/load` names it if it cannot run it.
   */
  const isPulledModelConfigured = (recorded: SessionRecordedModel): Promise<boolean> => {
    const source = options.models;
    return isRecordedModelAChoice(recorded, {
      launch: launchChoice,
      ...(listedChoices !== undefined ? { listed: listedChoices } : source !== undefined ? { list: () => startListing(source) } : {}),
      timeoutMs: modelListTimeoutMs,
    });
  };
  const hubSessions = shellProfile
    ? createHubSessionsHandlers({ isModelConfigured: isPulledModelConfigured, ...options.hubSessions, requireInitialized, dataDir: options.dataDir, ...(pinnedProjectCwd === undefined ? {} : { pinnedCwd: pinnedProjectCwd }) })
    : undefined;

  /**
   * `$/cancel_request` (shell profile): the client no longer waits for a request. Only the Hub requests can be
   * stopped this way, and the stopped one still answers, as cancelled. A turn is stopped with `session/cancel`.
   */
  function handleCancelRequest(params: unknown): void {
    const requestId = typeof params === "object" && params !== null ? (params as Record<string, unknown>)["requestId"] : undefined;
    if ((typeof requestId === "string" || typeof requestId === "number") && hubSessions?.cancel(requestId) === true) return;
    // Not an error: the request may have answered a moment ago. The id is the client's text and is not repeated.
    options.logError(`acp: ${ACP_CANCEL_REQUEST_METHOD}: no request that can be cancelled is running under this id`);
  }

  const dispatcher = new AcpDispatcher(
    {
      requests: {
        [ACP_AGENT_METHODS.initialize]: (params) => handleInitialize(params),
        [ACP_AGENT_METHODS.sessionNew]: (params, context) => handleSessionNew(params, context.id),
        [ACP_AGENT_METHODS.sessionPrompt]: (params) => handleSessionPrompt(params),
        [ACP_AGENT_METHODS.sessionList]: (params) => handleSessionList(params),
        [ACP_AGENT_METHODS.sessionLoad]: (params, context) => handleSessionLoad(params, context.id),
        [ACP_AGENT_METHODS.sessionSetConfigOption]: (params) => handleSetConfigOption(params),
        [KERYX_ACP_EXTENSION_METHODS.info]: () => handleKeryxInfo(),
        // Every profile serves it (slice 7 removed the switch). A keryx older than 0.6.10 answers -32601, and a client then
        // goes by the live updates alone.
        [KERYX_REQUESTS_METHOD]: (params: unknown) => handleRequestStates(params),
        // Shell profile only: the editor profile keeps refusing it with -32601.
        ...(shellProfile
          ? {
              [ACP_AGENT_METHODS.sessionSetMode]: (params: unknown, context: { id: JsonRpcId }) => handleSetMode(params, context.id),
              [SIDE_QUESTION_METHOD]: handleSideQuestion,
              [KERYX_ACP_EXTENSION_METHODS.command]: (params: unknown) => handleKeryxCommand(params),
              [ACP_TELEGRAM_SESSION_METHOD]: (params: unknown) => handleTelegramSession(params),
              ...(profile === "assistant" ? { [KERYX_ACP_EXTENSION_METHODS.assistantAddressBook]: () => handleAddressBook() } : {}),
              ...(providers?.requests ?? {}),
              ...createRoutingHandlers({
                requireInitialized,
                ...(options.shellConfigDir === undefined ? {} : { configDir: options.shellConfigDir }),
                ...(pinnedProjectCwd === undefined ? {} : { pinnedCwd: pinnedProjectCwd }),
              }).requests,
              ...createTasksHandlers({
                requireInitialized,
                jobsOf: (sessionId) => {
                  const state = registry.get(sessionId);
                  return state === undefined ? undefined : jobsFor(sessionId, state.resolvedRoot);
                },
              }).requests,
              ...captureVoiceRecap(createVoiceRecapHandlers({
                requireInitialized,
                modelOf: (sessionId, method) => {
                  if (registry.get(sessionId) === undefined) return undefined;
                  refuseIfOpening(method, sessionId);
                  touch(sessionId);
                  return sessionModel(sessionId, method).binding;
                },
                work: withSessionWork,
                // Outside any turn: the session's total grows, and no turn's tally is touched.
                onUsage: (sessionId, usage) => {
                  sessionUsage.set(sessionId, addUsage(sessionUsage.get(sessionId) ?? NO_TOKENS, usage));
                },
                onModelCall: (sessionId, call) => spend.call(spendSession(sessionId, registry.get(sessionId)?.resolvedRoot ?? ""), call),
                ...(options.voiceRecapTimeoutMs === undefined ? {} : { timeoutMs: options.voiceRecapTimeoutMs }),
              })).requests,
              [SESSION_REVIEWS_METHOD]: handleSessionReviews,
              [SESSION_REVIEW_REQUEST_METHOD]: handleSessionReviewRequest,
              [KERYX_ACP_EXTENSION_METHODS.sessionFlags]: (params: unknown) => handleSessionFlags(params),
              [KERYX_ACP_EXTENSION_METHODS.sessionTrash]: (params: unknown) => handleSessionTrash(params),
              // Each is called with its request id (the dispatcher's context), by which `$/cancel_request` stops it.
              ...(hubSessions?.requests ?? {}),
              [KERYX_ACP_EXTENSION_METHODS.childSend]: (params: unknown) => handleChildSend(params),
              [KERYX_ACP_EXTENSION_METHODS.childStop]: (params: unknown) => handleChildStop(params),
              [KERYX_ACP_EXTENSION_METHODS.childLog]: (params: unknown) => handleChildLog(params),
              [KERYX_ACP_EXTENSION_METHODS.childResumeCommand]: (params: unknown) => handleChildResumeCommand(params),
            }
          : {}),
      },
      notifications: {
        [ACP_AGENT_METHODS.sessionCancel]: (params) => handleSessionCancel(params),
        // Shell profile only: the editor profile leaves it unhandled (logged, ignored).
        ...(shellProfile
          ? {
              [KERYX_ACP_EXTENSION_METHODS.sessionShown]: (params: unknown) => handleSessionShown(params),
              [KERYX_ACP_EXTENSION_METHODS.delegateExited]: (params: unknown) => handleDelegateExited(params),
              [ACP_CANCEL_REQUEST_METHOD]: (params: unknown) => handleCancelRequest(params),
              ...(profile === "assistant"
                ? {
                    [KERYX_ACP_EXTENSION_METHODS.assistantProjectReply]: (params: unknown) => handleProjectReply(params),
                    [KERYX_ACP_EXTENSION_METHODS.assistantIncomingUndelivered]: (params: unknown) => {
                      const id = (params as { id?: unknown } | null)?.id;
                      if (typeof id === "string") chatBridge?.undelivered(id);
                    },
                    [KERYX_ACP_EXTENSION_METHODS.assistantDesktopProjects]: (params: unknown) => handleDesktopProjects(params),
                    [KERYX_ACP_EXTENSION_METHODS.assistantProjectClient]: (params: unknown) => handleProjectClient(params),
                  }
                : {}),
            }
          : {}),
      },
    },
    {
      onUnhandledNotification: (method) => options.logError(`acp: unhandled notification ${method}`),
      onHandlerError: (method, error) =>
        options.logError(`acp: ${method} failed: ${error instanceof Error ? error.message : String(error)}`),
    },
  );

  const handleOutcome = (outcome: AcpDispatchOutcome): void => {
    if (outcome.kind === "reply") {
      writeMessage(outcome.message);
      const key = replyKey(outcome.message.id);
      const after = afterReply.get(key);
      if (after !== undefined) {
        afterReply.delete(key);
        // Only a SUCCESS reply has a session to report on. (A handler that
        // registers work and then fails — `session/new` awaiting its model
        // list, say — must not announce a session the client was refused.)
        if (!("error" in outcome.message)) {
          for (const work of after) work();
        }
      }
      return;
    }
    if (outcome.kind === "incoming-response") {
      // A `session/request_permission` answer arrives here. The pending table
      // owns it; anything it does not claim is unsolicited or duplicate and is
      // reported rather than dropped.
      if (!clientRequests.resolve(outcome.message)) {
        options.logError(`acp: unexpected response with no pending request: ${JSON.stringify(outcome.message)}`);
      }
    }
  };

  /**
   * Lines are STARTED in order and AWAITED separately.
   *
   * This loop used to `await` each line's dispatch before reading the next
   * one, which was fine while every handler answered out of its own state. It
   * deadlocks the moment keryx asks the client something: `session/prompt`
   * blocks on `session/request_permission`, whose answer is the NEXT LINE ON
   * STDIN — a line a loop parked inside the prompt handler will never read.
   *
   * Handlers still START in wire order: `handleLine` runs synchronously into
   * the handler body (through `handleMessage` -> `handleRequest` ->
   * `handler(...)`), and `session/new` — whose only `await` (the model list)
   * comes AFTER the session is registered — has finished registering it
   * before the next line is even decoded; its reply may then wait on that
   * list. A handler that SUSPENDS no longer suspends the reader with it, so
   * two handlers that both suspend can FINISH in either order. A handler whose
   * effects must keep arrival order across its own suspension has to order
   * them itself: `_keryx/session_flags` waits for another process's lock, and
   * the store queues this process's writes to one session so they apply in
   * the order they arrived. JSON-RPC ids carry the correlation, so replies
   * may land in completion order.
   */
  const inflight = new Set<Promise<unknown>>();
  /**
   * A turn no request of the client started. The end of the connection waits for it like for the client's own prompt, so
   * it is saved before its session is released.
   */
  function tracked<T>(turn: Promise<T>): Promise<T> {
    inflight.add(turn);
    void turn.finally(() => inflight.delete(turn)).catch(() => undefined);
    return turn;
  }
  const dispatch = (line: string): void => {
    const task = dispatcher.handleLine(line).then(handleOutcome, (error: unknown) => {
      // `handleLine` is documented as total, so this is a floor, not a path.
      options.logError(`acp: dispatch failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    inflight.add(task);
    void task.finally(() => {
      inflight.delete(task);
    });
  };

  const framer = new AcpLineFramer();
  const readLoop = async (): Promise<void> => {
    for await (const chunk of options.input) {
      let lines: string[];
      try {
        lines = framer.push(chunk);
      } catch (error) {
        options.logError(`acp: framing error: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      for (const line of lines) {
        dispatch(line);
      }
    }
    for (const line of framer.flush()) {
      dispatch(line);
    }
  };

  // `shutdown` (flow 287): the CLI aborts it on SIGTERM/SIGINT — editors stop
  // an agent by signalling it far more often than by closing its stdin. A
  // pending `for await` over stdin cannot be interrupted, so the loop is RACED
  // against the abort instead of waiting for a line that will never come.
  const shutdown = options.shutdown;
  const shutdownRequested = new Promise<"shutdown">((resolve) => {
    if (shutdown === undefined) return;
    const begin = (): void => {
      // Synchronously, in the abort itself: no line dispatched after this
      // point can start session work (`refuseIfStopping`).
      stopping = true;
      resolve("shutdown");
    };
    if (shutdown.aborted) begin();
    else shutdown.addEventListener("abort", begin, { once: true });
  });

  /** Abort every running turn because the process ends; one the operator had stopped already stays a stopped one. */
  const cutTurnsShort = (): void => {
    for (const turn of activeTurns.values()) {
      if (!turn.cancelled) turn.interrupted = true;
      turn.cancelled = true;
      turn.controller.abort();
    }
  };

  // What every session still held is ended with (its `SessionEnd`). A read
  // loop that throws ends them as a closed connection.
  let endReason = "connection-closed";
  try {
    const ended = await Promise.race([readLoop().then(() => "eof" as const), shutdownRequested]);
    inputEnded = true;

    // Input has ended (or the process is being stopped): no answer can arrive
    // any more. Every question still open settles as a denial NOW rather than
    // waiting on a pipe that is closed — that is the difference between a turn
    // that finishes refusing a tool call and a process that hangs holding one.
    sideQuestions.close();
    clientRequests.close("the client closed the connection before answering");
    // Nobody reads a Hub list or restore any more: each stops and answers as cancelled, so neither wait below
    // lasts as long as its deadline, and a request dispatched from here on asks the Hub nothing.
    hubSessions?.close();
    if (ended === "shutdown") {
      // Stopping: every running turn is aborted the way `session/cancel`
      // aborts one, and waited for — briefly — so it unwinds and persists
      // while its session is still held (PR #1213 review logic-w8
      // LOGIC-W8-001). The process is about to exit, so the wait is bounded.
      cutTurnsShort();
      for (const runs of sessionExternalRuns.values()) {
        runs.stop("keryx acp is shutting down");
        runs.dispose();
      }
      for (const children of sessionChildChannels.values()) inflightChildRelease(children);
      await within(Promise.allSettled([...inflight]), SHUTDOWN_TURN_GRACE_MS);
    } else {
      // Shell profile: nobody is left to watch a turn, and a trust or auto
      // turn would keep acting unattended. Aborted the way a Stop aborts it,
      // then drained below so it still unwinds and replies.
      if (shellProfile) {
        cutTurnsShort();
        for (const runs of sessionExternalRuns.values()) {
        runs.stop("the client closed the connection");
        runs.dispose();
      }
        for (const children of sessionChildChannels.values()) inflightChildRelease(children);
      }
      // A turn started before the close still has a response to write, and the
      // stream it writes to is still open. Draining is what makes the denial
      // observable to the client instead of dying with the process.
      while (inflight.size > 0) {
        await Promise.allSettled([...inflight]);
      }
    }
    endReason = ended === "shutdown" ? "shutdown" : "connection-closed";
  } finally {
    stopping = true;
    // Again for a read loop that threw before the close above.
    hubSessions?.close();
    sideQuestions.close();
    providers?.close();
    chatBridge?.close();
    // Stops tailing the request journal; the records stay in the journal for the next process.
    doneCards?.dispose();
    limitCards?.dispose();
    requestBridge.dispose();
    // Flow 306 (W6, T15): ACP advertises no `session/close` (see the
    // `SharedMcpSet` doc comment above) — the connection itself is the only
    // boundary every session this process created actually has. The same
    // per-session teardown the shell profile's idle cap runs gives their leases back
    // (synchronously, so a shell can resume them), sweeps their shell tasks,
    // and fires each hook runtime's `SessionEnd` once — never awaited past its
    // own hook timeouts (`fire()`'s own contract).
    const held = new Set([...registry.ids(), ...shellHooksBySession.keys()]);
    const teardowns = [...held].map((sessionId) => teardownSession(sessionId, endReason));
    teardowns.push(hubShares.closeAll());
    unsubscribePlans();
    sessionSyncUpdates?.close();
    // Flow 287, AC3: every MCP server process this connection started is
    // stopped, and AWAITED — on a clean end of input, on a read loop that
    // throws, and on `shutdown`. Returning first would orphan the children.
    // Shell profile: the same for every shell task its sessions started
    // (including teardowns the idle cap started), and for keryx's own configured
    // MCP servers.
    await Promise.allSettled([
      closeAllMcp(),
      ...teardowns,
      ...releasing,
      ...[...sessionJobs.values()].map((jobs) => jobs.sweepAll()),
      ...[...keryxMcpRuntimes.values()].map((runtime) => runtime?.close()),
    ]);
  }
}

/**
 * keryx shell's saved provider/model (`auth.json`, what `rememberAcpModel` writes): the model every project session
 * starts on unless it is switched. There is no per-project model setting; this one is the user's, shared by all projects.
 */
function savedShellModel(configDir: string | undefined): string | undefined {
  const { provider, model } = loadShellConfig(configDir);
  return typeof provider === "string" && provider.length > 0 && typeof model === "string" && model.length > 0 ? acpModelValue(provider, model) : undefined;
}
