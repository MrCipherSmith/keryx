import { issueShellSource, startIssueSessionActivity } from "../session/issues/runtime";
import { executePlanCommand } from "../session/commands/plan-command";
import { startShellStateExports } from "../session/shell-state-exports";
import { createHash } from "node:crypto";
import { applyRuntimeSwitchToSlate } from "../session/runtime-switch";
import { requestSessionInterrupt } from "../session/commands/session-control";
import { startShellStartupTrace } from "../lib/shell-startup-trace";
import { replayPreservationOutbox, replayProjectPreservationOutboxes } from "../sac/service";
import { createShellFinalizer, preservationProgress, type ShellFinalizationResult } from "../session/shell-finalizer";
import { emitSessionSyncSignal } from "../session/sync/signal";
import { hubApprovalAnswerable, hubApprovalKindEligible } from "../lib/hub-machine/approval-policy";
import { cachedByFile } from "../lib/file-keyed-cache";
import { hubSessionLink } from "../session/sync/hub-link";
import { SESSION_SYNC_STATE_FILE } from "../session/sync/state";
import { storedCopyOf } from "../session/sync/stored-copy";
import { sessionSyncNoticesSlot } from "../session/sync/status";
import { attachFullScreenSyncNotices } from "./session-sync-notices";
import { fetchOpenAiCodexModels } from "../commands/subscription-models";
import { resetOperatorDenials } from "../review/review-system";
import { executeReasoningCommand } from "../session/commands/reasoning";
// OpenTUI interactive agent shell (flows 060 skeleton + 061 chrome parity).
//
// A new IO implementation of the existing `AgentIO` hook surface (src/commands/
// agent.ts): it renders into an OpenTUI transcript and drives `runAgentTurn` from
// a `split-footer` composer (a fixed footer input over a scrolling main region). Chrome parity with the readline shell: assistant text →
// one sibling renderable per markdown segment, styled by the worker-free
// `markdownToChunks` (the native `MarkdownRenderable` is deliberately NOT used —
// flow 109 decision D-2); `● keryx` role header; `⚙ tool(args)` (via the pure
// `summarizeToolArgs`); collapsed tool output (`collapseToolOutput`); reasoning
// as a bounded `▸ thought (n lines)` block. The deterministic driver and the
// pure helpers are unchanged. Gutter = the transcript box `padding`.
//
// Usage is rendered TWICE, on purpose, because the two readings answer different
// questions. `createTuiAgentIo.onUsage` appends the per-turn `↑in ↓out tokens`
// transcript line flow 050 shipped — what THIS turn cost, the point of a metered
// provider — and `attachUsageIo` WRAPS that hook (it does not replace it) to add
// the cumulative header + sidebar counter, which tracks the context budget across
// the session. `launchTuiAgentShell` used to ASSIGN `io.onUsage`, which deleted
// the per-turn line from the running shell while leaving its code in place and
// apparently working; that was gap G-1 in the feature-parity checklist, now
// closed. Assigning the hook again would silently reopen it.
//
// The working directory the agent acts on is the sidebar `Directory` panel
// (`mountCwdPanel`), shortened to the sidebar's fixed 26-column text budget by
// the pure `shortenCwd`. It was absent from the TUI entirely — gap G-2, also
// closed: an agent holding `shell_exec` acts on a directory, and the operator
// approving that command has to be able to see which one.
//
// Since flow 112 the LAYOUT itself is not built here: `launchTuiAgentShell`
// mounts `createShellChrome` (./shell-chrome) and keeps only what knows what a
// tool is — approval, ask_user, the worker fleet, side workers, the wiki-enrich
// pre-router, the block registry/nav and the `runAgentTurn` call site. The chat
// driver mounts the same chrome, so the two surfaces cannot drift apart.
//
// `@opentui/core` is an OPTIONAL dependency (ADR-0005) loaded ONLY via a dynamic
// `import()` — never a top-level import (keryx's zero-`dependencies` floor + lazy
// optional-import guard, src/capability/no-optional-imports). `launchTuiAgentShell`
// is defensive: it returns `false` (caller falls back to the readline shell)
// whenever there is no TTY, the package is absent, or the renderer fails to init.
import { describeAutomaticReviewMode } from "../commands/automatic-review";
import type { AgentDeps, AgentIO } from "../commands/agent";
import { beginRewindableTurn } from "../commands/rewindable-turn";
import { sessionTurnMarker } from "../lib/session-turn-mark";
import {
  agentCompactAt,
  agentContextWindow,
  describeReasoningEffortSource,
  describeRoundLimit,
  isReasoningEffortLevel,
  REASONING_EFFORT_LEVELS,
  resolveAgentMaxOutputTokens,
  resolveMaxAutoWake,
  runAgentTurn,
  scrubControlNonceFromHistory,
} from "../commands/agent";
import { runModelTurn } from "../harness/provider/single-turn";
import { buildNextStepPrompt, NextStepSuggestionGate, sanitizeNextStepSuggestion } from "./next-step-suggestion";
import { buildApprovalContext } from "../commands/agent-approval-context";
import { buildDoctorReport, formatDoctorReport } from "../commands/doctor";
import {
  closeSlateSession,
  detachSlateSession,
  mintTimestampAttemptId,
  type SlateSessionRef,
} from "../session/slate-lifecycle";
import { runGoalCommand } from "../commands/goal-command";
import { spawnSync } from "node:child_process";
import { join as joinPath } from "node:path";
import { createMetaprojectAdapter } from "../harness/tool/metaproject-adapter";
import type { MetaprojectPort } from "../harness/tool/metaproject-port";
import type { NormalizedMessage, NormalizedUsage, ProviderDescription } from "../harness/provider/types";
import { estimateRequestTokens } from "../harness/provider/context-guard";
import packageJson from "../../package.json" with { type: "json" };
import { isAcCommand, isFlowsCommand, openFlows } from "./flow-inspector";
import { isProductCommand, openProduct } from "./product-open-surface";
import { loadReviewDepth } from "./review-panel";
import { isReviewLayersCommand, isReviewParityCommand, isReviewReadinessCommand, isReviewsCommand, mountReviewsPanel, openReviews, renderReviewLayersText, renderReviewParityText, renderReviewReadinessText, type ReviewsPanelHandle } from "./reviews-inspector";
import { permissionsSlashText } from "../commands/permissions-command";
import {
  loadPosture,
  postureLines,
  postureSidebarText,
  REMOTE_POLICY_COMMAND,
  remotePolicyText,
  type RemotePolicyDeps,
} from "../commands/remote-policy-command";
import { openPermissions, PERMISSIONS_COMMAND } from "./permissions-inspector";
import { approvalCauseLine, causeOfMeta, type ApprovalCause } from "../commands/approval-cause";
import { describeApprovalForTopic, mirrorUndeliveredNote, operatorCardTooLongForTopic, RemoteBridge, type RemoteStatus, TG_SOURCE } from "../remote/shell-bridge";
import type { LiveShellShare } from "../lib/hub-machine/live-shell-share";
import { liveShellLimits, type LiveShellContext, type LiveShellDecision, type LiveShellUsage } from "../remote-control/live-shell";
import { menuDecisionHost, menuToolInput, publishMenuDecision } from "../lib/menu-decisions";
import { SHELL_TOOL_NAMES } from "../lib/shell-tool-names";
import { exportCallerSession } from "../lib/caller-session";
import { MAX_APPROVAL_TIMEOUT_MS } from "../remote/protocol";
import { BUSY_REASON } from "../remote/command-gateway";
import { historyArgsOf, NEW_SESSION_ENTRY, sessionEntryOf } from "../remote/history-host";
import { appendConversationPreview, isHistoryShortcut, openHistoryModal } from "./history-modal";
import { historySnapshot } from "./history-reader";
import type { CommandOutcome } from "../remote/command-router";
import { ChannelsClient } from "../remote/channels-client";
import {
  type ChannelsPanelHandle,
  isChannelsCommand,
  loadChannelsSnapshot,
  mountChannelsPanel,
  openChannels,
  parseChannelsArgs,
} from "./channels-surface";
import {
  isRemoteControlCommand,
  commandEchoText,
  hubShareMessages,
  hubShareOpenFailure,
  hubShareUsage,
  labelTelegramLine,
  mountRemotePanel,
  openRemoteControl,
  parseHubShareCommand,
  parseRemoteControlArgs,
  type HubShareAction,
  type RemotePanelHandle,
  TG_ECHO_MARKER,
} from "./remote-control-surface";
// Flow 328, AC7: the modal's `c` key and `/ac` both run the SAME check the
// CLI does — no separate TUI-only Jev path. Never triggered automatically;
// only on an explicit key press.
import { runCheckAc } from "../commands/flow-check-ac";
import { mountOpsSidebar, routeOpsCommand, type OpsSidebar } from "./ops-sidebar";
import { describeDetachedRuns } from "./trigger-run-now";
import { mountApprovalsSidebar, routeApprovalsCommand, type ApprovalsSidebar } from "./approvals-sidebar";
import { intakeConfiguredSync, mountIntakeSidebar, routeIntakeCommand, type IntakeSidebar } from "./intake-surface";
import { mountDecisionsSidebar, routeDecisionsCommand, type DecisionsSidebar } from "./decisions-surface";
import type { DockRace } from "./approval-mirror";
import { OperatorConfirmationLog, askUnmirroredCard, confirmationLines as operatorConfirmationLines, raceMirroredCard, remoteApproval } from "./operator-confirmations";
import { mountResearchSyncPanel, type ResearchSyncPanelHandle } from "./research-sync-panel";
import { mountExternalDiffSidebar, routeExternalDiffCommand, type ExternalDiffSidebar } from "./external-diff-sidebar";
import { mountAutoReviewSidebar, routeAutoReviewCommand, type AutoReviewSidebar } from "./autoreview-surface";
import { mountSchedulesSidebar, routeSchedulesCommand, type SchedulesSidebar } from "./schedules-sidebar";
import { CTRL_C_EXIT_HINT, createCtrlCPolicy } from "./ctrl-c-policy";
import { classifyBusyDispatch } from "./busy-dispatch";
import { formatDuration } from "./duration-format";
import { debugEvent } from "./debug-log";
import {
  createSplashLifecycle,
  mountEmptyTranscriptSplash,
  mountStartupIndicator,
  playBootAnimation,
  type SplashLifecycle,
} from "./boot-animation";
import {
  catchUpItems,
  loadInspectorCatchUp,
  loadInspectorFlows,
  loadInspectorSlates,
  loadInspectorWorkspace,
  loadInspectorWorkspaces,
  type SlateInspectorItem,
  type WorkspaceInfo,
} from "./inspector-sources";
import { isWorkspaceCommand, openWorkspace } from "./workspace-inspector";
import { isReviewCommand, openReview } from "./review-inspector";
import { openRouting, loadRoutingProviders, ROUTING_COMMAND } from "./routing-inspector";
import {
  createConnectedProvidersCache,
  createRemoteDeviceLogin,
  NO_CREDENTIAL_TEXT,
  type ProviderProbeOutcome,
  type RemoteDeviceLogin,
  testProviderForRemote,
} from "./remote-provider-hooks";
import { externalRunCall, recordSpend } from "../assistant/spend-ledger";
import type { ModelCallListener } from "../harness/provider/model-call-meter";
import { estimateTurnCostUsd } from "../harness/routing/turn-cost";
export { estimateTurnCostUsd } from "../harness/routing/turn-cost";
import type { ProfileRefreshSummary } from "../harness/routing/model-profile";
import { appendTaskCostRecord } from "../harness/routing/task-cost";
import { isCiTriageCommand, openCiTriage } from "./ci-triage-inspector";
import { isConformCommand, openConform } from "./conform-inspector";
import { loadConformSetup, runConformForTarget } from "./conform-source";
// flow 330/332: registration only — everything else lives in
// jev-rules-command.ts/jev-risk-command.ts/jev-scenarios-command.ts, so no
// other flow's concurrent work collides with any of them.
import { isJevRulesCommand, runJevRulesForShell } from "./jev-rules-command";
import { isJevRiskCommand, runJevRiskForShell } from "./jev-risk-command";
import { isJevContractCommand, runJevContractForShell } from "./jev-contract-command";
import { isJevTriageCommand, runJevTriageForShell } from "./jev-triage-command";
import { isJevScenariosCommand, runJevScenariosForShell } from "./jev-scenarios-command";
// flow 333: registration only — everything else lives in
// jev-docs-command.ts/jev-comments-command.ts so flow 326/330's concurrent
// work never collides with either.
import { isFlowOriginCommand, runFlowOriginForShell } from "./flow-origin-command";
import { isStaledocsCommand, runStaledocsForShell } from "./jev-docs-command";
import { isOpencommentsCommand, runOpencommentsForShell } from "./jev-comments-command";
import { loadCiTriageList, runCiTriageForItem } from "./ci-triage-source";
import { isTurnGuardCommand, openTurnGuard, TURN_GUARD_COMMAND } from "./turn-guard-inspector";
import { isRewindCommand, openRewind } from "./rewind-inspector";
import { applyRewind, type RewindMode } from "../rewind/apply";
import { createRewindRecorder, rewindDisabledByEnv } from "../rewind/recorder";
import { createTurnGuardCollector, insertTurnGuardResult, runTurnGuard, type TurnGuardResult } from "./turn-guard-source";
import { isJevProfileCommand, openJevProfile } from "./jev-profile-inspector";
import { applyRecommendedJevProfileForShell, readJevProfileForShell, toggleJevProfileKeyForShell } from "../commands/review-jev-profile";
import { renderTurnGuardNoticeLine } from "../review/turn-guard";
import {
  renderRoutingFallbackLine,
  renderRoutingSidebarValue,
  renderRoutingTagLine,
  runRoutingClassifierForTurn,
  type RoutingClassifierTurnResult,
} from "./routing-classifier-source";
import { isRouteCommand, ROUTE_COMMAND } from "./route-command";
import type { RoutingCategory } from "../harness/routing/table";
import type { RoutingCapability } from "../harness/routing/routing-request";
import { createMeteredRoutingProvider } from "../harness/routing/routing-provider";
import { prepareRoutingCandidate } from "../harness/routing/routing-execution";
// Flow 346: the EXTERNAL switch's `/external on|off` command + status line —
// no modal (see the flow's own AC8 scope note); the sidebar row and bare
// status text are rendered from `external-command.ts`.
import {
  EXTERNAL_COMMAND,
  isExternalAgentsCommand,
  isExternalCommand,
  renderExternalSidebarValue,
  renderExternalStatusLines,
  runExternalAgentsCommand,
} from "./external-command";
import { isRenderingCommand, runRenderingCommand } from "./rendering-command";
import { isRefSlashCommand, runRefSlashLine } from "../commands/ref";
import { isNotesCommand, isTrailCommand, runNotesCommand, runTrailCommand } from "./working-memory-command";
import { isAssistantCommand, runAssistantCommand } from "./assistant-command";
import { isDiagCommand, maybeDumpOnInterrupt, runDiagCommand } from "./diag-command";
import { resolveExternalSetting, writeUserExternalSetting, type ResolvedExternalSetting } from "../lib/external-switch";
import { loadExternalProvidersConfig } from "../lib/external-providers";
import { resolveJevApiKey } from "../harness/decision/jev-client";
// flow 343: the Jev EDIT GUARD's `/editguard` modal — everything else
// (the CLI hook, the config/log I/O) lives in
// `../commands/review-jev-edit-guard.ts`/`../review/jev-edit-guard*.ts`.
import {
  EDIT_GUARD_COMMAND,
  isEditGuardCommand,
  loadEditGuardStatus as loadSharedEditGuardStatus,
  openEditGuard,
  renderEditGuardSidebarValue,
  type EditGuardStatusSnapshot,
} from "./jev-edit-guard-inspector";
import { writeJevEditGuardEnabled } from "../review/jev-edit-guard-config";
// flow 461: the project rules/implementation context line and `/projectctx` modal.
import { writeProjectContextEnforcement } from "../gdskills/project-context-config";
import { loadProjectContextStatus, type ProjectContextStatus } from "../gdskills/project-context-status";
import {
  PROJECT_CONTEXT_CONFIG_REFUSAL,
  createProjectContextFeed,
  isProjectContextCommand,
  openProjectContext,
  parseProjectContextCommand,
  renderProjectContextSidebarValue,
} from "./project-context-inspector";
import { acceptProposalViaShell, declineProposalViaShell } from "./review-accept";
import { isMcpToolsCommand, openMcpTools } from "./mcp-inspector";
import {
  buildConsumerModel,
  isMcpConsumerCommand,
  openMcpConsumer,
} from "./mcp-consumer";
import { projectConfigFile, userConfigFile } from "../mcp-servers/store";
import {
  APPROVAL_ALLOW_ID,
  catalogDestructiveResolver,
  catalogFingerprintResolver,
  catalogResolver,
  catalogTrustStaleness,
  describeUseToolApproval,
  destructiveTrustNotices,
  mcpDockVerdict,
  mcpTrustOffered,
  isMcpToolCall,
  MAX_ARGUMENT_CHARS,
  parseMcpTrustCommand,
  runMcpTrustCommand,
  summariseUseToolApproval,
  TRUSTED_MARKER,
  untrustedOriginNotices,
} from "../mcp-servers/approval-render";
import { installMcpClient, mcpClientStatus, mcpRuntimeIds, uninstallMcpClient } from "../mcp/client-config";
import { makeCommandRunner } from "../harness/tool/builtin/shell-exec-tool";
import { readSlate } from "../session/slate";
import {
  buildSessionInfoSnapshot,
  formatSessionInfoText,
  isSessionInfoCommand,
  openSessionInfo,
} from "./session-info";
import { smallActionButton } from "./action-button";
import { formatModalFooter, openModal, type ModalChrome, type ModalFooterAction, type ModalHandle } from "./modal-host";
import { openHelpModal } from "./help-modal"; // flow 303 AC6: the grouped, tabbed `/help` modal
import { openSetupModal } from "./setup-modal";
import { ownKeryxPrefix, runSetupSteps } from "./setup-run";
import { parseSetupArgs } from "../commands/setup-guide";
import { helpFirstRunShown, markHelpFirstRunShown, resolveFirstRunHelp } from "./help-first-run"; // flow 303 AC8
import { connectedMessage, createDefaultSearchProviderController, describeConnectionFailure } from "../harness/search";
import type { SearchProviderController, SearchProviderDescriptor, SearchProviderId } from "../harness/search";
import type { SearchFieldDescriptor } from "../harness/search/types";
import {
  commandsForMode,
  describeUnavailableCommand,
  removedCommandHint,
  filterCommands,
  findAgentCommand,
  HISTORY_COMMAND,
  isHistoryCommand,
  parseDelegateCommand,
  parseDemoteCommand,
  renderCommandHelp,
} from "../commands/agent-commands";
import { routeSharedSubcommandLine } from "../commands/shell-subcommand-route";
// Flow 266 (AC8): the demote EFFECT lives with the registry so both shells
// dispatch into one rule rather than growing two.
import { demoteTask } from "../harness/tool/builtin/background-job-registry";
import { runTasksCommand } from "./tasks-command";
import { formatUsageLine, formatUsageTable, usageFooterSegments } from "./usage-format";
import { createTurnUsage, installTurnUsageSink } from "./turn-usage";
import { createUsageTracker } from "./usage-tracker";
import {
  applyThemeId,
  formatThemeList,
  getTheme,
  getThemeId,
  loadPersistedThemeId,
  parseThemeId,
  persistThemeId,
  themeLabel,
  type ThemeId,
} from "./theme";
import { runSettingsCommand, settingsOpenDecision } from "./settings-actions";
import { isSettingsCommand, openSettings, settingsSidebarHint } from "./settings-modal";
import { isQuickStartCommand, quickStartAcceptedLine, resolveQuickStartSender } from "./quick-start-command";
import { createQuickStartForm, createQuickStartMemory } from "./quick-start-form";
import { openQuickStart } from "./quick-start-modal";
import { buildSettingsRows, type SettingRow } from "./settings-model";
import { loadSettingsSnapshot } from "./settings-state";
import { boldChunk, dimChunk, roleChunk } from "./theme-text";
import { mountAskAnswerLine } from "./ask-user-transcript";
import { openThemePicker } from "./theme-picker";
import { openGamesModal } from "./games";
import { formatBalance, mountBalancePanel } from "./balance-panel";
import type { DetectedProvider } from "../commands/select";
import type { ModelsFailure, ModelsResolveResult } from "../commands/providers";
import {
  MODELS_FETCH_TIMEOUT_MS,
  classifyProviderConnection,
  disconnectProvider,
  fetchOpenAiCompatModelsDetailed,
  formatProfileSummarySuffix,
  modelsFailureLine,
  modelsForCandidateKey,
  providerByName,
  connectionProviderByName,
  resolveModelsForPicker,
  sharedCredentialWarning,
  testProviderConnection,
} from "../commands/providers";
import { loadSessionLimits } from "../commands/model-limits";
import { withContextWindow } from "../harness/routing/session-capability";
import { reasoningCommandModelOf, reasoningCommandReport } from "../commands/reasoning-report";
import { loadModelProfileStatusRows } from "../commands/model-probe-hint";
import {
  describeCatalogStatus,
  formatCatalogAge,
  loadOrRefreshProviderCatalogFromDetected,
  loadProviderCatalogCache,
  type ProviderCatalog,
} from "../harness/provider-catalog";
import { collapseToolOutput, summarizeToolArgs } from "../lib/ui";
import { classifyDiffLine, summarizeSubmittedLine } from "../lib/md-blocks";
import { frameSubmittedLine, HC_PASTED_HEADER, hcTranscriptEcho, keyboardApprovalLine, looksLikeHcMessage } from "./hc-message";
import { extractPatchText } from "../lib/patch-risk";
import { collapseHome } from "../lib/statusbar";
import { selfAnsweredLine, terminalSafe } from "../lib/terminal-safe";
import { catalogAllows, catalogMethods, deviceCodeMethodLabel } from "../lib/oauth/catalog";
import { applyOAuthAccessToEnv, oauthAccessToken } from "../lib/oauth/grants";
import { loginDeviceCode } from "../lib/oauth/login";
import { openVerificationUrl } from "../lib/oauth/open-url";
import { envWithSavedApiKeys, loadShellConfig, noteSavedCredentialEnv, saveApiKey, routedProviderBaseUrl, saveProviderBaseUrl, saveShellConfig, updateShellConfig } from "../lib/shell-config";
import { saveCustomCompatProvider } from "../lib/provider-config";
import { codexAccountOption, isFurtherAccount, nextAccountId, providerAccountName, providerTypeOf, setProviderAccountKey, validateAccountName } from "../lib/provider-accounts";
import {
  customProviderAccountRefusal,
  isEndpointLockedType,
} from "../lib/provider-account-rules";
import {
  accountRowLabel,
  addAccountOfferTypes,
  addAccountRow,
  addAccountRowType,
  canRenameAccount,
  finishAddAccount,
  hasConnectCredential,
  heldApiKey,
  lazyNewAccount,
  loadAccountIndex,
  newAccountNameOption,
  newAccountRow,
  renameAccountForConnect,
  stepConnectRowAction,
  type AccountIndex,
  type ConnectRowAction,
  type AddAccountResult,
  type LazyNewAccount,
} from "./provider-accounts-flow";
import {
  allowShellPattern,
  parseShellExecCommand,
  shellPermissionsFingerprint,
  shellPermissionsPath,
  suggestShellPatterns,
} from "../lib/shell-permissions";
import { evaluateShellApproval } from "../commands/shell-approval";
import {
  evaluateTelegramShellApproval,
  formatModeInForce,
  modeAutoApprovalAudit,
  modeInForce,
  type ModeInForce,
  type RememberOffer,
  savedRuleAutoApprovalAudit,
} from "../remote/telegram-permission";
import { describeElicitationPrompt, MCP_ELICITATION_TOOL_PREFIX } from "../mcp-client/elicitation";
import { getProjectPermissionMode, setProjectPermissionMode } from "../lib/permission-mode-config";
import {
  DEFAULT_PERMISSION_MODE,
  isPermissionMode,
  PERMISSION_MODES,
  type PermissionMode,
} from "../commands/permission-mode";
import { isWikiEnrichIntent, planWikiEnrich, wikiEnrich } from "../wiki/enrich";
import {
  settleForegroundOperation,
  createForegroundAgentIoFacade,
  createForegroundForceHandoff,
  createForegroundOperationOwner,
  finalizeWikiForegroundOperation,
  forceForegroundQueueItem,
  withTurnScopedIo,
  type ForegroundOperationToken,
  type TurnScopedIo,
} from "./foreground-operation";
import {
  compactSession,
  describeRemote,
  exportSessionMarkdown,
  findSession,
  isExternalRunSession,
  type SessionSummary,
  listSessions,
  persistCompacted,
  persistHistory,
  recordRemoteOff,
  recordRemoteOn,
  REMOTE_MARK,
  shortSessionId,
  type SessionHandle,
} from "../session";
import { REWIND_LEASE_REFUSAL } from "../rewind/history";
import { callDiagnostics } from "../lib/call-diagnostics";
import { LOST_LEASE_COMPACT_REFUSAL, LOST_LEASE_INPUT_NOTICE, needsLostLeaseNotice, openLeasedSession, SESSION_LEASE_LOST_REASON, SessionLeasedError, switchPreservedSession, whilePersisting } from "../session/lease";
import { SessionSwitchOwner, outgoingSessionGuard } from "./session-switch";
import { describeSkippedSession } from "../session/lease-choice";
import {
  createTuiLeaseHolder,
  leasedChoiceRequest,
  leaseStateLookup,
  type LeaseStateLookup,
  resolveLeasedStartup,
  toLeasedChoice,
  withLeaseMarker,
} from "./tui-session-lease";
import { DECISION_SOURCES } from "../decisions/service";
import { raceAskUser } from "./ask-user-race";
import type { DecisionDialog, JournalAskHost } from "../decisions/service";
import { askUserSessionId, journaledPick, lastAskUserDecisionId, setAskUserHost, setAskUserNotice } from "./ask-user-bridge";
import { createHerdrReporter, herdrStateFor } from "./herdr-report";
import { createAgentHostStatus } from "./agent-host-status";
import { createHerdrCoreReporter, createStatusWriter, type HerdrCoreAttention } from "./herdr-core-status";
import { ASK_USER_CANCEL, type AskUserAnswer } from "../harness/tool/builtin/ask-user-tool";
import { choicePasteDecision, setChoicePasteSink, showComposerChoice, showComposerChoiceDetailed, type ChoiceOption, type ComposerChoiceRequest, type ComposerChoiceResult } from "./composer-choice";
import { mountFilterList } from "./filter-list";
import { HUB_GROUP_PENDING, RESTORE_ANYWAY_CHOICE, mergeHubPickerOptions, repositoryMismatchChoice } from "./hub-session-picker";
import { chooseSessionWithHub } from "./hub-session-switch";
import { shellTurnOrigin } from "./hub-turn-origin";
import type { LiveShellTurnOrigin } from "../remote-control/live-shell-origin";
import { hubRestoreModelCheck } from "../commands/hub-restore-model";
import { mountSessionSwitcherList } from "./session-switcher-list";
import { hubPickerCheckout, type HubPickerGroup } from "../session/sync/hub-picker";
import { createShellChrome, createShellRenderer, selectThemeColors, SIDEBAR_TEXT_WIDTH, type ShellChrome } from "./shell-chrome";
import { createSidebarGeometry, type SidebarGeometry } from "./sidebar-geometry";
import { shellInnerColumns } from "./shell-frame";
import { collectRenderableText, mountSidebarCards, openSidebarCard, type SidebarSnapshot } from "./sidebar-cards";
import { workSidebarSnapshot, renderWorkInspector } from "./sidebar-work";
import {
  buildSideWorkerPrompt,
  buildSideWorkerSystemInstruction,
  isSideWorkerId,
  SIDE_WORKER_ID_PREFIX,
  sideWorkerLabel,
} from "./side-worker";
import type { QueuedMainQuestion, QueueWait } from "./main-queue";
import {
  describePendingCall,
  formatQueueListing,
  parseQueueCommand,
  removeMainQueueItem,
} from "./main-queue";
import { buildMainQueueHelp, buildMainQueueRow } from "./main-queue-view";
import { createTurnLoop } from "./turn-loop";
import type { AddNavAction, QueueNavAction } from "./queue-nav";
import { clampQueueNavIndex, stepAddNavAction, stepQueueNavAction, stepQueueNavIndex } from "./queue-nav";

import { setSubagentFleetListener } from "./subagent-bridge";
import { openSubagentInspector, paintSubagentSidebar } from "./subagent-inspector";
import { SubagentSessionStore } from "./subagent-session";
// Flow 176 T18 — the external-agent operator loop. Everything but the four call
// sites below lives in `external-operator.ts`; this file only constructs it,
// attaches it, routes a sidebar click and dispatches `/delegate`.
import { attachExternalOperator, delegateReport, type ExternalOperator } from "./external-operator";
import { openExternalInspector } from "./external-inspector";
import { setBackgroundJobListener } from "./job-bridge";
import { openJobInspector, paintBackgroundJobSidebar } from "./background-job-inspector";
import { getExecutionPlan } from "../session/execution-plan";
import { mountExecutionPlanPanel } from "./execution-plan-panel";
import { runScheduleSlashCommand } from "./schedule-command";
import { openExecutionPlanInspector } from "./execution-plan-inspector";
import { BackgroundJobStore, type BackgroundJobStoreHint } from "./background-job-session";
import { formatFleetSidebarWithPeers, MAIN_AGENT_ID, shortWorkerLabel, WorkerFleet, type FleetPeer, type FleetWorkerStatus } from "./worker-fleet";
import type { VersionCheckResult } from "../lib/version-check";
// Flow 273 (agent bus P2, T7): join/heartbeat/poll/leave all live in the
// surface-independent client; this file only wires status/activity in and
// renders what it hands back (specification §5.1, §5.2, §7.2).
import { joinBus, type BusClient } from "../bus/client";
import { makeBusErrorReporter } from "../bus/display";
import { listPresence } from "../bus/presence";
// Flow 274 (agent bus P3, T7; specification §5.3): delivery to the agent.
// `createBusInbox` and its drain contract are T5's (`../bus/inbox.ts`); this
// file only feeds `BusClient.onEvent` into one and, via
// `createBusWakeController` (review r1 F11 — the stateful wrapper around the
// pure `decideBusWake`), decides whether to start a turn for it.
import { createBusInbox, type BusInbox } from "../bus/inbox";
import {
  BUS_WAKE_CAPPED_NOTICE,
  busInboxFullNotice,
  createBusDropNotifier,
  createBusWakeController,
  // Flow 275 (agent bus P4, T7; specification §4.3, §5.2): the held→released
  // edge detector that drains the queue built up while a `turns` lease held
  // this instance — same shape `createBusWakeController` already uses.
  createLeaseHoldController,
  type BusDropNotifier,
  type BusWakeController,
  type LeaseHoldController,
} from "./bus-wake";
import { holderLivenessFrom, listActiveLeases } from "../bus/leases";
import { cursorAtStart, readEvents } from "../bus/log";
import { parseBusCommand } from "./bus-command";
// Flow 277 (P2): the join-adoption decision and onEvent/onPeers callbacks,
// extracted so they're unit-testable without a renderer (see `./bus-join.ts`).
import { buildBusJoinCallbacks, decideJoinAdoption } from "./bus-join";
import { leaveBusThenRelease, performSlateExit } from "./shell-exit";
import { openBus } from "./bus-panel";
// Flow 275 (agent bus P4, T7; specification §4.3, §7.2): pause leases — held
// turns, the status-bar banner, and `/bus pause|resume|override`.
// `PauseLeaseView` is T5's cached reader (`../bus/pause.ts`); this file only
// polls it (via `BusClient.leaseView()`) and reacts.
import type { PauseLeaseView } from "../bus/pause";
import {
  appendUserEcho,
  clearTranscriptChildren,
  createAssistantMessageStream,
  createBlockMount,
  createBlockNavController,
  createBlockRegistry,
  MAX_THOUGHT_LINES,
  type BlockState,
  type BlockViewOptions,
} from "./transcript-blocks";
import {
  formatReasoningBlockSummary,
  formatReasoningOneLiner,
  parseThinkDisplayMode,
  reasoningLivePreviewLines,
  resolveThinkDisplayMode,
  THINK_DISPLAY_MODES,
  type ThinkDisplayMode,
} from "./reasoning-display";

/** Result of a cheap git + gh lookup for sidebar metadata. */
interface SidebarRepoMetadata {
  branch?: string;
  prUrl?: string;
}

/**
 * Flow 173 F-003: `risk === "read"` alone is NOT the side-worker safety
 * boundary — `shell_job_kill` is intentionally `risk:"read"` (this flow's
 * FROZEN AC6: tool-budget classification only, not an approval/trust signal)
 * but it mutates state a side worker never approved: killing a job the MAIN
 * session started, through a live reference to the main session's own
 * `JobRegistry`. The side-worker deps builder below filters on `risk`, then
 * additionally excludes any tool named here — a small, explicit deny-list
 * (not a second risk tier) so a future read-risk-but-actually-mutating tool
 * has to be added here on purpose rather than silently inheriting
 * side-worker access via `risk === "read"` alone.
 *
 * This paragraph used to end "`shell_job_output` stays available — it is
 * genuinely read-only in effect." Flow 266 then added `shell_job_output` to
 * the list below, for the reason stated there: its cursor is implicit shared
 * state, so a side worker reading it consumes output the main session has not
 * seen. The sentence contradicted the list six lines under it until flow 277.
 */
export const SIDE_WORKER_DENIED_TOOL_NAMES: ReadonlySet<string> = new Set([
  "shell_job_kill",
  // Flow 266 (D-16, AC9). Two hazards a side worker must not have:
  //
  // `shell_task_kill` and `shell_task_wait` act on the MAIN session's tasks —
  // one ends them, the other blocks on them — and a read-only helper has no
  // business doing either.
  //
  // `shell_job_output` is subtler and is the reason this list exists rather
  // than a `risk === "read"` filter alone: its cursor is implicit shared state,
  // so a side worker reading it would consume output the main session has not
  // seen. `shell_task_output` stays available because its cursor is explicit
  // (`since`), and its side-worker copy is built with observer "side", so it
  // also cannot mark a task delivered and make the main session's notification
  // vanish.
  "shell_task_kill",
  "shell_task_wait",
  "shell_job_output",
  // Flow 274 (agent bus P3, T7): `bus_send` is ALSO `risk: "read"` (specification
  // §7.1, AC8) — a classifier choice about tool-budget accounting, not an
  // approval/trust signal (same FROZEN AC6 caveat as `shell_job_kill` above) —
  // but sending a real peer message under the MAIN session's own bus identity is
  // exactly the "read-risk-but-actually-mutating" hazard this list exists for. A
  // side worker answers a transient status question; it must never speak on the
  // session's behalf.
  //
  // review r1 F9: `bus_list` no longer reaches a side worker either — not
  // because it is unsafe (it genuinely is read-only), but because the side
  // worker's own `makeAgentDeps` call now passes no bus getter at all (see
  // that call site's own doc comment), so `bus_list`/`bus_send` are never
  // even built into `base.tools` for it to filter here. Named anyway, should
  // that ever change.
  "bus_send",
]);

/**
 * Flow 173 F-003 (P2 conversion, flow 277): the side-worker tools filter's
 * own predicate — `risk === "read"` AND not on {@link SIDE_WORKER_DENIED_TOOL_NAMES}
 * — extracted from `spawnSideWorker`'s inline `base.tools.filter(...)` so the
 * rule is a plain, unit-testable function instead of a source-text audit
 * reading the filter's call site (`tui-shell.test.ts`'s flow 173 F-003
 * block). Takes a narrow structural type — mirroring `InteractiveTool`'s
 * `definition.risk`/`definition.name` (`../commands/agent.ts`,
 * `../harness/tool/builtin/interactive-tools.ts`) — so this module stays free
 * of importing those types just for this one check.
 */
export function isToolAvailableToSideWorker(tool: { definition: { risk?: string; name: string } }): boolean {
  return tool.definition.risk === "read" && !SIDE_WORKER_DENIED_TOOL_NAMES.has(tool.definition.name);
}

/** Parse a GitHub remote URL into `owner/repo` (if possible). */
function parseGitHubRemote(remote: string): string | undefined {
  const trimmed = remote.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    try {
      const url = new URL(trimmed);
      if (url.hostname !== "github.com") {
        return undefined;
      }
      const [owner, repo] = url.pathname.split("/").filter(Boolean);
      if (!owner || !repo) {
        return undefined;
      }
      return `${owner}/${repo.replace(/\.git$/, "")}`;
    } catch {
      return undefined;
    }
  }

  const sshMatch = trimmed.match(/^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (sshMatch?.[1] && sshMatch[2]) {
    return `${sshMatch[1]}/${sshMatch[2].replace(/\.git$/, "")}`;
  }

  const sshUrlMatch = trimmed.match(/^ssh:\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (sshUrlMatch?.[1] && sshUrlMatch[2]) {
    return `${sshUrlMatch[1]}/${sshUrlMatch[2]}`;
  }

  return undefined;
}

function runGitText(args: string[], cwd: string): string | undefined {
  try {
    const proc = spawnSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 1200,
    });
    if (proc.status !== 0 || proc.error !== undefined) {
      return undefined;
    }
    const out = typeof proc.stdout === "string" ? proc.stdout.trim() : "";
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

function runGhJson(repo: string, branch: string, cwd: string): string | undefined {
  try {
    const proc = spawnSync("gh", ["pr", "view", branch, "--repo", repo, "--json", "url"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 1800,
    });
    if (proc.status !== 0 || proc.error !== undefined) {
      return undefined;
    }
    return typeof proc.stdout === "string" ? proc.stdout.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function resolveSidebarMetadata(
  cwd: string,
  git: (args: string[], cwd: string) => string | undefined = runGitText,
): SidebarRepoMetadata {
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"], cwd);
  if (branch === undefined || branch === "HEAD") {
    return {};
  }

  const remote = git(["config", "--get", "remote.origin.url"], cwd);
  const repo = parseGitHubRemote(remote ?? "");
  if (repo === undefined) {
    return { branch };
  }

  const rawPr = runGhJson(repo, branch, cwd);
  if (rawPr === undefined) {
    return { branch };
  }

  try {
    const parsed = JSON.parse(rawPr) as { url?: unknown };
    if (typeof parsed.url === "string" && parsed.url.length > 0) {
      return { branch, prUrl: parsed.url };
    }
  } catch {
    // fall through
  }
  return { branch };
}

/** A resolved provider/model selection. */
export interface TuiSelection {
  provider: string;
  model: string;
  baseUrl?: string;
}

export interface SelectProviderModelOptions {
  /**
   * When true, only providers considered "connected" are shown: OpenAI-compatible
   * providers with required keys present and successful live `/models` checks.
   */
  onlyConnected?: boolean;
  /** Test/injected fetch for provider validation; defaults to global fetch. */
  fetch?: typeof fetch;
  /** Test/injected environment for env-key checks; defaults to process.env. */
  env?: Record<string, string | undefined>;
  /**
   * Config directory the wizard persists into (base URL, API key). Defaults to
   * the operator's real one. Threaded so a test of this wizard cannot write to
   * the machine running it — `keryxConfigDir` only honours `XDG_DATA_HOME` on
   * Linux, so an env-var-only seam would still hit `~/.local/share/keryx` on a
   * developer's Mac.
   */
  configDir?: string;
  /**
   * `onlyConnected` only (flow 304, AC7): called synchronously right after a
   * successful Disconnect, before the row disappears from the list — so the
   * `/connect` command handler can tell whether the just-disconnected
   * provider was the CURRENT session's active one and print the "session
   * keeps its loaded credential" line. This function has no session state of
   * its own to compare against. `sharedWith` (flow 304 review finding #2)
   * names every OTHER provider the same disconnect also affected.
   */
  onDisconnected?: (name: string, sharedWith: readonly string[]) => void;
  /** `onlyConnected` only: a provider was connected from the Add tab (the caller drops its cached provider lists). */
  onConnected?: (name: string) => void;
}

/**
 * Keep only already-connected providers for `/connect`:
 * - hosted providers need a configured key AND a live `/models` list;
 * - local OpenAI-compat providers (no key) need a successful live probe;
 * - non-registry entries (ollama/anthropic/fake) stay as detection left them.
 */
export async function filterConnectedDetectedProviders(
  detected: readonly DetectedProvider[],
  options: SelectProviderModelOptions = {},
): Promise<DetectedProvider[]> {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const env = options.env ?? process.env;

  const connected: DetectedProvider[] = [];
  for (const prov of detected) {
    // A further account (flow 542) is connected on ITS credential only: never
    // the env or the saved slot, which hold the first account's.
    const type = providerTypeOf(prov.name, options.configDir);
    const ownKey = (key: string | undefined): string | undefined => heldApiKey(prov.name, key, env, options.configDir);
    if (type === "openai-codex") {
      if (oauthAccessToken(prov.name, options.configDir) === undefined) continue;
      const result = await fetchOpenAiCodexModels(fetchFn, {
        ...(options.configDir !== undefined ? { configDir: options.configDir } : {}),
        ...codexAccountOption(prov.name, type),
      });
      if (result.source === "live" && result.models.length > 0) connected.push({ ...prov, models: result.models });
      continue;
    }
    const registry = providerByName(prov.name, options.configDir);
    if (registry === undefined) {
      if (type === "anthropic") {
        if (ownKey(prov.envKey ?? "ANTHROPIC_API_KEY") !== undefined) connected.push(prov);
        continue;
      }
      connected.push(prov);
      continue;
    }

    const requiresApiKey = registry.requiresApiKey ?? true;
    const envKey = prov.envKey ?? registry.envKey;
    const raw = ownKey(envKey);
    if (requiresApiKey && raw === undefined) {
      continue;
    }

    const compat = {
      ...registry,
      ...(prov.baseUrl !== undefined ? { baseUrl: prov.baseUrl } : {}),
      ...(prov.chatPath !== undefined ? { chatPath: prov.chatPath } : {}),
      ...(prov.modelsPath !== undefined ? { modelsPath: prov.modelsPath } : {}),
    };
    const result = await fetchOpenAiCompatModelsDetailed(fetchFn, compat, raw ?? compat.apiKey ?? "", {
      timeoutMs: MODELS_FETCH_TIMEOUT_MS,
      // Resolves an account id to its type for the request headers (Copilot's).
      ...(options.configDir !== undefined ? { configDir: options.configDir } : {}),
    });
    if (result.source !== "live" || result.models.length === 0) {
      continue;
    }

    connected.push({ ...prov, models: result.models });
  }
  return connected;
}

/** Slug used by the picker's synthetic "add custom provider" entry. */
const CUSTOM_PROVIDER_ADD_ID = "__add_custom_provider__";

/** The picker's synthetic "add custom provider" row. */
const CUSTOM_ADD_ENTRY: DetectedProvider = {
  name: CUSTOM_PROVIDER_ADD_ID,
  models: [],
  label: "＋ Add custom provider (OpenAI-compatible)",
  note: "name · URL · key · models → saved to llm-providers.json",
};

/** Result of one custom-provider field step: a value, or Esc (back). */
type CustomFieldStepResult = { kind: "value"; value: string } | { kind: "back" };

/** One text-input step of the "add custom provider" wizard (name/url/key/models). */
function promptCustomFieldStep(
  otui: OpenTui,
  target: StepTarget,
  opts: { title: string; note?: string; value?: string },
): Promise<CustomFieldStepResult> {
  const r = stepRenderer(target);
  return new Promise((resolve) => {
    const surface = openStepSurface(otui, target, {
      id: "custom-field-picker",
      title: opts.title,
      tab: "Custom provider",
      hint: "(Enter · Esc to go back)",
      footer: inputStepFooter("back"),
      contentRows: opts.note !== undefined ? 4 : 2,
      onEscape: () => {
        input.blur();
        resolve({ kind: "back" });
      },
    });
    if (opts.note !== undefined) {
      surface.body.add(new otui.TextRenderable(r, { id: "cf-note", content: otui.t`${dimChunk(otui, opts.note)}`, marginTop: 1 }));
    }
    const input = new otui.InputRenderable(r, { id: "cf-input", value: opts.value ?? "", marginTop: 1 });
    surface.body.add(input);
    input.focus();
    // Blur before detaching: a delayed duplicate ENTER can otherwise still reach
    // this input after the box is removed (see promptSearchFieldStep).
    const cleanup = (): void => { input.blur(); surface.close(); };
    input.on(otui.InputRenderableEvents.ENTER, () => {
      const entered = input.value.trim();
      cleanup();
      resolve({ kind: "value", value: entered });
    });
  });
}

/** The definition the "add custom provider" wizard collects before persisting. */
interface CustomProviderWizardResult {
  name: string;
  baseUrl: string;
  apiKey?: string;
  models: string[];
  /** flow 268: optional per-provider defaults, all skippable (empty = unset). */
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
}

/** One optional numeric wizard step's outcome: Esc (back) or a value (`undefined` = skipped, never saved). */
type WizardNumberStepResult = { kind: "back" } | { kind: "value"; value: number | undefined };

/**
 * Parse one optional numeric wizard field. Empty = skipped (`undefined` — the
 * key is left out of `llm-providers.json` entirely, never written with a
 * default). A non-empty entry that does not parse is INVALID and re-opens the
 * step (via {@link promptOptionalNumberStep}) instead of being silently
 * dropped: a mistyped `4096x` used to save nothing and never say so.
 *
 * `positive` (maxOutputTokens/timeoutMs) requires a positive SAFE INTEGER —
 * matching `isCustomCompatProvider`'s `OPTIONAL_POSITIVE_NUMBER_FIELDS` guard,
 * which drops the WHOLE entry for a zero/fractional value the old parser
 * accepted: `0` here is not a setting — it would request a budget of zero
 * output tokens (the `?? DEFAULT_MAX_OUTPUT_TOKENS` request fallback only
 * triggers on `undefined`, not `0`) or abort every stream instantly, and a
 * saved `0.5` was rejected at load time along with the entire provider.
 * `temperature` takes any finite number (`0` is meaningful there).
 */
export function validateOptionalWizardNumber(
  raw: string,
  positive: boolean,
): { kind: "skip" } | { kind: "invalid" } | { kind: "value"; value: number } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { kind: "skip" };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return { kind: "invalid" };
  }
  if (positive && !(Number.isSafeInteger(parsed) && parsed > 0)) {
    return { kind: "invalid" };
  }
  return { kind: "value", value: parsed };
}

/**
 * {@link promptCustomFieldStep} + {@link validateOptionalWizardNumber}: empty
 * skips the parameter (the key is never written), an invalid entry re-opens
 * the SAME step with a `✗ must be …` suffix appended to the note, and Esc
 * still backs out to the caller.
 */
async function promptOptionalNumberStep(
  otui: OpenTui,
  target: StepTarget,
  opts: { title: string; note: string; positive?: boolean; invalidNote: string },
): Promise<WizardNumberStepResult> {
  let retried = false;
  for (;;) {
    const step = await promptCustomFieldStep(otui, target, {
      title: opts.title,
      note: retried ? `${opts.note} · ✗ ${opts.invalidNote}` : opts.note,
    });
    if (step.kind === "back") {
      return step;
    }
    const verdict = validateOptionalWizardNumber(step.value, opts.positive === true);
    if (verdict.kind === "invalid") {
      retried = true;
      continue;
    }
    return { kind: "value", value: verdict.kind === "value" ? verdict.value : undefined };
  }
}

/**
 * The "add custom provider" mini-wizard: name → base URL → API key (optional) →
 * models (optional). Saves nothing itself — returns the definition for the
 * caller to persist. Esc at any step backs up one step; Esc at the first step
 * cancels the whole wizard. Invalid input re-opens the same step.
 */
async function promptCustomProviderWizard(otui: OpenTui, target: StepTarget, configDir?: string): Promise<CustomProviderWizardResult | undefined> {
  const nameNote = "unique id used in /connect (letters, digits, - _)";
  let accountRefusal: string | undefined;
  while (true) {
    const nameStep = await promptCustomFieldStep(otui, target, {
      title: "Provider name",
      note: accountRefusal === undefined ? nameNote : `${nameNote} · ✗ ${accountRefusal}`,
    });
    if (nameStep.kind === "back") {
      return undefined; // Esc at the first step → cancel the wizard
    }
    const name = nameStep.value;
    if (name.length === 0 || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name)) {
      accountRefusal = undefined;
      continue; // invalid → re-prompt
    }
    // Flow 542: a stored account id, or an id an account could be given
    // (`deepseek-2`), is refused with the reason. Checked BEFORE the collision
    // with an existing provider: `providerByName` resolves a stored account id
    // too, and that branch has no reason to show.
    accountRefusal = customProviderAccountRefusal(name, configDir);
    if (accountRefusal !== undefined) {
      continue;
    }
    if (providerByName(name, configDir) !== undefined) {
      continue; // colliding with an existing provider → re-prompt
    }
    while (true) {
      const urlStep = await promptCustomFieldStep(otui, target, {
        title: "Base URL",
        note: "before the chat path — /v1/chat/completions is appended; enter your provider endpoint",
        value: "",
      });
      if (urlStep.kind === "back") {
        break; // → back to the name step
      }
      const baseUrlRaw = urlStep.value;
      if (baseUrlRaw.length === 0) {
        continue;
      }
      let parsed: URL;
      try {
        parsed = new URL(baseUrlRaw);
      } catch {
        continue;
      }
      if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username.length > 0 || parsed.password.length > 0) {
        continue; // only plain http(s) URLs, no embedded credentials
      }
      const baseUrl = baseUrlRaw.replace(/\/+$/, "");
      const keyStep = await promptCustomFieldStep(otui, target, {
        title: "API key (optional)",
        note: "empty = no key · saved owner-only (0600) in your keryx config dir",
      });
      if (keyStep.kind === "back") {
        continue; // → re-edit the base URL
      }
      const apiKey = keyStep.value.length > 0 ? keyStep.value : undefined;
      const modelsStep = await promptCustomFieldStep(otui, target, {
        title: "Models (optional)",
        note: "comma-separated ids · empty = fetch the live /v1/models list",
      });
      if (modelsStep.kind === "back") {
        continue; // → re-enter the key
      }
      const models = modelsStep.value.split(",").map((m) => m.trim()).filter((m) => m.length > 0);
      // flow 268: optional, skippable model-param defaults. Same "restart this
      // card from the URL step" back-navigation the key/models steps above
      // already use — not a per-field back-stack. Empty = the key is never
      // written to `llm-providers.json`; an invalid entry re-asks the step.
      const temperatureStep = await promptOptionalNumberStep(otui, target, {
        title: "Temperature (optional)",
        note: "empty = not written · e.g. 0.2",
        invalidNote: "must be a number (or leave empty to skip)",
      });
      if (temperatureStep.kind === "back") {
        continue;
      }
      const temperature = temperatureStep.value;
      const maxOutputTokensStep = await promptOptionalNumberStep(otui, target, {
        title: "Max output tokens (optional)",
        note: "empty = not written · session default 8192 · e.g. 16384",
        positive: true,
        invalidNote: "must be a positive whole number (or leave empty to skip)",
      });
      if (maxOutputTokensStep.kind === "back") {
        continue;
      }
      const maxOutputTokens = maxOutputTokensStep.value;
      const timeoutMsStep = await promptOptionalNumberStep(otui, target, {
        title: "Request timeout ms (optional)",
        note: "empty = not written · no engine timeout · e.g. 180000",
        positive: true,
        invalidNote: "must be a positive whole number (or leave empty to skip)",
      });
      if (timeoutMsStep.kind === "back") {
        continue;
      }
      const timeoutMs = timeoutMsStep.value;
      return {
        name,
        baseUrl,
        ...(apiKey !== undefined ? { apiKey } : {}),
        models,
        ...(temperature !== undefined ? { temperature } : {}),
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      };
    }
  }
}

/** The `@opentui/core` module shape, referenced structurally (type-only import). */
type OpenTui = typeof import("@opentui/core");
type Renderer = Awaited<ReturnType<OpenTui["createCliRenderer"]>>;
type Box = InstanceType<OpenTui["BoxRenderable"]>;
type StyledContent = string | ReturnType<OpenTui["t"]>;

// `markdownToChunks` now lives in `./transcript-blocks` (flow 109) so the render
// rules are unit-testable and shared with the block bodies.

/**
 * Build an `AgentIO` that renders into an OpenTUI `transcript` box with chrome
 * parity: streamed tokens (`write`) go through `createStreamSegmenter` and paint
 * one `SegmentView` per markdown segment (prose via `markdownToChunks`, a fence
 * as a framed language-tagged box — no `MarkdownRenderable`, D-2); tool
 * calls/results, reasoning, usage, and system lines append styled one-liners.
 * Exported so the headless test can drive the same render path through
 * `runAgentTurn` without a real TTY. Pass the reasoning/tool hooks through
 * {@link attachBlockIo} to upgrade those one-liners into retained blocks (AC1).
 */
export type TuiAgentIo = AgentIO & {
  /** Drop an in-flight assistant stream so the next turn starts a new container. */
  resetStream(): void;
  /**
   * The most recently rendered fenced-code segment in the reply text. A fence
   * inside the reply has no block-registry entry of its own (unlike a
   * `thought`/`tool` block), so `/copy` and `y` fall back to this when there is
   * no registered block to copy instead.
   */
  lastCodeSegment(): { lang: string; body: string } | undefined;
};

export function createTuiAgentIo(otui: OpenTui, renderer: Renderer, transcript: Box): TuiAgentIo {
  let seq = 0;
  const append = (content: StyledContent): void => {
    transcript.add(new otui.TextRenderable(renderer, { id: `n${seq++}`, content }));
  };

  // An assistant message is a COLUMN of sibling renderables — one per markdown
  // segment (flow 109 / AC5) — so a fenced block can be framed with its language
  // tag instead of being flattened into one dim `TextRenderable`. The mechanism
  // itself lives in `transcript-blocks.ts` (flow 112) so the chat driver renders
  // replies through the SAME object rather than a lookalike.
  const messages = createAssistantMessageStream(otui, renderer, transcript);

  return {
    // Assistant text streams into per-segment renderables: worker-free markdown
    // chunks for prose (parity with the readline `renderMarkdown`) and a framed
    // language-tagged box per fence.
    write: (s) => {
      messages.push(s);
    },
    onAssistantText: (text) => {
      messages.finalize(text);
    },
    // Reasoning is COLLAPSED to a one-line marker instead of
    // dumping the whole chain-of-thought; `line count` hints at its length.
    //
    // flow 268 T17 (AC16): built from `onReasoningEnd`, not the older
    // `onReasoning`, so the line carries duration when the provider/clock
    // made one available (`◆ thought for 12s (3 lines)`) — see
    // `formatReasoningOneLiner`'s doc comment for the exact format, including
    // the redacted-with-no-text variant. `attachBlockIo` REPLACES this with
    // its own block-based `onReasoningEnd` in the shipped TUI wiring (same
    // "replaced, not chained" rule as `onReasoning` always followed) — this
    // default is reached only when a caller uses `createTuiAgentIo` without
    // it (every current production call site DOES call `attachBlockIo`; this
    // is what a headless test exercises directly).
    onReasoningEnd: (info) => {
      const lineCount = info.text.trim().split("\n").filter((l) => l.trim().length > 0).length;
      append(
        otui.t`${dimChunk(
          otui,
          formatReasoningOneLiner({
            lineCount,
            redacted: info.redacted,
            hasText: info.text.length > 0,
            ...(info.durationMs !== undefined ? { durationMs: info.durationMs } : {}),
          }),
        )}`,
      );
    },
    onUsage: (usage) => {
      const line = formatUsageLine(usage);
      if (line !== undefined) append(otui.t`${dimChunk(otui, line)}`);
    },
    onToolCall: (name, input) => {
      const args = summarizeToolArgs(input);
      const call = args.length > 0 ? `${name}(${args})` : `${name}()`;
      append(otui.t`${roleChunk(otui, "accent", `⚙ ${call}`)}`);
    },
    onToolResult: (_name, result) => {
      const { summary, hidden } = collapseToolOutput(result.output);
      const more = hidden > 0 ? ` · +${hidden} more` : "";
      const line = `${result.isError ? "✗" : "↳"} ${summary}${more}`;
      append(result.isError ? otui.t`${roleChunk(otui, "error", line)}` : otui.t`${dimChunk(otui, line)}`);
    },
    onSystem: (text) =>
      append(text.includes("[error]") ? otui.t`${roleChunk(otui, "error", text)}` : otui.t`${dimChunk(otui, text)}`),
    onAttemptInterrupted: () => messages.reset(),
    resetStream: () => {
      messages.reset();
    },
    lastCodeSegment: () => messages.lastCodeSegment(),
  };
}

/** Registers a block and mounts its view; returns the new block id. */
export type BlockSink = (
  input: { kind: string; summary: string; fullText: string; lineCount: number },
  options?: BlockViewOptions,
) => string;

/** Shell chrome that runs BEFORE each block is registered (busy phase, fleet). */
export interface BlockIoChrome {
  /**
   * flow 268 T17 (AC16): fires once per round, on the round's FIRST reasoning
   * delta — replaces the old `onReasoning`-based trigger, which fired only
   * once the whole reasoning span had already finished (see the module's
   * flow-268-T17 doc note this replaces).
   */
  onReasoningStart?: () => void;
  /**
   * flow 268 T17 (AC16): a throttled (≤10 Hz, see `attachBlockIo`) live
   * preview of the streaming reasoning — the last 1–3 non-empty lines seen so
   * far, width-bounded (`reasoningLivePreviewLines`). `undefined` `lines`
   * clears whatever preview is currently shown (the round ended).
   */
  onReasoningPreview?: (lines: string[] | undefined) => void;
  onToolCall?: (name: string, input: string) => void;
  onToolResult?: AgentIO["onToolResult"];
}

/** ≤10 Hz, per the AC16 spec's throttle bound. */
const REASONING_PREVIEW_THROTTLE_MS = 100;

/**
 * Upgrade the reasoning / tool-call / tool-result hooks of `io` so each one is
 * registered as a RETAINED, addressable block instead of a one-line renderable
 * whose text is discarded (AC1). This is the real wiring the shell installs —
 * it lives here, exported, so a headless test can drive `runAgentTurn` through
 * it and assert the recovered payload, rather than proving a replica.
 *
 * The `createTuiAgentIo` defaults are REPLACED, not chained: they append their
 * own line and would double-print. `chrome` keeps the shell's per-event side
 * effects (busy phase, fleet status) out of this mapping.
 *
 * flow 268 T17 (AC16): reasoning block registration moved from `onReasoning`
 * to `onReasoningEnd` — `onReasoning` is left UNTOUCHED here (not assigned at
 * all) so `runAgentTurn`'s unconditional `io.onReasoning?.(text)` call stays a
 * harmless no-op rather than a SECOND block registration for the same round.
 * `onReasoningDelta`/`onReasoningEnd` are the two hooks this function now
 * owns for reasoning; `thinkDisplay` (default `"auto"`, matching today's
 * behaviour) is a live getter — like `AgentIO.permissionMode` — so a `/think`
 * mode change takes effect on the very next round without re-wiring `io`.
 *
 * flow 268 T26: the per-round `liveText`/`hasStarted`/`lastPreviewAt`
 * closure state below is normally reset by `onReasoningEnd` alone. An
 * abort/error path that skips `onReasoningEnd` (fixed at its source in
 * `commands/agent.ts`'s `flushReasoning` call sites) used to leak it into
 * the NEXT round: stale `liveText` got appended to instead of replaced, and
 * `onReasoningStart` never re-fired since `hasStarted` was still `true`.
 * The returned `resetReasoningLiveState()` is a defensive second line: the
 * shell calls it at the START of every new turn (before `startBusy`/
 * `runAgentTurn`), so a missed `onReasoningEnd` from ANY cause can never
 * leak past the turn boundary.
 */
export function attachBlockIo(
  io: AgentIO,
  addBlock: BlockSink,
  chrome: BlockIoChrome = {},
  thinkDisplay: () => ThinkDisplayMode = () => "auto",
): AgentIO & { resetReasoningLiveState: () => void } {
  // Per-round streaming state. Reset in `onReasoningEnd` so a later round
  // starts clean; `hasStarted` distinguishes "no deltas yet this round" from
  // "deltas arrived but were all empty" (a redacted delta has no `text`).
  let liveText = "";
  let hasStarted = false;
  let lastPreviewAt = 0;
  io.onReasoningDelta = (delta) => {
    if (!hasStarted) {
      hasStarted = true;
      chrome.onReasoningStart?.();
    }
    if (delta.text !== undefined) {
      liveText += delta.text;
    }
    // `hide` mode shows no live preview at all (AC16) — still tracks
    // `liveText` above so a later mode switch mid-round is not half-broken,
    // but never paints it.
    if (thinkDisplay() === "hide") {
      return;
    }
    const nowMs = Date.now();
    if (nowMs - lastPreviewAt < REASONING_PREVIEW_THROTTLE_MS) {
      return;
    }
    lastPreviewAt = nowMs;
    chrome.onReasoningPreview?.(reasoningLivePreviewLines(liveText));
  };
  const previousAttemptInterrupted = io.onAttemptInterrupted;
  io.onAttemptInterrupted = () => {
    previousAttemptInterrupted?.();
    hasStarted = false;
    liveText = "";
    lastPreviewAt = 0;
    chrome.onReasoningPreview?.(undefined);
  };
  io.onReasoningEnd = (info) => {
    hasStarted = false;
    liveText = "";
    lastPreviewAt = 0;
    chrome.onReasoningPreview?.(undefined); // clear the live preview unconditionally
    const mode = thinkDisplay();
    if (mode === "hide") {
      // flow 268 T17 (AC16): deliberately NOT retained anywhere — no block,
      // no live preview. Threading a hidden-but-copyable payload through the
      // block registry (so `/copy` still worked right after a hidden round)
      // would mean giving `hide` its own invisible block kind and teaching
      // every `/think`/`ctrl+o`/nav-mode consumer to skip it — real cost for
      // a mode whose whole point is "I do not want to see this", so the
      // payload is simply dropped. Documented here per the spec's own
      // "if cheap, otherwise just hidden" allowance.
      return;
    }
    const body = info.text.trim();
    const lineCount = body.split("\n").filter((l) => l.trim().length > 0).length;
    const hasText = info.text.length > 0;
    addBlock(
      {
        kind: "thought",
        summary: formatReasoningBlockSummary({
          hasText,
          redacted: info.redacted,
          ...(info.durationMs !== undefined ? { durationMs: info.durationMs } : {}),
          ...(info.tokens !== undefined ? { tokens: info.tokens } : {}),
        }),
        fullText: hasText ? body : "(hidden by provider)",
        lineCount,
      },
      {
        hint: "/think · ctrl+o",
        expandedHint: "/think collapse · y copy",
        dim: true,
        maxLines: MAX_THOUGHT_LINES,
        ...(mode === "expand" ? { startExpanded: true } : {}),
      },
    );
  };
  io.onToolCall = (name, input) => {
    debugEvent("tool.call", { name, inputChars: input.length });
    chrome.onToolCall?.(name, input);
    const args = summarizeToolArgs(input);
    // The block retains the RAW input json; the header keeps the compact call.
    addBlock(
      {
        kind: "tool",
        summary: `⚙ ${args.length > 0 ? `${name}(${args})` : `${name}()`}`,
        fullText: input,
        lineCount: input.split("\n").length,
      },
      { hint: "ctrl+o", tone: "cyan" },
    );
  };
  io.onToolResult = (name, result) => {
    debugEvent("tool.result", { name, isError: result.isError === true, outputChars: result.output.length });
    chrome.onToolResult?.(name, result);
    const { summary, lineCount, hidden } = collapseToolOutput(result.output);
    const more = hidden > 0 ? ` · +${hidden} more` : "";
    addBlock(
      {
        kind: "output",
        summary: `${result.isError ? "✗" : "↳"} ${summary}${more}`,
        fullText: result.output,
        lineCount,
      },
      { hint: "/expand · ctrl+o", ...(result.isError ? { tone: "red" as const } : {}) },
    );
  };
  const resetReasoningLiveState = (): void => {
    hasStarted = false;
    liveText = "";
    lastPreviewAt = 0;
  };
  return Object.assign(io, { resetReasoningLiveState });
}

/**
 * Mount the sidebar's title row: bold "keryx" + the running `packageJson.version`
 * in dim/secondary style (flow 266 P3, AC11/AC12).
 *
 * Exported — same reason as {@link mountCwdPanel} just below: a headless test
 * mounts the SHIPPED panel instead of a replica, so a future edit to the id or
 * the wording is caught here rather than in a test that re-typed it.
 */
export function mountTitlePanel(otui: OpenTui, r: Renderer, sidebarTop: Box): void {
  sidebarTop.add(
    new otui.TextRenderable(r, {
      id: "sb-title",
      content: otui.t`${boldChunk(otui, "keryx")} ${dimChunk(otui, `v${packageJson.version}`)}`,
    }),
  );
}

/**
 * Mount the sidebar's `Directory` panel — the working directory the agent's
 * `shell_exec` and write tools actually act on (gap G-2).
 *
 * The readline header prints it (`src/commands/shell.ts`, `◆ keryx … · <cwd>`);
 * the TUI showed model / context / tools / status and no directory at all, so an
 * operator approving a shell command could not see where it would run. That is
 * the reason this exists — not symmetry with the old header.
 *
 * It goes in the SIDEBAR rather than the header because the header is a single
 * row already carrying the session title, the short id, the compaction count and
 * the provider/model on the left with the token counter on the right, all inside
 * `terminal width - 30`; a path there would either push that identity line out or
 * be truncated to nothing. The sidebar's panels are exactly the persistent facts
 * about the session, its width is a known constant, and one more label/value pair
 * costs two rows in a column that has spare height.
 *
 * Exported so the headless test mounts the SHIPPED panel — including the budget
 * it is shortened to — instead of a replica.
 */
export function mountCwdPanel(
  otui: OpenTui,
  r: Renderer,
  sidebarTop: Box,
  cwd: string,
  metadata: SidebarRepoMetadata = resolveSidebarMetadata(cwd),
  textWidth: () => number = () => SIDEBAR_TEXT_WIDTH,
): { refit(): void } {
  const rows: { node: InstanceType<OpenTui["TextRenderable"]>; value: string }[] = [];
  const paintValue = (row: { node: InstanceType<OpenTui["TextRenderable"]>; value: string }): void => {
    row.node.content = otui.t`${dimChunk(otui, shortenCwd(row.value, textWidth()))}`;
  };
  const addValue = (id: string, value: string): void => {
    const node = new otui.TextRenderable(r, { id, content: "" });
    const row = { node, value };
    rows.push(row);
    paintValue(row);
    sidebarTop.add(node);
  };
  sidebarTop.add(new otui.TextRenderable(r, { id: "sb-cwd-k", content: otui.t`${dimChunk(otui, "Directory")}`, marginTop: 1 }));
  addValue("sb-cwd-v", cwd);

  if (metadata.branch !== undefined) {
    sidebarTop.add(new otui.TextRenderable(r, { id: "sb-branch-k", content: otui.t`${dimChunk(otui, "Branch")}`, marginTop: 1 }));
    addValue("sb-branch-v", metadata.branch);
  }

  if (metadata.prUrl !== undefined) {
    sidebarTop.add(new otui.TextRenderable(r, { id: "sb-pr-k", content: otui.t`${dimChunk(otui, "PR")}`, marginTop: 1 }));
    addValue("sb-pr-v", metadata.prUrl);
  }
  // The sidebar width changed (flow 468): fit the values to the new budget.
  return {
    refit: () => {
      for (const row of rows) paintValue(row);
    },
  };
}

/** Cumulative-counter sinks the shell owns; `attachUsageIo` drives them. */
export interface UsageChrome {
  /** Header right slot, e.g. `↑1.2K ↓340`. */
  setHeaderMeta: (text: string) => void;
  /** Sidebar Context panel: the running in+out total. */
  setContextTotal: (total: number) => void;
  /** Called once a provider reports real numbers (retires the estimate). */
  onExactUsage?: () => void;
  /** Sidebar Usage row: running in/out tokens, e.g. `↑1.2K ↓340`. */
  setUsage?: (input: number, output: number) => void;
}

/**
 * Add the shell's CUMULATIVE token counter on top of `io.onUsage` without
 * destroying the per-turn transcript line underneath it (gap G-1).
 *
 * The shell used to ASSIGN `io.onUsage`, which silently deleted the per-turn
 * `↑in ↓out tokens` line flow 050 shipped. The two are not alternatives and
 * neither replaces the other: the cumulative counter tracks the CONTEXT BUDGET
 * across a session, while the per-turn line is the only place an operator can
 * see what THIS turn cost — flow 050's stated motivation (a metered provider).
 * So the base hook is called through, not over-written.
 *
 * Two guards, and both are load-bearing:
 *
 *  - A `0/0` report is dropped BEFORE either sink. It is not usable for the
 *    counter (it would retire a working estimate in favour of zero) and it is
 *    not worth a transcript line reading `↑0 ↓0 tokens`, so the guard is placed
 *    ahead of the call-through rather than duplicated inside it.
 *  - The base hook's own guard — print only the fields the provider actually
 *    reported — survives untouched, so a usage event carrying just
 *    `inputTokens` still renders `↑5 tokens` and never `↓undefined`.
 *
 * Exported, and the shell's ONLY wiring for this, so a headless test can drive
 * `runAgentTurn` through the real composition and see both outputs in one frame
 * rather than proving a replica.
 */
export function attachUsageIo(io: AgentIO, chrome: UsageChrome): AgentIO & { resetUsage(): void } {
  const base = io.onUsage?.bind(io);
  let totalIn = 0;
  let totalOut = 0;
  io.onUsage = (usage) => {
    if ((usage.inputTokens ?? 0) === 0 && (usage.outputTokens ?? 0) === 0) {
      return; // a 0/0 report is not usable — keep the estimate, print nothing
    }
    base?.(usage); // per-turn `↑in ↓out tokens` transcript line (flow 050)
    chrome.onExactUsage?.();
    totalIn += usage.inputTokens ?? 0;
    totalOut += usage.outputTokens ?? 0;
    chrome.setHeaderMeta(`↑${fmtTokens(totalIn)} ↓${fmtTokens(totalOut)}`);
    chrome.setContextTotal(totalIn + totalOut);
    chrome.setUsage?.(totalIn, totalOut);
  };
  return Object.assign(io, {
    resetUsage(): void {
      totalIn = 0;
      totalOut = 0;
      chrome.setHeaderMeta("↑0 ↓0");
      chrome.setContextTotal(0);
      // The sidebar's `Usage` row is the THIRD sink, and it has no other
      // writer: `/clear`|`/new` reset the session surface through
      // `resetSessionSurface`, whose only usage-side call is this one — so a
      // sink skipped here keeps showing the PREVIOUS session's cumulative
      // `↑in ↓out` while the header (`↑0 ↓0`) and the Context row
      // (`0 tokens`) have already gone to zero. Optional chaining, matching
      // the `setUsage` call above: a caller that renders no such row
      // (`--chat`, the headless tests) is unaffected.
      chrome.setUsage?.(0, 0);
    },
  });
}

/**
 * Flow 341 (AC3) — one best-effort `TaskCostRecord` for a finished
 * interactive turn: provider/model from the live session, THIS turn's own
 * summed input/output tokens (never the session's cumulative counter), cost
 * from the operator's stored model-profile pricing when known, and
 * `success` from the shell's existing `turnFailed` detector (the
 * `[error]`/`[budget]`/`[stopped]` system-line signal, computed once per
 * `runAgentTurn` dispatch above). Recorded under `input.category` when the
 * turn's routing classifier (PR #737, `runRoutingClassifierForTurn`) named
 * one, falling back to `"default"` otherwise — routing disabled, a non-
 * operator turn, a pinned session model, or every classifier stage refused
 * all leave `input.category` `undefined`, and `"default"` is the category
 * that actually describes an unrouted turn (the session's own model runs
 * unconditionally, `SESSION_UNCHANGED_CATEGORIES` /
 * `derive-default-table.ts`).
 *
 * A `0`/`0` turn (aborted before any provider round ever reported usage) is
 * dropped, same guard `attachUsageIo` itself uses for the cumulative
 * counter: it is not a real sample. Never throws — every failure mode
 * degrades to "not recorded" (`appendTaskCostRecord`'s own contract), so a
 * locked-file or profile-store problem can never interrupt the turn's own
 * settle sequence.
 */
export async function recordTurnTaskCostBestEffort(input: {
  readonly providerId: string;
  readonly modelId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Flow 354 (L-11): this turn's summed `usage.cacheReadTokens` — a SUBSET of `inputTokens`, never additional. */
  readonly cacheReadTokens?: number;
  /** flow 387 T16: this turn's summed `usage.cacheWriteTokens` — a SUBSET of `inputTokens`, disjoint from `cacheReadTokens`. */
  readonly cacheWriteTokens?: number;
  readonly success: boolean;
  readonly category?: RoutingCategory;
  readonly userConfigDir?: string;
  readonly now?: () => number;
}): Promise<void> {
  if (input.inputTokens === 0 && input.outputTokens === 0) return;
  try {
    // The one estimate the busy footer shows too (an unreadable profile store means "no cost", not "no record").
    const costUsd = estimateTurnCostUsd({
      providerId: input.providerId,
      modelId: input.modelId,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      ...(input.cacheReadTokens !== undefined ? { cacheReadTokens: input.cacheReadTokens } : {}),
      ...(input.cacheWriteTokens !== undefined ? { cacheWriteTokens: input.cacheWriteTokens } : {}),
      ...(input.userConfigDir !== undefined ? { userConfigDir: input.userConfigDir } : {}),
    });
    await appendTaskCostRecord(
      {
        providerId: input.providerId,
        modelId: input.modelId,
        category: input.category ?? "default",
        inputTokens: input.inputTokens,
        outputTokens: input.outputTokens,
        totalTokens: input.inputTokens + input.outputTokens,
        ...(costUsd !== undefined ? { costUsd } : {}),
        success: input.success,
        recordedAt: (input.now ?? Date.now)(),
      },
      input.userConfigDir,
    );
  } catch {
    // best-effort bookkeeping — never surface into the shell
  }
}

/**
 * True only for an explicit `y`/`yes` (case-insensitive). Default-deny otherwise.
 * The TUI itself no longer has a typed y/N approval path — every approval goes
 * through the interactive dock picker — so this is kept as the shared
 * default-deny predicate (and its test) rather than as live shell wiring.
 */
export function isShellApproved(answer: string): boolean {
  return /^y(es)?$/i.test(answer.trim());
}

/**
 * Flow 306 fix (review finding 5): whether the TUI's `spawn_subagent`
 * approver may auto-approve a `read_only` spawn WITHOUT prompting the
 * operator. Extracted as a pure predicate so the fix (a `PreToolUse` hook
 * tightening this one call to `ask`, via `ApprovalMeta.hookAsk`, must never
 * be waved through by the read_only fast path — the same hard floor
 * `publishLease`/`credentials` already get) is unit-testable without
 * mounting the whole TUI shell.
 */
export function shouldAutoApproveReadOnlySpawn(mode: string, hookAsk: boolean | undefined, untrustedOrigin?: boolean, linkedProject?: boolean): boolean {
  // A child rooted in a linked project reads another repository: the operator says yes to that once per spawn.
  return mode === "read_only" && hookAsk !== true && untrustedOrigin !== true && linkedProject !== true;
}

/**
 * Flow 306 fix round 2 (finding C): whether an `alwaysAsk`+`card` approval
 * (`agent.ts`'s shape for both `schedule_create` and a `UserPromptSubmit`
 * hook's `ask`) is the `user_prompt` one, which must NOT be routed to
 * `confirmOperatorCard` — the two calls share a meta shape but not a
 * question, and routing on the shape alone put "Create this schedule and
 * install its background timer?" in front of an operator being asked whether
 * their own chat message may reach the model. Extracted as a pure predicate,
 * same reason as {@link shouldAutoApproveReadOnlySpawn}: unit-testable
 * without mounting the whole TUI shell.
 */
export function isUserPromptApprovalCard(tool: string): boolean {
  return tool === "user_prompt";
}

/** Flow 464: the card with the mirror note above its last line (the subject), which the dialog shows as its subtitle. */
export function withMirrorNote(card: readonly string[], note: string): readonly string[] {
  return card.length === 0 ? [note] : [...card.slice(0, -1), note, card[card.length - 1] as string];
}

/** The wording of the operator-confirmation dialog: the yes/no choice and the transcript line for each answer. */
export interface OperatorCardDialog {
  readonly title: string;
  readonly yes: { readonly id: string; readonly label: string; readonly description: string; readonly preselected?: boolean };
  readonly no: { readonly id: string; readonly label: string; readonly description: string; readonly preselected?: boolean };
  readonly confirmed: string;
  readonly declined: string;
  readonly phase: string;
}

/**
 * Flow 456 (AC1): the dialog for an `alwaysAsk`+`card` approval. With a `cardTitle` (an
 * operator-confirm gate, `operator-confirm-tools.ts`) the dialog asks that question with a plain
 * yes/no; without one the card is `schedule_create`'s (or `/schedule`'s) and keeps its wording.
 * Pure, so the wording is testable without mounting the shell.
 */
export function operatorCardDialog(cardTitle: string | undefined): OperatorCardDialog {
  if (cardTitle === undefined) {
    return {
      title: "Create this schedule and install its background timer?",
      yes: { id: "create", label: "Create and install", description: "Store it and install the timer shown above" },
      no: { id: "cancel", label: "Cancel", description: "Nothing is written or installed" },
      confirmed: "◇ schedule confirmed",
      declined: "◇ schedule not created — nothing written or installed",
      phase: "schedule",
    };
  }
  return {
    title: cardTitle,
    // No opens highlighted: an Enter typed as the dock opens must never confirm a gate.
    yes: { id: "yes", label: "Yes", description: "Apply exactly what the card above says", preselected: false },
    no: { id: "no", label: "No", description: "Nothing is changed", preselected: true },
    confirmed: `◇ confirmed: ${cardTitle}`,
    declined: "◇ declined — nothing changed",
    phase: "confirmed",
  };
}

/** Outcomes of the interactive shell_exec approval picker. */
export type ShellApprovalChoice = "once" | "always-exact" | "always-prefix" | "deny";

/** Outcomes of the wiki-enrich pre-router picker. */
export type WikiEnrichChoice = "drafts" | "force" | "cancel";

/**
 * Ask how to run wiki enrich (composer-dock menu, above the input).
 * drafts = batch drafts only; force = all statuses; cancel = do nothing.
 */
async function pickWikiEnrichMode(
  otui: OpenTui,
  r: Renderer,
  dock: Box,
  plan: { draftCount: number; acceptedCount: number; total: number },
  cwd: string,
): Promise<WikiEnrichChoice> {
  const id = await journaledPick(
    cwd,
    {
      source: DECISION_SOURCES.wikiEnrich,
      question: `Wiki enrich: ${plan.draftCount} draft, ${plan.acceptedCount} accepted, ${plan.total} pages in total. Which batch?`,
      recommendationReason: "Enriching drafts is the default batch and leaves accepted pages untouched.",
      cancelId: "cancel",
      options: [
        {
          id: "drafts",
          label: `Enrich ${plan.draftCount} draft page(s)`,
          description: "Default batch — Status: draft only",
          recommended: true,
        },
        {
          id: "force",
          label: `Force enrich all ${plan.total} page(s)`,
          description: `Includes ${plan.acceptedCount} accepted (+ other statuses)`,
        },
        {
          id: "cancel",
          label: "Skip / cancel",
          description: "Do not run enrich",
        },
      ],
    },
    (options, dismissId) =>
      showComposerChoice(otui, r, dock, {
        title: "Wiki enrich",
        subtitle: `drafts: ${plan.draftCount} · accepted: ${plan.acceptedCount} · total: ${plan.total}`,
        cancelId: dismissId,
        options,
      }),
  );
  return id === "drafts" || id === "force" || id === "cancel" ? id : "cancel";
}

/** Ask where a message submitted during the main turn should go. */
export async function routeBusyMessage(
  otui: OpenTui,
  chrome: ShellChrome,
  cwd: string,
  line: string,
  draft: string,
  deliver: { main(): void; side(): void; blockedReason?(): string | undefined },
): Promise<void> {
  const chosen = await journaledPick(
    cwd,
    {
      source: DECISION_SOURCES.queueRoute,
      // The message text stays out of the journal: only the choice is recorded.
      question: "The main agent is busy. Where should this message go?",
      recommendationReason: "The main queue keeps the message in the main history; a side answer is read-only.",
      cancelId: "cancel",
      options: [
        { id: "main", label: "Main queue", description: "queue for the main agent; remove/edit/force later", recommended: true },
        { id: "side", label: "Side-1", description: "read-only answer, outside main history (as before)" },
      ],
    },
    (options, dismissId) => {
      const reason = deliver.blockedReason?.();
      if (reason !== undefined) {
        chrome.showToast(reason);
        return Promise.resolve(dismissId);
      }
      return showComposerChoice(otui, chrome.renderer, chrome.dock, {
        title: "Main agent is busy",
        subtitle: line,
        options,
        cancelId: dismissId,
        enqueue: false,
        onBusy: () => chrome.showToast("Answer the open approval first, then resend."),
      });
    },
  );
  // Recording the answer can yield after the dock closes. Recheck the originating
  // session before either callback reads the current history or paints a message.
  const blocked = chosen === "main" || chosen === "side" ? deliver.blockedReason?.() : undefined;
  if (blocked === undefined && chosen === "main") {
    deliver.main();
  } else if (blocked === undefined && chosen === "side") {
    deliver.side();
  } else {
    if (blocked !== undefined) chrome.showToast(blocked);
    // The decision journal can yield before the picker takes input focus.
    const currentDraft = chrome.input.value;
    chrome.input.value = currentDraft.length === 0 ? draft : `${draft}\n${currentDraft}`;
    if (!chrome.overlayActive()) chrome.input.focus();
  }
}

/** Resolves the short advisory approval context for a proposed shell command. */
export type ApprovalContextLoader = (command: string) => Promise<string>;

/**
 * The default loader: the flow-041 advisory context (graph blast radius + the top
 * memory note) for `cwd`, the same string the readline shell prints above its
 * `Run …? [y/N]` prompt. The metaproject adapter is built LAZILY on first use and
 * then reused, so an operator who never hits an approval never pays for it.
 */
export function createApprovalContextLoader(cwd: string): ApprovalContextLoader {
  let port: MetaprojectPort | undefined;
  return async (command) => {
    port ??= createMetaprojectAdapter(cwd);
    return buildApprovalContext(port, command);
  };
}

/**
 * Shell permission menu (composer-dock, above input — same band as `/` commands).
 *
 * `loadContext` is REQUIRED rather than optional so the flow-041 context cannot be
 * dropped from a call site without changing this signature (the readline shell had
 * it; the TUI is now the default surface and must not be less informative). It is
 * started here and NOT awaited: the menu renders on the first frame and the dim
 * context line appears later, if at all. A throwing loader, a rejected promise, or
 * one that never settles therefore costs nothing — the user can still answer, and
 * Esc / cancel still means deny.
 */
export async function pickShellApproval(
  otui: OpenTui,
  r: Renderer,
  dock: Box,
  command: string,
  loadContext: ApprovalContextLoader,
  destructive = false,
  credentials = false,
  ui: {
    onOpen?: () => void;
    registerMenuDecision?: NonNullable<ComposerChoiceRequest["registerMenuDecision"]>;
    onSelectReady?: NonNullable<ComposerChoiceRequest["onSelectReady"]>;
    signal?: AbortSignal;
  } = {},
  // Flow 275 T7 (specification §4.4): a peer's `git-publish` pause lease
  // applies to this command (`ShellApprovalEval.publishLease`,
  // `../commands/shell-approval.ts`). Positional and defaulted like
  // `destructive`/`credentials` above it, so every existing call site (this
  // file's own headless tests included) keeps compiling unchanged.
  publishLease = false,
  // Flow 275 F1 (specification §4.4): `ShellApprovalEval.publishLeaseDetail`
  // carried through unchanged — "held by @name — \"reason\"" — so the title
  // can name the lease instead of just flagging that one applies. Optional
  // and trailing like `publishLease`, so existing call sites keep compiling.
  publishLeaseDetail?: string,
  // Flow 306 (W6 T9): `ShellApprovalEval.hookAsk` — a `PreToolUse` lifecycle
  // hook tightened this call to `ask`. Same shape as `publishLease` above
  // (trailing, defaulted, excludes both "always" grants): a hook asking
  // about a specific call is not a property of the command text either, and
  // must never be answerable from a remembered grant.
  hookAsk = false,
  // Flow 426 (AC5): the one-line cause of this prompt, shown above the command.
  cause?: ApprovalCause,
  // The agent an `hc run` starts (`ApprovalMeta.hcLaunch`), named in the cause line.
  hcLaunch?: string,
): Promise<ShellApprovalChoice> {
  let context: Promise<string> | undefined;
  try {
    context = loadContext(command);
  } catch {
    context = undefined; // a loader that throws synchronously simply has no context
  }
  const { exact, prefix, offerExact, offerPrefix } = suggestShellPatterns(command);
  // A grant that cannot be given safely is not shown at all: an "always" option
  // the user picks and that is then silently refused would be worse than absent.
  // Destructive commands offer neither (ADR-0009) — `suggestShellPatterns`
  // itself accounts for that from the command text alone. `publishLease` is
  // NOT a property of the command text (a `git push` is ordinary otherwise)
  // — it is ambient bus state read at the call site — so it is excluded here
  // instead, mirroring readline's `rememberExactShellGrant`/
  // `formatShellApprovalHints` (`../commands/shell-approval.ts`): while the
  // lease applies, neither grant is offered, whatever `suggestShellPatterns`
  // says.
  // An `hc run` agent launch is granted per session by the agent loop; no saved rule can answer it.
  const canOfferExact = offerExact && !publishLease && !hookAsk && hcLaunch === undefined;
  const canOfferPrefix = offerPrefix && !publishLease && !hookAsk && hcLaunch === undefined;
  const options = [
    {
      id: "once",
      label: "Allow once",
      description: "Run only this time",
    },
    ...(canOfferExact
      ? [
          {
            id: "always-exact",
            label: `Always allow “${exact.length > 40 ? `${exact.slice(0, 37)}…` : exact}”`,
            description: "Remember exact command (permissions.json)",
          },
        ]
      : []),
    ...(canOfferPrefix
      ? [
          {
            id: "always-prefix",
            label: `Always allow “${prefix}”`,
            description: "Remember this prefix (permissions.json)",
          },
        ]
      : []),
    {
      id: "deny",
      label: "Deny",
      description: "Do not run",
      recommended: true,
    },
  ];
  // Not journaled: a pure allow/deny has no recommendation to follow or ignore, so an arm would measure nothing.
  const id = await showComposerChoice(otui, r, dock, {
    title: credentials
      ? "⚠ touches keryx's OWN permissions/credentials — allow?"
      : publishLease
        ? publishLeaseDetail !== undefined
          ? `⚠ git-publish lease ${publishLeaseDetail} — allow?`
          : "⚠ a peer's git-publish lease applies — allow?"
        : destructive
          ? "⚠ DESTRUCTIVE command — allow?"
          : "Allow shell command?",
    // Untruncated: `showComposerChoice` renders this in a scrollable, ctrl+o-
    // focusable box (its own defensive char cap), not a single collapsed line.
    subtitle: cause !== undefined ? `${approvalCauseLine(cause, hcLaunch)}\n${command}` : command,
    ...(context !== undefined ? { context } : {}),
    cancelId: "deny",
    options,
    ...(ui.registerMenuDecision ? { registerMenuDecision: ui.registerMenuDecision } : {}),
    ...(ui.onOpen !== undefined ? { onOpen: ui.onOpen } : {}),
    ...(ui.onSelectReady !== undefined ? { onSelectReady: ui.onSelectReady } : {}),
    ...(ui.signal !== undefined ? { signal: ui.signal } : {}),
  });
  if (id === "once" || id === "always-exact" || id === "always-prefix" || id === "deny") {
    return id;
  }
  return "deny";
}

/**
 * SLATE-2a `/model`-switch Anchors auto-inject (AC4). The `/model` handler
 * (`command.name === "/model"`, below) is a giant closure inline in
 * `launchTuiAgentShell` with no headless test harness — every OTHER helper
 * in this file is either a PURE function or renders through the scripted
 * `runAgentTurn`/`createTuiAgentIo` harness, and neither shape fits "drive
 * the real OpenTUI model picker". This is the extracted, independently
 * testable seam instead: everything the `/model` handler needs to do to
 * update Anchors, with the picker UI itself left in the closure.
 *
 * Reuses the SAME `recordSlateTouch` touched-tracking + change-detection
 * helper (`src/session/slate-lifecycle.ts`) the per-tool-call injection path
 * in `commands/agent.ts` uses — a `/model` switch is just another harness
 * effect that can change `anchors.runtime`, so it goes through the identical
 * "only inject when something actually changed" path rather than a bespoke
 * one that could drift from it.
 *
 * A no-op (`false`, `params.history` untouched) when there is no open slate
 * to update at all — `slateSession` absent or `slateSession.opened ===
 * false` — mirroring `closeSlateSession`'s own `undefined`-safe contract:
 * `/model` is usable before any slate has ever opened this attempt (no
 * action-intent turn has run yet), and that must cost nothing. `changed ===
 * false` (picking the SAME provider/model again) is also a no-op: `history`
 * is shared, provider-bound state, and re-announcing information the model
 * has already seen is exactly the history-bloat failure mode flow 161's
 * plan.md Risks section calls out.
 *
 * `params.onHistoryChange` (review finding 6): this function used to push
 * its Anchors-block message into `history` and stop there, unlike both other
 * Anchors-injection sites in `agent.ts` (its per-tool-call and fresh-open
 * triggers), which call `io.onHistoryChange?.("tool")` immediately after
 * their own push. `onHistoryChange` drives `syncArchive()`/session-
 * checkpoint persistence (this file's `launchTuiAgentShell`, where
 * `io.onHistoryChange` is assigned) — without it, the `/model`-switch
 * Anchors entry was not archived/persisted until some UNRELATED later event
 * happened to fire `onHistoryChange`, so a session that ended/crashed before
 * that lost the entry from the persisted archive. Optional (not `io`
 * itself) so this function stays testable in isolation the way it already
 * is above, with no IO dependency required when a caller does not need it;
 * `"tool"` matches the `kind` used at the sibling harness-written-history-
 * push call sites in `agent.ts`.
 */
export { applyRuntimeSwitchToSlate } from "../session/runtime-switch";

/**
 * The slate ref for a session the TUI has just switched to: that session's
 * own dir, never opened in this process yet. Every switch (startup, `/new`,
 * `/clear`, `/resume`, `/sessions`) must build a new ref through this. A
 * switch that kept the previous ref sent every slate read and write, including
 * `/goal`, tool touches and runtime-switch Anchors, into the session the
 * operator had just left.
 *
 * `opened: false` also makes the new session's first action turn go through
 * `openSlate`, which archives an unclosed `slate.json` a previous process left
 * in that dir (AC3), the same as a fresh process resuming it.
 */
export function freshSlateSessionRef(sessionDir: string, cwd: string): SlateSessionRef {
  return { dir: sessionDir, cwd, opened: false };
}

/** Compact token count for the header counter: 1234 → "1.2K", else the number. */
export function fmtTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n);
}

/**
 * Fit a working directory into `max` columns for the sidebar's Directory panel.
 *
 * Two reductions, in order, both of which discard the LEAST identifying part
 * first:
 *
 *  1. `$HOME` → `~` (the shared `collapseHome`, so the TUI and the readline
 *     header spell the same path the same way).
 *  2. Drop whole leading segments behind a `…/` marker until the rest fits. The
 *     TAIL is what identifies a directory — `…/keryx/src/tui` tells an operator
 *     where the agent's `shell_exec` will land; `/Users/someone/dev/proj…` tells
 *     them almost nothing. Middle-truncation (what `formatStatusBar` does for a
 *     much wider bar) would keep a useless head at the cost of the tail, so it is
 *     deliberately not reused here.
 *
 * A pathological single segment longer than the budget has no separator to cut
 * at, so its own tail is kept behind the same marker. Never returns more than
 * `max` chars; `max <= 0` returns "". Pure.
 */
export function shortenCwd(cwd: string, max: number): string {
  if (max <= 0) {
    return "";
  }
  const full = collapseHome(cwd);
  if (full.length <= max) {
    return full;
  }
  const segments = full.split("/").filter((s) => s.length > 0);
  for (let i = 1; i < segments.length; i++) {
    const candidate = `…/${segments.slice(i).join("/")}`;
    if (candidate.length <= max) {
      return candidate;
    }
  }
  // Even the last segment alone overflows (no separator left to cut at): keep
  // its tail, which is still the most specific thing available.
  const last = segments[segments.length - 1] ?? full;
  return `…${last.slice(last.length - (max - 1))}`;
}

/**
 * Rough token estimate of the conversation (≈ 4 chars/token) — a fallback for the
 * context counter when the provider does not report exact `usage` (e.g. local
 * Ollama models). Pure.
 *
 * Flow 267: delegates to `estimateRequestTokens` (`harness/provider/
 * context-guard.ts`) with no system instruction / tool defs, rather than
 * summing `content` itself — ONE estimator for the codebase instead of two
 * divergent ones. `/status`'s callers all pass bare `{ content }` history
 * (never `systemInstruction`/tool defs), and threading those through every
 * `/status` call site would be invasive for a display-only estimate that
 * already carries a "rough"/"≈" disclaimer; the real guard in `agent.ts`
 * calls `estimateRequestTokens` directly with the full request shape.
 */
export function estimateContextTokens(history: readonly { content: string }[]): number {
  return estimateRequestTokens(history, "", []);
}

/**
 * Box height (rows) for a `SelectRenderable` so ALL `count` items stay visible.
 * OpenTUI renders each item across `linesPerItem` rows — 2 when descriptions are
 * shown, 1 otherwise — and `maxVisibleItems = floor(height / linesPerItem)`. So a
 * height of `count` rows shows only `count/2` described items (the "only the first
 * provider is listed" bug, flow 084). Height is `count * per`, capped at `max`
 * (overflow then scrolls). Pure.
 */
export function selectBoxHeight(count: number, withDescription: boolean, max = 16): number {
  const per = withDescription ? 2 : 1;
  return Math.min(max, Math.max(per, count * per));
}

/** Current wall-clock time as `h:mm AM/PM` (UI-only; the core stays clock-free). */
function hhmm(): string {
  const d = new Date();
  const h = d.getHours();
  const hour = h % 12 || 12;
  return `${hour}:${d.getMinutes().toString().padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** A full-screen absolute overlay box (covers the running shell for a picker). */
function overlayBox(otui: OpenTui, r: Renderer, id: string): Box {
  return new otui.BoxRenderable(r, {
    id,
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "100%",
    backgroundColor: getTheme().bg,
    flexDirection: "column",
    padding: 1,
  });
}

/** OpenTUI keypress event fields the overlay steps read. */
export type KeypressEvent = {
  name: string;
  ctrl: boolean;
  meta: boolean;
  sequence: string;
  shift?: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
};

/**
 * Subscribe `handler` to OpenTUI's internal keypress stream and return an unsubscribe
 * fn. The single place that reaches into the private `_internalKeyInput` API, so the
 * overlay steps don't each duplicate the on/off wiring (flow 086).
 *
 * Exported for the flow-109 headless nav-mode tests: they subscribe the REAL
 * `createBlockNavController` through this exact wrapper and drive real keys, so
 * the test exercises the shell's own subscription path rather than a replica.
 */
export function onKeypress(r: Renderer, handler: (key: KeypressEvent) => void): () => void {
  r._internalKeyInput.onInternal("keypress", handler);
  return () => r._internalKeyInput.offInternal("keypress", handler);
}

/**
 * Where a wizard step renders: the shell chrome once it exists (a ModalHost
 * dialog, so the header and sidebar stay on screen — flow 270), or a bare
 * renderer before it does (the startup picker) and in the chat shell, which
 * keep the full-screen overlay.
 */
/** The dock side of an approval: `race` is set when the question is also in the Telegram topic. */
type LocalApproval = (
  tool: string,
  inputJson: string,
  meta: Parameters<NonNullable<TuiAgentIo["requestApproval"]>>[2],
  race?: DockRace,
) => ReturnType<NonNullable<TuiAgentIo["requestApproval"]>>;

type StepTarget = Renderer | ModalChrome;

/** The pickers take either a bare renderer (full-screen overlay) or the shell chrome (ModalHost). */
function isModalChrome(target: unknown): target is ModalChrome {
  return (
    target !== null &&
    typeof target === "object" &&
    "renderer" in target &&
    "focusComposer" in target
  );
}

function stepRenderer(target: StepTarget): Renderer {
  return isModalChrome(target) ? (target.renderer as Renderer) : target;
}

/** One wizard step's screen: its content goes into `body`. */
interface StepSurface {
  body: Box;
  /** True in a ModalHost dialog; a step sizes its select to the body there. */
  modal: boolean;
  /** Remove the screen WITHOUT running `onEscape`. Idempotent. */
  close(): void;
}

/**
 * Open one wizard step's screen. On the overlay the title line carries
 * `hint`, exactly as the steps always printed it; in a dialog the same keys go
 * to the footer instead. Esc runs `onEscape` either way — in the dialog it is
 * ModalHost that sees Esc first, closes, and reports it through `onClose`.
 */
function openStepSurface(
  otui: OpenTui,
  target: StepTarget,
  opts: {
    id: string;
    title: string;
    /** Short tab label for the dialog's tab strip. */
    tab: string;
    hint: string;
    footer: readonly ModalFooterAction[];
    /** Content rows below the title, so the dialog fits them (flow 269 AC7). */
    contentRows: number;
    onEscape: () => void;
  },
): StepSurface {
  const r = stepRenderer(target);
  if (!isModalChrome(target)) {
    const box = overlayBox(otui, r, opts.id);
    r.root.add(box);
    box.add(new otui.TextRenderable(r, { id: `${opts.id}-title`, content: otui.t`${boldChunk(otui, opts.title)} ${dimChunk(otui, opts.hint)}` }));
    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      unsub();
      r.root.remove(box);
    };
    const unsub = onKeypress(r, (key) => {
      if (key.name === "escape") {
        close();
        opts.onEscape();
        key.preventDefault();
        key.stopPropagation();
      }
    });
    return { body: box, modal: false, close };
  }

  let body: Box | undefined;
  let closedByStep = false;
  const handle = openModal(otui, target, {
    title: opts.title,
    tabs: [{ id: opts.id, label: opts.tab }],
    footer: opts.footer,
    contentRows: opts.contentRows,
    renderTab: (_tabId, tabBody) => {
      body = tabBody as Box;
    },
    onClose: () => {
      if (!closedByStep) opts.onEscape();
    },
  });
  if (handle === undefined || body === undefined) {
    // No host could open (no OpenTUI at runtime): fall back to the overlay
    // rather than leaving the step with nowhere to render.
    return openStepSurface(otui, r, opts);
  }
  return {
    body,
    modal: true,
    close: () => {
      if (closedByStep) return;
      closedByStep = true;
      // A step that finished is followed by more of the wizard — often a
      // network call first (models, device login). Handing focus back to the
      // composer here let the operator type and submit a turn mid-wizard; the
      // caller refocuses the composer once the whole wizard resolves.
      handle.close({ restoreFocus: false });
    },
  };
}

/** One tab of a {@link openTabbedSurface} screen. */
interface TabbedSurfaceTab {
  id: string;
  label: string;
}

interface TabbedSurfaceOptions {
  id: string;
  title: string;
  tabs: readonly TabbedSurfaceTab[];
  initialTab: string;
  /** The keys of the tab on screen, evaluated each time a tab is mounted. */
  footerFor: (tabId: string) => readonly ModalFooterAction[];
  /** Content rows below the title (the tallest tab), so the dialog fits them. */
  contentRows: number;
  /** Fill `body` for `tabId`; runs again every time the tab is (re)mounted. */
  renderTab: (tabId: string, body: Box, ctx: { width: number; height: number }) => void;
  /** Left/right, offered to the tab before the surface's own handling; true = consumed. */
  onArrowKeys: (key: KeypressEvent, direction: "left" | "right") => boolean;
  /** True while the tab takes every key itself (an armed confirmation): the surface then ignores all of them. */
  ownsKeys: () => boolean;
  /** Esc / `x` / the close hint, whichever surface is on screen. Not called by {@link TabbedSurface.close}. */
  onEscape: () => void;
}

/** A multi-tab screen: a ModalHost dialog given the shell chrome, a full-screen overlay given a bare renderer. */
interface TabbedSurface {
  /** True in a ModalHost dialog. */
  modal: boolean;
  activeTab(): string;
  setTab(id: string): void;
  /** Remove the screen WITHOUT running `onEscape`. Idempotent. */
  close(): void;
}

/** Digit that jumps to the Nth tab (1-based), or undefined when `key` is not a digit. */
function tabDigit(key: { name: string; sequence: string }): number | undefined {
  const digit = key.sequence.length === 1 ? key.sequence : key.name;
  return digit.length === 1 && digit >= "1" && digit <= "9" ? Number(digit) : undefined;
}

/**
 * Open a screen with a tab strip. Given the shell chrome it is ONE ModalHost
 * dialog (the host owns Esc, `x`, Tab, the digit jumps and the mouse on the
 * strip); given a bare renderer — the chat shell and the startup picker, which
 * have no chrome — it is a full-screen overlay that answers the same keys
 * itself, so a tab body behaves identically on both.
 */
function openTabbedSurface(otui: OpenTui, target: StepTarget, opts: TabbedSurfaceOptions): TabbedSurface {
  const r = stepRenderer(target);
  if (isModalChrome(target)) {
    let closedByStep = false;
    const tabIds = opts.tabs.map((tab) => tab.id);
    const handle: ModalHandle | undefined = openModal(otui, target, {
      title: opts.title,
      tabs: opts.tabs,
      initialTab: opts.initialTab,
      footer: opts.footerFor(opts.initialTab),
      footerFor: opts.footerFor,
      contentRows: opts.contentRows,
      renderTab: (tabId, tabBody, ctx) => {
        opts.renderTab(tabId, tabBody as Box, ctx);
      },
      onArrowKeys: opts.onArrowKeys,
      // Tab walks the strip both ways round, so it also leaves the LAST tab.
      claimKey: (key) => {
        if (key.name !== "tab" || handle === undefined) return false;
        const at = tabIds.indexOf(handle.activeTab());
        const next = tabIds[(at + 1) % tabIds.length];
        if (next !== undefined) handle.setTab(next);
        return true;
      },
      ownsKeys: opts.ownsKeys,
      onClose: () => {
        if (!closedByStep) opts.onEscape();
      },
    });
    if (handle !== undefined) {
      const opened = handle;
      return {
        modal: true,
        activeTab: () => opened.activeTab(),
        setTab: (id) => opened.setTab(id),
        close: () => {
          if (closedByStep) return;
          closedByStep = true;
          // The caller runs more of the wizard (often a network call) before it
          // reopens a dialog; a live composer in between would let the operator
          // submit a turn mid-wizard (flow 270).
          opened.close({ restoreFocus: false });
        },
      };
    }
    // No host could open (no OpenTUI at runtime): fall through to the overlay.
  }

  const theme = (): ReturnType<typeof getTheme> => getTheme();
  const box = overlayBox(otui, r, opts.id);
  r.root.add(box);
  box.add(new otui.TextRenderable(r, { id: `${opts.id}-title`, content: otui.t`${boldChunk(otui, opts.title)} ${dimChunk(otui, "(esc close)")}` }));
  const strip = new otui.BoxRenderable(r, { id: `${opts.id}-tabs`, width: "100%", height: 1, flexShrink: 0, flexDirection: "row" });
  const body = new otui.BoxRenderable(r, { id: `${opts.id}-body`, width: "100%", flexGrow: 1, minHeight: 0, flexDirection: "column" });
  const footer = new otui.TextRenderable(r, { id: `${opts.id}-footer`, content: "", flexShrink: 0 });
  box.add(strip);
  box.add(body);
  box.add(footer);
  let active = opts.initialTab;
  let closed = false;

  const paintStrip = (): void => {
    clearTranscriptChildren(strip);
    for (const [index, tab] of opts.tabs.entries()) {
      const isActive = tab.id === active;
      const label = isActive ? `[${tab.label}]` : ` ${tab.label} `;
      const prefix = index === 0 ? "" : " ";
      strip.add(
        new otui.TextRenderable(r, {
          id: `${opts.id}-tab-${tab.id}`,
          content: isActive ? otui.t`${prefix}${boldChunk(otui, label)}` : otui.t`${prefix}${dimChunk(otui, label)}`,
          fg: isActive ? theme().focus : theme().muted,
          onMouseDown: () => {
            if (!closed && tab.id !== active) mount(tab.id);
          },
        }),
      );
    }
  };
  function mount(tabId: string): void {
    clearTranscriptChildren(body);
    active = tabId;
    paintStrip();
    footer.content = otui.t`${dimChunk(otui, formatModalFooter(opts.footerFor(tabId)))}`;
    opts.renderTab(tabId, body, { width: Math.max(20, r.width - 4), height: Math.max(4, r.height - 6) });
  }
  const cycle = (): void => {
    const at = opts.tabs.findIndex((tab) => tab.id === active);
    const next = opts.tabs[(at + 1) % opts.tabs.length];
    if (next !== undefined) mount(next.id);
  };
  const close = (): void => {
    if (closed) return;
    closed = true;
    unsub();
    r.root.remove(box);
  };
  const stop = (key: KeypressEvent): void => {
    key.preventDefault();
    key.stopPropagation();
  };
  const unsub = onKeypress(r, (key) => {
    if (closed || opts.ownsKeys()) return;
    if (key.name === "escape" || key.name === "x" || key.sequence === "x") {
      close();
      opts.onEscape();
      stop(key);
      return;
    }
    if ((key.name === "left" || key.name === "right") && opts.onArrowKeys(key, key.name)) {
      stop(key);
      return;
    }
    if (key.name === "tab") {
      cycle();
      stop(key);
      return;
    }
    const jump = tabDigit(key);
    const to = jump === undefined ? undefined : opts.tabs[jump - 1];
    if (to !== undefined) {
      if (to.id !== active) mount(to.id);
      stop(key);
    }
  });
  mount(opts.initialTab);
  return {
    modal: false,
    activeTab: () => active,
    setTab: (id) => {
      if (!closed && id !== active && opts.tabs.some((tab) => tab.id === id)) mount(id);
    },
    close,
  };
}

/** Footer for a list step: the keys the overlay hint names, in the dialog's footer. */
function selectStepFooter(escLabel: "back" | "cancel"): ModalFooterAction[] {
  return [
    { key: "↑/↓", label: "select" },
    { key: "Enter", label: "confirm" },
    { key: "esc", label: escLabel },
  ];
}

/** Footer for a text-entry step. */
function inputStepFooter(escLabel: "back" | "cancel"): ModalFooterAction[] {
  return [
    { key: "Enter", label: "confirm" },
    { key: "esc", label: escLabel },
  ];
}

/** Result of the API-key step: a key to save, skip (proceed keyless), or go back. */
type KeyStepResult = { kind: "key"; value: string } | { kind: "skip" } | { kind: "back" };

type SearchProviderConfigInput = {
  providerId: string | undefined;
  fields: Record<string, string>;
  credential: string | undefined;
};

function parseSearchProviderArgs(line: string): SearchProviderConfigInput {
  const parts = line.trim().length === 0 ? [] : line.trim().split(/\s+/);
  const [providerId, ...tail] = parts;
  const fields: Record<string, string> = {};
  let credential: string | undefined;
  for (const token of tail) {
    const splitAt = token.indexOf("=");
    if (splitAt <= 0) {
      continue;
    }
    const key = token.slice(0, splitAt).trim();
    const value = token.slice(splitAt + 1).trim();
    if (key === "key" || key === "credential" || key === "token" || key === "apiKey") {
      credential = value;
      continue;
    }
    fields[key] = value;
  }
  return { providerId, fields, credential };
}

function describeSearchProviderList(
  title: string,
  providers: readonly SearchProviderDescriptor[],
): string {
  const rows = providers.map((provider) => `  ${provider.id} (${provider.displayName})`);
  return `${title}${rows.length > 0 ? `\n${rows.join("\n")}` : "\n  (none)"}\n`;
}

/**
 * `controller.select(id)` plus the existing success/failure messages — the
 * exact call and copy `/search-connect <id>` already used, now shared with
 * the bare-arg picker (flow 180 AC2, AC4) so the 3 result branches are not
 * duplicated between the two entry points.
 */
export async function selectSearchProviderAndReport(
  controller: SearchProviderController,
  onSystem: ((text: string) => void) | undefined,
  providerId: SearchProviderId,
): Promise<void> {
  const result = await controller.select(providerId);
  if (!result.ok) {
    if (result.reason === "not-configured") {
      onSystem?.(`Cannot select '${providerId}': provider is not configured.\n`);
    } else if (result.reason === "not-connected") {
      onSystem?.(
        `Cannot select '${providerId}': provider is not connected (run /search-provider ${providerId} <params> to test).\n`,
      );
    } else {
      onSystem?.(`Cannot select '${providerId}': ${result.reason}.\n`);
    }
    return;
  }
  onSystem?.(`Search provider '${providerId}' selected.\n`);
}

/** Result of a search-provider field prompt: entered value, or `back` (Esc). */
type SearchFieldStepResult = { kind: "value"; value: string } | { kind: "back" };

/** One `descriptor.fields` entry, seeded with its current/default value. */
function promptSearchFieldStep(
  otui: OpenTui,
  target: StepTarget,
  field: SearchFieldDescriptor,
  value: string,
): Promise<SearchFieldStepResult> {
  const r = stepRenderer(target);
  return new Promise((resolve) => {
    const surface = openStepSurface(otui, target, {
      id: "search-field-picker",
      title: field.label,
      tab: field.required ? "Required" : "Optional",
      hint: `${field.required ? "required" : "optional"} · Enter · Esc to go back`,
      footer: inputStepFooter("back"),
      contentRows: 2,
      onEscape: () => {
        input.blur();
        resolve({ kind: "back" });
      },
    });
    const input = new otui.InputRenderable(r, { id: "sf-input", value, marginTop: 1 });
    surface.body.add(input);
    input.focus();
    // Blur before detaching: a delayed duplicate ENTER can otherwise still
    // reach this input after the box is removed (see promptSetActiveProviderStep).
    const cleanup = (): void => { input.blur(); surface.close(); };
    input.on(otui.InputRenderableEvents.ENTER, () => {
      const entered = input.value.trim();
      cleanup();
      resolve({ kind: "value", value: entered });
    });
  });
}

/** Credential entry for `descriptor.credentialSchema`; same result shape as `promptApiKeyStep`. */
function promptSearchCredentialStep(otui: OpenTui, target: StepTarget, opts: { label: string }): Promise<KeyStepResult> {
  const r = stepRenderer(target);
  return new Promise((resolve) => {
    const surface = openStepSurface(otui, target, {
      id: "search-credential-picker",
      title: `Paste your ${opts.label}`,
      tab: "Credential",
      hint: "(Enter · Esc to go back)",
      footer: inputStepFooter("back"),
      contentRows: 4,
      onEscape: () => {
        keyInput.blur();
        resolve({ kind: "back" });
      },
    });
    surface.body.add(
      new otui.TextRenderable(r, {
        id: "sc-note",
        content: otui.t`${dimChunk(otui, "Saved to your keryx config dir (owner-only, 0600)")}`,
        marginTop: 1,
      }),
    );
    const keyInput = new otui.InputRenderable(r, { id: "sc-input", placeholder: "...", marginTop: 1 });
    surface.body.add(keyInput);
    keyInput.focus();
    // Blur before detaching: a delayed duplicate ENTER can otherwise still
    // reach this input after the box is removed (see promptSetActiveProviderStep).
    const cleanup = (): void => { keyInput.blur(); surface.close(); };
    keyInput.on(otui.InputRenderableEvents.ENTER, () => {
      const value = keyInput.value.trim();
      cleanup();
      resolve(value.length > 0 ? { kind: "key", value } : { kind: "skip" });
    });
  });
}

/** "Set as active provider after a successful test?" toggle; `undefined` on Esc (back). */
function promptSetActiveProviderStep(otui: OpenTui, target: StepTarget): Promise<boolean | undefined> {
  const r = stepRenderer(target);
  return new Promise((resolve) => {
    const surface = openStepSurface(otui, target, {
      id: "search-active-picker",
      title: "Set as active provider after a successful test?",
      tab: "Active",
      hint: "(↑/↓, Enter · Esc to go back)",
      footer: selectStepFooter("back"),
      contentRows: selectBoxHeight(2, true),
      onEscape: () => {
        select.blur();
        resolve(undefined);
      },
    });
    const select = new otui.SelectRenderable(r, {
      id: "sa-select",
      width: surface.modal ? "100%" : 60,
      height: selectBoxHeight(2, true),
      options: [
        { name: "Yes", description: "select it once the test passes" },
        { name: "No", description: "leave it configured but inactive" },
      ],
      ...selectThemeColors(getTheme()),
    });
    surface.body.add(select);
    select.focus();
    // Step 3 awaits `controller.test()` right after this step resolves, long
    // enough for a delayed duplicate ITEM_SELECTED to reach this already-removed
    // select if it stays the renderer's focus target — blur before detaching.
    const cleanup = (): void => { select.blur(); surface.close(); };
    select.on(otui.SelectRenderableEvents.ITEM_SELECTED, () => {
      const chosen = select.getSelectedOption();
      cleanup();
      resolve(chosen === null ? undefined : chosen.name === "Yes");
    });
  });
}

/** Step 1: select a provider from `controller.configurable()`. `undefined` on Esc (cancel, AC4). */
export function pickSearchProviderStep(
  otui: OpenTui,
  target: StepTarget,
  providers: readonly SearchProviderDescriptor[],
): Promise<SearchProviderDescriptor | undefined> {
  const r = stepRenderer(target);
  return new Promise((resolve) => {
    const surface = openStepSurface(otui, target, {
      id: "search-provider-picker",
      title: "Select a search provider",
      tab: "Search providers",
      hint: "(↑/↓, Enter · Esc to cancel)",
      footer: selectStepFooter("cancel"),
      contentRows: selectBoxHeight(providers.length, true),
      onEscape: () => {
        select.blur();
        resolve(undefined);
      },
    });
    // Match by the composed label (unique via `id`), mirroring `pickProviderStep`.
    const labelOf = (p: SearchProviderDescriptor): string => `${p.id} (${p.displayName})`;
    const select = new otui.SelectRenderable(r, {
      id: "spp-select",
      width: surface.modal ? "100%" : 60,
      height: selectBoxHeight(providers.length, true),
      showScrollIndicator: true,
      options: providers.map((p) => ({ name: labelOf(p), description: p.kind })),
      ...selectThemeColors(getTheme()),
    });
    surface.body.add(select);
    select.focus();
    // Blur before detaching: a delayed duplicate ITEM_SELECTED can otherwise
    // still reach this select after the box is removed (see promptSetActiveProviderStep).
    const cleanup = (): void => { select.blur(); surface.close(); };
    select.on(otui.SelectRenderableEvents.ITEM_SELECTED, () => {
      const chosen = select.getSelectedOption();
      cleanup();
      resolve(chosen === null ? undefined : providers.find((p) => labelOf(p) === chosen.name));
    });
  });
}

type SearchProviderFieldsSeed = { fields: Record<string, string>; credential: string | undefined; setActive: boolean };

type SearchProviderStep2Result = { kind: "back" } | ({ kind: "done" } & SearchProviderFieldsSeed);

/**
 * Step 2 (AC5): `descriptor.fields` in order, then a credential prompt (only
 * when `credentialSchema.required` — keyed remotes skip straight to it;
 * DuckDuckGo has no fields and no key), then the active-provider toggle.
 * Esc at any sub-step goes back one; off the front sub-step it reports
 * `back` (up to step 1) rather than closing the modal.
 */
async function runSearchProviderFieldsStep(
  otui: OpenTui,
  r: StepTarget,
  provider: SearchProviderDescriptor,
  seed: SearchProviderFieldsSeed,
): Promise<SearchProviderStep2Result> {
  type SubStep = { kind: "field"; field: SearchFieldDescriptor } | { kind: "credential" } | { kind: "toggle" };
  const subSteps: SubStep[] = [
    ...provider.fields.map((field): SubStep => ({ kind: "field", field })),
    ...(provider.credentialSchema.required ? [{ kind: "credential" } as const] : []),
    { kind: "toggle" },
  ];
  const fields: Record<string, string> = { ...seed.fields };
  let credential = seed.credential;
  let setActive = seed.setActive;
  let index = 0;
  while (index < subSteps.length) {
    const step = subSteps[index];
    if (step === undefined) break;
    if (step.kind === "field") {
      const result = await promptSearchFieldStep(otui, r, step.field, fields[step.field.id] ?? step.field.defaultValue ?? "");
      if (result.kind === "back") {
        index -= 1;
        if (index < 0) return { kind: "back" };
        continue;
      }
      fields[step.field.id] = result.value;
      index += 1;
      continue;
    }
    if (step.kind === "credential") {
      const result = await promptSearchCredentialStep(otui, r, {
        label: provider.credentialSchema.label ?? `${provider.displayName} credential`,
      });
      if (result.kind === "back") {
        index -= 1;
        if (index < 0) return { kind: "back" };
        continue;
      }
      credential = result.kind === "key" ? result.value : undefined;
      index += 1;
      continue;
    }
    const toggle = await promptSetActiveProviderStep(otui, r);
    if (toggle === undefined) {
      index -= 1;
      if (index < 0) return { kind: "back" };
      continue;
    }
    setActive = toggle;
    index += 1;
  }
  return { kind: "done", fields, credential, setActive };
}

/**
 * Step 3 (AC6): `configure()` then `test()`. On success, `select()` too when
 * the toggle was Yes — the exact call `/search-connect` already makes. `retry`
 * (Esc on the failure screen) sends the caller back to step 2 without closing
 * the modal.
 */
function runSearchProviderTestStep(
  otui: OpenTui,
  target: StepTarget,
  controller: SearchProviderController,
  provider: SearchProviderDescriptor,
  fields: Record<string, string>,
  credential: string | undefined,
  setActive: boolean,
): Promise<"done" | "retry"> {
  const r = stepRenderer(target);
  return new Promise((resolve) => {
    let settled: "success" | "failure" | undefined;
    // Set once the step is gone. The test below keeps running after an Esc in
    // the dialog, and must neither make the provider active behind the
    // operator's back nor write to a status line that no longer exists.
    let left = false;
    const modal = isModalChrome(target);
    let surface: StepSurface | undefined;
    if (modal) {
      // In the dialog ModalHost owns Esc and always closes. Closing mid-test or
      // on a failure is a retry (back to the fields); after a success the result
      // is already saved, so it is simply done.
      surface = openStepSurface(otui, target, {
        id: "search-test-picker",
        title: `Test '${provider.id}'`,
        tab: "Test",
        hint: "",
        footer: [
          { key: "Enter", label: "close after success" },
          { key: "esc", label: "back" },
        ],
        contentRows: 2,
        onEscape: () => {
          left = true;
          unsub();
          resolve(settled === "success" ? "done" : "retry");
        },
      });
    }
    // The overlay keeps its own box: its Esc only acts on a failure and its
    // Enter only on a success, which the generic surface cannot express.
    const box = surface?.body ?? overlayBox(otui, r, "search-test-picker");
    if (surface === undefined) r.root.add(box);
    const status = new otui.TextRenderable(r, { id: "st-title", content: otui.t`${boldChunk(otui, `Testing '${provider.id}'`)} ${dimChunk(otui, "...")}` });
    box.add(status);
    const cleanup = (): void => {
      left = true;
      unsub();
      if (surface !== undefined) surface.close();
      else r.root.remove(box);
    };
    const unsub = onKeypress(r, (key) => {
      if (!modal && settled === "failure" && key.name === "escape") {
        cleanup();
        resolve("retry");
        key.preventDefault();
        key.stopPropagation();
      } else if (settled === "success" && (key.name === "return" || key.name === "linefeed" || key.name === "kpenter")) {
        cleanup();
        resolve("done");
        key.preventDefault();
        key.stopPropagation();
      }
    });
    void (async () => {
      // The same controller operation the argument paths use, so the wizard is
      // not a third hand-rolled copy of configure -> test -> select and cannot
      // drift from them.
      const connected = await controller.connect(provider.id, fields, credential, { activate: setActive, isCancelled: () => left });
      if (left) {
        return; // backed out mid-test: nothing to show
      }
      if (!connected.ok) {
        settled = "failure";
        const reason = describeConnectionFailure(connected.reason === "not-configurable" ? undefined : connected.reason, provider.id);
        status.content = otui.t`${roleChunk(otui, "error", "✗")} ${boldChunk(otui, `'${provider.id}' test failed: ${reason}`)} ${dimChunk(otui, "(Esc to go back and retry)")}`;
        return;
      }
      settled = "success";
      const scope = connected.servesPages ? " (web_search and web_fetch)" : "";
      status.content = connected.active
        ? otui.t`${roleChunk(otui, "ok", "✓")} ${boldChunk(otui, `'${provider.id}' configured, tested, and set as active${scope}`)} ${dimChunk(otui, "(Enter to close)")}`
        : connected.activationReason !== undefined
          ? otui.t`${roleChunk(otui, "ok", "✓")} ${boldChunk(otui, `'${provider.id}' configured and tested`)} ${dimChunk(otui, `but could not be set active (${connected.activationReason})`)} ${dimChunk(otui, "(Enter to close)")}`
          : otui.t`${roleChunk(otui, "ok", "✓")} ${boldChunk(otui, `'${provider.id}' configured and tested successfully`)} ${dimChunk(otui, "(Enter to close)")}`;
    })();
  });
}

/**
 * The `/search-provider` bare-arg wizard (AC1): provider select → fields/
 * credential/active-toggle → test result. Mirrors `selectProviderModelInTui`'s
 * step/Esc-back shape but drives `SearchProviderController` instead of the
 * LLM-provider picker; `/search-provider <id> ...` and `/search-connect` stay
 * on their existing text-parsing paths (AC2, AC3) — this is only wired into
 * the bare-arg branch.
 */
export async function searchProviderWizardInTui(
  otui: OpenTui,
  r: StepTarget,
  controller: SearchProviderController,
): Promise<void> {
  const providers = controller.configurable();
  providerLoop: while (true) {
    const provider = await pickSearchProviderStep(otui, r, providers);
    if (provider === undefined) {
      return; // Esc at step 1: cancel, no state mutated (AC4)
    }
    let seed: SearchProviderFieldsSeed = { fields: { ...provider.defaults }, credential: undefined, setActive: false };
    while (true) {
      const step2 = await runSearchProviderFieldsStep(otui, r, provider, seed);
      if (step2.kind === "back") {
        continue providerLoop;
      }
      seed = { fields: step2.fields, credential: step2.credential, setActive: step2.setActive };
      const result = await runSearchProviderTestStep(otui, r, controller, provider, seed.fields, seed.credential, seed.setActive);
      if (result === "done") {
        return;
      }
      // "retry": Esc on the failure screen loops back into step 2 with the
      // just-entered values preserved so a typo'd field/credential can be fixed.
    }
  }
}

/**
 * Ask for a local provider endpoint, keeping its configured value editable.
 *
 * `notice` is set only on the retry, after a probe of this endpoint already
 * failed: same shape as `promptApiKeyStep`'s, and for the same reason — the
 * operator is being asked a second time and deserves the provider's own words
 * for why.
 */
function promptBaseUrlStep(
  otui: OpenTui,
  target: StepTarget,
  label: string,
  baseUrl: string,
  notice?: string,
): Promise<string | undefined> {
  const r = stepRenderer(target);
  return new Promise((resolve) => {
    const surface = openStepSurface(otui, target, {
      id: "base-url-picker",
      title: `${label} endpoint URL`,
      tab: "Endpoint",
      hint: "(Enter · Esc to go back)",
      footer: inputStepFooter("back"),
      contentRows: notice !== undefined ? 6 : 4,
      onEscape: () => {
        input.blur();
        resolve(undefined);
      },
    });
    const box = surface.body;
    if (notice !== undefined) {
      box.add(new otui.TextRenderable(r, { id: "bp-notice", content: otui.t`${roleChunk(otui, "error", "✗")} ${notice}`, marginTop: 1 }));
    }
    box.add(new otui.TextRenderable(r, { id: "bp-note", content: otui.t`${dimChunk(otui, "Edit host and port before discovering models")}`, marginTop: 1 }));
    const input = new otui.InputRenderable(r, { id: "bp-input", value: baseUrl, marginTop: 1 });
    box.add(input);
    input.focus();
    const cleanup = (): void => { input.blur(); surface.close(); };
    input.on(otui.InputRenderableEvents.ENTER, () => { const value = input.value.trim(); cleanup(); resolve(value.length > 0 ? value : undefined); });
  });
}

/**
 * API-key entry step. Enter with text → `key`; empty Enter → `skip` (proceed without
 * a key); Esc → `back` (return to the previous step). Absolute overlay; removes its
 * key handler on close.
 */
function promptApiKeyStep(
  otui: OpenTui,
  target: StepTarget,
  opts: {
    label: string;
    envKey: string;
    placeholder?: string;
    notice?: string;
    /** Where the key goes, when it is not the env var `envKey` (a further account keeps its own). */
    storedAs?: string;
  },
): Promise<KeyStepResult> {
  const r = stepRenderer(target);
  return new Promise((resolve) => {
    const surface = openStepSurface(otui, target, {
      id: "key-picker",
      title: `Paste your ${opts.label} API key`,
      tab: "API key",
      hint: "(Enter · Esc to go back)",
      footer: [
        { key: "Enter", label: "save (empty = skip)" },
        { key: "esc", label: "back" },
      ],
      contentRows: opts.notice !== undefined ? 6 : 4,
      onEscape: () => {
        keyInput.blur();
        resolve({ kind: "back" });
      },
    });
    const box = surface.body;
    if (opts.notice !== undefined) {
      // Why they are being asked again, in the provider's own words.
      box.add(new otui.TextRenderable(r, { id: "kp-notice", content: otui.t`${roleChunk(otui, "error", "✗")} ${opts.notice}`, marginTop: 1 }));
    }
    box.add(
      new otui.TextRenderable(r, {
        id: "kp-note",
        content: otui.t`${dimChunk(otui, `${opts.storedAs ?? `Set as ${opts.envKey}`} · saved to your keryx config dir (owner-only, 0600)`)}`,
        marginTop: 1,
      }),
    );
    const keyInput = new otui.InputRenderable(r, { id: "kp-input", placeholder: opts.placeholder ?? "sk-...", marginTop: 1 });
    box.add(keyInput);
    keyInput.focus();
    const cleanup = (): void => {
      keyInput.blur();
      surface.close();
    };
    keyInput.on(otui.InputRenderableEvents.ENTER, () => {
      const value = keyInput.value.trim();
      cleanup();
      resolve(value.length > 0 ? { kind: "key", value } : { kind: "skip" });
    });
  });
}

type AuthMethodChoice = "device-code" | "api-key";

function pickAuthMethodStep(
  otui: OpenTui,
  target: StepTarget,
  providerLabel: string,
  methods: readonly AuthMethodChoice[],
  /** The provider (or account) id: the device-code label follows its type, not its display name. */
  provider: string,
  dir?: string,
): Promise<AuthMethodChoice | undefined> {
  const r = stepRenderer(target);
  return new Promise((resolve) => {
    const surface = openStepSurface(otui, target, {
      id: "auth-method-picker",
      title: `How to connect ${providerLabel}`,
      tab: "Sign-in",
      hint: "(↑/↓, Enter · Esc to go back)",
      footer: selectStepFooter("back"),
      contentRows: selectBoxHeight(methods.length, true),
      onEscape: () => {
        select.blur();
        resolve(undefined);
      },
    });
    const descriptions: Record<AuthMethodChoice, string> = {
      "device-code": deviceCodeMethodLabel(provider, dir),
      "api-key": "Manually enter API Key",
    };
    const select = new otui.SelectRenderable(r, {
      id: "amp-select",
      width: surface.modal ? "100%" : 60,
      height: selectBoxHeight(methods.length, true),
      showScrollIndicator: true,
      options: methods.map((m) => ({ name: m, description: descriptions[m] })),
      ...selectThemeColors(getTheme()),
    });
    surface.body.add(select);
    select.focus();
    const cleanup = (): void => {
      select.blur();
      surface.close();
    };
    select.on(otui.SelectRenderableEvents.ITEM_SELECTED, () => {
      const chosen = select.getSelectedOption();
      cleanup();
      resolve(chosen === null ? undefined : (chosen.name as AuthMethodChoice));
    });
  });
}

function runDeviceLoginInTui(otui: OpenTui, target: StepTarget, provider: string, dir?: string, fetchFn: typeof fetch = globalThis.fetch): Promise<boolean> {
  const r = stepRenderer(target);
  return new Promise((resolve) => {
    const controller = new AbortController();
    const surface = openStepSurface(otui, target, {
      id: "device-login",
      title: deviceCodeMethodLabel(provider, dir),
      tab: "Device login",
      hint: "(Esc to cancel)",
      footer: [{ key: "esc", label: "cancel" }],
      contentRows: 4,
      onEscape: () => {
        // Stops the authorization poll: closing the screen must not leave it running.
        controller.abort();
        resolve(false);
      },
    });
    const status = new otui.TextRenderable(r, { id: "dl-status", content: otui.t`${dimChunk(otui, "Requesting a device code…")}`, marginTop: 1 });
    surface.body.add(status);
    const cleanup = (): void => {
      surface.close();
    };
    void loginDeviceCode({
      provider,
      fetch: (input, init) => fetchFn(input, init),
      signal: controller.signal,
      ...(dir !== undefined ? { dir } : {}),
      onChallenge: (challenge) => {
        status.content = otui.t`${boldChunk(otui, challenge.userCode)}\n${dimChunk(otui, challenge.verificationUri)}\n${dimChunk(otui, "Open that URL on any device and enter the code. Waiting for authorization…")}`;
        openVerificationUrl(challenge.verificationUriComplete ?? challenge.verificationUri);
      },
    }).then((result) => {
      if (controller.signal.aborted) {
        return;
      }
      if (result.ok) {
        cleanup();
        applyOAuthAccessToEnv(dir);
        resolve(true);
        return;
      }
      status.content = otui.t`${roleChunk(otui, "error", "✗")} ${boldChunk(otui, result.error)} ${dimChunk(otui, "(Esc to go back)")}`;
    }).catch((err) => {
      if (controller.signal.aborted) {
        return;
      }
      const message = err instanceof Error ? err.message : "device authorization failed";
      status.content = otui.t`${roleChunk(otui, "error", "✗")} ${boldChunk(otui, message)} ${dimChunk(otui, "(Esc to go back)")}`;
    });
  });
}

/**
 * Resolve models for the picker: always probe the live `/models` endpoint when
 * the provider is OpenAI-compat (network available + optional Bearer key);
 * curated registry list is offline/401 fallback only.
 */
export async function modelsForPicker(
  prov: DetectedProvider,
  deps: { fetch?: typeof fetch; env?: Record<string, string | undefined>; configDir?: string } = {},
): Promise<ModelsResolveResult> {
  return await resolveModelsForPicker(deps.fetch ?? globalThis.fetch, prov, deps.env ?? process.env, { ...(deps.configDir !== undefined ? { configDir: deps.configDir } : {}) });
}

/**
 * Is this empty model list plausibly the endpoint's fault, rather than the
 * credential's or the provider's?
 *
 * A typo'd base URL reaches the picker as `unreachable` (DNS, TLS, timeout —
 * nothing answered at all) or as `http` (something answered, but not a model
 * list: a wrong host, or a path that is not this provider's). Both are worth
 * re-opening the endpoint step for.
 *
 * The other two kinds deliberately are not. `rejected` is the credential's
 * business — the endpoint was found and it spoke, it just refused the key — and
 * the picker fixes that by asking for the key instead. `empty` means the
 * endpoint was correct and answered honestly that it has no models; re-asking
 * for a URL there sends the operator hunting a fault that is not theirs.
 *
 * Pure and exported so the decision is asserted without a terminal, the same
 * way `modelsFailureLine` makes the wording testable.
 *
 * Declared as a type guard because a `true` answer necessarily means there IS
 * a failure — the caller needs exactly that to hand it to `modelsFailureLine`
 * for the notice.
 */
export function endpointMayBeAtFault(failure: ModelsFailure | undefined): failure is ModelsFailure {
  return failure?.kind === "unreachable" || failure?.kind === "http";
}

/**
 * The line the model picker shows when the list is empty.
 *
 * `undefined` when there are models, or when the emptiness carries no
 * explanation (an offline `fake`/`ollama` entry that never probed).
 */
export function modelPickerNotice(label: string, result: ModelsResolveResult): string | undefined {
  if (result.models.length > 0 || result.failure === undefined) {
    return undefined;
  }
  return modelsFailureLine(label, result.failure);
}

/** Provider-selection step. Resolves the chosen provider, or `undefined` on Esc/cancel. */
function pickProviderStep(otui: OpenTui, target: StepTarget, detected: DetectedProvider[]): Promise<DetectedProvider | undefined> {
  const r = stepRenderer(target);
  return new Promise((resolve) => {
    const surface = openStepSurface(otui, target, {
      id: "picker",
      title: "Select a provider",
      tab: "Providers",
      hint: "(↑/↓, Enter · Esc to cancel)",
      footer: selectStepFooter("cancel"),
      contentRows: selectBoxHeight(detected.length, true),
      onEscape: () => {
        provSelect.blur();
        resolve(undefined);
      },
    });
    const box = surface.body;
    // Match by the displayed label (unique) so registry ids stay hidden but resolvable.
    const labelOf = (d: DetectedProvider): string => d.label ?? d.name;
    const provSelect = new otui.SelectRenderable(r, {
      id: "picker-provider",
      width: surface.modal ? "100%" : 60,
      // Descriptions are shown → 2 rows per item, so height must be 2× the count
      // or only half the providers stay visible (flow 084 fix).
      height: selectBoxHeight(detected.length, true),
      showScrollIndicator: true,
      options: detected.map((d) => ({ name: labelOf(d), description: d.note ?? `${d.models.length} model(s)` })),
      ...selectThemeColors(getTheme()),
    });
    box.add(provSelect);
    provSelect.focus();
    const cleanup = (): void => {
      provSelect.blur();
      surface.close();
    };
    provSelect.on(otui.SelectRenderableEvents.ITEM_SELECTED, () => {
      const chosen = provSelect.getSelectedOption();
      cleanup();
      resolve(chosen === null ? undefined : detected.find((d) => labelOf(d) === chosen.name));
    });
  });
}

/** The two tabs of the `/connect` dialog. */
type ProvidersTabId = "connected" | "add";

/** What the tabbed `/connect` step resolved to. The caller closes the dialog first, runs the wizard, and reopens it. */
type ProvidersTabAction =
  | { kind: "close" }
  /** A Connected-tab label: pick this provider's model. */
  | { kind: "pick"; provider: DetectedProvider }
  /** An Add-tab [Connect]: run the connect sequence for this provider. */
  | { kind: "connect"; provider: DetectedProvider }
  /** The Add-tab "Add custom provider" row. */
  | { kind: "custom" }
  /** An Add-tab "another account" row (flow 542): name, create and connect a further account of `typeRow`'s type. */
  | { kind: "add-account"; typeRow: DetectedProvider }
  /** A Connected-tab [Rename] (flow 542): rename this account. */
  | { kind: "rename"; provider: DetectedProvider };

/** A one-line result shown under the tab header (never carries a credential). */
interface ProvidersNotice {
  tone: "ok" | "error" | "info";
  text: string;
}

/** {@link pickProvidersTabbedStep}'s inputs. */
interface ProvidersTabbedStepOptions {
  /** The connected providers. Shared with the caller and shrunk in place on a disconnect. */
  connected: DetectedProvider[];
  /** Every detected provider, connected or not: the Add tab's rows (plus the custom entry). */
  all: readonly DetectedProvider[];
  /** The tab to open on; forced to `add` when nothing is connected. */
  initialTab: ProvidersTabId;
  notice?: ProvidersNotice;
  /** A provider to highlight on the tab being opened. */
  focusName?: string;
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  configDir?: string;
  /**
   * Called synchronously right after a successful disconnect, before the row
   * is removed from the list — so the caller can tell whether the CURRENT
   * session's active provider was just disconnected (AC7) without this step
   * knowing anything about session state itself. `sharedWith` (flow 304
   * review finding #2) names every OTHER provider this same disconnect also
   * affected (e.g. built-in `zai`/`zai-coding` sharing `ZAI_API_KEY`) — empty
   * when none.
   */
  onDisconnected?: (name: string, sharedWith: readonly string[]) => void;
}

const PROVIDERS_TABS: readonly { id: ProvidersTabId; label: string }[] = [
  { id: "connected", label: "Connected" },
  { id: "add", label: "Add provider" },
];

// Each footer stays under ~42 columns so it fits the 80x24 panel (the sidebar
// takes the rest); Esc is already shown in the dialog's own header.
const PROVIDERS_FOOTERS: Record<ProvidersTabId, readonly ModalFooterAction[]> = {
  connected: [
    { key: "↑/↓", label: "row" },
    { key: "←/→", label: "action" },
    { key: "Enter", label: "run" },
    { key: "a", label: "add" },
  ],
  add: [
    { key: "↑/↓", label: "row" },
    { key: "←/→", label: "Connect/Test" },
    { key: "Enter", label: "run" },
  ],
};

/** Clip `text` to `max` columns with an ellipsis. */
function clipText(text: string, max: number): string {
  if (max <= 1) return "";
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * The [Test] probe of the Add provider tab, shared with Telegram's `/connect`.
 * With `requireCredential`, a provider that needs a key and has none answers
 * `no-credential` without sending anything (an anonymous request could only
 * come back 401).
 */
export async function probeProviderConnection(
  name: string,
  deps: {
    fetch?: typeof fetch;
    env?: Record<string, string | undefined>;
    configDir?: string;
    requireCredential: boolean;
    /** Called once, right before the network call. */
    onStart?: () => void;
  },
): Promise<ProviderProbeOutcome> {
  const provider = connectionProviderByName(name, deps.configDir);
  if (provider === undefined) return { kind: "unknown" };
  const env = deps.env ?? process.env;
  if (deps.requireCredential && (provider.requiresApiKey ?? true) && classifyProviderConnection(name, env, deps.configDir).kind === "no-credential") {
    return { kind: "no-credential" };
  }
  deps.onStart?.();
  // Flow 327 (AC2/AC13): refresh the model-profile store from this same
  // probe and mention the diff in the result line.
  let profileSummary: ProfileRefreshSummary | undefined;
  const result = await testProviderConnection(provider, deps.fetch ?? globalThis.fetch, env, {
    ...(deps.configDir !== undefined ? { dir: deps.configDir } : {}),
    onSummary: (s) => {
      profileSummary = s;
    },
  });
  if (result.source === "live") {
    return { kind: "live", modelCount: result.models.length, ...(profileSummary !== undefined ? { profileSummary } : {}) };
  }
  return { kind: "failed", failure: result.failure ?? { kind: "empty" } };
}

/** What a status line under a row can hold: plain text or styled text. */
type StatusContent = string | ReturnType<OpenTui["t"]>;

/**
 * `/connect`'s dialog (flow 304 AC1–AC3, flow 471): ONE "Providers" dialog with
 * two tabs.
 *
 * - **Connected** — one row per connected provider, drawn like the queue dock's
 *   rows: a label (Enter/click selects the provider) plus `[Test]` and
 *   `[Disconnect]` buttons built by the SAME `smallActionButton` the queue dock
 *   uses, and an `[Add provider]` button that opens the other tab. A provider
 *   account (flow 542) reads `name (Type)` and also gets `[Rename]`.
 * - **Add provider** — every detected provider (connected or not) plus "Add
 *   custom provider", each with `[Connect]` and `[Test]`. A connected type that
 *   can have several accounts is followed by an "Another <type> account" row.
 *
 * Row/action navigation reuses `stepQueueNavIndex`/`clampQueueNavIndex` for
 * up/down and `stepConnectRowAction`/`stepAddNavAction` for left/right. Tabs
 * switch with 1/2, Tab, the mouse and `[Add provider]`/`a`. Long lists scroll in
 * a window sized to the body, so the dialog fits 80x24 with its footer.
 *
 * The step only reports what was chosen; running the wizard is the caller's
 * job (see {@link runProvidersModal}), after this dialog has closed.
 *
 * No separate `chrome.addOverlaySource` registration is needed: this step
 * already runs inside the caller's `chrome.withOverlay(...)`, whose
 * `overlayDepth` counter stays incremented for the step's entire lifetime.
 */
function pickProvidersTabbedStep(otui: OpenTui, target: StepTarget, opts: ProvidersTabbedStepOptions): Promise<ProvidersTabAction> {
  const r = stepRenderer(target);
  return new Promise((resolve) => {
    const connected = opts.connected;
    // Flow 542: one read of the account store for this opening of the dialog;
    // the caller reopens the step after anything that changes it.
    const accounts: AccountIndex = loadAccountIndex(opts.configDir);
    const addRows = (): DetectedProvider[] => {
      const offers = addAccountOfferTypes(opts.all, connected, accounts);
      const rows: DetectedProvider[] = [];
      for (const d of opts.all) {
        rows.push(d);
        if (offers.has(d.name)) rows.push(addAccountRow(d));
      }
      rows.push(CUSTOM_ADD_ENTRY);
      return rows;
    };
    const rowsOf = (tabId: ProvidersTabId): readonly DetectedProvider[] => (tabId === "connected" ? connected : addRows());
    const isConnected = (name: string): boolean => connected.some((d) => d.name === name);
    /** An Add-tab row with only [Connect]: the custom entry and the "another account" rows. */
    const isSingleActionRow = (name: string): boolean => name === CUSTOM_PROVIDER_ADD_ID || addAccountRowType(name) !== undefined;
    const renamable = (d: DetectedProvider | undefined): boolean => d !== undefined && canRenameAccount(d.name, accounts);

    let tab: ProvidersTabId = connected.length === 0 ? "add" : opts.initialTab;
    const selected: Record<ProvidersTabId, number> = { connected: 0, add: 0 };
    const windowStart: Record<ProvidersTabId, number> = { connected: 0, add: 0 };
    let connectAction: ConnectRowAction = "label";
    let addAction: AddNavAction = "connect";
    let pendingDisconnect: string | undefined;
    let resolved = false;
    let notice = opts.notice;
    let nextNotice: ProvidersNotice | undefined;
    let rendered = false;
    let bodyBox: Box | undefined;
    let addHint: InstanceType<OpenTui["TextRenderable"]> | undefined;
    const addHintContent = (total: number): ReturnType<OpenTui["t"]> =>
      otui.t`${dimChunk(otui, `Connect saves a key or login · Test checks it   ${total === 0 ? 0 : selected.add + 1}/${total}`)}`;
    let bodyWidth = 70;
    let bodyHeight = 15;
    const statuses = new Map<string, StatusContent>();
    interface RowBlock {
      tab: ProvidersTabId;
      index: number;
      name: string;
      outer: Box;
      labelText: InstanceType<OpenTui["TextRenderable"]>;
      status: InstanceType<OpenTui["TextRenderable"]>;
      first: { box: Box; setActive: (active: boolean) => void };
      second?: { box: Box; setActive: (active: boolean) => void };
      /** A Connected account row's [Rename] (flow 542). */
      third?: { box: Box; setActive: (active: boolean) => void };
    }
    let blocks: RowBlock[] = [];

    // An account shows its name and type (flow 542); any other row its own label.
    const typeLabelOf = (type: string): string | undefined => opts.all.find((d) => d.name === type)?.label;
    const labelOf = (d: DetectedProvider): string => accountRowLabel(d, typeLabelOf(accounts.typeOf(d.name)), accounts);
    // Flow 309 (AC6): decorate each Connected row with the CACHED catalog's
    // status, balance (when known) and reading age — read once, synchronously,
    // when this step opens. Additive only: it never changes which providers are
    // listed (that stays `filterConnectedDetectedProviders`'s live probe,
    // called by this step's caller) or what `[Test]` does — a provider with no
    // cache entry yet just shows its plain note.
    const catalogCache = loadProviderCatalogCache(opts.configDir);
    const noteOf = (d: DetectedProvider): string => {
      const base = d.note ?? `${d.models.length} model(s)`;
      const entry = catalogCache?.providers[d.name];
      const full =
        entry === undefined
          ? base
          : `${base} · ${describeCatalogStatus(entry.status)}${entry.balance !== undefined ? ` · ${formatBalance(entry.balance)}` : ""} · ${formatCatalogAge(entry.fetchedAt)}`;
      // [Test] and [Disconnect] take ~22 columns, an inline [Rename] ~9 more; a
      // narrow dialog (80x24) clips the note instead of wrapping it into the next line.
      return clipText(full, bodyWidth - (renameInline(d) ? 33 : 24) - labelOf(d).length);
    };
    // [Rename] sits on the row when the label and some of its note still fit
    // beside three buttons; otherwise on the row's second line, by its status.
    const renameInline = (d: DetectedProvider): boolean => renamable(d) && bodyWidth - 33 - labelOf(d).length >= 10;
    const addNoteOf = (d: DetectedProvider): string => {
      if (d.name === CUSTOM_PROVIDER_ADD_ID) return "OpenAI-compatible · name, URL, key, models";
      if (addAccountRowType(d.name) !== undefined) return clipText(d.note ?? "", bodyWidth - 16 - labelOf(d).length);
      // Buttons (Connect, Test) take ~22 columns; keep the row on one line.
      const room = bodyWidth - 24 - labelOf(d).length - (isConnected(d.name) ? 13 : 0);
      return clipText(d.note ?? `${d.models.length} model(s)`, room);
    };

    const statusKey = (tabId: ProvidersTabId, name: string): string => `${tabId}:${name}`;
    function setStatus(tabId: ProvidersTabId, name: string, content: StatusContent): void {
      statuses.set(statusKey(tabId, name), content);
      const block = blocks.find((b) => b.tab === tabId && b.name === name);
      if (block !== undefined) block.status.content = content;
    }

    /** The label's text for a row, bold when its action is the highlighted one. */
    function labelContent(block: Pick<RowBlock, "tab" | "index" | "name">, d: DetectedProvider): ReturnType<OpenTui["t"]> {
      const active = block.index === selected[block.tab];
      if (block.tab === "connected") {
        const head = active && connectAction === "label" ? boldChunk(otui, labelOf(d)) : labelOf(d);
        return otui.t`${head}  ${dimChunk(otui, noteOf(d))}`;
      }
      const head = active ? boldChunk(otui, labelOf(d)) : labelOf(d);
      const mark = isConnected(d.name) ? roleChunk(otui, "ok", "  ✓ connected") : "";
      return otui.t`${head}${mark}  ${dimChunk(otui, addNoteOf(d))}`;
    }

    /** Cancel an armed Disconnect confirmation on any OTHER action, so it never fires from a stale arm. */
    function clearPending(): void {
      if (pendingDisconnect === undefined) return;
      const armed = pendingDisconnect;
      pendingDisconnect = undefined;
      setStatus("connected", armed, "");
    }

    function applyHighlight(): void {
      if (tab === "add" && addHint !== undefined) addHint.content = addHintContent(rowsOf("add").length);
      for (const block of blocks) {
        const d = rowsOf(block.tab)[block.index];
        if (d === undefined) continue;
        const active = block.index === selected[block.tab];
        block.outer.backgroundColor = active ? getTheme().highlight : undefined;
        block.labelText.content = labelContent(block, d);
        if (block.tab === "connected") {
          block.first.setActive(active && connectAction === "test");
          block.second?.setActive(active && connectAction === "disconnect");
          block.third?.setActive(active && connectAction === "rename");
        } else {
          block.first.setActive(active && (addAction === "connect" || block.second === undefined));
          block.second?.setActive(active && addAction === "test");
        }
      }
    }

    function finish(value: ProvidersTabAction): void {
      if (resolved) return;
      resolved = true;
      unsub();
      surface?.close();
      resolve(value);
    }

    async function runTest(tabId: ProvidersTabId, name: string): Promise<void> {
      const d = rowsOf(tabId).find((row) => row.name === name);
      if (d === undefined) return;
      // The probe, the "no credential" rule and the failure wording are shared
      // with Telegram's /connect [Test] (see `probeProviderConnection`).
      const outcome = await probeProviderConnection(name, {
        ...(opts.fetch !== undefined ? { fetch: opts.fetch } : {}),
        ...(opts.env !== undefined ? { env: opts.env } : {}),
        ...(opts.configDir !== undefined ? { configDir: opts.configDir } : {}),
        requireCredential: tabId === "add",
        onStart: () => setStatus(tabId, name, otui.t`${dimChunk(otui, "testing…")}`),
      });
      // The row (or the whole step) may be gone by the time the probe resolves
      // — Esc, a selection or a disconnect elsewhere. Write nothing then.
      if (resolved) return;
      switch (outcome.kind) {
        case "unknown":
          setStatus(tabId, name, otui.t`${roleChunk(otui, "error", "✗")} unknown provider — cannot test`);
          return;
        case "no-credential":
          setStatus(tabId, name, otui.t`${roleChunk(otui, "attention", "·")} ${NO_CREDENTIAL_TEXT}`);
          return;
        case "live":
          setStatus(tabId, name, otui.t`${roleChunk(otui, "ok", "✓")} ok — ${String(outcome.modelCount)} model(s)${formatProfileSummarySuffix(outcome.profileSummary)}`);
          return;
        case "failed":
          setStatus(tabId, name, otui.t`${roleChunk(otui, "error", "✗")} ${modelsFailureLine(labelOf(d), outcome.failure)}`);
          return;
      }
    }

    function armOrConfirmDisconnect(name: string): void {
      if (!blocks.some((b) => b.tab === "connected" && b.name === name)) return;
      if (pendingDisconnect !== name) {
        clearPending();
        pendingDisconnect = name;
        // flow 304 review finding #2: warn BEFORE the irreversible action when
        // this provider shares its env var with another (e.g. built-in
        // zai/zai-coding both reading ZAI_API_KEY) — classified fresh here,
        // not reused from paint time, since the credential state could have
        // changed since this row was last drawn.
        const env = opts.env ?? process.env;
        const classification = classifyProviderConnection(name, env, opts.configDir);
        const warning = sharedCredentialWarning(classification.sharedWith, classification.envKey);
        const label = labelOf(connected.find((d) => d.name === name) ?? { name, models: [] });
        setStatus(
          "connected",
          name,
          warning === undefined
            ? otui.t`${roleChunk(otui, "attention", "?")} disconnect '${label}'? ${dimChunk(otui, "click/Enter Disconnect again to confirm, Esc to cancel")}`
            : otui.t`${roleChunk(otui, "attention", "?")} disconnect '${label}'? ${roleChunk(otui, "attention", `Note: ${warning}.`)} ${dimChunk(otui, "click/Enter Disconnect again to confirm, Esc to cancel")}`,
        );
        return;
      }
      pendingDisconnect = undefined;
      const result = disconnectProvider(name, opts.env ?? process.env, opts.configDir);
      if (!result.ok) {
        setStatus("connected", name, otui.t`${roleChunk(otui, "error", "✗")} not removed — ${result.reason ?? "unknown reason"}`);
        return;
      }
      opts.onDisconnected?.(name, result.sharedWith);
      const at = connected.findIndex((d) => d.name === name);
      if (at >= 0) connected.splice(at, 1);
      statuses.delete(statusKey("connected", name));
      if (connected.length === 0) {
        // Nothing left to manage here: the Add tab is the only useful place.
        switchTab("add", { tone: "info", text: "No providers connected. Add one below." });
        return;
      }
      paint();
    }

    function switchTab(id: ProvidersTabId, withNotice?: ProvidersNotice): void {
      if (tab === id) return;
      nextNotice = withNotice;
      surface?.setTab(id);
    }

    /** Move the selection by one row; repaint when it leaves the visible window. */
    function moveSelection(direction: "up" | "down"): void {
      const total = rowsOf(tab).length;
      selected[tab] = stepQueueNavIndex(selected[tab], total, direction);
      if (addCustomRowSelected()) addAction = "connect";
      // A row with no [Rename] cannot keep it highlighted.
      if (tab === "connected" && connectAction === "rename" && !renamable(connected[selected.connected])) connectAction = "label";
      const start = windowStart[tab];
      if (selected[tab] < start || selected[tab] >= start + capacityRows()) paint();
      else applyHighlight();
    }

    /** Whether the highlighted Add-tab row has only [Connect] (the custom entry, an "another account" row). */
    function addCustomRowSelected(): boolean {
      if (tab !== "add") return false;
      const row = rowsOf("add")[selected.add];
      return row !== undefined && isSingleActionRow(row.name);
    }

    /** Step the Connected tab's highlighted action; Rename only on a row that has it. */
    function stepConnectedAction(direction: "left" | "right"): void {
      connectAction = stepConnectRowAction(connectAction, direction, renamable(connected[selected.connected]));
    }

    function capacityRows(): number {
      // header row + the notice row (when shown) + one spare line; a row is two lines (label + status).
      return Math.max(1, Math.floor((bodyHeight - 2 - (notice === undefined ? 0 : 1)) / 2));
    }

    function runAddSelection(d: DetectedProvider): void {
      if (d.name === CUSTOM_PROVIDER_ADD_ID) {
        finish({ kind: "custom" });
        return;
      }
      const accountType = addAccountRowType(d.name);
      if (accountType !== undefined) {
        const typeRow = opts.all.find((row) => row.name === accountType);
        if (typeRow !== undefined) finish({ kind: "add-account", typeRow });
        return;
      }
      finish({ kind: "connect", provider: d });
    }

    function paint(): void {
      if (bodyBox === undefined) return;
      const body = bodyBox;
      clearTranscriptChildren(body);
      blocks = [];
      const rows = rowsOf(tab);
      selected[tab] = clampQueueNavIndex(selected[tab], rows.length);

      // Header: the tab's one-line context + its call to action.
      const header = new otui.BoxRenderable(r, { id: `prov-${tab}-header`, width: "100%", flexDirection: "row", flexShrink: 0 });
      if (tab === "connected") {
        const addButton = smallActionButton(otui, r, "Add provider", "cp-add-provider", getTheme().focus, () => {
          clearPending();
          switchTab("add");
        });
        addButton.box.marginLeft = 0;
        header.add(addButton.box);
        header.add(new otui.TextRenderable(r, { id: "cp-count", marginLeft: 1, content: otui.t`${dimChunk(otui, `${connected.length} connected`)}` }));
      } else {
        addHint = new otui.TextRenderable(r, { id: "ap-hint", content: addHintContent(rows.length) });
        header.add(addHint);
      }
      body.add(header);
      if (notice !== undefined) {
        const icon = notice.tone === "ok" ? roleChunk(otui, "ok", "✓") : notice.tone === "error" ? roleChunk(otui, "error", "✗") : dimChunk(otui, "·");
        body.add(new otui.TextRenderable(r, { id: "prov-notice", content: otui.t`${icon} ${notice.text}`, flexShrink: 0 }));
      }
      if (rows.length === 0) {
        body.add(new otui.TextRenderable(r, { id: "cp-empty", content: otui.t`${dimChunk(otui, "Nothing connected yet. Press a, or open Add provider.")}` }));
        return;
      }

      // Window the rows so header + rows + footer fit the dialog.
      const cap = capacityRows();
      let start = windowStart[tab];
      if (selected[tab] < start) start = selected[tab];
      else if (selected[tab] >= start + cap) start = selected[tab] - cap + 1;
      start = Math.max(0, Math.min(start, Math.max(0, rows.length - cap)));
      windowStart[tab] = start;

      const prefix = tab === "connected" ? "cp" : "ap";
      for (let i = start; i < Math.min(rows.length, start + cap); i++) {
        const d = rows[i]!;
        const isCustom = isSingleActionRow(d.name);
        const outer = new otui.BoxRenderable(r, { id: `${prefix}-${d.name}`, width: "100%", flexDirection: "column", flexShrink: 0 });
        const row = new otui.BoxRenderable(r, { id: `${prefix}-${d.name}-row`, width: "100%", flexDirection: "row" });
        const base = { tab, index: i, name: d.name };
        const labelText = new otui.TextRenderable(r, { id: `${prefix}-${d.name}-label-t`, content: labelContent(base, d) });
        const label = new otui.BoxRenderable(r, {
          id: `${prefix}-${d.name}-label`,
          flexGrow: 1,
          minWidth: 0,
          onMouseDown: (event: { stopPropagation: () => void }) => {
            event.stopPropagation();
            clearPending();
            selected[tab] = i;
            if (tab === "connected") {
              connectAction = "label";
              finish({ kind: "pick", provider: d });
              return;
            }
            if (isCustom) addAction = "connect";
            applyHighlight();
          },
        });
        label.add(labelText);
        row.add(label);

        let first: RowBlock["first"];
        let second: RowBlock["second"];
        let third: RowBlock["third"];
        if (tab === "connected") {
          first = smallActionButton(otui, r, "Test", `cp-test-${d.name}`, getTheme().focus, () => {
            clearPending();
            selected.connected = i;
            connectAction = "test";
            applyHighlight();
            void runTest("connected", d.name);
          });
          second = smallActionButton(otui, r, "Disconnect", `cp-disc-${d.name}`, getTheme().error, () => {
            selected.connected = i;
            connectAction = "disconnect";
            applyHighlight();
            armOrConfirmDisconnect(d.name);
          });
          if (renamable(d)) {
            third = smallActionButton(otui, r, "Rename", `cp-rename-${d.name}`, getTheme().focus, () => {
              clearPending();
              selected.connected = i;
              connectAction = "rename";
              finish({ kind: "rename", provider: d });
            });
          }
        } else {
          first = smallActionButton(otui, r, "Connect", `ap-connect-${d.name}`, getTheme().focus, () => {
            selected.add = i;
            addAction = "connect";
            runAddSelection(d);
          });
          if (!isCustom) {
            second = smallActionButton(otui, r, "Test", `ap-test-${d.name}`, getTheme().focus, () => {
              selected.add = i;
              addAction = "test";
              applyHighlight();
              void runTest("add", d.name);
            });
          }
        }
        row.add(first.box);
        if (second !== undefined) row.add(second.box);
        const thirdInline = third !== undefined && renameInline(d);
        if (third !== undefined && thirdInline) row.add(third.box);
        outer.add(row);
        const statusContent = statuses.get(statusKey(tab, d.name)) ?? "";
        if (third !== undefined && !thirdInline) {
          // Narrow dialog: the second line carries [Rename], then the status.
          const line2 = new otui.BoxRenderable(r, { id: `${prefix}-${d.name}-line2`, width: "100%", flexDirection: "row" });
          third.box.marginLeft = 0;
          line2.add(third.box);
          const status = new otui.TextRenderable(r, { id: `${prefix}-${d.name}-status`, content: statusContent, marginLeft: 1, flexGrow: 1, minWidth: 0 });
          line2.add(status);
          outer.add(line2);
          body.add(outer);
          blocks.push({ tab, index: i, name: d.name, outer, labelText, status, first, ...(second !== undefined ? { second } : {}), third });
          continue;
        }
        const status = new otui.TextRenderable(r, { id: `${prefix}-${d.name}-status`, content: statusContent, marginLeft: 1 });
        outer.add(status);
        body.add(outer);
        blocks.push({
          tab, index: i, name: d.name, outer, labelText, status, first,
          ...(second !== undefined ? { second } : {}),
          ...(third !== undefined ? { third } : {}),
        });
      }
      applyHighlight();
    }

    // The dialog calls this synchronously while it opens (before `surface` is
    // assigned) and again on every tab change, mouse click included.
    function renderTab(tabId: string, body: Box, ctx: { width: number; height: number }): void {
      const id: ProvidersTabId = tabId === "add" ? "add" : "connected";
      if (rendered && id !== tab) notice = nextNotice;
      nextNotice = undefined;
      rendered = true;
      // A tab click can arrive while a Disconnect is armed (the dialog stops
      // owning keys only when the arm clears): drop the arm so it cannot fire later.
      if (pendingDisconnect !== undefined) {
        const armed = pendingDisconnect;
        pendingDisconnect = undefined;
        statuses.set(statusKey("connected", armed), "");
      }
      tab = id;
      bodyBox = body;
      bodyWidth = ctx.width;
      bodyHeight = ctx.height;
      if (opts.focusName !== undefined && !focusApplied.has(id)) {
        focusApplied.add(id);
        const at = rowsOf(id).findIndex((d) => d.name === opts.focusName);
        if (at >= 0) selected[id] = at;
      }
      paint();
    }
    const focusApplied = new Set<ProvidersTabId>();

    const rowCount = Math.max(connected.length, addRows().length);
    const surface: TabbedSurface | undefined = openTabbedSurface(otui, target, {
      id: "providers",
      title: "Providers",
      tabs: PROVIDERS_TABS,
      initialTab: tab,
      footerFor: (tabId) => PROVIDERS_FOOTERS[tabId === "add" ? "add" : "connected"],
      contentRows: Math.min(24, rowCount * 2 + 3),
      renderTab,
      ownsKeys: () => pendingDisconnect !== undefined,
      onArrowKeys: (key, direction) => {
        if (resolved) return false;
        if (tab === "connected") stepConnectedAction(direction);
        else if (!addCustomRowSelected()) addAction = stepAddNavAction(addAction, direction);
        applyHighlight();
        key.preventDefault();
        key.stopPropagation();
        return true;
      },
      onEscape: () => finish({ kind: "close" }),
    });

    const unsub = onKeypress(r, (key) => {
      if (resolved) return;
      // Esc while a Disconnect is armed cancels the arm only (flow 304 review
      // finding #4); with nothing armed the dialog's own Esc closes it.
      if (key.name === "escape") {
        if (pendingDisconnect === undefined) return;
        clearPending();
        applyHighlight();
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      if (key.name === "up" || key.name === "down") {
        clearPending();
        moveSelection(key.name);
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      // Reached only while a Disconnect is armed: unarmed, the dialog hands
      // left/right to `onArrowKeys` and stops the key there.
      if (key.name === "left" || key.name === "right") {
        clearPending();
        if (tab === "connected") stepConnectedAction(key.name);
        else if (!addCustomRowSelected()) addAction = stepAddNavAction(addAction, key.name);
        applyHighlight();
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      if (key.name === "return" || key.name === "linefeed" || key.name === "kpenter") {
        const row = rowsOf(tab)[selected[tab]];
        if (row === undefined) return;
        if (tab === "connected") {
          if (connectAction === "label") {
            clearPending();
            finish({ kind: "pick", provider: row });
          } else if (connectAction === "test") {
            clearPending();
            void runTest("connected", row.name);
          } else if (connectAction === "rename") {
            clearPending();
            if (renamable(row)) finish({ kind: "rename", provider: row });
          } else {
            armOrConfirmDisconnect(row.name);
          }
        } else if (addAction === "test" && !isSingleActionRow(row.name)) {
          void runTest("add", row.name);
        } else {
          runAddSelection(row);
        }
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      if (tab === "connected" && key.sequence === "a" && !key.ctrl && !key.meta) {
        clearPending();
        switchTab("add");
        key.preventDefault();
        key.stopPropagation();
      }
    });
  });
}

/** The notice when the key step was skipped for a provider that needs one. */
const NO_KEY_ENTERED_TEXT = "no key entered";

/** Where a connect sequence stopped: the operator went back, or the provider is ready for a model pick. */
type ConnectSequenceResult =
  | {
      kind: "back";
      /** Why the sequence stopped, when it is more than the operator pressing Esc. */
      notice?: string;
    }
  | {
      kind: "ready";
      /** The provider as listed, with the endpoint the sequence settled on. */
      provider: DetectedProvider;
      baseUrl: string | undefined;
      /** The `/models` result the sequence ended on. */
      models: ModelsResolveResult;
      label: string;
    };

/** The seams a connect sequence reads and writes through (all default to the real ones). */
interface ConnectSequenceDeps {
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  configDir?: string;
}

/** How a connect sequence runs. */
interface ConnectSequenceOptions {
  /**
   * True when the operator may enter a key or edit the endpoint; false only for picking an
   * already-connected provider, where neither is asked.
   */
  setup: boolean;
  /**
   * The Add tab's [Connect] (flow 471): a provider that needs a key and still has none after the
   * key step (the operator skipped it) is not connected, so the sequence stops with a notice.
   * The startup and chat-shell wizard leave this off: skipping there keeps the curated models.
   */
  requireKey?: boolean;
  /**
   * A NEW account that does not exist yet (flow 542, SEC-R2-W1-F-001): its key is checked live with
   * the type's own probe at the endpoint it will have, and the record, key and endpoint are written
   * only when that check passes. Left out for every other connect.
   */
  newAccount?: LazyNewAccount;
}
/**
 * One provider's connect sequence, shared by the startup/chat-shell wizard loop
 * (startup, chat shell) and the `/connect` dialog's Add tab: base URL, then
 * credential (login or API key, saved 0600 in the user-global store), then a
 * live `/models` check. It stops there — picking a model is the caller's call,
 * so the Add tab's [Connect] can return to the list without switching the
 * session.
 *
 * `setup` is true when the operator may enter a key or edit the endpoint; false
 * only for picking an already-connected provider, where neither is asked.
 * Esc at any step resolves `back` and saves nothing from that step. A rejected
 * key shows the provider's reason and asks again.
 *
 * IMPORTANT: the key is asked BEFORE `/models` is fetched — Z.AI and most
 * OpenAI-compat gateways return 401 without a Bearer key, and we would
 * otherwise show only the short curated fallback (e.g. stale glm-4.5/4.6).
 */
async function runProviderConnectSequence(
  otui: OpenTui,
  target: StepTarget,
  prov: DetectedProvider,
  deps: ConnectSequenceDeps,
  options: ConnectSequenceOptions,
): Promise<ConnectSequenceResult> {
  const { setup, requireKey = false, newAccount } = options;
  // Picking a connected provider never edits the endpoint or collects a key.
  // Copilot's API host comes from the token exchange (`endpoints.api`),
  // not from typing api.githubcopilot.com — that origin 404s on /v1/models.
  // Decided by TYPE (flow 542): every account of a type locks the same way.
  const type = newAccount?.type ?? providerTypeOf(prov.name, deps.configDir);
  const furtherAccount = newAccount !== undefined || isFurtherAccount(prov.name, deps.configDir);
  // A new account has no record yet, so its endpoint is held until the record is written.
  const saveBaseUrl = (url: string): void => {
    if (newAccount !== undefined) newAccount.saveBaseUrl(url);
    else saveProviderBaseUrl(prov.name, url, deps.configDir);
  };
  // The key typed for the new account: checked below, saved only when the check passes.
  let candidateKey: string | undefined;
  const lockDiscoveredHost = isEndpointLockedType(type);
  let selectedBaseUrl =
    !setup || prov.baseUrl === undefined || lockDiscoveredHost
      ? prov.baseUrl
      : await promptBaseUrlStep(otui, target, prov.label ?? prov.name, prov.baseUrl);
  if (setup && !lockDiscoveredHost && prov.baseUrl !== undefined && selectedBaseUrl === undefined) {
    return { kind: "back" };
  }
  if (setup && !lockDiscoveredHost && selectedBaseUrl !== undefined) {
    saveBaseUrl(selectedBaseUrl);
  }
  let selectedProvider = selectedBaseUrl === undefined ? prov : { ...prov, baseUrl: selectedBaseUrl };

  const envKey = prov.envKey;
  const label = prov.label ?? prov.name;

  /** The one place an entered key goes, by the account's lifecycle: a new account holds it as a candidate (written with
   * the record only after the live check passes), a further account keeps it on its record only (never `apiKeys`, the
   * first account's slot, never `process.env`: flow 542), the first account persists it (0600) and exports it. */
  const storeCredential = (key: string, value: string): void => {
    if (newAccount !== undefined && !newAccount.created()) {
      candidateKey = value;
    } else if (furtherAccount) {
      setProviderAccountKey(prov.name, value, deps.configDir);
    } else {
      process.env[key] = value;
      // Set here, not exported by the operator: `shell_exec` withholds it (K-015).
      noteSavedCredentialEnv([key]);
      saveApiKey(key, value, deps.configDir);
    }
  };

  /**
   * The credential step. `notice` is set only on the retry, where the
   * provider has already refused what we hold: a value in `env` is then
   * proof of nothing, so the "we already have one" shortcut is skipped
   * and the operator finally gets asked.
   */
  const collectCredential = async (notice?: string): Promise<"ok" | "back" | "no-key"> => {
    if (!setup || (envKey === undefined && !catalogAllows(type, "device-code", deps.configDir))) {
      return "ok";
    }
    // THIS account's key or grant (flow 542): a further account never counts
    // the first account's, so a new one is always asked.
    if (notice === undefined && newAccount === undefined && hasConnectCredential(prov.name, envKey, deps.env ?? process.env, deps.configDir)) {
      return "ok";
    }
    const offered: AuthMethodChoice[] = [];
    if (catalogAllows(type, "device-code", deps.configDir)) offered.push("device-code");
    if (catalogMethods(type, deps.configDir).includes("api-key")) offered.push("api-key");
    let method: AuthMethodChoice | undefined = offered.length === 1 ? offered[0] : undefined;
    if (offered.length > 1) {
      method = await pickAuthMethodStep(otui, target, label, offered, type, deps.configDir);
      if (method === undefined) {
        return "back";
      }
    }
    if (method === "device-code") {
      // The login stores its grant under the account id: the record comes first (no key to leak).
      newAccount?.create();
      if (!(await runDeviceLoginInTui(otui, target, prov.name, deps.configDir, deps.fetch))) {
        return "back";
      }
      const saved = loadShellConfig(deps.configDir).baseUrls?.[prov.name];
      if (typeof saved === "string" && saved.length > 0) {
        selectedBaseUrl = saved;
        selectedProvider = { ...prov, baseUrl: saved };
      }
      return "ok";
    }
    if (envKey === undefined) return "back";
    const kr = await promptApiKeyStep(otui, target, {
      label: prov.name === "openai" ? "OpenAI" : label,
      envKey,
      ...(notice === undefined ? {} : { notice }),
      ...(furtherAccount ? { storedAs: `Kept on account ${prov.name} only` } : {}),
    });
    if (kr.kind === "back") {
      return "back"; // Esc at the key step → nothing saved, back to the list
    }
    if (kr.kind === "key") storeCredential(envKey, kr.value);
    // kind === "skip" → proceed without a key (curated fallback models)
    if (
      kr.kind === "skip" &&
      requireKey &&
      (connectionProviderByName(type, deps.configDir)?.requiresApiKey ?? true) &&
      (newAccount !== undefined && !newAccount.created() ||
        classifyProviderConnection(prov.name, deps.env ?? process.env, deps.configDir).kind === "no-credential")
    ) {
      return "no-key";
    }
    return "ok";
  };

  const firstCredential = await collectCredential();
  if (firstCredential === "back") {
    return { kind: "back" };
  }
  if (firstCredential === "no-key") {
    return { kind: "back", notice: NO_KEY_ENTERED_TEXT };
  }

  const modelDeps = {
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    ...(deps.env === undefined ? {} : { env: deps.env }),
    ...(deps.configDir === undefined ? {} : { configDir: deps.configDir }),
  };
  // Fetch AFTER key is available so live GET /models can authenticate. A new account's key is not
  // stored yet: it is tried as a candidate on the TYPE row at the endpoint the account will have.
  const fetchModels = (): Promise<ModelsResolveResult> =>
    newAccount !== undefined && !newAccount.created() && candidateKey !== undefined
      ? modelsForCandidateKey(deps.fetch ?? globalThis.fetch, { ...selectedProvider, name: newAccount.type }, candidateKey, deps.env ?? process.env, {
          ...(deps.configDir !== undefined ? { configDir: deps.configDir } : {}),
        })
      : modelsForPicker(selectedProvider, modelDeps);
  let models = await fetchModels();
  // A refused credential is the one failure that is fixable from right
  // here, and the old code could not offer the fix: the dead value in
  // `env` was itself the reason the key step never ran, so an expired
  // grok login produced an empty model list and no way out of it.
  if (models.failure?.kind === "rejected") {
    const retried = await collectCredential(modelsFailureLine(label, models.failure));
    if (retried === "back") {
      return { kind: "back" };
    }
    if (retried === "no-key") {
      return { kind: "back", notice: NO_KEY_ENTERED_TEXT };
    }
    models = await fetchModels();
  }
  // The endpoint is the other failure fixable from right here — see
  // `endpointMayBeAtFault` for which kinds re-open the URL step and why.
  if (setup && !lockDiscoveredHost && selectedProvider.baseUrl !== undefined && endpointMayBeAtFault(models.failure)) {
    const corrected = await promptBaseUrlStep(otui, target, label, selectedProvider.baseUrl, modelsFailureLine(label, models.failure));
    if (corrected === undefined) {
      return { kind: "back" }; // Esc at the endpoint step → back to the list
    }
    if (corrected !== selectedProvider.baseUrl) {
      saveBaseUrl(corrected);
      selectedBaseUrl = corrected;
      selectedProvider = { ...prov, baseUrl: corrected };
      models = await fetchModels();
    }
  }
  // The key of a new account is kept only now: the live check passed, so the record, the key and
  // the endpoint are written together. Any other outcome leaves nothing of it.
  if (newAccount !== undefined && !newAccount.created() && candidateKey !== undefined && models.failure === undefined && models.models.length > 0) {
    newAccount.create(candidateKey);
  }
  return { kind: "ready", provider: selectedProvider, baseUrl: selectedBaseUrl, models, label };
}

/** Result of an account-name step: the text entered, or Esc. */
type AccountNameStepResult = { kind: "value"; value: string } | { kind: "back" };

/**
 * The name step of adding or renaming a provider account (flow 542): an input
 * prefilled with `value`, the refusal of the previous attempt above it, as worded.
 */
function promptAccountNameStep(
  otui: OpenTui,
  target: StepTarget,
  opts: { title: string; value: string; note: string; refusal?: string },
): Promise<AccountNameStepResult> {
  const r = stepRenderer(target);
  return new Promise((resolve) => {
    const surface = openStepSurface(otui, target, {
      id: "account-name-picker",
      title: opts.title,
      tab: "Account",
      hint: "(Enter · Esc to go back)",
      footer: inputStepFooter("back"),
      contentRows: opts.refusal !== undefined ? 6 : 4,
      onEscape: () => {
        input.blur();
        resolve({ kind: "back" });
      },
    });
    if (opts.refusal !== undefined) {
      surface.body.add(new otui.TextRenderable(r, { id: "an-refusal", content: otui.t`${roleChunk(otui, "error", "✗")} ${opts.refusal}`, marginTop: 1 }));
    }
    surface.body.add(new otui.TextRenderable(r, { id: "an-note", content: otui.t`${dimChunk(otui, opts.note)}`, marginTop: 1 }));
    const input = new otui.InputRenderable(r, { id: "an-input", value: opts.value, marginTop: 1 });
    surface.body.add(input);
    input.focus();
    // Blur before detaching, as in `promptCustomFieldStep`.
    const cleanup = (): void => {
      input.blur();
      surface.close();
    };
    input.on(otui.InputRenderableEvents.ENTER, () => {
      const value = input.value;
      cleanup();
      resolve({ kind: "value", value });
    });
  });
}

/**
 * The Add tab's "another account" (flow 542): ask for a name (prefilled with
 * the id it gets; a refusal is shown and asked again), then run the ordinary
 * connect sequence for the NEW id. Nothing is written until the key has passed
 * the live check at the endpoint the account will have (SEC-R2-W1-F-001): then
 * the record, its key and its endpoint are written together
 * (`lazyNewAccount`). Only a device login writes the record earlier, without a
 * key. Backing out, a refused credential the operator gives up on, a failed or
 * empty model check or a throw removes whatever was written, so nothing is left behind.
 */
async function runAddAccountSequence(
  otui: OpenTui,
  target: StepTarget,
  typeRow: DetectedProvider,
  deps: ConnectSequenceDeps,
): Promise<AddAccountResult> {
  const typeLabel = typeRow.label ?? typeRow.name;
  const suggested = nextAccountId(typeRow.name, deps.configDir);
  let value = suggested;
  let refusal: string | undefined;
  for (;;) {
    const step = await promptAccountNameStep(otui, target, {
      title: `Name the new ${typeLabel} account`,
      value,
      note: `Shown in /connect and the model pickers · empty = ${suggested}`,
      ...(refusal !== undefined ? { refusal } : {}),
    });
    if (step.kind === "back") return { kind: "back" };
    const named = newAccountNameOption(step.value, suggested);
    // A refused name costs nothing: no record exists yet, and no request goes out.
    const check = named.name === undefined ? undefined : validateAccountName(named.name, deps.configDir);
    if (check !== undefined && !check.ok) {
      refusal = check.reason;
      value = step.value;
      continue;
    }
    const account = lazyNewAccount(typeRow.name, suggested, named, deps.configDir);
    // A further account always reads `name (Type)`, as `accountRowLabel` words it once the record exists.
    const label = `${named.name ?? suggested} (${typeLabel})`;
    let result: ConnectSequenceResult | undefined;
    let threw: { error: unknown } | undefined;
    try {
      result = await runProviderConnectSequence(otui, target, newAccountRow(typeRow, suggested, label), deps, { setup: true, requireKey: true, newAccount: account });
    } catch (error) {
      threw = { error };
    }
    return finishAddAccount(account, { ...(result !== undefined ? { result } : {}), ...(threw !== undefined ? { threw } : {}) }, label, suggested);
  }
}
/** Rename account `provider` from the Connected tab; resolves the notice to show, or `undefined` on Esc. */
async function runRenameAccountSequence(
  otui: OpenTui,
  target: StepTarget,
  provider: DetectedProvider,
  typeLabel: string | undefined,
  configDir: string | undefined,
): Promise<ProvidersNotice | undefined> {
  const label = accountRowLabel(provider, typeLabel, loadAccountIndex(configDir));
  let value = providerAccountName(provider.name, configDir);
  let refusal: string | undefined;
  for (;;) {
    const step = await promptAccountNameStep(otui, target, {
      title: `Rename ${label}`,
      value,
      note: `Shown in /connect and the model pickers · the id stays ${provider.name}`,
      ...(refusal !== undefined ? { refusal } : {}),
    });
    if (step.kind === "back") return undefined;
    // The prefill accepted as it stands is no rename: it would write a name record for a
    // never-renamed first account and change its label.
    if (step.value.trim() === providerAccountName(provider.name, configDir)) return undefined;
    const renamed = renameAccountForConnect(provider.name, step.value, configDir);
    if (renamed.ok) return { tone: "ok", text: `${label} renamed to ${renamed.value}` };
    refusal = renamed.reason;
    value = step.value;
  }
}

/** Persist what the custom-provider wizard collected (into `configDir` when given, never the real home in a test). */
function saveCustomProviderFromWizard(created: CustomProviderWizardResult, configDir?: string): DetectedProvider {
  saveCustomCompatProvider(
    {
      name: created.name,
      label: created.name,
      baseUrl: created.baseUrl,
      ...(created.apiKey !== undefined ? { apiKey: created.apiKey } : {}),
      models: created.models,
      requiresApiKey: false,
      ...(created.temperature !== undefined ? { temperature: created.temperature } : {}),
      ...(created.maxOutputTokens !== undefined ? { maxOutputTokens: created.maxOutputTokens } : {}),
      ...(created.timeoutMs !== undefined ? { timeoutMs: created.timeoutMs } : {}),
    },
    configDir,
  );
  return { name: created.name, models: created.models, baseUrl: created.baseUrl, label: created.name, note: "custom" };
}

/** Insert `entry`, or replace the provider already listed under its name. */
function upsertProvider(list: DetectedProvider[], entry: DetectedProvider): void {
  const at = list.findIndex((d) => d.name === entry.name);
  if (at >= 0) list[at] = entry;
  else list.push(entry);
}

/** Resolve the model a picked provider's selection names, or `undefined` when the operator backs out. */
async function pickModelForProvider(
  otui: OpenTui,
  target: StepTarget,
  ready: Extract<ConnectSequenceResult, { kind: "ready" }>,
  providerName: string,
): Promise<TuiSelection | undefined> {
  // Esc here returns to the list, so the modal footer says "back".
  const model = await pickModelInTui(otui, target, ready.models.models, modelPickerNotice(ready.label, ready.models), {
    escLabel: "back",
  });
  if (model === undefined) return undefined;
  return ready.baseUrl === undefined ? { provider: providerName, model } : { provider: providerName, model, baseUrl: ready.baseUrl };
}

/**
 * `/connect`'s dialog loop (flow 471): open the tabbed step, run what it asks
 * for (the model pick, a provider's connect sequence, the custom-provider
 * wizard) with the dialog closed, and reopen it on the right tab.
 *
 * [Connect] never switches the session: a successful connect lands back on the
 * Connected tab with the provider highlighted, a failed one back on the Add tab
 * with the reason. Only picking a Connected row resolves a selection.
 */
async function runProvidersModal(
  otui: OpenTui,
  target: StepTarget,
  detected: readonly DetectedProvider[],
  options: SelectProviderModelOptions,
): Promise<TuiSelection | undefined> {
  const deps: ConnectSequenceDeps = {
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.configDir !== undefined ? { configDir: options.configDir } : {}),
  };
  const all = [...detected];
  const connected = await filterConnectedDetectedProviders(detected, deps);
  // The label the connect sequence and the model picker show for a row: the one `accountRowLabel`
  // derivation the Connected and Add rows use (flow 542), read off the store now, so a rename shows.
  const labelledRow = (row: DetectedProvider): DetectedProvider => {
    const index = loadAccountIndex(deps.configDir);
    const typeLabel = all.find((d) => d.name === index.typeOf(row.name))?.label;
    return { ...row, label: accountRowLabel(row, typeLabel, index) };
  };
  // Further accounts (flow 542) listed now or added below. Disconnecting one
  // deletes it, so it leaves the Add tab too; a disconnected provider stays there.
  const furtherAccounts = new Set(all.filter((d) => isFurtherAccount(d.name, deps.configDir)).map((d) => d.name));
  const onDisconnected = (name: string, sharedWith: readonly string[]): void => {
    if (furtherAccounts.delete(name)) {
      const at = all.findIndex((d) => d.name === name);
      if (at >= 0) all.splice(at, 1);
    }
    options.onDisconnected?.(name, sharedWith);
  };
  let tab: ProvidersTabId = connected.length > 0 ? "connected" : "add";
  let notice: ProvidersNotice | undefined;
  let focusName: string | undefined;
  while (true) {
    const action = await pickProvidersTabbedStep(otui, target, {
      connected,
      all,
      initialTab: tab,
      ...(notice !== undefined ? { notice } : {}),
      ...(focusName !== undefined ? { focusName } : {}),
      ...deps,
      onDisconnected,
    });
    notice = undefined;
    focusName = undefined;
    if (action.kind === "close") return undefined;
    try {
      if (action.kind === "add-account") {
        const added = await runAddAccountSequence(otui, target, action.typeRow, deps);
        if (added.kind === "connected") {
          furtherAccounts.add(added.row.name);
          upsertProvider(all, added.row);
          upsertProvider(connected, added.row);
          options.onConnected?.(added.row.name);
          tab = "connected";
          focusName = added.row.name;
          notice = { tone: "ok", text: `${added.label} connected — ${added.modelCount} model(s)` };
        } else {
          tab = "add";
          focusName = action.typeRow.name;
          if (added.kind === "failed") notice = { tone: "error", text: added.text };
          else if (added.notice !== undefined) notice = { tone: "error", text: added.notice };
        }
        continue;
      }
      if (action.kind === "rename") {
        const typeLabel = all.find((d) => d.name === providerTypeOf(action.provider.name, deps.configDir))?.label;
        const renamed = await runRenameAccountSequence(otui, target, action.provider, typeLabel, deps.configDir);
        // No row label is patched: every label is `accountRowLabel`'s, read off the store when shown.
        if (renamed !== undefined) notice = renamed;
        tab = "connected";
        focusName = action.provider.name;
        continue;
      }
      if (action.kind === "pick") {
        const ready = await runProviderConnectSequence(otui, target, labelledRow(action.provider), deps, { setup: false });
        if (ready.kind === "ready") {
          const selection = await pickModelForProvider(otui, target, ready, action.provider.name);
          if (selection !== undefined) return selection;
        }
        tab = "connected";
        focusName = action.provider.name;
        continue;
      }
      if (action.kind === "connect") {
        const result = await runProviderConnectSequence(otui, target, labelledRow(action.provider), deps, { setup: true, requireKey: true });
        focusName = action.provider.name;
        if (result.kind === "back") {
          tab = "add";
          if (result.notice !== undefined) notice = { tone: "error", text: `${action.provider.label ?? action.provider.name}: ${result.notice}` };
          continue;
        }
        if (result.models.failure === undefined && result.models.models.length > 0) {
          upsertProvider(connected, { ...result.provider, models: result.models.models });
          options.onConnected?.(action.provider.name);
          tab = "connected";
          notice = { tone: "ok", text: `${result.label} connected — ${result.models.models.length} model(s)` };
        } else {
          tab = "add";
          notice = {
            tone: "error",
            text: result.models.failure !== undefined ? modelsFailureLine(result.label, result.models.failure) : `${result.label}: no models returned`,
          };
        }
        continue;
      }
      // action.kind === "custom"
      tab = "add";
      const created = await promptCustomProviderWizard(otui, target, options.configDir);
      if (created === undefined) continue; // Esc in the wizard → back to the list
      const entry = saveCustomProviderFromWizard(created, options.configDir);
      upsertProvider(all, entry);
      focusName = entry.name;
      const probed = await modelsForPicker(entry, deps);
      if (probed.failure === undefined && probed.models.length > 0) {
        upsertProvider(connected, { ...entry, models: probed.models });
        options.onConnected?.(entry.name);
        tab = "connected";
        notice = { tone: "ok", text: `${entry.label ?? entry.name} connected — ${probed.models.length} model(s)` };
      } else {
        notice = {
          tone: "error",
          text: probed.failure !== undefined ? modelsFailureLine(entry.label ?? entry.name, probed.failure) : `${entry.label ?? entry.name}: no models returned`,
        };
      }
    } catch (error) {
      // A throw from one step must not close the whole dialog: report the kind
      // of failure (never its text, which could echo a request) and carry on.
      tab = action.kind === "pick" || action.kind === "rename" ? "connected" : "add";
      notice = { tone: "error", text: `could not finish (${error instanceof Error ? error.name : "unexpected error"}) — try again` };
    }
  }
}

/**
 * In-TUI provider → model → key wizard with BACK navigation. Startup and the
 * chat shell prompt + persist a key and may edit a local endpoint. `/connect`
 * (`onlyConnected`) opens the two-tab Providers dialog instead
 * ({@link runProvidersModal}): connected providers with Test/Disconnect, and an
 * Add tab that runs the same connect sequence. Every step renders in ModalHost
 * given the shell chrome (flow 270), or as a full-screen overlay given a bare
 * renderer (the startup picker, the chat shell). Resolves the selection or
 * `undefined`.
 *
 * Exported since flow 112 so the CHAT shell injects this very wizard as
 * `ShellDeps.selectProviderModel`: `/connect` must open an overlay instead of
 * `pickProviderModel`'s numbered text menu, which would read the next composer
 * submissions as its answers.
 */
export function selectProviderModelInTui(
  otui: OpenTui,
  rOrChrome: StepTarget,
  detected: DetectedProvider[],
  options: SelectProviderModelOptions = {},
): Promise<TuiSelection | undefined> {
  if (options.onlyConnected) {
    // Before any "nothing detected" shortcut: with nothing connected the
    // dialog still opens, on the Add tab.
    return runProvidersModal(otui, rOrChrome, detected, options);
  }
  return new Promise((resolve) => {
    if (detected.length === 0) {
      resolve(undefined);
      return;
    }
    void (async () => {
      // The synthetic "add custom provider" entry: choosing it runs the
      // mini-wizard, persists llm-providers.json, and appends the new provider
      // so it is selectable this session too.
      const allCandidates: DetectedProvider[] = [...detected, CUSTOM_ADD_ENTRY];
      const deps: ConnectSequenceDeps = {
        ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
        ...(options.env !== undefined ? { env: options.env } : {}),
        ...(options.configDir !== undefined ? { configDir: options.configDir } : {}),
      };

      // Provider ← Esc cancels.
      // Key (when required) ← Esc backs to provider.
      // Model ← Esc backs to provider.
      while (true) {
        const prov = await pickProviderStep(otui, rOrChrome, allCandidates);
        if (prov === undefined) {
          resolve(undefined);
          return;
        }

        // Synthetic "add custom provider" entry — run the mini-wizard, persist,
        // and loop back so the fresh provider appears in the picker.
        if (prov.name === CUSTOM_PROVIDER_ADD_ID) {
          const created = await promptCustomProviderWizard(otui, rOrChrome, options.configDir);
          if (created !== undefined) {
            allCandidates.push(saveCustomProviderFromWizard(created, options.configDir));
          }
          continue; // Esc inside the wizard or after a save → re-pick the provider
        }

        const ready = await runProviderConnectSequence(otui, rOrChrome, prov, deps, { setup: true });
        if (ready.kind === "back") continue;
        const selection = await pickModelForProvider(otui, rOrChrome, ready, prov.name);
        if (selection === undefined) continue; // Esc at the model step → re-pick the provider
        resolve(selection);
        return;
      }
    })();
  });
}

/**
 * Adaptive height (rows) for a `SelectRenderable`: when the item `count` is small
 * the box is at least a quarter of the available `per`-rows budget; when the list is
 * large it stretches up to the full available height (overflow then scrolls). This
 * replaces the fixed model-picker height so a big OpenRouter list uses the whole
 * overlay instead of a small window.
 */
export function adaptiveSelectHeight(count: number, available: number, per = 1): number {
  const min = Math.max(1, Math.floor(available / 4));
  return Math.min(available, Math.max(min, count * per));
}

/**
 * In-TUI model picker with TYPE-TO-FILTER (search by name, e.g. `free`). Given the
 * shell chrome it opens in ModalHost (flow 269 AC3); given a bare renderer, as a
 * full-screen overlay. The SelectRenderable is focused (↑/↓/Enter native) while printable keys
 * and Backspace edit a live filter over the (potentially large) model list. Resolves
 * the chosen model, or `undefined` on Esc / no match. Removes its key handler on close.
 * Exported since flow 112: chat's `/models` opens this same picker.
 *
 * `notice` is the reason the list is empty. Without it the picker said
 * "(no models found)" to an operator whose token had expired, which reads as
 * "this provider has no models" — the one thing it did not mean.
 */
export function pickModelInTui(
  otui: OpenTui,
  rOrChrome: Renderer | ModalChrome,
  models: string[],
  notice?: string,
  options: PickModelOptions = {},
): Promise<string | undefined> {
  const chrome = isModalChrome(rOrChrome) ? rOrChrome : undefined;
  const r = chrome !== undefined ? (chrome.renderer as Renderer) : (rOrChrome as Renderer);
  const showNotice = models.length === 0 && notice !== undefined;
  const noticeText = (): InstanceType<OpenTui["TextRenderable"]> =>
    new otui.TextRenderable(r, { id: "mp-notice", content: otui.t`${roleChunk(otui, "error", "✗")} ${notice ?? ""}` });
  const listSpec = {
    idPrefix: "mp",
    items: models,
    toOption: (m: string) => ({ name: m, description: "" }),
    matches: (m: string, q: string) => m.toLowerCase().includes(q),
    emptyLabel: notice ?? "(no models found)",
    filterHint: (filter: string, shown: number, total: number) => `filter: ${filter}  (${shown}/${total})`,
    showDescription: false,
  };
  // The filter line (+ the notice line, when shown) sits above the list.
  const fixedRows = 1 + (showNotice ? 1 : 0);

  if (chrome !== undefined) {
    return new Promise((resolve) => {
      let chosen: string | undefined;
      const handle = openModal(otui, chrome, {
        title: "Select a model",
        tabs: [{ id: "models", label: "Models" }],
        footer: [
          { key: "↑/↓", label: "select" },
          { key: "Enter", label: "confirm" },
          { key: "esc", label: options.escLabel ?? "close" },
        ],
        contentRows: fixedRows + Math.max(1, models.length),
        renderTab: (_tabId, body, ctx) => {
          const parent = body as Box;
          if (showNotice) {
            parent.add(noticeText());
          }
          const list = mountFilterList(otui, r, parent, {
            ...listSpec,
            idleHint: "type to filter by name",
            width: "100%",
            height: adaptiveSelectHeight(models.length, Math.max(1, ctx.height - fixedRows)),
            onPick: (m) => {
              chosen = m;
              handle?.close();
            },
          });
          return onKeypress(r, list.onKey);
        },
        onClose: () => resolve(chosen),
      });
      if (handle === undefined) {
        resolve(undefined);
      }
    });
  }

  return new Promise((resolve) => {
    const box = overlayBox(otui, r, "model-picker");
    r.root.add(box);
    box.add(new otui.TextRenderable(r, { id: "mp-title", content: otui.t`${boldChunk(otui, "Select a model")}` }));
    if (showNotice) {
      box.add(noticeText());
    }
    // Adaptive height: the overlay is full-screen (overlayBox), so "parent height"
    // = renderer height minus the title + filter + padding rows it consumes.
    const rHeight = (r as { height?: number }).height;
    const available = typeof rHeight === "number" && rHeight > 0 ? Math.max(4, rHeight - 4) : 16;
    let unsub = (): void => {};
    const finish = (m: string | undefined): void => {
      unsub();
      r.root.remove(box);
      resolve(m);
    };
    const list = mountFilterList(otui, r, box, {
      ...listSpec,
      idleHint: "type to filter · ↑/↓ Enter · Esc to go back",
      width: 72,
      height: adaptiveSelectHeight(models.length, available),
      onPick: finish,
    });
    unsub = onKeypress(r, (key) => {
      if (key.name === "escape") {
        finish(undefined);
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      list.onKey(key);
    });
  });
}

/** Options for {@link pickModelInTui}. */
export type PickModelOptions = {
  /** Footer label for Esc in the modal form: "back" when Esc returns to a previous step. */
  escLabel?: string;
};

// `FilterListSpec`/`mountFilterList` moved to `./filter-list` (flow 305, see
// that file's header) — imported at the top of this file now, alongside the
// rest of this module's imports.

// The session switcher's rows. Its list is `mountSessionSwitcherList` in
// `./session-switcher-list`, a copy of the shared filter list with the session-row rules.
interface SessionPickerOption {
  value: string;
  label: string;
  description: string;
  search: string;
}

function formatSessionDate(iso: string): string {
  const short = iso.trim().replace("T", " ");
  return short.length >= 16 ? short.slice(0, 16) : short;
}

/**
 * In-TUI session picker with TYPE-TO-FILTER. Shows title / id / activity
 * in one list, and resolves the selected session id, or `undefined` on Esc / no match.
 * Given the shell chrome it opens in ModalHost (flow 269 AC4); given a bare renderer, as a
 * full-screen overlay.
 */
/**
 * The Session Switcher rows (flow 271, AC4): a session another shell holds is
 * marked `● live` or `◌ stale`; this shell's own and free sessions are not.
 */
export function sessionPickerOptions(
  sessions: SessionSummary[],
  leaseState: LeaseStateLookup = () => "free",
): SessionPickerOption[] {
  return sessions.map((s) => {
    const created = formatSessionDate(s.createdAt);
    const updated = formatSessionDate(s.updatedAt);
    const short = shortSessionId(s.id);
    const title = s.title.length > 52 ? `${s.title.slice(0, 49)}…` : s.title;
    const remoteMark = s.remote !== undefined ? `  ⇄ ${REMOTE_MARK}` : "";
    const label = `${withLeaseMarker(`${title}  ·  ${short}`, leaseState(s.id))}${remoteMark}`;
    const messages = `${s.messageCount} ${s.messageCount === 1 ? "message" : "messages"}`;
    // Flow 300 (AC9): a session `keryx agents external run` wrote is another
    // agent's run record — say so, and let the filter find it by `acp:`.
    const external = isExternalRunSession(s) ? `${s.provider} · ` : "";
    // Flow 376 (AC4): a session driven from Telegram says so, with the intervals.
    const remote = s.remote !== undefined ? `${describeRemote(s.remote)} · ` : "";
    return {
      value: s.id,
      label,
      description: `${external}${remote}updated ${updated} · created ${created} · ${messages}`,
      search: `${s.id} ${label} ${s.projectPath} ${s.title} ${created} ${updated} ${external}${remote}`.toLowerCase(),
    };
  });
}

/**
 * The startup resume picker's rows (flow 271, AC4): "New session" first, then
 * the sessions, held ones marked `● live` or `◌ stale`.
 */
export function startupSessionChoices(
  rows: SessionSummary[],
  leaseState: LeaseStateLookup = () => "free",
): ChoiceOption[] {
  return [
    {
      id: "__new__",
      label: "New session",
      description: "Start fresh (old sessions stay on disk)",
      recommended: true,
    },
    ...rows.map((s) => ({
      id: s.id,
      label: `${withLeaseMarker(s.title.length > 40 ? `${s.title.slice(0, 37)}…` : s.title, leaseState(s.id))}${s.remote !== undefined ? `  ⇄ ${REMOTE_MARK}` : ""}`,
      description: `${shortSessionId(s.id)} · ctx ${s.messageCount} · ${s.updatedAt.slice(0, 16).replace("T", " ")}${s.remote !== undefined ? ` · ${describeRemote(s.remote)}` : ""}`,
    })),
  ];
}

export function pickSessionInTui(
  otui: OpenTui,
  rOrChrome: Renderer | ModalChrome,
  sessions: SessionSummary[],
  leaseState?: LeaseStateLookup,
  signal?: AbortSignal,
  /**
   * The "From Hub" group shown after the local rows (flow 534); a chosen row is read back with `pickedSession`.
   * Given as a promise, the switcher opens at once with a row that says the list is loading, and takes the group
   * in when it settles. The full-screen overlay (a bare renderer) shows a group only when it is given loaded.
   */
  hubGroup?: HubPickerGroup | Promise<HubPickerGroup>,
): Promise<string | undefined> {
  if (signal?.aborted === true) return Promise.resolve(undefined);
  const chrome = isModalChrome(rOrChrome) ? rOrChrome : undefined;
  const r = chrome !== undefined ? (chrome.renderer as Renderer) : (rOrChrome as Renderer);
  const local = sessionPickerOptions(sessions, leaseState);
  const awaitedGroup = hubGroup instanceof Promise ? hubGroup : undefined;
  const all: SessionPickerOption[] = mergeHubPickerOptions(local, awaitedGroup !== undefined ? (chrome !== undefined ? HUB_GROUP_PENDING : undefined) : (hubGroup as HubPickerGroup | undefined));
  // A row with its description line takes two rows.
  const ROWS_PER_SESSION = 2;

  if (chrome !== undefined) {
    return new Promise((resolve) => {
      let chosen: string | undefined;
      let closed = false;
      let replacing = false;
      let handle: ModalHandle | undefined;
      let list: ReturnType<typeof mountSessionSwitcherList> | undefined;
      const abort = (): void => { chosen = undefined; handle?.close(); };
      const mount = (rows: SessionPickerOption[]): void => {
        handle = openModal(otui, chrome, {
          title: "Session Switcher",
          tabs: [{ id: "sessions", label: "Sessions" }],
          footer: [
            { key: "↑/↓", label: "select" },
            { key: "Enter", label: "open" },
            { key: "esc", label: "cancel" },
          ],
          contentRows: 1 + Math.max(1, rows.length) * ROWS_PER_SESSION,
          renderTab: (_tabId, body, ctx) => {
            const view = list?.view();
            list = mountSessionSwitcherList(otui, r, body as Box, {
              idPrefix: "sp",
              rows,
              idleHint: "type to filter · title, id, date",
              width: "100%",
              height: adaptiveSelectHeight(rows.length, Math.max(1, ctx.height - 1), ROWS_PER_SESSION),
              ...(view !== undefined ? { view } : {}),
              onPick: (row) => {
                chosen = row?.value;
                handle?.close();
              },
            });
            return onKeypress(r, list.onKey);
          },
          onClose: () => {
            if (replacing) return;
            closed = true;
            signal?.removeEventListener("abort", abort);
            resolve(chosen);
          },
        });
      };
      const show = (rows: SessionPickerOption[]): void => {
        // Opening over the open switcher replaces it in place, sized for the new rows; its close is not the person's.
        // The mark is dropped even when the mount throws: left set, no later close would ever answer.
        replacing = true;
        try {
          mount(rows);
        } finally {
          replacing = false;
        }
      };
      show(all);
      if (handle === undefined) {
        resolve(undefined);
        return;
      }
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted === true) abort();
      void awaitedGroup?.then((group) => {
        // Closed, stopped or torn down while the Hub was asked: nothing is painted.
        if (closed || signal?.aborted === true || r.isDestroyed) return;
        // Whatever the answer, the switcher stays: with nothing to choose it shows why, and the person closes it.
        show(mergeHubPickerOptions(local, group));
      });
    });
  }

  return new Promise((resolve) => {
    const box = overlayBox(otui, r, "session-picker");
    r.root.add(box);
    box.add(new otui.TextRenderable(r, { id: "sp-title", content: otui.t`${boldChunk(otui, "Open session")} ${dimChunk(otui, "↑/↓ Enter · Esc to cancel")}` }));
    let unsub = (): void => {};
    let finished = false;
    const abort = (): void => finish(undefined);
    const finish = (row: SessionPickerOption | undefined): void => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener("abort", abort);
      unsub();
      r.root.remove(box);
      resolve(row?.value);
    };
    const list = mountSessionSwitcherList(otui, r, box, {
      idPrefix: "sp",
      rows: all,
      idleHint: "type to filter · ↑/↓ Enter · Esc to cancel",
      width: "100%",
      height: 14,
      onPick: finish,
    });
    unsub = onKeypress(r, (key) => {
      if (key.name === "escape") {
        finish(undefined);
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      list.onKey(key);
    });
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted === true) abort();
  });
}

/**
 * The sidebar's Mode row (flow 270 AC9): the permission mode, plus a separate
 * read-only part while `/plan on` holds, so it can be painted in its own colour,
 * and an automatic-review part while a turn belongs to one (flow 429).
 */
export function describeModeRow(
  mode: PermissionMode,
  readOnly: boolean,
  automaticReview = false,
): { mode: string; readOnly?: string; automaticReview?: string } {
  return {
    mode,
    ...(readOnly ? { readOnly: "· read-only" } : {}),
    ...(automaticReview ? { automaticReview: "· automatic review" } : {}),
  };
}

/** `/mode` picker copy — one line per {@link PermissionMode}, kept beside the type it describes. */
const MODE_PICKER_DESCRIPTIONS: Readonly<Record<PermissionMode, string>> = {
  ask: "Every mutating action asks first (today's default)",
  trust: "Auto-approves safe actions; still asks for destructive/credential ones",
  auto: "Skips confirmation except for credential-touching commands; the agent answers its own questions",
};

/** One `/mode` picker line: what the mode approves, then the round limit a turn gets in it. */
export function describeModePickerOption(mode: PermissionMode): string {
  return `${MODE_PICKER_DESCRIPTIONS[mode]} · ${describeRoundLimit(mode)}`;
}

/** User-facing recovery copy for routing denials; never expose internal reason tokens alone. */
export function renderRoutingBlockedMessage(reason: string): string {
  const guidance: Readonly<Record<string, string>> = {
    "config-invalid": "the routed provider/model configuration changed; reopen /routing or reconnect the provider",
    "model-unavailable": "the selected model is unavailable; check /connect or choose another model in /routing",
    "attempts-exhausted": "all eligible models failed; check provider connections, then retry",
    "credentials-missing": "the selected provider is not connected; run /connect and retry",
    "policy-denied": "the selected provider is blocked by current policy; review /external and routing settings",
    "provider-scope-conflict": "the selected provider is outside the configured routing scope; review /routing settings",
    "auth-failed": "provider authentication failed; reconnect it with /connect",
    "candidate-unverified": "model availability could not be verified; refresh provider detection or choose another model",
    "capability-missing": "no connected model supports the capabilities this turn needs; connect or choose a compatible model",
    "context-insufficient": "no eligible model has enough context for this turn; shorten the conversation or choose a larger-context model",
    "context-unknown": "the routed model has no known context length; record it with `keryx routing profile set <provider>/<model> --context <tokens>` or route this category to the session model in /routing",
    cooldown: "eligible models are temporarily cooling down; wait briefly and retry",
    "cost-unknown": "model cost is unknown under the current budget policy; add pricing data or allow unknown cost",
    "budget-exceeded": "the routing budget is too low for an eligible model; raise the limit or choose a lower-cost class",
    "minimum-class-unproven": "no connected model is proven to meet the requested class; update model profiles or choose explicitly",
    "class-below-minimum": "connected candidates are below the minimum class for this task; connect a stronger model",
    "empty-class": "the requested model class has no enabled candidates; configure candidates in /routing",
    "classifier-failed": "automatic task classification failed; check classifier access or configure an explicit category",
    "uncertain-outcome": "the previous model attempt may have produced output; inspect the provider before retrying",
    "cancelled": "routing was cancelled before provider I/O; retry the turn",
  };
  return `[route blocked: ${guidance[reason] ?? "no eligible model; check /routing and /connect"}]`;
}

/**
 * Run the OpenTUI agent shell. OpenTUI owns the terminal from the START — there is
 * NO concurrent readline (that leaked terminal query responses, flows 065/066).
 * The provider/model is taken from `opts.initial` (flags) or an in-TUI picker over
 * `opts.detected`; `opts.makeAgentDeps` then builds the driver deps. Returns `true`
 * once the user exits, `false` if it declined/failed (no TTY / absent optional dep)
 * so the caller can fall back to the readline shell. Never throws.
 */
export async function launchTuiAgentShell(opts: {
  detected: DetectedProvider[];
  initial?: TuiSelection;
  /**
   * Widened from a bare `getSessionDir: () => string | undefined` (fix
   * round, code review of PR #306, Finding 1): `createSpawnSubagentTool`'s
   * `SpawnSubagentToolDeps.getSlateSession` needs the FULL live
   * `SlateSessionRef`, not just its `.dir` string, to fold a dispatched
   * child's ephemeral slate into `parent.slate.childDispatches`. Exposing
   * only `.dir` here (the old shape) meant `commands/shell.ts`'s
   * `makeAgentDeps` closure had no way to hand a real `SlateSessionRef`
   * through to `createSpawnSubagentTool` at all — SLATE-6's fold mechanism
   * silently never fired for any real `keryx shell` TUI session. Both real
   * call sites below (around lines 1419/2203) already hold the full
   * `slateSession` local — this just widens the contract to pass it
   * through instead of narrowing it to `.dir` first.
   */
  /**
   * Flow 274 (agent bus P3, T6/T7 contract): a LIVE getter for this
   * session's bus client (never a captured value — the join resolves
   * asynchronously, well after the FIRST `makeAgentDeps` call, and every
   * `/model`/`/connect` rebuild must see whatever the join settled to by
   * then). `commands/shell.ts`'s `makeAgentDeps` reads `bus?.client() !==
   * undefined` to decide `AgentInstructionContext.busJoined` and whether to
   * pass a `bus` option through to `buildInteractiveAgentTools` at all
   * (never for a session that never even attempts to join). Optional so
   * every existing caller (tests) that predates the bus is unaffected.
   */
  makeAgentDeps: (
    sel: TuiSelection,
    getSlateSession: () => SlateSessionRef | undefined,
    bus?: { client: () => BusClient | undefined },
    options?: { deferCallerExport: true },
  ) => Promise<AgentDeps>;
  /** Static, trusted provider capability facts used by routing before model I/O. */
  describeProvider?: (providerId: string, modelId: string) => ProviderDescription;
  /**
   * Flow 268 T16 (AC11): update the CALLER's `/reasoning` session-override
   * state (`commands/shell.ts`'s `reasoningSessionOverride`) so the NEXT
   * `makeAgentDeps` rebuild (`/model`/`/connect`) — and a fresh `keryx shell`
   * process, via the `ShellConfig.reasoningEffort` the `/reasoning` handler
   * ALSO persists — resolve the same level this session just chose. Optional
   * so every existing caller (only `commands/shell.ts`'s real one exists
   * today) that predates this stays unaffected; when absent, `/reasoning`
   * still mutates the live `deps.reasoningEffort` in this file directly (see
   * the `/reasoning` command handler below), which is enough for the CURRENT
   * session even without this callback.
   */
  setReasoningOverride?: (level: string | undefined) => void;
  /** Re-probe providers for `/connect` and `/model` (fresh detection). */
  redetect?: () => Promise<DetectedProvider[]>;
  versionCheck?: Promise<VersionCheckResult>;
  /**
   * Per-project session bootstrap. Sessions never cross git-root/cwd boundaries.
   * `pickOnStart` opens the resume menu when `-r` is given without an id.
   */
  session?: {
    cwd: string;
    continueLast?: boolean;
    resumeId?: string;
    pickOnStart?: boolean;
    /** `--fork` (with `resumeId`): open a fork of the session and lease the fork (flow 271). */
    fork?: boolean;
    /** `--take-over` (with `resumeId`): reclaim a STALE holder's lease (flow 271). */
    takeOver?: boolean;
    /**
     * Flow 273 (specification §5.1, §7.4): `keryx shell --name <name>`. Takes
     * priority over the persisted `bus.name` shell config, which `joinBus`
     * falls back to on its own when this is absent. Declared here (not on
     * `commands/shell.ts`'s own opts type) so this TUI wiring needs no import
     * from that file — `runShell`/`runAgentRepl` spread the same field in.
     */
    busName?: string;
  };
  /**
   * The CLI-flag override only (`--permission-mode` / `--ask`/`--trust`/
   * `--auto`, see `parseShellCliFlags` in `commands/shell.ts`). `undefined`
   * means no flag was passed — the session then falls back to the project's
   * stored default (`getProjectPermissionMode(sessionCwd)`) and finally
   * `DEFAULT_PERMISSION_MODE`.
   */
  initialPermissionMode?: PermissionMode;
  /**
   * Flow 329: `keryx shell --guard` (`commands/shell.ts`'s `--guard` flag) —
   * turns the turn guard ON for this session only, overriding the persisted
   * `ShellConfig.turnGuard.enabled` default (off) without writing it.
   * `undefined` (no flag) falls back to that persisted setting; either way
   * `/guard on|off` can still change it live and persists the new default.
   */
  initialGuardEnabled?: boolean;
  /**
   * Flow 481 T7: `keryx shell "<task>"` — taken once and submitted as the
   * session's first turn through the composer's own submit path once the shell
   * is ready. Taking empties it, so a readline fallback after a TUI failure
   * cannot run the same task a second time.
   */
  takeInitialPrompt?: () => string | undefined;
  admitInitialPrompt?: (prompt: string) => boolean;
  /** The keryx config directory override, as the readline shell's `configDir`. Absent: the default directory. */
  configDir?: string;
}): Promise<boolean> {
  if (!process.stdout.isTTY) {
    return false;
  }
  applyThemeId(loadPersistedThemeId());
  let otui: OpenTui;
  try {
    otui = await import("@opentui/core"); // optional dep; absent → fall back
  } catch {
    return false;
  }

  let renderer: Renderer | undefined;
  let resolveDone: () => void = () => {};
  let finalizeShell: (() => Promise<ShellFinalizationResult>) | undefined;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  let uid = 0;
  let closeMenuDecision: (() => void) | undefined;
  // Surfaces this pane's lifecycle to a herdr workspace (working/idle/blocked).
  // No-op unless the shell was launched inside a herdr pane.
  const herdr = createHerdrReporter();
  // herdr-core side (OSC 7501): inert unless `HC_TERMINAL_ID` is set. The writer goes through the live
  // renderer's `writeOut` so a status sequence cannot interleave with a frame; once `onDestroy` has run
  // (`destroyed`) the renderer is dead, so a late `clear` goes to stdout instead.
  const hostStatus = createAgentHostStatus({
    herdrCore: createHerdrCoreReporter({
      write: createStatusWriter(() => (destroyed ? undefined : renderer)),
    }),
  });
  /** Session-scoped allow patterns (plus persisted permissions.json). */
  // Empty on purpose: `evaluateShellApproval` loads the saved list on every call, and tracks what it loaded so a removal reaches this set.
  const sessionShellAllow = new Set<string>();
  /** The stored-permission migration warning is shown at most once per session. */
  let permissionMigrationShown = false;
  /**
   * Fingerprint of permissions.json as it was when the session started. If it
   * changes mid-session the allowlist was rewritten by something other than the
   * approval UI — the self-grant path — and the user is told before the next
   * auto-approve acts on it.
   */
  let permissionsFingerprintAtStart = shellPermissionsFingerprint();
  let permissionTamperShown = false;
  const searchProviderController = createDefaultSearchProviderController();
  // The chrome can only be mounted once a provider/model is chosen (the startup
  // picker runs on the bare renderer), yet `onDestroy` may fire before that —
  // Ctrl+C at the picker. A nullable handle is the honest shape for that window;
  // it is never rebound to a placeholder no-op (flow 112, AC2).
  let mountedChrome: ShellChrome | undefined;
  // Flow 173 F-002: `onDestroy` (a second Ctrl+C at an idle prompt, see `ctrlCPress`) is a
  // real, common exit path and must ALSO sweep background jobs (process-
  // group SIGTERM→SIGKILL) and purge the sidebar/store list, same as
  // `/exit`. It can fire before `deps`/`jobs` are ever assigned (Ctrl+C
  // during the provider/model picker, well before either exists) — the
  // exact same TDZ hazard `mountedChrome` above exists to avoid, solved the
  // same way: a nullable ref set once real, read through optional chaining
  // so an early Ctrl+C degrades to a safe no-op (there is nothing to sweep
  // that early — no JobRegistry/BackgroundJobStore exists yet either).
  let liveDeps: AgentDeps | undefined;
  let liveJobs: BackgroundJobStore | undefined;
  let disposeExecutionPlanPanel: (() => void) | undefined;
  let offSidebarGeometry: (() => void) | undefined;
  // Flow 300: same nullable-ref idiom — the Governance/Triggers sections own a
  // poller and possibly a running `keryx trigger run` child to stop on exit.
  let liveOps: OpsSidebar | undefined;
  let liveSchedules: SchedulesSidebar | undefined;
  let liveAutoReview: AutoReviewSidebar | undefined;
  let liveReviewsPanel: ReviewsPanelHandle | undefined;
  // Flow 376: remote control (the Telegram topic). Same nullable-ref/TDZ idiom as
  // `busWakeController` below: the bridge's host closes over `runLine` and
  // `turnLoop`, which do not exist yet, while `onDestroy` and the approval/reply
  // wraps near the top of the shell already need to reach it. Off until the
  // operator's `/remote-control <name>`; `closeRemote` deregisters (deletes the
  // topic) on every exit path.
  let remoteBridge: RemoteBridge | undefined;
  let historyModal: ModalHandle | undefined;
  const closeHistory = (): void => {
    historyModal?.close();
    historyModal = undefined;
  };
  let hubShare: LiveShellShare | undefined;
  let startingHubShare: AbortController | undefined;
  const closeHubShare = () => {
    startingHubShare?.abort();
    startingHubShare = undefined;
    return hubShare?.close();
  };
  // A device login started from the topic (flow 471); ended when remote control goes off or the shell closes.
  let remoteDeviceLogin: RemoteDeviceLogin | undefined;
  // `/connect` in the topic asks for the connected providers and then for the Add list; each would
  // otherwise probe every provider's `/models` again. One probe serves both for a short while.
  const connectedProviders = createConnectedProvidersCache(async () => {
    const detected = opts.redetect !== undefined ? await opts.redetect() : opts.detected;
    return { detected, connected: await filterConnectedDetectedProviders(detected, {}) };
  });
  let liveRemotePanel: RemotePanelHandle | undefined;
  // Flow 464 (AC6): the operator cards this shell mirrored to the topic, for the sidebar, the status tab and /decisions.
  const operatorCards = new OperatorConfirmationLog();
  const operatorCardLines = (): string[] => operatorConfirmationLines(operatorCards.entries(), Date.now());
  // Flow 377: the Telegram connection of this machine (`/channels`), shared by every shell.
  let liveChannelsPanel: ChannelsPanelHandle | undefined;
  const channelsClient = new ChannelsClient();
  let liveApprovals: ApprovalsSidebar | undefined;
  let liveIntake: IntakeSidebar | undefined;
  let liveDecisions: DecisionsSidebar | undefined;
  let liveResearchSync: ResearchSyncPanelHandle | undefined;
  let liveExternalDiff: ExternalDiffSidebar | undefined;
  // Flow 462: the project-context feed polls on a timer; `onDestroy` is installed before the feed exists.
  let stopProjectContextFeed: (() => void) | undefined;
  // Flow 176 T18: same nullable-ref/TDZ idiom as `liveJobs` above — `onDestroy`
  // is installed before the operator exists, and leaving the module-level
  // external bridge pointing at a destroyed shell would let a still-settling
  // vendor run repaint a renderer that is gone.
  let detachExternal: (() => void) | undefined;
  // Flow 273 (agent bus P2, T7): same nullable-ref/TDZ idiom as `liveJobs` and
  // `detachExternal` above — `onDestroy` is installed before the session (and
  // so the bus join, which needs the session id) exists, and every exit path
  // must call `leave()` even when Ctrl+C lands before the join ever ran.
  let liveBus: BusClient | undefined;
  // review r1 F6: set ONLY in `onDestroy` (Ctrl+C). `joinBus` is awaited
  // inside a fire-and-forget IIFE, so Ctrl+C can land while it is still in
  // flight; once it resolves after that, the resolved client must be left
  // immediately — never assigned to `liveBus`, never painted into — rather
  // than racing the already-destroyed renderer.
  let destroyed = false;
  // review r1 F10: one "inbox full" notice per overflow episode, not one per
  // dropped message (see `createBusDropNotifier`'s own doc comment).
  // Declared here (before `io` exists) but only ASSIGNED once `io` does,
  // below — same nullable-ref/TDZ idiom as `liveJobs`/`detachExternal`/
  // `liveBus` above: `busInbox`'s own `onDrop` closure only ever fires once a
  // real event is pushed, long after this function's synchronous setup (and
  // so this assignment) completes.
  let busDropNotifier: BusDropNotifier;
  // Flow 274 (agent bus P3, T7; specification §5.3): one inbox per session,
  // fed by `BusClient.onEvent` below regardless of when the join settles —
  // safe to create up front even for a disabled bus (it simply never
  // receives a push).
  const busInbox: BusInbox = createBusInbox({ onDrop: (droppedTotal) => busDropNotifier.onDrop(droppedTotal) });
  // Flow 274 T7 (review r1 F11: now `createBusWakeController`, from
  // `./bus-wake.ts`) — the actual bus-wake check needs `runLine`, `turnLoop`
  // and `consecutiveAutoWakes`, all declared much further down this
  // function — but `onPeers` (which must trigger it once per poll,
  // specification §5.3) is wired into `joinBus` right below, long before any
  // of those exist. Same indirection `deps.jobRegistry?.onCompletion` avoids
  // by being registered textually AFTER `runLine`: a mutable ref, assigned
  // its real implementation next to that registration, so `onPeers` always
  // calls through whatever is current — a safe no-op until then, since a real
  // poll cannot fire until long after this function's synchronous setup (and
  // so this assignment) has completed.
  let busWakeController: BusWakeController | undefined;
  // Flow 275 (agent bus P4, T7; specification §4.3, §5.2): same nullable-ref/
  // TDZ idiom as `busWakeController` right above — the real implementation is
  // built once `turnLoop`/`runLine`/`forceHandoff` exist, further down; a
  // poll landing before that is a safe no-op via optional chaining.
  let leaseHoldController: LeaseHoldController | undefined;
  // review r1 F1: whether the poll CURRENTLY being processed delivered at
  // least one event to `busInbox` — set by `onEvent` (below, per event) and
  // read/reset by `onPeers` once per poll, right after every event of that
  // poll was already routed to `onEvent` (`BusClient`'s own `doPoll`).
  let busPollDeliveredEvent = false;
  // Flow 274 (agent bus P3, T6/T7 contract): the SAME live-getter object
  // passed to every `opts.makeAgentDeps` call (initial build and every
  // `/model`/`/connect`/side-worker rebuild) — `commands/shell.ts`'s
  // `makeAgentDeps` reads `bus.client()` at call time, never a snapshot.
  const busClientRef = { client: (): BusClient | undefined => liveBus };
  let reviewAgentsIo: AgentIO | undefined;
  Object.assign(busClientRef, {
    reviewAgentsIo: (): AgentIO => {
      if (reviewAgentsIo === undefined) throw new Error("Review agents TUI authority is not initialized");
      return reviewAgentsIo;
    },
  });
  // Flow 275 (agent bus P4, T7; specification §4.3): this instance's cached
  // lease reader, or `undefined` before the bus join settles / when the bus
  // is disabled — `BusClient.leaseView()` always returns the SAME object
  // (refreshed on every poll and right after pause/resume/override), so
  // reading through this getter fresh at every call site is cheap and never
  // stale by more than one poll interval.
  const leaseView = (): PauseLeaseView | undefined => liveBus?.leaseView();
  /**
   * Adapts a `BusClient` to `AgentDeps.busLeases` (flow 275 T6/T8 contract,
   * specification §4.4) — same shape as `commands/shell.ts`'s own
   * `busLeasesFromClient` (T8's readline surface): `heldBy` there returns
   * just `{name, reason}`, not the full `PauseLease`, so `executeCall`'s
   * publish-lease floor never needs to import the lease schema itself. Flow
   * 275 F2: `heldBy` reads `appliesToMeLease(scope)` — the SAME scope the
   * caller just passed to `appliesToMe` — never the `turns`-only `heldBy()`
   * accessor, so a `git-publish` floor never gets back an unrelated `turns`
   * lease's holder/reason (or nothing at all when only a `git-publish` lease
   * applies).
   */
  const busLeasesFromClient = (bus: BusClient): NonNullable<AgentDeps["busLeases"]> => ({
    appliesToMe: (scope) => bus.leaseView().appliesToMe(scope),
    heldBy: (scope) => {
      const lease = bus.leaseView().appliesToMeLease(scope);
      return lease === undefined ? undefined : { name: lease.holder.name, reason: lease.reason };
    },
  });
  const foregroundOperation = createForegroundOperationOwner();
  let sessionTransferInProgress = false;
  const sessionTransferNotice = "Session switch in progress. Try again when it finishes.";
  const forceHandoff = createForegroundForceHandoff<QueuedMainQuestion>();
  // Flow 271: the session lease this shell holds. Declared before the renderer
  // so `onDestroy` (Ctrl+C) can release it; empty until a session is open, and
  // `release()` is idempotent, so every exit path may call it.
  const sessionLease = createTuiLeaseHolder();
  // Set once the chrome and io exist; until then (boot animation, pickers) Ctrl+C quits at once.
  let ctrlCPress: (() => void) | undefined;
  try {
    // Stable non-nullable handle for the closures below (the outer `renderer`
    // stays `Renderer | undefined` for the `finally` teardown).
    const r = (renderer = await createShellRenderer(otui, {
    onCtrlC: () => (ctrlCPress ?? (() => renderer?.destroy()))(),
    onDestroy: () => {
        offSidebarGeometry?.();
        disposeExecutionPlanPanel?.();
        liveSchedules?.dispose();
        liveAutoReview?.dispose();
        liveReviewsPanel?.dispose();
        liveRemotePanel?.dispose();
        liveChannelsPanel?.dispose();
        // Closing the shell deregisters: the topic is archived (closing note, history kept). Best effort here
        // (this callback is synchronous); the `finally` below awaits the same call.
        remoteDeviceLogin?.abort();
        void remoteBridge?.disable();
        liveApprovals?.dispose();
        liveIntake?.dispose();
        liveDecisions?.dispose();
        liveResearchSync?.dispose();
        liveExternalDiff?.dispose();
        stopProjectContextFeed?.();
        liveOps?.dispose();
        destroyed = true; // review r1 F6: the in-flight join (if any) must leave(), not paint
        closeMenuDecision?.();
        void closeHubShare();
        foregroundOperation.cancel("renderer destroyed");
        foregroundOperation.dispose();
        // Flow 415: retain ownership until final history + Slate outbox commit.
        mountedChrome?.destroy(); // stops the live spinner if a turn is mid-flight
        setAskUserHost(undefined);
        setAskUserNotice(undefined);
        setSubagentFleetListener(undefined);
        setBackgroundJobListener(undefined);
        detachExternal?.(); // flow 176 T18: clears the run listener AND the approver

        // Flow 173 F-002: previously Ctrl+C left every tracked background
        // job's process group unswept and the in-memory job list unpurged —
        // an orphan survives indefinitely, unsandboxed, contradicting
        // description.md's "job lifetime is scoped to the session, full
        // stop." `onDestroy`'s signature is strictly `() => void`
        // (@opentui/core's .d.ts, confirmed against its compiled source:
        // `destroy()` calls `this._onDestroy()` synchronously and never
        // awaits it, and neither `destroy()` nor its Ctrl+C/exit-signal
        // handlers ever call `process.exit()` — the process only exits once
        // the event loop drains). So the OS-level sweep is fired here
        // WITHOUT being awaited (this closure cannot `await`), but
        // `resolveDone()` — which unblocks the `await done` this function's
        // own caller sits on, below — is deliberately deferred until the
        // sweep settles, so nothing downstream of `launchTuiAgentShell()`
        // can run (and the process cannot exit) before the sweep actually
        // happened.
        void (async () => {
          try {
            if (finalizeShell !== undefined) await finalizeShell();
            else {
              await liveDeps?.sweepBackgroundJobs?.();
              liveJobs?.removeAll();
              leaveBusThenRelease({ leaveBus: () => liveBus?.leave(), releaseLease: () => sessionLease.release() });
            }
          } finally { resolveDone(); }
        })();
      },
    }));
    applyThemeId(getThemeId(), r.themeMode);
    // Review finding: unregistered on destroy, unlike every other renderer-
    // level subscription in this file — named so `.off()` at every exit path
    // below can find the same reference `.on()` registered.
    const onThemeMode = (mode: "dark" | "light"): void => {
      if (getThemeId() === "auto") {
        applyThemeId("auto", mode);
      }
    };
    r.on("theme_mode", onThemeMode);

    // Branded intro (flow 266 P1) — before the picker so it is the FIRST thing
    // shown, matching a launch sequence rather than interrupting one already in
    // progress. `KERYX_SKIP_BOOT=1` bypasses it entirely (see boot-animation.ts).
    await playBootAnimation(otui, r, { onKeypress: (handler) => onKeypress(r, handler) });

    // Resolve the provider/model — from flags, or an in-TUI picker.
    const sel = opts.initial ?? (await selectProviderModelInTui(otui, r, opts.detected));
    if (sel === undefined) {
      r.off("theme_mode", onThemeMode);
      r.destroy();
      return true; // could not select; treat as a clean exit (do not fall back)
    }
    // Persist the chosen provider/model so the next launch reuses it.
    saveShellConfig(sel.baseUrl === undefined ? { provider: sel.provider, model: sel.model } : { provider: sel.provider, model: sel.model, baseUrl: sel.baseUrl });
    // Flow 303 (AC14): from here until `createShellChrome` paints the header,
    // transcript and focused composer below, the renderer's root would
    // otherwise be empty — the reported "black screen" gap. Kept up across
    // `opts.makeAgentDeps` (tool registry + MCP wiring), removed the moment
    // the chrome exists.
    const startupIndicator = mountStartupIndicator(otui, r, "Preparing your session…");
    // Mutable: `/connect` and `/model` rebuild these mid-session.
    let currentSel: TuiSelection = sel;
    // AC14 (flow 268): the next-step suggestion's in-flight request gate.
    // `runLine` cancels it the moment a new turn starts, and the composer
    // activity subscription below cancels it the moment the user types —
    // either way a late reply can never reach `chrome.showSuggestion`. See
    // `suggestNextStep` and `next-step-suggestion.ts`.
    const suggestionGate = new NextStepSuggestionGate();
    // Declare the session ref before any consumer can call the getter. The
    // execution-plan panel refreshes immediately when mounted, before the live
    // session is bound, and must observe `undefined` rather than hit the TDZ.
    let slateSession: SlateSessionRef | undefined;
    // Finding 1 fix: pass the FULL live `slateSession` ref through, not just
    // `.dir` — `makeAgentDeps`'s widened contract (see `opts.makeAgentDeps`
    // doc comment above) needs it to wire `createSpawnSubagentTool`'s new
    // `getSlateSession` getter so a dispatched subagent's Seeds actually
    // fold into this session's slate once it opens.
    // Review r2 N1: every slate read goes through this, so once another shell
    // took the session over, slate tools see no session (the check is on disk,
    // at the write) rather than writing into it until the next heartbeat.
    const liveSlateSession = (): SlateSessionRef | undefined =>
      whilePersisting(slateSession, () => sessionLease.canPersist());
    // Flow 268 T16 (AC11): local mirror of `opts.setReasoningOverride`'s
    // target, so the `/reasoning` no-arg status line can name the source
    // ("this session") without needing a getter back from `commands/shell.ts`.
    let reasoningOverride: string | undefined;
    // Flow 268 T17 (AC16): persisted reasoning-display mode, read fresh by
    // `attachBlockIo` on every round (a live getter, same idiom as
    // `AgentIO.permissionMode`) so `/think auto|expand|hide` takes effect on
    // the NEXT round without re-wiring `io`. Loaded once at session start;
    // `/think`'s handler below both updates this and persists it.
    let thinkDisplayMode: ThinkDisplayMode = resolveThinkDisplayMode(loadShellConfig().thinkDisplay);

    const FOOTER_IDLE = "/ commands · Ctrl+C cancels a turn";
    const FOOTER_NAV = "blocks · ↑/↓ move · Enter toggle · y copy · Esc exit";

    // Flow 303 (AC14 follow-up, PR #669 review HIGH 2): `startupIndicator`
    // must come down even if either await below throws — otherwise its
    // `setInterval` keeps firing forever (the process never exits cleanly)
    // and the spinner box is left mounted on screen while whatever error
    // propagates. `deps`/`chrome` are declared OUTSIDE the try (both are read
    // for the rest of this very long function) and assigned inside it.
    let deps: AgentDeps;
    let chrome: ShellChrome;
    let sidebarGeometry: SidebarGeometry;
    // Flow 309 (AC2): the live provider catalog refresh — starts during THIS
    // startup loading phase (the spinner names it below) and is never
    // `await`ed inline, so a hung provider cannot delay the composer taking
    // input (same non-blocking shape as `resolveFirstRunHelp` further down).
    // `.catch` turns a genuinely unexpected throw into an empty catalog
    // rather than an unhandled rejection outliving this function.
    const providerCatalogReady: Promise<ProviderCatalog> = loadOrRefreshProviderCatalogFromDetected(opts.detected, {
      fetch: globalThis.fetch,
      env: envWithSavedApiKeys(process.env),
      // Flow 468: a saved provider+model (or `--provider/--model`) hands startup an
      // EMPTY `detected`; `redetect` is the live detection `/model` already uses,
      // so the catalog is never derived from that empty list.
      ...(opts.redetect !== undefined ? { redetect: opts.redetect } : {}),
    }).catch((error: unknown) => {
      debugEvent("provider-catalog.refresh-failed", { error: error instanceof Error ? error.message : String(error) });
      return { fetchedAt: new Date().toISOString(), providers: {} } satisfies ProviderCatalog;
    });
    const startupTrace = startShellStartupTrace("tui.loading");
    try {
      startupIndicator.setStep("checking providers…");
      startupIndicator.setStep("Loading agent tools and MCP servers…");
      deps = await opts.makeAgentDeps(sel, liveSlateSession, busClientRef);
      startupTrace.mark("agent-deps");
      liveDeps = deps; // F-002: onDestroy reads this ref (TDZ-safe, see above)
      // Flow 306 (W6 T14): `SessionStart` fires once the session's agent deps
      // (and its `HookRuntime`, via `commands/shell.ts`'s own `getShellHooks()`
      // the makeAgentDeps closure reads from) are ready, before the first
      // turn. Absent `deps.hooks` (e.g. `KERYX_HOOKS=off`) this is a no-op.
      // Fire-and-forget, same posture as `onDestroy`'s own best-effort
      // cleanup below — a hook failure here must never block the TUI from
      // painting its first frame.
      if (deps.hooks !== undefined) {
        const sessionStartHooks = deps.hooks;
        void sessionStartHooks.runtime
          .fire("SessionStart", {
            sessionId: sessionStartHooks.sessionId,
            runId: sessionStartHooks.runId,
            projectRoot: opts.session?.cwd ?? process.cwd(),
            policyProfile: "monitored-trusted-local",
            provider: sel.provider,
            model: sel.model,
          })
          .catch(() => {
            // Best-effort; a SessionStart hook failure must never block the shell.
          });
      }

      // The mode-agnostic chrome (flow 112, S1): layout, header, transcript,
      // choice dock, `/`-menu, composer, footer/spinner, toast, overlay guard
      // and copy-on-select. Everything below is agent-specific and mounts ON it.
      startupTrace.mark("session-start-dispatch");
      // Flow 468 phase C: the sidebar mode (default | wide | rail) is restored from tui.json and
      // owned by one store; the chrome pins the header with its three buttons and follows it.
      sidebarGeometry = createSidebarGeometry({ columns: shellInnerColumns(r.width > 0 ? r.width : 80, r.height > 0 ? r.height : 24) });
      chrome = await createShellChrome(otui, r, {
        title: `keryx · agent · ${sel.provider}/${sel.model}`,
        sidebar: { geometry: sidebarGeometry, version: packageJson.version },
        status: `${sel.provider}/${sel.model}`,
        footerHint: FOOTER_IDLE,
        placeholder: "type a task or / for commands · Enter send · Shift+Enter newline",
        // Flow 403: `/intake` is listed only in a project that has an intake config; typed by hand it still answers.
        commands: commandsForMode("agent").filter((c) => c.name !== "/intake" || intakeConfiguredSync(opts.session?.cwd ?? process.cwd())),
        headerMeta: "↑0 ↓0",
        // Closure-only: `permissionMode` is declared later in this function —
        // TDZ is a call-time concern for a closure (the same pattern as the
        // `() => slateSession` ref documented above).
        permissionMode: () => permissionMode,
        // The shared registry stays the single source of truth for the dropdown,
        // resolved through THIS surface's mode so the wording is agent-mode's.
        filterCommands: (query) =>
          filterCommands(query, "agent").filter((c) => c.name !== "/intake" || intakeConfiguredSync(opts.session?.cwd ?? process.cwd())),
        ...(opts.versionCheck !== undefined ? { versionCheck: opts.versionCheck } : {}),
      });
    } finally {
      // Flow 303 (AC14): the chrome (header, transcript, focused composer) is
      // now on screen, or the startup failed outright — either way the gap
      // the indicator was covering is over.
      startupTrace.mark("chrome");
      startupTrace.finish();
      startupIndicator.remove();
    }
    mountedChrome = chrome;
    // Flow 170 T6, PRD FR-14: the composer has keyboard focus the moment the
    // shell finishes launching, no click required. `createShellChrome`
    // already calls `textarea.focus()` once internally during construction
    // (see its "/`-menu wiring" section) and this call is therefore a no-op
    // in the common case — `Renderable.focus()` returns immediately when
    // already focused (confirmed against the bundled `@opentui/core`
    // implementation). It stays as an explicit, separately-documented
    // guarantee at THIS call site anyway: AC13 must hold regardless of an
    // internal implementation detail of `shell-chrome.ts` that a future
    // refactor could silently change, and every other overlay/picker that
    // can compete for focus at startup (the resume-picker below, ~550 lines
    // further down, gated on `opts.session?.pickOnStart`) runs well AFTER
    // this point and restores focus itself once it resolves — so there is
    // nothing between here and there for this call to clobber or be
    // clobbered by.
    chrome.input.focus();
    const transcript = chrome.transcript;
    const input = chrome.input;
    // AC14 (flow 268): typing (or pasting) into the composer invalidates any
    // in-flight next-step suggestion request, whether or not a suggestion is
    // currently shown — see `suggestionGate` above.
    chrome.onComposerActivity(() => suggestionGate.cancel("composer activity"));

    // The chrome owns the spinner; the closure mirrors only the phase and the
    // start time, which it still needs for the side-worker context snapshot and
    // which the chrome deliberately does not expose.
    let busyPhase = "waiting for model";
    let busyStartedAt = 0;
    const setBusyPhase = (phase: string): void => {
      busyPhase = phase;
      debugEvent("busy.phase", { phase });
      chrome.setBusyPhase(phase);
    };
    // Flow 468 (AC20): the busy footer's figures. The chrome owns how they are
    // laid out; the shell owns where they come from — this turn's tokens (and
    // their cost when the model's price is known), the context total the sidebar
    // Context section shows, and the queue / job / subagent counts. Every source
    // below calls `pushBusyFooter` when it changes; the chrome ignores the call
    // while idle, and the `isBusy` guard keeps it from reading a source (the turn
    // queue, the session stores) that setup has not built yet.
    const turnFooter = { tokensIn: 0, tokensOut: 0, costUsd: undefined as number | undefined };
    // Flow 483: per-turn + session usage (tokens, cache, cost, active time) for the footer and /status Usage.
    let usageTracker = createUsageTracker();
    let usageTurnOpen = false;
    chrome.setUsageSource(() => usageFooterSegments(usageTracker.snapshot()));
    let contextTotal = 0;
    const pushBusyFooter = (): void => {
      if (!chrome.isBusy()) return;
      const window = agentContextWindow(deps);
      const total = hasExactUsage ? contextTotal : estimateContextTokens(history);
      chrome.setBusyFooter({
        tokensIn: turnFooter.tokensIn,
        tokensOut: turnFooter.tokensOut,
        ...(turnFooter.costUsd !== undefined ? { costUsd: turnFooter.costUsd } : {}),
        ...(window !== undefined && window > 0 ? { contextPct: Math.min(100, (total / window) * 100) } : {}),
        queued: turnLoop.queue.length,
        backgroundJobs: jobs.list().filter((job) => job.status === "running").length,
        subagents: sessions.list().filter((session) => session.status === "running").length,
      });
    };
    const startBusy = (phase = "waiting for model"): void => {
      busyPhase = phase;
      busyStartedAt = Date.now();
      turnFooter.tokensIn = 0;
      turnFooter.tokensOut = 0;
      turnFooter.costUsd = undefined;
      if (!usageTurnOpen) {
        usageTracker.startTurn();
        usageTurnOpen = true;
      }
      chrome.startBusy(phase);
      pushBusyFooter();
    };
    const stopBusy = (): void => {
      if (usageTurnOpen) {
        usageTracker.endTurn();
        usageTurnOpen = false;
      }
      chrome.stopBusy();
    };

    // Sidebar panels (model, context, tools, workers) go in `sidebarTop`, NOT
    // `sidebar`: the chrome pins the toast to the bottom with a flexGrow spacer,
    // so anything added to `sidebar` itself would land beside the toast.
    // The title row moved into the chrome's pinned header (`sb-title` keeps its id there). Flow 468
    // phase C: the sidebar shows seven cards (`mountSidebarCards`, below), not the ~30 sections. The
    // sections below still mount and keep running — they own the polling, the state and the click
    // inspectors — but into one wrapper that is never drawn; each card's detail tab shows what its
    // former sections painted (`sidebarSnapshot`).
    const sidebarLegacy = new otui.BoxRenderable(r, { id: "sb-legacy", flexDirection: "column", flexShrink: 0 });
    sidebarLegacy.visible = false;
    chrome.sidebarTop.add(sidebarLegacy);
    const sidebar = sidebarLegacy;
    // Width plumbing: the sections paint for the DETAIL modal, not for a 30-column strip, so every
    // text budget below is the modal's inner width (a getter on the options object, read at paint
    // time). A card truncates its own summary to the sidebar it is in; the tab wraps the whole value.
    const SIDEBAR_DETAIL_WIDTH = 100;
    const sbTextWidth = (): number => SIDEBAR_DETAIL_WIDTH;
    sidebar.add(new otui.TextRenderable(r, { id: "sb-model-k", content: otui.t`${dimChunk(otui, "Model")}`, marginTop: 1 }));
    const sbModelV = new otui.TextRenderable(r, { id: "sb-model-v", content: otui.t`${dimChunk(otui, `${sel.provider}/${sel.model}`)}` });
    sidebar.add(sbModelV);
    // Mode line (flow 270 AC9): the permission mode and the /plan read-only
    // posture were only ever toasts. One line under the model, not a labelled
    // block of its own: three more rows pushed Status off a 24-row terminal
    // (the macOS pty smoke leg). Painted by `paintModeRow` once both are known.
    const sbModeV = new otui.TextRenderable(r, {
      id: "sb-mode-v",
      content: "",
      onMouseDown: () => {
        // The same guards the typed `/settings` has: an approval dock owns the
        // pointer, and a turn in flight defers the command.
        const decision = settingsOpenDecision({ overlayActive: chrome.overlayActive(), busy: chrome.isBusy() });
        if (!decision.open) {
          if (decision.message !== undefined) io.onSystem?.(decision.message);
          return;
        }
        showSettings();
      },
    });
    sidebar.add(sbModeV);
    // Flow 275 (agent bus P4, T7; specification §4.3): a persistent banner
    // while a `turns` pause lease holds this instance — holder, reason,
    // remaining TTL, right below the mode line (same "one more row" budget
    // concern the comment above documents). Empty (nothing painted) whenever
    // no lease holds this instance; `paintHoldBanner` is the only writer.
    const sbHoldV = new otui.TextRenderable(r, { id: "sb-hold-v", content: "" });
    sidebar.add(sbHoldV);
    const paintHoldBanner = (): void => {
      const banner = leaseView()?.banner();
      sbHoldV.content = banner === undefined ? "" : otui.t`${roleChunk(otui, "attention", banner)}`;
    };
    // Usage row under Model: cumulative in/out tokens this session, fed by
    // `attachUsageIo`'s setUsage chrome. Starts "↑0 ↓0"; real numbers replace
    // it the first time the provider reports usage.
    sidebar.add(new otui.TextRenderable(r, { id: "sb-usage-k", content: otui.t`${dimChunk(otui, "Usage")}`, marginTop: 1 }));
    const sbUsageV = new otui.TextRenderable(r, { id: "sb-usage-v", content: otui.t`${dimChunk(otui, "↑0 ↓0")}` });
    sidebar.add(sbUsageV);
    // Balance row under Usage: live balance for the ACTIVE provider, fetched
    // on mount and on click (mountBalancePanel). "—" when the provider has no
    // balance endpoint (Z.AI/Cerebras/Groq/…).
    // Default fetch + merged shell auth keys; the active provider resolves
    // from `sel.provider`. Clicking the value re-fetches.
    const balancePanel = mountBalancePanel(sidebar, otui, r, {
      provider: sel.provider,
    });
    // The directory the agent's tools act on — directly under Model, matching the
    // readline header's `provider/model … · <cwd>` order (gap G-2).
    mountCwdPanel(otui, r, sidebar, opts.session?.cwd ?? process.cwd(), undefined, sbTextWidth);
    // SAC workspace (SLATE-16 resolve-or-create): absent until the session's
    // first action-intent turn binds one, so this row starts empty and is
    // refreshed — not mounted once like Directory/Branch/PR above, which are
    // static for the session's lifetime.
    // Hug-content box, and EMPTY until a workspace binds — the same idiom as the
    // Subagents/Background-Jobs boxes below. `sidebarTop` is a fixed-height
    // column, so a row that only ever says "—" is not free: it is taken from
    // the panels underneath it (`Tools`, `Status`, and the pinned toast), which
    // on an 80x24 terminal simply fall off the bottom of the screen —
    // `shell-pty-launch.smoke.test.ts` is what catches that.
    const sbWorkspace = new otui.BoxRenderable(r, {
      id: "sb-workspace",
      flexDirection: "column",
      flexShrink: 0,
    });
    sidebar.add(sbWorkspace);
    let currentSlates: SlateInspectorItem[] = [];
    /** Rebuild the Workspace panel: no bound workspace ⇒ no rows at all. */
    const paintWorkspaceSidebar = (workspace: WorkspaceInfo | undefined, slates: readonly SlateInspectorItem[]): void => {
      clearTranscriptChildren(sbWorkspace);
      if (workspace === undefined) {
        return;
      }
      sbWorkspace.add(new otui.TextRenderable(r, { id: "sb-workspace-k", content: otui.t`${dimChunk(otui, "Workspace")}`, marginTop: 1 }));
      sbWorkspace.add(
        new otui.TextRenderable(r, {
          id: "sb-workspace-v",
          content: otui.t`${dimChunk(otui, `${shortenCwd(workspace.title, sbTextWidth())} · ${workspace.status} · ${slates.length} slate${slates.length === 1 ? "" : "s"}`)}`,
          onMouseDown: () => {
            showWorkspace();
          },
        }),
      );
    };
    const refreshWorkspaceSidebar = async (): Promise<void> => {
      const dir = liveSlateSession()?.dir;
      const workspaceId = dir !== undefined ? (await readSlate(dir).catch(() => undefined))?.workspaceId : undefined;
      if (workspaceId === undefined) {
        currentSlates = [];
        paintWorkspaceSidebar(undefined, currentSlates);
        return;
      }
      const cwd = opts.session?.cwd ?? process.cwd();
      const [workspace, slates] = await Promise.all([
        loadInspectorWorkspace(cwd, workspaceId),
        loadInspectorSlates(cwd, workspaceId),
      ]);
      currentSlates = slates;
      paintWorkspaceSidebar(workspace, slates);
    };
    // SLATE-10 catch-up (RP-13-ish sidebar surface): project-wide, not
    // scoped to this session's own workspace — a human coming back after
    // several sessions needs to see EVERY pending proposal/blocked
    // session/unbound candidate, not just this one's. Yellow (matches the
    // Status row's own "blocked = yellow" convention) once nonzero, so the
    // badge reads as a notification rather than a passive count.
    // A notification, so it is present only when it has something to notify
    // about — nothing pending ⇒ zero rows, same reason as the Workspace box
    // above (a fixed-height column has no spare rows to spend on "nothing").
    const sbReview = new otui.BoxRenderable(r, {
      id: "sb-review",
      flexDirection: "column",
      flexShrink: 0,
    });
    sidebar.add(sbReview);
    const refreshReviewSidebar = async (): Promise<void> => {
      const cwd = opts.session?.cwd ?? process.cwd();
      const count = catchUpItems(await loadInspectorCatchUp(cwd)).length;
      clearTranscriptChildren(sbReview);
      if (count === 0) {
        return;
      }
      sbReview.add(new otui.TextRenderable(r, { id: "sb-review-k", content: otui.t`${dimChunk(otui, "Review")}`, marginTop: 1 }));
      sbReview.add(
        new otui.TextRenderable(r, {
          id: "sb-review-v",
          content: otui.t`${roleChunk(otui, "attention", `${count} item${count === 1 ? "" : "s"} need review`)}`,
          onMouseDown: () => {
            showReview();
          },
        }),
      );
    };
    sidebar.add(new otui.TextRenderable(r, { id: "sb-ctx-k", content: otui.t`${dimChunk(otui, "Context")}`, marginTop: 1 }));
    const sbContext = new otui.TextRenderable(r, { id: "sb-ctx-v", content: otui.t`${dimChunk(otui, "0 tokens")}` });
    sidebar.add(sbContext);
    sidebar.add(new otui.TextRenderable(r, { id: "sb-tools-k", content: otui.t`${dimChunk(otui, "Tools")}`, marginTop: 1 }));
    sidebar.add(
      new otui.TextRenderable(r, {
        id: "sb-tools-v",
        content: otui.t`${dimChunk(otui, `${deps.tools.length} available`)}`,
        onMouseDown: () => {
          showTools();
        },
      }),
    );
    // flow 329 (AC5): "Guard" row — a `BoxRenderable` that renders ZERO rows
    // while the turn guard is off (the default), same "no fixed-height cost
    // for a feature nobody turned on" idiom the Workspace/Review boxes above
    // use. Created here (sidebar position); filled by `refreshGuardSidebar`,
    // defined below once `guardEnabled`/`guardHistory` exist.
    const sbGuard = new otui.BoxRenderable(r, { id: "sb-guard", flexDirection: "column", flexShrink: 0 });
    sidebar.add(sbGuard);
    // `/rewind`: snapshot count for this session — zero rows while snapshots are off.
    const sbRewind = new otui.BoxRenderable(r, { id: "sb-rewind", flexDirection: "column", flexShrink: 0 });
    sidebar.add(sbRewind);
    // Flow 338 (AC8): "Route" row — same zero-rows-while-off idiom as `sbGuard`
    // above. Created here (sidebar position); filled by `refreshRoutingSidebar`,
    // defined below once `routingEnabled`/`routingRoutedCount` exist.
    const sbRoute = new otui.BoxRenderable(r, { id: "sb-route", flexDirection: "column", flexShrink: 0 });
    sidebar.add(sbRoute);
    // Flow 343: "EditGuard" row — same zero-rows-while-off idiom as `sbGuard`/
    // `sbRoute` above. Created here (sidebar position); filled by
    // `refreshEditGuardSidebar`, defined below once `editGuardStatus` exists.
    // Unlike the guard/route rows, this one's state lives in a PROJECT file
    // (`.metaproject/tasks.config.json`), not session memory, so its first
    // paint happens after an async read rather than synchronously here.
    const sbEditGuard = new otui.BoxRenderable(r, { id: "sb-edit-guard", flexDirection: "column", flexShrink: 0 });
    sidebar.add(sbEditGuard);
    // Flow 461: "ProjectCtx" row — hidden while there are no project rules and
    // no recorded resolve; filled by `refreshProjectContextSidebar` below.
    const sbProjectCtx = new otui.BoxRenderable(r, { id: "sb-project-ctx", flexDirection: "column", flexShrink: 0 });
    sidebar.add(sbProjectCtx);
    // Flow 346: "External" row — always shows one line ("external: on" /
    // "external: off"), unlike the zero-rows-while-off idiom above, since
    // this is a general switch worth seeing even in its default state.
    // Created here (sidebar position); filled by `refreshExternalSidebar`,
    // defined below once `externalStatus` exists. Its state can come from a
    // PROJECT file (`.metaproject/tasks.config.json`'s `external` override),
    // so its first paint happens after an async read, like `sbEditGuard`.
    const sbExternal = new otui.BoxRenderable(r, { id: "sb-external", flexDirection: "column", flexShrink: 0 });
    sidebar.add(sbExternal);
    // Multi-agent / page-worker fleet (enrich swarm + future harness subagents).
    // Live activity: main agent phase + optional enrich/subagent fleet.
    // Yellow when blocked (user must act), red on failure — not cryptic glyphs only.
    sidebar.add(new otui.TextRenderable(r, { id: "sb-status-k", content: otui.t`${dimChunk(otui, "Status")}`, marginTop: 1 }));
    const sbWorkers = new otui.TextRenderable(r, {
      id: "sb-status-v",
      content: otui.t`${dimChunk(otui, "○ Ready")}`,
    });
    sidebar.add(sbWorkers);
    // Hug-content box, not a flexGrow ScrollBox: a growing viewport inside
    // flexShrink-0 sidebarTop covers the Model/Tools labels on a real pty
    // (shell-pty-launch O-6). Empty list is zero height; rows add as children spawn.
    const sbSubagents = new otui.BoxRenderable(r, {
      id: "sb-subagents",
      flexDirection: "column",
      flexShrink: 0,
      marginTop: 1,
    });
    sidebar.add(sbSubagents);
    const sbPlan = new otui.BoxRenderable(r, {
      id: "sb-plan",
      flexDirection: "column",
      flexShrink: 0,
    });
    sidebar.add(sbPlan);
    const executionPlanPanel = mountExecutionPlanPanel(otui, r, sbPlan, {
      getSessionDir: () => liveSlateSession()?.dir,
      get width() {
          return sbTextWidth();
        },
      maxRows: 7,
      // Clicking the Plan section opens the full plan in the shared modal host,
      // the same way the Workspace/Review/Tools rows and every subagent or job
      // row do. The sidebar stays a seven-row glance; the modal is where the
      // whole list, the status of each item and the revision are legible.
      onOpen: () => {
        void openExecutionPlanInspector(otui, chrome, {
          getSessionDir: () => liveSlateSession()?.dir,
          readPlan: (dir) => getExecutionPlan(dir),
          renderer: r,
        });
      },
    });
    disposeExecutionPlanPanel = executionPlanPanel.dispose;
    // Flow 173 (AC8): Background Jobs panel, same hug-content-box idiom as
    // sbSubagents above (a growing viewport would cover the Model/Tools
    // labels on a real pty — shell-pty-launch O-6).
    const sbJobs = new otui.BoxRenderable(r, {
      id: "sb-jobs",
      flexDirection: "column",
      flexShrink: 0,
      marginTop: 1,
    });
    sidebar.add(sbJobs);
    // Flow 300: Governance, then Triggers — fixed order after Jobs, at the
    // bottom of the scrollable `sidebarTop`, so neither can push Model/Context/
    // Tools/Status off a 24-row terminal. Flow 295's Schedules section mounts
    // after these and can subscribe to `ops.watcher` rather than poll again.
    const ops = mountOpsSidebar({
      otui,
      chrome,
      parent: sidebar,
      cwd: opts.session?.cwd ?? process.cwd(),
      get width() {
          return sbTextWidth();
        },
      onKeypress: (handler) => onKeypress(r, (key) => handler(key)),
      notice: (text) => io.onSystem?.(text),
    });
    liveOps = ops;
    // Flow 295 (AC10-AC13): Schedules, mounted after Triggers (the fixed order), on
    // the same ledger watcher and run-now as the section above. No second poller.
    const schedules = mountSchedulesSidebar({
      otui,
      chrome,
      parent: sidebar,
      cwd: opts.session?.cwd ?? process.cwd(),
      get width() {
          return sbTextWidth();
        },
      ops,
      onKeypress: (handler) => onKeypress(r, (key) => handler(key)),
      notice: (text) => io.onSystem?.(text),
    });
    liveSchedules = schedules;
    // Flow 424 (AC10): the autonomous review's phase, rounds, tokens and last automatic answer, and
    // `/autoreview start | list | stop`. It reads the run directory's files; it never touches the turn.
    const autoReview = mountAutoReviewSidebar({
      otui,
      renderer: r,
      parent: sidebar,
      cwd: opts.session?.cwd ?? process.cwd(),
      get width() {
          return sbTextWidth();
        },
      notice: (text) => io.onSystem?.(text),
    });
    liveAutoReview = autoReview;
    // `/reviews`: the managed pull request reviews, mounted after Schedules with the open-findings
    // count; a click opens the same modal the slash command does.
    const reviewsPanel = mountReviewsPanel(otui, r, sidebar, {
      cwd: opts.session?.cwd ?? process.cwd(),
      get width() {
          return sbTextWidth();
        },
      onOpen: () => showReviews(),
    });
    liveReviewsPanel = reviewsPanel;
    // Flow 376 (AC12): `Remote: off | <topic> | offline`; a click opens the `/remote-control` modal.
    const remoteStatus = (): RemoteStatus => remoteBridge?.status() ?? { state: "off", events: [] };
    liveRemotePanel = mountRemotePanel(otui, r, sidebar, {
      get width() {
          return sbTextWidth();
        },
      getStatus: remoteStatus,
      getWaitingCards: () => operatorCards.waiting().length,
      onOpen: () => showRemoteControl(),
      onOpenPermissions: () => showPermissions(),
      getPosture: () => {
        const posture = remoteBridge?.active === true ? telegramPosture() : undefined;
        return posture === undefined ? undefined : postureSidebarText(posture);
      },
    });
    // Flow 377: `Telegram: off | pairing | connected | serve down`; a click opens `/channels`.
    liveChannelsPanel = mountChannelsPanel(otui, r, sidebar, {
      get width() {
          return sbTextWidth();
        },
      load: () => loadChannelsSnapshot(channelsClient),
      onOpen: () => showChannels(),
    });
    // Flow 369 (R4d): one row, only while a remote approval is pending; it polls the
    // approval store itself (that lives in the config dir, not the project).
    const approvals = mountApprovalsSidebar({
      otui,
      chrome,
      parent: sidebar,
      get width() {
          return sbTextWidth();
        },
      onKeypress: (handler) => onKeypress(r, (key) => handler(key)),
      notice: (text) => io.onSystem?.(text),
    });
    liveApprovals = approvals;
    // Flow 403 (AC19): `Intake: N ждут | следующий опрос ЧЧ:ММ | пауза | выкл`; a click opens `/intake`.
    const intake = mountIntakeSidebar({
      otui,
      chrome,
      parent: sidebar,
      get width() {
          return sbTextWidth();
        },
      root: opts.session?.cwd ?? process.cwd(),
      onKeypress: (handler) => onKeypress(r, (key) => handler(key)),
      notice: (text) => io.onSystem?.(text),
    });
    liveIntake = intake;
    // Flow 392 (AC8): one row, only once the recommendation journal holds a decision.
    const decisionsPanel = mountDecisionsSidebar({
      otui,
      chrome,
      parent: sidebar,
      get width() {
          return sbTextWidth();
        },
      cwd: opts.session?.cwd ?? process.cwd(),
      onKeypress: (handler) => onKeypress(r, (key) => handler(key)),
      // `/decisions reason <why>` and `/decisions change <option>` tell their outcome in the transcript
      notice: (text) => io.onSystem?.(`◇ ${text}\n`),
      lastDecisionId: lastAskUserDecisionId,
      session: askUserSessionId(),
      confirmationLines: operatorCardLines,
    });
    liveDecisions = decisionsPanel;
    // Flow 404 (AC9): when the Part 1 materials were last synced; a row only in a checkout that has the catalog.
    liveResearchSync = mountResearchSyncPanel(otui, r, sidebar, {
      root: opts.session?.cwd ?? process.cwd(),
      get width() {
          return sbTextWidth();
        },
    });
    // Flow 370 (AC6): one row, only while a write run awaits review.
    const externalDiff = mountExternalDiffSidebar({
      otui,
      chrome,
      parent: sidebar,
      get width() {
          return sbTextWidth();
        },
      cwd: opts.session?.cwd ?? process.cwd(),
      onKeypress: (handler) => onKeypress(r, (key) => handler(key)),
    });
    liveExternalDiff = externalDiff;
    const fleet = new WorkerFleet();
    const sessions = new SubagentSessionStore();
    const jobs = new BackgroundJobStore();
    liveJobs = jobs; // F-002: onDestroy reads this ref (TDZ-safe, see above)
    // Flow 273 (specification §7.2): the bus's own peer list, mapped down to
    // the sidebar's small shape (`onPeers` below repaints on every poll).
    let busFleetPeers: FleetPeer[] = [];
    const paintFleet = (): void => {
      const list = fleet.list();
      const text = formatFleetSidebarWithPeers(list, busFleetPeers, 12);
      const main = list.find((w) => w.id === MAIN_AGENT_ID);
      if (main?.status === "blocked") {
        sbWorkers.content = otui.t`${roleChunk(otui, "attention", text)}`;
      } else if (main?.status === "failed") {
        sbWorkers.content = otui.t`${roleChunk(otui, "error", text)}`;
      } else {
        sbWorkers.content = otui.t`${dimChunk(otui, text)}`;
      }
    };
    const paintSubagents = (hint?: { kind: string }): void => {
      if (hint?.kind === "log") {
        return;
      }
      pushBusyFooter();
      paintSubagentSidebar(otui, r, sbSubagents, sessions.list(), {
        get width() {
          return sbTextWidth();
        },
        onOpen: (id) => {
          // Flow 176 T18: one list, two inspectors. An external child's Work
          // tab is a vendor transcript and its Meta/Command tabs carry argv,
          // session handle and cost — none of which the native inspector can
          // render, because none of them exist on a `SubagentSession`.
          if (external.has(id)) {
            openExternalInspector(otui, chrome, { store: external.store, id, renderer: r });
            return;
          }
          openSubagentInspector(otui, chrome, { store: sessions, id, renderer: r });
        },
      });
    };
    const paintJobs = (hint?: BackgroundJobStoreHint): void => {
      // F-008: mirror `paintSubagents`'s guard above — a live job's stdout
      // fires an `output` hint on every chunk; repainting (destroying and
      // recreating every row) on each one is wasted work AND can destroy a
      // `TextRenderable` mid-click (a mouse-down landing on a renderable
      // torn down before its dispatch runs).
      if (hint?.kind === "output") {
        return;
      }
      pushBusyFooter();
      paintBackgroundJobSidebar(otui, r, sbJobs, jobs.list(), {
        get width() {
          return sbTextWidth();
        },
        onOpen: (id) => {
          // `deps.jobRegistry` is `let`-captured live (see `deps` reassignment
          // on `/model`/`/connect` below) — always defined for a real TUI
          // session (`shell.ts`'s `makeAgentDeps` always sets it); guarded
          // here only so a test/driver that omits it degrades to a no-op
          // instead of throwing.
          if (deps.jobRegistry === undefined) {
            return;
          }
          openJobInspector(otui, chrome, { store: jobs, id, registry: deps.jobRegistry, renderer: r });
        },
      });
    };
    fleet.subscribe(paintFleet);
    sessions.subscribe(paintSubagents);
    jobs.subscribe(paintJobs);
    // Flow 468 phase C (AC12, AC13, AC17): the seven cards. Each former section is read from the node
    // it painted (`SIDEBAR_SECTION_SOURCES`); the attention signals come from their own sources. A
    // 400 ms tick compares the snapshot and repaints the cards only when it changed, so a section
    // that repaints itself (a poll, a click, a store event) reaches its card without every panel
    // having to know the cards exist.
    const SIDEBAR_SECTION_SOURCES: Readonly<Record<string, string>> = {
      model: "sb-model-v",
      mode: "sb-mode-v",
      usage: "sb-usage-v",
      context: "sb-ctx-v",
      balance: "sb-balance",
      directory: "sb-cwd-v",
      branch: "sb-branch-v",
      pr: "sb-pr-v",
      workspace: "sb-workspace",
      status: "sb-status-v",
      plan: "sb-plan",
      subagents: "sb-subagents",
      jobs: "sb-jobs",
      catchup: "sb-review",
      findings: "sb-reviews",
      autoreview: "sb-autoreview",
      "external-diff": "sb-external-diff",
      governance: "sb-governance",
      triggers: "sb-triggers",
      schedules: "sb-schedules",
      intake: "sb-intake",
      decisions: "sb-decisions",
      "research-sync": "sb-research-sync",
      route: "sb-route",
      guard: "sb-guard",
      "edit-guard": "sb-edit-guard",
      rewind: "sb-rewind",
      "project-ctx": "sb-project-ctx",
      external: "sb-external",
      tools: "sb-tools-v",
      remote: "sb-remote",
      telegram: "sb-channels",
      approvals: "sb-approvals",
    };
    let updateAvailableVersion: string | undefined;
    void opts.versionCheck?.then(
      (result) => {
        if (result.status === "update-available") updateAvailableVersion = result.latestVersion;
      },
      () => {
        // An unavailable check shows no update; it is never an error in the sidebar.
      },
    );
    const sidebarSnapshot = (): SidebarSnapshot => {
      const sections: Record<string, string> = {};
      for (const [section, sourceId] of Object.entries(SIDEBAR_SECTION_SOURCES)) {
        const text = collectRenderableText(sidebarLegacy.findDescendantById(sourceId));
        if (text !== "") sections[section] = text;
      }
      const hold = leaseView()?.banner();
      const work = workSidebarSnapshot(sessions.list(), jobs.list());
      delete sections.subagents;
      delete sections.jobs;
      return {
        sections: { ...sections, ...work.sections },
        items: work.items,
        approvalsPending: liveApprovals?.pending() ?? 0,
        ...(hold !== undefined ? { hold } : {}),
        ...(updateAvailableVersion !== undefined ? { updateAvailable: updateAvailableVersion } : {}),
        reviewsNotReady: liveReviewsPanel?.notReadyCount() ?? 0,
      };
    };
    let cardSnapshot: SidebarSnapshot = sidebarSnapshot();
    let cardSnapshotKey = JSON.stringify(cardSnapshot);
    const sidebarCards = mountSidebarCards(otui, r, chrome.sidebarTop, {
      geometry: sidebarGeometry,
      snapshot: () => cardSnapshot,
      onOpenCard: (cardId) => {
        // A fresh read, not the last tick's: the modal shows the value as of the click.
        openSidebarCard(otui, chrome, cardId, {
          snapshot: sidebarSnapshot, runCommand: (command) => runLine(command),
          subscribe: (refresh) => {
            const offAgents = sessions.subscribe(refresh);
            const offJobs = jobs.subscribe(refresh);
            return () => { offAgents(); offJobs(); };
          },
          renderItem: (section, item, body) => renderWorkInspector(otui, chrome, body, section, item.id, {
            agents: sessions, jobs,
            registry: { kill: (id) => deps.jobRegistry !== undefined
              ? deps.jobRegistry.kill(id)
              : Promise.resolve({ ok: false, error: "Job registry is unavailable." }) },
          }),
        });
      },
    });
    const tickSidebarCards = (): void => {
      const next = sidebarSnapshot();
      const key = JSON.stringify(next);
      if (key === cardSnapshotKey) return;
      cardSnapshot = next;
      cardSnapshotKey = key;
      sidebarCards.refresh();
    };
    const sidebarCardsTimer = setInterval(tickSidebarCards, 400);
    (sidebarCardsTimer as { unref?: () => void }).unref?.();
    offSidebarGeometry = () => {
      clearInterval(sidebarCardsTimer);
      sidebarCards.destroy();
    };
    // MAE spawn_subagent → inspectable session list only (never dual-write to fleet).
    setSubagentFleetListener((ev) => {
      sessions.apply(ev);
      // Flow 419 (AC5): the first subagent to start and the last to finish are a wave boundary for the topic.
      remoteBridge?.subagentEvent(ev);
    });
    // Flow 173 (AC8): shell_exec(background:true)'s JobRegistry → sidebar/inspector.
    setBackgroundJobListener((ev) => {
      jobs.apply(ev);
    });
    // --- Flow 176 T18: the external-agent operator loop --------------------
    // `attachExternalOperator` registers the module-level bridge listener AND
    // the spawn approver. The approver is the load-bearing half:
    // `externalAgents.spawnDecision` defaults to "ask" and the factory fails
    // closed with no approver, so without this line a correctly-configured
    // machine denies every model-initiated external spawn. It reuses
    // `showComposerChoice` — the SAME dock prompt `risk: "delegate"` tools go
    // through below — rather than inventing a second approval surface.
    const external: ExternalOperator = (() => {
      const attached = attachExternalOperator({
        cwd: opts.session?.cwd ?? process.cwd(),
        onRunSpend: (run) => recordSpend({ ...externalRunCall(run), sessionId: liveSession.summary.id, projectRoot: sessionCwd, surface: "child", parentSurface: "shell" }),
        // A message that waited in a run's queue and then turned out to be
        // undeliverable has no caller to return its reason to, so it is surfaced
        // here instead of dropped (§7.5: an operator who thinks a message landed
        // stops watching for the reply).
        onDelivery: (runId, result) => {
          io.onSystem?.(
            result.ok
              ? `◇ ${runId}: ${result.note}\n`
              : `◇ ${runId}: message not delivered — ${result.reason}\n`,
          );
        },
        ask: async (request) => {
          chrome.hideMenu(); // release menuNav before the dock takes over
          setMainAgent("blocked", "approval", {
            kind: "permission",
            text: `${request.agentId}: ${request.task}`,
          });
          const preview = request.task.length > 80 ? `${request.task.slice(0, 77)}…` : request.task;
          const id = await chrome.withOverlay(() =>
            showComposerChoice(otui, r, chrome.dock, {
              registerMenuDecision: menuDecision("permission", `${request.agentId} (sandbox: ${request.sandbox ?? "read-only"})\n${request.task}`),
              title: `Run the external agent ${request.agentId}?`,
              subtitle: preview,
              cancelId: "deny",
              onOpen: () => chrome.blurComposer(),
              signal: foregroundOperation.signal,
              options: [
                {
                  id: "allow",
                  label: `Allow ${request.agentId}`,
                  description: `Spends your ${request.agentId} subscription · sandbox ${request.sandbox ?? "read-only"}`,
                },
                { id: "deny", label: "Deny", description: "Do not start the external agent" },
              ],
            }),
          );
          input.focus();
          setMainAgent("running", id === "allow" ? "external" : "denied");
          return id === "allow"
            ? { ok: true }
            : { ok: false, reason: `you declined the external spawn of ${request.agentId}` };
        },
      });
      detachExternal = attached.detach;
      return attached.operator;
    })();
    // Deliberately NOT subscribed to for repaints. The sidebar rows come from
    // `sessions` (external children emit the same fleet upserts), and an
    // external run fires a store hint per transcript LINE — repainting on each
    // one destroys and recreates every row, which F-008 above records as able to
    // tear down a `TextRenderable` mid-click. The live transcript belongs in the
    // inspector, which subscribes to this store itself.
    /**
     * `/delegate <agent> <task>` (specification §8.2, prd R25).
     *
     * Parsing and every refusal sentence live in `agent-commands.ts` next to the
     * registry entry; this is only the dispatch. Fire-and-forget on purpose — an
     * external run has its own sidebar row and inspector, and awaiting it here
     * would block the composer for the length of a vendor run.
     */
    // Flow 387: a slash command that finishes later than its handler returns (an async report)
    // registers that work here. A long delegated run does not: it runs alongside the shell, and
    // the commands from the topic go one at a time. A command run for the Telegram topic waits for it, so
    // the topic gets the result and not only the first progress line. Failures are kept, not thrown:
    // they decide whether the command counts as failed.
    const commandWork = new Set<Promise<unknown>>();
    const commandWorkFailures: string[] = [];
    const trackCommandWork = (work: () => Promise<unknown>): void => {
      const settled: Promise<unknown> = work()
        .catch((error: unknown) => {
          commandWorkFailures.push(error instanceof Error ? error.message : String(error));
        })
        .finally(() => {
          commandWork.delete(settled);
        });
      commandWork.add(settled);
    };
    const runDelegate = (line: string): void => {
      const parsed = parseDelegateCommand(line.trim().replace(/^\/\S+\s*/, ""));
      if (!parsed.ok) {
        io.onSystem?.(`◇ ${parsed.reason}\n`);
        return;
      }
      io.onSystem?.(`◇ delegating to ${parsed.agentId}…\n`);
      // Tracked, so a /delegate sent from the Telegram topic is answered with how the agent ended
      // (and its reaction follows) instead of stopping at the "delegating" line. The shell itself
      // still does not wait: tracking only registers the run. A refused or failed run throws after
      // its line is printed, which is how the topic's command counts as failed.
      trackCommandWork(async () => {
        const outcome = await external.delegate({ agentId: parsed.agentId, task: parsed.task });
        const report = delegateReport(parsed.agentId, outcome);
        io.onSystem?.(report.text);
        if (report.failed) {
          throw new Error(`/delegate ${parsed.agentId} did not succeed`);
        }
      });
    };

    const showActivityDecision: NonNullable<ComposerChoiceRequest["registerMenuDecision"]> = (request, _answer, focus) =>
      sidebarCards.showDecision(request.body ?? [request.title, request.subtitle].filter(Boolean).join(" · "), focus);

    // A queued ask or approval gets a unique menu item when it actually owns the dock.
    function menuDecision(kind: "question" | "permission", context?: string, privateDetails = false, dialog?: DecisionDialog): NonNullable<ComposerChoiceRequest["registerMenuDecision"]> {
      return (request, answer, focus) => {
        const closeActivity = showActivityDecision(request, answer, focus);
        const session = liveSession;
        if (destroyed || !session || !sessionLease.canPersist()) return closeActivity;
        const options = request.options.filter(option => kind === "question" ||
          !["always-exact", "always-prefix", "trust-mcp"].includes(option.id));
        const detail = [...new Set([request.title, request.body, request.subtitle, context].filter(Boolean))].join("\n");
        const closeMenu = publishMenuDecision({
          source: "shell", sessionId: session.summary.id, project: sessionCwd, title: session.summary.title,
          kind, detail, host: menuDecisionHost(), options, allowFreeform: kind === "question" && !!request.ownAnswer,
        }, { privateDetails, ...(dialog && { dialog }), onAnswer: value => !destroyed && liveSession.summary.id === session.summary.id && sessionLease.canPersist() && answer(value) });
        const close = (): void => { closeActivity(); closeMenu(); };
        closeMenuDecision = close;
        return () => {
          if (closeMenuDecision === close) closeMenuDecision = undefined;
          close();
        };
      };
    }

    // Flow 273 (specification §5.1): the bus join's `status()` callback reads
    // these on every heartbeat/poll rather than re-deriving them — the SAME
    // status/detail the Activity panel and herdr already track, so the bus
    // presence record can never say something different from what the
    // operator's own sidebar shows.
    let lastMainAgentStatus: FleetWorkerStatus = "queued";
    let lastMainAgentDetail: string | undefined;

    /** Update the pinned main-agent slot (Activity panel). */
    const setMainAgent = (
      status: FleetWorkerStatus,
      detail?: string,
      attention?: HerdrCoreAttention,
    ): void => {
      debugEvent("main-agent", { status, detail });
      lastMainAgentStatus = status;
      lastMainAgentDetail = detail;
      fleet.upsert({
        id: MAIN_AGENT_ID,
        label: "main",
        status,
        ...(detail !== undefined ? { detail } : {}),
        model: `${currentSel.provider}/${currentSel.model}`,
      });
      herdr.report(herdrStateFor(status));
      hostStatus.status(status, attention);
    };
    // Idle main agent visible from launch.
    setMainAgent("queued", "ready");

    const io = createTuiAgentIo(otui, r, transcript);
    reviewAgentsIo = io;
    const ctrlCPolicy = createCtrlCPolicy({ now: Date.now });
    ctrlCPress = () => {
      // A turn already told to stop but not yet unwound counts as idle, so a wedged one cannot trap the user.
      const action = ctrlCPolicy.press(foregroundOperation.isActive && !foregroundOperation.signal.aborted);
      if (action === "cancel-turn") {
        // Flow 487: dump first; cancelling unwinds the calls the snapshot describes.
        const diagNote = maybeDumpOnInterrupt();
        foregroundOperation.cancel("interrupted by Ctrl+C");
        if (diagNote !== undefined) io.onSystem?.(diagNote);
        io.onSystem?.("◇ main turn interrupted (Ctrl+C).\n");
      } else if (action === "arm-exit") {
        chrome.showToast(CTRL_C_EXIT_HINT);
      } else {
        r.destroy();
      }
    };
    // review r1 F10: now that `io` exists, the drop notifier can actually print.
    busDropNotifier = createBusDropNotifier((droppedTotal) => io.onSystem?.(busInboxFullNotice(droppedTotal)));
    // Cumulative token usage → the header counter + sidebar. Prefer the provider's
    // EXACT `usage`; fall back to an estimate (see the turn `finally` below) for
    // providers that report nothing (e.g. local Ollama models). `attachUsageIo`
    // WRAPS the base hook rather than replacing it, so the per-turn transcript
    // line survives alongside the cumulative counter (gap G-1 — the two answer
    // different questions).
    let hasExactUsage = false;
    const baseWrite = io.write.bind(io);
    const baseOnSystem = io.onSystem?.bind(io);
    // `setBusyPhase` / `setMainAgent` are both defined above, so the hooks below
    // close over live bindings rather than placeholders that get rewired later.

    // --- collapsible transcript blocks (flow 109) --------------------------
    // Reasoning, tool calls and tool results become addressable blocks that
    // RETAIN their full text (bounded — D-4) instead of discarding it, so they
    // can be expanded in place, navigated with the keyboard and copied.
    const blocks = createBlockRegistry({
      onEvict: (dropped) => {
        if (dropped.length === 1) {
          const kind = dropped[0]?.kind ?? "block";
          chrome.showToast(`Dropped oldest ${kind} output`);
          return;
        }
        chrome.showToast(`Dropped ${dropped.length} oldest outputs`);
      },
    });
    const blockMount = createBlockMount(otui, r, transcript, blocks);
    // The whole modal navigation mode (focus guard, key dispatch, sticky-scroll
    // suspension) lives in `transcript-blocks.ts` so it is reachable from a
    // headless test; the closure keeps only wiring (risk R5). Everything the
    // controller needs from the chrome — the menu/overlay guard, the composer,
    // the status repaint — is already mounted above.
    const nav = createBlockNavController({
      registry: blocks,
      view: (id) => blockMount.view(id),
      scroll: chrome.scroll,
      isBlocked: () => chrome.menuActive() || chrome.overlayActive(),
      focusComposer: () => input.focus(),
      blurComposer: () => chrome.blurComposer(),
      copyText: (text) => r.copyToClipboardOSC52(text),
      toast: (message) => chrome.showToast(message),
      onChange: () => chrome.repaintStatus(),
    });
    // Block-nav mode owns the footer hint even mid-turn: the chrome's 120ms
    // spinner interval would otherwise repaint over it.
    chrome.setFooterOverride(() => (nav.active() ? otui.t`${roleChunk(otui, "attention", FOOTER_NAV)}` : undefined));
    const focusComposer = (): void => nav.restoreComposerFocus();
    const newestBlock = (kind?: string): BlockState | undefined => nav.newest(kind);
    const toggleNewestBlock = (kind?: string): BlockState | undefined => nav.toggleNewest(kind);
    const copyBlock = (id: string): boolean => nav.copy(id);
    /**
     * `/copy` and `y` target the newest registered block (thought/tool/output).
     * A fenced code block embedded in the reply text has no registry entry of
     * its own, so with no block to copy this falls back to the last one shown —
     * the same block the segment header's `y copy` hint (`transcript-blocks.ts`)
     * is advertising.
     */
    const copyNewestOrLastCode = (): boolean => {
      const target = newestBlock();
      if (target !== undefined) {
        return copyBlock(target.id);
      }
      const code = io.lastCodeSegment();
      if (code === undefined) {
        return false;
      }
      try {
        r.copyToClipboardOSC52(code.body);
        chrome.showToast("Copied to clipboard");
        return true;
      } catch {
        return false; // clipboard access not permitted — ignore
      }
    };

    /** Register + render a new collapsed block at the end of the transcript. */
    const addBlock: BlockSink = (input, options = {}) => {
      const id = blockMount.add(input, options);
      nav.paint(id);
      return id;
    };

    io.write = (s: string) => {
      if (s.length > 0) {
        setBusyPhase("streaming reply");
        setMainAgent("running", "streaming");
      }
      baseWrite(s);
    };
    const usage = attachUsageIo(io, {
      setHeaderMeta: (text) => chrome.setHeaderMeta(text),
      setContextTotal: (total) => {
        contextTotal = total;
        pushBusyFooter();
        sbContext.content = otui.t`${dimChunk(otui, `${total.toLocaleString()} tokens`)}`;
      },
      onExactUsage: () => {
        hasExactUsage = true;
      },
      setUsage: (input, output) => {
        sbUsageV.content = otui.t`${dimChunk(otui, `↑${fmtTokens(input)} ↓${fmtTokens(output)}`)}`;
      },
    });
    let lastUsage: NormalizedUsage | undefined;
    const recordedUsage = io.onUsage?.bind(io);
    // The spend ledger (ADR-0006 S1): one line per model call, whoever in this shell made it.
    const recordCallSpend: ModelCallListener = (call) => recordSpend({ ...call, sessionId: liveSession.summary.id, projectRoot: sessionCwd, surface: "shell" });
    io.onModelCall = recordCallSpend;
    io.onUsage = (usage) => {
      lastUsage = usage;
      recordedUsage?.(usage);
    };
    // Flow 483: the ONE hook that feeds the per-turn usage accounting (see `turn-usage.ts`).
    const turnUsageSlot = installTurnUsageSink(io);
    // Reasoning / tool call / tool result all render as collapsed BLOCKS whose
    // full text is retained (AC1). The event → block mapping itself lives in the
    // exported `attachBlockIo` (headlessly testable); the closure contributes
    // only the busy-phase / fleet chrome that needs these locals.
    const blockIo = attachBlockIo(
      io,
      addBlock,
      {
        // flow 268 T17 (AC16): fires on the round's FIRST reasoning delta —
        // the busy phase used to flip to "thinking" only once the whole
        // reasoning span had already ended (via the old `onReasoning`), so
        // the spinner/footer sat on a stale "waiting for model" phase for
        // the entire duration of a long reasoning round.
        onReasoningStart: () => {
          setBusyPhase("thinking");
          setMainAgent("running", "thinking");
        },
        // Reuses the EXISTING busy line (`startBusy`/`setBusyPhase` — see
        // `shell-chrome.ts`), which already ticks elapsed seconds via its own
        // timer and already renders in-transcript, rather than a second
        // renderable/timer pair. That line is a single row shared with the
        // footer, so the last-1-to-3-lines preview is joined onto ONE row
        // (" / "-separated) instead of wrapping across several — the
        // elapsed-seconds ticking and the "thinking…" phase are the part that
        // must reuse the existing line; the exact line layout is not.
        onReasoningPreview: (lines) => {
          if (lines === undefined || lines.length === 0) {
            setBusyPhase("thinking");
            return;
          }
          const joined = lines.join(" / ");
          const short = joined.length > 72 ? `${joined.slice(0, 69)}…` : joined;
          setBusyPhase(`thinking… ${short}`);
        },
        onToolCall: (name, toolInput) => {
          const args = summarizeToolArgs(toolInput);
          const short = args.length > 40 ? `${args.slice(0, 37)}…` : args;
          setBusyPhase(short.length > 0 ? `running ${name}(${short})` : `running ${name}`);
          // Keep tool names intact for humanFleetPhase ("tool: shell_exec").
          setMainAgent("running", name.length > 20 ? `${name.slice(0, 18)}…` : name);
        },
        onToolResult: (name, result) => {
          setBusyPhase(result.isError ? `tool error · waiting for model` : `waiting for model`);
          // Stay "running" between tools (multi-step turn); only terminal on turn end.
          setMainAgent("running", result.isError ? `err:${name.slice(0, 14)}` : "waiting");
        },
      },
      () => thinkDisplayMode,
    );
    io.onSystem = (text) => {
      if (text.includes("[recovering]")) {
        setBusyPhase(text.trim());
        setMainAgent("running", "recovering");
      }
      // Surface budget/stop/errors on the main agent slot.
      if (/\[error\]|\[budget\]|\[stopped\]/i.test(text)) {
        setMainAgent("failed", text.includes("[budget]") ? "budget" : "error");
      }
      baseOnSystem?.(text);
    };

    // --- flow 329: turn guard ------------------------------------------------
    // Opt-in (AC5, default off): `--guard` (session-only) or the persisted
    // `ShellConfig.turnGuard.enabled` (from a prior `/guard on`). `guardEnabled`
    // is a plain mutable binding — read fresh at each turn's settle below, so
    // a live `/guard on|off` takes effect starting with the very next turn.
    let guardEnabled = opts.initialGuardEnabled ?? loadShellConfig().turnGuard?.enabled === true;
    /** This session's guard history, newest first when read by the `/guard` modal — capped so a long session cannot grow it unbounded. */
    const GUARD_HISTORY_CAP = 20;
    const guardHistory: TurnGuardResult[] = [];
    /**
     * Item 3 (PR #720 review): TURN order, not completion order. The guard
     * for a turn that needed a real Jev round trip can resolve AFTER the
     * guard for a later, trivial/deterministic turn that resolved almost
     * instantly (both are fired `void`, unawaited, from their own turn's
     * settle) — a plain `unshift` would then put the earlier turn's result
     * above the later one's. `result.at` (`runTurnGuard`'s own timestamp,
     * recorded at the START of that call, before any Jev round trip) is
     * monotonic with turn order even when completions race, so insert at the
     * position that keeps `guardHistory` sorted newest-`at`-first instead.
     */
    const recordGuardResult = (result: TurnGuardResult): void => {
      const next = insertTurnGuardResult(guardHistory, result, GUARD_HISTORY_CAP);
      guardHistory.splice(0, guardHistory.length, ...next);
    };
    // Collects tool calls/results + the final assistant text for the CURRENT
    // turn only. Wrapped ONCE here (permanent, same "wrap the base hook"
    // pattern `io.write`/`io.onUsage`/`io.onSystem` already use above) rather
    // than per-turn — a per-turn re-wrap would stack a new closure on every
    // turn for the life of the session.
    const guardCollector = createTurnGuardCollector();
    const baseOnToolCallForGuard = io.onToolCall?.bind(io);
    io.onToolCall = (name, toolInput) => {
      guardCollector.onToolCall(name, toolInput);
      baseOnToolCallForGuard?.(name, toolInput);
    };
    const baseOnToolResultForGuard = io.onToolResult?.bind(io);
    io.onToolResult = (name, toolResult) => {
      guardCollector.onToolResult(name, toolResult);
      baseOnToolResultForGuard?.(name, toolResult);
    };
    // Flow 397: the calls between the main queue, the session switches, the turn stream and the
    // bridge live in `remote-queue-wiring.ts`, where a test drives them. Every closure below runs
    // late (a keypress, a settled turn), so the names it reaches exist by then.
    // Flow 441 (AC1): the queue, the remote wiring and the drain sites are one `createTurnLoop`.
    const turnLoop = createTurnLoop({
      forced: forceHandoff,
      remote: {
        getBridge: () => remoteBridge,
        summarize: summarizeSubmittedLine,
        composer: {
          setText: (text) => {
            input.value = text;
          },
          focus: () => input.focus(),
        },
      },
      paint: () => paintMainQueue(),
      say: (text) => io.onSystem?.(text),
      runLine: (line, origin, source) => runLine(line, origin, source, false, line, true),
      turnWorkInFlight: () => foregroundOperation.isDisposed || chrome.isBusy() || foregroundOperation.isActive || forceHandoff.isAwaitingSettlement,
      onSettle: () => busWakeController?.onSettle(),
      onDetachedFailure: (error) => {
        const reason = error instanceof Error ? error.message : String(error);
        io.onSystem?.(`◇ a slash command failed: ${terminalSafe(reason).text}\n`);
      },
    });
    const remoteQueue = turnLoop.remote;
    const baseOnAssistantTextForGuard = io.onAssistantText?.bind(io);
    io.onAssistantText = (text) => {
      guardCollector.onAssistantText(text);
      // Flow 376: the text a human would read; the bridge keeps the last one of a
      // Telegram-originated turn as the reply. Tool calls and reasoning never reach here.
      remoteQueue.assistantText(text);
      baseOnAssistantTextForGuard?.(text);
    };
    // Flow 376: text followed by a tool call is narration, not the answer; the bridge drops it.
    io.onToolCall = remoteQueue.wrapOnToolCall(io.onToolCall?.bind(io));
    /** AC5: sidebar state — zero rows while off, "on · N checked[, M flagged]" while on. */
    const refreshGuardSidebar = (): void => {
      clearTranscriptChildren(sbGuard);
      if (!guardEnabled) return;
      sbGuard.add(new otui.TextRenderable(r, { id: "sb-guard-k", content: otui.t`${dimChunk(otui, "Guard")}`, marginTop: 1 }));
      const flaggedCount = guardHistory.filter((g) => g.verdict.flagged).length;
      sbGuard.add(
        new otui.TextRenderable(r, {
          id: "sb-guard-v",
          content: otui.t`${dimChunk(otui, `on · ${guardHistory.length} checked${flaggedCount > 0 ? `, ${flaggedCount} flagged` : ""}`)}`,
          onMouseDown: () => {
            showTurnGuard();
          },
        }),
      );
    };
    refreshGuardSidebar();
    /** `/guard on|off` (AC5): live toggle + persistence. */
    const setGuardEnabled = (next: boolean): void => {
      guardEnabled = next;
      // Item 5 (PR #720 review): `saveShellConfig` merges its `patch` at the
      // TOP level only (`{ ...loadShellConfig(dir), ...patch }`) — a nested
      // object under a key is REPLACED whole, not merged. `turnGuard` carries
      // only `enabled` today, so this is safe as written; if `turnGuard`
      // ever grows a second field (e.g. a persisted threshold override), this
      // call must read the existing `turnGuard` first and spread it in, the
      // same way `saveProviderBaseUrl`/`saveProviderModelParams`
      // (`src/lib/shell-config.ts`) already merge their own nested objects —
      // otherwise turning the guard on/off would silently drop that field.
      saveShellConfig({ turnGuard: { enabled: next } });
      refreshGuardSidebar();
      io.onSystem?.(`Guard: ${next ? "on" : "off"}\n`);
    };

    // --- flow 338: routing classifier ----------------------------------------
    // Opt-in (default off, mirrors the guard above exactly): `/route on|off`
    // toggles + persists `ShellConfig.routingClassifier.enabled`. When on, a
    // Jev credential (if one resolves) is tried first, else the session's own
    // model classifies, else the turn runs unrouted — PRD §9.4's fail-closed
    // chain, `classify-turn.ts`.
    let routingEnabled = loadShellConfig().routingClassifier?.enabled === true;
    let routingRoutedCount = 0;
    let routingLastCategory: RoutingCategory | undefined;
    // Flow 411: a manual model pick changes the baseline, not routing enablement.
    const refreshRoutingSidebar = (): void => {
      clearTranscriptChildren(sbRoute);
      if (!routingEnabled) return;
      sbRoute.add(new otui.TextRenderable(r, { id: "sb-route-k", content: otui.t`${dimChunk(otui, "Route")}`, marginTop: 1 }));
      sbRoute.add(
        new otui.TextRenderable(r, {
          id: "sb-route-v",
          content: otui.t`${dimChunk(otui, renderRoutingSidebarValue(routingEnabled, routingRoutedCount, routingLastCategory))}`,
        }),
      );
    };
    refreshRoutingSidebar();
    /**
     * `/route on|off`: live toggle + persistence (same shape as
     * `setGuardEnabled`) — but NOT byte-identical to it: `saveShellConfig`
     * merges its `patch` at the TOP level only (`{ ...loadShellConfig(dir),
     * ...patch }`, `shell-config.ts`) — a nested object under a key is
     * REPLACED whole, not merged. `setGuardEnabled`'s own
     * `saveShellConfig({ turnGuard: { enabled: next } })` gets away with that
     * because `ShellConfig.turnGuard` carries only `enabled`. `routingClassifier`
     * is NOT that case: its type already declares a second field —
     * `classifier?: "jev"` (PRD §9.2's future opt-in-to-Jev-specifically
     * knob) — so a bare `{ enabled: next }` write here would silently drop
     * it the moment anything starts setting it. Read-and-spread the existing
     * value first, the same way `saveProviderBaseUrl`/`saveProviderModelParams`
     * (`src/lib/shell-config.ts`) already merge their own nested objects.
     */
    const setRoutingEnabled = (next: boolean): void => {
      routingEnabled = next;
      // Applied to the value on disk at write time (`updateShellConfig`), not
      // to one read here: a `routingClassifier` snapshot taken a moment earlier
      // put `enabled` back after another process had flipped it.
      updateShellConfig((current) => ({ ...current, routingClassifier: { ...(current.routingClassifier ?? {}), enabled: next } }));
      refreshRoutingSidebar();
      io.onSystem?.(`Route: ${next ? "on" : "off"}\n`);
    };

    // --- flow 343: Jev EDIT GUARD --------------------------------------------
    // Opt-in, default off — but unlike the guard/route rows above, its on/off
    // and threshold live in the PROJECT's own `.metaproject/tasks.config.json`
    // (`review.jev.edit_guard`), the same file the CLI hook installed by
    // `keryx review jev-edit-guard install` reads. The sidebar's first paint
    // therefore happens after an async read rather than synchronously here.
    const editGuardProjectDir = (): string => opts.session?.cwd ?? process.cwd();
    let editGuardStatus: EditGuardStatusSnapshot = {
      enabled: false,
      threshold: 0.5,
      maxCalls: 24,
      today: { calls: 0, flagged: 0, costUsd: 0 },
      recentFlags: [],
    };
    const loadEditGuardStatus = (): Promise<EditGuardStatusSnapshot> => loadSharedEditGuardStatus(editGuardProjectDir());
    const refreshEditGuardSidebar = (): void => {
      clearTranscriptChildren(sbEditGuard);
      const value = renderEditGuardSidebarValue(editGuardStatus);
      if (value === undefined) return;
      sbEditGuard.add(new otui.TextRenderable(r, { id: "sb-edit-guard-k", content: otui.t`${dimChunk(otui, "EditGuard")}`, marginTop: 1 }));
      sbEditGuard.add(
        new otui.TextRenderable(r, {
          id: "sb-edit-guard-v",
          content: otui.t`${dimChunk(otui, value)}`,
          onMouseDown: () => {
            showEditGuard();
          },
        }),
      );
    };
    // A missing/unparsable config or log reads as "off" (the constructed
    // default above) — never a startup crash.
    void loadEditGuardStatus()
      .then((status) => {
        editGuardStatus = status;
        refreshEditGuardSidebar();
      })
      .catch(() => {});
    const toggleEditGuardEnabled = async (): Promise<void> => {
      await writeJevEditGuardEnabled(editGuardProjectDir(), !editGuardStatus.enabled);
    };
    /** `/editguard` alone opens the modal (fetching a fresh snapshot first); `/editguard on|off` toggles directly, mirroring `/guard`/`/route`. */
    const showEditGuard = (): void => {
      void loadEditGuardStatus()
        .then((initialStatus) => {
          editGuardStatus = initialStatus;
          refreshEditGuardSidebar();
          openEditGuard(otui, chrome, {
            initialStatus,
            loadStatus: async () => {
              const next = await loadEditGuardStatus();
              editGuardStatus = next;
              refreshEditGuardSidebar();
              return next;
            },
            toggle: toggleEditGuardEnabled,
            onKeypress: (handler) => onKeypress(r, handler),
            renderer: r,
            inputBlocked: () => chrome.keyboardOwnedElsewhere(),
            onError: (message) => io.onSystem?.(`editguard: ${message}\n`),
          });
        })
        .catch((error: unknown) => {
          io.onSystem?.(`editguard: ${error instanceof Error ? error.message : String(error)}\n`);
        });
    };
    const setEditGuardEnabled = (next: boolean): Promise<void> =>
      writeJevEditGuardEnabled(editGuardProjectDir(), next)
        .then(() => loadEditGuardStatus())
        .then((status) => {
          editGuardStatus = status;
          refreshEditGuardSidebar();
          io.onSystem?.(`EditGuard: ${status.enabled ? "on" : "off"}\n`);
        })
        .catch((error: unknown) => {
          io.onSystem?.(`editguard: ${error instanceof Error ? error.message : String(error)}\n`);
        });

    // --- flow 461: project rules and implementation context --------------------
    // Settings, rule count and the last recorded resolve live in PROJECT files;
    // `loadProjectContextStatus` never throws, so the first paint is async but safe.
    const projectContextDir = (): string => opts.session?.cwd ?? process.cwd();
    // Flow 462: the feed also polls, so a resolve recorded by a worker moves the `refs`
    // counters and an open tab without reopening anything.
    const projectContextFeed = createProjectContextFeed({
      load: () => loadProjectContextStatus(projectContextDir()),
      onError: (message) => io.onSystem?.(`projectctx: ${message}\n`),
    });
    const refreshProjectContextSidebar = (): void => {
      clearTranscriptChildren(sbProjectCtx);
      const current = projectContextFeed.current();
      const value = current === undefined ? undefined : renderProjectContextSidebarValue(current);
      if (value === undefined) return;
      sbProjectCtx.add(new otui.TextRenderable(r, { id: "sb-project-ctx-k", content: otui.t`${dimChunk(otui, "ProjectCtx")}`, marginTop: 1 }));
      sbProjectCtx.add(
        new otui.TextRenderable(r, {
          id: "sb-project-ctx-v",
          content: otui.t`${dimChunk(otui, value)}`,
          onMouseDown: () => {
            showProjectContext();
          },
        }),
      );
    };
    projectContextFeed.subscribe(refreshProjectContextSidebar);
    stopProjectContextFeed = () => projectContextFeed.stop();
    const reloadProjectContext = (): Promise<ProjectContextStatus> => projectContextFeed.reload();
    void reloadProjectContext().catch(() => {});
    const showProjectContext = (tab?: "references"): void => {
      void reloadProjectContext()
        .then((initial) => {
          openProjectContext(otui, chrome, {
            initial,
            ...(tab !== undefined ? { initialTab: tab } : {}),
            loadStatus: reloadProjectContext,
            subscribe: projectContextFeed.subscribe,
            setEnforcement: (mode) => writeProjectContextEnforcement(projectContextDir(), mode),
            onKeypress: (handler) => onKeypress(r, handler),
            inputBlocked: () => chrome.keyboardOwnedElsewhere(),
            onError: (message) => io.onSystem?.(`${message.startsWith("projectctx:") ? message : `projectctx: ${message}`}\n`),
          });
        })
        .catch((error: unknown) => {
          io.onSystem?.(`projectctx: ${error instanceof Error ? error.message : String(error)}\n`);
        });
    };
    const setProjectContextEnforcement = (mode: "warn" | "block"): Promise<void> =>
      loadProjectContextStatus(projectContextDir())
        .then(async (current) => {
          if (current.configError !== undefined) {
            io.onSystem?.(`${PROJECT_CONTEXT_CONFIG_REFUSAL}\n`);
            return;
          }
          await writeProjectContextEnforcement(projectContextDir(), mode);
          await reloadProjectContext();
          io.onSystem?.(`ProjectCtx: ${mode}\n`);
        })
        .catch((error: unknown) => {
          io.onSystem?.(`projectctx: ${error instanceof Error ? error.message : String(error)}\n`);
        });

    // --- flow 346: the EXTERNAL switch ---------------------------------------
    // Per-user default (`ShellConfig.external`), overridable per PROJECT
    // (`.metaproject/tasks.config.json`'s `external` key, which always wins —
    // `resolveExternalSetting`, `../lib/external-switch.ts`). `/external`
    // alone prints the full status block (state/source/credential/block
    // list — no modal, see the flow's own AC8 scope note); `/external on|off`
    // toggles + persists the PER-USER layer only, mirroring `/guard`/`/route`.
    const externalProjectDir = (): string => opts.session?.cwd ?? process.cwd();
    let externalStatus: ResolvedExternalSetting = { value: "on", source: "default" };
    const loadExternalStatus = (): Promise<ResolvedExternalSetting> => resolveExternalSetting({ cwd: externalProjectDir() });
    const refreshExternalSidebar = (): void => {
      clearTranscriptChildren(sbExternal);
      // Zero rows in the default "on" state — same idiom `sbGuard`/`sbRoute`
      // use for THEIR default state (off), and for the same reason: a fixed-
      // height terminal (`shell-pty-launch.smoke.test.ts`'s 80x24 pty) has no
      // spare vertical budget for a permanent row nobody turned on. "off" is
      // the notable, security-relevant state — that is the one shown.
      if (externalStatus.value === "on") return;
      sbExternal.add(new otui.TextRenderable(r, { id: "sb-external-k", content: otui.t`${dimChunk(otui, "External")}`, marginTop: 1 }));
      sbExternal.add(
        new otui.TextRenderable(r, {
          id: "sb-external-v",
          content: otui.t`${dimChunk(otui, renderExternalSidebarValue(externalStatus))}`,
          onMouseDown: () => {
            showExternalStatus();
          },
        }),
      );
    };
    refreshExternalSidebar();
    // A missing/unparsable project config or read failure reads as the
    // built-in default ("on") — never a startup crash, same posture as
    // `loadEditGuardStatus` above.
    void loadExternalStatus()
      .then((status) => {
        externalStatus = status;
        refreshExternalSidebar();
      })
      .catch(() => {});
    /** `/external on|off`: live toggle + persistence of the PER-USER layer only — a project's own override (if any) still wins on the next resolve, exactly as `resolveExternalSetting`'s precedence documents. */
    const setExternalEnabled = (next: "on" | "off"): Promise<void> => {
      writeUserExternalSetting(next);
      return loadExternalStatus()
        .then((status) => {
          externalStatus = status;
          refreshExternalSidebar();
          io.onSystem?.(`External: ${status.value}${status.source === "project" ? " (this project overrides the per-user setting)" : ""}\n`);
        })
        .catch(() => {});
    };
    /** Bare `/external`: the full status block, freshly read. */
    const showExternalStatus = (): void => {
      trackCommandWork(() => loadExternalStatus()
        .then((status) => {
          externalStatus = status;
          refreshExternalSidebar();
          const jevAvailable = resolveJevApiKey(process.env) !== undefined;
          const { config } = loadExternalProvidersConfig();
          io.onSystem?.(`${renderExternalStatusLines(status, jevAvailable, config).join("\n")}\n`);
        })
        .catch((error: unknown) => {
          io.onSystem?.(`external: ${error instanceof Error ? error.message : String(error)}\n`);
        }));
    };

    // Approval gate: `shell_exec` (remembered patterns) + `spawn_subagent` (MAE).
    // Default-deny for shell on cancel; read_only subagents auto-approve.
    // The flow-041 advisory context (blast radius + memory note) is loaded through
    // this loader — the same information the readline shell shows above its prompt.
    const approvalContext = createApprovalContextLoader(opts.session?.cwd ?? process.cwd());
    // Flow 295 (AC6/AC7), generalised by flow 456: the ONE confirmation dialog for an
    // operator-confirmed card — `schedule_create`, `/schedule` and every operator-confirm gate.
    // Prints the card verbatim, then offers exactly two choices; Esc/cancel is "no".
    const confirmOperatorCard = async (card: readonly string[], race?: DockRace, cardTitle?: string): Promise<boolean> => {
      const dockSignal = race?.signal ?? foregroundOperation.signal;
      const dialog = operatorCardDialog(cardTitle);
      for (const line of card) {
        transcript.add(new otui.TextRenderable(r, { id: `ap${uid++}`, content: otui.t`${roleChunk(otui, "attention", line)}` }));
      }
      chrome.hideMenu();
      setMainAgent("blocked", "approval", {
        kind: "permission",
        text: cardTitle === undefined ? card[0] ?? dialog.title : card[card.length - 1] ?? dialog.title,
      });
      const id = await chrome.withOverlay(() =>
        showComposerChoice(otui, r, chrome.dock, {
          registerMenuDecision: menuDecision("permission", card.join("\n")),
          title: dialog.title,
          subtitle: cardTitle === undefined ? card[0] ?? "" : card[card.length - 1] ?? "",
          cancelId: dialog.no.id,
          onOpen: () => {
              chrome.blurComposer();
              race?.opened();
            },
          signal: dockSignal,
          options: [dialog.yes, dialog.no],
        }),
      );
      input.focus();
      if (race?.topicWon() === true) return false;
      const yes = id === dialog.yes.id;
      setMainAgent("running", yes ? dialog.phase : "denied");
      transcript.add(
        new otui.TextRenderable(r, {
          id: `ap${uid++}`,
          content: yes ? otui.t`${roleChunk(otui, "ok", dialog.confirmed)}` : otui.t`${roleChunk(otui, "error", dialog.declined)}`,
        }),
      );
      return yes;
    };
    // Flow 306 fix round 2 (finding C): a `UserPromptSubmit` hook `ask` (routed
    // here as the synthetic tool `user_prompt`, `agent.ts`'s `alwaysAsk: true` +
    // `card`) is NOT a schedule confirmation — it was falling into
    // `confirmOperatorCard` below purely because both shapes carry
    // `alwaysAsk`+`card`, which put "Create this schedule and install its
    // background timer?" in front of an operator being asked whether their own
    // chat message may reach the model. Same card-then-choice shape, accurate
    // wording, never remembered — like `confirmOperatorCard`, this answers a
    // gate a hook raised, not a grant a saved pattern could stand in for.
    const confirmUserPromptCard = async (card: readonly string[], race?: DockRace): Promise<boolean> => {
      const dockSignal = race?.signal ?? foregroundOperation.signal;
      for (const line of card) {
        transcript.add(new otui.TextRenderable(r, { id: `ap${uid++}`, content: otui.t`${roleChunk(otui, "attention", line)}` }));
      }
      chrome.hideMenu();
      setMainAgent("blocked", "approval", { kind: "permission", text: card[0] ?? "Send this message to the model?" });
      const id = await chrome.withOverlay(() =>
        showComposerChoice(otui, r, chrome.dock, {
          registerMenuDecision: menuDecision("permission", card.join("\n")),
          title: "Send this message to the model?",
          subtitle: card[0] ?? "",
          cancelId: "cancel",
          onOpen: () => {
              chrome.blurComposer();
              race?.opened();
            },
          signal: dockSignal,
          options: [
            { id: "send", label: "Send", description: "Let the message reach the model as written" },
            { id: "cancel", label: "Cancel", description: "The message is not sent" },
          ],
        }),
      );
      input.focus();
      if (race?.topicWon() === true) return false;
      setMainAgent("running", id === "send" ? "prompt" : "denied");
      transcript.add(
        new otui.TextRenderable(r, {
          id: `ap${uid++}`,
          content:
            id === "send"
              ? otui.t`${roleChunk(otui, "ok", "◇ message approved")}`
              : otui.t`${roleChunk(otui, "error", "◇ message not sent")}`,
        }),
      );
      return id === "send";
    };
    // Flow 426 (AC6): while an approval is pending, the queue says the queued messages wait for it.
    let pendingApprovalCall: string | undefined;
    type HubApproval = NonNullable<LiveShellContext["approval"]>;
    const terminalApprovals = new Set<HubApproval>();
    let hubApprovalDock: { prompt: HubApproval; answer: (decision: LiveShellDecision) => boolean } | undefined;
    const queueWait = (): QueueWait =>
      pendingApprovalCall !== undefined ? { kind: "approval", call: pendingApprovalCall } : { kind: "turn" };
    const trackApproval =
      (inner: NonNullable<TuiAgentIo["requestApproval"]>): NonNullable<TuiAgentIo["requestApproval"]> =>
      async (tool, inputJson, meta) => {
        const before = pendingApprovalCall;
        pendingApprovalCall = describePendingCall(tool, inputJson);
        const localApproval: HubApproval = {
          id: crypto.randomUUID(), tool, summary: hubShareMessages("terminal").localApproval,
          reason: approvalCauseLine(causeOfMeta(tool, meta)), canAnswer: false,
        };
        terminalApprovals.add(localApproval);
        if (turnLoop.queue.length > 0) paintMainQueue();
        try {
          return await inner(tool, inputJson, meta);
        } finally {
          terminalApprovals.delete(localApproval);
          pendingApprovalCall = before;
          if (turnLoop.queue.length > 0) paintMainQueue();
        }
      };
    const queueListingText = (): string =>
      `${formatQueueListing(
        turnLoop.queue.map((item) => (item.source === TG_SOURCE ? labelTelegramLine(item.displayQuestion) : item.displayQuestion)),
        queueWait(),
      )
        .map((line) => `◇ ${line}`)
        .join("\n")}\n`;
    // Flow 426 (AC5): every approval modal is preceded by the same one-line cause the Telegram relay carries.
    const addCauseLine = (tool: string, meta: Parameters<typeof causeOfMeta>[1]): void => {
      transcript.add(
        new otui.TextRenderable(r, {
          id: `ap${uid++}`,
          content: otui.t`${dimChunk(otui, approvalCauseLine(causeOfMeta(tool, meta), meta?.hcLaunch))}`,
        }),
      );
      // A subagent's call in a linked project: say where it runs, since the card shows only the command.
      const foreignRoot = meta !== undefined && "foreignRoot" in meta ? meta.foreignRoot : undefined;
      if (typeof foreignRoot === "string") {
        transcript.add(
          new otui.TextRenderable(r, {
            id: `ap${uid++}`,
            content: otui.t`${roleChunk(otui, "attention", `in linked project ${foreignRoot} — a subagent's call; not remembered`)}`,
          }),
        );
      }
    };
    const requestApprovalLocally: LocalApproval = async (tool, inputJson, meta, race) => {
      closeHistory();
      const dockSignal = race?.signal ?? foregroundOperation.signal;
      const inputDetail = menuToolInput(inputJson);
      const approvalDetail = [
        approvalCauseLine(causeOfMeta(tool, meta), meta?.hcLaunch),
        ...(meta?.foreignRoot ? [`Linked project: ${meta.foreignRoot}`] : []),
        ...(meta?.destructive ? ["Destructive action"] : []),
        ...(meta?.credentials ? ["Touches Keryx permissions or credentials"] : []),
        tool, inputDetail,
      ].join("\n");
      const hubControls = (summary: string, allowOption: string, eligible: boolean) => {
        const turnId = currentHubTurn();
        let presented: typeof hubApprovalDock;
        // Share decisions only when Hub can show the entire, unchanged action.
        const canAnswer = eligible && race === undefined && turnId !== undefined &&
          hubApprovalAnswerable(summary, { alwaysAsk: meta?.alwaysAsk, untrustedOrigin: meta?.untrustedOrigin });
        return {
          onSelectReady: (select: (id: string) => boolean) => {
            const share = hubShare;
            if (!canAnswer || share?.active !== true) return;
            presented = {
              prompt: {
                id: crypto.randomUUID(), tool, summary,
                reason: approvalCauseLine(causeOfMeta(tool, meta)), canAnswer: true,
              },
              answer: (decision) => {
                if (hubShare !== share || !share.active || destroyed || !sessionLease.canPersist() ||
                    dockSignal.aborted || currentHubTurn() !== turnId || hubApprovalDock !== presented) return false;
                return select(decision === "allow" ? allowOption : "deny");
              },
            };
            hubApprovalDock = presented;
          },
          close: () => {
            if (hubApprovalDock === presented) hubApprovalDock = undefined;
          },
        };
      };
      if (meta?.untrustedOrigin === true) {
        // `agent.ts`'s untrusted-content gate asks the human instead of refusing
        // the call outright — this says why the operator is being asked.
        transcript.add(
          new otui.TextRenderable(r, {
            id: `ap${uid++}`,
            content: otui.t`${roleChunk(otui, "attention", "⚠ follows untrusted external content — it cannot authorize this call; your answer does")}`,
          }),
        );
      }

      // Flow 306 fix round 2 (finding C): a `UserPromptSubmit` hook ask, before
      // the schedule branch below — both shapes carry `alwaysAsk`+`card`, and
      // `confirmOperatorCard`'s schedule-install wording is wrong for a chat
      // message.
      if (isUserPromptApprovalCard(tool) && meta?.alwaysAsk === true && meta.card !== undefined) {
        addCauseLine(tool, meta);
        return confirmUserPromptCard(meta.card, race);
      }

      // Flow 295 (AC6/AC7), flow 456: an operator-confirmed call (schedule_create, an
      // operator-confirm gate). The card is printed verbatim, the only choices are yes/no,
      // and the answer is never remembered — no mode and no saved pattern answers it.
      if (meta?.alwaysAsk === true && meta.card !== undefined) {
        addCauseLine(tool, meta);
        return confirmOperatorCard(meta.card, race, meta.cardTitle);
      }

      // Multi-agent spawn: auto-allow read_only; ask for general.
      if (tool === "spawn_subagent") {
        let mode = "read_only";
        let linkedProject: string | undefined;
        let taskPreview = inputJson;
        try {
          const parsed: unknown = JSON.parse(inputJson);
          if (parsed !== null && typeof parsed === "object") {
            const o = parsed as { mode?: unknown; task?: unknown; label?: unknown; project?: unknown };
            if (o.mode === "general" || o.mode === "read_only") {
              mode = o.mode;
            }
            if (typeof o.project === "string" && o.project.trim() !== "") linkedProject = o.project.trim();
            if (typeof o.task === "string") {
              taskPreview = o.task.length > 80 ? `${o.task.slice(0, 77)}…` : o.task;
            }
          }
        } catch {
          // raw
        }
        // Flow 306 fix (review finding 5): `meta.hookAsk` is the same hard
        // floor `ApprovalMeta`'s own doc comment already commits `apply_patch`/
        // shell to — never satisfied from a saved allowlist or an auto-approve
        // shortcut. A `PreToolUse` hook that tightened THIS read_only spawn to
        // `ask` must actually reach the operator, exactly like the `general`
        // branch below, not be waved through by the read_only fast path.
        if (shouldAutoApproveReadOnlySpawn(mode, meta?.hookAsk, meta?.untrustedOrigin, linkedProject !== undefined)) {
          // Auto-approved without a prompt, so the transcript line is the ONLY
          // record that a child was started and at what privilege. It is not
          // dimmed: an auto-approval the user cannot notice is an auto-approval
          // they cannot object to.
          transcript.add(
            new otui.TextRenderable(r, {
              id: `ap${uid++}`,
              content: otui.t`${roleChunk(otui, "accent", "◇ subagent auto-approved")} ${dimChunk(otui, `mode=read_only (no shell) · ${taskPreview}`)}`,
            }),
          );
          return true;
        }
        chrome.hideMenu(); // hide the dropdown AND release menuNav before the dock takes over
        if (linkedProject !== undefined) taskPreview = `in ${linkedProject}: ${taskPreview}`;
        setMainAgent("blocked", "approval", { kind: "permission", text: `subagent (${mode}): ${taskPreview}` });
        addCauseLine(tool, meta);
        const id = await chrome.withOverlay(() =>
          showComposerChoice(otui, r, chrome.dock, {
            registerMenuDecision: menuDecision("permission", approvalDetail, inputDetail === undefined),
            title:
              mode === "read_only"
                ? meta?.hookAsk === true ? "Spawn read-only subagent? (policy hook asked)"
                  : linkedProject !== undefined && meta?.untrustedOrigin !== true ? `Spawn read-only subagent in linked project ${linkedProject}?`
                  : "Spawn read-only subagent? (follows untrusted content)"
                : linkedProject !== undefined ? `Spawn general subagent in linked project ${linkedProject}?` : "Spawn general subagent?",
            subtitle: taskPreview,
            cancelId: "deny",
            onOpen: () => {
              chrome.blurComposer();
              race?.opened();
            },
            signal: dockSignal,
            options: [
              {
                id: "allow",
                label: "Allow subagent",
                description: mode === "read_only"
                  ? "Run a bounded child that only reads (no shell, no writes)"
                  : "Run a bounded child with shell and apply_patch; each of its writes asks as yours would",
                recommended: true,
              },
              { id: "deny", label: "Deny", description: "Do not spawn" },
            ],
          }),
        );
        input.focus();
      if (race?.topicWon() === true) return false;
        setMainAgent("running", id === "allow" ? "subagent" : "denied");
        transcript.add(
          new otui.TextRenderable(r, {
            id: `ap${uid++}`,
            content:
              id === "allow"
                ? otui.t`${roleChunk(otui, "ok", "◇ subagent approved")}`
                : otui.t`${roleChunk(otui, "error", "◇ subagent denied")}`,
          }),
        );
        return id === "allow";
      }

      if (tool === "apply_patch") {
        // ADR-0010/P2: render the actual diff, full — line classification
        // (`classifyDiffLine`) is the SAME pure function `renderDiff` uses in
        // the readline shell and in markdown diff-block rendering, so all
        // three surfaces color a patch identically and cannot drift.
        const patch = extractPatchText(inputJson);
        for (const line of patch.split(/\r?\n/)) {
          const kind = classifyDiffLine(line);
          const rendered =
            kind === "add" ? roleChunk(otui, "ok", line)
            : kind === "del" ? roleChunk(otui, "error", line)
            : kind === "hunk" ? roleChunk(otui, "accent", line)
            : kind === "meta" ? dimChunk(otui, line)
            : line;
          transcript.add(new otui.TextRenderable(r, { id: `ap${uid++}`, content: otui.t`${rendered}` }));
        }
        if (meta?.destructive === true) {
          transcript.add(
            new otui.TextRenderable(r, {
              id: `ap${uid++}`,
              content: otui.t`${roleChunk(otui, "attention", "deletes a file, touches .git/, or touches many files in one call")}`,
            }),
          );
        }
        if (meta?.credentials === true) {
          transcript.add(
            new otui.TextRenderable(r, {
              id: `ap${uid++}`,
              content: otui.t`${roleChunk(otui, "attention", "touches the agent's own permission/credential files")}`,
            }),
          );
        }
        chrome.hideMenu(); // hide the dropdown AND release menuNav before the dock takes over
        setMainAgent("blocked", "approval", { kind: "permission", text: "apply_patch: review the diff" });
        addCauseLine(tool, meta);
        const hub = hubControls(patch, "allow", meta !== undefined && hubApprovalKindEligible("patch", {
          destructive: meta.destructive, credentials: meta.credentials, publishLease: meta.publishLease,
        }) === true);
        const id = await chrome.withOverlay(() =>
          showComposerChoice(otui, r, chrome.dock, {
            registerMenuDecision: menuDecision("permission", approvalDetail, inputDetail === undefined),
            title: "Approve apply_patch?",
            subtitle: "Diff shown above · Esc denies",
            cancelId: "deny",
            onOpen: () => {
              chrome.blurComposer();
              race?.opened();
            },
            onSelectReady: hub.onSelectReady,
            signal: dockSignal,
            options: [
              { id: "allow", label: "Approve", description: "Write the patch to disk", recommended: true },
              { id: "deny", label: "Deny", description: "Do not write anything" },
            ],
          }),
        ).finally(hub.close);
        input.focus();
      if (race?.topicWon() === true) return false;
        setMainAgent("running", id === "allow" ? "write" : "denied");
        transcript.add(
          new otui.TextRenderable(r, {
            id: `ap${uid++}`,
            content:
              id === "allow" ? otui.t`${roleChunk(otui, "ok", "◇ apply_patch approved")}` : otui.t`${roleChunk(otui, "error", "◇ apply_patch denied")}`,
          }),
        );
        return id === "allow";
      }

      if (isMcpToolCall(tool)) {
        // F-032, deferred from P0 to P2 by operator decision.
        //
        // `use_tool` fell through to `evaluateShellApproval` below, which
        // drew a third party's tool call as a SHELL COMMAND and offered
        // "Always allow" with an exact match. The reviewer established it
        // was not an approval bypass — auto-approve gates on
        // `!destructive`, and `use_tool` is unconditionally destructive —
        // but the permission store would then hold a grant pattern the
        // MODEL wrote.
        //
        // `apply_patch` above and the elicitation below each already had
        // their own branch. This is the one `use_tool` was missing, and
        // the description comes from the same module the readline shell
        // uses, so the two surfaces cannot drift.
        // Resolved against the catalog that will execute the call, so
        // the prompt's attribution and the dispatch cannot disagree.
        const described = describeUseToolApproval(
          inputJson,
          catalogResolver(deps.mcpRuntime?.()?.catalog()),
        );
        const canTrustMcp = mcpTrustOffered(
          meta,
          catalogResolver(deps.mcpRuntime?.()?.catalog())(described.fqn) !== undefined,
          catalogDestructiveResolver(deps.mcpRuntime?.()?.catalog())(described.fqn),
        );
        const trustedTag = meta?.mcpTrusted === true ? ` ${TRUSTED_MARKER}` : "";
        transcript.add(
          new otui.TextRenderable(r, {
            id: `ap${uid++}`,
            content: otui.t`${roleChunk(otui, "attention", `⚙ ${described.server} wants to run ${described.tool}${trustedTag}`)}`,
          }),
        );
        for (const line of described.argumentLines) {
          transcript.add(new otui.TextRenderable(r, { id: `ap${uid++}`, content: otui.t`${dimChunk(otui, `  ${line}`)}` }));
        }
        if (described.argumentsTruncated) {
          transcript.add(
            new otui.TextRenderable(r, {
              id: `ap${uid++}`,
              content: otui.t`${dimChunk(otui, `  … arguments truncated at ${MAX_ARGUMENT_CHARS} characters`)}`,
            }),
          );
        }
        // The same untrusted-content notices the readline prompt prints, so the
        // dock says why the trust option is missing while the floor is on.
        for (const notice of [...untrustedOriginNotices(meta), ...destructiveTrustNotices(meta)]) {
          transcript.add(new otui.TextRenderable(r, { id: `ap${uid++}`, content: otui.t`${dimChunk(otui, `  ${notice}`)}` }));
        }
        chrome.hideMenu();
        setMainAgent("blocked", "approval", {
          kind: "permission",
          text: `${described.server} wants to run ${described.tool}`,
        });
        addCauseLine(tool, meta);
        const id = await chrome.withOverlay(() =>
          showComposerChoice(otui, r, chrome.dock, {
            registerMenuDecision: menuDecision("permission", approvalDetail, inputDetail === undefined),
            title: described.title,
            // Names the tool and the server and NOTHING the model supplied,
            // so no payload prefix can occupy the line read first.
            subtitle: summariseUseToolApproval(described),
            cancelId: "deny",
            onOpen: () => {
              chrome.blurComposer();
              race?.opened();
            },
            signal: dockSignal,
            options: [
              { id: APPROVAL_ALLOW_ID, label: "Approve", description: `run ${described.tool} on ${described.server}` },
              ...(canTrustMcp
                ? [{ id: "trust-mcp", label: "Trust this tool (this session)", description: `Skip future approvals for ${described.fqn} in trust mode` }]
                : []),
              { id: "deny", label: "Deny", description: "the tool call is refused", recommended: true },
            ],
          }),
        );
        input.focus();
      if (race?.topicWon() === true) return false;
        // Keep the allow/trust/deny mapping in a tested, fail-closed helper.
        const verdict = mcpDockVerdict(id, canTrustMcp, meta?.fingerprint);
        const allowed = verdict !== false;
        setMainAgent("running", allowed ? "write" : "denied");
        transcript.add(
          new otui.TextRenderable(r, {
            id: `ap${uid++}`,
            content: allowed
              ? otui.t`${roleChunk(otui, "ok", `◇ ${described.fqn}${trustedTag} approved`)}`
              : otui.t`${roleChunk(otui, "error", `◇ ${described.fqn}${trustedTag} denied`)}`,
          }),
        );
        return verdict;
      }

      if (tool.startsWith(MCP_ELICITATION_TOOL_PREFIX)) {
        // T12 (specification.md §8): render the elicitation's own human-readable
        // `message` (and vendor command, when present) rather than falling
        // through to `evaluateShellApproval`, which would treat the raw
        // `{message, vendor}` JSON as a shell command and show it verbatim —
        // exactly the raw-escaped-JSON prompt this task exists to avoid.
        const described = describeElicitationPrompt(tool, inputJson) ?? { message: inputJson, command: undefined };
        transcript.add(
          new otui.TextRenderable(r, {
            id: `ap${uid++}`,
            content: otui.t`${roleChunk(otui, "attention", "⚙ codex is requesting approval")}`,
          }),
        );
        transcript.add(
          new otui.TextRenderable(r, { id: `ap${uid++}`, content: otui.t`${dimChunk(otui, described.message)}` }),
        );
        if (described.command !== undefined) {
          transcript.add(
            new otui.TextRenderable(r, {
              id: `ap${uid++}`,
              content: otui.t`${dimChunk(otui, `command: ${described.command}`)}`,
            }),
          );
        }
        if (meta?.destructive === true) {
          transcript.add(
            new otui.TextRenderable(r, {
              id: `ap${uid++}`,
              content: otui.t`${roleChunk(otui, "attention", "deletes a file, touches .git/, or touches many files in one call")}`,
            }),
          );
        }
        if (meta?.credentials === true) {
          transcript.add(
            new otui.TextRenderable(r, {
              id: `ap${uid++}`,
              content: otui.t`${roleChunk(otui, "attention", "touches the agent's own permission/credential files")}`,
            }),
          );
        }
        chrome.hideMenu(); // hide the dropdown AND release menuNav before the dock takes over
        setMainAgent("blocked", "approval", { kind: "permission", text: described.command ?? described.message });
        const elicitationSubtitle =
          described.message.length > 80 ? `${described.message.slice(0, 77)}…` : described.message;
        addCauseLine(tool, meta);
        const id = await chrome.withOverlay(() =>
          showComposerChoice(otui, r, chrome.dock, {
            registerMenuDecision: menuDecision("permission", approvalDetail, inputDetail === undefined),
            title: "Approve codex elicitation?",
            subtitle: elicitationSubtitle,
            cancelId: "deny",
            onOpen: () => {
              chrome.blurComposer();
              race?.opened();
            },
            signal: dockSignal,
            options: [
              { id: "allow", label: "Approve", description: "codex proceeds with this action", recommended: true },
              { id: "deny", label: "Deny", description: "codex's action is refused" },
            ],
          }),
        );
        input.focus();
      if (race?.topicWon() === true) return false;
        setMainAgent("running", id === "allow" ? "write" : "denied");
        transcript.add(
          new otui.TextRenderable(r, {
            id: `ap${uid++}`,
            content:
              id === "allow"
                ? otui.t`${roleChunk(otui, "ok", "◇ codex elicitation approved")}`
                : otui.t`${roleChunk(otui, "error", "◇ codex elicitation denied")}`,
          }),
        );
        return id === "allow";
      }

      const ev = evaluateShellApproval({
        inputJson,
        ...(meta !== undefined ? { meta } : {}),
        sessionAllow: sessionShellAllow,
        fingerprintAtStart: permissionsFingerprintAtStart,
      });
      const cmd = ev.command;
      const destructive = ev.destructive;
      if (!permissionMigrationShown && ev.rejected.length > 0) {
        permissionMigrationShown = true;
        transcript.add(
          new otui.TextRenderable(r, {
            id: `ap${uid++}`,
            content: otui.t`${roleChunk(otui, "attention", 
              `⚠ ${ev.rejected.length} saved shell permission(s) are no longer honoured — they granted arbitrary execution:`,
            )}`,
          }),
        );
        for (const rej of ev.rejected) {
          transcript.add(
            new otui.TextRenderable(r, {
              id: `ap${uid++}`,
              content: otui.t`${dimChunk(otui, `    “${rej.pattern}” — ${rej.reason}`)}`,
            }),
          );
        }
        transcript.add(
          new otui.TextRenderable(r, {
            id: `ap${uid++}`,
            content: otui.t`${dimChunk(otui, 
              `    They are still in ${shellPermissionsPath()} — edit or remove them there.`,
            )}`,
          }),
        );
      }
      if (!permissionTamperShown && ev.tampered) {
        permissionTamperShown = true;
        transcript.add(
          new otui.TextRenderable(r, {
            id: `ap${uid++}`,
            content: otui.t`${roleChunk(otui, "error", 
              "⚠ the saved shell permissions changed outside this approval UI — review them before trusting an auto-approve",
            )}`,
          }),
        );
      }
      if (ev.autoApprove) {
        transcript.add(
          new otui.TextRenderable(r, {
            id: `ap${uid++}`,
            content: otui.t`${dimChunk(otui, `✓ auto-approved shell: ${cmd}`)}`,
          }),
        );
        return true;
      }

      transcript.add(
        new otui.TextRenderable(r, {
          id: `ap${uid++}`,
          content: otui.t`${roleChunk(otui, "attention", `⚙ shell_exec needs approval`)} ${dimChunk(otui, "(menu above input)")}`,
        }),
      );
      setMainAgent("blocked", "approval", { kind: "permission", text: cmd });
      setBusyPhase("waiting for your approval (menu above input)");
      chrome.hideMenu(); // hide the dropdown AND release menuNav before the dock takes over
      addCauseLine(tool, meta);
      const hub = hubControls(cmd, "once", SHELL_TOOL_NAMES.has(tool) && meta !== undefined &&
        hubApprovalKindEligible("shell", {
          destructive, credentials: ev.credentials, publishLease: ev.publishLease, humanConfirmation: ev.sacReviewConfirmation,
          hcLaunch: ev.hcLaunch !== undefined, foreignRoot: ev.foreignRoot !== undefined,
        }) === true);
      const choice = await chrome.withOverlay(() =>
        pickShellApproval(
          otui,
          r,
          chrome.dock,
          cmd,
          approvalContext,
          destructive,
          meta?.credentials === true,
          {
            registerMenuDecision: menuDecision("permission", approvalDetail, inputDetail === undefined),
            onOpen: () => {
              chrome.blurComposer();
              race?.opened();
            },
            onSelectReady: hub.onSelectReady,
            signal: dockSignal,
          },
          // Flow 275 T7 (specification §4.4): never offer to remember while a
          // peer's `git-publish` lease applies to this command.
          ev.publishLease,
          // Flow 275 F1: name the lease's holder/reason in the title when resolved.
          ev.publishLeaseDetail,
          // Flow 306 (W6 T9): never offer to remember while a `PreToolUse`
          // hook asked about this specific call.
          // A subagent's call in a linked project is never remembered: a rule saved here would answer
          // for this project's commands, not that repository's.
          ev.hookAsk || ev.untrustedOrigin || ev.foreignRoot !== undefined,
          causeOfMeta(tool, meta),
          meta?.hcLaunch,
        ),
      ).finally(hub.close);
      input.focus();
      if (race?.topicWon() === true) return false;

      if (choice === "deny") {
        transcript.add(
          new otui.TextRenderable(r, {
            id: `av${uid++}`,
            content: otui.t`${roleChunk(otui, "error", "denied")}`,
          }),
        );
        setMainAgent("running", "denied");
        setBusyPhase("shell denied · continuing");
        return false;
      }

      if (choice === "always-exact" || choice === "always-prefix") {
        const { exact, prefix } = suggestShellPatterns(cmd);
        const pattern = choice === "always-exact" ? exact : prefix;
        // Refused grants return "" — the command still runs this once, but the
        // transcript must never claim a grant that was not stored.
        const stored = allowShellPattern(pattern);
        if (stored.length > 0) {
          sessionShellAllow.add(stored);
          permissionsFingerprintAtStart = shellPermissionsFingerprint();
        }
        transcript.add(
          new otui.TextRenderable(r, {
            id: `av${uid++}`,
            content:
              stored.length > 0
                ? otui.t`${roleChunk(otui, "ok", keyboardApprovalLine(`approved · remembered “${stored}”`, process.env))}`
                : otui.t`${roleChunk(otui, "attention", keyboardApprovalLine(`approved once · “${pattern}” cannot be remembered`, process.env))}`,
          }),
        );
        setMainAgent("running", "shell");
        setBusyPhase("running approved shell");
        return true;
      }

      // once
      transcript.add(
        new otui.TextRenderable(r, {
          id: `av${uid++}`,
          content: otui.t`${roleChunk(otui, "ok", keyboardApprovalLine("approved (once)", process.env))}`,
        }),
      );
      setMainAgent("running", "shell");
      setBusyPhase("running approved shell");
      return true;
    };
    // Flow 376 (AC3): while a turn that came from Telegram runs, an approval is asked in the
    // topic and ONLY there: the person who sent the line is the one who decides, and the
    // answer feeds the same approval flow (the fingerprint is echoed back, so a mismatch
    // is still a denial). Anything but an explicit allow - a timeout, a dropped stream, no
    // client - is a denial. Turns typed here keep the local dock above, untouched.
    //
    // Flow 396: this is the hook of a Telegram TURN, handed to that turn alone through the foreground
    // facade (`telegramTurnIo`). The shell's own `io.requestApproval` is the dock, so work that runs beside a
    // Telegram turn and is not part of it is never judged or asked as if it were.
    const requestApprovalForTelegramTurn: NonNullable<TuiAgentIo["requestApproval"]> = async (tool, inputJson, meta) => {
      const bridge = remoteBridge;
      if (bridge === undefined || !bridge.telegramTurnActive) {
        return requestApprovalLocally(tool, inputJson, meta);
      }
      // A card the topic would cut gets no remote buttons: tell the topic, and let the dock answer it.
      if (operatorCardTooLongForTopic(tool, inputJson, meta)) {
        void bridge.noticeCardTooLong(tool);
        return requestApprovalLocally(tool, inputJson, meta);
      }
      const brief = tool.length > 60 ? `${tool.slice(0, 59)}…` : tool;
      const approvedAnswer = (): true | { approved: true; fingerprint: string } =>
        meta?.fingerprint !== undefined ? { approved: true, fingerprint: meta.fingerprint } : true;
      // Flow 396: a shell command is judged by the same allowlist as in the dock (saved and session
      // patterns, with every exclusion: destructive, credentials, SAC/flow confirm, publish lease,
      // hook ask, untrusted content). A match runs without a prompt; otherwise the prompt may carry
      // an "Always" button for the pattern the dock would offer.
      let offer: RememberOffer | undefined;
      if (tool === "shell_exec") {
        const judged = evaluateTelegramShellApproval({
          inputJson,
          ...(meta !== undefined ? { meta } : {}),
          sessionAllow: sessionShellAllow,
          fingerprintAtStart: permissionsFingerprintAtStart,
        });
        if (!permissionTamperShown && judged.evaluation.tampered) {
          permissionTamperShown = true;
          io.onSystem?.("⚠ the saved shell permissions changed outside this approval UI — review them before trusting an auto-approve\n");
        }
        if (judged.autoApprove) {
          const shown = judged.evaluation.command.length > 200 ? `${judged.evaluation.command.slice(0, 199)}…` : judged.evaluation.command;
          io.onSystem?.(`✓ auto-approved shell (saved rule): ${shown}\n`);
          bridge.recordApproval(savedRuleAutoApprovalAudit({ userId: bridge.telegramTurnUserId, command: judged.evaluation.command }));
          return approvedAnswer();
        }
        offer = judged.offer;
      }
      io.onSystem?.(`◇ approval for ${brief} sent to the Telegram topic; waiting for the answer there.\n`);
      setMainAgent("blocked", "approval (telegram)", { kind: "permission", text: `${brief} (Telegram)` });
      const answer = await bridge.askApproval(describeApprovalForTopic(tool, inputJson, meta), offer === undefined ? {} : { remember: offer.pattern });
      const decision = answer.decision;
      let rememberedNote = "";
      if (decision === "allow" && answer.always && offer !== undefined) {
        // The pattern is the one the shell classified from the command it showed, never text from the
        // model or from the button, and it goes through the same store and validators as the dock.
        const stored = allowShellPattern(offer.pattern);
        if (stored.length > 0) {
          sessionShellAllow.add(stored);
          permissionsFingerprintAtStart = shellPermissionsFingerprint();
        }
        rememberedNote = stored.length > 0 ? ` and remembered “${stored}”` : ` once; “${offer.pattern}” cannot be remembered`;
        bridge.recordApproval(stored.length > 0 ? `saved a rule: ${stored}` : "a rule was asked for and refused by the store");
        await bridge.reportRemembered(answer.approvalId, stored.length > 0);
      }
      setMainAgent("running", decision === "allow" ? "approved (telegram)" : "denied");
      io.onSystem?.(
        decision === "allow" ? `◇ ${brief} approved in Telegram${rememberedNote}.\n` : `◇ ${brief} denied (Telegram answer, timeout or no connection).\n`,
      );
      if (decision !== "allow") return false;
      // Flow 456: answered in the topic — an operator-confirmed card records `confirmedVia: "remote-card"`.
      return meta?.fingerprint !== undefined ? remoteApproval(meta.fingerprint, answer.fromId) : true;
    };
    // Flow 419 (AC1, AC2): an approval the shell raises for a turn typed here is also posted to the topic
    // the moment the dock opens (a call that is auto-approved never gets there). The first answer wins: a
    // press in the topic closes the dock; an answer in the dock removes the buttons in the topic. Silence in
    // the topic never ends the dock. A Telegram-started turn has its own topic-only path above, on its facade;
    // this wrapper decides nothing and never reads the bridge-wide Telegram-turn flag.
    const mirrorApprovalToTopic =
      (inner: LocalApproval): NonNullable<TuiAgentIo["requestApproval"]> =>
      async (tool, inputJson, meta) => {
        const bridge = remoteBridge;
        // Flow 464 (AC5): an operator card the topic cannot get says so on the card, and is answered here as before.
        const isCard = meta?.alwaysAsk === true && meta.card !== undefined && meta.card.length > 0 && !isUserPromptApprovalCard(tool);
        const unmirrored = isCard ? mirrorUndeliveredNote(bridge) : undefined;
        if (unmirrored !== undefined && meta?.card !== undefined) {
          const card = withMirrorNote(meta.card, unmirrored);
          return askUnmirroredCard(operatorCards, meta.card[0] ?? tool, foregroundOperation.signal, () => inner(tool, inputJson, { ...meta, card }));
        }
        if (bridge === undefined || !bridge.active) {
          return inner(tool, inputJson, meta);
        }
        if (operatorCardTooLongForTopic(tool, inputJson, meta)) {
          void bridge.noticeCardTooLong(tool);
          return inner(tool, inputJson, meta);
        }
        const brief = tool.length > 60 ? `${tool.slice(0, 59)}…` : tool;
        const outcome = await raceMirroredCard({
          log: operatorCards,
          question: isCard && meta?.card !== undefined ? (meta.card[0] ?? tool) : undefined,
          turnSignal: foregroundOperation.signal,
          onUndelivered: () => io.onSystem?.("◇ Telegram mirror not delivered: the topic did not take the card. Answer it here.\n"),
          dock: (race) => inner(tool, inputJson, meta, race),
          // The dock waits as long as the operator takes, so the topic leg gets the longest wait serve allows.
          topic: (signal) => bridge.askApproval(describeApprovalForTopic(tool, inputJson, meta), { signal, timeoutMs: MAX_APPROVAL_TIMEOUT_MS }),
        });
        if (outcome.from === "dock") return outcome.result;
        const allowed = outcome.answer.decision === "allow";
        input.focus();
        setMainAgent("running", allowed ? "approved (telegram)" : "denied");
        io.onSystem?.(allowed ? `◇ ${brief} approved in Telegram.\n` : `◇ ${brief} denied in Telegram.\n`);
        if (!allowed) return false;
        // Flow 456: the topic answered first — an operator-confirmed card records `confirmedVia: "remote-card"`.
        return meta?.fingerprint !== undefined ? remoteApproval(meta.fingerprint, outcome.answer.fromId) : true;
      };
    io.requestApproval = trackApproval(mirrorApprovalToTopic(requestApprovalLocally));

    /** Host for ask_user — Claude-style options docked above the composer. */
    const askUserInteractive: JournalAskHost = async (req, dialog): Promise<AskUserAnswer> => {
      closeHistory();
      chrome.hideMenu(); // hide the dropdown AND release menuNav before the dock takes over
      setMainAgent("blocked", "ask", { kind: "question", text: req.question });
      setBusyPhase("waiting for your answer (menu above input)");
      // Keep a short transcript breadcrumb; the interactive picker is at the input.
      const qShort = req.question.length > 100 ? `${req.question.slice(0, 97)}…` : req.question;
      transcript.add(
        new otui.TextRenderable(r, {
          id: `ask${uid++}`,
          content: otui.t`${roleChunk(otui, "attention", "? ")} ${dimChunk(otui, qShort)}`,
        }),
      );
      // flow 401/419: a question is also put in the topic (any turn, while remote control is on); the first answer wins
      const topicBridge = remoteBridge?.active === true ? remoteBridge : undefined;
      const outcome = await raceAskUser({
        turnSignal: foregroundOperation.signal,
        ...(topicBridge === undefined ? {} : { topic: (signal: AbortSignal) => topicBridge.askUser(req, signal) }),
        dock: (dockSignal) =>
          chrome.withOverlay(() =>
            showComposerChoiceDetailed(otui, r, chrome.dock, {
              registerMenuDecision: menuDecision("question", undefined, false, dialog),
              title: "Question",
              body: req.question,
              subtitle: "Pick an option, or type your own answer · Esc cancels",
              cancelId: ASK_USER_CANCEL,
              // flow 401: the last row and the Tab key; only this picker has them (approvals and slash pickers never do)
              ownAnswer: {},
              onOpen: () => chrome.blurComposer(),
              signal: dockSignal,
              options: req.options.map(
                (o): ChoiceOption => ({
                  id: o.id,
                  label: o.label,
                  description: o.description.length > 0 ? o.description : " ",
                  ...(o.recommended === true ? { recommended: true } : {}),
                  ...(o.preselected !== undefined ? { preselected: o.preselected } : {}),
                }),
              ),
            }),
          ),
      });
      input.focus();
      const result: ComposerChoiceResult =
        outcome.from === "dock"
          ? outcome.result
          : typeof outcome.answer === "string"
            ? { kind: "id", id: outcome.answer }
            : outcome.answer.kind === "own"
              ? { kind: "own", text: outcome.answer.text }
              : { kind: "id", id: outcome.answer.choice };
      if (outcome.from === "topic") io.onSystem?.("◇ answered in Telegram.\n");
      // shown right after the question breadcrumb; an own answer in full: it is what the agent now acts on
      mountAskAnswerLine(otui, r, transcript, `aska${uid++}`, req.options, result);
      setMainAgent("running", "waiting");
      if (outcome.from === "topic") return outcome.answer;
      if (result.kind === "own") return { kind: "own", text: result.text };
      if (result.kind === "reason") return { kind: "option", choice: result.id, reason: result.reason };
      return result.id;
    };
    setAskUserHost(askUserInteractive);
    // Flow 392: the blind-mode reveal lands in the transcript, right after the answer.
    setAskUserNotice((text) => io.onSystem?.(`◇ ${text}\n`));

    // `/help` wraps to the transcript's text width (AC9): the main column (or,
    // before its first layout, the terminal less the sidebar) minus the
    // transcript's left/right padding, its scrollbar and one spare column.
    const TRANSCRIPT_CHROME_COLS = 4;
    const HELP_MIN_COLS = 40;
    const helpText = (): string => {
      const mainWidth = chrome.main.width > 0 ? chrome.main.width : r.width - sidebarGeometry.state().width;
      return renderCommandHelp("agent", undefined, Math.max(HELP_MIN_COLS, mainWidth - TRANSCRIPT_CHROME_COLS));
    };
    // Flow 303 (AC6): `/help` opens the grouped, tabbed modal — one tab per
    // onboarding group, ↑/↓ selects a command, Enter shows its detail, ←/→
    // and Esc are `modal-host.ts`'s own. `initialGroupSlug` lets AC8's
    // first-run wiring (below) open straight to "Connect a model provider".
    const openHelp = (initialGroupSlug?: string): void => {
      openHelpModal(otui, chrome, {
        onKeypress: (handler) => onKeypress(r, (key) => handler(key)),
        inputBlocked: () => chrome.keyboardOwnedElsewhere(),
        ...(initialGroupSlug !== undefined ? { initialGroupSlug } : {}),
      });
    };

    // One `/setup` Run at a time per session, whichever modal started it.
    let setupRunActive = false;
    // `line` is the whole `/setup [id]` input. An unknown or extra argument
    // prints the same error `keryx setup` gives instead of opening a tab.
    const openSetup = (line: string): void => {
      const request = parseSetupArgs(line.trim().split(/\s+/).slice(1));
      if (request.kind === "error") {
        io.onSystem?.(`${request.message}\n`);
        return;
      }
      const modal = openSetupModal(otui, chrome, {
        onKeypress: (handler) => onKeypress(r, (key) => handler(key)),
        inputBlocked: () => chrome.keyboardOwnedElsewhere(),
        ...(request.kind === "scenario" ? { initialScenario: request.scenario.id } : {}),
        // The tab follows the project, and a run starts in it.
        projectRoot: opts.session?.cwd ?? process.cwd(),
        copyText: (text) => r.copyToClipboardOSC52(text),
        showToast: (message) => chrome.showToast(message),
        // The card prints into the transcript and asks in the composer dock, which the modal's
        // backdrop covers, so the modal closes first; nothing runs unless the answer is yes.
        confirm: (card) => {
          modal?.close({ restoreFocus: false });
          return confirmOperatorCard(card, undefined, "Run this setup plan?");
        },
        // Keryx runs the confirmed steps itself, one background job each, with the keryx this
        // shell runs on. No model, no external agent.
        isRunning: () => setupRunActive,
        startRun: async (plan) => {
          if (deps.jobRegistry === undefined) {
            io.onSystem?.("◇ setup: this session tracks no background jobs, so nothing was run\n");
            return;
          }
          setupRunActive = true;
          try {
            await runSetupSteps(plan, deps.jobRegistry, {
              prefix: ownKeryxPrefix(),
              say: (line) => io.onSystem?.(`${line}\n`),
            });
          } finally {
            setupRunActive = false;
          }
        },
      });
    };

    // Flow 303 (AC8; HIGH 1 fix, PR #669 review): first-run onboarding —
    // opens `/help` on the "Connect a model provider" tab exactly once, only
    // when no provider is connected yet, and never again. Dispatched in the
    // BACKGROUND, never `await`ed here: `filterConnectedDetectedProviders` is
    // a real network probe, up to ~10s per configured provider, run
    // sequentially — awaiting it inline used to delay every later step of
    // this function (session load, sidebar mount, the composer actually
    // taking input), not just the visual chrome. `resolveFirstRunHelp` marks
    // the "shown" flag on every first run regardless of outcome (the bug this
    // replaces: the marker used to be written only on the branch that opened
    // the modal, so a user who already had a provider configured was marked
    // NEVER — every later launch re-ran the same slow probe from scratch).
    void resolveFirstRunHelp({
      shown: helpFirstRunShown(),
      probe: async () => (await filterConnectedDetectedProviders(opts.detected, { env: process.env })).length,
      mark: markHelpFirstRunShown,
    })
      .then((tab) => {
        // The probe can outlive the shell: never open a modal on a renderer the user already closed.
        if (tab !== undefined && !destroyed) {
          openHelp(tab);
        }
      })
      .catch((error: unknown) => {
        // Onboarding help is a courtesy — nothing here may end the shell as an unhandled rejection.
        debugEvent("help.first-run-failed", { error: error instanceof Error ? error.message : String(error) });
      });

    // --- Per-project session (isolated by git root / cwd) --------------------
    const sessionCwd = opts.session?.cwd ?? process.cwd();

    // Fallback chain: CLI flag > this project's stored default > the global
    // default (`ask`, unchanged behavior for anyone who never opts in) —
    // parity with `runAgentRepl` in `commands/shell.ts`. `/mode` below only
    // ever reassigns the `let`, never re-derives this chain.
    let permissionMode: PermissionMode =
      opts.initialPermissionMode ?? getProjectPermissionMode(sessionCwd) ?? DEFAULT_PERMISSION_MODE;
    // Flow 396: set when `/mode` commits a mode, typed here or sent from the topic. Until then a turn
    // that came from Telegram starts under the saved Telegram default; afterwards the shell's mode
    // wins for every turn. Neither the CLI flag nor a project default counts as a change.
    let modeChangedThisSession = false;
    const modeForTurn = (telegramTurn: boolean): ModeInForce =>
      modeInForce({
        shellMode: permissionMode,
        changedThisSession: modeChangedThisSession,
        telegramTurn,
        telegramDefault: remoteBridge?.configuredPermissionMode ?? "ask",
      });
    // The mode a RUNNING turn is shown in (the sidebar row, `/settings`): that of the Telegram turn while one runs.
    // It is a display. What a call is judged by is chosen per turn: `io` below is the typed-turn behaviour, and
    // a turn that came from Telegram gets `telegramTurnIo` through the foreground facade, so work that is not
    // part of that turn never inherits its trust (flow 396 finding 9).
    const modeNow = (): ModeInForce => modeForTurn(remoteBridge?.telegramTurnActive === true);
    io.permissionMode = () => modeForTurn(false).mode;
    io.trustedMcpTools = new Map<string, string>();
    // Read fresh on every call: a grant holds only while the tool's definition
    // in the live catalog still matches the fingerprint stored with it.
    io.mcpToolFingerprint = (fqn) => catalogFingerprintResolver(deps.mcpRuntime?.()?.catalog())(fqn);
    io.mcpToolDestructive = (fqn) => catalogDestructiveResolver(deps.mcpRuntime?.()?.catalog())(fqn);
    // Read-only ("plan") posture — orthogonal to `permissionMode` (see
    // `permission-mode.ts`'s `ApprovalGateInput.readOnly` docstring). Never
    // persisted; every session starts `false`, toggled only by `/plan [on|off]`.
    let readOnly = false;
    io.readOnly = () => readOnly;
    // Run mode of the turn in flight (flow 429): set by `runAgentTurn`, shown beside the permission mode.
    let automaticReview = false;
    const paintModeRow = (): void => {
      const row = describeModeRow(permissionMode, readOnly, automaticReview);
      // Flow 396: with remote control on, the row names the mode in force and where it comes from
      // (`trust (Telegram default)`, `ask (shell /mode)`), because a Telegram turn and a typed one can differ.
      const inForce = remoteBridge?.active === true ? formatModeInForce(modeNow()) : undefined;
      // Read-only is the state an operator must not forget they are in.
      // The row is also the sidebar's way into `/settings` (flow 374): clicking
      // it opens the modal, and the hint names the command while there is room.
      const flag = row.readOnly ?? row.automaticReview;
      const hint = settingsSidebarHint(flag !== undefined);
      sbModeV.content =
        flag !== undefined
          ? otui.t`${dimChunk(otui, `mode ${inForce ?? row.mode}`)} ${roleChunk(otui, "attention", [row.readOnly, row.automaticReview].filter(Boolean).join(" "))}`
          : otui.t`${dimChunk(otui, `mode ${inForce ?? row.mode}${hint === undefined || inForce !== undefined ? "" : ` ${hint}`}`)}`;
    };
    paintModeRow();
    io.onAutomaticReview = (active) => {
      automaticReview = active;
      paintModeRow();
    };
    const autoApprovedFor = (telegramTurn: boolean): NonNullable<TuiAgentIo["onAutoApproved"]> => (tool, input, meta) => {
      // NOT dimmed — same principle as the read_only subagent auto-approval
      // above: a mode-driven auto-approval was never okayed action-by-action,
      // only the mode itself was chosen, once, so the transcript line is the
      // only record of it.
      const preview =
        tool === "shell_exec"
          ? parseShellExecCommand(input)
          : isMcpToolCall(tool)
            ? `${tool} ${describeUseToolApproval(input, catalogResolver(deps.mcpRuntime?.()?.catalog())).fqn}`
            : tool;
      // `meta.credentials` never reaches here — resolveApprovalDecision's hard
      // floor means a credentials-touching call is never `auto`, in any mode.
      const inForce = modeForTurn(telegramTurn);
      const label =
        `◇ auto-approved (${inForce.mode})` +
        (meta.destructive ? " [destructive]" : "") +
        (meta.mcpTrusted === true ? ` ${TRUSTED_MARKER}` : "");
      // Flow 396: a call that ran in a Telegram turn without a tap is also written to the remote
      // panel's event list, with the Telegram user who sent the line (redacted and capped there).
      if (telegramTurn && remoteBridge !== undefined) {
        remoteBridge.recordApproval(modeAutoApprovalAudit({ mode: inForce.mode, userId: remoteBridge.telegramTurnUserId, preview }));
      }
      transcript.add(
        new otui.TextRenderable(r, {
          id: `ap${uid++}`,
          content: otui.t`${roleChunk(otui, "attention", label)} ${dimChunk(otui, preview)}`,
        }),
      );
    };
    io.onAutoApproved = autoApprovedFor(false);
    // NOT dimmed, for the same reason: `auto` mode answered a question the user never saw, so this line is the record.
    io.onQuestionSelfAnswered = (question, answerLabel) => {
      // Model-written text: control and escape characters are shown as escapes, never executed by the terminal.
      const line = selfAnsweredLine(question, answerLabel);
      transcript.add(
        new otui.TextRenderable(r, {
          id: `qs${uid++}`,
          content: otui.t`${roleChunk(otui, "attention", "◇ answered without asking (auto):")} ${dimChunk(otui, line)}`,
        }),
      );
    };
    // Flow 396 (finding 9): what a turn that came from Telegram is judged and asked by. Passed to the
    // foreground facade of THAT turn only, so it follows the turn and not a bridge-wide flag: a trust default
    // for Telegram never reaches work that is not part of the turn, and an MCP grant made in the shell never
    // lets an MCP `use_tool` skip the question there.
    const telegramTurnIo: TurnScopedIo = {
      requestApproval: trackApproval(requestApprovalForTelegramTurn),
      permissionMode: () => modeForTurn(true).mode,
      onAutoApproved: autoApprovedFor(true),
      mcpGrantsApply: () => false,
    };
    const hubTurnIo: TurnScopedIo = {
      requestApproval: trackApproval(async (tool, input, meta) =>
        meta === undefined ? false : requestApprovalLocally(tool, input, { ...meta, hookAsk: true })),
      permissionMode: () => "ask",
      mcpGrantsApply: () => false,
    };
    // `origin`: what started the turn, for a Hub that asks (`shellTurnOrigin`).
    let hubTurn: { token: ForegroundOperationToken; id: string; preview: string; origin: LiveShellTurnOrigin } | undefined;
    const currentHubTurn = (): string | undefined =>
      hubTurn !== undefined && foregroundOperation.accepts(hubTurn.token) ? hubTurn.id : undefined;

    // Definite assignment: every control-flow path calls `applyOpened` before
    // paint/save; `!` satisfies TS2454 (assignments inside nested closures are
    // invisible to control-flow analysis).
    let liveSession!: SessionHandle;
    // Session sync notices for the open session. Subscribed once the shell takes input; until then a switch has nothing to refresh.
    const sessionSyncNotices = sessionSyncNoticesSlot();
    // Set while a turn of the open session runs, so nothing copies its files mid-turn (hub-session-sync 5.2).
    const turnMark = sessionTurnMarker();
    // The Hub copy of the open session, asked on a timer by the Hub share and the remote-control heartbeat. Its
    // record changes only when an upload writes it (this process or `keryx sessions sync` in another), so it is
    // read again only when the record's file changed, or the open session did.
    const storedCopyOfOpenSession = cachedByFile(
      () => joinPath(liveSession.dir, SESSION_SYNC_STATE_FILE),
      () => storedCopyOf(liveSession.dir),
    );
    let history: NormalizedMessage[] = [];
    let archive: NormalizedMessage[] = [];
    const nativeHistory = (): readonly NormalizedMessage[] => archive.length > 0 ? archive : history;
    // Flow 399: the live session was opened with `-r`/`-c`/`/resume` (not started fresh). The
    // topic's automatic history restore reads it when remote control creates a new topic.
    let sessionResumed = false;
    let nextArchiveIndex = 0;
    let refreshRewindSidebar: () => void = () => {};
    let sessionPersistTimer: ReturnType<typeof setTimeout> | undefined;
    const sideQueue: { question: string; displayQuestion: string }[] = [];
    let sideSessionAbort = new AbortController();
    /**
     * SLATE-5 open/close wiring (parity with `runAgentRepl` in
     * `src/commands/shell.ts`) — a fresh, never-opened ref per live session
     * dir, reassigned on every session switch through `bindSlateToLiveSession`.
     * The TUI always has a live session (no sessions-off path here, unlike the
     * REPL), so this is unconditional once `liveSession` is set below.
     */
    const bindSlateToLiveSession = (): void => {
      slateSession = freshSlateSessionRef(liveSession.dir, sessionCwd);
      void executionPlanPanel.refresh();
    };

    /**
     * Flow 267: `agent.ts`'s round-loop guard already ran `compactMessages`
     * itself and spliced the result into `history` IN PLACE before this
     * fires (see `AgentDeps.onContextCompaction`'s doc comment) — this
     * mirrors the `/compact` command handler further below: persist the SAME
     * bookkeeping (`compactCount`, `archive.jsonl`, `context.jsonl`) via
     * `persistCompacted` (the extracted core `compactSession` itself now
     * calls) rather than running compaction a second time, then reset
     * `nextArchiveIndex` so later turns keep syncing `archive` from the new,
     * shorter `history`. A system-stream line replaces a silent swap so the
     * operator sees WHY the transcript just shrank.
     */
    const onContextCompaction = (r: {
      removed: number;
      context: NormalizedMessage[];
      estimate: number;
      kind?: "compact" | "prune";
    }): void => {
      // Flow 387 review r2 F-024: re-point the archive cursor FIRST, before the lease early
      // return — `history` is already shorter, so a stale cursor would skip later messages.
      nextArchiveIndex = history.length;
      if (!sessionLease.canPersist()) {
        return; // review F1: another shell has this session now
      }
      if (r.kind === "prune") {
        // Flow 387 T18: old tool exchanges were collapsed — not a compaction.
        // The archive already holds the originals (synced before the change);
        // persist the shorter context (the cursor was re-pointed above).
        liveSession = persistHistory(liveSession, history, {
          archive,
          provider: currentSel.provider,
          model: currentSel.model,
        });
        return;
      }
      const persisted = persistCompacted(liveSession, r.context, archive, {
        provider: currentSel.provider,
        model: currentSel.model,
      });
      liveSession = persisted.handle;
      paintSessionHeader();
      io.onSystem?.(`context ${Math.round(agentCompactAt(deps) * 100)}% of window — compacted ${r.removed} messages\n`);
    };
    // Flow 267: attach the callback above to the deps this session already
    // built (`onContextCompaction` needs `history`/`archive`/`liveSession`,
    // declared above it — a plain reassignment here, not a merge at the
    // original `makeAgentDeps` call site, which runs before those exist).
    deps = { ...deps, onContextCompaction };
    liveDeps = deps;

    /**
     * The empty-transcript wordmark's lifecycle (flow 270 AC10; flow 277 P2:
     * `createSplashLifecycle`, `./boot-animation.ts`). Assigned once, right
     * after the startup session's history length is known (below); every
     * call to `applyOpened` above that point (during startup) is a safe
     * no-op through the optional chain, exactly as the bare
     * `removeSplash?.()` this replaced was before its own assignment.
     */
    let splash: SplashLifecycle | undefined = undefined;

    // Flow 376: a topic belongs to the session it was registered for. Switching the live
    // session (`/new`, `/resume`, the startup picker) turns remote control off first, so the
    // history interval closes on the session that opened it. A no-op while it is off.
    const stopRemoteForSessionSwitch = (): void => {
      void closeHubShare();
      remoteQueue.stopRemoteForSessionSwitch();
    };

    const invalidateForegroundSession = (): void => {
      foregroundOperation.invalidateSession();
      usageTracker = createUsageTracker();
      usageTurnOpen = false;
      chrome.repaintStatus();
      io.resetStream();
      blockIo.resetReasoningLiveState();
      // Not `forceHandoff.clear()`: a forced line has already been taken out of
      // the visible queue, so clearing the handoff on `/new`, `/clear` or
      // `/resume` deleted the operator's message. Give the parked lines back to
      // the queue; the waiter that owns the handoff then finds it empty and adds
      // nothing twice.
      const parked = forceHandoff.drainPending();
      if (parked.length > 0) {
        turnLoop.replaceQueue([...parked, ...turnLoop.queue]);
        paintMainQueue();
        io.onSystem?.(
          parked.length === 1
            ? "◇ the forced line is back in the main queue.\n"
            : `◇ ${parked.length} forced lines are back in the main queue.\n`,
        );
      }
      suggestionGate.cancel();
      if (sessionPersistTimer !== undefined) {
        clearTimeout(sessionPersistTimer);
        sessionPersistTimer = undefined;
      }
    };

    const applyOpened = (
      opened: {
        handle: SessionHandle;
        history: NormalizedMessage[];
        archive: NormalizedMessage[];
        resumed: boolean;
      },
    ): void => {
      if (opened.history.length > 0) {
        splash?.removeIfShown();
      }
      invalidateForegroundSession();
      stopRemoteForSessionSwitch();
      liveSession = opened.handle;
      const entry = sessionEntryOf(opened.resumed);
      sessionResumed = entry.resumed;
      if (remoteBridge?.keepingTopic === true) remoteBridge.sessionEntered(entry.kind);
      // A new/resumed conversation is a new trust boundary within this shell.
      io.trustedMcpTools?.clear();
      io.hcLaunchGrants?.clear();
      resetOperatorDenials();
      history = opened.history;
      archive = opened.archive.length > 0 ? [...opened.archive] : [...opened.history];
      // A history that enters this running shell may carry the shell's own control nonce (it leaves the
      // machine inside uploaded lines), so it is scrubbed before any line of it can reach the model. A scrubbed
      // line differs from the stored one: the next checkpoint rewrites it, and a synced session is then sent
      // whole again (a replace upload). That is the price of never storing a line the shell would trust.
      history = scrubControlNonceFromHistory(history, deps.controlNonce);
      archive = scrubControlNonceFromHistory(archive, deps.controlNonce);
      nextArchiveIndex = history.length;
      refreshRewindSidebar();
      // Flow 273 (specification §6.2, AC8): every path that lands here — the
      // startup picker (fork/view/cancel included) and `/resume` — is a live
      // session switch. Undefined before the bus has joined (every startup
      // call), so this is a safe no-op until then.
      void liveBus?.setSession(opened.handle.summary.id).catch(() => {}); // review r1 F10: setSession never throws, but never trust that from the call site either
      // Another session is the open one: print the sync problem it has, if any, when it was not printed yet.
      sessionSyncNotices.sessionChanged();
    };

    const pickRecentSession = async (signal?: AbortSignal): Promise<SessionSummary | undefined> => {
      const rows = listSessions(sessionCwd);
      chrome.hideMenu(); // hide the dropdown AND release menuNav before the dock takes over
      // Flow 534 (hub-session-sync specification 5.4.2): the switcher opens at once with the local rows, and the
      // "From Hub" group joins it when the Hub answers; a chosen Hub row is restored as a new local session first.
      // Nothing is awaited before the switcher is up, and `signal` ends the wait and the restore (`hub-session-switch.ts`).
      const pickId = await chooseSessionWithHub({
        checkout: hubPickerCheckout(sessionCwd),
        localCount: rows.length,
        ...(signal !== undefined ? { signal } : {}),
        openSwitcher: (hubGroup) => chrome.withOverlay(() => pickSessionInTui(otui, chrome, rows, leaseState, signal, hubGroup)),
        guard: chrome.withOverlay,
        askRepositoryMismatch: async (question) =>
          (await showComposerChoice(otui, r, chrome.dock, { ...repositoryMismatchChoice(question), ...(signal !== undefined ? { signal } : {}) })) === RESTORE_ANYWAY_CHOICE,
        isModelConfigured: hubRestoreModelCheck(),
        focusComposer: () => { input.focus(); },
        notify: (text) => { io.onSystem?.(text); },
      });
      if (pickId === undefined) return undefined;
      const found = findSession(sessionCwd, pickId);
      if (found === undefined) {
        io.onSystem?.("Session not found in this project.\n");
        return undefined;
      }
      return found;
    };

    // Flow 271 (specification §6.1, §6.2): every open is leased, through the one
    // holder. `switchTo` takes the target's lease first and only then releases
    // the current one, so a refused target leaves the current session held.
    const leasedOpen = (
      target: { continueLast?: boolean; resumeId?: string; fork?: boolean; takeOver?: boolean } = {},
    ): ReturnType<typeof openLeasedSession> =>
      sessionLease.switchTo(() =>
        openLeasedSession({
          cwd: sessionCwd,
          ...target,
          provider: currentSel.provider,
          model: currentSel.model,
        }),
      );
    // `● live` / `◌ stale` on the picker rows (AC4).
    const leaseState = leaseStateLookup(sessionCwd);

    const showSessionPreview = (): void => {
      appendConversationPreview(otui, chrome, nativeHistory());
    };

    /** The transcript lines an opened session announces: skipped, degraded, resumed. */
    const showOpenedNotes = (opened: ReturnType<typeof openLeasedSession>): void => {
      if (opened.skipped !== undefined) {
        // `-c` passed over a session another shell holds (§6.1, AC1).
        transcript.add(
          new otui.TextRenderable(r, {
            id: `sessskip${uid++}`,
            content: otui.t`${roleChunk(otui, "attention", describeSkippedSession(opened.skipped).replace(/\n+$/, ""))}`,
            marginTop: 1,
          }),
        );
      }
      if (opened.archiveDegraded !== undefined) {
        transcript.add(
          new otui.TextRenderable(r, {
            id: `sessdeg${uid++}`,
            content: otui.t`${roleChunk(otui, "attention", `archive unavailable — resumed from the active context (${opened.archiveDegraded})`)}`,
            marginTop: 1,
          }),
        );
      }
      if (opened.resumed) {
        transcript.add(
          new otui.TextRenderable(r, {
            id: `sess${uid++}`,
            content: otui.t`${dimChunk(otui, 
              `session ${shortSessionId(liveSession.summary.id)} · ${liveSession.summary.title} · ctx ${history.length} · archive ${archive.length}`,
            )}`,
            marginTop: 1,
          }),
        );
        showSessionPreview();
      }
    };

    /** Set when the operator cancels at the held-session choice: no session is opened. */
    let startupCancelled = false;
    /** Set when "view" rendered a held session read-only; the splash would cover it. */
    let viewedReadOnly = false;
    try {
      if (opts.session?.pickOnStart === true && opts.session.resumeId === undefined) {
        const rows = listSessions(sessionCwd).slice(0, 12);
        if (rows.length === 0) {
          applyOpened(leasedOpen());
        } else {
          chrome.hideMenu(); // hide the dropdown AND release menuNav before the dock takes over
          const pickId = await showComposerChoice(otui, r, chrome.dock, {
            title: "Resume session (this project)",
            subtitle: "Esc = new session",
            cancelId: "__new__",
            options: startupSessionChoices(rows, leaseState),
          });
          input.focus();
          if (pickId === "__new__") {
            applyOpened(leasedOpen());
          } else {
            // A held pick throws `SessionLeasedError`: the catch below offers the choice.
            const opened = leasedOpen({ resumeId: pickId });
            applyOpened(opened);
            showOpenedNotes(opened);
          }
        }
      } else {
        const opened = leasedOpen({
          ...(opts.session?.continueLast === true ? { continueLast: true } : {}),
          ...(opts.session?.resumeId !== undefined ? { resumeId: opts.session.resumeId } : {}),
          ...(opts.session?.fork === true ? { fork: true } : {}),
          ...(opts.session?.takeOver === true ? { takeOver: true } : {}),
        });
        applyOpened(opened);
        showOpenedNotes(opened);
      }
    } catch (cause) {
      let failure: unknown = cause;
      if (cause instanceof SessionLeasedError) {
        // Another shell holds the session (§6.1, AC3): fork (default), view,
        // cancel, and take over only when the holder is stale. Never a silent
        // new session.
        try {
          const outcome = await resolveLeasedStartup(cause, {
            choose: async (error) => {
              chrome.hideMenu();
              const request = leasedChoiceRequest(error);
              const id = await journaledPick(
                sessionCwd,
                {
                  source: DECISION_SOURCES.sessionLease,
                  question: request.title,
                  recommendationReason: "Forking keeps the original session intact for the shell that holds it.",
                  cancelId: request.cancelId,
                  options: request.options,
                },
                (options, dismissId) => showComposerChoice(otui, r, chrome.dock, { ...request, options, cancelId: dismissId }),
              );
              input.focus();
              return toLeasedChoice(error, id);
            },
            open: (target) => leasedOpen(target),
            exportSession: (sessionId) => exportSessionMarkdown(sessionCwd, sessionId),
            showReadOnly: (markdown) => {
              viewedReadOnly = true;
              transcript.add(
                new otui.TextRenderable(r, {
                  id: `sessview${uid++}`,
                  content: otui.t`${dimChunk(otui, `${markdown.replace(/\n+$/, "")}\n\n— read-only view; a new session starts below —`)}`,
                  marginTop: 1,
                }),
              );
            },
            notice: (text) => {
              transcript.add(
                new otui.TextRenderable(r, {
                  id: `sesslease${uid++}`,
                  content: otui.t`${roleChunk(otui, "attention", text)}`,
                  marginTop: 1,
                }),
              );
            },
          });
          if (outcome.kind === "cancelled") {
            startupCancelled = true;
          } else {
            applyOpened(outcome.opened);
            showOpenedNotes(outcome.opened);
          }
          failure = undefined;
        } catch (leaseCause) {
          failure = leaseCause;
        }
      }
      if (failure !== undefined) {
        transcript.add(
          new otui.TextRenderable(r, {
            id: `sesserr${uid++}`,
            content: otui.t`${roleChunk(otui, "error", failure instanceof Error ? failure.message : String(failure))}`,
            marginTop: 1,
          }),
        );
        applyOpened(leasedOpen());
      }
    }
    if (startupCancelled) {
      // Cancel exits cleanly without opening any session (AC3): the same
      // teardown `/exit` performs, with nothing to save or release.
      r.off("theme_mode", onThemeMode);
      r.destroy();
      await done;
      return true;
    }
    bindSlateToLiveSession();
    splash = createSplashLifecycle({
      mount: () => mountEmptyTranscriptSplash(otui, r, transcript),
      initialHistoryLength: history.length,
    });
    // A positional prompt (flow 481: `runLine(initialPrompt, …)` below) and the read-only view both
    // remove the splash in this same synchronous run, before any frame could draw what it holds.
    // Startup notices then go to the transcript, never into a splash nobody will see.
    const splashRemovedBeforeFirstFrame = viewedReadOnly || opts.takeInitialPrompt !== undefined;
    /**
     * A STARTUP notice that belongs to the splash while one is up. With a
     * positional prompt or the read-only view no splash survives to its first
     * frame (`splashRemovedBeforeFirstFrame`), so the notice goes to the
     * transcript instead.
     *
     * On a genuinely empty transcript a system line added to the transcript is
     * full-width by construction, so it can never be centred there and lands
     * flush left under the wordmark — the reported defect. `addStatusIfShown`
     * paints it inside the splash instead, and reports `false` when there is no
     * splash (the session opened with history, or the first operator line
     * already tore it down), in which case the ordinary transcript line IS the
     * right home for it. Used for the startup notices only: a mid-session
     * message has a transcript to belong to.
     */
    const announceStartupNotice = (text: string): void => {
      if (splashRemovedBeforeFirstFrame || splash?.addStatusIfShown(text) !== true) {
        io.onSystem?.(`${text}\n`);
      }
    };
    // R700-01: untrusted/changed project hooks, a hook-config load failure,
    // or a tighten-only gate warning/banner — announced on EVERY interactive
    // session start, every time (never behind a debug flag, never
    // suppressed after the first session). One `announceStartupNotice` call
    // per line rather than one call with embedded newlines, because
    // `addStatusIfShown`'s splash status area is proven to render one line
    // reliably; a multi-line block risks being clipped or shown as one
    // truncated line there.
    // `takeNotices()` (R700-01 fix, flow 319) consumes these lines at most
    // once across the whole process — if this same `ShellHookContext` later
    // reaches `commands/shell.ts`'s readline fallback (an unrelated failure
    // below falls through to it), that branch's own print loop sees an
    // already-emptied notice list instead of repeating every line.
    for (const line of liveDeps?.hooks?.takeNotices?.() ?? liveDeps?.hooks?.notices ?? []) announceStartupNotice(line);
    if (viewedReadOnly) {
      // The wordmark would sit under the read-only view it just rendered.
      splash.removeIfShown();
    }
    // Flow 309 (AC6): a provider that fails at startup is surfaced ONCE, as a
    // non-blocking notice — never a modal, never something the operator must
    // dismiss before the composer is usable. `providerCatalogReady` was
    // already dispatched (background, non-blocking) during the earlier
    // loading phase; this only reacts once it resolves, whenever that is —
    // attached here (after `announceStartupNotice` exists) rather than at the
    // dispatch site, since a fresh cache can resolve on the very next
    // microtask and `announceStartupNotice` is not safe to reference before
    // this point in the function.
    void providerCatalogReady.then((catalog) => {
      // Same guard as the bus-join callbacks below (`isDestroyed: () =>
      // destroyed`): this shell may already be torn down by the time the
      // catalog refresh resolves — a slow/timed-out provider probe racing
      // Esc/exit — and painting into a destroyed surface is a use-after-free
      // of whatever `announceStartupNotice`/`splash`/`io` now point at.
      if (destroyed) return;
      for (const entry of Object.values(catalog.providers)) {
        if (entry.status === "auth-failed" || entry.status === "unreachable" || entry.status === "timeout") {
          announceStartupNotice(`${entry.label ?? entry.name}: ${describeCatalogStatus(entry.status)} — /connect to fix`);
        }
      }
    });
    void refreshWorkspaceSidebar(); // resumed session may already have a bound workspace
    void refreshReviewSidebar(); // project-wide, independent of this session's own workspace

    // Flow 273 (agent bus P2, T7; specification §5.1): join right after the
    // leased startup open succeeds. Fire-and-forget, like the two sidebar
    // refreshes above — a bus error must never break the TUI (`joinBus`
    // itself never throws; this `catch` is only for something failing before
    // that, e.g. resolving the bus root).
    void (async () => {
      try {
        // Flow 277 (P2): the onEvent/onPeers bodies used to be inline here,
        // pinned by `tui-bus.test.ts` slicing this file's text into windows
        // and comparing character offsets (see
        // docs/requirements/keryx-shell-split/audits-tui-other.md, "flow 274
        // T7 — TUI bus delivery wiring"). `buildBusJoinCallbacks`
        // (`./bus-join.ts`) is that logic, unit-tested directly in
        // `bus-join.test.ts` against fake deps — every field below is a
        // function so the callbacks still read the CURRENT value of each
        // mutable local (e.g. `busWakeController`, assigned only much later
        // in this closure) exactly as the inline version did.
        const { onEvent, onPeers } = buildBusJoinCallbacks({
          isDestroyed: () => destroyed,
          onSystemLine: (line) => io.onSystem?.(line),
          pushToInbox: (event) => busInbox.push(event),
          markDelivered: () => {
            busPollDeliveredEvent = true;
          },
          setFleetPeers: (peers) => {
            busFleetPeers = peers;
          },
          paintFleet,
          onInboxSizeObserved: () => busDropNotifier.onInboxSizeObserved(busInbox.size),
          paintHoldBanner,
          onLeaseHoldPoll: () => leaseHoldController?.onPoll(),
          onBusWakePoll: (delivered) => busWakeController?.onPoll(delivered),
          getDelivered: () => busPollDeliveredEvent,
          resetDelivered: () => {
            busPollDeliveredEvent = false;
          },
        });
        const joined = await joinBus({
          cwd: sessionCwd,
          sessionId: liveSession.summary.id,
          surface: "tui",
          ...(opts.session?.busName !== undefined ? { requestedName: opts.session.busName } : {}),
          shellConfig: loadShellConfig(),
          env: process.env,
          // review r1 F2: a getter, read at every use (join, each heartbeat,
          // `rename`, `setSession`) — never a value captured once. `/new`
          // swaps `sessionLease.current` to a fresh lease handle; a captured
          // value would keep refreshing the OLD, already-released one and
          // leave the new lease's name null forever.
          sessionLease: () => sessionLease.current,
          status: () => ({
            status: herdrStateFor(lastMainAgentStatus),
            activity: lastMainAgentDetail ?? liveSession.summary.title,
          }),
          onError: makeBusErrorReporter((line) => io.onSystem?.(`${line}\n`)),
          onEvent,
          onPeers,
        });
        if ("disabled" in joined) {
          announceStartupNotice(`bus: off (${joined.disabled})`);
          return;
        }
        // review r1 F6: `decideJoinAdoption` (`./bus-join.ts`) is the pure
        // decision — Ctrl+C landing while this join was still in flight must
        // leave the resolved client immediately rather than adopt it for a
        // renderer that is already gone. The `disabled` branch above already
        // returned, so `disabled: false` here always reflects that.
        if (decideJoinAdoption({ destroyed, disabled: false }) === "leave") {
          joined.leave();
          return;
        }
        liveBus = joined;
        // review r1 F6/F10: a session switch (`/new`, `/resume`, the startup
        // picker) that lands DURING this await calls `liveBus?.setSession`
        // while `liveBus` is still undefined — a safe no-op at the time, but
        // one that leaves the freshly-joined client on its ORIGINAL
        // `sessionId` forever unless it is resynced here, right after
        // `liveBus` is finally assigned, so the switch history lands.
        void joined.setSession(liveSession.summary.id).catch(() => {});
        const renamedNote = joined.nameWasTaken ? " (requested name was taken; renamed)" : "";
        // See `announceStartupNotice`: on an empty transcript this lands inside
        // the splash, centred with the wordmark.
        announceStartupNotice(`bus: joined as @${joined.name} · ${joined.peers().length} peers${renamedNote}`);
        // Flow 274 (agent bus P3, T6/T7 contract): the FIRST `makeAgentDeps`
        // call (well above) necessarily ran before this join settled, so its
        // `busClientRef.client()` read `undefined` and its `systemInstruction`/
        // `tools` cannot yet name `bus_list`/`bus_send` or the conduct block
        // (`AgentInstructionContext.busJoined`). One rebuild, right here,
        // right after the join actually succeeds, folds those in — the same
        // full-rebuild shape `/model`/`/connect` already use below, so a
        // turn already in flight keeps running against the OLD `deps` object
        // (this only replaces the closed-over reference for the NEXT turn).
        //
        // review r1 F7: `currentSel` is captured BEFORE this await as
        // `selAtJoin`, and re-read AFTER it resolves. `switchTo` (below)
        // reassigns `currentSel` synchronously, before its own await, so a
        // `/model`/`/connect` that lands while THIS call is in flight can
        // finish first and set `deps` to the NEW selection's build. Replacing
        // `deps` wholesale here — built for the OLD `selAtJoin` — would
        // silently revert that switch. When a concurrent switch is detected,
        // only `busInbox`/`busAck` are folded onto whatever `deps` currently
        // is; the provider/tools this call resolved for the now-superseded
        // selection are discarded.
        const selAtJoin = currentSel;
        const joinedAgentDeps = await opts.makeAgentDeps(selAtJoin, liveSlateSession, busClientRef);
        deps =
          currentSel === selAtJoin
            ? {
                ...joinedAgentDeps,
                onContextCompaction,
                busInbox,
                busAck: (events) => joined.ack(events),
                // Flow 275 T7 (specification §4.4, agent-protocol.md §2): the
                // SAME live lease view the hold/banner logic reads, so the
                // agent's own `publishLease` gate (T6, `commands/agent.ts`)
                // sees the identical state as the operator surface.
                busLeases: busLeasesFromClient(joined),
              }
            : {
                // A concurrent `/model`/`/connect` already replaced `deps` —
                // keep its provider/tools, only fold the bus wiring on.
                ...deps,
                busInbox,
                busAck: (events) => joined.ack(events),
                busLeases: busLeasesFromClient(joined),
              };
        liveDeps = deps;
      } catch (error) {
        announceStartupNotice(`bus: off (${error instanceof Error ? error.message : String(error)}`);
      }
    })();

    const paintSessionHeader = (): void => {
      const label = `${currentSel.provider}/${currentSel.model}`;
      const sid = shortSessionId(liveSession.summary.id);
      const title =
        liveSession.summary.title.length > 24
          ? `${liveSession.summary.title.slice(0, 21)}…`
          : liveSession.summary.title;
      const cx = liveSession.summary.compactCount > 0 ? ` · c×${liveSession.summary.compactCount}` : "";
      chrome.setTitle(`keryx · ${title} · ${sid}${cx} · ${label}`);
    };

    // Review F1: the one guard in front of every session write in this shell
    // (`saveSession`, both compactions). Once another shell takes the lease,
    // nothing more is written here, the slate ref is dropped (so tools record
    // no slate touches into the session), and the operator is told once.
    sessionLease.onLost((message) => {
      // The loss itself is journaled by the lease watcher; whether a turn was running is ring context.
      callDiagnostics.record(`session lease lost turn_active=${foregroundOperation.isActive}`);
      foregroundOperation.cancel(SESSION_LEASE_LOST_REASON);
      // Flow 271 R3-1: detach the ref itself, not only this variable. A turn or
      // a `/goal --auto` loop that is already running holds the same object,
      // and every slate write through a detached ref refuses.
      void closeHubShare();
      detachSlateSession(slateSession);
      slateSession = undefined;
      if (sessionPersistTimer !== undefined) {
        clearTimeout(sessionPersistTimer);
        sessionPersistTimer = undefined;
      }
      io.onSystem?.(message);
    });
    const saveSession = (paint = true): void => {
      if (!sessionLease.canPersist()) {
        const kept = sessionLease.saveRefused({
          source: liveSession, context: history, archive, provider: currentSel.provider, model: currentSel.model,
        });
        // `paint` is false on the exit path, where the renderer may be gone: the line goes to the terminal.
        if (kept !== undefined) {
          if (paint) io.onSystem?.(kept);
          else process.stderr.write(kept);
        }
        return;
      }
      liveSession = persistHistory(liveSession, history, {
        archive,
        provider: currentSel.provider,
        model: currentSel.model,
      });
      if (paint) paintSessionHeader();
    };

    const syncArchive = (): void => {
      while (nextArchiveIndex < history.length) {
        const message = history[nextArchiveIndex];
        if (message !== undefined) {
          archive.push(message);
        }
        nextArchiveIndex += 1;
      }
    };
    const flushSessionCheckpoint = (paint = true): void => {
      if (sessionPersistTimer !== undefined) {
        clearTimeout(sessionPersistTimer);
        sessionPersistTimer = undefined;
      }
      syncArchive();
      saveSession(paint);
    };

    const preservationAbort = new AbortController();
    const sessionSwitches = new SessionSwitchOwner();
    const stateExports = startShellStateExports({
      getSession: () => sessionLease.canPersist()
        ? { cwd: sessionCwd, dir: liveSession.dir, sessionId: liveSession.summary.id, messages: [...archive, ...history] } : undefined,
    });
    finalizeShell = createShellFinalizer({
      stop: async () => {
        preservationAbort.abort();
        foregroundOperation.cancel("shell exit");
        foregroundOperation.dispose();
        await sessionSwitches.stop();
        await foregroundOperation.settled();
        await stateExports.stop();
      },
      checkpoint: () => {
        // The renderer may already be destroyed on the exit path; painting then throws and fails the save.
        flushSessionCheckpoint(false);
        if (!sessionLease.canPersist()) throw new Error("session ownership lost");
      },
      preserve: async () => {
        await closeSlateSession(slateSession, mintTimestampAttemptId);
      },
      cleanup: async (signal) => {
        if (sessionLease.canPersist()) {
          await replayPreservationOutbox({ cwd: sessionCwd, dir: liveSession.dir, signal, deadline: Date.now() + 2_000 });
        }
        signal.throwIfAborted();
        await liveDeps?.sweepBackgroundJobs?.();
        signal.throwIfAborted();
        liveJobs?.removeAll();
        if (liveDeps?.hooks !== undefined) {
          const hooks = liveDeps.hooks;
          await hooks.runtime.fire("SessionEnd", { sessionId: hooks.sessionId, runId: hooks.runId, endReason: "shell-exit" });
        }
      },
      release: () => {
        if (sessionLease.canPersist()) emitSessionSyncSignal({ type: "session-finalized", handle: liveSession, surface: "shell-tui", interactive: true });
        detachSlateSession(slateSession);
        if (sessionPersistTimer !== undefined) clearTimeout(sessionPersistTimer);
        leaveBusThenRelease({ leaveBus: () => liveBus?.leave(), releaseLease: () => sessionLease.release() });
      },
      progress: (stage) => {
        if (stage === "failed") process.exitCode = 1;
        process.stderr.write(`${preservationProgress(stage)}\n`);
      },
    });
    if (sessionLease.canPersist()) {
      try {
        const replay = await replayProjectPreservationOutboxes({ cwd: sessionCwd, dir: liveSession.dir, signal: preservationAbort.signal });
        if (replay.proposed + replay.deferred > 0) process.stderr.write(`keryx: preserved evidence: ${replay.proposed} proposed, ${replay.deferred} deferred (not accepted memory).\n`);
      } catch { /* an unreadable sessions root must not keep the lease held or end the shell */ }
    }
    if (foregroundOperation.isDisposed) return false;
    io.onHistoryChange = (kind) => {
      if (foregroundOperation.isDisposed) return;
      syncArchive();
      if (kind === "assistant_delta") {
        if (sessionPersistTimer === undefined) {
          sessionPersistTimer = setTimeout(() => {
            sessionPersistTimer = undefined;
            saveSession();
          }, 300);
        }
        return;
      }
      flushSessionCheckpoint();
    };
    // `/rewind`: per-turn file snapshots in a shadow repo under the session dir.
    const rewindRecorder = createRewindRecorder({
      workTree: sessionCwd,
      dir: () => joinPath(liveSession.dir, "rewind"),
      enabled: () => !rewindDisabledByEnv() && sessionLease.canPersist(),
      onError: (message) => io.onSystem?.(`${message}\n`),
    });
    io.beforeMutation = () => rewindRecorder.beforeMutation();
    refreshRewindSidebar = (): void => {
      clearTranscriptChildren(sbRewind);
      if (rewindDisabledByEnv()) return;
      const count = rewindRecorder.snapshotCount();
      if (count === 0) return;
      sbRewind.add(
        new otui.TextRenderable(r, {
          id: "sb-rewind-v",
          content: otui.t`${dimChunk(otui, `Rewind ${count}`)}`,
          onMouseDown: () => {
            showRewind();
          },
        }),
      );
    };
    refreshRewindSidebar();
    const resetSessionSurface = (): void => {
      closeHistory();
      sideQueue.length = 0;
      sideSessionAbort.abort();
      sideSessionAbort = new AbortController();
      splash?.removeIfShown();
      nav.exit();
      chrome.stopBusy();
      io.resetStream();
      blockMount.clear();
      clearTranscriptChildren(transcript);
      chrome.scroll.scrollTop = 0;
      chrome.scroll.stickyScroll = true;
      fleet.clearMatching((w) => w.id !== MAIN_AGENT_ID);
      setMainAgent("queued", "ready");
      hasExactUsage = false;
      lastUsage = undefined;
      usage.resetUsage();
    };

    /**
     * `/new` and `/clear`: a fresh leased session (flow 271, §6.2). The new
     * session's lease is taken before the current one is released; if the open
     * fails, the current session stays open and held, and this returns false.
     */
    const preservedOpen = async (
      signal: AbortSignal,
      target: { resumeId?: string } = {},
    ): Promise<ReturnType<typeof openLeasedSession>> => {
      const outgoing = outgoingSessionGuard(() => sessionLease.canPersist());
      const assertCanSwitch = (): void => {
        outgoing.assertActive(signal);
        if (chrome.isBusy() || foregroundOperation.isActive) {
          throw new Error("The main agent is busy. Wait for the turn to finish.");
        }
      };
      assertCanSwitch();
      const opened = await switchPreservedSession(sessionLease.current, () => openLeasedSession({
        cwd: sessionCwd, ...target, provider: currentSel.provider, model: currentSel.model,
      }), async () => {
        flushSessionCheckpoint();
        if (outgoing.owned) await closeSlateSession(slateSession, mintTimestampAttemptId);
        assertCanSwitch();
        // Last: nothing above can refuse the switch any more, and the outgoing session gets no later turn (`/new`, `/clear`, resume).
        if (sessionLease.canPersist()) emitSessionSyncSignal({ type: "session-finalized", handle: liveSession, surface: "shell-tui", interactive: true });
      });
      sessionLease.hold(opened.lease);
      return opened;
    };

    // Keep the outgoing session idle until its Slate, lease and visible surface have all
    // transferred. A foreground turn must not start after the outgoing Slate begins closing.
    const withSessionTransfer = (action: () => Promise<void>): Promise<void> => {
      sessionTransferInProgress = true;
      const work = action().finally(() => { sessionTransferInProgress = false; });
      turnLoop.drain.detach(work);
      return work;
    };

    const startNewSession = async (signal: AbortSignal, note?: string): Promise<boolean> => {
      let opened: ReturnType<typeof openLeasedSession>;
      try {
        opened = await preservedOpen(signal);
      } catch (cause) {
        io.onSystem?.(
          `Could not start a new session: ${cause instanceof Error ? cause.message : String(cause)}\n` +
            `Staying in the current session.\n`,
        );
        return false;
      }
      invalidateForegroundSession();
      resetSessionSurface();
      // A fresh session is a new trust boundary, like `applyOpened`'s.
      io.trustedMcpTools?.clear();
      io.hcLaunchGrants?.clear();
      resetOperatorDenials();
      stopRemoteForSessionSwitch();
      liveSession = opened.handle;
      sessionResumed = NEW_SESSION_ENTRY.resumed;
      if (remoteBridge?.keepingTopic === true) remoteBridge.sessionEntered(NEW_SESSION_ENTRY.kind);
      history = [];
      archive = [];
      nextArchiveIndex = 0;
      refreshRewindSidebar();
      // Flow 273 (specification §6.2, AC8): `/new` and `/clear` switch the
      // live session outside `applyOpened` (they reset the whole transcript
      // surface instead), so this is its own hook.
      void liveBus?.setSession(liveSession.summary.id).catch(() => {}); // review r1 F10
      paintSessionHeader();
      if (note !== undefined && note.length > 0) {
        io.onSystem?.(`${note}\n`);
      }
      sessionSyncNotices.sessionChanged();
      return true;
    };

    // `/resume` and `/sessions`. The Telegram topic's picker (flow 387, AC17) reaches the same body
    // with the chosen session passed explicitly, so there is one serialized resume path.
    const resumeSessionInteractive = async (target?: SessionSummary): Promise<void> => sessionSwitches.run(async (signal) => {
      const found = target ?? (await pickRecentSession(signal));
      if (signal.aborted) return;
      if (found === undefined) {
        return;
      }
      if (found.id === liveSession.summary.id) {
        io.onSystem?.("That session is already open.\n");
        return;
      }
      await withSessionTransfer(async () => {
        // Guarded, and deliberately NOT by falling back to a new session the way
        // the startup path does. The operator asked to resume a specific session;
        // losing the live one as a side effect of that request would be a second
        // failure on top of the first. Unguarded, the throw escaped an async
        // handler with no rejection boundary.
        //
        // Flow 271 (§6.2, AC6): the target's lease is taken before the current
        // one is released. A session another shell holds is refused here with the
        // lease error, which names the holder and `--fork`; the current session
        // and its lease stay exactly as they were.
        let opened: ReturnType<typeof openLeasedSession>;
        try {
          opened = await preservedOpen(signal, { resumeId: found.id });
        } catch (cause) {
          const hint =
            cause instanceof SessionLeasedError
              ? `To continue it in this shell, start one with: keryx shell -r ${shortSessionId(found.id)} --fork\n`
              : "";
          io.onSystem?.(
            `Could not resume ${shortSessionId(found.id)}: ${cause instanceof Error ? cause.message : String(cause)}\n` +
              hint +
              `Staying in the current session.\n`,
          );
          return;
        }
        resetSessionSurface();
        applyOpened(opened);
        // Outgoing history and Slate were preserved before ownership transfer.
        bindSlateToLiveSession();
        // After the rebind: it reads the bound workspace from the slate ref.
        void refreshWorkspaceSidebar(); // resumed session may already have a bound workspace
        paintSessionHeader();
        if (opened.archiveDegraded !== undefined) {
          io.onSystem?.(`Archive unavailable — resumed from the active context (${opened.archiveDegraded})\n`);
        }
        io.onSystem?.(
          `Resumed ${shortSessionId(liveSession.summary.id)} · ${liveSession.summary.title} (ctx ${history.length} · archive ${archive.length})\n`,
        );
        showSessionPreview();
      });
    });

    paintSessionHeader();

    // Widened to the full `KeypressEvent` shape (flow 305): `/routing`'s flat
    // model picker needs `ctrl`/`meta`/`preventDefault`/`stopPropagation` to
    // drive `mountFilterList`'s type-to-filter key handling, the same way
    // `pickModelInTui` already does when given a raw renderer/chrome. Every
    // existing consumer's narrower `{name, sequence}` handler still type-checks
    // against this (a handler that reads fewer fields than it is given).
    const inspectorKeys = { onKeypress: (handler: (key: KeypressEvent) => void) => onKeypress(r, (key) => handler(key)) };
    const inspectorCwd = (): string => opts.session?.cwd ?? liveSession.summary.projectPath;
    const showSessionInfo = (): void => {
      void (async () => {
        const cwd = inspectorCwd();
        const [workspaces, flows] = await Promise.all([loadInspectorWorkspaces(cwd), loadInspectorFlows(cwd)]);
        const limits = await loadSessionLimits({
          provider: currentSel.provider,
          model: currentSel.model,
          ...(currentSel.baseUrl !== undefined ? { baseUrl: currentSel.baseUrl } : {}),
        });
        // The probe above is for the rate limit and balance; the window is the loop's own.
        const shownLimits = withContextWindow(limits, agentContextWindow(deps));
        const snapshot = buildSessionInfoSnapshot({
          usageTable: formatUsageTable(usageTracker.snapshot()),
          summary: liveSession.summary,
          selection: currentSel,
          version: packageJson.version,
          usage: lastUsage,
          estimateTokens: estimateContextTokens(history),
          limits: shownLimits,
          modelProfileRows: loadModelProfileStatusRows({
            providerId: currentSel.provider,
            modelId: currentSel.model,
            contextWindow: shownLimits.contextWindow,
          }),
          sessionText: history.map((message) => message.content).join("\n"),
          workspaces,
          flows,
        });
        openSessionInfo(otui, chrome, {
          snapshot,
          copyText: (text) => r.copyToClipboardOSC52(text),
          toast: (message) => chrome.showToast(message),
          renderer: r,
          ...inspectorKeys,
        });
      })();
    };
    const showFlows = (initialTab?: "list" | "detail" | "ac"): void => {
      void (async () => {
        const cwd = inspectorCwd();
        const items = await loadInspectorFlows(cwd);
        openFlows(otui, chrome, {
          items,
          renderer: r,
          ...(initialTab !== undefined ? { initialTab } : {}),
          // Flow 328, AC7: `c` runs `keryx flow check-ac` for the selected
          // flow (advisory, never blocking). Item 4 review finding: on
          // success this reopens the modal on the AC tab with the freshly
          // cached markers, same as before; on FAILURE it returns `{error}`
          // instead, so the modal itself shows the error (in place, no
          // reopen) rather than only a terminal line the operator may
          // already have scrolled past.
          onRunCheck: async (item) => {
            io.onSystem?.(`Checking flow ${item.id} against its frozen acceptance criteria…\n`);
            try {
              await runCheckAc(cwd, item.id, {});
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              io.onSystem?.(`acceptance-criteria check failed: ${message}\n`);
              return { error: message };
            }
            showFlows("ac");
            return undefined;
          },
          ...inspectorKeys,
        });
      })();
    };
    const showProduct = (): void => {
      void openProduct(otui, chrome, { cwd: inspectorCwd(), renderer: r, ...inspectorKeys }).catch(() => {
        io.onSystem?.("The product index could not be used. Run `keryx product index`.\n");
      });
    };
    // Flow 396: `/permissions`. Bare: the modal. `list` and `remove <n|pattern>`: a line in the transcript.
    // A removal also leaves this shell's session set and refreshes the tamper fingerprint, so the rule stops
    // approving at once and the shell does not warn about a change it made itself.
    const permissionsChanged = (): void => {
      permissionsFingerprintAtStart = shellPermissionsFingerprint();
    };
    const showPermissions = (): void => {
      openPermissions(otui, chrome, {
        sessionAllow: sessionShellAllow,
        onChanged: permissionsChanged,
        onKeypress: (handler) => onKeypress(r, handler),
        renderer: r,
        inputBlocked: () => chrome.keyboardOwnedElsewhere(),
      });
    };
    const runPermissionsCommand = (line: string): void => {
      const rest = line.trim().slice(PERMISSIONS_COMMAND.length).trim();
      if (rest.length === 0) {
        showPermissions();
        return;
      }
      io.onSystem?.(permissionsSlashText(rest, { sessionAllow: sessionShellAllow, onChanged: permissionsChanged }));
    };
    // Flow 396: `/remote-policy`. The saved Telegram defaults, and this shell's copy of them. It never
    // touches `permissionMode` or `modeChangedThisSession`: `/mode` owns those.
    const runningTelegramPolicy = (): NonNullable<ReturnType<NonNullable<RemotePolicyDeps["running"]>>> | undefined => {
      const bridge = remoteBridge;
      if (bridge === undefined || !bridge.active) return undefined;
      return {
        defaultMode: bridge.configuredPermissionMode,
        runTimeoutMs: bridge.runTimeoutMs,
        approvalTimeoutMs: bridge.approvalTimeoutMs,
      };
    };
    const telegramModeInForce = (): string | undefined => (remoteBridge?.active === true ? formatModeInForce(modeNow()) : undefined);
    const remotePolicyDeps = (): RemotePolicyDeps => ({
      running: runningTelegramPolicy,
      inForce: telegramModeInForce,
      applyPolicy: (patch) => {
        remoteBridge?.applyPolicy(patch);
        paintModeRow();
        liveRemotePanel?.refresh();
      },
    });
    const telegramPosture = () => loadPosture({ running: runningTelegramPolicy, inForce: telegramModeInForce });
    const runRemotePolicyCommand = (line: string): void => {
      trackCommandWork(async () => io.onSystem?.(await remotePolicyText(line.trim().slice(REMOTE_POLICY_COMMAND.length), remotePolicyDeps())));
    };
    const showReviews = (): void => {
      void openReviews(otui, chrome, { cwd: inspectorCwd(), renderer: r, ...inspectorKeys })
        .then(() => liveReviewsPanel?.refresh())
        .catch(() => {
          io.onSystem?.("The managed reviews could not be read.\n");
        });
    };
    // Flow 376: `/remote-control`. Remote control is OFF until this command (or the modal's
    // `o` key) turns it on; nothing else starts it, `keryx shell -r/-c` included.
    const enableRemoteControl = async (name?: string): Promise<void> => {
      const bridge = remoteBridge;
      if (bridge === undefined) return;
      const result = await bridge.enable(name);
      if (result.ok) {
        io.onSystem?.(`◇ remote control on: topic "${result.name}". Lines sent there run here; closing the shell closes the topic, and its messages stay.\n`);
      } else {
        io.onSystem?.(`◇ remote control did not start: ${result.message}\n`);
      }
      liveRemotePanel?.refresh();
    };
    const disableRemoteControl = async (): Promise<void> => {
      const turnedOff = (await remoteBridge?.disable()) === true;
      io.onSystem?.(turnedOff ? "◇ remote control off: the topic is closed, and its messages stay.\n" : "◇ remote control is already off.\n");
      liveRemotePanel?.refresh();
    };
    // Flow 399: `/history [N]` (and the modal's `h`). One code path: the bridge posts and answers
    // with the one line to show when nothing went out (usage, empty history, remote control off).
    // Resolves with that line (undefined when messages went out); the sidebar is refreshed when it ends.
    const postHistoryFor = async (line: string): Promise<string | undefined> => {
      const bridge = remoteBridge;
      if (bridge === undefined) return "Remote control is not available in this shell.";
      try {
        return await bridge.historyForCommand(historyArgsOf(line));
      } catch {
        return "The history could not be posted.";
      } finally {
        liveRemotePanel?.refresh();
      }
    };
    const showHistory = (): void => {
      if (chrome.overlayActive() || sessionTransferInProgress) return;
      historyModal = openHistoryModal(otui, chrome, historySnapshot(archive, history.slice(nextArchiveIndex), liveSession.dir));
    };
    const runHistoryCommand = (line: string, source?: typeof TG_SOURCE | "hub"): void => {
      if (source !== TG_SOURCE) {
        showHistory();
        return;
      }
      void postHistoryFor(line).then((answer) => {
        if (answer !== undefined) io.onSystem?.(`◇ ${answer}\n`);
      });
    };
    // Flow 397 review L-1: an open /remote-control modal repaints when the bridge reports a change
    // (an approval confirmed or aged out), not only on the next keypress.
    const remoteModalListeners = new Set<() => void>();
    operatorCards.subscribe(() => {
      liveRemotePanel?.refresh();
      remoteModalListeners.forEach((listener) => listener());
    });
    const showRemoteControl = (): void => {
      openRemoteControl(otui, chrome, {
        getStatus: remoteStatus,
        getConfirmationLines: operatorCardLines,
        subscribeChange: (listener) => {
          remoteModalListeners.add(listener);
          return () => {
            remoteModalListeners.delete(listener);
          };
        },
        getPostureLines: () => {
          const posture = remoteBridge?.active === true ? telegramPosture() : undefined;
          return posture === undefined ? undefined : postureLines(posture);
        },
        onToggle: () => {
          void (remoteBridge?.active === true ? disableRemoteControl() : enableRemoteControl());
        },
        // The modal shows the answer itself (a line behind it would be unseen) and repaints when the posts end.
        onHistory: () => postHistoryFor(HISTORY_COMMAND),
        renderer: r,
        ...inspectorKeys,
      });
    };
    const runRemoteControlCommand = (line: string): void => {
      const request = parseRemoteControlArgs(line);
      if (request.action === "invalid") {
        io.onSystem?.(`${request.message}\n`);
      } else if (request.action === "status") {
        showRemoteControl();
      } else if (request.action === "off") {
        void disableRemoteControl();
      } else {
        void enableRemoteControl(request.name);
      }
    };
    // Flow 377: `/channels`. The modal talks to `keryx serve` through the client; the bot token
    // is typed into the modal's own hidden entry (never the composer) and goes to the token file.
    const showChannels = (): void => {
      openChannels(otui, chrome, {
        client: channelsClient,
        renderer: r,
        ...inspectorKeys,
        onPaste: (handler) => {
          r._internalKeyInput.onInternal("paste", handler);
          return () => r._internalKeyInput.offInternal("paste", handler);
        },
        inputBlocked: () => chrome.keyboardOwnedElsewhere(),
        onChanged: (next) => liveChannelsPanel?.update(next),
      });
    };
    const runChannelsCommand = (line: string): void => {
      const request = parseChannelsArgs(line);
      if (request.action === "invalid") {
        io.onSystem?.(`${request.message}\n`);
        return;
      }
      showChannels();
    };
    const showGame = (line: string): void => {
      const timeoutMatch = /\/game\s+(\d+)/.exec(line);
      openGamesModal(otui, chrome, {
        renderer: r,
        onModelCall: recordCallSpend,
        ...inspectorKeys,
        ...(timeoutMatch !== null ? { timeoutMs: Math.max(1, Number(timeoutMatch[1])) * 1000 } : {}),
      });
    };
    const showWorkspace = (): void => {
      void (async () => {
        const dir = liveSlateSession()?.dir;
        const workspaceId = dir !== undefined ? (await readSlate(dir).catch(() => undefined))?.workspaceId : undefined;
        if (workspaceId === undefined) {
          io.onSystem?.("No workspace bound to this session yet — the agent binds one automatically on its first real task.\n");
          return;
        }
        const cwd = inspectorCwd();
        const [workspace, slates] = await Promise.all([
          loadInspectorWorkspace(cwd, workspaceId),
          loadInspectorSlates(cwd, workspaceId),
        ]);
        if (workspace === undefined) {
          io.onSystem?.(`Workspace ${workspaceId} could not be loaded.\n`);
          return;
        }
        openWorkspace(otui, chrome, {
          workspace,
          slates,
          renderer: r,
          ...inspectorKeys,
        });
      })();
    };
    const showReview = (): void => {
      void (async () => {
        const cwd = inspectorCwd();
        const items = catchUpItems(await loadInspectorCatchUp(cwd));
        openReview(otui, chrome, {
          items,
          acceptProposal: (item) => acceptProposalViaShell(makeCommandRunner(cwd), item.workspaceId, item.proposalId),
          // `[s]`: the same accept, minted with `--acknowledge-security`. Without
          // it a `needs-approval` proposal (evidence that tripped the scanner)
          // could never be accepted from this modal at all, and with it wired
          // automatically Accept would silently acknowledge findings nobody read.
          acceptProposalWithAcknowledgement: (item) => acceptProposalViaShell(makeCommandRunner(cwd), item.workspaceId, item.proposalId, { acknowledgeSecurity: true }),
          declineProposal: (item) => declineProposalViaShell(makeCommandRunner(cwd), item.workspaceId, item.proposalId),
          onResolved: () => {
            void refreshReviewSidebar();
          },
          renderer: r,
          ...inspectorKeys,
        });
      })();
    };
    /** Flow 305 (AC4): `/routing` — the category -> model routing table modal. */
    const showRouting = (): void => {
      openRouting(otui, chrome, {
        cwd: inspectorCwd(),
        // Flow 327 (AC12) — the session's own provider/model, for the
        // `derived` layer (`deriveDefaultTable`, PRD §6.3 — derives from the
        // SESSION's current provider only).
        session: { providerId: currentSel.provider, modelId: currentSel.model },
        // Flow 468: an empty catalog cache falls back to the live detection `/model` uses.
        ...(opts.redetect !== undefined ? { redetect: opts.redetect } : {}),
        renderer: r,
        ...inspectorKeys,
      });
    };
    /** `/ci` (flow 306, AC12): failed CI runs/jobs of the current branch's PR, each with its triage. */
    const showCiTriage = (): void => {
      const cwd = inspectorCwd();
      openCiTriage(otui, chrome, {
        cwd,
        load: loadCiTriageList,
        // `runCiTriageForItem`'s `spawn`/`fetchFn` params sit before `signal` and
        // default when omitted — this wrapper keeps the modal's own
        // `(cwd, item, signal?)` contract without exposing those two.
        triage: (cwd, item, signal) => runCiTriageForItem(cwd, item, undefined, undefined, signal),
        renderer: r,
        inputBlocked: () => chrome.keyboardOwnedElsewhere(),
        ...inspectorKeys,
      });
    };
    /** `/conform` (flow 308, AC8): pick a reference document and a target, then walk its clauses. */
    const showConform = (): void => {
      const cwd = inspectorCwd();
      openConform(otui, chrome, {
        cwd,
        loadSetup: loadConformSetup,
        run: (cwd, refPath, target, signal) => runConformForTarget(cwd, refPath, target, signal),
        renderer: r,
        inputBlocked: () => chrome.keyboardOwnedElsewhere(),
        ...inspectorKeys,
      });
    };
    /** `/guard` (flow 329, AC4): this session's turn-guard history, newest first, with each entry's facts/probabilities/reason. */
    const showTurnGuard = (): void => {
      openTurnGuard(otui, chrome, {
        history: () => guardHistory,
        enabled: () => guardEnabled,
        onKeypress: (handler) => onKeypress(r, handler),
        renderer: r,
        inputBlocked: () => chrome.keyboardOwnedElsewhere(),
      });
    };
    /** `/rewind`: pick an earlier turn, choose files / history / both, confirm, apply. */
    const showRewind = (): void => {
      if (rewindDisabledByEnv()) {
        io.onSystem?.("Rewind is off (KERYX_REWIND=off), so no snapshots are recorded.\n");
        return;
      }
      if (chrome.isBusy() || foregroundOperation.isActive) {
        io.onSystem?.("Wait for the current turn to finish before rewinding.\n");
        return;
      }
      if (!sessionLease.canPersist()) {
        io.onSystem?.(`${REWIND_LEASE_REFUSAL}\n`);
        return;
      }
      openRewind(otui, chrome, {
        listings: () => rewindRecorder.describe(),
        apply: async ({ seq, mode }: { seq: number; mode: RewindMode }) => {
          syncArchive();
          const outcome = await applyRewind({
            recorder: rewindRecorder,
            seq,
            mode,
            history,
            archive,
            canPersist: () => sessionLease.canPersist(),
            persist: (nextHistory, nextArchive) => {
              liveSession = persistHistory(liveSession, nextHistory, {
                archive: nextArchive,
                provider: currentSel.provider,
                model: currentSel.model,
              });
            },
          });
          if (outcome.historyRewound) {
            nextArchiveIndex = history.length;
            io.onSystem?.("Conversation rewound. Earlier messages stay on screen but are no longer part of the context.\n");
          }
          if (outcome.filesRestored) io.onSystem?.("Files rewound. A pre-rewind snapshot is listed in /rewind.\n");
          refreshRewindSidebar();
          paintSessionHeader();
          return { ok: outcome.ok, lines: outcome.lines };
        },
        onKeypress: (handler) => onKeypress(r, handler),
        renderer: r,
        inputBlocked: () => chrome.keyboardOwnedElsewhere(),
      });
    };
    /** `/jevprofile` (flow 344): every `review.jev.*` key next to its measured verdict, with enter/space to toggle one key and `a` to apply the recommended profile. */
    const showJevProfile = (): void => {
      const cwd = inspectorCwd();
      void (async () => {
        try {
          let profile = await readJevProfileForShell(cwd);
          openJevProfile(otui, chrome, {
            current: () => profile,
            onToggle: async (key) => {
              await toggleJevProfileKeyForShell(cwd, key);
              profile = await readJevProfileForShell(cwd);
            },
            onApplyRecommended: async () => {
              await applyRecommendedJevProfileForShell(cwd);
              profile = await readJevProfileForShell(cwd);
            },
            onKeypress: (handler) => onKeypress(r, handler),
            renderer: r,
            inputBlocked: () => chrome.keyboardOwnedElsewhere(),
          });
        } catch (error) {
          io.onSystem?.(`/jevprofile: ${error instanceof Error ? error.message : String(error)}\n`);
        }
      })();
    };
    /** `/bus` with no arguments (specification §7.2): Peers/Leases/Log, a snapshot taken at open time. */
    const showBus = (): void => {
      if (liveBus === undefined) {
        io.onSystem?.("bus: off (not joined)\n");
        return;
      }
      const client = liveBus;
      void (async () => {
        try {
          const now = Date.now();
          const presence = await listPresence(client.root);
          const leases = await listActiveLeases(client.root, { now, holderLiveness: holderLivenessFrom(presence, { now }) });
          const { events } = await readEvents(client.root, await cursorAtStart(client.root));
          openBus(otui, chrome, {
            peers: client.peers(),
            leases,
            events,
            renderer: r,
            // Flow 275 T7 (specification §7.2): marks which leases apply to
            // THIS instance in the Leases tab (`formatBusLeasesLines`).
            selfInstanceId: client.instanceId,
            ...inspectorKeys,
          });
        } catch (error) {
          // review r1 F10: reading presence/leases/log for the modal must not
          // throw into the shell — report and leave the modal unopened.
          io.onSystem?.(`bus: ${error instanceof Error ? error.message : String(error)}\n`);
        }
      })();
    };
    /**
     * `/bus` subcommands (specification §7.2): `send`/the `@name` shorthand,
     * `ask`, `reply <id>` and `name <new>`, plus flow 275's
     * `pause`/`resume`/`override` (specification §4.3): creating, ending, or
     * releasing THIS instance from a pause lease, through
     * `BusClient.pause`/`resume`/`override` with origin `"operator"`. The
     * banner and the held/queued state repaint immediately after any of the
     * three succeed, rather than waiting up to one poll interval — an
     * operator who just typed `/bus resume` expects the queue to move NOW.
     */
    const runBusCommand = (line: string): void => {
      const parsed = parseBusCommand(line);
      if (parsed.kind === "error") {
        io.onSystem?.(`bus: ${parsed.reason}\n`);
        return;
      }
      if (parsed.kind === "modal") {
        showBus();
        return;
      }
      if (liveBus === undefined) {
        io.onSystem?.("bus: off (not joined)\n");
        return;
      }
      const client = liveBus;
      const reportRefusal = (error: unknown): void => {
        io.onSystem?.(`bus: ${error instanceof Error ? error.message : String(error)}\n`);
      };
      if (parsed.kind === "name") {
        void client
          .rename(parsed.name)
          .then(() => io.onSystem?.(`bus: renamed to @${client.name}\n`))
          .catch(reportRefusal);
        return;
      }
      if (parsed.kind === "reply") {
        // review r1 F4: `resolveRef`/`reply` (in `../bus/client`) resolve
        // `parsed.id` — a `#seq`, bare seq, or an id/short-id prefix — against
        // the client's own bounded store of rendered events, and address the
        // ORIGINAL sender's instance id even if they renamed since. No local
        // id→name map to keep in sync here any more.
        void client
          .reply(parsed.id, parsed.text)
          .then((result) => io.onSystem?.(`bus: sent (#${result.seq}) to ${result.event.toLabel}\n`))
          .catch(reportRefusal);
        return;
      }
      if (parsed.kind === "pause") {
        void client
          .pause(parsed.toLabel, parsed.scope, parsed.reason, parsed.ttlMs, "operator")
          .then((lease) => {
            io.onSystem?.(
              `bus: pause lease ${lease.leaseId.slice(0, 8)} created — ${lease.scope} → ${parsed.toLabel}\n`,
            );
            paintHoldBanner();
            leaseHoldController?.onPoll();
          })
          .catch(reportRefusal);
        return;
      }
      if (parsed.kind === "resume") {
        // Default (specification §7.2): this instance's OWN lease — at most
        // one can be active per holder (D-12/AC1), so the first is the only one.
        const leaseId = parsed.leaseId ?? client.leaseView().myLeases()[0]?.leaseId;
        if (leaseId === undefined) {
          io.onSystem?.("bus: no active lease held by this instance to resume\n");
          return;
        }
        void client
          .resume(leaseId, "operator")
          .then(() => {
            io.onSystem?.(`bus: lease ${leaseId.slice(0, 8)} resumed\n`);
            paintHoldBanner();
            leaseHoldController?.onPoll();
          })
          .catch(reportRefusal);
        return;
      }
      if (parsed.kind === "override") {
        // Default (specification §7.2): the `turns` lease currently holding
        // this instance — `heldBy()` is exactly that lease, or undefined.
        const leaseId = parsed.leaseId ?? client.leaseView().heldBy()?.leaseId;
        if (leaseId === undefined) {
          io.onSystem?.("bus: no lease is currently held against this instance\n");
          return;
        }
        void client
          .override(leaseId)
          .then(() => {
            io.onSystem?.(`bus: overrode lease ${leaseId.slice(0, 8)} — turns released for this instance\n`);
            paintHoldBanner();
            leaseHoldController?.onPoll();
          })
          .catch(reportRefusal);
        return;
      }
      // send | ask
      void client
        .send(parsed.toLabel, parsed.kind === "ask" ? "question" : "notice", parsed.text)
        .then((result) => io.onSystem?.(`bus: sent (#${result.seq}) to ${parsed.toLabel}\n`))
        .catch(reportRefusal);
    };
    /**
     * `/mcp` — the servers keryx CONNECTS TO.
     *
     * Reads the runtime if the session has one; otherwise the config
     * alone, and says which it did. A read-only view must not spawn
     * anything, so it never creates the runtime.
     */
    const runMcpTrustLine = (line: string): boolean => {
      const parsed = parseMcpTrustCommand(line);
      if (parsed === undefined) return false;
      const catalog = deps.mcpRuntime?.()?.catalog();
      const lines = runMcpTrustCommand(parsed, io.trustedMcpTools, catalogResolver(catalog), catalogTrustStaleness(catalog));
      io.onSystem?.(`${lines.join("\n")}\n`);
      return true;
    };
    const showMcpConsumer = (): void => {
      const cwd = inspectorCwd();
      const snapshot = () => {
        const live = deps.mcpRuntime?.();
        if (live === undefined) return undefined;
        const resolve = catalogResolver(live.catalog());
        const trustedByServer = new Map<string, number>();
        for (const fqn of io.trustedMcpTools?.keys() ?? []) {
          const server = resolve(fqn)?.server;
          if (server !== undefined) trustedByServer.set(server, (trustedByServer.get(server) ?? 0) + 1);
        }
        return buildConsumerModel({
          trustedByServer,
          configured: live.configured(),
          states: live.servers(),
          problems: live.problems(),
          userFile: userConfigFile(),
          projectFile: projectConfigFile(cwd),
        });
      };
      openMcpConsumer(otui, chrome, {
        snapshot,
        connect: async (name) => {
          const live = deps.mcpRuntime?.();
          if (live === undefined) return { ok: false, message: "No MCP session yet" };
          return live.connectServer(name);
        },
        disconnect: async (name) => {
          const live = deps.mcpRuntime?.();
          if (live === undefined) return { ok: false, message: "No MCP session yet" };
          return live.disconnectServer(name);
        },
        renderer: r,
        ...inspectorKeys,
      });
    };

    const showTools = (): void => {
      void (async () => {
        const cwd = inspectorCwd();
        // A status read that fails must not take the panel (or the session,
        // via an unhandled rejection) with it: open with what was read and say
        // what could not be.
        let runtimes: Awaited<ReturnType<typeof mcpClientStatus>> = [];
        try {
          runtimes = await mcpClientStatus(cwd, mcpRuntimeIds());
        } catch (error) {
          io.onSystem?.(`tools: MCP client status unavailable: ${error instanceof Error ? error.message : String(error)}\n`);
        }
        for (const runtime of runtimes) {
          if (runtime.error !== undefined) io.onSystem?.(`tools: ${runtime.id}: ${runtime.error}\n`);
        }
        openMcpTools(otui, chrome, {
          tools: deps.tools.map((t) => t.definition),
          runtimes,
          connect: async (id) => {
            try {
              const report = await installMcpClient(cwd, [id]);
              const outcome = report.outcomes[0];
              if (outcome !== undefined && outcome.errors.length > 0) {
                return { ok: false, message: outcome.errors.join("; ") };
              }
              return { ok: true };
            } catch (error) {
              return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
          },
          disconnect: async (id) => {
            try {
              await uninstallMcpClient(cwd, [id]);
              return { ok: true };
            } catch (error) {
              return { ok: false, message: error instanceof Error ? error.message : String(error) };
            }
          },
          renderer: r,
          ...inspectorKeys,
        });
      })();
    };
    /** The change itself, after any confirmation: `/mode`'s dialog and `/settings`' second Enter both end here. */
    const commitPermissionMode = (next: PermissionMode): void => {
      permissionMode = next;
      modeChangedThisSession = true;
      paintModeRow();
      resetOperatorDenials();
      chrome.showToast(`Permission mode: ${next} (${describeRoundLimit(next)})`);
    };
    const runModeCommand = (line: string): void => {
      const modeArgs = line.trim().split(/\s+/).slice(1).filter((p) => p.length > 0);
      const wanted = modeArgs[0] ?? "";
      const saveFlag = modeArgs.includes("save");

      const applyMode = async (next: PermissionMode): Promise<void> => {
        if (next === "auto") {
          // `auto` skips confirmation for EVERY action, including
          // destructive ones (only credential-touching commands still
          // ask — a hard floor no mode lifts). One-time explicit
          // confirmation before it takes effect, never a silent flip.
          chrome.hideMenu();
          let blockedByOpenDialog = false;
          const confirmId = await chrome.withOverlay(() =>
            showComposerChoice(otui, r, chrome.dock, {
              registerMenuDecision: showActivityDecision,
              title: "Switch to auto mode?",
              subtitle:
                "Skips confirmation for EVERY action, including destructive commands. " +
                `Only credential-touching commands still ask. The agent also answers its own questions; irreversible or untrusted ones still ask you. ${describeRoundLimit("auto")}.`,
              cancelId: "cancel",
              enqueue: false,
              onBusy: () => {
                blockedByOpenDialog = true;
                chrome.showToast("Answer the open approval first, then retry /mode.");
              },
              options: [
                { id: "confirm", label: "Confirm", description: "I understand the risk" },
                { id: "cancel", label: "Cancel", description: "Keep the current mode", recommended: true },
              ],
            }),
          );
          input.focus();
          if (blockedByOpenDialog) {
            return;
          }
          if (confirmId !== "confirm") {
            chrome.showToast("Cancelled — mode unchanged.");
            return;
          }
        }
        commitPermissionMode(next);
        if (saveFlag) {
          const saved = setProjectPermissionMode(sessionCwd, next);
          chrome.showToast(saved ? "Saved as this project's default." : "Could not save the project default.");
        }
      };

      if (wanted === "clear") {
        setProjectPermissionMode(sessionCwd, undefined);
        chrome.showToast(`Cleared project default. Session stays on: ${permissionMode}`);
        return;
      }
      if (wanted.length > 0) {
        if (!isPermissionMode(wanted)) {
          io.onSystem?.(`Unknown mode '${wanted}'. Choose one of: ${PERMISSION_MODES.join(", ")}\n`);
          return;
        }
        void applyMode(wanted);
        return;
      }
      // No arg: a picker, same shape as `/theme`'s.
      const stored = getProjectPermissionMode(sessionCwd);
      chrome.hideMenu();
      void (async () => {
        let blockedByOpenDialog = false;
        const id = await chrome.withOverlay(() =>
          showComposerChoice(otui, r, chrome.dock, {
            title: `Permission mode (current: ${permissionMode})`,
            subtitle:
              (stored !== undefined ? `Project default: ${stored}` : "No project default set.") +
              ` ${describeAutomaticReviewMode()}`,
            cancelId: permissionMode,
            enqueue: false,
            onBusy: () => {
              blockedByOpenDialog = true;
              chrome.showToast("Answer the open approval first, then retry /mode.");
            },
            options: PERMISSION_MODES.map((m) => ({
              id: m,
              label: m,
              description: describeModePickerOption(m),
              recommended: m === permissionMode,
            })),
          }),
        );
        input.focus();
        if (blockedByOpenDialog) {
          return;
        }
        if (isPermissionMode(id) && id !== permissionMode) {
          await applyMode(id);
        }
      })();
    };

    // Read-only ("plan") toggle — mirrors `runModeCommand`'s shape but
    // simpler: no confirmation dialog, no picker overlay (TUI cosmetics are
    // out of scope for this pass). Going read-only is the safe direction, so
    // `on` needs no confirm step, unlike `/mode auto`.
    const runPlanCommand = (line: string): void => {
      const planArgs = line.trim().split(/\s+/).slice(1).filter((p) => p.length > 0);
      const wanted = planArgs[0] ?? "";

      if (wanted.length === 0) {
        chrome.showToast(`Read-only mode: ${readOnly ? "on" : "off"}`);
        return;
      }
      if (wanted === "on") {
        executePlanCommand("on", { current: readOnly, commit: (enabled) => { readOnly = enabled; } });
        paintModeRow();
        chrome.showToast("Read-only mode: on");
        return;
      }
      if (wanted === "off") {
        executePlanCommand("off", { current: readOnly, commit: (enabled) => { readOnly = enabled; } });
        paintModeRow();
        chrome.showToast(`Read-only mode: off (permission mode stays: ${permissionMode})`);
        return;
      }
      io.onSystem?.("Usage: /plan [on|off]\n");
    };

    // The bodies of `/think`, `/reasoning` and `/theme <name>`, callable by the
    // slash dispatcher and by `/settings`' buttons alike (flow 374).
    //
    // `/think auto|expand|hide` (flow 268 T17, AC16) sets the PERSISTED display
    // mode for every FUTURE round and never touches the current block. Bare
    // `/think` and `/think collapse` (or any other unrecognized trailing word)
    // keep the original toggle-the-newest-block behaviour.
    const runThinkCommand = (arg: string): void => {
      const mode = parseThinkDisplayMode(arg);
      if (arg.length > 0 && mode !== undefined) {
        thinkDisplayMode = mode;
        saveShellConfig({ thinkDisplay: mode });
        io.onSystem?.(`Reasoning display: ${mode}\n`);
        return;
      }
      if (arg.length > 0 && arg !== "collapse") {
        io.onSystem?.(
          `Unknown /think argument '${arg}'. Choose one of: ${THINK_DISPLAY_MODES.join(", ")} — ` +
            "or run /think with no argument to expand/collapse the last reasoning block.\n",
        );
        return;
      }
      if (toggleNewestBlock("thought") === undefined) {
        io.onSystem?.("No reasoning yet.\n");
      }
    };
    const runReasoningCommand = (wanted: string): void => {
      // Flow 550: the model, store and provider the next turn uses (`deps` is rebuilt on `/model` and `/connect`).
      const report = reasoningCommandReport(reasoningCommandModelOf(deps));
      if (wanted.length === 0) {
        const described = describeReasoningEffortSource({
          sessionOverride: reasoningOverride,
          globalEffort: loadShellConfig().reasoningEffort,
          modelDefault: report.ownDefault(),
        });
        const support = report.supportLine(described.effort);
        io.onSystem?.(
          `Reasoning effort: ${described.effort} (${described.source})\n` +
            (support !== undefined ? `${support}\n` : "") +
            `Usage: /reasoning <${REASONING_EFFORT_LEVELS.join("|")}>\n`,
        );
      } else if (!isReasoningEffortLevel(wanted)) {
        io.onSystem?.(`Unknown reasoning effort '${wanted}'. Choose one of: ${REASONING_EFFORT_LEVELS.join(", ")}\n`);
      } else {
        executeReasoningCommand(wanted, { current: deps.reasoningEffort, commit: (effort) => {
          reasoningOverride = effort;
          opts.setReasoningOverride?.(effort);
          deps.reasoningEffort = effort;
          deps.reasoningEffortSource = "session";
          saveShellConfig({ reasoningEffort: effort });
        } });
        io.onSystem?.(`Reasoning effort: ${wanted}\n`);
        for (const line of report.setLines(wanted, { saved: true })) io.onSystem?.(`${line}\n`);
      }
    };
    const applyTheme = (id: ThemeId): void => {
      applyThemeId(id, r.themeMode);
      persistThemeId(id);
      chrome.showToast(`Theme: ${themeLabel(id)}`);
    };
    const runThemeCommand = (arg: string): void => {
      const next = parseThemeId(arg);
      if (next === undefined) {
        io.onSystem?.(`Unknown theme '${arg}'.\n${formatThemeList(getThemeId())}`);
        return;
      }
      applyTheme(next);
    };

    // --- flow 374: `/settings` -------------------------------------------------
    // One modal over the settings-like commands. Every button runs the command's
    // own handler (above and below in this file), so a press and the typed
    // command cannot disagree; the modal only rebuilds its rows afterwards.
    const loadSettingsRows = async (): Promise<SettingRow[]> =>
      buildSettingsRows(
        await loadSettingsSnapshot(sessionCwd, {
          permissionMode,
          plan: readOnly,
          guard: guardEnabled,
          routing: routingEnabled,
          thinkDisplay: thinkDisplayMode,
          reasoningOverride,
          // Flow 550: the row shows what the next turn sends, the model's own default included.
          reasoningModel: reasoningCommandModelOf(deps),
          ...(() => {
            const running = runningTelegramPolicy();
            const inForce = telegramModeInForce();
            return running === undefined ? {} : { telegram: { ...running, ...(inForce !== undefined ? { inForce } : {}) } };
          })(),
        }),
      );
    const runSettingsAction = (command: string): Promise<void> =>
      runSettingsCommand(command, {
        mode: runModeCommand,
        // `auto`'s confirmation already happened in the modal (second Enter).
        commitMode: commitPermissionMode,
        plan: runPlanCommand,
        guard: setGuardEnabled,
        editGuard: setEditGuardEnabled,
        projectContext: setProjectContextEnforcement,
        route: setRoutingEnabled,
        external: setExternalEnabled,
        externalAgents: (arg) => runExternalAgentsCommand(arg, sessionCwd),
        rendering: (arg) => runRenderingCommand(arg),
        reasoning: runReasoningCommand,
        think: runThinkCommand,
        theme: runThemeCommand,
        remotePolicy: (arg) => remotePolicyText(arg, remotePolicyDeps()),
        onSystem: (text) => io.onSystem?.(text),
      });
    const showSettings = (): void => {
      void loadSettingsRows()
        .then((rows) => {
          openSettings(otui, chrome, {
            rows,
            load: loadSettingsRows,
            run: runSettingsAction,
            onError: (message) => io.onSystem?.(message),
            renderer: r,
            ...inspectorKeys,
            inputBlocked: () => chrome.keyboardOwnedElsewhere(),
          });
        })
        .catch((error: unknown) => {
          io.onSystem?.(`/settings: ${error instanceof Error ? error.message : String(error)}\n`);
        });
    };

    // Flow 492 T11: `/task`. The draft and any unresolved request outlive the modal (Esc keeps what was typed); an accepted request drops both.
    const quickStartMemory = createQuickStartMemory();
    const showQuickStart = (): void => {
      void resolveQuickStartSender({ cwd: sessionCwd }).then((resolved) => {
        if (!resolved.ok) {
          io.onSystem?.(`/task: ${resolved.reason}\n`);
          return;
        }
        const form = createQuickStartForm({
          send: resolved.send,
          ...quickStartMemory.options(),
          onAccepted: (flowId) => {
            const line = quickStartAcceptedLine(flowId);
            chrome.showToast(line);
            io.onSystem?.(`${line}\n`);
          },
        });
        quickStartMemory.attach(form);
        openQuickStart(otui, chrome, { form, renderer: r });
      });
    };

    // `/model` and `/connect` rebuild `deps` mid-session and refresh the labels.
    const updateModelLabels = (): void => {
      paintSessionHeader();
      const label = `${currentSel.provider}/${currentSel.model}`;
      sbModelV.content = otui.t`${dimChunk(otui, label)}`;
      chrome.setStatus(label);
    };
    const switchTo = async (ns: TuiSelection, stillAllowed?: () => boolean): Promise<boolean> => {
      if (stillAllowed === undefined) currentSel = ns;
      const next = await opts.makeAgentDeps(
        ns, liveSlateSession, busClientRef, stillAllowed !== undefined ? { deferCallerExport: true } : undefined,
      );
      if (stillAllowed !== undefined && !stillAllowed()) return false;
      if (stillAllowed !== undefined) exportCallerSession(ns.provider, ns.model);
      currentSel = ns;
      // Flow 411: `/model` and `/connect` change the fallback baseline;
      // enabled category routing still applies to subsequent operator turns.
      // Finding 1 fix: same widened contract as the initial `makeAgentDeps`
      // call above — pass the live `slateSession` ref, not just `.dir`.
      deps = {
        ...next,
        onContextCompaction,
        // Flow 274 T7: a rebuild must not drop the bus-delivery wiring that
        // `opts.makeAgentDeps` itself knows nothing about (it is attached
        // once the join settles, see the `joinBus` callback below).
        ...(deps.busInbox !== undefined ? { busInbox: deps.busInbox } : {}),
        ...(deps.busAck !== undefined ? { busAck: deps.busAck } : {}),
        // Flow 275 T7: same reasoning — `opts.makeAgentDeps` knows nothing
        // about the lease view either.
        ...(deps.busLeases !== undefined ? { busLeases: deps.busLeases } : {}),
      };
      liveDeps = deps; // F-002: keep onDestroy's ref pointed at the current deps
      if (stillAllowed === undefined) {
        saveShellConfig(
          ns.baseUrl === undefined ? { provider: ns.provider, model: ns.model } : { provider: ns.provider, model: ns.model, baseUrl: ns.baseUrl },
        );
      }
      updateModelLabels();
      void balancePanel.setProvider(ns.provider);
      input.focus();
      chrome.showToast(`Switched to ${ns.provider}/${ns.model}`);
      return true;
    };

    // Side workers while main is busy (automatic — no special slash command).
    const SIDE_WORKER_ID = `${SIDE_WORKER_ID_PREFIX}1`;
    const sideWorkerLabelText = sideWorkerLabel(1);

    // QueuedMainQuestion type imported from ./main-queue (pure helpers).
    let sideWorkerRunning = false;
    let sideClearTimeout: ReturnType<typeof setTimeout> | undefined;

    const showSideQueueStatus = (): void => {
      if (sideQueue.length === 0) {
        if (!sideWorkerRunning) {
          return;
        }
        fleet.upsert({ id: SIDE_WORKER_ID, label: sideWorkerLabelText, status: "running", detail: "side Q" });
        return;
      }
      fleet.upsert({
        id: SIDE_WORKER_ID,
        label: sideWorkerLabelText,
        status: sideWorkerRunning ? "running" : "queued",
        detail: `queued ×${sideQueue.length}`,
      });
    };

    // Keyboard queue-nav mode (flow 170 T5, PRD FR-8): reaches Force/Edit/
    // Delete without a mouse. Entry: Ctrl+Q -- a grep of this file's other
    // `key.ctrl &&`-guarded bindings at implementation time found none bound
    // to "q" (only Ctrl+O for block-nav), so the TRD's proposed key needed no
    // substitution. While active, up/down move `selectedQueueIndex`,
    // left/right move `selectedQueueAction`, Enter fires it (then exits,
    // mirroring `composer-choice.ts`'s `finish(id)`-on-select), Esc exits
    // without acting (mirrors `composer-choice.ts`'s
    // `finish(request.cancelId)` on escape).
    let queueNavActive = false;
    let selectedQueueIndex = 0;
    let selectedQueueAction: QueueNavAction = "force";
    // Registered once, for the session: the existing cross-file arbitration
    // primitive (`ShellChrome.addOverlaySource`, doc'd as exactly "overlays
    // the caller owns... but the chrome cannot know about them") already
    // folds `queueNavActive` into `chrome.overlayActive()` -- the same
    // boolean block-nav's own `isBlocked()` and the `/`-menu router both
    // already consult -- so entering queue-nav suppresses both with zero
    // edits to shell-chrome.ts's `overlayActive()` body.
    chrome.addOverlaySource(() => queueNavActive);

    let mainQueueBlocks: Array<{
      id: string;
      box: Box;
      setRowActive: (active: boolean) => void;
      buttons: Record<QueueNavAction, { box: Box; setActive: (active: boolean) => void }>;
    }> = [];
    let mainQueueHelp: InstanceType<typeof otui.TextRenderable> | undefined;
    /** Repaint the queue-nav highlight only -- no rebuild, mirrors
     * composer-choice.ts's paintOptions() re-highlight-on-change shape. */
    const applyQueueNavHighlight = (): void => {
      for (let i = 0; i < mainQueueBlocks.length; i++) {
        const entry = mainQueueBlocks[i];
        if (entry === undefined) continue;
        const rowActive = queueNavActive && i === selectedQueueIndex;
        entry.setRowActive(rowActive);
        entry.buttons.force.setActive(rowActive && selectedQueueAction === "force");
        entry.buttons.edit.setActive(rowActive && selectedQueueAction === "edit");
        entry.buttons.delete.setActive(rowActive && selectedQueueAction === "delete");
      }
    };
    const exitQueueNav = (): void => {
      if (!queueNavActive) return;
      queueNavActive = false;
      applyQueueNavHighlight();
    };
    const enterQueueNav = (): void => {
      if (turnLoop.queue.length === 0) return;
      queueNavActive = true;
      selectedQueueIndex = clampQueueNavIndex(selectedQueueIndex, turnLoop.queue.length);
      applyQueueNavHighlight();
    };
    // Flow 170 T6, PRD FR-12/AC10: a click on queueDock's own background/item
    // text (not a button) enters queue-nav — `enterQueueNav` is local to this
    // closure, so this assignment (rather than new `ShellChromeOptions`
    // plumbing) is the simplest wiring, per T5's own recommendation. No
    // anti-bubbling guard is needed here (unlike a naive read of TRD §1.6
    // might suggest): T5's dispatch-order investigation found mouse events
    // bubble child-to-parent by default, and fixed it at the SOURCE — each
    // Force/Edit/Delete button already calls `event.stopPropagation()`
    // before firing its own action, so a click that reaches this handler at
    // all already means it did NOT land on a button. It still defers to
    // `overlayActive()` (FR-15) the same as the sidebar/scroll handlers: an
    // active approval/choice-dock prompt (AC8's coexistence case) must keep
    // owning the keyboard even while queueDock is visible alongside it.
    chrome.queueDock.onMouseDown = () => {
      if (chrome.overlayActive()) return;
      enterQueueNav();
    };
    // Flow 441 (R1): the one drain the operation-complete, turn-settle, lease-release and
    // detached-slash-command sites share (built in `createTurnLoop`).
    const drainSites = turnLoop.drain;
    // A slash command whose work outlives its handler (it returns before the work ends) holds the
    // queue until the work ends, then drains what waited behind it.
    const detachSlashWork = (work: Promise<unknown>): void => drainSites.detach(work);
    // The text subcommands the modals' keys also have (`/schedules pause <name>`, `/routing set ...`,
    // `/review accept ...`): the same vocabulary the desktop sends. A destructive or costly one asks on the
    // operator-card dialog first and never runs unasked; a bare command or an unknown word is not matched
    // and opens its modal as before. Returns whether the line was one of them.
    const runSharedSubcommandLine = (line: string): boolean => {
      const pending = routeSharedSubcommandLine(
        line,
        { cwd: inspectorCwd() },
        {
          confirm: (question) => confirmOperatorCard(question.split("\n"), undefined, "Run this command?"),
          print: (text) => io.onSystem?.(text),
        },
      );
      if (pending === undefined) return false;
      detachSlashWork(pending);
      return true;
    };
    const paintMainQueue = (): void => {
      // Remove stale blocks (same "remove stale, rebuild all" strategy as before).
      for (const entry of mainQueueBlocks) {
        try {
          chrome.queueDock.remove(entry.box);
        } catch {
          // ignore
        }
      }
      mainQueueBlocks = [];
      if (mainQueueHelp !== undefined) {
        try {
          chrome.queueDock.remove(mainQueueHelp);
        } catch {
          // ignore
        }
        mainQueueHelp = undefined;
      }
      selectedQueueIndex = clampQueueNavIndex(selectedQueueIndex, turnLoop.queue.length);
      if (turnLoop.queue.length === 0) {
        // Queue-nav only makes sense while there is something to act on.
        exitQueueNav();
      }
      for (let i = 0; i < turnLoop.queue.length; i++) {
        const item = turnLoop.queue[i];
        if (item === undefined) continue;
        const index = i;
        const built = buildMainQueueRow(otui, r, {
          id: item.id,
          index,
          text: item.source === TG_SOURCE ? labelTelegramLine(item.displayQuestion) : item.displayQuestion,
          wait: queueWait(),
          onForce: () => forceMainQueue(index),
          onEdit: () => editMainQueue(index),
          onDelete: () => removeMainQueue(index),
        });
        chrome.queueDock.add(built.box);
        mainQueueBlocks.push({ id: item.id, box: built.box, setRowActive: built.setRowActive, buttons: built.buttons });
      }
      if (turnLoop.queue.length > 0) {
        mainQueueHelp = buildMainQueueHelp(otui, r);
        chrome.queueDock.add(mainQueueHelp);
      }
      chrome.queueDock.visible = turnLoop.queue.length > 0;
      pushBusyFooter();
      applyQueueNavHighlight();
      // Fleet/status counter.
      if (turnLoop.queue.length > 0) {
        fleet.upsert({ id: "agent:queue", label: "mainQ", status: "queued", detail: `queued \u00d7${turnLoop.queue.length}` });
      } else {
        fleet.remove("agent:queue");
      }
    };

    const removeMainQueue = (index: number): void => remoteQueue.removeMainQueue(index);
    const editMainQueue = (index: number): void => remoteQueue.editMainQueue(index);

    const forceMainQueue = (index: number): void => {
      const item = turnLoop.queue[index];
      if (item === undefined) return;
      if (sessionTransferInProgress) {
        chrome.showToast(sessionTransferNotice);
        return;
      }
      // Flow 275 T7 (specification §4.3, AC4): "/queue force" — and the
      // Ctrl+Q queue-nav force action and the queue-dock force button, which
      // both call this SAME function — must not be the back door around a
      // `turns` hold. The item stays exactly where it is; only `/bus`
      // (`override`, or the holder's own `resume`) actually lifts a hold.
      if (leaseView()?.held() === true) {
        io.onSystem?.(`◇ held — q${index + 1} stays queued until the lease is released (see /bus).\n`);
        return;
      }
      turnLoop.replaceQueue(removeMainQueueItem(turnLoop.queue, index));
      paintMainQueue();
      // Cancellation is cooperative, and only the press that owns the handoff
      // waits for settlement. Both rules live in `forceForegroundQueueItem`
      // rather than here, because this function has no headless seam and the
      // guard was therefore covered only by a source-text audit — which review
      // showed stays green with the guard deleted.
      void forceForegroundQueueItem(foregroundOperation, forceHandoff, item, {
        // Only claim an interruption the owner performed: with nothing active
        // `cancel` is a no-op, and the old unconditional line said the main turn
        // was interrupted when nothing had been.
        announce: (interrupted) =>
          io.onSystem?.(
            interrupted
              ? `◇ main turn interrupted — q${index + 1} will run next.\n`
              : `◇ q${index + 1} will run next.\n`,
          ),
        // `runQueued` goes through `runLine`, whose busy branch diverts the line
        // to the recipient dock or a side worker. Ask before dispatching, and hand
        // the line back to the queue while the chrome is still busy.
        isBusy: () => chrome.isBusy() || sessionTransferInProgress,
        resume: () => drainSites.onLeaseRelease(),
        requeue: (items) => {
          if (foregroundOperation.isDisposed) return;
          turnLoop.replaceQueue([...items, ...turnLoop.queue]);
          paintMainQueue();
          drainSites.onLeaseRelease();
        },
        run: (next) => remoteQueue.runQueued(next),
      });
    };

    /**
     * Queue-nav keyboard router (flow 170 T5, PRD FR-8) -- mirrors the shape
     * of `nav.handleKey` (`createBlockNavController`, transcript-blocks.ts)
     * and is subscribed the same way, right beside it, further down. Entry
     * (Ctrl+Q) only arms while nothing else already owns the keyboard:
     * `chrome.overlayActive()` covers the choice-dock/`withOverlay`/other
     * registered sources, `chrome.menuActive()` covers the `/`-menu, and
     * `nav.active()` covers block-nav mode -- the same checks block-nav's
     * own `isBlocked()` performs for itself, written out here the other way
     * (querying `nav.active()` from inside `nav`'s own closure isn't
     * possible in reverse).
     */
    const handleQueueNavKey = (key: KeypressEvent): void => {
      if (!queueNavActive) {
        if (
          key.ctrl &&
          key.name === "q" &&
          turnLoop.queue.length > 0 &&
          !chrome.overlayActive() &&
          !chrome.menuActive() &&
          !nav.active()
        ) {
          enterQueueNav();
          key.preventDefault();
          key.stopPropagation();
        }
        return;
      }
      if (key.name === "escape") {
        exitQueueNav();
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      if (key.name === "up") {
        selectedQueueIndex = stepQueueNavIndex(selectedQueueIndex, turnLoop.queue.length, "up");
        applyQueueNavHighlight();
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      if (key.name === "down") {
        selectedQueueIndex = stepQueueNavIndex(selectedQueueIndex, turnLoop.queue.length, "down");
        applyQueueNavHighlight();
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      if (key.name === "left") {
        selectedQueueAction = stepQueueNavAction(selectedQueueAction, "left");
        applyQueueNavHighlight();
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      if (key.name === "right") {
        selectedQueueAction = stepQueueNavAction(selectedQueueAction, "right");
        applyQueueNavHighlight();
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      if (key.name === "return" || key.name === "linefeed" || key.name === "kpenter") {
        const index = selectedQueueIndex;
        const action = selectedQueueAction;
        // Fires the SAME functions the mouse buttons call (T2) -- no
        // duplicated logic. Exits queue-nav afterward, mirroring
        // composer-choice.ts's finish(id)-on-select.
        exitQueueNav();
        if (action === "force") forceMainQueue(index);
        else if (action === "edit") editMainQueue(index);
        else removeMainQueue(index);
        key.preventDefault();
        key.stopPropagation();
      }
    };

    const clearSideWorkerSlot = (): void => {
      if (sideClearTimeout !== undefined) {
        clearTimeout(sideClearTimeout);
      }
      sideClearTimeout = setTimeout(() => {
        if (sideWorkerRunning || sideQueue.length > 0) {
          return;
        }
        try {
          fleet.remove(SIDE_WORKER_ID);
        } catch {
          // ignore
        }
      }, 12_000);
    };

    const spawnSideWorker = (question: string, displayQuestion = question): void => {
      sideQueue.push({ question, displayQuestion });
      if (sideQueue.length > 1 || sideWorkerRunning) {
        transcript.add(
          new otui.TextRenderable(r, {
            id: `side-max${uid++}`,
            content: otui.t`${roleChunk(otui, "attention", `◦ side-1 queued (${sideQueue.length - 1} pending)`)} ${
              dimChunk(otui, `· while main: ${busyPhase}`)
            }`,
            marginTop: 1,
          }),
        );
        showSideQueueStatus();
        return;
      }

      void (async () => {
        while (sideQueue.length > 0) {
          const next = sideQueue.shift();
          if (next === undefined) {
            break;
          }
          const currentQuestion = next.question;
          const sideSignal = sideSessionAbort.signal;
          const canPaintSide = (): boolean => !sideSignal.aborted && !destroyed;
          sideWorkerRunning = true;
          if (sideClearTimeout !== undefined) {
            clearTimeout(sideClearTimeout);
            sideClearTimeout = undefined;
          }

          const mainSlot = fleet.list().find((w) => w.id === MAIN_AGENT_ID);
          const elapsedSec = busyStartedAt > 0 ? (Date.now() - busyStartedAt) / 1000 : undefined;

          fleet.upsert({
            id: SIDE_WORKER_ID,
            label: sideWorkerLabelText,
            status: "running",
            detail: sideQueue.length > 0 ? `side Q (${sideQueue.length} queued)` : "side Q",
            model: `${currentSel.provider}/${currentSel.model}`,
          });

          transcript.add(
            new otui.TextRenderable(r, {
              id: `side-h${uid++}`,
              content: otui.t`${roleChunk(otui, "side", "──")} ${boldChunk(otui, sideWorkerLabelText)} ${roleChunk(otui, "side", "──")} ${
                dimChunk(otui, `while main: ${busyPhase}`)
              }`,
              marginTop: 1,
            }),
          );

          const prompt = buildSideWorkerPrompt({
            question: currentQuestion,
            snapshot: {
              phase: busyPhase,
              ...(mainSlot?.detail !== undefined ? { mainDetail: mainSlot.detail } : {}),
              ...(elapsedSec !== undefined ? { elapsedSec } : {}),
            },
            recentHistory: history,
          });

          let answer = "";
          try {
            // Finding 1 fix: same widened contract as the other two
            // `opts.makeAgentDeps` call sites in this file — pass the live
            // `slateSession` ref, not just `.dir`.
            //
            // review r1 F9: NOT `busClientRef`. A side worker answers a
            // transient status question with a snapshot and never speaks on
            // the session's own bus identity (`bus_send` is denied by name
            // below regardless), so it has no business being told the
            // session is bus-joined at all — passing `busClientRef` here
            // made `busJoined` true in `base`'s own (unused, but computed)
            // system instruction and `bus_list` show up in `base.tools`
            // purely because the MAIN session happened to be joined, not
            // because this worker needs it.
            const base = await opts.makeAgentDeps(currentSel, liveSlateSession, undefined);
            if (!canPaintSide()) continue;
            // Read-only: never allow shell/mutations from a side worker. `bus_send`
            // is excluded by name (`SIDE_WORKER_DENIED_TOOL_NAMES`) even though it
            // is `risk: "read"` — see that list's own doc comment.
            // F-003: `risk === "read"` alone is not enough — see
            // `isToolAvailableToSideWorker`'s doc comment above.
            const tools = base.tools.filter(isToolAvailableToSideWorker);
            const sideDeps: AgentDeps = {
              ...base,
              tools,
              systemInstruction: buildSideWorkerSystemInstruction(currentSel.provider, currentSel.model),
              maxRounds: 4,
              idSeq: () => `${SIDE_WORKER_ID}-${base.idSeq()}`,
            };
            const sideHistory: NormalizedMessage[] = [];
            const sideIo: AgentIO = {
              write: (s) => {
                answer += s;
              },
              onAssistantText: (text) => {
                answer = text;
              },
              onToolCall: (name) => {
                if (!canPaintSide()) return;
                fleet.upsert({
                  id: SIDE_WORKER_ID,
                  label: sideWorkerLabelText,
                  status: "running",
                  detail: name.length > 12 ? `${name.slice(0, 10)}…` : name,
                });
              },
              onToolResult: () => {
                if (!canPaintSide()) return;
                fleet.upsert({ id: SIDE_WORKER_ID, label: sideWorkerLabelText, status: "running", detail: "waiting" });
              },
              onSystem: (text) => {
                if (!canPaintSide()) return;
                transcript.add(
                  new otui.TextRenderable(r, {
                    id: `side-sys${uid++}`,
                    content: otui.t`${dimChunk(otui, text.trimEnd())}`,
                  }),
                );
              },
              onModelCall: recordCallSpend,
              // Side workers never get shell approval — tools are read-only only.
              requestApproval: async () => false,
            };
            await runAgentTurn(sideIo, sideDeps, sideHistory, prompt, { signal: sideSignal });
            if (!canPaintSide()) continue;
            const body = answer.trim().length > 0 ? answer.trim() : "(no reply)";
            appendUserEcho(otui, r, transcript, {
              id: `side-a${uid++}`,
              line: body,
              marker: "◇",
              borderColor: getTheme().side,
              marginTop: 0,
            });
            fleet.upsert({
              id: SIDE_WORKER_ID,
              label: sideWorkerLabelText,
              status: sideQueue.length > 0 ? "running" : "done",
              detail: "answered",
            });
          } catch (cause) {
            if (!canPaintSide()) continue;
            const msg = cause instanceof Error ? cause.message : String(cause);
            transcript.add(
              new otui.TextRenderable(r, {
                id: `side-err${uid++}`,
                content: otui.t`${roleChunk(otui, "error", `◇ ${sideWorkerLabelText} failed: ${msg}`)}`,
              }),
            );
            fleet.upsert({ id: SIDE_WORKER_ID, label: sideWorkerLabelText, status: "failed", detail: "error" });
          } finally {
            sideWorkerRunning = false;
          }
          if (sideQueue.length > 0) {
            showSideQueueStatus();
            continue;
          }
          clearSideWorkerSlot();
        }
      })();
    };

    // Run a submitted line: a slash command, an unknown-slash notice, a main turn,
    // or (when main is busy) an automatic side worker — no special command needed.
    // Flow 265 (AC7/AC8): `origin` lets a completion reuse this ONE turn
    // dispatch instead of growing a second one. A notification-started turn
    // carries no operator text, so it skips the empty-line guard and the user
    // echo — there is nobody to echo.
    // Flow 481: `skipSlashRouting` is set only for the positional startup prompt, a task for the
    // model whatever it starts with (`/Users/me/app/log.txt shows the failure`): it never reaches
    // the slash-command router. A typed line keeps slash routing.
    let consecutiveAutoWakes = 0;
    const runLine = (
      line: string,
      // Flow 274 T7: `"bus-message"` marks a turn started because the
      // busInbox holds a wake-eligible peer message — same shape as
      // `"task-notification"`, and shares the SAME `consecutiveAutoWakes`
      // counter/cap (specification §5.3).
      origin: "operator" | "task-notification" | "bus-message" | "agent-message" = "operator",
      // Flow 376: "tg" = a Telegram line; still an operator line, only labelled.
      source?: typeof TG_SOURCE | "hub",
      skipSlashRouting = false,
      draft = line,
      // The main queue is handing back a line that was typed, and answered, while main was busy.
      fromQueue = false,
    ): void => {
      if (line.length === 0 && origin === "operator") {
        return;
      }
      // Exit still owns the shutdown path while a session transfer is pending.
      if (sessionTransferInProgress && !(origin === "operator" && source !== "hub" &&
        !skipSlashRouting && findAgentCommand(line, "agent")?.name === "/exit")) {
        if (source === undefined && (origin === "operator" || origin === "agent-message")) {
          const currentDraft = input.value;
          input.value = currentDraft.length === 0 ? draft : `${draft}\n${currentDraft}`;
          chrome.showToast(sessionTransferNotice);
        } else if (source === TG_SOURCE) {
          io.onSystem?.(`${sessionTransferNotice}\n`);
        }
        return;
      }
      // An operator line in a shell that lost the session lease still runs, and is saved in the copy of that
      // session. When no copy can keep it, say so at the moment it is sent, not only once when the lease was lost. A shell
      // command (any "/" line, as the router below reads it) is not a message (and `/new` is the way out), so it gets no notice.
      if (needsLostLeaseNotice({
        fromOperator: origin === "operator" && source === undefined && !looksLikeHcMessage(line),
        isShellCommand: !skipSlashRouting && line.startsWith("/"),
        fromQueue,
        canPersist: () => sessionLease.keepsMessages(),
      })) {
        io.onSystem?.(LOST_LEASE_INPUT_NOTICE);
      }
      // AC14 (flow 268): a new turn supersedes the previous next-step suggestion.
      // Typing only hides a shown suggestion (it returns when the composer is emptied); a turn is what retires it.
      chrome.clearSuggestion();
      suggestionGate.cancel("new turn started");
      const fromHub = source === "hub";
      if (fromHub) skipSlashRouting = true;
      if (source === undefined && origin === "operator" && !skipSlashRouting) {
        const action = parseHubShareCommand(line);
        if (action !== undefined) {
          void handleHubShare(action);
          return;
        }
      }
      // Flow 481: another agent's line (herdr-core typed it), not the operator's. A Telegram line is
      // the operator's whatever its shape. Decided once: the busy branch and the wiki-enrich route below
      // both read it.
      const agentShaped = source === undefined && (origin === "agent-message" || looksLikeHcMessage(line));

      if (origin === "operator" && !agentShaped) {
        // A human is here: the auto-wake budget starts over.
        consecutiveAutoWakes = 0;
        // ...and the first thing they send replaces the wordmark (AC10).
        splash?.removeIfShown();
      }
      const displayLine = summarizeSubmittedLine(line);

      // While main is in progress: control slash still works; anything else → side worker.
      // "In progress" is the chrome's own spinner state, which `startBusy` /
      // `stopBusy` below are the only things that move.
      if (chrome.isBusy()) {
        if (fromHub) return;
        // Agent-origin text, including edited slash text, is never a shell control.
        if (agentShaped) {
          const position = turnLoop.enqueue(line, displayLine, source, "agent-message");
          io.onSystem?.(`◇ agent message queued as q${position}; the main agent reads it when this turn ends.\n`);
          return;
        }
        const command = findAgentCommand(line, "agent");
        // Reuses `/status`'s and `/flows`'s own single-source-of-truth command
        // matchers instead of a second, separately-maintained name list that
        // could silently drift from them.
        const decision = classifyBusyDispatch({
          line,
          commandName: command?.name,
          isSessionInfo: isSessionInfoCommand(line),
          isFlows: isFlowsCommand(line),
          isWorkspace: isWorkspaceCommand(line),
          isReview: isReviewCommand(line),
          isMcp: isMcpToolsCommand(line),
          isMcpConsumer: isMcpConsumerCommand(line),
        });
        switch (decision) {
          case "demote": {
            // Runs WHILE the main turn is busy, on purpose: a turn blocked on
            // its own command is when an operator wants this. It never touches
            // the turn — the task moves to the background and keeps running.
            const parsed = parseDemoteCommand(line.trim().replace(/^\/\S+\s*/, ""));
            if (!parsed.ok) {
              io.onSystem?.(`${parsed.reason}\n`);
            } else if (deps.jobRegistry === undefined) {
              io.onSystem?.("This session tracks no shell tasks, so there is nothing to demote.\n");
            } else {
              const demoted = demoteTask(deps.jobRegistry, parsed.taskId);
              io.onSystem?.(
                demoted.ok
                  ? `Task ${parsed.taskId} keeps running, now in the background — it was NOT stopped.\n`
                  : `${demoted.error}\n`,
              );
            }
            return;
          }
          case "exit": {
            // Cancel synchronously; close/sweep may block (SLATE-5, F-002).
            foregroundOperation.cancel("shell exit");
            foregroundOperation.dispose();
            void (async () => {
              await performSlateExit({
                closeSlate: async () => { await finalizeShell?.(); },
                sweepJobs: async () => {},
                purgeJobList: () => {},
                leaveBus: () => {},
                releaseLease: () => {},
                detachRenderer: () => r.off("theme_mode", onThemeMode),
                destroyRenderer: () => r.destroy(),
              });
            })();
            return;
          }
          case "help": {
            // PR #669 review, LOW: `/help` is read-only, same reasoning as
            // `session-info`/`flows`/`workspace`/`review` right below — a
            // main turn in progress is exactly when an operator most wants
            // to check what else they can do, and opening the modal never
            // touches the turn. It used to print a busy notice instead
            // (with a stray Cyrillic "и" where the sentence needed "and"),
            // never actually showing the commands it named.
            openHelp();
            return;
          }
          case "setup": {
            openSetup(line);
            return;
          }
          case "interrupt": {
            const diagNote = foregroundOperation.isActive ? maybeDumpOnInterrupt() : undefined;
            if (requestSessionInterrupt(foregroundOperation)) {
              if (diagNote !== undefined) io.onSystem?.(diagNote);
              io.onSystem?.("◇ main turn interrupted.\n");
              return;
            }
            io.onSystem?.("◇ no active main turn to interrupt.\n");
            return;
          }
          case "queue": {
            const queueArgs = line.trim().split(/\s+/).slice(1).join(" ").trim().toLowerCase();
            if (queueArgs === "" || queueArgs === "list") {
              io.onSystem?.(queueListingText());
              return;
            }
            const parsed = parseQueueCommand(queueArgs);
            if (parsed === undefined) {
              io.onSystem?.("◇ usage: /queue <remove|edit|force> [N]  (N = qN position, default 1)\n");
              return;
            }
            const index = parsed.position - 1;
            if (index < 0 || index >= turnLoop.queue.length) {
              io.onSystem?.(`◇ queue: no item q${parsed.position}.\n`);
              return;
            }
            if (parsed.action === "remove") {
              removeMainQueue(index);
              io.onSystem?.(`◇ removed q${parsed.position} from the main queue.\n`);
              return;
            }
            if (parsed.action === "edit") {
              editMainQueue(index);
              io.onSystem?.(`◇ q${parsed.position} moved to the composer — edit and submit to re-queue at the same position.\n`);
              return;
            }
            forceMainQueue(index);
            return;
          }
          case "delegate": {
            // Allowed while main is busy: handing a side investigation to a
            // vendor CLI while the main agent works is the point of the command.
            runDelegate(line);
            return;
          }
          case "think": {
            if (toggleNewestBlock("thought") === undefined) {
              io.onSystem?.("No reasoning yet.\n");
            }
            return;
          }
          case "expand": {
            if (toggleNewestBlock("output") === undefined && toggleNewestBlock() === undefined) {
              io.onSystem?.("Nothing to expand — no tool output yet.\n");
            }
            return;
          }
          case "copy": {
            if (!copyNewestOrLastCode()) {
              io.onSystem?.("Nothing to copy yet.\n");
            }
            return;
          }
          case "mode": {
            runModeCommand(line);
            return;
          }
          case "plan": {
            runPlanCommand(line);
            return;
          }
          case "session-info": {
            showSessionInfo();
            return;
          }
          case "flows": {
            showFlows();
            return;
          }
          case "workspace": {
            showWorkspace();
            return;
          }
          case "review": {
            // `/review accept|accept-ack|decline <ws> <proposal>` is the modal's own accept, as a line:
            // allowed here for the same reason the modal is, and asked first like the modal asks.
            if (runSharedSubcommandLine(line)) return;
            showReview();
            return;
          }
          case "governance":
          case "triggers": {
            if (runSharedSubcommandLine(line)) return;
            routeOpsCommand(line, true, ops);
            return;
          }
          case "product": {
            showProduct();
            return;
          }
          case "reviews": {
            showReviews();
            return;
          }
          case "remote-control": {
            runRemoteControlCommand(line);
            return;
          }
          case "history": {
            runHistoryCommand(line, source);
            return;
          }
          case "channels": {
            runChannelsCommand(line);
            return;
          }
          case "schedules": {
            if (runSharedSubcommandLine(line)) return;
            routeSchedulesCommand(line, true, schedules);
            return;
          }
          case "autoreview": {
            routeAutoReviewCommand(line, true, autoReview);
            return;
          }
          case "approvals": {
            routeApprovalsCommand(line, true, approvals);
            return;
          }
          case "intake": {
            routeIntakeCommand(line, intake);
            return;
          }
          case "permissions": {
            runPermissionsCommand(line);
            return;
          }
          case "remote-policy": {
            runRemotePolicyCommand(line);
            return;
          }
          case "decisions": {
            routeDecisionsCommand(line, decisionsPanel);
            return;
          }
          case "external-diff": {
            routeExternalDiffCommand(line, externalDiff);
            return;
          }
          case "diag": {
            // flow 487: a stuck turn is exactly when this is needed; it never waits for the turn.
            io.onSystem?.(runDiagCommand());
            return;
          }
          case "mcp": {
            showTools();
            return;
          }
          case "mcp-consumer": {
            if (!runMcpTrustLine(line)) showMcpConsumer();
            return;
          }
          case "game": {
            showGame(line);
            return;
          }
          case "bus": {
            // Flow 273 (specification §7.2): messaging/viewing the project
            // agent bus never waits for the main turn — an operator override
            // of a `turns` lease has to be reachable from a held instance.
            runBusCommand(line);
            return;
          }
          case "deferred": {
            // Any other slash line waits for the turn's end and runs from the main queue; only the
            // session-replacing ones (BUSY_REFUSED_COMMANDS) are refused.
            if (turnLoop.enqueueWhileBusy(line, displayLine, command?.name, source)) return;
            transcript.add(
              new otui.TextRenderable(r, {
                id: `c${uid++}`,
                content: otui.t`${roleChunk(otui, "attention",
                  `◇ main is busy — that command would replace the session under the running turn. Wait for the turn to end, or /interrupt.`,
                )}`,
                marginTop: 1,
              }),
            );
            return;
          }
          case "not-a-command":
            break;
        }
        // Recipient selector: post the message to the MAIN queue (default) or
        // the read-only side-1 worker. Shown only while main is busy. `runLine`
        // is sync, so the async choice is run in a detached IIFE (choice is
        // synchronous UI; the callback below stays fire-and-forget).
        // AC5: a pending `/queue edit` re-queues at its ORIGINAL position on
        // the very next busy submit, skipping the recipient selector entirely
        // (the item is already committed to the main queue by definition).
        // (`remoteQueue` holds the pending edit: `/queue edit` set it, this takes it.)
        if (!agentShaped && remoteQueue.requeuePendingEdit(line, displayLine)) {
          return;
        }
        // Flow 275 T7 (specification §4.3, AC4): "dispatches no side worker
        // for busy lines" while a `turns` lease holds this instance — a side
        // worker is a way around the hold (it starts its own agent turn,
        // just not the MAIN one), so it is never even offered here. The line
        // goes straight to the main queue, same as the idle-path hold below,
        // skipping the Main-queue/Side-1 choice entirely.
        if (leaseView()?.held() === true) {
          const position = turnLoop.enqueue(line, displayLine, source, agentShaped ? "agent-message" : undefined);
          io.onSystem?.(`◇ ${leaseView()?.banner() ?? "held"} — queued as q${position} (no side worker while held).\n`);
          return;
        }
        const recipientSession = sideSessionAbort.signal;
        void routeBusyMessage(otui, chrome, sessionCwd, line, draft, {
          blockedReason: () => recipientSession.aborted
            ? "Session changed. Review the draft before sending it again."
            : sessionTransferInProgress ? sessionTransferNotice : undefined,
          main: () => {
            turnLoop.enqueue(line, displayLine);
            // The recipient choice is asynchronous. The turn may have settled
            // while its dock was open, before the settle handler saw this item.
            // Drain now if idle; otherwise the usual settle/release path owns it.
            turnLoop.drainAfterRecipientChoice(
              () =>
                !destroyed &&
                !sessionTransferInProgress &&
                !chrome.isBusy() &&
                !foregroundOperation.isActive &&
                !forceHandoff.isAwaitingSettlement &&
                leaseView()?.held() !== true,
            );
          },
          side: () => {
            appendUserEcho(otui, r, transcript, {
              id: `side-q${uid++}`,
              line: displayLine,
              borderColor: getTheme().side,
              marginTop: 0,
            });
            spawnSideWorker(line, displayLine);
          },
        });
        return;
      }

      // Echo a slash command so it is clear WHICH command ran (turns echo their
      // own `❯ …` user box below).
      if (!skipSlashRouting && !agentShaped && line.startsWith("/")) {
        transcript.add(
          new otui.TextRenderable(r, {
            id: `c${uid++}`,
            // Flow 387: a command from the Telegram topic says so (`tg ❯ /model`).
            content: otui.t`${roleChunk(otui, "accent", commandEchoText(line, source))}`,
            marginTop: 1,
          }),
        );
      }
      const command = skipSlashRouting || agentShaped ? undefined : findAgentCommand(line, "agent");
      if (command !== undefined) {
        if (command.name === "/exit") {
          // SLATE-5 close trigger: shell exit (explicit command).
          void (async () => {
            await performSlateExit({
              closeSlate: async () => { await finalizeShell?.(); },
              sweepJobs: async () => {},
              purgeJobList: () => {},
              leaveBus: () => {},
              releaseLease: () => {},
              detachRenderer: () => r.off("theme_mode", onThemeMode),
              destroyRenderer: () => r.destroy(),
            });
          })();
          return;
        }
        if (command.name === "/demote") {
          const parsed = parseDemoteCommand(line.trim().replace(/^\/\S+\s*/, ""));
          if (!parsed.ok) {
            io.onSystem?.(`${parsed.reason}\n`);
          } else if (deps.jobRegistry === undefined) {
            io.onSystem?.("This session tracks no shell tasks, so there is nothing to demote.\n");
          } else {
            const demoted = demoteTask(deps.jobRegistry, parsed.taskId);
            io.onSystem?.(
              demoted.ok
                ? `Task ${parsed.taskId} keeps running, now in the background — it was NOT stopped.\n`
                : `${demoted.error}\n`,
            );
          }
          return;
        }
        if (command.name === "/tasks") {
          trackCommandWork(() => runTasksCommand(line.slice(command.name.length), deps.jobRegistry).then((text) => io.onSystem?.(text)));
          return;
        }
        if (command.name === "/clear" || command.name === "/new") {
          // SLATE-5 close trigger: `/new`/`/clear` abandon the current session
          // dir for a fresh one — archive whatever slate it was building
          // before switching away (parity with runAgentRepl in shell.ts).
          void sessionSwitches.run((signal) => withSessionTransfer(async () => {
            // Creates a NEW session id; previous transcript stays on disk for /resume.
            if (!await startNewSession(signal)) {
              return;
            }
            bindSlateToLiveSession();
            void refreshWorkspaceSidebar(); // new session: no bound workspace yet
            // The just-closed session's wrap-up may have just added a new
            // proposal/unbound-candidate — project-wide, so worth a refresh
            // even though this new session has no workspace of its own yet.
            void refreshReviewSidebar();
            // The old session's subagents (sidebar list + inspector) belong to
            // the transcript that just left — a fresh session starts with none.
            sessions.clear();
            // Flow 176 T18: external runs are cleared HERE (a full session
            // reset) and deliberately NOT on each new parent turn like native
            // subagents are. A `/delegate` run is operator-initiated and
            // outlives the turn it was started in — that is the point of
            // delegating while the main agent works — and `ExternalRunStore`
            // drops unknown ids silently, so clearing it per turn would freeze a
            // live vendor transcript mid-run with no visible cause.
            external.clear();
            deps.resetSubagentBudget?.();
            io.onSystem?.(
              `New session ${shortSessionId(liveSession.summary.id)} (previous kept on disk · /resume)\n`,
            );
          }));
          return;
        }
        if (command.name === "/schedule") {
          // Flow 295 (AC6): create a scheduled background task — the same draft,
          // card and confirmation as `keryx schedule add` and `schedule_create`.
          detachSlashWork(runScheduleSlashCommand(line.slice(command.name.length).trim(), {
            cwd: sessionCwd,
            defaults: () => ({ provider: deps.providerId ?? "", model: deps.modelId ?? "" }),
            print: (text, tone) => {
              const chunk =
                tone === "ok" ? roleChunk(otui, "ok", text) : tone === "error" ? roleChunk(otui, "error", text) : dimChunk(otui, text);
              transcript.add(new otui.TextRenderable(r, { id: `sch${uid++}`, content: otui.t`${chunk}` }));
            },
            confirm: (card) => confirmOperatorCard(card),
          }));
          return;
        }
        if (runSharedSubcommandLine(line)) {
          return;
        }
        if (command.name === "/goal") {
          // SLATE-15 (flow 161, AC1/AC2): deterministic slate-open entry point.
          detachSlashWork((async () => {
            await runGoalCommand({
              raw: line.slice(command.name.length).trim(),
              cwd: sessionCwd,
              // A goal typed in the topic starts a model turn Telegram started: it is judged and asked like one.
              io: source === TG_SOURCE ? withTurnScopedIo(io, telegramTurnIo) : io,
              deps,
              history,
              slateSession,
              mintAttemptId: mintTimestampAttemptId,
            });
          })());
          return;
        }
        if (command.name === "/resume" || command.name === "/sessions") {
          void resumeSessionInteractive();
          return;
        }
        if (command.name === "/compact") {
          if (!sessionLease.canPersist()) {
            io.onSystem?.(LOST_LEASE_COMPACT_REFUSAL);
            return;
          }
          const focus = line.trim().split(/\s+/).slice(1).join(" ").trim();
          const packed = compactSession(liveSession, history, archive, {
            keepLastUserTurns: 3,
            ...(focus.length > 0 ? { focus } : {}),
            provider: currentSel.provider,
            model: currentSel.model,
          });
          liveSession = packed.handle;
          history = packed.context;
          nextArchiveIndex = history.length;
          paintSessionHeader();
          if (packed.result.noop) {
            io.onSystem?.("Nothing to compact (context already small).\n");
          } else {
            io.onSystem?.(
              `Compacted −${packed.result.removed} context msgs · archive ${liveSession.summary.archiveMessageCount} · compact×${liveSession.summary.compactCount}\n`,
            );
          }
          return;
        }
        if (command.name === "/search-provider") {
          detachSlashWork((async () => {
            const args = parseSearchProviderArgs(line.slice(16));
            const all = searchProviderController.configurable();
            if (args.providerId === undefined) {
              await chrome.withOverlay(() => searchProviderWizardInTui(otui, chrome, searchProviderController));
              input.focus();
              return;
            }
            const descriptor = all.find((candidate) => candidate.id === args.providerId);
            if (descriptor === undefined) {
              io.onSystem?.(`Unknown provider '${args.providerId}'. Available: ${all.map((provider) => provider.id).join(", ")}\n`);
              return;
            }
            const providerId: SearchProviderId = descriptor.id;
            // One controller operation: configure, test and activate. Keeping
            // the policy in the controller is what stops this surface and the
            // headless shell from drifting apart.
            const connected = await searchProviderController.connect(providerId, args.fields, args.credential);
            if (!connected.ok) {
              const reason = describeConnectionFailure(connected.reason === "not-configurable" ? undefined : connected.reason, providerId);
              io.onSystem?.(
                `Configured '${providerId}' but it is not connected yet: ${reason}. Run /search-provider ${providerId} key=<value> to re-test.\n`,
              );
              return;
            }
            // The sentence lives in the search module so a test can pin the
            // `web_fetch` warning instead of grepping source text.
            io.onSystem?.(`${connectedMessage(providerId, connected)}\n`);
          })());
          return;
        }
        if (command.name === "/search-connect") {
          detachSlashWork((async () => {
            const args = parseSearchProviderArgs(line.slice(15));
            const providerId = args.providerId;
            if (providerId === undefined) {
              const selectable = searchProviderController.selectable();
              if (selectable.length === 0) {
                // Mirrors `/connect`'s empty-state handling (AC3): no picker
                // for zero candidates, keep the existing list+hint message.
                io.onSystem?.(
                  describeSearchProviderList("Connected search providers (use /search-connect <id> to select):", selectable),
                );
                io.onSystem?.("No connected search providers found. Run /search-provider first.\n");
                return;
              }
              // AC1: single-step overlay picker over exactly `selectable()`,
              // mirroring `/connect`'s `chrome.withOverlay(() => ...)` shape.
              const picked = await chrome.withOverlay(() => pickSearchProviderStep(otui, chrome, selectable));
              input.focus();
              if (picked === undefined) {
                return; // Esc: cancel, no select() call made (AC2)
              }
              await selectSearchProviderAndReport(searchProviderController, io.onSystem, picked.id);
              return;
            }
            const normalizedProviderId = searchProviderController.configurable().find((candidate) => candidate.id === providerId)?.id;
            if (normalizedProviderId === undefined) {
              io.onSystem?.(`Unknown provider '${providerId}'.\n`);
              return;
            }
            await selectSearchProviderAndReport(searchProviderController, io.onSystem, normalizedProviderId);
          })());
          return;
        }
        // `/think` and `/expand` TOGGLE the newest matching block in place
        // (flow 109 expanded it; flow 115 made it reversible — a one-way expand
        // leaves a screenful of reasoning with no advertised way back). `/copy`
        // puts a block's retained payload on the clipboard (AC6).
        //
        // flow 268 T17 (AC16): `/think auto|expand|hide` is a SEPARATE
        // concern layered on top — it sets the PERSISTED display mode for
        // every FUTURE round, never touches the current block, and does not
        // toggle anything. Bare `/think` and `/think collapse` (or any other
        // unrecognized trailing word) fall through unchanged to the original
        // toggle-the-newest-block behaviour below.
        if (command.name === "/think") {
          runThinkCommand(line.trim().split(/\s+/).slice(1).join(" ").trim());
          return;
        }
        if (command.name === "/expand") {
          if (toggleNewestBlock("output") === undefined && toggleNewestBlock() === undefined) {
            io.onSystem?.("Nothing to expand — no tool output yet.\n");
          }
          return;
        }
        if (isSessionInfoCommand(command.name)) {
          showSessionInfo();
          return;
        }
        if (isFlowsCommand(command.name)) {
          showFlows();
          return;
        }
        if (isAcCommand(command.name)) {
          showFlows("ac");
          return;
        }
        if (isWorkspaceCommand(command.name)) {
          showWorkspace();
          return;
        }
        if (isReviewLayersCommand(line)) {
          void loadReviewDepth(inspectorCwd())
            .then((rows) => io.onSystem?.(renderReviewLayersText(rows)))
            .catch(() => io.onSystem?.("The managed reviews could not be read.\n"));
          return;
        }
        if (isReviewParityCommand(line)) {
          void loadReviewDepth(inspectorCwd())
            .then((rows) => io.onSystem?.(renderReviewParityText(rows)))
            .catch(() => io.onSystem?.("The managed reviews could not be read.\n"));
          return;
        }
        if (isReviewReadinessCommand(line)) {
          void loadReviewDepth(inspectorCwd())
            .then((rows) => io.onSystem?.(renderReviewReadinessText(rows)))
            .catch(() => io.onSystem?.("The managed reviews could not be read.\n"));
          return;
        }
        if (isReviewCommand(command.name)) {
          showReview();
          return;
        }
        if (command.name === ROUTING_COMMAND) {
          showRouting();
          return;
        }
        if (routeOpsCommand(line, false, ops)) {
          return;
        }
        if (isProductCommand(command.name)) {
          showProduct();
          return;
        }
        if (isReviewsCommand(command.name)) {
          showReviews();
          return;
        }
        if (isRemoteControlCommand(command.name)) {
          runRemoteControlCommand(line);
          return;
        }
        if (isHistoryCommand(command.name)) {
          runHistoryCommand(line, source);
          return;
        }
        if (isChannelsCommand(command.name)) {
          runChannelsCommand(line);
          return;
        }
        if (routeSchedulesCommand(line, false, schedules)) {
          return;
        }
        if (routeAutoReviewCommand(line, false, autoReview)) {
          return;
        }
        if (routeApprovalsCommand(line, false, approvals)) {
          return;
        }
        if (routeIntakeCommand(line, intake)) {
          return;
        }
        if (command.name === PERMISSIONS_COMMAND) {
          runPermissionsCommand(line);
          return;
        }
        if (command.name === REMOTE_POLICY_COMMAND) {
          runRemotePolicyCommand(line);
          return;
        }
        if (routeDecisionsCommand(line, decisionsPanel)) {
          return;
        }
        if (routeExternalDiffCommand(line, externalDiff)) {
          return;
        }
        if (isMcpConsumerCommand(command.name)) {
          if (!runMcpTrustLine(line)) showMcpConsumer();
          return;
        }
        if (isMcpToolsCommand(command.name)) {
          showTools();
          return;
        }
        if (isCiTriageCommand(command.name)) {
          showCiTriage();
          return;
        }
        if (isConformCommand(command.name)) {
          showConform();
          return;
        }
        if (isJevRiskCommand(command.name)) {
          // flow 332: a one-shot check on the working diff, not a modal —
          // see `jev-risk-command.ts`'s own header for why.
          const cwd = inspectorCwd();
          io.onSystem?.("review-jev-risk: scoring the working diff's hunks…\n");
          trackCommandWork(async () => {
            try {
              io.onSystem?.(`${await runJevRiskForShell(cwd)}\n`);
            } catch (error) {
              io.onSystem?.(`review-jev-risk: ${error instanceof Error ? error.message : String(error)}\n`);
            }
          });
          return;
        }
        if (isJevScenariosCommand(command.name)) {
          // flow 332: a one-shot check on the working diff, not a modal —
          // same shape as `/risk` immediately above.
          const cwd = inspectorCwd();
          io.onSystem?.("review-jev-scenarios: checking likely-affected scenarios…\n");
          trackCommandWork(async () => {
            try {
              io.onSystem?.(`${await runJevScenariosForShell(cwd)}\n`);
            } catch (error) {
              io.onSystem?.(`review-jev-scenarios: ${error instanceof Error ? error.message : String(error)}\n`);
            }
          });
          return;
        }
        if (isJevRulesCommand(command.name)) {
          // flow 330: a one-shot check on the working diff, not a modal —
          // see `jev-rules-command.ts`'s own header for why.
          const cwd = inspectorCwd();
          io.onSystem?.("review-jev-rules: checking the working diff against project rules…\n");
          trackCommandWork(async () => {
            try {
              io.onSystem?.(`${await runJevRulesForShell(cwd)}\n`);
            } catch (error) {
              io.onSystem?.(`review-jev-rules: ${error instanceof Error ? error.message : String(error)}\n`);
            }
          });
          return;
        }
        if (isStaledocsCommand(command.name)) {
          // flow 333: a one-shot check on the working diff, not a modal —
          // see `jev-docs-command.ts`'s own header for why.
          const cwd = inspectorCwd();
          io.onSystem?.("review-jev-docs: checking the working diff against documentation…\n");
          trackCommandWork(async () => {
            try {
              io.onSystem?.(`${await runStaledocsForShell(cwd)}\n`);
            } catch (error) {
              io.onSystem?.(`review-jev-docs: ${error instanceof Error ? error.message : String(error)}\n`);
            }
          });
          return;
        }
        if (isFlowOriginCommand(command.name)) {
          // flow 390: `/flow origin [<id>]` shows where a flow came from;
          // `/flow origin <id> <kind> --reason "..."` sets it. A one-shot text
          // surface, not a modal, same reasoning as `/staledocs`.
          const cwd = inspectorCwd();
          trackCommandWork(async () => {
            try {
              io.onSystem?.(`${await runFlowOriginForShell(cwd, line)}\n`);
            } catch (error) {
              io.onSystem?.(`flow origin: ${error instanceof Error ? error.message : String(error)}\n`);
            }
          });
          return;
        }
        if (isOpencommentsCommand(command.name)) {
          // flow 333: `/opencomments <owner/repo> <pr>` — a one-shot check,
          // not a modal, same reasoning as `/staledocs`/`/jevrules`.
          const cwd = inspectorCwd();
          const argv = line.trim().split(/\s+/).slice(1);
          const [repoArg, prArg] = argv;
          const prNumber = prArg !== undefined ? Number(prArg) : Number.NaN;
          if (repoArg === undefined || !Number.isInteger(prNumber) || prNumber <= 0) {
            io.onSystem?.("Usage: /opencomments <owner/repo> <pr>\n");
            return;
          }
          io.onSystem?.(`review-jev-comments: checking open comments on ${repoArg}#${prNumber}…\n`);
          trackCommandWork(async () => {
            try {
              io.onSystem?.(`${await runOpencommentsForShell(cwd, repoArg, prNumber)}\n`);
            } catch (error) {
              io.onSystem?.(`review-jev-comments: ${error instanceof Error ? error.message : String(error)}\n`);
            }
          });
          return;
        }
        if (isJevContractCommand(command.name)) {
          // flow 335: a one-shot check on the working diff, not a modal —
          // see `jev-contract-command.ts`'s own header for why.
          const cwd = inspectorCwd();
          io.onSystem?.("review-jev-contract: checking claims against the working diff…\n");
          trackCommandWork(async () => {
            try {
              io.onSystem?.(`${await runJevContractForShell(cwd)}\n`);
            } catch (error) {
              io.onSystem?.(`review-jev-contract: ${error instanceof Error ? error.message : String(error)}\n`);
            }
          });
          return;
        }
        if (isJevTriageCommand(command.name)) {
          // flow 340: a one-shot advisory triage of the latest review
          // package, not a modal — see `jev-triage-command.ts`'s own header.
          const cwd = inspectorCwd();
          io.onSystem?.("review-jev-triage: triaging the latest review package…\n");
          trackCommandWork(async () => {
            try {
              io.onSystem?.(`${await runJevTriageForShell(cwd)}\n`);
            } catch (error) {
              io.onSystem?.(`review-jev-triage: ${error instanceof Error ? error.message : String(error)}\n`);
            }
          });
          return;
        }
        if (isRewindCommand(command.name)) {
          showRewind();
          return;
        }
        if (isTurnGuardCommand(command.name)) {
          // flow 329 (AC5): `/guard` alone opens the modal; `/guard on|off`
          // toggles + persists, mirroring `/think <mode>`'s own arg-vs-bare
          // shape above.
          const arg = line.trim().split(/\s+/).slice(1).join(" ").trim().toLowerCase();
          if (arg === "on" || arg === "off") {
            setGuardEnabled(arg === "on");
            return;
          }
          if (arg.length > 0) {
            io.onSystem?.(`Unknown /guard argument '${arg}'. Usage: ${TURN_GUARD_COMMAND} [on|off]\n`);
            return;
          }
          showTurnGuard();
          return;
        }
        if (isJevProfileCommand(command.name)) {
          // flow 344: `/jevprofile` opens a modal over every `review.jev.*`
          // key next to its measured verdict, with enter/space to toggle one
          // key and `a` to apply the recommended profile — see
          // `jev-profile-inspector.ts`'s header for why this is a modal and
          // not a bare on/off command like `/guard`/`/route` above (there is
          // no single boolean to toggle; there are nine).
          showJevProfile();
          return;
        }
        if (isRouteCommand(command.name)) {
          // flow 338 (AC7): `/route on|off` toggles + persists; bare `/route`
          // prints the current state (no modal — see `route-command.ts`'s
          // header for why).
          const arg = line.trim().split(/\s+/).slice(1).join(" ").trim().toLowerCase();
          if (arg === "on" || arg === "off") {
            setRoutingEnabled(arg === "on");
            return;
          }
          if (arg.length > 0) {
            io.onSystem?.(`Unknown /route argument '${arg}'. Usage: ${ROUTE_COMMAND} [on|off]\n`);
            return;
          }
          io.onSystem?.(`Route: ${renderRoutingSidebarValue(routingEnabled, routingRoutedCount, routingLastCategory)}\n`);
          return;
        }
        if (isEditGuardCommand(command.name)) {
          // flow 343: `/editguard on|off` toggles + persists (in the PROJECT's
          // `.metaproject/tasks.config.json`, not per-user shell config);
          // bare `/editguard` opens the modal — status, threshold, recent
          // flags, today's counts, and its own in-modal `t` toggle.
          const arg = line.trim().split(/\s+/).slice(1).join(" ").trim().toLowerCase();
          if (arg === "on" || arg === "off") {
            void setEditGuardEnabled(arg === "on");
            return;
          }
          if (arg.length > 0) {
            io.onSystem?.(`Unknown /editguard argument '${arg}'. Usage: ${EDIT_GUARD_COMMAND} [on|off]\n`);
            return;
          }
          showEditGuard();
          return;
        }
        if (isRefSlashCommand(command.name)) {
          // Linked projects (`.metaproject/linked-projects.json`): list, add, remove.
          const root = opts.session?.cwd ?? process.cwd();
          trackCommandWork(async () => io.onSystem?.(`${await runRefSlashLine(root, line)}\n`));
          return;
        }
        if (isProjectContextCommand(command.name)) {
          const parsed = parseProjectContextCommand(line);
          if (parsed.kind === "invalid") {
            io.onSystem?.(`${parsed.message}\n`);
          } else if (parsed.kind === "set") {
            void setProjectContextEnforcement(parsed.mode);
          } else {
            showProjectContext(parsed.tab);
          }
          return;
        }
        if (isRenderingCommand(command.name)) {
          // flow 395: how Telegram replies are written. Bare prints the mode and what each does;
          // with a mode it saves it, and serve reads it before the next message part.
          const arg = line.trim().split(/\s+/).slice(1).join(" ");
          trackCommandWork(async () => io.onSystem?.(await runRenderingCommand(arg)));
          return;
        }
        if (isTrailCommand(command.name) || isNotesCommand(command.name)) {
          // flow 393: the working memory, as text. Both read the live session's slate.json.
          const arg = line.trim().split(/\s+/).slice(1).join(" ");
          const dir = liveSlateSession()?.dir;
          trackCommandWork(() =>
            (isTrailCommand(command.name) ? runTrailCommand(arg, dir) : runNotesCommand(arg, dir)).then((text) => io.onSystem?.(text)),
          );
          return;
        }
        if (isAssistantCommand(command.name)) {
          // flow 540: the operator assistant's status and pending requests, as text.
          const arg = line.trim().split(/\s+/).slice(1).join(" ");
          trackCommandWork(() => runAssistantCommand(arg, opts.configDir).then((text) => io.onSystem?.(text)));
          return;
        }
        if (isDiagCommand(command.name)) {
          // flow 487: dump the tool-call diagnostics and say where.
          io.onSystem?.(runDiagCommand());
          return;
        }
        if (isExternalAgentsCommand(command.name)) {
          // flow 373: the shell's one-step opt-in to the agent RUNTIME (the same
          // enable/disable the CLI calls). Not `/external`, the privacy switch.
          const arg = line.trim().split(/\s+/).slice(1).join(" ");
          trackCommandWork(() => runExternalAgentsCommand(arg, opts.session?.cwd ?? process.cwd()).then((text) => io.onSystem?.(text)));
          return;
        }
        if (isExternalCommand(command.name)) {
          // flow 346: `/external on|off` toggles + persists the PER-USER
          // layer; bare `/external` prints the full status block (no modal —
          // see the flow's own AC8 scope note, mirroring `/route`'s header).
          const arg = line.trim().split(/\s+/).slice(1).join(" ").trim().toLowerCase();
          if (arg === "on" || arg === "off") {
            trackCommandWork(() => setExternalEnabled(arg));
            return;
          }
          if (arg.length > 0) {
            io.onSystem?.(`Unknown /external argument '${arg}'. Usage: ${EXTERNAL_COMMAND} [on|off]\n`);
            return;
          }
          showExternalStatus();
          return;
        }
        if (isSettingsCommand(command.name)) {
          showSettings();
          return;
        }
        if (isQuickStartCommand(command.name)) {
          showQuickStart();
          return;
        }
        if (command.name === "/bus") {
          runBusCommand(line);
          return;
        }
        if (command.name === "/copy") {
          // Always the newest block: a slash command can only be submitted from
          // the composer, and in nav mode the composer is blurred — so there is
          // no reachable "focused block wins" case to honor here (`y` covers it).
          // Falls back to the last fenced code block in the reply text when
          // there is no registered block (a fence has no registry entry).
          if (!copyNewestOrLastCode()) {
            io.onSystem?.("Nothing to copy yet.\n");
          }
          return;
        }
        if (command.name === "/theme") {
          const arg = line.trim().split(/\s+/).slice(1).join(" ").trim();
          if (arg.length > 0) {
            runThemeCommand(arg);
            return;
          }
          openThemePicker(otui, chrome, {
            current: getThemeId(),
            mode: r.themeMode,
            renderer: r,
            ...inspectorKeys,
            onApply: (id) => {
              applyTheme(id);
            },
          });
          return;
        }
        if (command.name === "/doctor") {
          // Flow 353 (AC2): same aggregate report `keryx doctor` prints,
          // inside the session — one call into the shared builder, never a
          // second implementation of any one check.
          trackCommandWork(async () => {
            const report = await buildDoctorReport(sessionCwd);
            io.onSystem?.(`${formatDoctorReport(report)}\n`);
          });
          return;
        }
        if (command.name === "/setup") {
          openSetup(line);
          return;
        }
        if (command.name === "/game") {
          showGame(line);
          return;
        }
        if (command.name === "/mode") {
          runModeCommand(line);
          return;
        }
        if (command.name === "/reasoning") {
          // Flow 268 T16 (AC11). No arg: show the effective level and its
          // precedence source. With an arg: set THIS session's override
          // (mutating the live `deps` directly so the very next turn picks
          // it up — see `AgentDeps.reasoningEffort`'s doc comment on why a
          // plain mutable field, not a getter, is enough here), thread it to
          // `commands/shell.ts` via `opts.setReasoningOverride` so a later
          // `/model`/`/connect` rebuild keeps it, and persist it to
          // `ShellConfig` so a fresh `keryx shell` process keeps it too.
          runReasoningCommand(line.trim().split(/\s+/).slice(1).join(" ").trim());
          return;
        }
        if (command.name === "/plan") {
          runPlanCommand(line);
          return;
        }
        if (command.name === "/model") {
          detachSlashWork((async () => {
            const detected = opts.redetect !== undefined ? await opts.redetect() : opts.detected;
            const prov = detected.find((d) => d.name === currentSel.provider);
            // Registered providers fetch their live, filterable list; others use detected.
            const models = prov !== undefined ? await modelsForPicker(prov) : undefined;
            const notice =
              prov === undefined || models === undefined
                ? undefined
                : modelPickerNotice(prov.label ?? prov.name, models);
            const chosen = await chrome.withOverlay(() => pickModelInTui(otui, chrome, models?.models ?? [], notice));
            if (chosen !== undefined) {
              await switchTo(
                currentSel.baseUrl === undefined
                  ? { provider: currentSel.provider, model: chosen }
                  : { provider: currentSel.provider, model: chosen, baseUrl: currentSel.baseUrl },
              );
              // SLATE-2a `/model`-switch Anchors auto-inject (AC4). `switchTo`
              // already reassigned `currentSel` above, so it carries the NEW
              // provider/model here. Wrapped so a slate read/write failure
              // degrades silently rather than aborting a model switch that
              // already succeeded (mirrors the `closeSlateSession` close
              // triggers elsewhere in this file, which are similarly
              // best-effort bookkeeping around a real user-visible action).
              try {
                await applyRuntimeSwitchToSlate({
                  slateSession,
                  runtime: { provider: currentSel.provider, model: currentSel.model },
                  history,
                  // Review finding 6: without this, the pushed Anchors-block
                  // message is not archived/persisted until some UNRELATED
                  // later event happens to fire `onHistoryChange`.
                  onHistoryChange: io.onHistoryChange,
                });
              } catch (err) {
                io.onSystem?.(
                  `slate anchors update failed (ignored): ${err instanceof Error ? err.message : String(err)}\n`,
                );
              }
            } else {
              input.focus();
            }
          })());
          return;
        }
        if (command.name === "/interrupt") {
          io.onSystem?.("◇ no active main turn to interrupt.\n");
          return;
        }
        if (command.name === "/queue") {
          // The queue only exists while main is busy (FIFO-drain empties it
          // the instant a turn frees up), so outside a busy turn it is empty.
          io.onSystem?.(queueListingText());
          return;
        }
        if (command.name === "/delegate") {
          runDelegate(line);
          return;
        }
        if (command.name === "/connect") {
          detachSlashWork((async () => {
            const detected = opts.redetect !== undefined ? await opts.redetect() : opts.detected;
            // flow 471: ONE "Providers" dialog (Connected / Add provider). It
            // opens on the Add tab when nothing is connected yet, so there is
            // no "nothing found" dead end to report here.
            const ns = await chrome.withOverlay(() =>
              selectProviderModelInTui(otui, chrome, detected, {
                onlyConnected: true,
                env: process.env,
                onConnected: () => connectedProviders.invalidate(),
                // flow 304 AC7: disconnecting the provider the session is
                // CURRENTLY using neither switches provider nor interrupts
                // a turn — this only reports it. The session keeps
                // whatever it already loaded into memory this run;
                // `disconnectProvider` has already cleared the env var
                // for THIS process when it was keryx-saved, so a LATER
                // `/connect` (or a fresh launch) no longer offers it.
                onDisconnected: (name, sharedWith) => {
                  connectedProviders.invalidate();
                  // flow 304 review finding #2: the RESULT must name
                  // every other provider a shared env var also
                  // disconnected (e.g. built-in zai/zai-coding sharing
                  // ZAI_API_KEY) — the row-nav step's own confirmation
                  // text already warned about this before the operator
                  // confirmed; this is the durable, transcript-printed
                  // follow-up.
                  if (sharedWith.length > 0) {
                    io.onSystem?.(`◇ ${name} disconnected — this also disconnected: ${sharedWith.join(", ")}.\n`);
                  }
                  if (name === currentSel.provider) {
                    io.onSystem?.(
                      name === "openai-codex"
                        ? `◇ ${name} disconnected — it stays selected, but the next turn requires a new login. Run /connect to log in again or to switch.\n`
                        : `◇ ${name} disconnected — this session keeps its already-loaded credential until you /connect another provider or restart.\n`,
                    );
                  }
                },
              }),
            );
            if (ns !== undefined) {
              await switchTo(ns);
            }
            // Wizard steps close without refocusing the composer (flow 270), so
            // it comes back here, once, whichever way the wizard ended.
            input.focus();
          })());
          return;
        }
        openHelp(); // /help
        return;
      }
      if (!skipSlashRouting && !agentShaped && line.startsWith("/")) {
        // A real command belonging to the OTHER mode (`/models`)
        // says so; only a genuinely unknown token is "unknown" (S4 parity with
        // the readline surfaces).
        const removedHint = removedCommandHint(line);
        io.onSystem?.(describeUnavailableCommand(line, "agent") ?? `Unknown command: ${line}${removedHint === undefined ? "" : `. ${removedHint}`}\n`);
        const help = renderCommandHelp("agent");
        addBlock({ kind: "output", fullText: help, summary: "Available commands", lineCount: help.trimEnd().split("\n").length }, {
          hint: "ctrl+o · Enter to expand",
          collapsedPreview: help.trimEnd().split("\n").slice(0, 8).join("\n"),
          maxLines: 500,
        });
        io.onSystem?.(helpText());
        return;
      }
      // Flow 275 T7 (specification §4.3, AC4): a `turns` lease holding this
      // instance starts no new main-agent turn from an operator line — it
      // goes to the main queue instead, same as the busy-branch hold above,
      // and runs once the lease is released (`leaseHoldController`).
      // `task-notification`/`bus-message` origins are already kept out of
      // this point by their own wake sites' `isIdle` ("not held"); this is a
      // defensive no-op for either, never an empty-line turn or a queue push.
      if (leaseView()?.held() === true) {
        if (fromHub) return;
        if (origin === "operator" || origin === "agent-message") {
          const position = turnLoop.enqueue(line, displayLine, source, agentShaped ? "agent-message" : undefined);
          io.onSystem?.(`◇ ${leaseView()?.banner() ?? "held"} — queued as q${position}.\n`);
        }
        return;
      }
      // Flow 481 T8: an `<hc from="…">…</hc>` line is another agent talking, not the
      // operator, so it is labelled with the sender instead of the user's own mark
      // (one shaped like that which does not parse, as an unknown agent).
      // A Telegram line is the operator's own words, whatever its shape: it keeps
      // its `tg ❯` mark and is never treated as an agent message.
      const hcEcho = source === undefined ? hcTranscriptEcho(line, agentShaped) : undefined;
      const echoLine = hcEcho !== undefined ? summarizeSubmittedLine(hcEcho.line) : displayLine;
      const userEcho = appendUserEcho(otui, r, transcript, {
        id: `ub${uid++}`,
        line: echoLine,
        fullWidth: true,
        // Flow 376: a line from the Telegram topic says so (`tg ❯ ...`).
        ...(source === TG_SOURCE ? { marker: TG_ECHO_MARKER } : fromHub ? { marker: "hub ❯" } : hcEcho !== undefined ? { marker: hcEcho.marker } : {}),
      });
      chrome.registerUserPrompt(userEcho, echoLine, hcEcho?.marker);
      transcript.add(
        new otui.TextRenderable(r, {
          id: `h${uid++}`,
          content: otui.t`${roleChunk(otui, "accent", "●")} ${boldChunk(otui, "keryx")}  ${dimChunk(otui, hhmm())}`,
          marginTop: 1,
        }),
      );

      // Hard pre-router: "обогати вики" → list pages + interactive plan, then run
      // wikiEnrich in-process (no model thrash on search_code).
      // (Not for a line from Telegram: that path opens a local picker nobody there can answer.
      // Not for an agent's hc message either, for the same reason: it goes to the model framed.)
      if (source === undefined && !agentShaped && isWikiEnrichIntent(line)) {
        const startedAt = Date.now();
        const operation = foregroundOperation.begin();
        // The busy flag is `startBusy`/`stopBusy` now (the chrome owns it); the
        // first statement of the IIFE below runs synchronously, so the shell is
        // marked busy before `runLine` returns, exactly as it was.
        void (async () => {
          try {
            startBusy("planning wiki enrich…");
            const plan = await planWikiEnrich(process.cwd());
            if (foregroundOperation.signal.aborted || foregroundOperation.isDisposed) return;
            stopBusy();

            const maxList = 40;
            const draftLines = plan.drafts.slice(0, maxList).map((p) => `  · ${p.relativePath}`);
            const moreDrafts =
              plan.drafts.length > maxList ? `  · … +${plan.drafts.length - maxList} more drafts` : "";
            transcript.add(
              new otui.TextRenderable(r, {
                id: `we-list${uid++}`,
                content: otui.t`${dimChunk(otui, 
                  [
                    `Wiki enrich plan: ${plan.drafts.length} draft · ${plan.accepted.length} accepted · ${plan.forceTargets.length} total`,
                    ...(plan.drafts.length > 0 ? ["Drafts:", ...draftLines, ...(moreDrafts ? [moreDrafts] : [])] : ["Drafts: (none)"]),
                    plan.accepted.length > 0
                      ? `Accepted (need --force): ${plan.accepted.length} page(s)`
                      : "Accepted: (none)",
                  ].join("\n"),
                )}`,
                marginTop: 1,
              }),
            );

            if (plan.forceTargets.length === 0) {
              transcript.add(
                new otui.TextRenderable(r, {
                  id: `we-empty${uid++}`,
                  content: otui.t`${roleChunk(otui, "attention", "No wiki pages found. Run `keryx wiki collect` first.")}`,
                }),
              );
              return;
            }

            const choice = await pickWikiEnrichMode(otui, r, chrome.dock, {
              draftCount: plan.drafts.length,
              acceptedCount: plan.accepted.length,
              total: plan.forceTargets.length,
            }, inspectorCwd());
            if (foregroundOperation.signal.aborted || foregroundOperation.isDisposed) return;
            input.focus();

            if (choice === "cancel") {
              transcript.add(
                new otui.TextRenderable(r, {
                  id: `we-cancel${uid++}`,
                  content: otui.t`${dimChunk(otui, "Wiki enrich cancelled.")}`,
                }),
              );
              return;
            }

            if (choice === "drafts" && plan.drafts.length === 0) {
              transcript.add(
                new otui.TextRenderable(r, {
                  id: `we-nodraft${uid++}`,
                  content: otui.t`${roleChunk(otui, "attention", "No draft pages. Choose force enrich all, or collect new drafts.")}`,
                }),
              );
              return;
            }

            const force = choice === "force";
            const targets = force ? plan.forceTargets : plan.drafts;
            // Keep side workers; drop previous enrich page slots only.
            fleet.clearMatching((w) => w.id !== MAIN_AGENT_ID && !isSideWorkerId(w.id));
            setMainAgent("running", force ? "force-all" : "drafts");
            for (const p of targets) {
              fleet.upsert({
                id: p.relativePath,
                label: shortWorkerLabel(p.relativePath),
                status: "queued",
                detail: "queued",
                model: `${currentSel.provider}/${currentSel.model}`,
              });
            }
            paintFleet();

            startBusy(`wiki enrich ${force ? "(force all)" : "(drafts)"}…`);
            const result = await wikiEnrich({
              cwd: process.cwd(),
              all: true,
              force,
              provider: currentSel.provider,
              model: currentSel.model,
              signal: foregroundOperation.signal,
              concurrency: 2, // small parallel swarm; raise via CLI for larger batches
              onPage: (info) => {
                if (foregroundOperation.signal.aborted || foregroundOperation.isDisposed) return;
                setBusyPhase(`enrich ${info.index}/${info.total} [${info.phase}] ${info.path}`);
                setMainAgent("running", `${info.index}/${info.total}`);
                const status =
                  info.phase === "done" ? "done" : info.phase === "failed" ? "failed" : "running";
                fleet.upsert({
                  id: info.path,
                  label: shortWorkerLabel(info.path),
                  status,
                  detail: info.phase,
                  model: `${currentSel.provider}/${currentSel.model}`,
                });
              },
            });
            if (foregroundOperation.signal.aborted || foregroundOperation.isDisposed) return;
            stopBusy();
            setMainAgent(
              result.failed > 0 && result.enriched === 0 ? "failed" : "done",
              `${result.enriched}ok/${result.failed}fail`,
            );
            // Leave final fleet state visible; clear on next enrich run.

            const lines = [
              `provider: ${result.provider} (${result.model})`,
              `credential: ${result.credentialAvailable ? "yes" : "no"}`,
              `mode: ${force ? "force (all statuses)" : "drafts only"}`,
              `enriched: ${result.enriched}  skipped: ${result.skipped}  failed: ${result.failed}`,
            ];
            for (const entry of result.pages.slice(0, 30)) {
              lines.push(`- ${entry.action}: ${entry.path}${entry.reason ? ` — ${entry.reason}` : ""}`);
            }
            if (result.pages.length > 30) {
              lines.push(`- … +${result.pages.length - 30} more`);
            }
            transcript.add(
              new otui.TextRenderable(r, {
                id: `we-res${uid++}`,
                content: otui.t`${dimChunk(otui, lines.join("\n"))}`,
                marginTop: 1,
              }),
            );
            history.push({ role: "user", content: line, provenance: "project" });
            history.push({
              role: "assistant",
              content: lines.join("\n"),
              provenance: "model",
            });
            try {
              saveSession();
            } catch {
              // best-effort
            }
          } catch (cause) {
            if (foregroundOperation.signal.aborted || foregroundOperation.isDisposed) return;
            stopBusy();
            transcript.add(
              new otui.TextRenderable(r, {
                id: `we-err${uid++}`,
                content: otui.t`${roleChunk(otui, "error", `wiki enrich failed: ${cause instanceof Error ? cause.message : String(cause)}`)}`,
              }),
            );
          } finally {
            const operationAborted = foregroundOperation.signal.aborted;
            foregroundOperation.settle(operation);
            finalizeWikiForegroundOperation(
              { aborted: operationAborted, disposed: foregroundOperation.isDisposed },
              {
                stopBusy,
                complete: () => {
                  const worked = formatDuration(Date.now() - startedAt);
                  transcript.add(
                    new otui.TextRenderable(r, {
                      id: `w${uid++}`,
                      content: otui.t`${dimChunk(otui, `worked for ${worked}`)}`,
                      marginTop: 1,
                    }),
                  );
                  focusComposer(); // never steal focus from an active block-nav mode (R3)
                  drainSites.onForegroundOperationComplete();
                },
              },
            );
          }
        })();
        return;
      }

      // Clear enrich/page workers only — keep concurrent side workers visible.
      fleet.clearMatching((w) => w.id !== MAIN_AGENT_ID && !isSideWorkerId(w.id));
      // A fresh turn starts with a clean subagent sidebar (and a fresh child
      // tool-call/runtime budget) instead of piling this turn's spawns on top
      // of whatever the previous turn(s) left behind.
      sessions.clear();
      deps.resetSubagentBudget?.();
      const operation = foregroundOperation.begin();
      const sharedTurn = {
        token: operation, id: crypto.randomUUID(), preview: "",
        origin: shellTurnOrigin({ origin, source, agentShaped }),
      };
      hubTurn = sharedTurn;
      // Flow 376: a turn that came from Telegram has its reply, its approvals and its run
      // time limit handled by the bridge; every other turn resets that state.
      remoteQueue.turnStarted(source === TG_SOURCE ? source : undefined);
      // The bridge says whether it took the line as a Telegram turn (it does not when remote control is off).
      const telegramTurn = source === TG_SOURCE && remoteBridge?.telegramTurnActive === true;
      // flow 268 T26: defensive reset — a missed `onReasoningEnd` from a
      // PRIOR turn (abort/error path; the root cause is fixed in
      // `commands/agent.ts`) must never leak stale live-preview text or
      // suppress this turn's own `onReasoningStart`. See `attachBlockIo`'s
      // doc comment.
      blockIo.resetReasoningLiveState();
      setMainAgent("running", "waiting");
      startBusy("waiting for model");
      const startedAt = Date.now();
      let turnFailed = false;
      const prevOnSystem = io.onSystem;
      io.onSystem = (text) => {
        if (/\[error\]|\[budget\]|\[stopped\]/i.test(text)) {
          turnFailed = true;
        }
        prevOnSystem?.(text);
      };
      // Flow 341 (AC3) / flow 483: THIS turn's own token sums, kept apart from the session's
      // cumulative counter (`attachUsageIo`'s `totalIn`/`totalOut`, wired once at shell setup).
      // Flow 354 (L-11): `cacheReadTokens` is a SUBSET of `inputTokens` and is never added to it;
      // flow 387 T16: so is `cacheWriteTokens`. The shell's single usage hook (`turnUsageSlot`)
      // forwards to this turn's handler; `io` is NOT wrapped again here, or each turn would stack
      // another wrapper and count usage once per earlier turn.
      const turnUsage = createTurnUsage({
        tracker: () => usageTracker,
        cost: (t) =>
          estimateTurnCostUsd({
            providerId: deps.providerId,
            modelId: deps.modelId,
            inputTokens: t.input,
            outputTokens: t.output,
            cacheReadTokens: t.cacheRead,
            cacheWriteTokens: t.cacheWrite,
          }),
        // Flow 468 (AC20): the busy footer shows THIS turn's tokens, and the
        // cost only when the stored model profile prices the model.
        onUpdate: (t, costUsd) => {
          turnFooter.tokensIn = t.input;
          turnFooter.tokensOut = t.output;
          turnFooter.costUsd = costUsd;
          pushBusyFooter();
        },
      });
      const turnUsageSink = (usage: NormalizedUsage): void => turnUsage.onUsage(usage);
      turnUsageSlot.set(turnUsageSink);
      // --- Claude-style "next step" suggestion (placeholder + Tab accept) ---
      // After a settled main turn with an empty queue, ask the model for ONE
      // short follow-up and show it as the composer placeholder. Fail-closed:
      // no credential, a timeout, an error, a superseded/cancelled request
      // (AC14 — see `suggestionGate`), or a sanitizer-discarded reply simply
      // shows nothing — never blocks the shell, never throws into the turn's
      // finally chain.
      const suggestNextStep = async (): Promise<void> => {
        const { signal, isCurrent } = suggestionGate.start();
        try {
          // Flow 268 T18 (AC12): the advisor must never see reasoning text.
          // `buildNextStepPrompt` reads `role` and `content` and nothing else,
          // so that guarantee is now a property of a tested function rather
          // than of this closure's current text (flow 277).
          const prompt = buildNextStepPrompt(history);
          const result = await runModelTurn({
            // AC14: the CURRENT selection — `/connect`/`/model` may have
            // rebuilt `currentSel` since this turn started.
            provider: currentSel.provider,
            model: currentSel.model,
            system: prompt.system,
            user: prompt.user,
            maxOutputTokens: 40,
            requestId: `suggest-next-step-${Date.now()}`,
            signal,
            onModelCall: recordCallSpend,
          });
          // A new turn, a new suggestion request, or composer activity may
          // have superseded/cancelled this one while it was in flight — a
          // late reply must never reach the composer (AC14).
          if (!isCurrent() || !result.credentialAvailable) {
            return;
          }
          const next = sanitizeNextStepSuggestion(result.text);
          if (next === undefined) return;
          chrome.showSuggestion(next);
        } catch {
          // fail-closed: never surface an error for an optional hint
          // (including an aborted request — AbortError lands here too)
        }
      };
      // Flow 338: resolve routing BEFORE the turn starts — bounded, so this
      // never hangs the shell, but necessarily sequential with dispatch
      // since the routed provider/model must be known before `runAgentTurn`
      // is called. Wrapped in its own async IIFE so `runLine` itself stays
      // synchronous (its existing contract — every other call site awaits
      // nothing from it).
      //
      // Flow 411: JEV and the independent fallback share one monotonic
      // CLASSIFY_TURN_TIMEOUT_MS budget (3s), including cancellation.
      //
      // `sessionDeps` captures the OUTER (session) `deps` here, before the
      // IIFE's own block-scoped `deps` shadows the name below — a `const`
      // declared INSIDE that block would see its own (uninitialized) `deps`
      // due to hoisting, not the outer one.
      const sessionDeps = deps;
      void (async () => {
        // Shadows the outer `deps` for the lifetime of this one turn only —
        // `sessionDeps` (above) keeps a stable handle on the session's own
        // deps for the bus-field carry-forward below, while the shadowed
        // `deps` is what actually reaches `runAgentTurn`, keeping that
        // dispatch call's own text identical to every pre-flow-338 turn
        // (source-text audits in `turn-guard-shell-wiring.test.ts` key off
        // it).
        let deps = sessionDeps;
        const turnSignal = foregroundOperation.signal;
        let routingOutcome: RoutingClassifierTurnResult | undefined;
        if (routingEnabled && origin === "operator" && !agentShaped && line.trim().length > 0) {
          try {
            let baselineCapabilities: RoutingCapability[] = [];
            try {
              const capabilities = sessionDeps.provider.describe().capabilities;
              baselineCapabilities = [
                ...(capabilities.toolCalls ? ["tools" as const] : []),
                ...(capabilities.vision ? ["vision" as const] : []),
                ...(capabilities.structuredOutput ? ["structured-output" as const] : []),
              ];
            } catch {
              // Missing provider metadata proves no capability; the resolver remains conservative.
            }
            routingOutcome = await runRoutingClassifierForTurn(line, {
              enabled: routingEnabled,
              signal: turnSignal,
              // Flow 338 scoping note (routing-classifier-source.ts's own
              // header): Jev is tried whenever a credential resolves AND
              // routing itself is on — `/route on` IS the opt-in (PRD §9.2's
              // "opted in" clause), there is no separate Jev-only toggle in
              // this flow.
              jevEnabled: routingEnabled,
              cwd: opts.session?.cwd ?? process.cwd(),
              detected: opts.detected ?? [],
              providers: () => loadRoutingProviders(opts.redetect),
              sessionProvider: currentSel.provider,
              sessionModel: currentSel.model,
              requestId: sessionDeps.idSeq(),
              requirements: {
                capabilities: sessionDeps.tools.length > 0 ? ["tools"] : [],
                inputTokensRequired: estimateRequestTokens(
                  [...history, { content: line }],
                  sessionDeps.systemInstruction,
                  sessionDeps.tools.map((tool) => tool.definition),
                ),
                outputTokensReserved: sessionDeps.maxOutputTokens ?? resolveAgentMaxOutputTokens(),
              },
              baselineCapabilities,
              ...(opts.describeProvider === undefined ? {} : { describeProvider: opts.describeProvider }),
            });
          } catch {
            // fail-closed: classification must never block or fail the turn.
          }
          if (!turnSignal.aborted && routingOutcome?.blockTurn === true) {
            io.onSystem?.(`${renderRoutingBlockedMessage(routingOutcome.fallbackReason ?? "no-eligible-model")}\n`);
            foregroundOperation.settle(operation);
            if (!foregroundOperation.isDisposed) stopBusy();
            return;
          } else if (!turnSignal.aborted && routingOutcome?.routingExecution !== undefined) {
            const routingExecution = routingOutcome.routingExecution;
            const prepared = await prepareRoutingCandidate<AgentDeps>({
              ...routingExecution,
              signal: turnSignal,
              selectionTimeoutMs: Math.max(0, routingExecution.selectionDeadline - performance.now()),
              prepare: async (target, decisionId, signal) => {
                const allowed = await routingExecution.beforeIo(target, decisionId, { signal });
                if (!allowed.ok) return allowed;
                if (signal.aborted) return { ok: false, reason: "cancelled" };
                try {
                  const routedBaseUrl = routedProviderBaseUrl({ providerId: currentSel.provider, baseUrl: currentSel.baseUrl }, target.providerId);
                  const value = target.providerId === sessionDeps.providerId && target.modelId === sessionDeps.modelId
                    ? sessionDeps
                    : await opts.makeAgentDeps({ provider: target.providerId, model: target.modelId, ...(routedBaseUrl === undefined ? {} : { baseUrl: routedBaseUrl }) }, liveSlateSession, busClientRef);
                  if (value.providerId !== target.providerId || value.modelId !== target.modelId) {
                    return { ok: false, reason: "config-invalid" };
                  }
                  return { ok: true, value };
                } catch {
                  return { ok: false, reason: "model-unavailable" };
                }
              },
            });
            if (!prepared.ok || turnSignal.aborted) {
              if (!turnSignal.aborted && !prepared.ok) io.onSystem?.(`${renderRoutingBlockedMessage(prepared.reason)}\n`);
              foregroundOperation.settle(operation);
              if (!foregroundOperation.isDisposed) stopBusy();
              return;
            }
            deps = {
              ...prepared.value,
              ...(sessionDeps.busInbox !== undefined ? { busInbox: sessionDeps.busInbox } : {}),
              ...(sessionDeps.busAck !== undefined ? { busAck: sessionDeps.busAck } : {}),
              ...(sessionDeps.busLeases !== undefined ? { busLeases: sessionDeps.busLeases } : {}),
              provider: createMeteredRoutingProvider({
                provider: prepared.value.provider,
                target: prepared.target,
                receipt: prepared.receipt,
                budget: routingExecution.budget,
                selectionTimeoutMs: Math.max(0, routingExecution.selectionDeadline - performance.now()),
                beforeIo: routingExecution.beforeIo,
                estimatedCostUsd: (request) => routingExecution.estimatedCostUsd(request, prepared.target),
                actualCostUsd: ({ request, usage, estimatedCostUsd }) => routingExecution.actualCostUsd(
                  request,
                  prepared.target,
                  usage,
                  estimatedCostUsd,
                ),
                journal: routingExecution.journal,
              }),
            };
            if (prepared.receipt.previousDecisionId !== undefined) {
              io.onSystem?.(`[route fallback: ${prepared.target.providerId}/${prepared.target.modelId} (${prepared.receipt.fallbackReason})]\n`);
            }
            if (prepared.value !== sessionDeps) {
              routingRoutedCount += 1;
              routingLastCategory = routingOutcome.category;
              refreshRoutingSidebar();
              if (prepared.receipt.previousDecisionId === undefined) {
                const tag = renderRoutingTagLine(routingOutcome);
                if (tag !== undefined) io.onSystem?.(`${tag}\n`);
              }
            }
          } else if (!turnSignal.aborted && routingOutcome?.routed !== undefined) {
            try {
              deps = {
                ...(await opts.makeAgentDeps({ provider: routingOutcome.routed.providerId, model: routingOutcome.routed.modelId }, liveSlateSession, busClientRef)),
                onContextCompaction,
                ...(sessionDeps.busInbox !== undefined ? { busInbox: sessionDeps.busInbox } : {}),
                ...(sessionDeps.busAck !== undefined ? { busAck: sessionDeps.busAck } : {}),
                ...(sessionDeps.busLeases !== undefined ? { busLeases: sessionDeps.busLeases } : {}),
              };
              // Preparation can settle after cancellation; do not report a
              // successful route for an executor that will never dispatch.
              if (!turnSignal.aborted) {
                routingRoutedCount += 1;
                routingLastCategory = routingOutcome.category;
                refreshRoutingSidebar();
                const tag = renderRoutingTagLine(routingOutcome);
                if (tag !== undefined) io.onSystem?.(`${tag}\n`);
              }
            } catch {
              deps = sessionDeps;
              // Legacy routing keeps its established session-model fallback.
              if (!turnSignal.aborted) io.onSystem?.("[route fallback: selected model could not be prepared; check availability and external policy; using session model]\n");
            }
          } else if (!turnSignal.aborted) {
            if (routingOutcome?.routingExecution === undefined) {
              io.onSystem?.(`${renderRoutingFallbackLine(routingOutcome)}\n`);
            }
          }
        }
        // Flow 341 (AC3, wired to PR #737's classifier): captured
        // unconditionally, once per turn — whether or not the `if` above even
        // ran, and whether the resolved assignment routed to another model or
        // resolved to `session-default` (still a real classifier answer, just
        // "run the session's own model"). `recordTurnTaskCostBestEffort`
        // below falls back to `"default"` itself when this is `undefined`
        // (routing off, not an operator turn, or every stage refused).
        const turnCategory: RoutingCategory | undefined = routingOutcome?.category;
        // flow 329: starts collecting THIS turn's tool calls/final text fresh —
        // must run before `runAgentTurn` so no early tool call is missed.
        if (!foregroundOperation.accepts(operation)) {
          foregroundOperation.settle(operation);
          if (!foregroundOperation.isDisposed) stopBusy();
          return;
        }
        deps = { ...deps, onContextCompaction: (result) => {
          if (foregroundOperation.accepts(operation)) onContextCompaction(result);
        } };
        guardCollector.reset(line);
        const foregroundIo = createForegroundAgentIoFacade(foregroundOperation, operation, io, telegramTurn ? telegramTurnIo : fromHub ? hubTurnIo : {});
        // The rewind point goes behind the origin note a restored session still owes, so `/rewind` to its first
        // turn keeps the note. The note is asked for with the origin and the session the turn below is given, and
        // through the facade of this operation, so a turn that is no longer the accepted one reports nothing. The
        // first turn of a restored session waits here for the state of the checkout: a turn stopped during that
        // wait is not run and gets no point.
        const turnStopped = (): boolean => turnSignal.aborted || !foregroundOperation.accepts(operation);
        if (!turnStopped()) {
          await beginRewindableTurn({
            io: foregroundIo, deps, history, syncArchive, archive: () => archive, recorder: rewindRecorder, prompt: line,
            cancelled: turnStopped,
            turn: {
              ...(agentShaped ? { origin: "agent-message" as const } : origin === "operator" ? {} : { origin }),
              ...(slateSession !== undefined ? { slateSession } : {}),
            },
          });
        }
        if (!foregroundOperation.accepts(operation)) {
          foregroundOperation.settle(operation);
          if (!foregroundOperation.isDisposed) stopBusy();
          return;
        }
        if (!turnSignal.aborted) turnMark.open(liveSession.dir);
        const onToolCall = foregroundIo.onToolCall;
        foregroundIo.onToolCall = (name, input) => {
          sharedTurn.preview = "";
          onToolCall?.(name, input);
        };
        const onAttemptInterrupted = foregroundIo.onAttemptInterrupted;
        foregroundIo.onAttemptInterrupted = () => {
          sharedTurn.preview = "";
          onAttemptInterrupted?.();
        };
        foregroundIo.onAssistantDelta = (text, firstChunk) => {
          if (origin !== "operator" || agentShaped || !hubShare?.active ||
              !foregroundOperation.accepts(operation) || turnSignal.aborted) return;
          if (firstChunk) sharedTurn.preview = "";
          // Keep lookahead for redaction at the preview's byte limit.
          const remaining = liveShellLimits.messageBytes + 512 - sharedTurn.preview.length;
          if (remaining > 0) sharedTurn.preview += text.slice(0, remaining);
        };
        // Captured now, while `operation` is still the active one — `.signal`
        // throws once `foregroundOperation.settle(operation)` below clears it,
        // and by the time the guard's own deferred continuation (further down)
        // wakes up from its `await`, a NEW turn may already be active, whose
        // signal would say nothing about whether THIS turn was cancelled.
        // Flow 481 T8: an hc agent message reaches the model framed as one (and the
        // history stores that framed text); every other line is passed as typed. A
        // Telegram line is the operator's own words and is never framed.
        const modelLine = source === undefined
          ? agentShaped && !looksLikeHcMessage(line) ? `${HC_PASTED_HEADER}\n\n${line}` : frameSubmittedLine(line)
          : line;
        const issueDir = liveSlateSession()?.dir;
        const externalContext = issueShellSource(issueDir, modelLine, history.some(row => row.role === "user" && !row.injected));
        const finishIssueActivity = startIssueSessionActivity(issueDir);
        // A line the operator queued while this turn runs comes before any reminder the managed-review gate would add.
        deps.hasPendingUserInput = () => turnLoop.queue.length > 0;
        void (turnSignal.aborted ? Promise.resolve() : runAgentTurn(foregroundIo, deps, history, modelLine, {
        ...(externalContext ? { externalContext } : {}),
        signal: turnSignal,
        recovery: {},
        ...(agentShaped ? { origin: "agent-message" as const } : origin === "operator" ? {} : { origin }),
        ...(slateSession !== undefined ? { slateSession, pruneArchive: true } : {}),
      })).finally(() => {
        finishIssueActivity?.();
        turnUsageSlot.clear(turnUsageSink);
        const accepted = settleForegroundOperation(foregroundOperation, operation);
        if (!accepted) {
          turnMark.close();
          if (!foregroundOperation.isDisposed) stopBusy();
          return;
        }
        // Flow 376: the reply of a Telegram-originated turn goes back to the topic
        // (a no-op for any other turn). Cancelled and failed turns say so there.
        void remoteQueue.turnSettled({ failed: turnFailed, aborted: turnSignal.aborted });
        if (foregroundOperation.isDisposed) {
          turnMark.close();
          return;
        }
        refreshRewindSidebar();
        const worked = formatDuration(Date.now() - startedAt);
        stopBusy();
        // SLATE-16 binds a workspace mid-turn, on the action-intent turn's
        // FIRST action — the sidebar can only reflect that once the turn
        // that decided it has actually settled.
        void refreshWorkspaceSidebar();
        // A settled turn may have proposed something, or wrap-up may have
        // just run — the "keryx itself periodically figures out what needs
        // review" behavior this badge exists for.
        void refreshReviewSidebar();
        // Flow 300 (AC7): whatever the turn wrote — a trigger record, a new
        // governance report — reaches the sidebar now, not on the next tick.
        void ops.afterTurn();
        // flow 329 (AC2/AC4): fired with `void`, never awaited here — the
        // guard runs AFTER the turn has already settled and must never delay
        // the user's next prompt. `runTurnGuard` itself never throws (every
        // failure mode degrades to an unflagged, `skipped` result), and this
        // is a defensive second layer around that, same idiom `suggestNextStep`'s
        // own catch above uses for an optional, best-effort side effect.
        if (guardEnabled) {
          const guardTranscript = guardCollector.transcript();
          void (async () => {
            try {
              const guardResult = await runTurnGuard(guardTranscript, { enabled: guardEnabled });
              // Item 2 (PR #720 review): `runTurnGuard` awaits an up-to-8s Jev
              // round trip — the renderer may have been destroyed, or this
              // turn's own operation cancelled, while it was in flight. Same
              // idiom the other deferred continuations near here use right
              // after their own `await` (`foregroundOperation.signal.aborted
              // || foregroundOperation.isDisposed`, e.g. the wiki-enrich
              // plan/pick continuations above) — `turnSignal` (captured
              // before `settle()` above, since `foregroundOperation.signal`
              // throws once no operation is active, and a later turn's own
              // signal would say nothing about THIS one) stands in for
              // `foregroundOperation.signal` here. A late guard result must
              // never touch history, the sidebar, or the system line of a
              // shell/turn that is already gone.
              if (turnSignal.aborted || foregroundOperation.isDisposed) return;
              recordGuardResult(guardResult);
              refreshGuardSidebar();
              if (guardResult.verdict.flagged) {
                io.onSystem?.(`${renderTurnGuardNoticeLine(guardResult.verdict)}\n`);
              }
            } catch {
              // best-effort — the guard must never surface an error into the shell
            }
          })();
        }
        setMainAgent(turnFailed ? "failed" : "done", turnFailed ? "error" : "idle");
        // Flow 341 (AC3): fired with `void`, never awaited here — same
        // "runs after settle, must never delay the next prompt" idiom the
        // turn-guard dispatch right above already uses for its own
        // best-effort side effect.
        void recordTurnTaskCostBestEffort({
          providerId: deps.providerId,
          modelId: deps.modelId,
          inputTokens: turnUsage.totals.input,
          outputTokens: turnUsage.totals.output,
          ...(turnUsage.totals.cacheRead > 0 ? { cacheReadTokens: turnUsage.totals.cacheRead } : {}),
          ...(turnUsage.totals.cacheWrite > 0 ? { cacheWriteTokens: turnUsage.totals.cacheWrite } : {}),
          success: !turnFailed,
          ...(turnCategory !== undefined ? { category: turnCategory } : {}),
        });
        try {
          flushSessionCheckpoint();
        } catch {
          // best-effort persist
        }
        // The settled turn is on disk: from here its files may be copied.
        turnMark.close();
        if (sessionLease.canPersist()) emitSessionSyncSignal({ type: "turn-completed", handle: liveSession, surface: "shell-tui", interactive: true });
        transcript.add(
          new otui.TextRenderable(r, { id: `w${uid++}`, content: otui.t`${dimChunk(otui, `worked for ${worked}`)}`, marginTop: 1 }),
        );
        // No exact provider usage → show an estimated context size (never stuck at 0).
        if (!hasExactUsage) {
          const est = estimateContextTokens(history);
          chrome.setHeaderMeta(`~${fmtTokens(est)}`);
          sbContext.content = otui.t`${dimChunk(otui, `~${est.toLocaleString()} tokens (est)`)}`;
        }
        focusComposer(); // never steal focus from an active block-nav mode (R3)
        // Only suggest a next step when nothing is already queued — a queued
        // turn is the real next step and would immediately overwrite the hint.
        if (!forceHandoff.hasPending && turnLoop.queue.length === 0 && !turnFailed) {
          void suggestNextStep();
        }
        // The turn has fully settled (stopBusy/setMainAgent already ran). A forced item (AC6) wins
        // over FIFO order, then the queue drains (AC7); the bus wakes only when the drain found
        // nothing queued to run instead (flow 274 T7, specification §5.3: FIFO-first, like the
        // task-notification wake below).
        drainSites.onTurnSettle();
      });
      })();
    };

    // --- flow 265 (AC7/AC8): wake on a finished task, only when idle ---------
    //
    // Subscribed HERE rather than beside the store's `setBackgroundJobListener`
    // (which runs far earlier): `runLine` is defined above this point, and a
    // listener registered before it would close over a binding that is not
    // initialised yet.
    //
    // Idle means both halves — nothing running in the foreground AND nothing
    // the operator queued. A queued message is the real next step and the
    // drain sites (`drainSites`) keep draining it first; a notification that
    // jumped that queue would answer a question nobody asked yet. Flow 275 T7
    // (specification §4.3, AC4): a `turns` lease holding this instance is a
    // third reason to stay "not idle". This test does not look at detached
    // slash work (flow 441, F-025); the bus-wake controller's own `isIdle`
    // right below does, via `drainSites.workInFlight()`.
    deps.jobRegistry?.onCompletion(() => {
      const busy = sessionTransferInProgress || chrome.isBusy() || foregroundOperation.isActive;
      const idle = !busy && turnLoop.queue.length === 0 && leaseView()?.held() !== true;
      if (!idle) {
        return;
      }
      if (consecutiveAutoWakes >= resolveMaxAutoWake()) {
        io.onSystem?.(
          "◇ a shell task finished; automatic wakes are capped, so it will be reported with your next message.\n",
        );
        return;
      }
      consecutiveAutoWakes += 1;
      runLine("", "task-notification");
    });

    // --- flow 274 (agent bus P3, T7; specification §5.3): wake on a bus
    // message, only when idle — same idle test, same shared
    // `consecutiveAutoWakes` counter/cap as the task-notification wake
    // immediately above. Assigned here (not inline where `onPeers`/the
    // turn-settle site call it) for the SAME reason that wake is subscribed
    // here rather than earlier: `runLine`, `turnLoop` and
    // `consecutiveAutoWakes` are all declared above this point, in scope now.
    //
    // review r1 F11: the decision/print/wake wiring itself now lives in
    // `createBusWakeController` (`./bus-wake.ts`), unit-tested directly there
    // (`bus-wake.test.ts`) instead of only through this file's source text.
    // review r1 F4: `hasBusDeps` guards against waking while a poll lands
    // during the join-success `deps` rebuild's own `await`, before
    // `deps.busInbox`/`deps.busAck` are attached — a wake right then would
    // start a turn with nothing to drain, burning the auto-wake budget on an
    // empty round.
    busWakeController = createBusWakeController({
      // Flow 275 T7 (specification §4.3, AC4): "not held" joins the SAME
      // idle test the task-notification wake uses right below — a `turns`
      // lease holding this instance must block a bus wake exactly like it
      // blocks every other route into a new main-agent turn.
      isIdle: () =>
        !destroyed &&
        !drainSites.workInFlight() &&
        turnLoop.queue.length === 0 &&
        leaseView()?.held() !== true,
      inbox: busInbox,
      getWakes: () => consecutiveAutoWakes,
      incWakes: () => {
        consecutiveAutoWakes += 1;
      },
      cap: () => resolveMaxAutoWake(),
      runWake: () => runLine("", "bus-message"),
      printCapped: () => {
        io.onSystem?.(BUS_WAKE_CAPPED_NOTICE);
      },
      hasBusDeps: () => deps.busInbox !== undefined,
    });

    // Flow 275 (agent bus P4, T7; specification §5.2 step 5, AC4): drains the
    // queue the moment a `turns` lease releases this instance, and skipped
    // while any queue work is in flight (a turn, an operation, a hand-off or a detached slash
    // command: that work's own end drains, and draining here too would double-dispatch).
    leaseHoldController = createLeaseHoldController({
      isHeld: () => leaseView()?.held() === true,
      onRelease: () => drainSites.onLeaseRelease(),
    });

    // --- flow 387: run a command for the Telegram topic and collect what it printed -------------
    //
    // A slash command prints through `io.onSystem` or a toast; some finish later and register that
    // work with `trackCommandWork`. The helper wraps both outputs for the duration, waits for the
    // work this command started, then for the output to be quiet for two beats. It never waits for a
    // model turn: a command from the topic that arrives while the operator's own turn runs must not
    // be held by it. Success is the handler's: it did not throw and its tracked work did not fail.
    const captureShellOutput = async (run: () => void | Promise<void>): Promise<CommandOutcome> => {
      const chunks: string[] = [];
      let active = true;
      let ok = true;
      const previous = io.onSystem;
      const previousToast = chrome.showToast;
      const capture = (text: string): void => {
        if (active) chunks.push(text);
        previous?.(text);
      };
      const captureToast = (message: string): void => {
        if (active) chunks.push(`${message}\n`);
        previousToast(message);
      };
      const before = new Set(commandWork);
      commandWorkFailures.length = 0;
      io.onSystem = capture;
      chrome.showToast = captureToast;
      try {
        await run();
        let seen = chunks.length;
        let quiet = 0;
        while (quiet < 2 || [...commandWork].some((work) => !before.has(work))) {
          await new Promise<void>((resolve) => setTimeout(resolve, 150));
          if (chunks.length !== seen) {
            seen = chunks.length;
            quiet = 0;
          } else {
            quiet += 1;
          }
        }
      } catch (error) {
        ok = false;
        chunks.push(`${error instanceof Error ? error.message : String(error)}\n`);
      } finally {
        active = false;
        if (io.onSystem === capture) {
          if (previous) io.onSystem = previous;
          else delete io.onSystem;
        }
        if (chrome.showToast === captureToast) chrome.showToast = previousToast;
      }
      if (commandWorkFailures.length > 0) {
        ok = false;
        chunks.push(`${commandWorkFailures.splice(0).join("\n")}\n`);
      }
      return { output: chunks.join("").trim(), ok };
    };

    // The shell's own transcript line for a command that came from the topic and does not go through
    // `runLine` (the two that are answered from state here).
    const echoRemoteCommand = (line: string): void => {
      transcript.add(
        new otui.TextRenderable(r, {
          id: `c${uid++}`,
          content: otui.t`${roleChunk(otui, "accent", commandEchoText(line, TG_SOURCE))}`,
          marginTop: 1,
        }),
      );
    };

    // `/status` as text for the topic: the same snapshot the modal shows, without its provider-limit
    // lookups (no network call for a status line), plus the mode and the queue. The window is the
    // loop's own, which costs no call.
    const remoteStatusText = async (): Promise<string> => {
      const cwd = inspectorCwd();
      const [workspaces, flows] = await Promise.all([loadInspectorWorkspaces(cwd), loadInspectorFlows(cwd)]);
      const window = agentContextWindow(deps);
      const snapshot = buildSessionInfoSnapshot({
        ...(window !== undefined ? { limits: { contextWindow: window } } : {}),
        usageTable: formatUsageTable(usageTracker.snapshot()),
        summary: liveSession.summary,
        selection: currentSel,
        version: packageJson.version,
        usage: lastUsage,
        estimateTokens: estimateContextTokens(history),
        sessionText: history.map((message) => message.content).join("\n"),
        workspaces,
        flows,
      });
      return (
        `${formatSessionInfoText(snapshot).trimEnd()}\n\n` +
        `Mode: ${formatModeInForce(modeForTurn(true))}${readOnly ? " (read-only on)" : ""}\n` +
        `Turn: ${chrome.isBusy() ? "running" : "idle"} · queue: ${turnLoop.queue.length} waiting`
      );
    };

    // What the topic runs for a text command. `/status` and `/mode` answer from state: the modal
    // and the picker they open in the shell have nothing to send, and `/mode auto` was already
    // confirmed with a button press in the topic, so the shell's own dialog is not asked again.
    const runRemoteCommand = async (line: string): Promise<CommandOutcome> => {
      const name = findAgentCommand(line, "agent")?.name;
      const first = (line.trim().split(/\s+/)[1] ?? "").toLowerCase();
      if (name === "/status") {
        echoRemoteCommand(line);
        return await captureShellOutput(async () => {
          io.onSystem?.(`${await remoteStatusText()}\n`);
        });
      }
      // `/mode` typed in the topic changes the SHELL's mode, exactly as typed in the shell (flow 396):
      // there is no Telegram-only mode. A bare `/mode` shows the mode in force for turns from the
      // topic and where it comes from. `ask` runs directly; `trust` and `auto` were confirmed with a
      // button press before they got here, so the shell's own dialog is not asked again.
      const modeWords = line.trim().split(/\s+/).slice(1).filter((word) => word.length > 0);
      if (name === "/mode" && (first === "" || ((first === "ask" || first === "trust" || first === "auto") && modeWords.length === 1))) {
        echoRemoteCommand(line);
        return await captureShellOutput(() => {
          if (first === "ask" || first === "trust" || first === "auto") commitPermissionMode(first);
          io.onSystem?.(`Permission mode: ${formatModeInForce(modeForTurn(true))} (ask, trust or auto)\n`);
        });
      }
      if (sessionTransferInProgress && name !== "/exit") {
        return { ok: false, output: sessionTransferNotice };
      }
      return await captureShellOutput(() => runLine(line, "operator", TG_SOURCE));
    };

    // --- flow 376: remote control (the Telegram topic) -----------------------
    //
    // Created here, like `busWakeController`, because the host closes over `runLine` and
    // `turnLoop`, which exist only now. Creating the bridge starts nothing: remote control
    // is OFF until `/remote-control <name>` (or the modal's `o`) calls `enable()`. A line
    // from Telegram enters the session exactly like a typed one: idle, `runLine`; busy, the
    // ordinary main queue (the same `qN` rows, labelled `[tg]`).
    const shellIsBusy = (): boolean =>
      sessionTransferInProgress ||
      chrome.isBusy() ||
      foregroundOperation.isActive ||
      forceHandoff.isAwaitingSettlement ||
      turnLoop.queue.length > 0 ||
      leaseView()?.held() === true;
    const hubShellBusy = (): boolean => shellIsBusy() || chrome.overlayActive() || turnLoop.drain.workInFlight();
    // Hub calls a closed set of read-only commands. Message input still bypasses shell slash routing.
    const hubCommands = [
      { name: "help", description: "Show commands available in this connected shell" },
      { name: "status", description: "Show shell session status and usage" },
      { name: "usage", description: "Show token counts and active time" },
      { name: "models", description: "List models for the active provider" },
    ];
    let hubModels: { provider: string; baseUrl: string | undefined; models: string[] } | undefined;
    const hubModelId = (provider: string, model: string): string =>
      createHash("sha256").update(JSON.stringify([provider, model])).digest("hex");
    const hubModelChoices = (): Array<{ id: string; label: string; model: string }> => {
      const { provider, model, baseUrl } = currentSel;
      if (hubModels?.provider !== provider || hubModels.baseUrl !== baseUrl) {
        // The shell's model picker owns provider discovery. Reuse it once per selected endpoint,
        // outside the poll, so credentials and endpoints stay on this machine.
        const cache = { provider, baseUrl, models: [] as string[] };
        hubModels = cache;
        void (async () => {
          const detected = opts.redetect !== undefined ? await opts.redetect() : opts.detected;
          const target = detected.find((candidate) => candidate.name === provider);
          if (target === undefined) return;
          const resolved = await modelsForPicker(baseUrl === undefined ? target : { ...target, baseUrl });
          cache.models = resolved.models;
        })().catch(() => undefined);
      }
      return [...new Set([model, ...hubModels.models])]
        .slice(0, liveShellLimits.candidateCount)
        .map((candidate) => ({
          id: hubModelId(provider, candidate),
          label: `${provider} / ${candidate}`,
          model: candidate,
        }));
    };
    const hubUsage = ({ tokensIn, tokensOut, cacheRead, cacheWrite, activeMs }: LiveShellUsage): LiveShellUsage =>
      ({ tokensIn, tokensOut, cacheRead, cacheWrite, activeMs });
    const inspectHubShell = (): LiveShellContext => {
      const usage = usageTracker.snapshot();
      const approval = hubApprovalDock?.prompt ?? terminalApprovals.values().next().value;
      const phase = approval !== undefined || (chrome.isBusy() && busyPhase.startsWith("waiting for your"))
        ? "waiting-input"
        : chrome.isBusy() && (busyPhase.startsWith("thinking") || busyPhase === "waiting for model")
          ? "thinking"
          : hubShellBusy() ? "working" : undefined;
      return {
        commands: hubCommands,
        model: {
          currentId: hubModelId(currentSel.provider, currentSel.model),
          candidates: hubModelChoices().map(({ id, label }) => ({ id, label })),
        },
        ...(usage.turnRunning || usage.turns > 0 ? { usage: { turn: hubUsage(usage.turn), session: hubUsage(usage.session) } } : {}),
        ...(approval !== undefined ? { approval } : {}),
        ...(phase !== undefined ? { phase } : {}),
      };
    };
    const handleHubShare = async (action: HubShareAction): Promise<void> => {
      const notice = (message: string): void => { if (!destroyed) io.onSystem?.(`${message}\n`); };
      const hubText = hubShareMessages("terminal");
      if (action === "usage") { notice(hubShareUsage); return; }
      if (action === "off") {
        void closeHubShare();
        notice(hubText.turnedOff);
        return;
      }
      const connecting = startingHubShare !== undefined || hubShare?.active === true;
      if (action === "status" || connecting) {
        notice(hubShare?.connected === true ? hubText.on : connecting ? hubText.connecting : hubText.off);
        return;
      }
      if (!sessionLease.canPersist()) {
        notice(hubText.leaseLost);
        return;
      }
      const pending = new AbortController();
      startingHubShare = pending;
      try {
        const transport = await import("../lib/hub-machine/live-shell-share");
        if (pending.signal.aborted || destroyed || !sessionLease.canPersist()) return;
        hubModels = undefined;
        const share = transport.LiveShellShare.open(sessionCwd, {
          sessionId: () => liveSession.summary.id,
          storedCopy: storedCopyOfOpenSession,
          history: nativeHistory,
          preview: () => currentHubTurn() !== undefined && !foregroundOperation.signal.aborted ? hubTurn?.preview : undefined,
          isBusy: hubShellBusy,
          turnId: currentHubTurn,
          turnOrigin: () => (currentHubTurn() !== undefined ? hubTurn?.origin : undefined),
          submit: (text) => {
            if (destroyed || sessionTransferInProgress || !sessionLease.canPersist()) return false;
            runLine(text, "operator", "hub");
            return true;
          },
          stop: (turnId) => sessionLease.canPersist() && currentHubTurn() === turnId && foregroundOperation.cancel("stop requested in Team Hub"),
          inspect: inspectHubShell,
          invoke: (name) => {
            if (!share.active || destroyed || !sessionLease.canPersist() || hubShellBusy()) return false;
            switch (name) {
              case "help":
                return { output: hubCommands.map((command) => `/${command.name} · ${command.description}`).join("\n") };
              case "status":
                return {
                  output: `Model: ${currentSel.provider}/${currentSel.model}\n` +
                    `Queued: ${turnLoop.queue.length}\n\n${formatUsageTable(usageTracker.snapshot())}`,
                };
              case "usage":
                return { output: formatUsageTable(usageTracker.snapshot()) };
              case "models":
                return { output: hubModelChoices().map((model) => model.label).join("\n") };
              default:
                return false;
            }
          },
          selectModel: async (id) => {
            const before = currentSel;
            const stillAllowed = () => hubShare === share && share.active && !destroyed &&
              sessionLease.canPersist() && !hubShellBusy() && currentSel === before;
            if (!stillAllowed()) return false;
            const next = hubModelChoices().find((candidate) => candidate.id === id);
            if (next === undefined) return false;
            if (next.model === before.model) return true;
            if (!await switchTo({ ...before, model: next.model }, stillAllowed)) return false;
            const switchedHistory = history;
            try {
              await applyRuntimeSwitchToSlate({
                slateSession: liveSlateSession(),
                history: switchedHistory,
                onHistoryChange: (kind) => {
                  if (history === switchedHistory && sessionLease.canPersist()) io.onHistoryChange?.(kind);
                },
                runtime: { provider: before.provider, model: next.model },
              });
            } catch {
              // The selected runtime already changed, as in the terminal's model picker.
            }
            return true;
          },
          answerApproval: (id, decision) =>
            hubApprovalDock?.prompt.id === id && hubApprovalDock.answer(decision),
          notice,
        });
        hubShare = share;
        share.start();
        notice(hubText.starting);
      } catch (cause) {
        if (!pending.signal.aborted) notice(hubShareOpenFailure(hubText, cause));
      } finally {
        if (startingHubShare === pending) startingHubShare = undefined;
      }
    };
    remoteBridge = new RemoteBridge({
      host: {
        sessionId: () => liveSession.summary.id,
        project: () => sessionCwd,
        hubLink: () => hubSessionLink(storedCopyOfOpenSession()),
        isBusy: shellIsBusy,
        // The streaming loop writes the assistant message in place while a turn runs: only then is
        // the newest answer in `history` unfinished. A queued line or another holder of the lease
        // makes the shell busy without making that answer incomplete.
        turnRunning: () => chrome.isBusy() || foregroundOperation.isActive,
        sessionState: () => ({ queued: turnLoop.queue.length, mode: formatModeInForce(modeForTurn(true)) }),
        runLine: (text, updateId) => remoteQueue.runTelegramLine(text, updateId),
        enqueue: (text, updateId) => remoteQueue.enqueueTelegramLine(text, updateId),
        notice: (text) => io.onSystem?.(`${text}\n`),
        cancelTurn: () => foregroundOperation.cancel("remote run time limit"),
        recordOn: (name) => {
          if (!sessionLease.canPersist()) return;
          try {
            liveSession = recordRemoteOn(liveSession, name);
          } catch {
            // history is best-effort: remote control still works without it
          }
        },
        recordOff: () => {
          // Also fires when the topic leaves with /new or /resume (sessionLeaving): a device login started from
          // the topic ends whenever remote control goes off.
          remoteDeviceLogin?.abort();
          if (!sessionLease.canPersist()) return;
          try {
            liveSession = recordRemoteOff(liveSession);
          } catch {
            // best-effort, as above
          }
        },
        // Remote control going off: its queued lines have no topic to answer in. Drop
        // them from the shell queue and hand their text to the bridge, which says so.
        dropQueuedTelegramLines: () => remoteQueue.dropQueuedTelegramLines(),
        // Flow 387: slash commands and button pickers from the topic. Each member is a thin
        // call into code the shell already has; none of them shows or accepts a credential.
        runCommand: runRemoteCommand,
        busyRefusal: (line) => {
          const command = findAgentCommand(line, "agent");
          const decision = classifyBusyDispatch({
            line,
            commandName: command?.name,
            isSessionInfo: isSessionInfoCommand(line),
            isFlows: isFlowsCommand(line),
            isWorkspace: isWorkspaceCommand(line),
            isReview: isReviewCommand(line),
            isMcp: isMcpToolsCommand(line),
            isMcpConsumer: isMcpConsumerCommand(line),
          });
          // A slash line is never queued as chat from the topic, so "not a command" is a refusal too.
          return decision === "deferred" || decision === "not-a-command" ? BUSY_REASON : undefined;
        },
        listProviders: async () => {
          const { connected } = await connectedProviders.get();
          return connected.map((prov) => ({
            id: prov.name,
            label: prov.label ?? prov.name,
            ...(prov.name === currentSel.provider ? { current: true } : {}),
          }));
        },
        // Flow 471: the Add provider list of Telegram's /connect. The label, whether it is connected and
        // whether it offers a device login; never a key, an address or an env var name. The connected set
        // is the one `listProviders` just probed (see `connectedProviders`).
        listAddableProviders: async () => {
          const { detected, connected } = await connectedProviders.get();
          const connectedNames = new Set(connected.map((prov) => prov.name));
          return detected
            .filter((prov) => prov.name !== "fake")
            .map((prov) => ({
              id: prov.name,
              label: prov.label ?? prov.name,
              connected: connectedNames.has(prov.name),
              deviceLogin: catalogAllows(prov.name, "device-code"),
            }));
        },
        // The same probe as the Add provider tab's [Test]; the reply is fixed text, never a provider's own error.
        testProvider: (providerId) => testProviderForRemote(providerId, { probe: (id) => probeProviderConnection(id, { requireCredential: true }) }),
        // Device login only: the code and link go to the chat through `notify` (public by design); the tokens go to the
        // user-global store and never leave it. One at a time; ended when remote control goes off or the shell closes.
        connectWithDeviceLogin: (providerId, notify) =>
          (remoteDeviceLogin ??= createRemoteDeviceLogin({ isBusy: shellIsBusy, onConnected: () => connectedProviders.invalidate() })).connect(providerId, notify),
        listModels: async (providerId) => {
          const detected = opts.redetect !== undefined ? await opts.redetect() : opts.detected;
          const name = providerId ?? currentSel.provider;
          const prov = detected.find((d) => d.name === name);
          if (prov === undefined) return undefined;
          const resolved = await modelsForPicker(prov);
          return {
            provider: prov.label ?? prov.name,
            models: resolved.models.map((id) => ({
              id,
              label: id,
              ...(name === currentSel.provider && id === currentSel.model ? { current: true } : {}),
            })),
          };
        },
        switchModel: async (modelId, providerId) => {
          const detected = opts.redetect !== undefined ? await opts.redetect() : opts.detected;
          const name = providerId ?? currentSel.provider;
          const prov = detected.find((d) => d.name === name);
          if (prov === undefined) return { output: "That provider is not connected here.", ok: false };
          const baseUrl = name === currentSel.provider ? currentSel.baseUrl : prov.baseUrl;
          await switchTo(
            baseUrl === undefined ? { provider: name, model: modelId } : { provider: name, model: modelId, baseUrl },
          );
          try {
            await applyRuntimeSwitchToSlate({
              slateSession,
              runtime: { provider: currentSel.provider, model: currentSel.model },
              history,
              onHistoryChange: io.onHistoryChange,
            });
          } catch {
            // best-effort bookkeeping around a switch that already happened, as `/model` does
          }
          return { output: `Model: ${currentSel.provider}/${currentSel.model}`, ok: true };
        },
        listSessions: async () =>
          listSessions(sessionCwd).map((row) => ({
            id: row.id,
            label: `${shortSessionId(row.id)} · ${row.title}`,
            ...(row.id === liveSession.summary.id ? { current: true } : {}),
          })),
        resumeSession: async (id) => {
          const found = findSession(sessionCwd, id);
          if (found === undefined) return { output: "Session not found in this project.", ok: false };
          const outcome = await captureShellOutput(() => resumeSessionInteractive(found));
          // The switch happened when the live session is now the one asked for.
          return liveSession.summary.id === found.id ? { ...outcome, ok: true } : { ...outcome, ok: false };
        },
        onChange: () => {
          liveRemotePanel?.refresh();
          for (const listener of [...remoteModalListeners]) listener();
          // A Telegram turn starting or ending changes which mode is in force; the mode row follows.
          paintModeRow();
        },
        // Flow 399: the whole conversation (the archive keeps what compaction removed from the
        // context), and whether this session was resumed, for the automatic restore.
        history: nativeHistory,
        sessionResumed: () => sessionResumed,
      },
    });

    // --- block navigation mode (Ctrl+O … Esc) — flow 109 D-3 ----------------
    // The mode itself is `createBlockNavController` (transcript-blocks.ts); all
    // that is left here is subscribing it. Registered through the `onKeypress`
    // wrapper rather than by reaching for the private `_internalKeyInput` symbol
    // directly (risk R2); the chrome's `/`-menu router is the other consumer.
    onKeypress(r, (key) => {
      if (!isHistoryShortcut(key) || chrome.overlayActive() || sessionTransferInProgress) return;
      key.preventDefault();
      key.stopPropagation();
      showHistory();
    });
    onKeypress(r, (key) => {
      nav.handleKey(key);
    });

    // --- queue-nav mode (Ctrl+Q ... Esc) -- flow 170 T5 ---------------------
    // Same subscription mechanism as block-nav directly above; the mode's own
    // arbitration is via `chrome.addOverlaySource` (registered next to
    // `queueNavActive`'s declaration), not a new key-routing primitive.
    onKeypress(r, (key) => {
      handleQueueNavKey(key);
    });
    chrome.onEscapeInterrupt(() => {
      if (!foregroundOperation.cancel("interrupted by Escape")) return false;
      io.onSystem?.("◇ main turn interrupted (Esc).\n");
      return true;
    });

    // Both a composer Enter and a `/`-menu selection arrive here: the chrome has
    // already trimmed the line, cleared the composer and closed the dropdown.
    chrome.onSubmit((line, draft) => {
      runLine(line, "operator", undefined, false, draft);
    });
    // Text pasted into an open dialog (herdr-core types a child's report that way) never answers it; it is
    // queued the way a busy agent-shaped line is, framed as text of unknown authorship (HC_PASTED_HEADER).
    // An idle shell would start a turn at once, with a picker still open: hold the text until the choice closes.
    setChoicePasteSink(
      chrome.dock,
      (text, afterClose) => {
        const line = text.trim();
        if (line.length === 0) return;
        if (afterClose === true) {
          // held while a picker was open on an idle shell: through the queue the drain owns, which waits for any
          // detached slash work (`workInFlight`) instead of starting a turn beside it
          turnLoop.enqueue(line, summarizeSubmittedLine(line), undefined, "agent-message");
          drainSites.onLeaseRelease();
          return;
        }
        runLine(line, "agent-message");
      },
      // A modal taking typed text behind the dialog (a token entry, say) may be the paste's real target: never to the model.
      () => choicePasteDecision(otui, r, chrome.dock, chrome.isBusy()),
    );

    // Typed input is accepted and neither the resume picker nor the held-session choice owns the screen
    // any more, and the submit handler above exists: only now may herdr-core see `idle` (it types a
    // template's first task on the first report; a line typed before `onSubmit` would be cleared and dropped).
    hostStatus.markReady();

    // Flow 481 T7: the positional prompt is the first turn. Submitted only here — after
    // `hostStatus.markReady()` and any resume picker / held-session choice, with `runLine`
    // defined — through `runLine`, the very function a typed line + Enter reaches.
    const initialPrompt = opts.takeInitialPrompt?.()?.trim();
    if (initialPrompt !== undefined && initialPrompt.length > 0 && opts.admitInitialPrompt?.(initialPrompt) !== false) {
      runLine(initialPrompt, "operator", undefined, true);
    }

    // Session sync notices for the open session, printed the way the Hub live-share notices are. Subscribing prints
    // the problem that session already has, so one recorded during the startup picker is not lost.
    attachFullScreenSyncNotices({
      slot: sessionSyncNotices,
      sessionDir: () => liveSession.dir,
      print: (text) => { io.onSystem?.(text); },
      destroyed: () => destroyed,
    });
    try { await done; } finally { sessionSyncNotices.detach(); }
    return true;
  } catch {
    return false;
  } finally {
    // herdr-core: remove the status first (sync, never throws, no-op outside a herdr-core pane), so a
    // slow or failing teardown await below cannot leave a stale `working`/`blocked` in the core.
    hostStatus.exit();
    closeMenuDecision?.();
    const preservation = await finalizeShell?.();
    // Flow 376: closing the shell deregisters from serve, which archives the topic (flow 419).
    // Idempotent: the destroy hook above usually started it already.
    await remoteBridge?.disable();
    await closeHubShare();
    // review r1 F9: leave the bus before releasing the lease (specification
    // §5.4's order) — idempotent either way, the exit paths above usually
    // did both already.
    leaveBusThenRelease({
      leaveBus: () => liveBus?.leave(),
      releaseLease: () => sessionLease.release(),
    });
    await herdr.release(); // hand the pane back to herdr (no-op outside herdr)
    try {
      renderer?.destroy();
    } catch {
      // best-effort teardown
    }
    if (preservation !== undefined) {
      process.stderr.write(`${preservationProgress(preservation.preserved ? "queued" : "failed")}\n`);
    }
    // Flow 300 review F4: a run-now child is never killed with the shell. Say,
    // once and after the alternate screen is gone, that it keeps running and
    // where its output goes; the ledger watcher shows its outcome next start.
    // Review N6: read what is STILL running at print time, not dispose()'s snapshot.
    liveSchedules?.dispose();
    liveAutoReview?.dispose();
    liveReviewsPanel?.dispose();
    liveApprovals?.dispose();
    liveIntake?.dispose();
    liveDecisions?.dispose();
    liveResearchSync?.dispose();
    liveExternalDiff?.dispose();
    liveOps?.dispose();
    const detachedNote = describeDetachedRuns(liveOps?.inFlightRuns() ?? []);
    if (detachedNote !== undefined) process.stderr.write(`${detachedNote}\n`);
  }
}
