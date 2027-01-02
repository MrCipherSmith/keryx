import { loadLinkedProjectsPromptBlock } from "../lib/linked-projects";
import { acceptShellIssuePreparation, issueShellSource, startIssueSessionActivity } from "../session/issues/runtime";
import { executePlanCommand } from "../session/commands/plan-command";
import { startShellStateExports } from "../session/shell-state-exports";
import { startShellStartupTrace } from "../lib/shell-startup-trace";
import { replayPreservationOutbox, replayProjectPreservationOutboxes } from "../sac/service";
import { createShellFinalizer, preservationProgress } from "../session/shell-finalizer";
import { emitSessionSyncSignal, isInteractiveReplRun } from "../session/sync/signal";
import { hubPickerCheckout } from "../session/sync/hub-picker";
import { quoteRestoredSystemLines } from "../session/restored-history";
import { addRestoreOriginNote } from "../session/sync/restore-note";
import { runReadlineSessions } from "./shell-hub-sessions";
import { hubRestoreModelCheck } from "./hub-restore-model";
import { sessionSyncExitFlush, startSessionSyncSender, type SessionSyncSender } from "../session/sync/sender";
import { sessionSyncNoticesSlot, sessionSyncOutcomeObserver, subscribeSessionSyncNotices } from "../session/sync/status";
import { executeReasoningCommand } from "../session/commands/reasoning";
// Interactive `keryx` shell REPL (flow 021, T6 / AC1-AC4).
//
// `runShell(io, deps)` is the injectable, deterministic REPL core: it reaches NO
// real `process.stdin`/`process.stdout`/TTY. `io` supplies an async line source
// + a write sink; `deps` supplies a `ProviderPort` factory + `clock`/`idSeq` +
// the initial provider/model selection. It keeps an in-memory
// `history: NormalizedMessage[]` (empty at start) and turns each non-slash line
// into one provider streaming turn — see `.metaproject/flows/
// 021-2026-07-13-keryx-interactive-shell/acceptance-criteria.md` (AC1-AC2).
//
// `shellCommand(args)` is the thin TTY wrapper (NOT unit-tested): it wires a real
// `node:readline` line source over `process.stdin`, a `process.stdout` write
// sink, a wall-clock `clock`, a uuid `idSeq`, and a `makeProvider` factory that
// mirrors `harness.ts`'s provider selection (fake / ollama loopback grant /
// anthropic-with-ANTHROPIC_API_KEY). It writes NO managed flow state.
//
// Determinism: `runShell` uses ONLY `deps.clock`/`deps.idSeq` (never `Date.now`
// / `Math.random`). Offline: the core never imports a provider SDK or touches
// the network directly; all provider I/O flows through the injected port.

import { describeAutomaticReviewMode } from "./automatic-review";
import { randomUUID } from "node:crypto";
import { basename, join as joinPath } from "node:path";
import * as readline from "node:readline";
import { menuDecisionHost, menuToolInput } from "../lib/menu-decisions";
import { readMenuApproval } from "./readline-menu-approval";
import { createRewindReadlineCommand } from "../rewind/readline-command";
import { createRewindRecorder, rewindDisabledByEnv } from "../rewind/recorder";
import { buildBusTools } from "../bus/agent-tools";
import { joinBus, type BusClient, type BusPeer } from "../bus/client";
import { displaySafe, formatBusEventLine, makeBusErrorReporter } from "../bus/display";
import { isBusRefusal } from "../bus/errors";
import { isAssignableBusName, LEASE_SCOPES, type LeaseScope } from "../bus/schema";
// Flow 274 (agent bus P3, T7; specification §5.3): delivery to the agent —
// `createBusInbox`/`BusInbox` are T5's (`../bus/inbox.ts`).
import { createBusInbox, type BusInbox } from "../bus/inbox";
// review r1 F1/F10: the throttled drop notifier shared by both surfaces
// (`../tui/bus-wake.ts` also hosts the TUI's bus-wake controller — this
// readline surface has no wake of its own, specification §5.3, but the
// inbox-overflow notice is the SAME fix for both).
import { busInboxFullNotice, createBusDropNotifier } from "../tui/bus-wake";
import { loadOAuthGrant } from "../lib/oauth/grants";
import { mergeLiveCodexModels, startLiveCodexModels } from "./live-codex-models";
import { loadRoutingProviders, routingMaySwitchModel } from "./routing-providers";
import { createSessionRoutingCatalogue } from "../harness/routing/session-catalogue";
import { providerByName, resolveProviderModelParamsByName } from "./providers";
import { makeProvider } from "../harness/provider/make-provider";
import { accountCredentialEnv, isFurtherAccount, providerTypeOf } from "../lib/provider-accounts";
import type {
  NormalizedMessage,
  NormalizedRequest,
  NormalizedUsage,
  ProviderPort,
} from "../harness/provider/types";
import { buildOrientation } from "../ctx/orient";
import { createMetaprojectAdapter } from "../harness/tool/metaproject-adapter";
import type { MetaprojectPort } from "../harness/tool/metaproject-port";
import { buildApprovalContext } from "./agent-approval-context";
import { buildInteractiveAgentTools, interactiveAgentToolNames } from "./interactive-agent-tools";
import { bindScheduledSession, scheduledRefusal, scheduledSessionFromEnv, type ScheduledSession } from "./scheduled-session";
import { createFileEventSink, observeExternalReview, observeReviewProvider, type ShellEvent, type ShellEventSink } from "./shell-events";
import { guardReviewRequests, requestBudgetFile } from "../review/request-budget";
import { approvalCauseLine, causeOfMeta } from "./approval-cause";
import { evaluateShellApproval, formatShellApprovalHints, rememberExactShellGrant } from "./shell-approval";
import {
  catalogDestructiveResolver,
  catalogFingerprintResolver,
  catalogResolver,
  catalogTrustStaleness,
  describeUseToolApproval,
  isMcpToolCall,
  parseMcpTrustCommand,
  promptUseToolApproval,
  runMcpTrustCommand,
  TRUSTED_MARKER,
} from "../mcp-servers/approval-render";
import { connectedMessage, createDefaultSearchProviderController, describeConnectionFailure } from "../harness/search";
import type { SearchProviderDescriptor, SearchProviderId } from "../harness/search";
import { createSpawnSubagentTool } from "../harness/tool/builtin/spawn-subagent-tool";
import { externalRunCall, recordSpend } from "../assistant/spend-ledger";
import { meterModelCalls } from "../harness/provider/model-call-meter";
import { buildSessionSpawnDeps, childProviderBaseUrl, routingCatalogueSpawnDeps, withSessionProvider } from "./spawn-deps";
import { createLazyRunExternal } from "../harness/run-external-factory";
import { createJobRegistry } from "../harness/tool/builtin/background-job-registry";
import type { JobRegistry } from "../harness/tool/builtin/background-job-registry";
import { resolveProjectRoot } from "../lib/contained-path";
import { createMcpRuntime, type McpRuntime } from "../mcp-servers/runtime";

/**
 * Say so when an MCP config file could not be read.
 *
 * On stderr, once, at session start. A malformed `mcp-servers.json` yields
 * zero servers, and zero servers is indistinguishable from "MCP was never
 * configured" — the operator then looks for a bug in the server they just
 * added rather than a comma in the file they just wrote. `createMcpRuntime`
 * carries these instead of throwing precisely so the shell can still open;
 * carrying them and never printing them would be the worse half of that
 * bargain.
 */
function reportMcpProblems(runtime: McpRuntime): void {
  for (const problem of runtime.problems()) {
    console.error(`keryx mcp: ${problem.file} ${problem.message}`);
  }
}
export function formatReviewAgentShutdownWarning(result: Awaited<ReturnType<ReturnType<typeof createReviewAgentHost>["close"]>>, surface: "tui" | "readline"): string | undefined {
  if (result.stopped) return undefined;
  const runs = result.activeRunIds.length === 0 ? "unknown runs" : result.activeRunIds.join(", ");
  return `keryx: Review agents ${surface} shutdown is unconfirmed; external work may still be running (${runs}). Durable run evidence was preserved.`;
}
function reportReviewAgentShutdown(result: Awaited<ReturnType<ReturnType<typeof createReviewAgentHost>["close"]>>, surface: "tui" | "readline"): void {
  const warning = formatReviewAgentShutdownWarning(result, surface);
  if (warning !== undefined) console.error(warning);
}
import { emitBackgroundJob } from "../tui/job-bridge";
import { emitSubagentFleet } from "../tui/subagent-bridge";
import { approveExternalSpawn, externalRunBridgeObserver } from "../tui/external-bridge";
import { callerCatalogueEnv, removeCallerCatalogue, type CatalogueRow } from "../lib/caller-catalogue";
import { exportCallerSession } from "../lib/caller-session";
import { collapseHome } from "../lib/statusbar";
import { metaprojectIncompleteNotice } from "../lib/metaproject-state";
import { LiveMarkdownBlock } from "../lib/live-render";
import { isRenderingCommand, runRenderingCommand } from "../tui/rendering-command";
import { isNotesCommand, isTrailCommand, runNotesCommand, runTrailCommand } from "../tui/working-memory-command";
import { buildSettingsRows, formatSettingsTable } from "../tui/settings-model";
import { loadSettingsSnapshot } from "../tui/settings-state";
import { applyThemeId, formatThemeList, getThemeId, parseThemeId, persistThemeId, themeLabel } from "../tui/theme";
import { estimateContextTokens, launchTuiAgentShell } from "../tui/tui-shell";
import { launchTuiChatShell } from "../tui/chat-shell";
import { findFlowItem, formatFlowDetailText, formatFlowListText, isFlowsCommand } from "../tui/flow-inspector";
import { loadInspectorFlows, loadInspectorWorkspaces } from "../tui/inspector-sources";
import { approvalsSlashText } from "./approvals";
import { permissionsSlashText } from "./permissions-command";
import { remotePolicyText } from "./remote-policy-command";
import { defaultExternalDiffDeps, externalDiffSlashText } from "../tui/external-diff-modal";
import { buildDoctorReport, formatDoctorReport } from "./doctor";
import { renderSetupSlash } from "./setup-guide";
import { computeBotMetrics } from "../review/bot/metrics";
import { parseReviewSystem, resetOperatorDenials, setReviewSystem, type ReviewSystem } from "../review/review-system";
import { createReviewAgentHost } from "./review-agents-runtime/host";
import { keryxConfigDir } from "../lib/config-dir";
import { selfAnsweredLine, terminalSafe } from "../lib/terminal-safe";
import { loadReviewDepth } from "../tui/review-panel";
import { isReviewLayersCommand, isReviewParityCommand, isReviewReadinessCommand, isReviewsCommand, renderReviewLayersText, renderReviewParityText, renderReviewReadinessText, renderReviewsText } from "../tui/reviews-inspector";
import { isRemoteControlCommand, readlineRemoteControlText } from "../tui/remote-control-surface";
import { conversationHistoryText } from "../tui/conversation-history";
import { ChannelsClient } from "../remote/channels-client";
import { remoteAllowedUserIds } from "../remote/channel-record";
import { isChannelsCommand, loadChannelsSnapshot, readlineChannelsText } from "../tui/channels-surface";
import { isIntakeCommand, readlineIntakeText } from "../tui/intake-surface";
import {
  buildSessionInfoSnapshot,
  formatSessionInfoText,
  isSessionInfoCommand,
} from "../tui/session-info";
import { loadSessionLimits, startSessionLimits } from "./model-limits";
import { withContextWindow, withSessionContextWindow } from "../harness/routing/session-capability";
import { reasoningCommandModelOf, reasoningCommandReport } from "./reasoning-report";
import { loadModelProfileStatusRows } from "./model-probe-hint";
import { ENV_REVIEW_SYSTEM } from "../review/review-system";
import { desktopReviewerQuestion } from "../review/desk-reviewer-question";
import { AUTONOMOUS_PROFILE, DESK_REVIEW_HEAD, DESK_REVIEW_SHELL, deskReviewOptions, deskReviewRoutingRoot } from "../review/autonomous-profile";
import { reviewSourceTool } from "../harness/tool/builtin/read-review-source";
import { makeDeskReviewProvider } from "./review-desk-provider";
import { applySavedApiKeys, envWithSavedApiKeys, loadShellConfig, savedEndpointIn, saveShellConfig, withSavedBaseUrls } from "../lib/shell-config";
import { formatReasoningOneLiner, resolveThinkDisplayMode } from "../tui/reasoning-display";
import { parseShellExecCommand, shellPermissionsFingerprint } from "../lib/shell-permissions";
import { extractPatchText } from "../lib/patch-risk";
import { getProjectPermissionMode, setProjectPermissionMode } from "../lib/permission-mode-config";
import {
  DEFAULT_PERMISSION_MODE,
  isPermissionMode,
  PERMISSION_MODES,
  type PermissionMode,
} from "./permission-mode";
import {
  collapseToolOutput,
  colorEnabled,
  indentBlock,
  renderDiff,
  renderMarkdown,
  style,
  summarizeToolArgs,
} from "../lib/ui";
import { blockLabel, looksLikeUnifiedDiff } from "../lib/md-blocks";
import {
  checkVersion,
  formatVersionUpdateAdvisory,
  type VersionCheckResult,
} from "../lib/version-check";
import packageJson from "../../package.json" with { type: "json" };
import { commandsForMode, describeUnavailableCommand, isHistoryCommand, parseDemoteCommand, removedCommandHint } from "./agent-commands";
import { matchSharedSubcommand, runSharedSubcommand, SHARED_SUBCOMMAND_HELP } from "./shell-subcommand-route";
import { armsText, decisionsFollowup, parseDecisionsCommand } from "../tui/decisions-surface";
import { reportText } from "../decisions/service";
import { runScheduleSlashCommand } from "../tui/schedule-command";
// Flow 303 (AC7): grouped `/help` text for the readline surfaces — reached
// ONLY through this core facade (see the zone note in
// `src/standard/help-groups.ts`), never `../standard/help-groups` directly.
// `renderGroupedNamedHelp` groups by the shared table but takes ITS
// descriptions from the caller, so chat/agent wording keeps coming from
// `AGENT_SLASH_COMMANDS` (mode-resolved by `commandsForMode`), never a second,
// independently-drifting copy in `help-groups.ts`.
import { renderGroupedNamedHelp } from "../standard/service";
// Flow 266 (AC8): the demote EFFECT lives with the registry, not with either
// shell, so both dispatch into the same rule instead of growing two.
import { demoteTask } from "../harness/tool/builtin/background-job-registry";
import { runTasksCommand } from "../tui/tasks-command";
import { frameSubmittedLine, herdrCoreSectionFromEnv, keyboardApprovalLine, looksLikeHcMessage } from "../tui/hc-message";
import { formatUsageLine } from "../tui/usage-format";
import {
  type AgentDeps,
  type AgentIO,
  buildAgentSystemInstruction,
  generateControlNonce,
  DEFAULT_MAX_OUTPUT_TOKENS,
  describeReasoningEffortSource,
  describeRoundLimit,
  isReasoningEffortLevel,
  REASONING_EFFORT_LEVELS,
  resolveAgentMaxOutputTokens,
  resolveMaxAutoWake,
  resolveReasoningEffortFields,
  agentCompactAt,
  agentContextWindow,
  runAgentTurn,
  scrubControlNonceFromHistory,
} from "./agent";
import { beginRewindableTurn } from "./rewindable-turn";
import { sessionTurnMarker } from "../lib/session-turn-mark";
import { buildShellHookRuntime, type ShellHookContext } from "./agent-hooks";
import type { HookRuntime } from "../harness/hooks";
import { type DetectedProvider, detectProviders, pickAgentMode, pickProviderModel } from "./select";
import type { ShellDeps, ShellIO, ShellModelParams, ShellSessionOpts } from "./shell-types";
import {
  compactSession,
  createSession,
  exportSessionMarkdown,
  persistCompacted,
  persistHistory,
  resolveProjectRoot as resolveSessionProjectRoot,
  shortSessionId,
  type SessionHandle,
} from "../session";
import {
  latestUnleasedSession,
  openLeasedSession,
  releaseSessionLease,
  SESSION_LEASE_LOST_REASON,
  SessionLeasedError,
  type SessionLeaseHandle,
  gateBoxByLease,
  LOST_LEASE_COMPACT_REFUSAL,
  LOST_LEASE_INPUT_NOTICE,
  needsLostLeaseNotice,
  switchLeasedSession,
  switchPreservedSession,
  watchLeaseLoss,
} from "../session/lease";
import {
  describeLeasedSession,
  describeSkippedSession,
  type LeasedChoice,
  leasedChoiceRows,
} from "../session/lease-choice";
import { closeSlateSession, mintTimestampAttemptId, type SlateSessionRef } from "../session/slate-lifecycle";
import { detachSlateSession } from "../session/slate-lifecycle";
import { runGoalCommand } from "./goal-command";
import { journaledAskUser } from "../tui/ask-user-bridge";
import { callDiagnostics } from "../lib/call-diagnostics";
import { composerDockDiagnostics } from "../tui/composer-choice";
import { isAssistantCommand, runAssistantCommand } from "../tui/assistant-command";
import { isDiagCommand, maybeDumpOnInterrupt, runDiagCommand } from "../tui/diag-command";


let resolvedKeryxPath: string | undefined;
/** The keryx executable, looked up once per process so the herdr-core prompt section never changes between turns. */
function startupKeryxPath(): string {
  resolvedKeryxPath ??= Bun.which("keryx") ?? "keryx";
  return resolvedKeryxPath;
}

export type { ShellDeps, ShellIO, ShellSessionOpts } from "./shell-types";

/** A short, trusted system instruction assembled by the (trusted) shell itself. */
const SYSTEM_INSTRUCTION =
  "You are the keryx interactive shell assistant. Be economical with output tokens: " +
  "lead with the conclusion, give the shortest correct answer, prefer bullet points over " +
  "prose, and omit preamble and restated context.";

/** Static guidance for `/connect` — never reads/echoes an actual credential. */
const CONNECT_GUIDANCE = [
  "To use Anthropic (claude-*) models, set the ANTHROPIC_API_KEY environment",
  "variable before launching keryx, e.g.:",
  "",
  "  export ANTHROPIC_API_KEY=<key>",
  "",
  "keryx reads ANTHROPIC_API_KEY from the environment only — it never stores,",
  "logs, or echoes the key. Then run /connect to pick the anthropic provider.",
  "",
].join("\n");

/**
 * Help text for chat mode. Flow 303 (AC7): grouped the same way `keryx help`
 * and the TUI's `/help` modal group everything — by the onboarding task table
 * in `src/standard/help-groups.ts` — because a modal cannot render here. The
 * NAMES still come from the shared registry (`agent-commands.ts`'s
 * `commandsForMode`), so chat's menu and the TUI's can never drift on WHICH
 * commands chat mode has; only the session footer is chat-specific.
 */
const HELP_TEXT = [
  renderGroupedNamedHelp(commandsForMode("chat")),
  "Sessions are per-project. Resume: keryx shell -c | -r [id]",
  "Context counter is an estimate (~4 chars/token); chat has no provider usage hook.",
  "",
].join("\n");

/**
 * Commands the readline AGENT REPL actually implements. Agent mode as a whole
 * offers more (`/model`, `/connect`, `/think`, `/copy`, `/resume` — all TUI
 * pickers or block operations that have no readline equivalent), so this surface
 * advertises its own subset while still taking the WORDING from the registry.
 */
const READLINE_AGENT_COMMANDS: readonly string[] = [
  "/help",
  "/expand",
  "/search-provider",
  "/search-connect",
  "/new",
  "/sessions",
  "/goal",
  "/clear",
  "/compact",
  "/rewind",
  "/status",
  "/flows",
  "/approvals",
  "/permissions",
  "/external-diff",
  "/doctor",
  "/setup",
  "/reviews",
  "/schedule",
  "/decisions",
  "/remote-control",
  "/history",
  "/channels",
  "/intake",
  "/rendering",
  "/remote-policy",
  "/trail",
  "/notes",
  "/diag",
  "/assistant",
  "/theme",
  "/settings",
  "/mode",
  "/reasoning",
  "/plan",
  "/mcp",
  "/exit",
];

/**
 * Agent-REPL help: registry-derived command list, grouped the same way
 * `keryx help` and the TUI's `/help` modal group everything (AC7), plus the
 * agent-specific preamble.
 */
export function readlineAgentHelpText(): string {
  return (
    "Agent mode — describe a task; tools: get_cwd, list_dir, read_file, search_code, " +
    "graph_affected, memory_search, web_fetch, web_search, shell_exec (approval).\n" +
    renderGroupedNamedHelp(commandsForMode("agent").filter((c) => READLINE_AGENT_COMMANDS.includes(c.name))) +
    SHARED_SUBCOMMAND_HELP +
    "Sessions are per-project: keryx shell -c | -r [id] | keryx sessions list\n"
  );
}

// ---------------------------------------------------------------------------
// Bus wiring shared by the readline chat and agent REPLs (flow 273 T6,
// specification §5.1, §5.2, §5.4, §7.2's non-pause subset). Both loops join
// with `joinBus` (`../bus/client.ts`) after their session lease is settled,
// render inbound events through their own system-output path, and dispatch
// `/bus` through `runBusSlashCommand`. Neither loop reimplements the
// join/heartbeat/poll sequence itself.
// ---------------------------------------------------------------------------

/** Age formatting for `/bus [list]`; mirrors `keryx bus list`'s own (`src/commands/bus.ts`). */
function formatBusAge(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "-";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds / 3600)}h`;
}

/** `bus: joined as @<name> · <n> peers` (specification §5.1), with the D-06 rename note when it applies. */
function formatBusJoinLine(bus: BusClient): string {
  const note = bus.nameWasTaken ? " (requested name was already taken)" : "";
  return `bus: joined as @${displaySafe(bus.name)} · ${bus.peers().length} peers${note}\n`;
}

/** The `/bus [list]` peers table, for a surface with no fleet sidebar. */
function formatBusPeersTable(peers: readonly BusPeer[]): string {
  if (peers.length === 0) return "bus: no live or stale peers.\n";
  const rows = peers.map(
    (peer) =>
      `  @${displaySafe(peer.record.name)} · ${peer.state} · ${peer.record.status} · ${formatBusAge(peer.ageMs)} · ${displaySafe(peer.record.activity)}\n`,
  );
  return `bus: ${peers.length} peer(s)\n${rows.join("")}`;
}

/** A `BusRefusal` prints its own named code; anything else prints its message. Never thrown further (§5.2). */
function busErrorLine(error: unknown): string {
  if (isBusRefusal(error)) return `bus: ${error.message}\n`;
  return `bus: ${error instanceof Error ? error.message : String(error)}\n`;
}

/**
 * Adapts `BusClient.leaseView()` (`PauseLeaseView`, `../bus/pause.ts`) to the
 * narrower `AgentDeps.busLeases` shape (flow 275 T6/T8 contract,
 * specification §4.4): `heldBy` there returns just `{name, reason}`, not the
 * full `PauseLease`, so `executeCall`'s publish-lease floor never needs to
 * import the lease schema itself. Flow 275 F2: `heldBy` reads
 * `appliesToMeLease(scope)` — the SAME scope the caller just passed to
 * `appliesToMe` — never the `turns`-only `heldBy()` accessor, so a
 * `git-publish` floor never gets back an unrelated `turns` lease's
 * holder/reason (or nothing at all when only a `git-publish` lease applies).
 */
export function busLeasesFromClient(bus: BusClient): NonNullable<AgentDeps["busLeases"]> {
  return {
    appliesToMe: (scope) => bus.leaseView().appliesToMe(scope),
    heldBy: (scope) => {
      const lease = bus.leaseView().appliesToMeLease(scope);
      return lease === undefined ? undefined : { name: lease.holder.name, reason: lease.reason };
    },
  };
}

type BusSlashCommand =
  | { kind: "list" }
  | { kind: "send"; to: string; text: string }
  | { kind: "ask"; to: string; text: string }
  | { kind: "reply"; ref: string; text: string }
  | { kind: "name"; name: string }
  | { kind: "pause"; toLabel: string; scope: LeaseScope; ttlMs?: number; reason: string }
  | { kind: "resume"; leaseId?: string }
  | { kind: "override"; leaseId?: string }
  | { kind: "usage"; message: string };

const PAUSE_USAGE = "usage: /bus pause [@name|@all] [--scope turns|git-publish|advisory] [--ttl 30m] <reason…>";

/** `<value>` after `flag` in `tokens`, plus `tokens` with the flag and its value removed. */
function extractFlag(tokens: readonly string[], flag: string): { value: string | undefined; rest: string[] } {
  const index = tokens.indexOf(flag);
  if (index < 0) return { value: undefined, rest: [...tokens] };
  return { value: tokens[index + 1], rest: [...tokens.slice(0, index), ...tokens.slice(index + 2)] };
}

/** `30m` / `2h` / `45s` (no suffix defaults to minutes) → milliseconds; `undefined` when unparseable. */
function parseLeaseTtl(raw: string): number | undefined {
  const match = /^(\d+)(s|m|h)?$/.exec(raw.trim());
  if (match === null) return undefined;
  const amount = Number(match[1]);
  const unitMs = match[2] === "s" ? 1000 : match[2] === "h" ? 3_600_000 : 60_000;
  return amount * unitMs;
}

/**
 * Parse `/bus pause`'s argument (specification §7.2): `[@name|@all]` is
 * optional and defaults to `@all` (pausing without naming a target is the
 * common "pause everyone" case); `--scope` defaults to `turns`, the scope the
 * held-line notice below actually enforces. Everything left over, after the
 * optional address and flags are stripped, is the reason — refused as empty.
 */
function parsePauseArgs(argument: string): { kind: "pause"; toLabel: string; scope: LeaseScope; ttlMs?: number; reason: string } | { kind: "usage"; message: string } {
  let tokens = argument.split(/\s+/).filter((token) => token.length > 0);
  const scopeFlag = extractFlag(tokens, "--scope");
  tokens = scopeFlag.rest;
  const ttlFlag = extractFlag(tokens, "--ttl");
  tokens = ttlFlag.rest;

  let scope: LeaseScope = "turns";
  if (scopeFlag.value !== undefined) {
    if (!(LEASE_SCOPES as readonly string[]).includes(scopeFlag.value)) {
      return { kind: "usage", message: `--scope must be one of ${LEASE_SCOPES.join("|")}\n${PAUSE_USAGE}\n` };
    }
    scope = scopeFlag.value as LeaseScope;
  }
  let ttlMs: number | undefined;
  if (ttlFlag.value !== undefined) {
    const parsed = parseLeaseTtl(ttlFlag.value);
    if (parsed === undefined) {
      return { kind: "usage", message: `--ttl must look like 30m, 2h or 45s\n${PAUSE_USAGE}\n` };
    }
    ttlMs = parsed;
  }
  let toLabel = "@all";
  if (tokens[0]?.startsWith("@")) {
    toLabel = tokens[0];
    tokens = tokens.slice(1);
  }
  const reason = tokens.join(" ").trim();
  if (reason.length === 0) {
    return { kind: "usage", message: `${PAUSE_USAGE}\n` };
  }
  return { kind: "pause", toLabel, scope, reason, ...(ttlMs !== undefined ? { ttlMs } : {}) };
}

/** Pure parse of `/bus <argument>` (specification §7.2). */
function parseBusSlashCommand(argument: string): BusSlashCommand {
  const trimmed = argument.trim();
  if (trimmed.length === 0 || trimmed === "list") {
    return { kind: "list" };
  }
  // `/bus @name text` shorthand for `/bus send @name text`.
  if (trimmed.startsWith("@")) {
    const spaceIndex = trimmed.indexOf(" ");
    const text = spaceIndex < 0 ? "" : trimmed.slice(spaceIndex + 1).trim();
    if (spaceIndex < 0 || text.length === 0) {
      return { kind: "usage", message: "Usage: /bus @name <text>\n" };
    }
    return { kind: "send", to: trimmed.slice(0, spaceIndex), text };
  }
  const spaceIndex = trimmed.indexOf(" ");
  const sub = spaceIndex < 0 ? trimmed : trimmed.slice(0, spaceIndex);
  const rest = spaceIndex < 0 ? "" : trimmed.slice(spaceIndex + 1).trim();
  if (sub === "send") {
    const restSpace = rest.indexOf(" ");
    const text = restSpace < 0 ? "" : rest.slice(restSpace + 1).trim();
    if (!rest.startsWith("@") || restSpace < 0 || text.length === 0) {
      return { kind: "usage", message: "Usage: /bus send @name <text>\n" };
    }
    return { kind: "send", to: rest.slice(0, restSpace), text };
  }
  if (sub === "ask") {
    const restSpace = rest.indexOf(" ");
    const text = restSpace < 0 ? "" : rest.slice(restSpace + 1).trim();
    if (!rest.startsWith("@") || restSpace < 0 || text.length === 0) {
      return { kind: "usage", message: "Usage: /bus ask @name <text>\n" };
    }
    return { kind: "ask", to: rest.slice(0, restSpace), text };
  }
  if (sub === "reply") {
    const restSpace = rest.indexOf(" ");
    const text = restSpace < 0 ? "" : rest.slice(restSpace + 1).trim();
    if (restSpace < 0 || text.length === 0) {
      return { kind: "usage", message: "Usage: /bus reply <#seq|id-prefix> <text>\n" };
    }
    return { kind: "reply", ref: rest.slice(0, restSpace), text };
  }
  if (sub === "name") {
    if (rest.length === 0) {
      return { kind: "usage", message: "Usage: /bus name <new-name>\n" };
    }
    return { kind: "name", name: rest };
  }
  // Flow 275 (agent bus P4, T8; specification §4.3, §7.2): pause leases.
  if (sub === "pause") {
    return parsePauseArgs(rest);
  }
  if (sub === "resume") {
    const leaseId = rest.split(/\s+/)[0];
    return { kind: "resume", ...(leaseId !== undefined && leaseId.length > 0 ? { leaseId } : {}) };
  }
  if (sub === "override") {
    const leaseId = rest.split(/\s+/)[0];
    return { kind: "override", ...(leaseId !== undefined && leaseId.length > 0 ? { leaseId } : {}) };
  }
  return {
    kind: "usage",
    message: `Unknown /bus subcommand '${sub}'. Usage: /bus [list|send @name|ask @name|reply <#seq|id-prefix>|name|pause|resume|override] <text>\n`,
  };
}

/**
 * `/bus` dispatch shared by both readline REPLs. `/bus reply <ref> text`
 * resolves `ref` (a `#seq`, bare seq, or an id/short-id prefix — whatever the
 * `⇄ [#seq] @from kind: preview` line showed) and sends to the ORIGINAL
 * sender's instance id through `BusClient.reply` (review r1 F4), so a sender
 * who renamed since is still reached. A bus error — including an unresolved
 * ref, a `BusRefusal("unknown-message")` — is never thrown further: it prints
 * one line and the loop continues (specification §5.2).
 */
async function runBusSlashCommand(bus: BusClient | undefined, argument: string, emit: (text: string) => void): Promise<void> {
  if (bus === undefined) {
    emit("bus: not joined for this session.\n");
    return;
  }
  const parsed = parseBusSlashCommand(argument);
  try {
    if (parsed.kind === "list") {
      emit(formatBusPeersTable(bus.peers()));
    } else if (parsed.kind === "send") {
      await bus.send(parsed.to, "notice", parsed.text);
      emit(`bus: sent to ${parsed.to}\n`);
    } else if (parsed.kind === "ask") {
      await bus.send(parsed.to, "question", parsed.text);
      emit(`bus: asked ${parsed.to}\n`);
    } else if (parsed.kind === "reply") {
      const result = await bus.reply(parsed.ref, parsed.text);
      emit(`bus: replied to ${displaySafe(result.event.toLabel)}\n`);
    } else if (parsed.kind === "name") {
      await bus.rename(parsed.name);
      emit(`bus: renamed to @${parsed.name}\n`);
    } else if (parsed.kind === "pause") {
      const lease = await bus.pause(parsed.toLabel, parsed.scope, parsed.reason, parsed.ttlMs, "operator");
      emit(`bus: paused ${parsed.scope} for ${parsed.toLabel} (lease ${lease.leaseId.slice(0, 8)}, expires ${lease.expiresAt})\n`);
    } else if (parsed.kind === "resume") {
      // No id: resume this instance's own lease (§4.3 — at most one per holder).
      const leaseId = parsed.leaseId ?? bus.leaseView().myLeases()[0]?.leaseId;
      if (leaseId === undefined) {
        emit("bus: you hold no active pause lease.\n");
      } else {
        await bus.resume(leaseId, "operator");
        emit(`bus: resumed lease ${leaseId.slice(0, 8)}\n`);
      }
    } else if (parsed.kind === "override") {
      // No id: release this instance from whichever `turns` lease holds it.
      const leaseId = parsed.leaseId ?? bus.leaseView().heldBy()?.leaseId;
      if (leaseId === undefined) {
        emit("bus: no lease is currently held against you.\n");
      } else {
        await bus.override(leaseId);
        emit(`bus: overrode lease ${leaseId.slice(0, 8)}\n`);
      }
    } else {
      emit(parsed.message);
    }
  } catch (cause) {
    emit(busErrorLine(cause));
  }
}

// The skipped-session line and the choice list live in `session/lease-choice.ts`
// so the TUI shares them; re-exported here for the existing importers.
export { describeSkippedSession, type LeasedChoice };

/**
 * Bare `-r` without the TUI picker (readline, no TTY): the latest session no
 * other shell has open (specification §6.1, AC4), announcing through `emit`
 * the held session it passed over, as `-c` does. `undefined` when there is no
 * such session; the caller then starts a new one.
 */
export function bareResumeTarget(cwd: string, emit: (text: string) => void): string | undefined {
  const pick = latestUnleasedSession(cwd);
  if (pick.skipped !== undefined) {
    emit(describeSkippedSession(pick.skipped));
  }
  return pick.summary?.id;
}

/** Open options for a leased REPL session, from the caller's session opts. */
function leasedOpenOptions(
  session: ShellSessionOpts | undefined,
  cwd: string,
  provider: string,
  model: string,
): Parameters<typeof openLeasedSession>[0] {
  return {
    cwd,
    ...(session?.continueLast === true ? { continueLast: true } : {}),
    ...(session?.resumeId !== undefined ? { resumeId: session.resumeId } : {}),
    ...(session?.fork === true ? { fork: true } : {}),
    ...(session?.takeOver === true ? { takeOver: true } : {}),
    provider,
    model,
  };
}

/**
 * A brand-new leased session: the fallback after an open that failed for any
 * reason other than a lease. `undefined` when even that fails; the caller then
 * starts an unleased session rather than no session at all.
 */
function openFreshLeasedSession(
  open: typeof openLeasedSession,
  cwd: string,
  provider: string,
  model: string,
): { handle: SessionHandle; lease: SessionLeaseHandle } | undefined {
  try {
    const opened = open({ cwd, provider, model });
    return { handle: opened.handle, lease: opened.lease };
  } catch {
    return undefined;
  }
}

/** The line source and sink `resolveLeasedChoice` prompts through. */
export interface LeasedChoiceIO {
  write: (text: string) => void;
  /** The next line typed, or `undefined` at end of input. */
  readLine: () => Promise<string | undefined>;
}

/**
 * Ask what to do about a `-r <id>` whose session another shell holds: fork
 * (the default), view read-only, cancel, and take over only when the holder is
 * stale (specification §6.1, AC3). End of input cancels. An answer that is not
 * one of the offered rows asks again.
 */
export async function resolveLeasedChoice(io: LeasedChoiceIO, error: SessionLeasedError): Promise<LeasedChoice> {
  const rows = leasedChoiceRows(error);
  io.write(`${describeLeasedSession(error)}\n` + rows.map((row, index) => `  ${index + 1}) ${row.label}\n`).join(""));
  for (;;) {
    io.write(`Choose [1-${rows.length}, default 1]: `);
    const line = await io.readLine();
    if (line === undefined) {
      io.write("\n");
      return "cancel";
    }
    const answer = line.trim().toLowerCase();
    if (answer.length === 0) {
      return "fork";
    }
    const byNumber = /^\d+$/.test(answer) ? rows[Number(answer) - 1] : undefined;
    const byName = rows.find(
      (row) => row.choice === answer || row.choice.replace("-", " ") === answer || row.choice.replace("-", "") === answer,
    );
    const picked = byNumber ?? byName;
    if (picked !== undefined) {
      return picked.choice;
    }
    io.write(`Not one of the choices: ${line.trim()}\n`);
  }
}

/** Runtime seams for `runWithLeaseChoice`; production passes real stdio. */
export interface LeaseChoiceRuntime {
  /** `process.stdin.isTTY`: whether a person can answer the choice. */
  isTty: boolean;
  io: LeasedChoiceIO;
  /** stderr: where the non-interactive refusal goes. */
  writeError: (text: string) => void;
  /** Renders the session for `view` (printed through `io.write`). Default `exportSessionMarkdown`. */
  exportSession?: (cwd: string, sessionId: string) => string;
}

/**
 * Run a readline REPL (`run`) and handle a `SessionLeasedError` from its open
 * (specification §6.1, AC2/AC3):
 *
 * - without a TTY, the error message (it names `--fork`, plus `or --take-over`
 *   when stale) goes to stderr and the result is exit code 1; nothing is
 *   opened, so nothing is written to the held session;
 * - with a TTY, `resolveLeasedChoice` decides: fork or take over re-open the
 *   same id with that flag, view prints the session and then starts a NEW
 *   session, cancel returns exit code 0 having opened nothing.
 *
 * Returns the exit code to set, or `undefined` when the REPL ran.
 */
export async function runWithLeaseChoice(
  session: ShellSessionOpts,
  run: (session: ShellSessionOpts) => Promise<void>,
  runtime: LeaseChoiceRuntime,
): Promise<number | undefined> {
  let current = session;
  for (;;) {
    try {
      await run(current);
      return undefined;
    } catch (error) {
      if (!(error instanceof SessionLeasedError)) {
        throw error;
      }
      if (!runtime.isTty) {
        runtime.writeError(`${error.message}\n`);
        return 1;
      }
      const choice = await resolveLeasedChoice(runtime.io, error);
      const base: ShellSessionOpts = {
        cwd: current.cwd,
        ...(current.enabled !== undefined ? { enabled: current.enabled } : {}),
        ...(current.leaseBox !== undefined ? { leaseBox: current.leaseBox } : {}),
        ...(current.finalizerBox !== undefined ? { finalizerBox: current.finalizerBox } : {}),
        ...(current.openLeased !== undefined ? { openLeased: current.openLeased } : {}),
        // Flow 273 T6: a lease-conflict retry (fork/view/take-over) re-opens
        // under a NEW `ShellSessionOpts` — without carrying these forward the
        // re-opened REPL would silently lose its requested bus name/surface
        // and the caller's `busBox` handle for the SIGINT/SIGTERM leave().
        ...(current.busName !== undefined ? { busName: current.busName } : {}),
        ...(current.busSurface !== undefined ? { busSurface: current.busSurface } : {}),
        ...(current.busBox !== undefined ? { busBox: current.busBox } : {}),
      };
      if (choice === "cancel") {
        return 0;
      }
      if (choice === "view") {
        // Read-only: the export only reads the held session's files.
        try {
          const render = runtime.exportSession ?? ((cwd: string, id: string) => exportSessionMarkdown(cwd, id));
          runtime.io.write(`${render(current.cwd, error.summary.id)}\n`);
        } catch (cause) {
          runtime.io.write(`Could not render the session: ${cause instanceof Error ? cause.message : String(cause)}\n`);
        }
        current = base;
      } else if (choice === "fork") {
        current = { ...base, resumeId: error.summary.id, fork: true };
      } else {
        current = { ...base, resumeId: error.summary.id, takeOver: true };
      }
    }
  }
}

/**
 * The chat TUI's driver (flow 271, AC3): `run` (normally `runShell`) behind
 * `runWithLeaseChoice`, so a held `-r <id>` offers fork / view / cancel (/ take
 * over when stale) in the chat transcript instead of ending the shell with an
 * error. The prompt goes out through `onSystem`, and the answer is the next
 * composer line, read from the same `io.lines` the driver reads afterwards.
 * `notes` (the bare `-r` skipped-session line) are shown first.
 *
 * Returns the exit code to set (`0` after cancel), or `undefined` when the
 * driver ran.
 */
export async function runLeasedChatShell(
  io: ShellIO,
  deps: ShellDeps,
  run: (io: ShellIO, deps: ShellDeps) => Promise<void> = runShell,
  notes: readonly string[] = [],
): Promise<number | undefined> {
  const system = (text: string): void => {
    if (io.onSystem !== undefined) {
      io.onSystem(text);
    } else {
      io.write(text);
    }
  };
  for (const note of notes) {
    system(note);
  }
  if (deps.session === undefined) {
    await run(io, deps);
    return undefined;
  }
  let iterator: AsyncIterator<string> | undefined;
  const runtime: LeaseChoiceRuntime = {
    isTty: true,
    io: {
      write: system,
      readLine: async () => {
        iterator ??= io.lines[Symbol.asyncIterator]();
        const next = await iterator.next();
        return next.done === true ? undefined : next.value;
      },
    },
    writeError: system,
  };
  return runWithLeaseChoice(deps.session, (session) => run(io, { ...deps, session }), runtime);
}

/**
 * The injectable REPL core. Iterates `io.lines`; slash commands are handled
 * inline (never call `provider.stream`), every other non-blank line is one
 * streaming turn whose request carries the FULL accumulated history.
 */
export async function runShell(io: ShellIO, deps: ShellDeps): Promise<void> {
  let providerName = deps.initial.provider;
  let modelName = deps.initial.model;
  let baseUrl = deps.initial.baseUrl;
  // flow 268: resolved per-provider `temperature`/`maxOutputTokens`/
  // `timeoutMs` overrides; `{}` (the default) reproduces today's request
  // byte-for-byte (AC3).
  let modelParams = deps.initial.modelParams ?? {};
  const parentRunId = deps.idSeq();

  // Every NON-token line goes through `onSystem` when a rich wrapper supplies it,
  // else falls back to `write` (byte-identical to the pre-flow-031 behavior).
  const system = (text: string): void => {
    if (io.onSystem !== undefined) {
      io.onSystem(text);
    } else {
      io.write(text);
    }
  };

  const sessionCwd = deps.session?.cwd ?? process.cwd();
  const sessionsOn = deps.session !== undefined && deps.session.enabled !== false;
  let live: SessionHandle | undefined;
  let history: NormalizedMessage[] = [];
  let archive: NormalizedMessage[] = [];
  const readConversation = (): readonly NormalizedMessage[] => archive.length > 0 ? archive : history;
  const resetConversation = (): void => {
    history = [];
    archive = [];
    io.onConversationReady?.(readConversation, false);
  };
  let resumed = false;
  // The session lease this loop holds (specification §6). Mirrored into the
  // caller's `leaseBox` so a signal handler outside the loop can release it.
  let lease: SessionLeaseHandle | undefined;
  // Review F1: once another shell takes this session's lease, this loop stops
  // saving it (every persist below goes through `leaseWatch.canPersist()`) and
  // says so once.
  const leaseWatch = watchLeaseLoss((message) => system(message));
  const holdLease = (next: SessionLeaseHandle | undefined): void => {
    lease = next;
    leaseWatch.track(next);
    if (deps.session?.leaseBox !== undefined) deps.session.leaseBox.current = next;
  };
  const openLeased = deps.session?.openLeased ?? openLeasedSession;
  if (sessionsOn) {
    try {
      const opened = openLeased(leasedOpenOptions(deps.session, sessionCwd, providerName, modelName));
      holdLease(opened.lease);
      if (opened.skipped !== undefined) {
        system(describeSkippedSession(opened.skipped));
      }
      live = opened.handle;
      history = opened.history;
      archive = opened.archive.length > 0 ? [...opened.archive] : [...opened.history];
      if (opened.archiveDegraded !== undefined) {
        // Said out loud. A resume that quietly drops the archive reports a
        // shorter conversation than the session has, and the operator has no
        // way to tell that from a session that was genuinely that short.
        system(`Archive unavailable — resumed from the active context (${opened.archiveDegraded})\n`);
      }
      if (opened.resumed) {
        resumed = true;
        system(
          `Resumed session ${shortSessionId(live.summary.id)} · ${terminalSafe(live.summary.title).text} (${history.length} context msgs)\n`,
        );
      }
    } catch (cause) {
      // Another shell holds the session: the top level decides (fork, view,
      // cancel, take over, or exit 1 without a TTY). Never a silent new session.
      if (cause instanceof SessionLeasedError) {
        throw cause;
      }
      const fresh = openFreshLeasedSession(openLeased, sessionCwd, providerName, modelName);
      holdLease(fresh?.lease);
      live = fresh?.handle ?? createSession({ cwd: sessionCwd, provider: providerName, model: modelName });
      history = [];
      archive = [];
      system(`${cause instanceof Error ? cause.message : String(cause)}\nStarting a new session.\n`);
    }
  }
  io.onConversationReady?.(readConversation, resumed);
  const releaseLease = (): void => {
    releaseSessionLease(lease);
    holdLease(undefined);
  };

  // Flow 273 T6: join the bus once the session lease is settled (specification
  // §5.1). A bus failure of any kind prints one line and never stops the shell
  // (§5.2) — there is no persistent session to join a bus for otherwise.
  let busWorking = false;
  const busStatus = (): { status: "idle" | "working" | "blocked"; activity: string } => ({
    status: busWorking ? "working" : "idle",
    activity: live?.summary.title ?? "keryx chat",
  });
  let bus: BusClient | undefined;
  if (sessionsOn && live !== undefined) {
    try {
      const joined = await joinBus({
        cwd: sessionCwd,
        sessionId: live.summary.id,
        surface: deps.session?.busSurface ?? "readline",
        ...(deps.session?.busName !== undefined ? { requestedName: deps.session.busName } : {}),
        shellConfig: loadShellConfig(),
        env: process.env,
        // review r1 F2: a GETTER, read at every use (join, each heartbeat,
        // after rename, inside setSession) — never a captured value. `/new`
        // swaps `lease` via `holdLease`; reading it here always sees the
        // CURRENT lease, so the new lease's name is never left null.
        sessionLease: () => lease,
        status: busStatus,
        onEvent: (event) => system(`${formatBusEventLine(event)}\n`),
        onPeers: () => {},
        // review r1 F10: a throttled printer, so a persistently failing poll
        // or heartbeat prints at most one line per window instead of once
        // per interval forever.
        onError: makeBusErrorReporter(system),
      });
      if ("disabled" in joined) {
        system(`bus: off (${joined.disabled})\n`);
      } else {
        bus = joined;
        if (deps.session?.busBox !== undefined) deps.session.busBox.current = bus;
        system(formatBusJoinLine(joined));
      }
    } catch (cause) {
      system(busErrorLine(cause));
    }
  }
  const leaveBus = (): void => {
    bus?.leave();
    if (deps.session?.busBox !== undefined) deps.session.busBox.current = undefined;
  };

  const save = (): void => {
    if (live === undefined) return;
    if (!leaseWatch.canPersist()) {
      const kept = leaseWatch.saveRefused({ source: live, context: history, archive, provider: providerName, model: modelName });
      if (kept !== undefined) system(kept);
      return;
    }
    try {
      live = persistHistory(live, history, {
        archive,
        provider: providerName,
        model: modelName,
      });
    } catch {
      if (!saveFailureShown) {
        saveFailureShown = true;
        system("keryx: session history could not be saved; it may be missing on resume.\n");
      }
    }
  };
  let saveFailureShown = false;
  // Set while a turn of the open session runs, so nothing copies its files mid-turn (hub-session-sync 5.2).
  const turnMark = sessionTurnMarker();
  /**
   * Session sync: a chat turn settled, or this loop lets the session go. Chat stores a session the same way the
   * agent shell does, so it states the same two moments; only while this process still owns the session.
   */
  const emitSessionSync = (type: "turn-completed" | "session-finalized", handle: SessionHandle): void => {
    emitSessionSyncSignal({
      type,
      handle,
      surface: deps.session?.busSurface === "tui" ? "shell-tui" : "shell-readline",
      interactive: deps.session?.interactive === true,
    });
  };
  const signalSessionSync = (type: "turn-completed" | "session-finalized"): void => {
    if (live === undefined || !leaseWatch.canPersist()) return;
    emitSessionSync(type, live);
  };

  let closing = false;
  let activeTurn: { user: string; text: string; abort: AbortController } | undefined;
  const finalizeChat = createShellFinalizer({
    stop: () => { closing = true; activeTurn?.abort.abort(); },
    checkpoint: () => {
      if (live === undefined) return;
      if (activeTurn !== undefined) {
        archive.push({ role: "user", content: activeTurn.user, provenance: "project" });
        if (activeTurn.text.length > 0) {
          const reply: NormalizedMessage = { role: "assistant", content: activeTurn.text, provenance: "model" };
          history.push(reply);
          archive.push(reply);
        } else if (history[history.length - 1]?.role === "user") {
          history.pop();
        }
        activeTurn = undefined;
      }
      if (!leaseWatch.canPersist()) {
        save();
        throw new Error("chat session ownership lost");
      }
      live = persistHistory(live, history, { archive, provider: providerName, model: modelName });
    },
    // Chat has no Slate; do not fabricate Seeds or accepted memory.
    preserve: async () => {},
    cleanup: async () => {},
    release: () => { turnMark.close(); signalSessionSync("session-finalized"); leaveBus(); releaseLease(); },
    progress: (stage) => { if (stage === "failed") process.exitCode = 1; if (sessionsOn) system(`${preservationProgress(stage)}\n`); },
  });
  const finalize = async (): Promise<void> => { await finalizeChat(); };
  if (deps.session?.finalizerBox !== undefined) deps.session.finalizerBox.current = finalize;

  const makeActive = (): ProviderPort =>
    baseUrl === undefined
      ? deps.makeProvider(providerName, modelName)
      : deps.makeProvider(providerName, modelName, baseUrl);

  // Create once at start; recreated on `/model` / `/connect` switches below.
  let provider = makeActive();

  /**
   * Apply a `{provider, model, baseUrl?, modelParams?}` selection from the
   * interactive picker (shared by the `/models` and `/connect`
   * commands): update the active selection and recreate the provider.
   * Behavior-preserving extraction.
   */
  const applySelection = (picked: {
    provider: string;
    model: string;
    baseUrl?: string;
    modelParams?: ShellModelParams;
  }): void => {
    providerName = picked.provider;
    modelName = picked.model;
    baseUrl = picked.baseUrl;
    modelParams = picked.modelParams ?? {};
    provider = makeActive();
  };
  const selectAndApply = async (options: { onlyProvider?: string; onlyConnected?: boolean }): Promise<void> => {
    if (deps.selectProviderModel === undefined) return;
    try {
      applySelection(await deps.selectProviderModel(io, options));
    } catch (cause) {
      system(`${cause instanceof Error ? cause.message : "Provider selection failed"}\nKept the current session.\n`);
    }
  };

  // Review r1 of flow 352 (B-1): the same one `finally` the agent REPL got for
  // AC7. A slash command or the line source throwing out of this loop used to
  // skip both calls below — they ran only on `/exit` and end of input — and the
  // lease and bus presence outlived the process's useful life.
  try {
  for await (const line of io.lines) {
    if (closing) break;
    io.onSafeBoundary?.();
    // Slash commands FIRST — a slash line NEVER reaches `provider.stream`.
    if (line.startsWith("/")) {
      const parts = line.trim().split(/\s+/);
      const command = parts[0] ?? "";
      const argument = parts.slice(1).join(" ");

      if (command === "/exit" || command === "/quit") {
        return;
      }
      if (command === "/bus") {
        await runBusSlashCommand(bus, argument, system);
        continue;
      }
      if (command === "/help") {
        system(HELP_TEXT);
        continue;
      }
      if (command === "/doctor") {
        // Flow 353 (AC2): same aggregate report `keryx doctor` prints,
        // inside the session — one call into the shared builder, never a
        // second implementation of any one check.
        const report = await buildDoctorReport(deps.session?.cwd ?? process.cwd());
        system(`${formatDoctorReport(report)}\n`);
        continue;
      }
      if (command === "/setup") {
        system(renderSetupSlash(argument));
        continue;
      }
      if (isSessionInfoCommand(command)) {
        const cwd = deps.session?.cwd;
        const [workspaces, flows] =
          cwd === undefined
            ? [[], []]
            : await Promise.all([loadInspectorWorkspaces(cwd), loadInspectorFlows(cwd)]);
        const shownLimits = withSessionContextWindow(
          await loadSessionLimits({
            provider: providerName,
            model: modelName,
            ...(baseUrl !== undefined ? { baseUrl } : {}),
          }),
          { providerId: providerName, modelId: modelName },
        );
        system(
          formatSessionInfoText(
            buildSessionInfoSnapshot({
              summary: live?.summary,
              selection: { provider: providerName, model: modelName },
              version: packageJson.version,
              estimateTokens: estimateContextTokens(history),
              limits: shownLimits,
              modelProfileRows: loadModelProfileStatusRows({
                providerId: providerName,
                modelId: modelName,
                contextWindow: shownLimits.contextWindow,
              }),
              sessionText: history.map((message) => message.content).join("\n"),
              workspaces,
              flows,
            }),
          ),
        );
        continue;
      }
      if (isFlowsCommand(command)) {
        const cwd = deps.session?.cwd;
        const items = cwd === undefined ? [] : await loadInspectorFlows(cwd);
        const query = argument.trim();
        if (query.length > 0) {
          const found = findFlowItem(items, query);
          system(found !== undefined ? formatFlowDetailText(found) : `No flow matching '${query}'.\n`);
          continue;
        }
        system(formatFlowListText(items));
        continue;
      }
      if (command === "/theme") {
        const wanted = argument.trim();
        if (wanted.length === 0) {
          system(formatThemeList(getThemeId()));
          continue;
        }
        const next = parseThemeId(wanted);
        if (next === undefined) {
          system(`Unknown theme '${wanted}'.\n${formatThemeList(getThemeId())}`);
          continue;
        }
        applyThemeId(next);
        persistThemeId(next);
        system(`Theme: ${themeLabel(next)}\n`);
        continue;
      }
      if (command === "/clear" || command === "/new") {
        if (sessionsOn) {
          // §6.2: lease the new session first, release the current one after.
          // A refusal keeps the current session and its lease.
          try {
            const outgoing = leaseWatch.canPersist() ? live : undefined;
            const next = switchLeasedSession(lease, () =>
              openLeased({ cwd: sessionCwd, provider: providerName, model: modelName }),
            );
            // The switch is taken, so the outgoing session gets no later turn. A refused switch throws above and
            // finalizes nothing: the session it keeps goes on.
            if (outgoing !== undefined) emitSessionSync("session-finalized", outgoing);
            holdLease(next.lease);
            live = next.handle;
          } catch (cause) {
            system(`${cause instanceof Error ? cause.message : String(cause)}\nKept the current session.\n`);
            continue;
          }
          resetConversation();
          // AC8: presence.sessionId follows every in-process session switch.
          // review r1 F5: the client already reports a write failure through
          // `onError` and never rejects; this catch is a defensive second
          // layer so a failure can never escape into the REPL regardless.
          try {
            await bus?.setSession(live.summary.id);
          } catch (cause) {
            system(busErrorLine(cause));
          }
          system(`New session ${shortSessionId(live.summary.id)} (previous kept on disk)\n`);
        } else {
          resetConversation();
        }
        continue;
      }
      if (isHistoryCommand(command)) {
        system(conversationHistoryText(readConversation()));
        continue;
      }
      if (command === "/compact") {
        if (live === undefined) {
          system("No persistent session in this mode.\n");
          continue;
        }
        if (!leaseWatch.canPersist()) {
          system(LOST_LEASE_COMPACT_REFUSAL);
          continue;
        }
        const focus = argument.trim();
        const packed = compactSession(live, history, archive, {
          keepLastUserTurns: 3,
          ...(focus.length > 0 ? { focus } : {}),
          provider: providerName,
          model: modelName,
        });
        live = packed.handle;
        history = packed.context;
        if (packed.result.noop) {
          system("Nothing to compact (context already small).\n");
        } else {
          system(
            `Compacted: removed ${packed.result.removed} msgs from context · archive ${live.summary.archiveMessageCount} · compact×${live.summary.compactCount}\n`,
          );
        }
        continue;
      }
      if (command === "/model") {
        if (argument.length > 0) {
          modelName = argument;
          provider = makeActive();
        }
        continue;
      }
      if (command === "/models") {
        if (deps.selectProviderModel === undefined) {
          system("Interactive model selection is not available in this session.\n");
          continue;
        }
        await selectAndApply({ onlyProvider: providerName });
        continue;
      }
      if (command === "/connect") {
        if (deps.selectProviderModel === undefined) {
          system(CONNECT_GUIDANCE);
          continue;
        }
        await selectAndApply({ onlyConnected: true });
        continue;
      }
      // A real command that belongs to the OTHER mode (`/expand`, `/think`,
      // `/copy`, `/resume`) fails with a reason, not a bare "unknown command".
      const wrongMode = describeUnavailableCommand(command, "chat");
      if (wrongMode !== undefined) {
        system(wrongMode);
        continue;
      }
      system(`Unknown command: ${command}. ${removedCommandHint(command) ?? "Type /help for commands."}\n`);
      continue;
    }

    // A blank line is a no-op (never an empty model turn).
    if (line.trim().length === 0) {
      continue;
    }

    // Flow 534 (hub-session-sync specification 5.4.4): a restored session continued in chat mode is told once where
    // it came from, before the person's line: the Hub's record as a line of data, then the shell's own sentences.
    // Chat mode has no control nonce, so neither line has a marker; chat mode sends the history as it is stored,
    // so the note does not say the earlier tool rounds are given as text.
    const noteLines = await addRestoreOriginNote({
      history,
      sessionDir: leaseWatch.canPersist() ? live?.dir : undefined,
      cwd: sessionCwd,
      requiresToolReplay: false,
      envelope: (notice) => notice,
      now: deps.clock,
    });
    if (noteLines > 0) archive.push(...history.slice(-noteLines));

    if (needsLostLeaseNotice({ fromOperator: !looksLikeHcMessage(line), isShellCommand: false, canPersist: () => leaseWatch.keepsMessages() })) {
      system(LOST_LEASE_INPUT_NOTICE);
    }

    // A normal line is one turn: push the user message, then stream a reply.
    history.push({ role: "user", content: line, provenance: "project" });

    // flow 268: absent `modelParams` (the default) leaves the request with no
    // temperature and no provider override (AC3). The budget below is the ONE
    // deliberate divergence from the old chat-mode default: the hardcoded 1024
    // truncated long replies — the same reason agent mode's own 1024 was
    // raised to DEFAULT_MAX_OUTPUT_TOKENS in commands/agent.ts.
    const resolvedMaxOutputTokens = modelParams.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
    const request: NormalizedRequest = {
      providerId: providerName,
      modelId: modelName,
      systemInstruction: SYSTEM_INSTRUCTION,
      // Review HUB-D3-002: chat mode sends the history as it is stored, except a restored line recorded
      // with the system role, which goes as quoted text in the user role. Always a copy.
      messages: [...quoteRestoredSystemLines(history)],
      budget: { maxOutputTokens: resolvedMaxOutputTokens, runReservation: resolvedMaxOutputTokens },
      ...(modelParams.temperature !== undefined ? { options: { temperature: modelParams.temperature } } : {}),
      stream: true,
      requestId: deps.idSeq(),
      parentRunId,
    };

    let accumulated = "";
    let errored = false;
    const turn = { user: line, text: "", abort: new AbortController() };
    activeTurn = turn;
    // A turn is now running: the bus heartbeat reports `working` until this
    // one settles, cleared right before the loop's trailing blank line below.
    busWorking = true;
    turnMark.open(live?.dir);
    // Signal the start of a streamed reply so a rich wrapper can show a role
    // label + spinner; a no-op (no output) when no wrapper is attached.
    io.onTurnStart?.(() => turn.abort.abort());
    try {
      const streamOptions = {
        attemptId: deps.idSeq(),
        signal: turn.abort.signal,
        ...(modelParams.timeoutMs !== undefined ? { timeoutMs: modelParams.timeoutMs } : {}),
      };
      const metered = meterModelCalls(provider, (call) => recordSpend({ ...call, sessionId: live?.summary.id ?? null, projectRoot: sessionCwd, surface: "shell" }));
      for await (const event of metered.stream(request, streamOptions)) {
        if (closing || turn.abort.signal.aborted) break;
        if (event.kind === "text_delta") {
          const text = event.text ?? "";
          io.write(text);
          accumulated += text;
          turn.text = accumulated;
        } else if (event.kind === "provider_error") {
          const detail = event.error?.message ?? event.error?.kind ?? "provider error";
          system(`\n[error] ${detail}\n`);
          errored = true;
          break;
        } else if (event.kind === "model_end") {
          break;
        }
      }
    } catch (cause) {
      if (closing) break;
      // A reused adapter emits `provider_error` events rather than throwing, but
      // guard against an unexpected throw so one bad turn never ends the session.
      if (!turn.abort.signal.aborted) {
        system(`\n[error] ${cause instanceof Error ? cause.message : String(cause)}\n`);
      }
      errored = true;
    }

    if (closing) break;
    activeTurn = undefined;
    // Hand the FULL accumulated reply to a rich wrapper for a markdown re-render
    // (any turn that streamed content, errored or not). No-op when unattached.
    if (accumulated.length > 0) {
      io.onTurnEnd?.(accumulated);
    }
    if (turn.abort.signal.aborted) {
      system("◇ chat turn interrupted (Esc).\n");
      errored = true;
    }

    if (!errored) {
      history.push({ role: "assistant", content: accumulated, provenance: "model" });
      archive.push({ role: "user", content: line, provenance: "project" });
      archive.push({ role: "assistant", content: accumulated, provenance: "model" });
      save();
      // The mark goes only after the files hold the settled turn: its reader is another process.
      turnMark.close();
      signalSessionSync("turn-completed");
    } else if (accumulated.length > 0) {
      // A partial reply streamed before the error: keep it so the history stays
      // strictly alternating (user → assistant).
      history.push({ role: "assistant", content: accumulated, provenance: "model" });
      archive.push({ role: "user", content: line, provenance: "project" });
      archive.push({ role: "assistant", content: accumulated, provenance: "model" });
      save();
      // The mark goes only after the files hold the settled turn: its reader is another process.
      turnMark.close();
      signalSessionSync("turn-completed");
    } else {
      // No reply at all: drop the just-pushed user message so a failed turn leaves
      // no dangling user message (two consecutive user-role messages are rejected
      // by strict providers like the Anthropic Messages API).
      history.pop();
      turnMark.close();
    }

    busWorking = false;
    // Terminate the streamed reply with a blank line so consecutive turns are
    // visually separated instead of running together on one line.
    io.onSafeBoundary?.();
    io.write("\n\n");
  }
  } finally {
    await finalize();
    if (deps.session?.finalizerBox?.current === finalize) deps.session.finalizerBox.current = undefined;
  }
}

/**
 * Build the `makeProvider` factory mirroring `harness.ts`'s provider selection.
 * Construction is delegated to the shared `makeProvider` factory (review-polish
 * item B); the shell adds ONLY its own UX note when anthropic is selected
 * without a credential (before falling back to the offline provider).
 */
// Exported for `keryx acp` (flow 287, AC1): it builds its provider through this
// same factory — the saved OAuth grant hand-off included — rather than a copy.
export function realMakeProvider(write: (s: string) => void): ShellDeps["makeProvider"] {
  return (name: string, model: string, baseUrl?: string): ProviderPort => {
    // Keys saved in keryx count too. They are read here and not put into `process.env`, which commands inherit.
    const env = envWithSavedApiKeys(process.env);
    // By type, with the credential the account would actually be built from: a
    // second anthropic account has its own key, not ANTHROPIC_API_KEY.
    const type = providerTypeOf(name);
    if (type === "anthropic") {
      const apiKey = accountCredentialEnv(name, env).ANTHROPIC_API_KEY;
      if (apiKey === undefined || apiKey.length === 0) {
        write(
          `ANTHROPIC_API_KEY is not set: the ${name} provider needs a credential; using an offline no-op provider for this session.\n`,
        );
      }
    }
    if (type === "openrouter") {
      const apiKey = accountCredentialEnv(name, env).OPENROUTER_API_KEY;
      if (apiKey === undefined || apiKey.length === 0) {
        write(
          `OPENROUTER_API_KEY is not set: the ${name} provider needs a credential; using an offline no-op provider for this session.\n`,
        );
      }
    }
    return makeProvider(name, model, {
      fetch: globalThis.fetch,
      env,
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...oauthCredentialsFor(name),
    });
  };
}

/**
 * Hand a device-code grant to the provider factory as the credential it looks for.
 *
 * Without this, `keryx auth login <provider>` is a command that stores a token
 * nothing reads. `makeProvider` resolves an OpenAI-compatible provider's key from
 * `env[definition.envKey]` — `XAI_API_KEY` for grok — and this factory passed
 * neither `env` nor `credentials`, so `process.env` was the only source. A user who
 * authenticated by subscription and never exported an API key therefore got
 * `FakeProvider`: an offline stub that answers nothing while the session header
 * still names the provider that was asked for.
 *
 * The grant's access token is passed through `credentials` rather than written into
 * `process.env`, so it reaches the one construction that needs it and does not leak
 * into every child process the session later spawns. An explicit environment key
 * still wins: an operator who exported one is making a choice.
 *
 * Flow 542: this hand-off is the first account's only. A further account's
 * credential (its own key, else its grant for the OAuth-access types) is
 * resolved by the account layer (`accountCredentialEnv`) inside `makeProvider`,
 * which never lets the first account's env key stand in for it — the shell keeps
 * no copy of that rule.
 */
function oauthCredentialsFor(name: string): { credentials?: Record<string, string | undefined> } {
  if (isFurtherAccount(name)) return {};
  // Platform keys and ChatGPT OAuth are distinct authorities. The subscription
  // factory resolves its grant per turn; neither belongs in API-key env slots.
  if (name === "openai" || name === "openai-codex") return {};
  const definition = providerByName(name);
  const envKey = definition?.envKey;
  if (envKey === undefined) return {};

  const fromEnv = process.env[envKey];
  if (fromEnv !== undefined && fromEnv.length > 0) return {};

  const grant = loadOAuthGrant(name);
  if (grant === undefined || grant.access.length === 0) return {};
  return { credentials: { ...process.env, [envKey]: grant.access } };
}

/** Build the bundled detect+pick selector using the real HTTP client and environment. */
function realSelectProviderModel(
  baseUrl: string | undefined,
  cacheDir: string | undefined,
  /** The provider `--base-url` was given for: it stays at that address. */
  named?: string | undefined,
): NonNullable<ShellDeps["selectProviderModel"]> {
  return async (io, opts) => {
    // Saved keys count toward detection. They used to reach `process.env` only as a
    // side effect of the first `shell_exec`, which no longer loads them (K-015).
    const env = envWithSavedApiKeys(process.env);
    const detected = await detectProviders({
      fetch: globalThis.fetch,
      env,
      platform: process.platform,
      ...(baseUrl !== undefined ? { baseUrl } : {}),
    }).then((rows) => {
      // Each provider at the address saved for it, except the model server that answered at this session's own.
      const saved = withSavedBaseUrls(rows, loadShellConfig(cacheDir));
      return rows.map((row, i) => {
        if (baseUrl === undefined) return saved[i]!;
        return row.name === named || row.baseUrl === baseUrl ? { ...row, baseUrl } : saved[i]!;
      });
    });
    const filtered =
      opts?.onlyProvider !== undefined ? detected.filter((d) => d.name === opts.onlyProvider) : detected;
    const list = filtered.length > 0 ? filtered : detected;
    // Always re-probe live `/models` (when online) inside pickProviderModel.
    const picked = await pickProviderModel(io, list, { fetch: globalThis.fetch, env });
    // flow 268: resolved once per selection, same moment `baseUrl` above is
    // already fixed for this session — `{}` (every field absent) for a native
    // adapter with no OpenAI-compatible registry entry. `cacheDir` matches
    // every other resolution call site in this file (startup, TUI rebuilds) —
    // omitting it here would silently resolve against the default config dir
    // instead of a caller-supplied one (e.g. `--config-dir`/sandboxed runs).
    const modelParams = resolveProviderModelParamsByName(picked.provider, loadShellConfig(cacheDir), cacheDir);
    return Object.keys(modelParams).length > 0 ? { ...picked, modelParams } : picked;
  };
}

/** How long the start-up grant refresh may hold the shell before it gives up (K-013). */
export const GRANT_REFRESH_TIMEOUT_MS = 5_000;

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const PROMPT_MARK = "❯ ";
/** Left gutter applied across the shell chrome (OpenCode/codex aesthetic). */
const GUTTER = "  ";

/** `/expand` shows at most this many lines of the last tool output. */
export const EXPAND_MAX_LINES = 200;

/**
 * The readline shell's `/expand` rendering (AC10). Lifted out of the
 * `runAgentRepl` closure so it is unit-testable, and routed through the SAME
 * `src/lib` helpers the TUI transcript uses so the two shells cannot drift:
 * the header comes from `blockLabel` — the same `▾ <kind> (n lines)` FORM as an
 * expanded TUI block, though the wording differs by design: readline passes the
 * tool name as `kind` (`▾ read_file (3 lines)`) while the TUI passes the block
 * class (`▾ output (3 lines)`) — and a body that sniffs as a unified diff goes
 * through `renderDiff` instead of being flatly dimmed.
 *
 * Returns the gutter-indented, newline-terminated text to print, or `undefined`
 * when there is nothing to expand — the caller keeps owning the "Nothing to
 * expand" system message. Pure apart from the ambient color setting.
 */
export function expandedToolOutput(
  name: string | undefined,
  output: string | undefined,
  maxLines: number = EXPAND_MAX_LINES,
): string | undefined {
  if (output === undefined || output.trim().length === 0) {
    return undefined;
  }
  const allLines = output.replace(/\n+$/, "").split("\n");
  const shown = allLines.slice(0, maxLines).join("\n");
  const header = blockLabel({ kind: name ?? "tool", lineCount: allLines.length, collapsed: false });
  const body = looksLikeUnifiedDiff(shown) ? renderDiff(shown) : style.dim(shown);
  let out = `\n${GUTTER}${style.dim(header)}\n${indentBlock(body, GUTTER)}\n`;
  if (allLines.length > maxLines) {
    out += `${GUTTER}${style.dim(`… (${allLines.length - maxLines} more lines truncated)`)}\n`;
  }
  return out;
}

/** Terminal rows `text` occupies starting at column 0 for the given width. */
function countRows(text: string, columns: number): number {
  let rows = 1;
  let col = 0;
  for (const ch of text) {
    if (ch === "\n") {
      rows += 1;
      col = 0;
    } else {
      col += 1;
      if (col >= columns) {
        rows += 1;
        col = 0;
      }
    }
  }
  return rows;
}

/** The rich TTY renderer wired into `ShellIO`'s optional hooks (flow 031). */
interface RichIo {
  io: ShellIO;
  emitSystem: (text: string) => void;
  printHeader: (title: string, subtitle: string) => void;
  /** Print the colored input prompt marker (used between agent-mode turns). */
  printPrompt: () => void;
  /** Stop accepting a late version result after readline teardown. */
  destroy: () => void;
}

export interface VersionAdvisoryBoundary {
  flush(write: (text: string) => void): void;
  destroy(): void;
}

/**
 * Store asynchronous completion without writing. `flush` is called only by a
 * known prompt/output boundary, so a late registry response cannot corrupt the
 * active readline input buffer.
 */
export function createVersionAdvisoryBoundary(
  versionCheck: Promise<VersionCheckResult>,
): VersionAdvisoryBoundary {
  let active = true;
  let pending: string | undefined;
  let shown = false;
  void versionCheck.then(
    (result) => {
      if (active) pending = formatVersionUpdateAdvisory(result);
    },
    () => {
      // Production resolves typed unavailable; injected rejection is ignored.
    },
  );
  return {
    flush: (write) => {
      if (!active || shown || pending === undefined) return;
      shown = true;
      const advisory = pending;
      pending = undefined;
      write(`\n${advisory}\n`);
    },
    destroy: () => {
      active = false;
      pending = undefined;
    },
  };
}

/**
 * Build the rich-inline renderer (NOT unit-tested): a `ShellIO` whose optional
 * hooks drive a role label + spinner, live token streaming, and a post-turn
 * markdown re-render, plus styled system notices and a colored prompt marker.
 * All styling is confined here (the spinner timer included — the `runShell` core
 * stays timer/`Date.now`/`Math.random`-free) and degrades to plain, uncorrupted
 * output when `NO_COLOR` is set or the sink is not a TTY.
 */
function createRichIo(lines: AsyncIterable<string>, versionCheck: Promise<VersionCheckResult>): RichIo {
  const stdout = process.stdout;
  const rich = colorEnabled() && Boolean(stdout.isTTY);
  const out = (s: string): void => {
    stdout.write(s);
  };

  let spinner: ReturnType<typeof setInterval> | undefined;
  let frame = 0;
  let awaitingFirstToken = false;
  let raw = "";
  const advisory = createVersionAdvisoryBoundary(versionCheck);

  const stopSpinner = (): void => {
    if (spinner !== undefined) {
      clearInterval(spinner);
      spinner = undefined;
      out("\r[2K"); // erase the spinner line
    }
  };

  const emitSystem = (text: string): void => {
    stopSpinner();
    if (!rich) {
      out(text);
      return;
    }
    out(text.includes("[error]") ? style.red(text) : style.dim(text));
  };

  const printPrompt = (): void => {
    out(rich ? style.cyan(`${GUTTER}${PROMPT_MARK}`) : `${GUTTER}${PROMPT_MARK}`);
  };

  const write = (s: string): void => {
    if (awaitingFirstToken && s.length > 0) {
      stopSpinner(); // first token lands: drop the spinner, start streaming
      awaitingFirstToken = false;
    }
    // Accumulate the raw stream for the post-turn re-render. The "\n\n" turn
    // separator arrives AFTER onTurnEnd, so it is never part of `raw`.
    if (!awaitingFirstToken && s !== "\n\n") {
      raw += s;
    }
    out(s);
    if (s === "\n\n") {
      printPrompt(); // re-prompt before the next input line
    }
  };

  const onTurnStart = (): void => {
    raw = "";
    if (!rich) {
      return;
    }
    out(`\n${style.cyan("●")} ${style.bold("keryx")}\n`);
    awaitingFirstToken = true;
    frame = 0;
    spinner = setInterval(() => {
      const glyph = SPINNER_FRAMES[frame % SPINNER_FRAMES.length] ?? "";
      out(`\r[2K${style.dim(`${glyph} thinking…`)}`);
      frame += 1;
    }, 80);
  };

  const onTurnEnd = (full: string): void => {
    stopSpinner();
    if (!rich) {
      return;
    }
    const rendered = renderMarkdown(full);
    if (rendered === full || raw.length === 0) {
      return; // nothing to restyle: leave the streamed raw text in place
    }
    const columns = stdout.columns ?? 80;
    const rows = countRows(raw, columns);
    if (rows > 1) {
      out(`[${rows - 1}A`); // up to the first row of the streamed block
    }
    out("\r[0J"); // column 0, clear downward, then reprint rendered
    out(rendered);
  };

  const printHeader = (title: string, subtitle: string): void => {
    // Minimal one-line header (codex/grok/pi aesthetic) — no double rules, with
    // the shared left gutter.
    if (rich) {
      out(`\n${GUTTER}${style.cyan("◆")} ${style.bold(title)}  ${style.dim(subtitle)}\n`);
      out(`${GUTTER}${style.dim("type a task · /help for commands · /exit to quit")}\n\n`);
    } else {
      out(`${GUTTER}${title} — ${subtitle}\n`);
      out(`${GUTTER}Type a message, or /help for commands.\n\n`);
    }
    advisory.flush(emitSystem);
    printPrompt();
  };

  const io: ShellIO = {
    lines,
    write,
    onTurnStart,
    onTurnEnd,
    onSystem: emitSystem,
    onSafeBoundary: () => advisory.flush(emitSystem),
  };
  return { io, emitSystem, printHeader, printPrompt, destroy: advisory.destroy };
}

/** A dim, terminal-width-agnostic separator between agent turns. */
function turnSeparator(): string {
  return style.dim("─".repeat(24));
}

type SearchProviderConfigInput = {
  providerId: string | undefined;
  fields: Record<string, string>;
  credential: string | undefined;
};

function parseSearchProviderArgs(tokens: string[]): SearchProviderConfigInput {
  const [providerId, ...tail] = tokens;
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

function describeSearchProviders(
  title: string,
  providers: readonly SearchProviderDescriptor[],
): string {
  const rows = providers.map((provider) => `${provider.id} (${provider.displayName})`);
  return `${title}\n${rows.length > 0 ? rows.join("\n") : "  (none configured)"}\n`;
}

/** A dim `↑in ↓out tokens` summary, or "" when the provider reported nothing. */
function formatUsage(usage: NormalizedUsage | undefined): string {
  const line = usage === undefined ? undefined : formatUsageLine(usage);
  return line === undefined ? "" : style.dim(line);
}

/** The session a subagent's spend is recorded under: a session folder is named by its id. */
function spendSessionId(ref: SlateSessionRef | undefined): string | null {
  return ref === undefined ? null : basename(ref.dir);
}

/**
 * Agent-mode REPL: reads lines and drives the `runAgentTurn` driver. Assistant
 * text is buffered under the "thinking…" spinner and rendered as markdown once
 * per round (via the driver's `onAssistantText` hook) — no fragile in-place
 * re-render (flow 048). Renders a styled assistant header, tool calls
 * (`⚙ name(args)`), dim tool-result summaries, a per-turn token line, and a dim
 * turn separator. `runShell`'s chat core is untouched.
 *
 * Exported for tests only — `shellCommand`'s agent-mode branch is the sole
 * production caller (flow 277). It takes the same shape `runShell` already
 * does: every dependency a test needs to observe arrives as a parameter or
 * through `deps`. Until this was exported, the wiring below could only be
 * checked by reading this file's TEXT, and a dozen `describe` blocks in
 * `shell.test.ts` did exactly that — against a window that also swallowed
 * ~1,080 lines of `shellCommand` (see
 * `docs/requirements/keryx-shell-split/source-text-audit-inventory.md`).
 *
 * One dependency is still real, not injected: the spinner consults TTY
 * state. `loadShellPermissions()`/`shellPermissionsFingerprint()`/
 * `rememberExactShellGrant()` now thread this function's own `configDir`
 * through (flow 277 P2b) — `undefined` in production today, reproducing the
 * exact pre-existing default-directory behaviour, but a test that passes a
 * real `configDir` can observe what gets persisted without touching the
 * operator's actual permissions file.
 */
export async function runAgentRepl(
  lines: AsyncIterable<string>,
  rich: {
    printPrompt: () => void;
    /** Set when a schedule started this session: nobody answers, and it is held to the schedule's permissions. */
    scheduled?: ScheduledSession;
    /** The real interactive macOS terminal for one-call approval prompts. */
    decisionTerminal?: readline.Interface;
    safeBoundary: (() => void) | undefined;
    /**
     * Where this REPL's rendered output goes. Omitted in production, which is
     * `process.stdout` — the pre-flow-277 behaviour, and the reason every
     * assertion about what the REPL prints used to be made against this
     * file's source text instead of against the text it actually prints.
     * `runShell` has always taken its writer this way (`io.write`).
     */
    write?: (s: string) => void;
    /**
     * Test-only observability seam (flow 354, L-15): invoked with
     * `completionWaiters.length` every time this REPL registers a new
     * completion waiter. Never read for any runtime decision — production
     * callers omit it; a test passes it to pin the waiter count stays
     * bounded without reaching into this function's closure.
     */
    onCompletionWaitersSize?: (size: number) => void;
    /** Called after each main turn: whether the model answered. A failed, stopped or empty turn did not (`--print`'s exit code). */
    onTurnSettled?: (answered: boolean) => void;
    /** Shutdown cancels a stream or recovery timer before cleanup. */
    signal?: AbortSignal;
    /**
     * Flow 481: the positional startup prompt, the first line `lines` yields. It is always a model
     * turn: it skips the slash-command router (`/Users/me/app/log.txt shows the failure` is a task,
     * not an unknown command). Typed lines keep slash routing.
     */
    initialPrompt?: string;
    /** `--allow-tools`: a tool added after the roster was built is withheld unless it is named here. */
    allowTools?: readonly string[] | undefined;
    /** How failed model requests are retried: `--retry-limit`, and test seams. */
    recovery?: import("./agent").InteractiveRecovery;
    /**
     * True only when a person drives this REPL (a terminal, no `--print` one-shot prompt). Omitted
     * means not interactive: the session-sync signal then reports the run as unattended.
     */
    interactive?: boolean;
  },
  deps: AgentDeps,
  metaprojectPort: MetaprojectPort,
  sessionOpts?: ShellSessionOpts,
  /**
   * The CLI-flag override only (`--permission-mode` / `--ask`/`--trust`/
   * `--auto`, see `parseShellCliFlags`). `undefined` means "no flag was
   * passed" — the session then falls back to the project's stored default
   * (`getProjectPermissionMode(sessionCwd)`) and finally
   * `DEFAULT_PERMISSION_MODE`. That fallback chain is resolved once, inside
   * this function, so it lives in exactly one place.
   */
  initialPermissionMode?: PermissionMode,
  /**
   * SLATE-3a (flow 161, AC5) side-channel: the caller's `slateSessionBox`
   * (declared in `shellCommand`'s agent-mode branch, BEFORE the readline
   * `buildInteractiveAgentTools({..., getSessionDir})` call that reads it).
   * Every `slateSession = ...` reassignment below also syncs
   * `slateSessionBox.current` immediately after, so that getter's closure —
   * created once, outside this function, before any session is open — always
   * observes this function's CURRENT `slateSession`, not a stale snapshot.
   * Defaults to a throwaway box so ad hoc callers (tests) that do not care
   * about Slate tool wiring need not pass one.
   */
  slateSessionBox: { current: SlateSessionRef | undefined } = { current: undefined },
  /**
   * Optional machine-readable transcript (`--events-file`). Written BESIDE the
   * human output, never instead of it: a headless mode that renders differently
   * is a different code path, and then what is measured is not what people run.
   */
  events?: ShellEventSink,
  /**
   * flow 268 T26: the SAME `ShellConfig` directory `agentDepsBase` already
   * resolves this session's `reasoningEffort`/`maxOutputTokens` from
   * (`loadShellConfig(runtime.cacheDir)`, at this function's own call site in
   * `shellCommand`) — every `loadShellConfig`/`saveShellConfig` call
   * INSIDE this function (the `/reasoning` handler, and the read-only
   * `onReasoningEnd` `/think`-display check) must resolve/persist against
   * that SAME directory, not silently fall back to the default config dir
   * (`undefined` here) and disagree with what `agentDepsBase` already read.
   * `undefined` preserves the pre-existing default-dir behaviour for any
   * caller (tests) that does not pass one.
   */
  configDir?: string,
  /**
   * Flow 274 (agent bus P3, T6/T7 contract): the SAME `orient` block the
   * caller already resolved for `deps.systemInstruction`'s FIRST build
   * (`buildOrientation`, resolved once before this function is even called).
   * Needed here ONLY to rebuild `deps.systemInstruction` with
   * `busJoined: true` once the bus join actually settles — this REPL has no
   * `/model`-style rebuild point to piggy-back on otherwise (see the bus-join
   * block below). `undefined` reproduces the pre-flow-274 instruction text
   * for any caller (tests) that omits it.
   */
  orient?: string,
  bindReviewAgentIo?: (io: AgentIO) => void,
): Promise<void> {
  const out =
    rich.write ??
    ((s: string): void => {
      process.stdout.write(s);
    });
  const clearLine = `\r${String.fromCharCode(27)}[2K`;
  const spinnable = colorEnabled() && Boolean(process.stdout.isTTY);
  let spinner: ReturnType<typeof setInterval> | undefined;
  let frame = 0;
  const startSpinner = (): void => {
    if (!spinnable || spinner !== undefined) {
      return;
    }
    frame = 0;
    spinner = setInterval(() => {
      const glyph = SPINNER_FRAMES[frame % SPINNER_FRAMES.length] ?? "";
      out(`${clearLine}${GUTTER}${style.dim(`${glyph} thinking…`)}`);
      frame += 1;
    }, 80);
  };
  const stopSpinner = (): void => {
    if (spinner !== undefined) {
      clearInterval(spinner);
      spinner = undefined;
      out(clearLine);
    }
  };
  const searchProviderController = createDefaultSearchProviderController();
  // flow 277 P2b: threaded through `configDir` (undefined in production
  // today, reproducing the exact pre-existing default-directory behaviour —
  // see `rememberExactShellGrant`'s own doc comment) so a hermetic test can
  // prove what gets persisted without touching the operator's real
  // `~/.local/share/keryx/permissions.json`.
  // Empty on purpose: `evaluateShellApproval` loads the saved list on every call and tracks it, so a removal reaches this set.
  const sessionShellAllow = new Set<string>();
  let fingerprintAtStart = shellPermissionsFingerprint(configDir);
  let permissionMigrationShown = false;
  let permissionTamperShown = false;

  // A SINGLE line consumer shared by the main loop and the approval prompt, so an
  // approval read (mid-turn, while the main loop is suspended) never races it.
  const iterator = lines[Symbol.asyncIterator]();
  const readLine = async (): Promise<string | undefined> => {
    const next = await iterator.next();
    return next.done ? undefined : next.value;
  };

  // Flow 265 (AC7): the MAIN loop's consumer — the next operator line OR the
  // next finished task, whichever comes first, so an idle REPL reports a
  // completion without a keystroke. The approval prompts keep calling the bare
  // `readLine` above: a finished task must never answer a y/N question.
  type LoopInput = { kind: "line"; line: string } | { kind: "eof" } | { kind: "completion" };
  let completionWaiters: Array<() => void> = [];
  // The in-flight line read SURVIVES a lost race — `iterator.next()` consumes
  // from stdin when called, so re-reading would drop what was typed meanwhile.
  let pendingLine: Promise<{ kind: "line"; line: string } | { kind: "eof" }> | undefined;
  const readLineOrCompletion = async (): Promise<LoopInput> => {
    pendingLine ??= readLine().then((line) =>
      line === undefined ? ({ kind: "eof" } as const) : ({ kind: "line", line } as const),
    );
    if (deps.jobRegistry === undefined) {
      const settled = await pendingLine;
      pendingLine = undefined;
      return settled;
    }
    const completion = new Promise<{ kind: "completion" }>((resolve) => {
      // L-15 (flow 354): this function is only ever awaited sequentially —
      // one call per main-loop iteration, never overlapping — so a waiter
      // left behind from an EARLIER call whose `pendingLine` won the race is
      // an orphan: that race already settled and nothing will ever await it
      // again. Dropping every previous waiter before registering this
      // call's own keeps the array bounded at the number of live background
      // jobs (which resolve/clear themselves via `onCompletion` below) plus
      // this one in-flight entry, instead of growing by one per operator
      // line for the life of the session.
      completionWaiters = [];
      completionWaiters.push(() => resolve({ kind: "completion" }));
      rich.onCompletionWaitersSize?.(completionWaiters.length);
    });
    const winner = await Promise.race([pendingLine, completion]);
    if (winner.kind !== "completion") {
      pendingLine = undefined;
    }
    return winner;
  };
  let consecutiveAutoWakes = 0;
  deps.jobRegistry?.onCompletion(() => {
    const waiters = completionWaiters;
    completionWaiters = [];
    for (const wake of waiters) wake();
  });

  // Latest request usage describes context size; turn totals describe reported spend.
  let lastUsage: NormalizedUsage | undefined;
  // Includes failed recovery requests; unreported usage remains unknown.
  let turnUsage: NormalizedUsage | undefined;
  // Per-turn, for the machine-readable transcript. Reset with `lastUsage`.
  let turnToolCalls = 0;
  let turnText: string | undefined;
  let turnError: string | undefined;
  // Full output of the most recent tool call, retained for `/expand` (the
  // transcript shows only a collapsed one-line summary — flow 055).
  let lastToolOutput: string | undefined;
  let lastToolName: string | undefined;

  // Live differential markdown rendering (flow 051): stream + repaint in place on
  // a TTY with color; otherwise fall back to the flow-050 render-once behavior so
  // piped/redirected output stays clean and deterministic.
  const liveEnabled = colorEnabled() && Boolean(process.stdout.isTTY);
  const liveBlock = liveEnabled
    ? new LiveMarkdownBlock({
        out,
        cols: () => process.stdout.columns ?? 80,
        render: (md) => indentBlock(renderMarkdown(md.trimEnd()), GUTTER),
        sync: true,
      })
    : undefined;
  let flushTimer: ReturnType<typeof setInterval> | undefined;
  let blockActive = false;
  const startBlock = (): void => {
    if (liveBlock === undefined || blockActive) {
      return;
    }
    blockActive = true;
    flushTimer = setInterval(() => liveBlock.flush(), 50); // coalesce repaints (~20/s)
  };
  const endBlock = (): void => {
    if (liveBlock === undefined || !blockActive) {
      return;
    }
    if (flushTimer !== undefined) {
      clearInterval(flushTimer);
      flushTimer = undefined;
    }
    liveBlock.finalize();
    blockActive = false;
  };

  let activeTurnAbort: AbortController | undefined;
  const agentIo: AgentIO = {
    onAttemptInterrupted: () => endBlock(),
    onRecovering: ({ attempt, delayMs }) => events?.emit({ type: "recovering", attempt, delayMs, at: new Date().toISOString() }),
    // Live path: append the token to the differential block (a coalescing timer
    // repaints it). Non-live path: no-op — `onAssistantText` renders once. Either
    // way the first token drops the spinner.
    write: (s) => {
      if (s.length === 0) {
        return;
      }
      if (liveBlock !== undefined) {
        if (!blockActive) {
          stopSpinner();
          startBlock();
        }
        liveBlock.append(s);
      }
    },
    onAssistantText: (text) => {
      turnText = text;
      events?.emit({ type: "assistant", text });
      stopSpinner();
      if (liveBlock !== undefined) {
        endBlock(); // final repaint + line break + reset
      } else {
        out(`${indentBlock(renderMarkdown(text.trimEnd()), GUTTER)}\n`);
      }
    },
    // flow 268 T17 (AC16): moved from `onReasoning` to `onReasoningEnd` so the
    // header line carries duration when known (`formatReasoningOneLiner` —
    // same format `createTuiAgentIo`'s one-line default uses) and so
    // `/think hide` (persisted to `ShellConfig`, the readline shell's only
    // reasoning-display surface) can suppress the whole block, not just the
    // TUI's live preview.
    onReasoningEnd: (info) => {
      stopSpinner();
      endBlock(); // reasoning precedes the answer block
      if (resolveThinkDisplayMode(loadShellConfig(configDir).thinkDisplay) === "hide") {
        return;
      }
      const lineCount = info.text.trim().split("\n").filter((l) => l.trim().length > 0).length;
      out(
        `\n${GUTTER}${style.dim(
          formatReasoningOneLiner({
            lineCount,
            redacted: info.redacted,
            hasText: info.text.length > 0,
            ...(info.durationMs !== undefined ? { durationMs: info.durationMs } : {}),
          }),
        )}\n`,
      );
      if (info.text.length > 0) {
        out(`${indentBlock(style.dim(info.text.trimEnd()), GUTTER)}\n`);
      }
    },
    onUsage: (usage) => {
      lastUsage = usage;
      const total = { ...turnUsage };
      for (const key of ["inputTokens", "outputTokens", "totalTokens", "cacheReadTokens", "cacheWriteTokens"] as const) {
        if (usage[key] !== undefined) total[key] = (total[key] ?? 0) + usage[key];
      }
      total.exact = (turnUsage === undefined || turnUsage.exact === true) && usage.exact === true;
      turnUsage = total;
      events?.emit({ type: "usage", usage });
    },
    onModelCall: (call) => recordSpend({ ...call, sessionId: live?.summary.id ?? null, projectRoot: sessionCwd, surface: "shell" }),
    requestApproval: async (tool, input, meta) => {
      stopSpinner();
      const toolApprovalLine = (): Promise<string | undefined> => {
        const session = live;
        if (!rich.decisionTerminal || !session || !leaseWatch.canPersist()) return readLine();
        const action = menuToolInput(input);
        const detail = [
          `Approve ${tool}?`, approvalCauseLine(causeOfMeta(tool, meta), meta?.hcLaunch),
          ...(meta?.card ?? []), ...(meta?.foreignRoot ? [`Linked project: ${meta.foreignRoot}`] : []),
          ...(meta?.destructive ? ["Destructive action"] : []),
          ...(meta?.credentials ? ["Touches Keryx permissions or credentials"] : []),
          action,
        ].filter(Boolean).join("\n");
        return readMenuApproval(rich.decisionTerminal, {
          source: "shell", sessionId: session.summary.id, title: session.summary.title, project: sessionCwd,
          kind: "permission", detail, host: menuDecisionHost(),
          options: [{ id: "allow", label: "Allow once" }, { id: "deny", label: "Deny" }],
        }, {
          privateDetails: action === undefined, current: () => live?.summary.id === session.summary.id && leaseWatch.canPersist(),
          ...(configDir ? { dir: configDir } : {}), ...(rich.signal ? { signal: rich.signal } : {}),
        });
      };
      // `agent.ts`'s untrusted-content gate asks the human instead of refusing
      // the call outright, and this line is what makes that prompt answerable:
      // without it the operator is asked about a command the model chose right
      // after reading a web page, with nothing on screen saying so.
      if (meta?.untrustedOrigin === true) {
        out(`\n${GUTTER}${style.red("⚠ this call follows untrusted external content in this turn")}\n`);
        out(`${GUTTER}${style.dim("that content cannot authorize it — only your answer can")}\n`);
      }
      // Flow 456 (AC1): an operator-confirmed card (schedule_create, the operator-confirm gates). The card
      // is printed verbatim and the answer is yes or no for this call only — never remembered.
      if (meta?.alwaysAsk === true && meta.card !== undefined && tool !== "user_prompt") {
        out(`\n${GUTTER}${style.yellow(meta.cardTitle ?? `Confirm ${tool}?`)}\n`);
        out(`${indentBlock(meta.card.join("\n"), GUTTER)}\n`);
        out(`${GUTTER}${style.dim(approvalCauseLine(causeOfMeta(tool, meta), meta?.hcLaunch))}\n`);
        out(`\n${GUTTER}${style.dim("[y/N] ")}`);
        const answer = ((await toolApprovalLine()) ?? "").trim();
        const approved = /^y(es)?$/i.test(answer);
        out(approved ? style.green("confirmed\n") : style.red("declined — nothing changed\n"));
        if (!approved) {
          return false;
        }
        return meta.fingerprint !== undefined ? { approved: true, fingerprint: meta.fingerprint } : true;
      }
      if (tool === "apply_patch") {
        // ADR-0010/P2: render the actual diff (full, never truncated — the
        // 120-char preview below is fine for a shell command, not for a
        // multi-file patch a human needs to actually read) instead of the
        // raw JSON tool input. Shares `renderDiff`/`classifyDiffLine` with
        // the TUI and with markdown diff-block rendering, so this cannot
        // drift from either.
        const patch = extractPatchText(input);
        out(`\n${GUTTER}${style.yellow("Approve apply_patch?")}\n`);
        out(`${indentBlock(renderDiff(patch), GUTTER)}\n`);
        if (meta?.destructive === true) {
          out(`${GUTTER}${style.yellow("deletes a file, touches .git/, or touches many files in one call")}\n`);
        }
        if (meta?.credentials === true) {
          out(`${GUTTER}${style.yellow("touches the agent's own permission/credential files")}\n`);
        }
        out(`\n${GUTTER}${style.dim("[y/N] ")}`);
        const answer = ((await toolApprovalLine()) ?? "").trim();
        const approved = /^y(es)?$/i.test(answer);
        out(approved ? style.green(`${keyboardApprovalLine("approved", process.env)}\n`) : style.red("denied\n"));
        if (!approved) {
          return false;
        }
        return meta?.fingerprint !== undefined
          ? { approved: true, fingerprint: meta.fingerprint }
          : true;
      }
      if (isMcpToolCall(tool)) {
        // F-032/F-033, deferred from P0 to P2 by operator decision.
        //
        // The WHOLE prompt — printing, reading the answer, and the
        // verdict — lives in the shared module with its IO injected. An
        // earlier version kept the decision here and a reviewer showed
        // it had no coverage whatsoever: inverting `if (!approved)`, so
        // that `y` denies and anything else approves and RUNS, left the
        // full suite green. Extracting only the line building was not
        // enough, because the part that decides whether a third party
        // acts was the part still out of reach.
        return await promptUseToolApproval(
          { out, readLine: async () => await toolApprovalLine() },
          input,
          meta,
          catalogResolver(deps.mcpRuntime?.()?.catalog()),
          style,
          GUTTER,
          catalogDestructiveResolver(deps.mcpRuntime?.()?.catalog()),
        );
      }
      if (tool !== "shell_exec") {
        const preview = input.length > 120 ? `${input.slice(0, 117)}…` : input;
        out(`\n${GUTTER}${style.yellow(`Approve ${tool}?`)} ${style.dim(preview)}\n`);
        out(`${GUTTER}${style.dim("[y/N] ")}`);
        const answer = ((await toolApprovalLine()) ?? "").trim();
        const approved = /^y(es)?$/i.test(answer);
        out(approved ? style.green(`${keyboardApprovalLine("approved", process.env)}\n`) : style.red("denied\n"));
        if (!approved) {
          return false;
        }
        return meta?.fingerprint !== undefined
          ? { approved: true, fingerprint: meta.fingerprint }
          : true;
      }
      const evaled = evaluateShellApproval({
        inputJson: input,
        ...(meta !== undefined ? { meta } : {}),
        sessionAllow: sessionShellAllow,
        fingerprintAtStart,
      });
      if (!permissionMigrationShown && evaled.rejected.length > 0) {
        permissionMigrationShown = true;
        out(
          `${GUTTER}${style.yellow(
            `⚠ ${evaled.rejected.length} saved shell permission(s) are no longer honoured`,
          )}\n`,
        );
        for (const rej of evaled.rejected) {
          out(`${GUTTER}${style.dim(`    “${rej.pattern}” — ${rej.reason}`)}\n`);
        }
      }
      if (!permissionTamperShown && evaled.tampered) {
        permissionTamperShown = true;
        out(
          `${GUTTER}${style.red(
            "⚠ saved shell permissions changed outside this approval UI — review before trusting auto-approve",
          )}\n`,
        );
      }
      if (evaled.autoApprove) {
        out(`${GUTTER}${style.dim(`✓ auto-approved shell: ${evaled.command}`)}\n`);
        return meta?.fingerprint !== undefined
          ? { approved: true, fingerprint: meta.fingerprint }
          : true;
      }
      const context = await buildApprovalContext(metaprojectPort, evaled.command);
      if (context.length > 0) {
        out(`\n${indentBlock(style.dim(context), GUTTER)}`);
      }
      for (const hint of formatShellApprovalHints(evaled)) {
        out(`${GUTTER}${style.yellow(hint)}\n`);
      }
      out(`${GUTTER}${style.dim(approvalCauseLine(causeOfMeta("shell_exec", meta), meta?.hcLaunch))}\n`);
      // Flow 275 (agent bus P4, T8; specification §4.4): a `git-publish` pause
      // lease that applies to this command must not be remembered, exactly
      // like `destructive`/`credentials`/`sacReviewConfirmation` — a saved
      // pattern from before the lease existed must not silently answer for it
      // either (see `rememberExactShellGrant`'s own `publishLease` guard below).
      const rememberable =
        !evaled.destructive && !evaled.credentials && !evaled.sacReviewConfirmation && !evaled.publishLease && !evaled.hookAsk && !evaled.untrustedOrigin && evaled.hcLaunch === undefined &&
        evaled.foreignRoot === undefined;
      const prompt = rememberable ? "[y/N/A=always] " : "[y/N] ";
      out(`\n${GUTTER}${style.yellow(`Run: ${evaled.command}`)} ${style.dim(prompt)}`);
      const answer = ((await toolApprovalLine()) ?? "").trim();
      const always = rememberable && /^a(lways)?$/i.test(answer);
      const approved = always || /^y(es)?$/i.test(answer);
      if (always && approved) {
        const stored = rememberExactShellGrant(evaled.command, sessionShellAllow, {
          publishLease: evaled.publishLease,
          hookAsk: evaled.hookAsk,
          // Spread, not `dir: configDir`: under `exactOptionalPropertyTypes`
          // an explicit `undefined` is not the same as an absent field, and
          // absent is what reproduces the default-directory behaviour.
          ...(configDir !== undefined ? { dir: configDir } : {}),
        });
        if (stored.length > 0) {
          fingerprintAtStart = shellPermissionsFingerprint(configDir);
        }
        out(
          stored.length > 0
            ? style.green(`${keyboardApprovalLine(`approved · remembered “${stored}”`, process.env)}\n`)
            : style.yellow(`${keyboardApprovalLine("approved once · pattern cannot be remembered", process.env)}\n`),
        );
      } else {
        out(approved ? style.green(`${keyboardApprovalLine("approved", process.env)}\n`) : style.red("denied\n"));
      }
      if (!approved) {
        return false;
      }
      return meta?.fingerprint !== undefined
        ? { approved: true, fingerprint: meta.fingerprint }
        : true;
    },
    onToolCall: (name, input) => {
      turnToolCalls += 1;
      events?.emit({ type: "tool_call", name, input });
      stopSpinner();
      endBlock(); // defensive: close any live block before the tool line
      const args = summarizeToolArgs(input);
      const call = args.length > 0 ? `${name}(${args})` : `${name}()`;
      out(`\n${GUTTER}${style.cyan(`⚙ ${call}`)}\n`);
    },
    onToolResult: (name, result) => {
      events?.emit({ type: "tool_result", name, isError: result.isError === true, output: result.output });
      const marker = result.isError ? style.red("✗ ") : style.gray("↳ ");
      const { summary, hidden } = collapseToolOutput(result.output);
      const more = hidden > 0 ? style.dim(` · +${hidden} more (/expand)`) : "";
      out(`${GUTTER}${marker}${style.dim(summary)}${more}\n`);
      lastToolName = name;
      lastToolOutput = result.output;
      startSpinner(); // a tool finished; wait for the model's next round
    },
    onSystem: (text) => {
      // A provider failure arrives here, not as a thrown error: the driver
      // reports it and the turn ends normally. Without this, `turn_end` records
      // an empty answer and zero tool calls — the exact shape of a model that
      // searched and found nothing — and a reader scores a failure as a result.
      // Observed on the first live run of this flag, against a provider with no
      // credentials configured.
      if (/\[error\]|\[budget\]|\[stopped\]/.test(text)) {
        turnError = turnError === undefined ? text.trim() : `${turnError}\n${text.trim()}`;
      }
      stopSpinner();
      endBlock(); // close the live block before printing a system/error line over it
      const styled = colorEnabled() ? (text.includes("[error]") ? style.red(text) : style.dim(text)) : text;
      out(indentBlock(styled, GUTTER));
    },
  };

  const sessionCwd = sessionOpts?.cwd ?? process.cwd();
  const sessionsOn = sessionOpts !== undefined && sessionOpts.enabled !== false;

  // Fallback chain: CLI flag > this project's stored default > the global
  // default (`ask`, unchanged behavior for anyone who never opts in). Resolved
  // once, here — `/mode` below only ever reassigns the `let`, never re-derives
  // this chain, so a session that clears its project default mid-run does not
  // retroactively change.
  let permissionMode: PermissionMode =
    initialPermissionMode ?? getProjectPermissionMode(sessionCwd) ?? DEFAULT_PERMISSION_MODE;
  agentIo.permissionMode = () => permissionMode;
  if (rich.scheduled !== undefined) bindScheduledSession(agentIo, rich.scheduled, (name, reason) => events?.emit({ type: "denied", name, reason }));
  bindReviewAgentIo?.(agentIo);
  agentIo.trustedMcpTools = new Map<string, string>();
  // The live catalog's current definition fingerprint, read fresh on every
  // call: a grant holds only while the tool's definition still matches it.
  agentIo.mcpToolFingerprint = (fqn) => catalogFingerprintResolver(deps.mcpRuntime?.()?.catalog())(fqn);
  agentIo.mcpToolDestructive = (fqn) => catalogDestructiveResolver(deps.mcpRuntime?.()?.catalog())(fqn);
  // Flow 268 T16 (AC11): this readline session's own `/reasoning` override —
  // local to THIS function (unlike the TUI, readline agent mode has no
  // `/model`-style deps rebuild, so there is no second `AgentDeps` build that
  // would need to see it; the `/reasoning` handler below mutates `deps.
  // reasoningEffort` directly for the live object instead).
  let reasoningSessionOverride: string | undefined;
  // Read-only ("plan") posture — orthogonal to `permissionMode` (see
  // `permission-mode.ts`'s `ApprovalGateInput.readOnly` docstring). Never
  // persisted; every session starts `false`, toggled only by `/plan [on|off]`.
  let readOnly = false;
  agentIo.readOnly = () => readOnly;
  agentIo.onAutoApproved = (tool, input, meta) => {
    stopSpinner();
    // NOT dimmed (see `AgentIO.onAutoApproved`'s docstring): unlike the shell
    // "Always"-remembered grant below, which the user explicitly opted into
    // for that exact command, a mode-driven auto-approval was never okayed
    // action-by-action — only the mode itself was chosen, once.
    const preview =
      tool === "shell_exec"
        ? parseShellExecCommand(input)
        : isMcpToolCall(tool)
          ? `${tool} ${describeUseToolApproval(input, catalogResolver(deps.mcpRuntime?.()?.catalog())).fqn}`
          : tool;
    // `meta.credentials` never reaches here — resolveApprovalDecision's hard
    // floor means a credentials-touching call is never `auto`, in any mode.
    // Only `destructive` is worth flagging: it means `auto` mode (not `trust`,
    // which always asks for a destructive command) just bypassed it.
    const flag = meta.destructive ? style.yellow(" [destructive]") : "";
    const trustedFlag = meta.mcpTrusted === true ? style.yellow(` ${TRUSTED_MARKER}`) : "";
    out(`${GUTTER}${style.yellow(`◇ auto-approved (${permissionMode})`)}${flag}${trustedFlag} ${style.dim(preview)}\n`);
  };
  agentIo.onQuestionSelfAnswered = (question, answerLabel) => {
    stopSpinner();
    // Model-written text: control and escape characters are shown as escapes, never executed by the terminal.
    const line = selfAnsweredLine(question, answerLabel);
    out(`${GUTTER}${style.yellow("◇ answered without asking (auto):")} ${style.dim(line)}\n`);
  };

  let live: SessionHandle | undefined;
  let history: NormalizedMessage[] = [];
  let archive: NormalizedMessage[] = [];
  let nextArchiveIndex = 0;
  let sessionPersistTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * SLATE-5 open/close wiring: a fresh, never-opened ref per live session dir
   * (reassigned on `/new`; see below). `undefined` whenever `live` is —
   * sessions disabled, no dir to anchor a slate to, so `runAgentTurn` skips
   * all slate lifecycle work (see `RunAgentTurnOptions.slateSession`).
   */
  let slateSession: SlateSessionRef | undefined;
  // Flow 267: fetch the provider's real context window ONCE for this session.
  // Unlike the chat REPL above, this readline AGENT REPL has no `/model`/
  // `/connect` command to react to (confirmed: those branches only
  // exist in the chat loop above) — `deps.providerId`/`deps.modelId` never
  // change for the lifetime of one `runAgentRepl` call — so there is no
  // rebuild point to re-fetch this at. Best-effort: an unreachable gateway or
  // unrecognized provider just leaves the guard off, same as `/status`'s own
  // "never invent a window" contract.
  try {
    const limits = await loadSessionLimits({ provider: deps.providerId, model: deps.modelId });
    if (limits.contextWindow !== undefined) {
      deps = { ...deps, contextWindow: limits.contextWindow };
    }
  } catch {
    // best-effort — the guard simply stays off for this session.
  }
  deps = {
    ...deps,
    // Flow 267: mirrors the `/compact` command handler below — persist the
    // SAME bookkeeping (`compactCount`, `archive.jsonl`, `context.jsonl`) via
    // `persistCompacted` instead of letting the shrink exist only in memory.
    // `live === undefined` (sessions off) just skips persistence; `history`
    // was already spliced in place by the guard regardless.
    onContextCompaction: (r) => {
      // Flow 387 review r2 F-024: `history` was already shortened in place, so the archive
      // cursor is re-pointed FIRST — before the early return below — or a later sync would
      // copy from a stale index and skip messages even when nothing is persisted.
      nextArchiveIndex = history.length;
      if (live === undefined || !leaseWatch.canPersist()) {
        return;
      }
      if (r.kind === "prune") {
        // Flow 387 T18: old tool exchanges were collapsed — not a compaction.
        // The archive already holds the originals (synced before the change);
        // persist the shorter context (the cursor was re-pointed above).
        live = persistHistory(live, history, { archive, provider: deps.providerId, model: deps.modelId });
        return;
      }
      const persisted = persistCompacted(live, r.context, archive, {
        provider: deps.providerId,
        model: deps.modelId,
      });
      live = persisted.handle;
      agentIo.onSystem?.(`context ${Math.round(agentCompactAt(deps) * 100)}% of window — compacted ${r.removed} messages\n`);
    },
  };
  // The session lease this REPL holds (specification §6), mirrored into the
  // caller's `leaseBox` for the SIGINT/SIGTERM handler.
  let lease: SessionLeaseHandle | undefined;
  // Review F1: once another shell takes this session's lease, nothing more is
  // written to it: `save`, both compaction paths check `leaseWatch.canPersist()`,
  // and the slate ref is dropped so no tool or turn records into it.
  const leaseWatch = watchLeaseLoss((message) => {
    // Flow 271 R3-1: detach the ref itself, not only these variables. A turn or
    // a `/goal --auto` loop that is already running holds the same object, and
    // every slate write through a detached ref refuses.
    activeTurnAbort?.abort(SESSION_LEASE_LOST_REASON);
    detachSlateSession(slateSession);
    slateSession = undefined;
    slateSessionBox.current = undefined;
    agentIo.onSystem?.(message);
  });
  // Review r2 N1: the slate getters built in `shellCommand` read this box, so
  // gating its reads makes the slate tools themselves check the lease (on disk)
  // before every write, instead of waiting for the next heartbeat or save.
  gateBoxByLease(slateSessionBox, () => leaseWatch.canPersist());
  const holdLease = (next: SessionLeaseHandle | undefined): void => {
    lease = next;
    leaseWatch.track(next);
    if (sessionOpts?.leaseBox !== undefined) sessionOpts.leaseBox.current = next;
  };
  const openLeased = sessionOpts?.openLeased ?? openLeasedSession;
  /**
   * `/new` (specification §6.2): lease a new session BEFORE anything of the
   * current one is touched, and release the current lease only after. On a
   * refusal, say so and return false: the current session and lease stay.
   */
  type SwitchedSession = ReturnType<typeof openLeased>;
  let activeSessionSwitch: Promise<SwitchedSession | false> | undefined;
  /**
   * With `resumeId` (`/sessions`) the target is that session of the checkout; without it, a new session (`/new`).
   * Answers what was opened, or false when the switch was refused.
   */
  const performSessionSwitch = async (resumeId?: string): Promise<SwitchedSession | false> => {
    try {
      if (finalizing) return false;
      const next = await switchPreservedSession(lease, () =>
        openLeased({ cwd: sessionCwd, provider: deps.providerId, model: deps.modelId, ...(resumeId !== undefined ? { resumeId } : {}) }),
        async () => {
          if (finalizing) throw new Error("shell is shutting down");
          // A taken-over generation belongs to the successor; never close or write it.
          if (!leaseWatch.canPersist()) return;
          if (sessionPersistTimer !== undefined) clearTimeout(sessionPersistTimer);
          sessionPersistTimer = undefined;
          syncArchive();
          if (live !== undefined) live = persistHistory(live, history, { archive, provider: deps.providerId, model: deps.modelId });
          await (sessionOpts?.closeSlateForSwitch ?? closeSlateSession)(slateSession, mintTimestampAttemptId);
          if (finalizing || !leaseWatch.canPersist()) throw new Error("session ownership unavailable");
          // Last: nothing above can refuse the switch any more, and the outgoing session gets no later turn.
          signalSessionSync("session-finalized");
        },
      );
      holdLease(next.lease);
      agentIo.trustedMcpTools?.clear();
      agentIo.hcLaunchGrants?.clear();
      resetOperatorDenials();
      return next;
    } catch (cause) {
      agentIo.onSystem?.(`${cause instanceof Error ? cause.message : String(cause)}\nKept the current session.\n`);
      return false;
    }
  };
  const switchSession = async (resumeId?: string): Promise<SwitchedSession | false> => {
    const flight = Promise.resolve().then(() => performSessionSwitch(resumeId));
    activeSessionSwitch = flight;
    try { return await flight; }
    finally { if (activeSessionSwitch === flight) activeSessionSwitch = undefined; }
  };
  /**
   * Makes the session a switch opened the one this loop works in, and says so with `notice`. `/new` and `/sessions`
   * share it; a new session's history is empty, a resumed one's is what the store holds.
   */
  const adoptSwitchedSession = async (opened: SwitchedSession, notice: (opened: SessionHandle) => string): Promise<void> => {
    lastToolOutput = undefined;
    lastToolName = undefined;
    live = opened.handle;
    // The session may be another person's, restored a moment ago, and this shell's control nonce is older than
    // it: a line that carries the nonce must not reach the model as the shell's own. A scrubbed line differs
    // from the stored one, so the next save rewrites it, and a synced session is then sent whole again.
    history = scrubControlNonceFromHistory(opened.history, deps.controlNonce);
    archive = scrubControlNonceFromHistory(opened.archive.length > 0 ? opened.archive : opened.history, deps.controlNonce);
    nextArchiveIndex = history.length;
    slateSession = { dir: live.dir, cwd: sessionCwd, opened: false };
    slateSessionBox.current = slateSession;
    // AC8: presence.sessionId follows every in-process session switch.
    // review r1 F5: defensive second layer — see the matching comment
    // in `runShell`.
    try {
      await bus?.setSession(live.summary.id);
    } catch (cause) {
      agentIo.onSystem?.(busErrorLine(cause));
    }
    agentIo.onSystem?.(notice(live));
    // Another session is the open one: print the sync problem it has, if any, when it was not printed yet.
    sessionSyncNotices.sessionChanged();
  };
  const releaseLease = (): void => {
    releaseSessionLease(lease);
    holdLease(undefined);
  };
  if (sessionsOn) {
    try {
      const opened = openLeased(leasedOpenOptions(sessionOpts, sessionCwd, deps.providerId, deps.modelId));
      holdLease(opened.lease);
      if (opened.skipped !== undefined) {
        agentIo.onSystem?.(describeSkippedSession(opened.skipped));
      }
      live = opened.handle;
      history = opened.history;
      archive = opened.archive.length > 0 ? [...opened.archive] : [...opened.history];
      nextArchiveIndex = history.length;
      if (opened.resumed) {
        agentIo.onSystem?.(
          `Resumed session ${shortSessionId(live.summary.id)} · ${terminalSafe(live.summary.title).text} (${history.length} context · archive ${archive.length})\n`,
        );
      } else {
        agentIo.onSystem?.(
          `Session ${shortSessionId(live.summary.id)} · per-project (keryx shell -c to continue)\n`,
        );
      }
    } catch (cause) {
      // Another shell holds the session: the top level decides. Never a
      // silent new session (AC2).
      if (cause instanceof SessionLeasedError) {
        throw cause;
      }
      const fresh = openFreshLeasedSession(openLeased, sessionCwd, deps.providerId, deps.modelId);
      holdLease(fresh?.lease);
      live =
        fresh?.handle ??
        createSession({
          cwd: sessionCwd,
          provider: deps.providerId,
          model: deps.modelId,
        });
      history = [];
      archive = [];
      nextArchiveIndex = 0;
      agentIo.onSystem?.(
        `${cause instanceof Error ? cause.message : String(cause)}\nNew session ${shortSessionId(live.summary.id)}.\n`,
      );
    }
  }

  // Flow 273 T6: join the bus once the session lease is settled (specification
  // §5.1). A bus failure of any kind prints one line and never stops the REPL
  // (§5.2) — there is no persistent session to join a bus for otherwise.
  let busWorking = false;
  const busStatus = (): { status: "idle" | "working" | "blocked"; activity: string } => ({
    status: busWorking ? "working" : "idle",
    activity: live?.summary.title ?? "keryx agent",
  });
  // review r1 F10: one "inbox full" notice per overflow episode (see
  // `createBusDropNotifier`'s own doc comment) — shared shape with the TUI.
  const busDropNotifier = createBusDropNotifier((droppedTotal) => agentIo.onSystem?.(busInboxFullNotice(droppedTotal)));
  // Flow 274 (agent bus P3, T7; specification §5.3): one inbox for this REPL,
  // fed below regardless of whether the join ever succeeds (a disabled or
  // never-attempted bus just never pushes into it).
  const busInbox: BusInbox = createBusInbox({ onDrop: (droppedTotal) => busDropNotifier.onDrop(droppedTotal) });
  let bus: BusClient | undefined;
  if (sessionsOn && live !== undefined) {
    try {
      const joined = await joinBus({
        cwd: sessionCwd,
        sessionId: live.summary.id,
        surface: "readline",
        ...(sessionOpts?.busName !== undefined ? { requestedName: sessionOpts.busName } : {}),
        shellConfig: loadShellConfig(configDir),
        env: process.env,
        // review r1 F2: a getter, read at every use — see the matching
        // comment in `runShell`.
        sessionLease: () => lease,
        status: busStatus,
        onEvent: (event) => {
          agentIo.onSystem?.(`${formatBusEventLine(event)}\n`);
          // Flow 274 T7 (specification §4.2): every event `onEvent` sees is
          // already not `ack`/`override`/`lease-expired` (`BusClient`'s own
          // `isRenderable` filter) — `body` is optional only on the type
          // (pre-flow-274 fixtures); the real poll path always sets it.
          busInbox.push({ ...event, body: event.body ?? "" });
        },
        // review r1 F10: the inbox may have drained to empty since the last
        // overflow notice — let the NEXT overflow episode print its own.
        onPeers: () => busDropNotifier.onInboxSizeObserved(busInbox.size),
        // review r1 F10: throttled failure printer (see `runShell`).
        onError: makeBusErrorReporter((text) => agentIo.onSystem?.(text)),
      });
      if ("disabled" in joined) {
        agentIo.onSystem?.(`bus: off (${joined.disabled})\n`);
      } else {
        bus = joined;
        if (sessionOpts?.busBox !== undefined) sessionOpts.busBox.current = bus;
        agentIo.onSystem?.(formatBusJoinLine(joined));
        // Flow 274 T7: `deps` (this function's parameter) was built by the
        // CALLER before this join even started — its `tools`/
        // `systemInstruction` cannot yet reflect `bus_list`/`bus_send` or the
        // conduct block (`AgentInstructionContext.busJoined`). `busInbox`/
        // `busAck` are plain fields with no such baking problem, so they are
        // just merged on; `systemInstruction` needs an actual rebuild (T6/T7
        // contract — no `/model`-style rebuild point exists in THIS REPL to
        // piggy-back on, so this runs once, right here, right after the join
        // actually succeeds).
        //
        // review r1 F2 (AC9): the CALLER's `agentDepsBase.tools` was built
        // with no `bus` option at all (a session that has not joined yet
        // must not see `bus_*`) — so `bus_list`/`bus_send` are added HERE,
        // now that `bus` is a real, joined `BusClient`, mirroring the SAME
        // one-time rebuild `busJoined` already needed. `() => bus` is a live
        // getter over this closure's own `bus`, not a snapshot of `joined`,
        // matching `buildBusTools`'s own "read at every call" contract.
        // `--allow-tools` was applied when the roster was built, so tools added here answer to it here.
        const rebuiltTools = [...deps.tools, ...buildBusTools(() => bus).filter((tool) => rich.allowTools?.includes(tool.definition.name) ?? true)];
        deps = {
          ...deps,
          tools: rebuiltTools,
          busInbox,
          busAck: (events) => joined.ack(events),
          // Flow 275 T8: the shell branch of `executeCall` reads this to
          // compute the `git-publish` approval floor (specification §4.4).
          busLeases: busLeasesFromClient(joined),
          systemInstruction: buildAgentSystemInstruction(orient, {
            providerId: deps.providerId,
            modelId: deps.modelId,
            toolNames: interactiveAgentToolNames(rebuiltTools),
            herdrCore: herdrCoreSectionFromEnv(process.env, { keryxPath: startupKeryxPath(), busName: joined.name }),
            linkedProjects: await loadLinkedProjectsPromptBlock(sessionCwd),
            busJoined: true,
          }),
        };
      }
    } catch (cause) {
      agentIo.onSystem?.(busErrorLine(cause));
    }
  }
  const leaveBus = (): void => {
    bus?.leave();
    if (sessionOpts?.busBox !== undefined) sessionOpts.busBox.current = undefined;
  };
  // Flow 274 (agent bus P3, T7; specification §5.3): "no idle wake in v1" for
  // the readline surface — `busInbox` is drained only from INSIDE a turn
  // (`runAgentTurn`'s own three drain sites, via `deps.busInbox`/`busAck`
  // above), never used here to start one. This just announces what is
  // waiting, right before the prompt a human would otherwise type into.
  const printPromptWithBusNotice = (): void => {
    if (busInbox.size > 0) {
      agentIo.onSystem?.(`bus: ${busInbox.size} message(s) pending — delivered with your next message\n`);
    }
    rich.printPrompt();
  };

  slateSession = live !== undefined ? { dir: live.dir, cwd: sessionCwd, opened: false } : undefined;
  slateSessionBox.current = slateSession;
  const stateExports = startShellStateExports({
    getSession: () => live !== undefined && leaseWatch.canPersist()
      ? { cwd: sessionCwd, dir: live.dir, sessionId: live.summary.id, messages: [...archive, ...history] } : undefined,
  });

  const save = (): void => {
    if (live === undefined) return;
    if (!leaseWatch.canPersist()) {
      const kept = leaseWatch.saveRefused({ source: live, context: history, archive, provider: deps.providerId, model: deps.modelId });
      if (kept !== undefined) agentIo.onSystem?.(kept);
      return;
    }
    try {
      live = persistHistory(live, history, {
        archive,
        provider: deps.providerId,
        model: deps.modelId,
      });
    } catch {
      // best-effort
    }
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
  const flushSessionCheckpoint = (): void => {
    if (sessionPersistTimer !== undefined) {
      clearTimeout(sessionPersistTimer);
      sessionPersistTimer = undefined;
    }
    syncArchive();
    save();
  };
  /** Session sync: a turn settled, or this REPL lets the session go. Only while this process still owns it. */
  const signalSessionSync = (type: "turn-completed" | "session-finalized"): void => {
    if (live !== undefined && leaseWatch.canPersist()) emitSessionSyncSignal({ type, handle: live, surface: "shell-readline", interactive: rich.interactive === true });
  };
  const preservationAbort = new AbortController();
  let finalizing = false;
  const sessionSyncNotices = sessionSyncNoticesSlot();
  // Set while a turn of the open session runs, so nothing copies its files mid-turn (hub-session-sync 5.2).
  const turnMark = sessionTurnMarker();
  let activeAgentAbort: AbortController | undefined;
  let activeAgentFlight: Promise<unknown> | undefined;

  const finalizeShell = createShellFinalizer({
    stop: async () => {
      finalizing = true;
      preservationAbort.abort();
      activeAgentAbort?.abort();
      await activeAgentFlight?.catch(() => {});
      await activeSessionSwitch?.catch(() => {});
      await stateExports.stop();
    },
    checkpoint: () => {
      if (sessionPersistTimer !== undefined) clearTimeout(sessionPersistTimer);
      sessionPersistTimer = undefined;
      syncArchive();
      if (live !== undefined) {
        if (!leaseWatch.canPersist()) {
          save();
          throw new Error("session ownership lost");
        }
        live = persistHistory(live, history, { archive, provider: deps.providerId, model: deps.modelId });
      }
    },
    preserve: async () => {
      await closeSlateSession(slateSession, mintTimestampAttemptId);
    },
    cleanup: async (signal) => {
      if (live !== undefined && leaseWatch.canPersist()) {
        await replayPreservationOutbox({ cwd: sessionCwd, dir: live.dir, signal, deadline: Date.now() + 2_000 });
      }
      signal.throwIfAborted();
      await deps.sweepBackgroundJobs?.();
    },
    release: () => {
      sessionSyncNotices.detach();
      turnMark.close();
      signalSessionSync("session-finalized");
      detachSlateSession(slateSession);
      if (sessionPersistTimer !== undefined) clearTimeout(sessionPersistTimer);
      leaveBus(); releaseLease();
    },
    progress: (stage) => {
      if (stage === "failed") process.exitCode = 1;
      process.stderr.write(`${preservationProgress(stage)}\n`);
    },
  });
  const finalizeForSignal = async (): Promise<void> => { await finalizeShell(); };
  if (sessionOpts?.finalizerBox !== undefined) sessionOpts.finalizerBox.current = finalizeForSignal;
  // Session sync notices for the session this REPL has open: failing, blocked, stopped, and the recovery after one.
  // Subscribing prints the problem that session already has, so one recorded before this line is not lost.
  // Only where a person reads the output; `--print` and piped runs keep their output to the answer.
  if (rich.interactive === true) sessionSyncNotices.attach(subscribeSessionSyncNotices(() => live?.dir, (line) => agentIo.onSystem?.(`${line}\n`)));
  if (live !== undefined && leaseWatch.canPersist()) {
    try {
      const replay = await replayProjectPreservationOutboxes({ cwd: sessionCwd, dir: live.dir, signal: preservationAbort.signal });
      if (replay.proposed + replay.deferred > 0) process.stderr.write(`keryx: preserved evidence: ${replay.proposed} proposed, ${replay.deferred} deferred (not accepted memory).\n`);
    } catch { /* an unreadable sessions root must not keep the lease held or end the shell */ }
  }
  if (finalizing) return;
  // `/rewind`: per-turn file snapshots in a shadow repo under the session dir.
  const rewindRecorder = createRewindRecorder({
    workTree: sessionCwd,
    dir: () => (live === undefined ? undefined : joinPath(live.dir, "rewind")),
    enabled: () => !rewindDisabledByEnv() && leaseWatch.canPersist(),
    onError: (message) => agentIo.onSystem?.(`${message}\n`),
  });
  agentIo.beforeMutation = () => rewindRecorder.beforeMutation();
  const rewindCommand = createRewindReadlineCommand({
    recorder: rewindRecorder,
    hasSession: () => live !== undefined,
    history: () => history,
    archive: () => archive,
    syncArchive,
    canPersist: () => live !== undefined && leaseWatch.canPersist(),
    persist: (nextHistory, nextArchive) => {
      if (live === undefined) throw new Error("no persistent session");
      live = persistHistory(live, nextHistory, { archive: nextArchive, provider: deps.providerId, model: deps.modelId });
    },
    afterHistoryRewind: () => {
      nextArchiveIndex = history.length;
    },
  });
  agentIo.onHistoryChange = (kind) => {
    if (finalizing) return;
    syncArchive();
    if (kind === "assistant_delta") {
      if (sessionPersistTimer === undefined) {
        sessionPersistTimer = setTimeout(() => {
          sessionPersistTimer = undefined;
          save();
        }, 300);
      }
      return;
    }
    flushSessionCheckpoint();
  };

  // Only the very first line read can be the positional prompt (`withInitialLine` yields it first).
  let initialPromptPending = rich.initialPrompt !== undefined;

  /** One main-agent turn from an operator line — extracted so it can run either straight away or drained from `heldQueue` below. */
  const runOperatorLine = async (typedLine: string): Promise<void> => {
    // An `<hc from="…">` agent message reaches the model framed as such (and the
    // history stores that framed text); any other line is passed as typed.
    const operatorLine = frameSubmittedLine(typedLine);
    out(`\n${GUTTER}${style.cyan("●")} ${style.bold("keryx")}\n`);
    lastUsage = undefined;
    turnUsage = undefined;
    turnToolCalls = 0;
    turnText = "";
    turnError = undefined;
    // The rewind point goes behind the origin note a restored session still owes, so `/rewind` to its first turn
    // keeps the note. The note is asked for with the origin and the session the turn below is given.
    await beginRewindableTurn({
      io: agentIo, deps, history, syncArchive, archive: () => archive, recorder: rewindRecorder, prompt: typedLine,
      turn: {
        ...(looksLikeHcMessage(typedLine) ? { origin: "agent-message" as const } : {}),
        ...(slateSession !== undefined ? { slateSession } : {}),
      },
    });
    if (rich.scheduled !== undefined && live !== undefined) events?.emit({ type: "session", id: live.summary.id });
    events?.emit({ type: "turn_start", prompt: typedLine, provider: deps.providerId, model: deps.modelId });
    deps.resetSubagentBudget?.();
    startSpinner();
    busWorking = true;
    turnMark.open(live?.dir);
    activeTurnAbort = new AbortController();
    let answered = false;
    try {
      if (finalizing) return;
      const abort = new AbortController();
      activeAgentAbort = abort;
      const externalContext = issueShellSource(slateSession?.dir, operatorLine, history.some(row => row.role === "user" && !row.injected));
      const finishIssueActivity = startIssueSessionActivity(slateSession?.dir);
      const flight = runAgentTurn(agentIo, deps, history, operatorLine, {
        ...(externalContext ? { externalContext } : {}),
        ...(looksLikeHcMessage(typedLine) ? { origin: "agent-message" as const } : {}),
        recovery: rich.recovery ?? {},
        signal: AbortSignal.any([abort.signal, activeTurnAbort.signal, ...(rich.signal === undefined ? [] : [rich.signal])]),
        ...(slateSession !== undefined ? { slateSession, pruneArchive: true } : {}),
      }).finally(finishIssueActivity);
      activeAgentFlight = flight;
      const result = await flight;
      // A turn a budget ended still answers with its wrap-up; one a provider failure or a stop ended did not.
      answered = result.finishReason !== "interrupted" && result.providerError === undefined && (turnText ?? "").trim().length > 0;
    } catch (error) {
      // Recorded before it is rethrown. A turn that threw and a turn that
      // answered nothing produce the same empty text in the transcript, and a
      // reader that cannot tell them apart will score a crash as an answer.
      turnError = error instanceof Error ? error.message : String(error);
      // A turn that threw settles nothing more: its mark goes now. The settled paths below clear it after the save.
      turnMark.close();
      throw error;
    } finally {
      activeAgentFlight = undefined;
      activeAgentAbort = undefined;
      activeTurnAbort = undefined;
      busWorking = false;
      endBlock(); // close any still-open live block (e.g. on a mid-turn throw)
      stopSpinner();
      const end: ShellEvent = {
        type: "turn_end",
        text: turnText ?? "",
        toolCalls: turnToolCalls,
        ...(turnUsage === undefined ? {} : { usage: turnUsage }),
        ...(turnError === undefined ? {} : { errorMessage: turnError }),
      };
      events?.emit(end);
      rich.onTurnSettled?.(answered);
    }
    if (finalizing) return;
    flushSessionCheckpoint();
    turnMark.close();
    signalSessionSync("turn-completed");
    const usageLine = formatUsage(turnUsage);
    if (usageLine.length > 0) {
      out(`\n${GUTTER}${usageLine}\n`);
    }
    out(`\n${GUTTER}${turnSeparator()}\n\n`);
    rich.safeBoundary?.();
  };

  // Flow 275 (agent bus P4, T8; specification §4.3 `turns` scope, AC5): while
  // a `turns` pause lease applies to this instance, an operator line starts
  // no main-agent turn. It is kept here and drained — in order — the next
  // time this loop comes back around, "at the next prompt or poll": readline
  // has no queue and no idle wake of its own (see the `busInbox` comment
  // above), so there is nothing to actively poll on besides the next line,
  // task-notification wake, or EOF this loop already blocks on.
  const isHeld = (): boolean => bus?.leaseView().held() ?? false;
  const heldQueue: string[] = [];
  const heldNotice = (): string =>
    `${bus?.leaseView().banner() ?? "bus: turns held."} Your line is queued and will run once released.\n`;
  const heldCompletionNotice = (): string =>
    `${bus?.leaseView().banner() ?? "bus: turns held."} The finished task will be reported once the lease ends.\n`;
  const drainHeldQueue = async (): Promise<void> => {
    while (heldQueue.length > 0 && !isHeld()) {
      const queued = heldQueue.shift() as string;
      await runOperatorLine(queued);
      printPromptWithBusNotice();
    }
  };

  // `printHeader` already emitted the first prompt — do NOT print another here
  // (that produced the duplicate `❯ ❯`). Only re-prompt after turns/commands.
  //
  // AC7 (flow 352 audit): the whole loop is wrapped in one try/finally so
  // `leaveBus()`/`releaseLease()` run EXACTLY once, on every way this loop
  // can end — a deliberate `return` below (EOF, `/exit`) same as an
  // exception `runOperatorLine` propagates (it rethrows the turn's own
  // error, see its own try/catch above, and nothing between here and there
  // ever caught it). Before this, a thrown turn error left the loop — and
  // the whole function — without either call ever running, parking the
  // session lease held and the bus membership joined until something else
  // force-cleared them. The two calls used to be duplicated at each
  // deliberate `return` site instead; removed there now that the `finally`
  // covers them too, so a normal exit is not calling both.
  try {
    for (;;) {
    await drainHeldQueue();
    const input = await readLineOrCompletion();
    if (input.kind === "completion") {
      // Flow 275 T8 (AC5): a `turns` lease holds this instance the same way
      // it holds an operator line — a task-notification wake is one of the
      // sources specification §4.3 lists explicitly. Checked before the
      // auto-wake cap so a held completion does not spend that budget; it
      // will surface again (still gated) once the lease releases.
      if (isHeld()) {
        agentIo.onSystem?.(heldCompletionNotice());
        printPromptWithBusNotice();
        continue;
      }
      // A task finished while nobody was typing. The cap is what keeps a chain
      // of task-starts-task from running the machine unattended; an operator
      // line resets it below.
      if (consecutiveAutoWakes >= resolveMaxAutoWake()) {
        agentIo.onSystem?.(
          "◇ a shell task finished; automatic wakes are capped, so it will be reported with your next message.\n",
        );
        continue;
      }
      consecutiveAutoWakes += 1;
      out(`\n${GUTTER}${style.cyan("●")} ${style.bold("keryx")}\n`);
      startSpinner();
      busWorking = true;
      turnMark.open(live?.dir);
      activeTurnAbort = new AbortController();
      try {
        if (finalizing) return;
        const abort = new AbortController();
        activeAgentAbort = abort;
        const flight = runAgentTurn(agentIo, deps, history, "", {
          recovery: rich.recovery ?? {},
          origin: "task-notification",
          signal: AbortSignal.any([abort.signal, activeTurnAbort.signal, ...(rich.signal === undefined ? [] : [rich.signal])]),
          ...(slateSession !== undefined ? { slateSession, pruneArchive: true } : {}),
        });
        activeAgentFlight = flight;
        await flight;
      } finally {
        activeAgentFlight = undefined;
        activeAgentAbort = undefined;
        activeTurnAbort = undefined;
        busWorking = false;
        endBlock();
        stopSpinner();
      }
      if (finalizing) return;
      flushSessionCheckpoint();
      turnMark.close();
      signalSessionSync("turn-completed");
      out(`\n${GUTTER}${turnSeparator()}\n\n`);
      printPromptWithBusNotice();
      continue;
    }
    const line = input.kind === "line" ? input.line : undefined;
    // An operator line means a human is here: the auto-wake budget starts over.
    consecutiveAutoWakes = 0;
    if (line === undefined) {
      // SLATE-5 close trigger: shell exit (end of input / Ctrl-D).
      await finalizeShell();
      // flow 273 / AC7: `leaveBus()`/`releaseLease()` used to run here too;
      // the wrapping `finally` around this whole loop now covers every
      // `return` (this one included) exactly once — see its comment.
      return; // end of input
    }
    rich.safeBoundary?.();
    if (line.trim() !== "/rewind confirm") rewindCommand.cancelPending();
    const isInitialPrompt = initialPromptPending && line === rich.initialPrompt;
    initialPromptPending = false;
    if (!isInitialPrompt && line.startsWith("/")) {
      const parts = line.trim().split(/\s+/);
      const command = parts[0] ?? "";
      const rest = parts.slice(1).join(" ").trim();
      const sharedSubcommand = matchSharedSubcommand(line, { cwd: sessionCwd, configDir });
      if (command === "/exit" || command === "/quit") {
        // SLATE-5 close trigger: shell exit (explicit command).
        await finalizeShell();
        // flow 273 T6 / flow 271 AC7: same note as the EOF path above — the
        // wrapping `finally` now leaves the bus and releases the lease.
        return;
      }
      if (command === "/bus") {
        await runBusSlashCommand(bus, rest, (text) => agentIo.onSystem?.(text));
      } else if (command === "/help") {
        agentIo.onSystem?.(readlineAgentHelpText());
      } else if (command === "/doctor") {
        // Flow 353 (AC2): same aggregate report `keryx doctor` prints,
        // inside the session — one call into the shared builder, never a
        // second implementation of any one check.
        const report = await buildDoctorReport(sessionCwd);
        agentIo.onSystem?.(`${formatDoctorReport(report)}\n`);
      } else if (command === "/setup") {
        agentIo.onSystem?.(renderSetupSlash(rest));
      } else if (sharedSubcommand !== undefined) {
        // The text forms of what the full-screen shell's modals do (`/schedules pause <name>`, `/routing set ...`,
        // `/review accept ...`): one vocabulary with the desktop. An action that deletes, spends or decides asks
        // [y/N] on this REPL's own line reader first and never runs unasked.
        await runSharedSubcommand(sharedSubcommand, {
          confirm: async (question) => {
            out(`\n${GUTTER}${style.yellow(question)}\n`);
            out(`${GUTTER}${style.dim("[y/N] ")}`);
            return /^y(es)?$/i.test(((await readLine()) ?? "").trim());
          },
          print: (text) => agentIo.onSystem?.(text),
        });
      } else if (command === "/schedule") {
        await runScheduleSlashCommand(rest, {
          cwd: sessionCwd,
          defaults: () => ({ provider: deps.providerId, model: deps.modelId }),
          print: (text, tone) => agentIo.onSystem?.(`${tone === "error" ? style.red(text) : tone === "dim" ? style.dim(text) : text}\n`),
          confirm: async (card, question) => {
            out(`\n${indentBlock(card.join("\n"), GUTTER)}\n`);
            out(`${GUTTER}${style.dim(`${question ?? "Create this schedule and install its background timer?"} [y/N] `)}`);
            return /^y(es)?$/i.test(((await readLine()) ?? "").trim());
          },
        });
      } else if (command === "/decisions") {
        const decisions = parseDecisionsCommand(line);
        if (decisions.kind === "show") {
          agentIo.onSystem?.(`${await reportText(sessionCwd).catch(() => "The recommendation journal could not be read.")}`.replace(/\n?$/, "\n"));
        } else if (decisions.kind === "arms") {
          agentIo.onSystem?.(`${await armsText(sessionCwd)}`.replace(/\n?$/, "\n"));
        } else {
          const followed = await decisionsFollowup(decisions, { cwd: sessionCwd, ...(live !== undefined ? { session: live.summary.id } : {}) });
          agentIo.onSystem?.(`${followed.text}\n`);
        }
      } else if (isReviewLayersCommand(line)) {
        try {
          agentIo.onSystem?.(renderReviewLayersText(await loadReviewDepth(sessionCwd)));
        } catch {
          agentIo.onSystem?.("The managed reviews could not be read.\n");
        }
      } else if (isReviewParityCommand(line)) {
        try {
          agentIo.onSystem?.(renderReviewParityText(await loadReviewDepth(sessionCwd)));
        } catch {
          agentIo.onSystem?.("The managed reviews could not be read.\n");
        }
      } else if (isReviewReadinessCommand(line)) {
        try {
          agentIo.onSystem?.(renderReviewReadinessText(await loadReviewDepth(sessionCwd)));
        } catch {
          agentIo.onSystem?.("The managed reviews could not be read.\n");
        }
      } else if (isReviewsCommand(command)) {
        // Same numbers as `keryx review metrics` and the TUI's /reviews modal, as text.
        try {
          agentIo.onSystem?.(renderReviewsText(await computeBotMetrics(sessionCwd), await loadReviewDepth(sessionCwd)));
        } catch {
          agentIo.onSystem?.("The managed reviews could not be read.\n");
        }
      } else if (isRemoteControlCommand(command)) {
        // Flow 376: the readline shell has no remote control; status as text, enabling explained.
        agentIo.onSystem?.(readlineRemoteControlText(line));
      } else if (isHistoryCommand(command)) {
        agentIo.onSystem?.(conversationHistoryText(archive.length > 0 ? archive : history));
      } else if (isChannelsCommand(command)) {
        // Flow 377: the state as text; Connect needs the hidden token entry of the full-screen shell.
        agentIo.onSystem?.(readlineChannelsText(line, await loadChannelsSnapshot(new ChannelsClient())));
      } else if (isIntakeCommand(command)) {
        // Flow 403: the same status and cards as the full-screen modal, as text; a decision is a Telegram button.
        agentIo.onSystem?.(await readlineIntakeText(line, { root: sessionCwd }));
      } else if (isRenderingCommand(command)) {
        // Flow 395: same text as the full-screen shell and the /settings row, no modal needed.
        agentIo.onSystem?.(await runRenderingCommand(rest, configDir));
      } else if (command === "/remote-policy") {
        // Flow 396: the saved Telegram defaults. This shell has no bridge, so it edits the file only.
        agentIo.onSystem?.(await remotePolicyText(rest, { ...(configDir !== undefined ? { dir: configDir } : {}) }));
      } else if (isTrailCommand(command)) {
        // Flow 393: the Trail of the live session, the same list the model reads with slate_trail.
        agentIo.onSystem?.(await runTrailCommand(rest, slateSession?.dir));
      } else if (isNotesCommand(command)) {
        agentIo.onSystem?.(await runNotesCommand(rest, slateSession?.dir));
      } else if (isAssistantCommand(command)) {
        // Flow 540: the operator assistant's status and pending requests, the same text as `keryx assistant`.
        agentIo.onSystem?.(await runAssistantCommand(rest, configDir));
      } else if (isDiagCommand(command)) {
        agentIo.onSystem?.(runDiagCommand());
      } else if (isSessionInfoCommand(command)) {
        const cwd = sessionCwd;
        const [workspaces, flows] = await Promise.all([
          loadInspectorWorkspaces(cwd),
          loadInspectorFlows(cwd),
        ]);
        // The probe is for the rate limit and balance; the window is the loop's own.
        const shownLimits = withContextWindow(
          await loadSessionLimits({
            provider: deps.providerId,
            model: deps.modelId,
          }),
          agentContextWindow(deps),
        );
        agentIo.onSystem?.(
          formatSessionInfoText(
            buildSessionInfoSnapshot({
              summary: live?.summary,
              selection: { provider: deps.providerId, model: deps.modelId },
              version: packageJson.version,
              usage: lastUsage,
              estimateTokens: estimateContextTokens(history),
              limits: shownLimits,
              modelProfileRows: loadModelProfileStatusRows({
                providerId: deps.providerId,
                modelId: deps.modelId,
                contextWindow: shownLimits.contextWindow,
                ...(configDir !== undefined ? { dir: configDir } : {}),
              }),
              sessionText: history.map((message) => message.content).join("\n"),
              workspaces,
              flows,
            }),
          ),
        );
      } else if (command === "/approvals") {
        agentIo.onSystem?.(approvalsSlashText(rest));
      } else if (command === "/permissions") {
        agentIo.onSystem?.(
          permissionsSlashText(rest, {
            sessionAllow: sessionShellAllow,
            onChanged: () => {
              fingerprintAtStart = shellPermissionsFingerprint(configDir);
            },
          }),
        );
      } else if (command === "/external-diff") {
        agentIo.onSystem?.(externalDiffSlashText(defaultExternalDiffDeps(sessionCwd)));
      } else if (isFlowsCommand(command)) {
        const items = await loadInspectorFlows(sessionCwd);
        if (rest.length > 0) {
          const found = findFlowItem(items, rest);
          agentIo.onSystem?.(
            found !== undefined ? formatFlowDetailText(found) : `No flow matching '${rest}'.\n`,
          );
        } else {
          agentIo.onSystem?.(formatFlowListText(items));
        }
      } else if (command === "/expand") {
        const expanded = expandedToolOutput(lastToolName, lastToolOutput);
        if (expanded !== undefined) {
          stopSpinner();
          out(expanded);
        } else {
          agentIo.onSystem?.("Nothing to expand — no tool output yet.\n");
        }
      } else if (command === "/new" || command === "/clear") {
        // SLATE-5 close trigger: `/new` (and `/clear`, which is the same
        // command under sessions-off — no session dir there, so nothing to
        // close). Archive whatever slate the ABOUT-TO-BE-ABANDONED session
        // was building before switching away from it. Flow 271 (§6.2): lease
        // the new session first; a refusal keeps session, slate and lease.
        const opened = sessionsOn ? await switchSession() : undefined;
        if (opened === false) {
          printPromptWithBusNotice();
          continue;
        }
        if (!sessionsOn) await closeSlateSession(slateSession, mintTimestampAttemptId);
        // L-14 (flow 354): `/new`/`/clear` abandon this session's history —
        // the collapsed tool-output cache `/expand` reads must go with it,
        // or a `/expand` right after prints the ABANDONED session's last
        // tool result instead of "nothing to expand".
        lastToolOutput = undefined;
        lastToolName = undefined;
        resetOperatorDenials();
        if (opened !== undefined) {
          await adoptSwitchedSession(opened, (handle) => `New session ${shortSessionId(handle.summary.id)} (previous kept on disk)\n`);
        } else {
          history = [];
          archive = [];
          agentIo.trustedMcpTools?.clear();
          agentIo.hcLaunchGrants?.clear();
          agentIo.onSystem?.("Conversation cleared.\n");
        }
      } else if (command === "/sessions") {
        // Flow 534 (hub-session-sync specification 5.4.2): the sessions of the checkout and the "From Hub" group as one
        // numbered list. A Hub row is restored first; the switch itself is the one `/new` goes through.
        if (!sessionsOn) {
          agentIo.onSystem?.("No persistent session.\n");
        } else {
          const choice = await runReadlineSessions({
            ...hubPickerCheckout(sessionCwd),
            ...(live !== undefined ? { currentSessionId: live.summary.id } : {}),
            isModelConfigured: hubRestoreModelCheck(),
            print: (text) => agentIo.onSystem?.(text),
            prompt: async (question) => {
              out(`${GUTTER}${style.dim(question)}`);
              return readLine();
            },
          });
          const opened = choice.kind === "switch" ? await switchSession(choice.sessionId) : false;
          if (opened !== false) {
            await adoptSwitchedSession(opened, (handle) =>
              `Resumed session ${shortSessionId(handle.summary.id)} · ${terminalSafe(handle.summary.title).text} (${history.length} context · archive ${archive.length})\n`);
          }
        }
      } else if (command === "/rewind") {
        agentIo.onSystem?.(await rewindCommand.run(rest));
      } else if (command === "/compact") {
        if (live === undefined) {
          agentIo.onSystem?.("No persistent session.\n");
        } else if (!leaseWatch.canPersist()) {
          agentIo.onSystem?.(LOST_LEASE_COMPACT_REFUSAL);
        } else {
          const packed = compactSession(live, history, archive, {
            keepLastUserTurns: 3,
            ...(rest.length > 0 ? { focus: rest } : {}),
            provider: deps.providerId,
            model: deps.modelId,
          });
          live = packed.handle;
          history = packed.context;
          nextArchiveIndex = history.length;
          if (packed.result.noop) {
            agentIo.onSystem?.("Nothing to compact (context already small).\n");
          } else {
            agentIo.onSystem?.(
              `Compacted −${packed.result.removed} context msgs · archive ${live.summary.archiveMessageCount} · compact×${live.summary.compactCount}\n`,
            );
          }
        }
      } else if (command === "/tasks") {
        agentIo.onSystem?.(await runTasksCommand(rest, deps.jobRegistry));
      } else if (command === "/demote") {
        // Flow 266 (AC8). Parse and effect are both shared with the TUI; only
        // the reporting is this shell's own. Demote never stops the command —
        // that is the difference between this and killing it, and the message
        // says so, because an operator who thought they had stopped a build
        // would not go looking for its output later.
        const parsed = parseDemoteCommand(rest);
        if (!parsed.ok) {
          agentIo.onSystem?.(`${parsed.reason}\n`);
        } else if (deps.jobRegistry === undefined) {
          agentIo.onSystem?.("This session tracks no shell tasks, so there is nothing to demote.\n");
        } else {
          const demoted = demoteTask(deps.jobRegistry, parsed.taskId);
          if (!demoted.ok) {
            agentIo.onSystem?.(`${demoted.error}\n`);
          } else {
            const overCap =
              demoted.overCap !== undefined ? ` Background tasks are over the cap; also running: ${demoted.overCap}.` : "";
            agentIo.onSystem?.(
              `Task ${parsed.taskId} keeps running, now in the background — it was NOT stopped.${overCap}\n`,
            );
          }
        }
      } else if (command === "/mode") {
        const modeArgs = rest.split(/\s+/).filter((p) => p.length > 0);
        const wanted = modeArgs[0] ?? "";
        const saveFlag = modeArgs.includes("save");

        if (wanted.length === 0) {
          const stored = getProjectPermissionMode(sessionCwd);
          agentIo.onSystem?.(
            `Permission mode: ${permissionMode}` +
              (stored !== undefined ? ` (project default: ${stored})\n` : " (no project default set)\n") +
              `Round limit: ${describeRoundLimit(permissionMode)}\n` +
              `${describeAutomaticReviewMode()}\n` +
              `Usage: /mode <${PERMISSION_MODES.join("|")}> [save] · /mode clear\n`,
          );
        } else if (wanted === "clear") {
          setProjectPermissionMode(sessionCwd, undefined);
          agentIo.onSystem?.(`Cleared the stored project default. This session stays on: ${permissionMode}\n`);
        } else if (!isPermissionMode(wanted)) {
          agentIo.onSystem?.(`Unknown mode '${wanted}'. Choose one of: ${PERMISSION_MODES.join(", ")}\n`);
        } else {
          // `auto` skips confirmation for EVERY action, including destructive
          // ones (only credential-touching commands still ask — a hard floor
          // no mode lifts). One-time explicit confirmation before it takes
          // effect, on the same shared line-iterator `requestApproval` already
          // uses mid-turn — never a silent flip.
          let confirmed = true;
          if (wanted === "auto") {
            agentIo.onSystem?.(
              "⚠ auto mode skips confirmation for EVERY action, including destructive commands.\n" +
                "Only credential-touching commands still ask. The agent also answers its own questions (recommended option, said so); irreversible or untrusted ones still ask you.\n" +
                "Type 'yes' to confirm: ",
            );
            const answer = ((await readLine()) ?? "").trim();
            confirmed = /^y(es)?$/i.test(answer);
          }
          if (!confirmed) {
            agentIo.onSystem?.("Cancelled — mode unchanged.\n");
          } else {
            permissionMode = wanted;
            resetOperatorDenials();
            agentIo.onSystem?.(`Permission mode: ${permissionMode} (${describeRoundLimit(permissionMode)})\n`);
            if (saveFlag) {
              const saved = setProjectPermissionMode(sessionCwd, permissionMode);
              agentIo.onSystem?.(saved ? "Saved as this project's default.\n" : "Could not save the project default.\n");
            }
          }
        }
      } else if (command === "/reasoning") {
        // Flow 268 T16 (AC11). No arg: show the effective level and which
        // precedence tier it came from. With an arg: set the SESSION
        // override (outranks env/global for the rest of this process) and
        // persist it to `ShellConfig` so it survives a restart too — same
        // "session + persisted" shape as `/mode ... save`, minus the opt-in
        // flag, since there is no per-project default to distinguish here.
        const wanted = rest.trim();
        // Flow 550: what the model gets comes from the provider the turns go through.
        const report = reasoningCommandReport(reasoningCommandModelOf(deps));
        if (wanted.length === 0) {
          const described = describeReasoningEffortSource({
            sessionOverride: reasoningSessionOverride,
            globalEffort: loadShellConfig(configDir).reasoningEffort,
            modelDefault: report.ownDefault(),
          });
          const support = report.supportLine(described.effort);
          agentIo.onSystem?.(
            `Reasoning effort: ${described.effort} (${described.source})\n` +
              (support !== undefined ? `${support}\n` : "") +
              `Usage: /reasoning <${REASONING_EFFORT_LEVELS.join("|")}>\n`,
          );
        } else if (!isReasoningEffortLevel(wanted)) {
          agentIo.onSystem?.(
            `Unknown reasoning effort '${wanted}'. Choose one of: ${REASONING_EFFORT_LEVELS.join(", ")}\n`,
          );
        } else {
          executeReasoningCommand(wanted, { current: deps.reasoningEffort, commit: (effort) => {
          reasoningSessionOverride = effort;
          // `deps` (this function's own `AgentDeps` parameter) is the SAME
          // object every turn below reads — readline agent mode never
          // rebuilds it (no `/model`-style deps swap), so mutating this one
          // field takes effect starting with the very next turn.
          deps.reasoningEffort = effort;
          deps.reasoningEffortSource = "session";
          saveShellConfig({ reasoningEffort: effort }, configDir);
          } });
          agentIo.onSystem?.(`Reasoning effort: ${wanted}\n`);
          for (const line of report.setLines(wanted, { saved: true })) agentIo.onSystem?.(`${line}\n`);
        }
      } else if (command === "/plan") {
        const planArgs = rest.split(/\s+/).filter((p) => p.length > 0);
        const wanted = planArgs[0] ?? "";

        if (wanted.length === 0) {
          agentIo.onSystem?.(
            `Read-only mode: ${readOnly ? "on" : "off"}\n` + `Usage: /plan [on|off]\n`,
          );
        } else if (wanted === "on") {
          // Going read-only is the safe direction — no confirmation needed
          // (unlike `/mode auto`, which can skip confirmation for destructive
          // actions).
          executePlanCommand("on", { current: readOnly, commit: (enabled) => { readOnly = enabled; } });
          agentIo.onSystem?.("Read-only mode: on\n");
        } else if (wanted === "off") {
          executePlanCommand("off", { current: readOnly, commit: (enabled) => { readOnly = enabled; } });
          agentIo.onSystem?.(`Read-only mode: off (permission mode stays: ${permissionMode})\n`);
        } else {
          agentIo.onSystem?.("Usage: /plan [on|off]\n");
        }
      } else if (command === "/mcp") {
        const trust = parseMcpTrustCommand(line);
        agentIo.onSystem?.(
          trust === undefined
            ? "The MCP server view is TUI-only here; `keryx mcp list` shows servers. Session trust: /mcp trust list | revoke <server__tool> | revoke all\n"
            : `${runMcpTrustCommand(
                trust,
                agentIo.trustedMcpTools,
                catalogResolver(deps.mcpRuntime?.()?.catalog()),
                catalogTrustStaleness(deps.mcpRuntime?.()?.catalog()),
              ).join("\n")}\n`,
        );
      } else if (command === "/search-provider") {
        const args = parseSearchProviderArgs(parts.slice(1));
        const all = searchProviderController.configurable();
        if (args.providerId === undefined) {
          agentIo.onSystem?.(
            describeSearchProviders("Search providers (use /search-provider <id> [key=...]):", all),
          );
          continue;
        }
        const descriptor = all.find((candidate) => candidate.id === args.providerId);
        if (descriptor === undefined) {
          agentIo.onSystem?.(
            `Unknown provider '${args.providerId}'. Available: ${all.map((provider) => provider.id).join(", ")}\n`,
          );
          continue;
        }
        const providerId: SearchProviderId = descriptor.id;
        // One controller operation: configure, test and (unless told otherwise)
        // activate. A successful test IS the connect gesture, and keeping the
        // policy in the controller is what stops the two surfaces from drifting.
        const connected = await searchProviderController.connect(providerId, args.fields, args.credential);
        if (!connected.ok) {
          const reason = describeConnectionFailure(connected.reason === "not-configurable" ? undefined : connected.reason, providerId);
          agentIo.onSystem?.(
            `Configured '${providerId}' but it is not connected yet: ${reason}. Run /search-provider ${providerId} key=<value> to re-test.\n`,
          );
          continue;
        }
        // The sentence lives in the search module so a test can pin the
        // `web_fetch` warning instead of grepping source text.
        agentIo.onSystem?.(`${connectedMessage(providerId, connected)}\n`);
      } else if (command === "/search-connect") {
        const providerId = parts[1];
        if (providerId === undefined) {
          const selectable = searchProviderController.selectable();
          agentIo.onSystem?.(
            describeSearchProviders("Connected search providers (use /search-connect <id> to select):", selectable),
          );
          if (selectable.length === 0) {
            agentIo.onSystem?.("No connected search providers found. Run /search-provider first.\n");
          }
          continue;
        }
        const available = searchProviderController.configurable();
        const normalizedProviderId = available.find((candidate) => candidate.id === providerId)?.id;
        if (normalizedProviderId === undefined) {
          agentIo.onSystem?.(`Unknown provider '${providerId}'.\n`);
          continue;
        }
        const result = await searchProviderController.select(normalizedProviderId);
        if (!result.ok) {
          if (result.reason === "not-configured") {
            agentIo.onSystem?.(`Cannot select '${providerId}': provider is not configured.\n`);
          } else if (result.reason === "not-connected") {
            agentIo.onSystem?.(
              `Cannot select '${providerId}': provider is not connected (run /search-provider ${providerId} <params> to test).\n`,
            );
          } else {
            agentIo.onSystem?.(`Cannot select '${providerId}': ${result.reason}.\n`);
          }
          continue;
        }
        agentIo.onSystem?.(`Search provider '${providerId}' selected.\n`);
      } else if (command === "/goal") {
        // SLATE-15 (flow 161, AC1/AC2): deterministic slate-open entry point.
        // Stopped by the shell's exit and by a lost lease, like a turn: a goal can run for hours.
        activeTurnAbort = new AbortController();
        const abort = new AbortController();
        activeAgentAbort = abort;
        try {
          const flight = runGoalCommand({
            raw: rest,
            cwd: sessionCwd,
            io: agentIo,
            deps,
            history,
            slateSession,
            mintAttemptId: mintTimestampAttemptId,
            turnOptions: { signal: AbortSignal.any([abort.signal, activeTurnAbort.signal, ...(rich.signal === undefined ? [] : [rich.signal])]) },
          });
          activeAgentFlight = flight;
          await flight;
        } catch (error) {
          // The goal loop throws when it is stopped between two turns.
          if (!abort.signal.aborted && activeTurnAbort?.signal.aborted !== true) throw error;
        } finally {
          activeAgentFlight = undefined;
          activeAgentAbort = undefined;
          activeTurnAbort = undefined;
        }
      } else if (command === "/theme") {
        // Agent-mode readline theme dispatch (flow 196, AC1-AC2): list available
        // themes if no argument, or apply the specified theme if provided.
        // Reuses the same theme persistence logic as chat mode.
        //
        // MANUAL VERIFICATION TRANSCRIPT (AC3):
        // Typing `/theme` in agent-mode readline now lists available themes instead of
        // falling through to "Unknown command". Typing `/theme <name>` applies the theme.
        // Example session:
        //   ❯ /theme
        //   Available themes: auto, light, dark
        //   Usage: /theme <name>
        //   ❯ /theme dark
        //   Theme: dark
        //
        // Note: `runAgentRepl` is not unit-tested directly (see shell.ts comment at
        // line 832), so this dispatch handler is tested indirectly through:
        // - shell-slash-registry.test.ts (ensures all listed commands are handled)
        // - shell.test.ts (ensures the chat REPL core still works)
        // - Functional verification in live sessions (this transcript)
        const wanted = rest.trim();
        if (wanted.length === 0) {
          agentIo.onSystem?.(formatThemeList(getThemeId()));
        } else {
          const next = parseThemeId(wanted);
          if (next === undefined) {
            agentIo.onSystem?.(`Unknown theme '${wanted}'.\n${formatThemeList(getThemeId())}`);
          } else {
            applyThemeId(next);
            persistThemeId(next);
            agentIo.onSystem?.(`Theme: ${themeLabel(next)}\n`);
          }
        }
      } else if (command === "/settings") {
        // Flow 374: the same rows the TUI modal shows, as a table. The ones whose
        // command this REPL does not have are marked "(TUI only)".
        const rows = buildSettingsRows(
          await loadSettingsSnapshot(
            sessionCwd,
            // Flow 550: the row shows what the next turn sends, the model's own default included.
            { permissionMode, plan: readOnly, reasoningOverride: reasoningSessionOverride, reasoningModel: reasoningCommandModelOf(deps) },
            configDir,
          ),
        );
        agentIo.onSystem?.(formatSettingsTable(rows, { available: new Set(READLINE_AGENT_COMMANDS) }));
      } else {
        // `/models` is a chat-mode command: say so instead of
        // calling them unknown. Anything else falls back to the old message.
        agentIo.onSystem?.(
          describeUnavailableCommand(command, "agent") ??
            `Unknown command: ${command}. ${removedCommandHint(command) ?? "Type /help."}\n`,
        );
      }
      printPromptWithBusNotice();
      continue;
    }
    if (line.trim().length === 0) {
      printPromptWithBusNotice();
      continue;
    }
    // Here, not in `runOperatorLine`: a line held below is answered once, when it is typed.
    if (needsLostLeaseNotice({
      fromOperator: !looksLikeHcMessage(line),
      isShellCommand: false,
      canPersist: () => leaseWatch.keepsMessages(),
    })) {
      agentIo.onSystem?.(LOST_LEASE_INPUT_NOTICE);
    }
    // Flow 275 T8 (AC5): a `turns` lease holds this line instead of starting
    // a turn — `/bus` above is unaffected, it dispatched before this check.
    if (isHeld()) {
      heldQueue.push(line);
      agentIo.onSystem?.(heldNotice());
      printPromptWithBusNotice();
      continue;
    }
    await runOperatorLine(line);
    printPromptWithBusNotice();
  }
  } finally {
    await finalizeShell();
    if (sessionOpts?.finalizerBox?.current === finalizeForSignal) sessionOpts.finalizerBox.current = undefined;
  }
}

/** Persisted defaults + provider detection resolved once for a TUI launch. */
export interface TuiStartup {
  /** The initial provider/model, from flags or the persisted config. */
  initial?: { provider: string; model: string; baseUrl?: string };
  /** Detected providers — populated ONLY when there is nothing to reuse. */
  detected: DetectedProvider[];
  /** Env var names populated from the persisted `auth.json` (never the values). */
  appliedKeys: string[];
  /** Why the launch cannot go on; the shell prints it and stops. */
  refused?: string;
}

/**
 * What a launch with `--base-url` and no `--provider` may talk to: a model server answering at that address, and
 * nothing else. A provider keryx would pick itself must not have its key posted to an address the person only gave.
 */
function modelServerAt(detected: readonly DetectedProvider[], baseUrl: string): DetectedProvider[] {
  return detected.filter((d) => d.name === "ollama" && d.baseUrl === baseUrl);
}

function noModelServerMessage(baseUrl: string): string {
  return `keryx shell: no model server answers at ${baseUrl}, so nothing was sent there. To call a provider at this address, name it: --provider <name> --base-url <url>.`;
}

function sameAddress(a: string | undefined, b: string): boolean {
  return a !== undefined && a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
}

/**
 * The persisted-credential + last-selection bootstrap for a TUI launch.
 *
 * Until flow 112 this lived inside the agent-only TUI branch, so `keryx shell
 * --chat` never called `loadShellConfig()` / `applySavedApiKeys()` at all: a
 * provider key entered through `/connect` was written to `auth.json` and then
 * invisible to chat, which fell back to the offline no-op provider (AC12). It is
 * now shared by BOTH modes.
 *
 * `detect` and `configDir` are injected so the credential path is testable
 * against a temp config directory without touching the user's real one.
 */
export async function resolveTuiStartup(opts: {
  providerArg?: string | undefined;
  modelArg?: string | undefined;
  baseUrl?: string | undefined;
  detect: () => Promise<DetectedProvider[]>;
  configDir?: string | undefined;
}): Promise<TuiStartup> {
  // Saved keys populate the env (env always wins); the saved provider+model
  // become the default selection when no `--provider` flag is given.
  const savedCfg = loadShellConfig(opts.configDir);
  // Stored grants are refreshed by the shell command before it picks a surface
  // (`refreshSavedGrants`, K-013), so the readline surface gets it too.
  const appliedKeys = applySavedApiKeys(opts.configDir);
  const { providerArg, modelArg, baseUrl } = opts;
  const saved =
    typeof savedCfg.provider === "string" &&
    savedCfg.provider.length > 0 &&
    typeof savedCfg.model === "string" &&
    savedCfg.model.length > 0
      ? { provider: savedCfg.provider, model: savedCfg.model }
      : undefined;
  if (providerArg !== undefined && (modelArg !== undefined || baseUrl !== undefined)) {
    // A named provider with an address is the one called there, never the saved selection in its place.
    const model =
      modelArg ??
      (saved?.provider === providerArg ? saved.model : undefined) ??
      (await opts.detect()).find((d) => d.name === providerArg)?.models[0] ??
      "fake-echo";
    const endpoint = baseUrl ?? savedEndpointIn(savedCfg, providerArg);
    return {
      initial:
        endpoint === undefined ? { provider: providerArg, model } : { provider: providerArg, model, baseUrl: endpoint },
      detected: [],
      appliedKeys,
    };
  }
  if (saved !== undefined) {
    const savedEndpoint = savedCfg.baseUrls?.[saved.provider] ?? savedCfg.baseUrl;
    // `--base-url` takes the saved selection only when it already is at that address, or sends no key at all.
    if (baseUrl === undefined || saved.provider === "ollama" || sameAddress(savedEndpoint, baseUrl)) {
      const endpoint = baseUrl ?? savedEndpoint;
      return {
        initial: endpoint === undefined ? saved : { ...saved, baseUrl: endpoint },
        detected: [],
        appliedKeys,
      };
    }
  }
  const detected = await opts.detect();
  if (baseUrl === undefined) return { detected: withSavedBaseUrls(detected, savedCfg), appliedKeys };
  // The probed rows, not the saved endpoints: the server has to answer at the address the person gave.
  const server = modelServerAt(detected, baseUrl);
  return server.length === 0
    ? { detected: [], appliedKeys, refused: noModelServerMessage(baseUrl) }
    : { detected: server, appliedKeys };
}

/** Parsed flags for the interactive shell entrypoint. */
export interface ShellCliFlags {
  help?: boolean;
  providerArg?: string;
  modelArg?: string;
  baseUrl?: string;
  /** `true` = agent, `false` = chat, `undefined` = no explicit flag. */
  modeFlag?: boolean;
  /** Prefer OpenTUI when a TTY is available (default true). */
  wantTui: boolean;
  /** Continue the most recent session in this project. */
  continueLast?: boolean;
  /** Resume a session id / short id / title in this project. */
  resumeId?: string;
  /** `-r` without id → open resume picker (TUI) or latest unleased (non-TUI). */
  resumePick?: boolean;
  /** `--fork` (only with `-r <id>`): fork the session and lease the fork. */
  fork?: boolean;
  /** `--take-over` (only with `-r <id>`): reclaim a STALE holder's lease. */
  takeOver?: boolean;
  /**
   * `--permission-mode <ask|trust|auto>` or the `--ask`/`--trust`/`--auto`
   * shorthands. `undefined` means no flag was passed — `runAgentRepl` then
   * falls back to the project's stored default, then `DEFAULT_PERMISSION_MODE`.
   * Agent-mode only (chat mode has no tools to gate); silently ignored on the
   * `tui-chat`/readline-chat surfaces for that reason, not rejected — a
   * leftover flag from a shell alias should not fail the whole launch.
   */
  permissionModeFlag?: PermissionMode;
  /** `--review-system <inherit|review-auto>`: `review-auto` answers a review run's approval questions itself. */
  reviewSystemFlag?: ReviewSystem;
  /**
   * `--deny-tools <a,b>` — tool names this session must not have.
   *
   * There was no way to say "this session does not need the web". Both other
   * agent CLIs offer one (`claude --disallowedTools`,
   * `grok --disable-web-search`), and keryx already treats egress as a product
   * concern elsewhere — `keryx harness exec --allowed-domains`, `sandbox.json` —
   * so a session-level roster that could not be narrowed was the inconsistent
   * part.
   *
   * Distinct from `--permission-mode`, which governs whether a tool call is
   * APPROVED. A denied tool is not offered to the model at all, so it cannot be
   * attempted, reasoned about, or approved by mistake.
   *
   * An unknown name is refused rather than ignored: `--deny-tools web_serch`
   * must not leave the session with web search and a clear conscience.
   */
  denyTools?: readonly string[];
  /**
   * `--allow-tools <a,b>` — the only tools this session may have: every other one is withheld, connected MCP servers and
   * tools added in later versions included. `--deny-tools` still removes from what is left.
   */
  allowTools?: readonly string[];
  /** `--retry-limit <seconds>`: the longest one model request may spend waiting for retries. Default: until cancelled. */
  retryLimitSeconds?: number;
  /**
   * `--print <prompt>` / `-p`: run exactly one agent turn on this prompt and
   * exit, instead of reading turns from stdin.
   *
   * Agent mode only, and non-interactive by construction: it supplies the one
   * line the REPL would otherwise have read, so the turn goes through the same
   * loop a person drives rather than through a second implementation of it.
   */
  printPrompt?: string;
  /**
   * The one positional argument (`keryx shell "<task>"`): submitted as the
   * first turn of the interactive session (TUI) or the first line (readline).
   * Agent mode only; an alternative to `--print`, which runs headless and exits.
   */
  initialPrompt?: string;
  /**
   * `--events-file <path>`: append a machine-readable NDJSON transcript of the
   * session — turn boundaries, tool calls and results, and provider-reported
   * usage. Written beside the rendered output, never instead of it.
   */
  eventsFile?: string;
  /**
   * `--events-max-field <n>`: the per-field character cap in that transcript.
   *
   * Raised by callers that need whole tool outputs — a reader looking for a
   * particular path in a long result cannot tell a clipped output from one that
   * never contained it. Redaction still runs first at any limit.
   */
  eventsMaxField?: number;
  /**
   * `--debug`: record the session to `<keryx config dir>/debug/<run>/` —
   * terminal-input state and every call that can stop it (with stacks), keys
   * (names only, never typed text), dialogs, overlays, tool calls, agent state
   * — and start a detached watcher process that checks from outside whether the
   * shell is still reading its terminal, and re-arms input if it is not.
   */
  debug?: boolean;
  /**
   * `--name <name>` (flow 273 T6, decision D-06): the requested bus instance
   * name. Validated against `isAssignableBusName` at parse time — a reserved
   * name (`all`, `cli`, `system`) or one outside `^[a-z0-9][a-z0-9-]{0,31}$`
   * is refused here (`ShellFlagError`, exit 2) rather than reaching `joinBus`,
   * which would otherwise silently fall back to `agent-<n>`.
   */
  name?: string;
  /**
   * Flow 329: `keryx shell --guard` turns the turn guard ON for this session
   * only — the same session-only-override shape `--permission-mode` uses.
   * `undefined` means no flag was passed; the TUI then falls back to the
   * persisted `ShellConfig.turnGuard.enabled` (default off). TUI-only (the
   * modal `/guard` opens has no readline equivalent); harmless no-op on the
   * readline surface.
   */
  guard?: boolean;
}

/**
 * Readline fallback for `initialPrompt`: the prompt is the first line the REPL
 * reads, then stdin continues. Give this iterable to the REPL alone — the
 * provider/mode pickers and the held-session choice read the plain shared
 * iterator, so none of them can take the task as an answer. The prompt is
 * delivered once in total: a second iterator over the same iterable goes
 * straight to stdin. stdin is not read before the prompt has been handed out.
 */
export function withInitialLine(initial: string | undefined, rest: AsyncIterator<string>): AsyncIterable<string> {
  if (initial === undefined) return { [Symbol.asyncIterator]: () => rest };
  let sent = false;
  return {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        if (!sent) {
          sent = true;
          return { done: false, value: initial };
        }
        return rest.next();
      },
    }),
  };
}

/**
 * A refused combination of the session-lease flags (`--fork`, `--take-over`),
 * or of `--name` (flow 273 T6).
 * Carries exit code 2, the usage-error code, which `cli.ts` honours.
 */
export class ShellFlagError extends Error {
  readonly exitCode = 2;

  constructor(message: string) {
    super(`${message}. See keryx shell --help.`);
    this.name = "ShellFlagError";
  }
}

/**
 * Parse shell CLI flags. Defaults: TUI on, agent mode implied (modeFlag
 * undefined). `--no-tui` opts out of TUI; `--chat` selects chat mode.
 * Session flags (`-c`/`-r`) are per-project only.
 */
export function parseShellCliFlags(args: string[]): ShellCliFlags {
  // A lone `help` asks for help, as `keryx herdr help` does; it is not a one-word first turn.
  if (args.includes("--help") || args.includes("-h") || (args.length === 1 && args[0] === "help")) {
    return { help: true, wantTui: true };
  }
  const invalid = (message: string): never => {
    throw new Error(`${message}. See keryx shell --help. Example: keryx shell --provider ollama --model llama3.1:latest`);
  };
  const valueAfter = (index: number): string => {
    const value = args[index + 1];
    if (value === undefined || value.trim() === "" || value.startsWith("-")) {
      return invalid(`Missing value for ${args[index]}`);
    }
    return value;
  };
  let providerArg: string | undefined;
  let modelArg: string | undefined;
  let baseUrl: string | undefined;
  let modeFlag: boolean | undefined;
  let wantTui = true;
  let continueLast: boolean | undefined;
  let resumeId: string | undefined;
  let resumePick: boolean | undefined;
  let fork: boolean | undefined;
  let takeOver: boolean | undefined;
  let permissionModeFlag: PermissionMode | undefined;
  let reviewSystemFlag: ReviewSystem | undefined;
  let denyTools: string[] | undefined;
  let allowTools: string[] | undefined;
  let retryLimitSeconds: number | undefined;
  let printPromptArg: string | undefined;
  let eventsFile: string | undefined;
  let eventsMaxField: number | undefined;
  let debug: boolean | undefined;
  let name: string | undefined;
  let guard: boolean | undefined;
  let initialPrompt: string | undefined;
  let flagsEnded = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!flagsEnded && arg === "--") {
      flagsEnded = true;
    } else if (flagsEnded || (arg !== undefined && !arg.startsWith("-"))) {
      // Flow 481 T7: the one positional word is the first turn (`keryx shell "<task>"`).
      if (initialPrompt !== undefined) {
        invalid("keryx shell takes one initial prompt; quote it as a single argument");
      }
      if ((arg ?? "").trim() === "") invalid("The initial prompt is empty");
      initialPrompt = arg;
    } else if (arg === "--provider") {
      providerArg = valueAfter(i++);
    } else if (arg === "--model") {
      modelArg = valueAfter(i++);
    } else if (arg === "--base-url") {
      baseUrl = valueAfter(i++);
    } else if (arg === "--agent") {
      if (modeFlag === false) invalid("--agent and --chat cannot be combined");
      modeFlag = true;
    } else if (arg === "--chat") {
      if (modeFlag === true) invalid("--agent and --chat cannot be combined");
      modeFlag = false;
    } else if (arg === "--tui") {
      wantTui = true;
    } else if (arg === "--no-tui") {
      wantTui = false;
    } else if (arg === "-c" || arg === "--continue") {
      continueLast = true;
    } else if (arg === "-r" || arg === "--resume") {
      const next = args[i + 1];
      // The next bare word is the session id, prefix or title (findSession matches titles, which
      // may hold spaces). An initial prompt therefore goes before a bare -r, or after `--`.
      if (next !== undefined && !next.startsWith("-")) {
        resumeId = next;
        i += 1;
      } else {
        resumePick = true;
      }
    } else if (arg === "--fork") {
      fork = true;
    } else if (arg === "--take-over") {
      takeOver = true;
    } else if (arg === "--name") {
      // D-06: a reserved or malformed name is refused HERE (exit 2) rather
      // than reaching `joinBus`, which treats an unusable requested name as
      // simply absent and falls back to `agent-<n>` — a silent fallback would
      // be the wrong outcome for a flag the operator typed on purpose.
      const next = valueAfter(i++);
      if (!isAssignableBusName(next)) {
        throw new ShellFlagError(
          `--name "${next}" must match ^[a-z0-9][a-z0-9-]{0,31}$ and not be "all", "cli" or "system"`,
        );
      }
      name = next;
    } else if (arg === "--permission-mode") {
      const next = valueAfter(i++);
      if (!isPermissionMode(next)) invalid("--permission-mode must be ask, trust or auto");
      permissionModeFlag = next as PermissionMode;
    } else if (arg === "--ask" || arg === "--trust" || arg === "--auto") {
      permissionModeFlag = arg.slice(2) as PermissionMode;
    } else if (arg === "--review-system") {
      const parsed = parseReviewSystem(valueAfter(i++));
      if (parsed === undefined) invalid("--review-system must be inherit or review-auto");
      reviewSystemFlag = parsed;
    } else if (arg === "--deny-tools") {
      // Comma-separated, like every other value-taking flag here. Repeated use
      // ACCUMULATES rather than replacing, so `--deny-tools a --deny-tools b`
      // denies both — silently dropping the first would be the worse surprise
      // for a flag whose whole job is removing a capability.
      const names = valueAfter(i++)
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name.length > 0);
      if (names.length === 0) invalid("--deny-tools needs at least one tool name");
      denyTools = [...(denyTools ?? []), ...names];
    } else if (arg === "--allow-tools") {
      const names = valueAfter(i++).split(",").map((name) => name.trim()).filter((name) => name.length > 0);
      if (names.length === 0) invalid("--allow-tools needs at least one tool name");
      allowTools = [...(allowTools ?? []), ...names];
    } else if (arg === "--retry-limit") {
      const parsed = Number(valueAfter(i++));
      if (!Number.isInteger(parsed) || parsed < 0) invalid("--retry-limit must be a whole number of seconds");
      retryLimitSeconds = parsed;
    } else if (arg === "-p" || arg === "--print") {
      // `valueAfter` rejects a value starting with `-`, which a prompt legitimately
      // may. Read it directly and reject only an absent or blank one.
      const next = args[i + 1];
      if (next === undefined || next.trim() === "") invalid("Missing value for --print");
      printPromptArg = next;
      i += 1;
    } else if (arg === "--events-file") {
      eventsFile = valueAfter(i++);
    } else if (arg === "--debug") {
      debug = true;
    } else if (arg === "--guard") {
      guard = true;
    } else if (arg === "--events-max-field") {
      const raw = valueAfter(i++);
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1) invalid("--events-max-field must be a positive integer");
      eventsMaxField = parsed;
    } else {
      invalid("Unknown shell argument");
    }
  }
  if (continueLast && (resumeId !== undefined || resumePick)) {
    invalid("--continue and --resume cannot be combined");
  }
  // `--fork` / `--take-over` act on ONE named session (specification §6.1).
  // `-r --take-over` is a bare `-r` (the peek stops at a flag) plus the flag,
  // so it lands in the "needs an id" refusal too. Exit code 2: usage error.
  const leaseFlag = fork === true ? "--fork" : takeOver === true ? "--take-over" : undefined;
  if (leaseFlag !== undefined) {
    if (continueLast === true) {
      throw new ShellFlagError(`${leaseFlag} cannot be combined with --continue; use -r <id> ${leaseFlag}`);
    }
    if (fork === true && takeOver === true) {
      throw new ShellFlagError("--fork and --take-over cannot be combined; choose one");
    }
    if (resumeId === undefined) {
      throw new ShellFlagError(`${leaseFlag} needs an explicit session id; use -r <id> ${leaseFlag}`);
    }
  }
  if (printPromptArg !== undefined && modeFlag === false) {
    // Chat mode has no tools and no turn loop worth driving headlessly. Saying
    // so beats running something that looks like the agent and is not.
    invalid("--print is agent-mode only and cannot be combined with --chat");
  }
  if (initialPrompt !== undefined && printPromptArg !== undefined) {
    invalid("An initial prompt and --print are alternatives: use the prompt to start an interactive session, or --print for one headless turn");
  }
  if (initialPrompt !== undefined && modeFlag === false) {
    // The chat surfaces have no first-message hook; refusing beats dropping the task.
    invalid("An initial prompt is agent-mode only and cannot be combined with --chat");
  }
  return {
    ...(providerArg !== undefined ? { providerArg } : {}),
    ...(modelArg !== undefined ? { modelArg } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(modeFlag !== undefined ? { modeFlag } : {}),
    wantTui,
    ...(continueLast === true ? { continueLast: true } : {}),
    ...(resumeId !== undefined ? { resumeId } : {}),
    ...(resumePick === true ? { resumePick: true } : {}),
    ...(fork === true ? { fork: true } : {}),
    ...(takeOver === true ? { takeOver: true } : {}),
    ...(permissionModeFlag !== undefined ? { permissionModeFlag } : {}),
    ...(reviewSystemFlag !== undefined ? { reviewSystemFlag } : {}),
    ...(denyTools !== undefined ? { denyTools } : {}),
    ...(allowTools !== undefined ? { allowTools } : {}),
    ...(retryLimitSeconds !== undefined ? { retryLimitSeconds } : {}),
    ...(printPromptArg !== undefined ? { printPrompt: printPromptArg } : {}),
    ...(initialPrompt !== undefined ? { initialPrompt } : {}),
    ...(eventsFile !== undefined ? { eventsFile } : {}),
    ...(eventsMaxField !== undefined ? { eventsMaxField } : {}),
    ...(debug === true ? { debug: true } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(guard === true ? { guard: true } : {}),
  };
}

/** Which surface `shellCommand` should run for a given set of flags. */
export type ShellSurface =
  /** The OpenTUI agent shell (`launchTuiAgentShell`). */
  | "tui-agent"
  /** The OpenTUI chat shell (`launchTuiChatShell`) — flow 112. */
  | "tui-chat"
  /** The classic readline shell (also the fallback when a TUI launch declines). */
  | "readline";

/**
 * Pure: pick the surface from the parsed flags and whether stdout is a TTY.
 *
 * Extracted from the launch guard because the guard's own shape is the AC12
 * change: it used to read `flags.wantTui && isTty && modeFlag !== false`, so
 * `--chat` never reached the TUI at all. `parseShellCliFlags` was never the
 * thing that excluded chat — it always returned `wantTui: true` for `--chat` —
 * so asserting on its output cannot tell the old behaviour from the new one.
 * This function can.
 */
export function chooseShellSurface(
  flags: Pick<ShellCliFlags, "wantTui" | "modeFlag" | "printPrompt">,
  isTty: boolean,
): ShellSurface {
  // `--print` is one turn on a supplied prompt with no terminal to own. It goes
  // to the readline surface even on a TTY, and even with `--tui`, because the
  // TUI has no way to be handed a line and exit.
  if (flags.printPrompt !== undefined) {
    return "readline";
  }
  if (!flags.wantTui || !isTty) {
    return "readline";
  }
  return flags.modeFlag === false ? "tui-chat" : "tui-agent";
}

/**
 * Thin TTY wrapper (NOT unit-tested end-to-end): parses flags, wires IO, and
 * runs the deterministic core.
 *
 * Defaults: **TUI + agent** when stdout is a TTY. Escape hatches:
 * - `--no-tui` → classic readline shell
 * - `--chat` → chat mode (no tools) — in the TUI too since flow 112
 * - `--tui` is accepted for compatibility (TUI is already the default)
 *
 * When `--provider` is ABSENT, providers are detected and the user picks one
 * (in-TUI picker, or readline picker on fallback). When `--provider X` is
 * given, the picker is skipped: the model is `--model Y` if given, otherwise
 * that provider's first detected model.
 */
export interface ShellCommandRuntime {
  issuePreparation?: { sessionId: string; launchId: string };
  checkVersion?: () => Promise<VersionCheckResult>;
  cacheDir?: string;
  isTty?: boolean;
  launchAgent?: typeof launchTuiAgentShell;
  launchChat?: typeof launchTuiChatShell;
  /** Session sync sender of this process; a test passes its own so no outbox outside the test is drained. */
  startSessionSync?: typeof startSessionSyncSender;
}

/** Stands in for the sender in a run no person drives: nothing is recorded, nothing is sent, no exit waits on it. */
const NO_SESSION_SYNC: SessionSyncSender = { flush: async () => {}, stop: () => {} };


/** What {@link makeSignalShutdown} tears down; each part injectable for tests. */
export interface SignalShutdownParts {
  readonly busBox: { current: BusClient | undefined };
  readonly leaseBox: { current: SessionLeaseHandle | undefined };
  readonly jobRegistryBox: { current: Pick<JobRegistry, "sweepAll"> | undefined };
  readonly closeMcp: () => Promise<void> | undefined;
  readonly closeReadline: () => void;
  readonly abortTurn?: () => void;
  /** Flow 487: runs once, first, before the turn is aborted, so a stuck call can still be described. Must not throw. */
  readonly beforeAbort?: () => void;
  readonly releaseLease: (lease: SessionLeaseHandle | undefined) => void;
  readonly exit: (code: number) => void;
  readonly preserve?: () => Promise<void>;
  /**
   * The bounded flush of session sync. It runs after `preserve` (the finalizer emits `session-finalized`) and after
   * the bus presence and the lease are released, beside the job sweep and the MCP close, so a slow Hub delays none of them.
   */
  readonly flushSessionSync?: () => Promise<void>;
  readonly cleanupTimeoutMs?: number;
  /** Shared by every handler of one process so SIGINT/SIGTERM/SIGHUP do not each start a shutdown. */
  readonly guard?: { startedAt: number | undefined };
  /** A signal arriving this long after the first one forces the exit instead of being ignored. */
  readonly forceGraceMs?: number;
}

/**
 * The readline SIGINT/SIGTERM handler: exit, but CLOSE FIRST.
 *
 * Synchronously, first: the bus presence and the lease must both be gone even
 * if the closes below hang until the grace timeout (specification §5.4, §6,
 * AC7). Bus first, so a peer never sees presence outlive the lease it names.
 * Then every tracked background job is swept (process-group SIGTERM→SIGKILL,
 * flow 352) — the same call EOF and `/exit` make — before the MCP runtime
 * closes and the process exits.
 */
export function makeSignalShutdown(parts: SignalShutdownParts, code: number): () => void {
  const state = parts.guard ?? { startedAt: undefined as number | undefined };
  const release = (): void => {
    parts.busBox.current?.leave();
    parts.busBox.current = undefined;
    parts.releaseLease(parts.leaseBox.current);
    parts.leaseBox.current = undefined;
  };
  return (): void => {
    if (state.startedAt !== undefined) {
      if (Date.now() - state.startedAt >= (parts.forceGraceMs ?? 1000)) {
        release();
        parts.exit(code);
      }
      return;
    }
    state.startedAt = Date.now();
    try { parts.beforeAbort?.(); } catch { /* diagnostics never delay the shutdown */ }
    parts.abortTurn?.();
    if (parts.preserve === undefined) release();
    void (async (): Promise<void> => {
      let failed = false;
      if (parts.preserve !== undefined) {
        try { await parts.preserve(); } catch { failed = true; }
        release();
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.allSettled([
            Promise.resolve().then(() => parts.jobRegistryBox.current?.sweepAll()),
            Promise.resolve().then(() => parts.closeMcp()),
            Promise.resolve().then(() => parts.flushSessionSync?.()),
          ]),
          new Promise<void>((resolve) => { timer = setTimeout(resolve, parts.cleanupTimeoutMs ?? 10_000); }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      parts.closeReadline();
      parts.exit(failed && code === 0 ? 1 : code);
    })();
  };
}

export async function shellCommand(args: string[], runtime: ShellCommandRuntime = {}): Promise<void> {
  // Internal: the detached watcher `--debug` starts. Not a user-facing flag.
  if (args[0] === "--debug-watcher") {
    const { runDebugWatcher } = await import("../tui/debug-watcher");
    await runDebugWatcher(args.slice(1));
    return;
  }
  const flags = parseShellCliFlags(args);
  // Flow 481 T7: the positional prompt is handed out once. The TUI takes it when it submits the
  // first turn; a TUI that then fails falls back to readline with nothing left to re-run.
  let pendingInitialPrompt = flags.initialPrompt;
  const takeInitialPrompt = (): string | undefined => {
    const prompt = pendingInitialPrompt;
    pendingInitialPrompt = undefined;
    return prompt;
  };
  const admitInitialPrompt = (prompt: string): boolean => !runtime.issuePreparation
    || acceptShellIssuePreparation(process.cwd(), runtime.issuePreparation, prompt);
  if (flags.reviewSystemFlag !== undefined) setReviewSystem(flags.reviewSystemFlag);
  if (flags.help) {
    console.log(`Usage: keryx shell [options] [prompt]

  prompt                        Submit this as the first turn of the session (quote it; use -- before one starting with -;
                                a bare -r takes the next word as the session, so put the prompt first or after --)

  --help, -h                    Show this help without starting a session
  --provider <name>             Use this provider (otherwise choose interactively)
  --model <name>                Use this model
  --base-url <url>              Override the provider endpoint. Without --provider only a model server
                                answering there is used; no other provider's key is sent to it
  --agent | --chat              Choose agent (default) or chat mode
  --tui | --no-tui              Prefer TUI (default) or readline; last flag wins
  --continue, -c                Continue the most recent session no other shell has open
  --resume, -r [id-or-title]     Resume a session, or open the session picker
  --fork                        With -r <id>: continue in a fork of that session
  --take-over                   With -r <id>: take the session from a stale holder
  --name <name>                 Join the agent bus under this name (lowercase, digits, -; not all/cli/system)
  --permission-mode <mode>      Agent permissions: ask, trust or auto
  --deny-tools <a,b>            Withhold these tools from the session entirely
  --allow-tools <a,b>           Give the session these tools only; every other one is withheld
  --retry-limit <seconds>       With --no-tui: the longest one model request waits for retries before the turn
                                ends with its error (default: it keeps trying until you cancel)
  --ask | --trust | --auto       Permission shortcuts; last flag wins
  --review-system <mode>        inherit (default: approvals follow the permission mode) or review-auto
                                (the review's own approval questions are answered automatically;
                                destructive, credential, publish and hook-tightened calls still ask)
  --print, -p <prompt>          Run one agent turn on this prompt and exit: 0 when the model answered, 1 when
                                it did not (a provider error, a stopped turn, an empty reply)
  --events-file <path>          Append an NDJSON transcript (turns, tools, usage)
  --events-max-field <n>        Per-field character cap in that transcript (default 4000)
  --debug                       Log the session (input, keys, dialogs, tools) and start a watcher
                                that re-arms terminal input if it stops; see debug/latest.txt
  --guard                       Turn on the turn guard for this session (TUI only; default off — /guard on|off persists it)

Session continuation and resume are mutually exclusive. Permission flags
are ignored in chat mode. Without a TTY, resume without an ID uses the latest
session no other shell has open. A session open in another shell is refused;
--fork and --take-over (stale holders only) need an explicit -r <id> and
cannot be combined with each other or with --continue.

A shell that stops reacting to keys can be recovered from another terminal
with: kill -USR2 <keryx pid>

Example: keryx shell --provider ollama --model llama3.1:latest`);
    return;
  }
  if (flags.debug === true) {
    const { startDebugRun, debugEvent } = await import("../tui/debug-log");
    const { spawnDebugWatcher } = await import("../tui/debug-watcher");
    const run = startDebugRun(runtime.cacheDir !== undefined ? { configDir: runtime.cacheDir } : {});
    const watcherPid = spawnDebugWatcher(run);
    debugEvent("session.start", {
      version: packageJson.version,
      argv: args,
      bun: typeof Bun !== "undefined" ? Bun.version : undefined,
      platform: process.platform,
      execPath: process.execPath,
      cwd: process.cwd(),
      stdinTTY: process.stdin.isTTY === true,
      stdoutTTY: process.stdout.isTTY === true,
      env: Object.fromEntries(
        ["TERM", "TERM_PROGRAM", "COLORTERM", "TMUX", "HERDR_ENV", "HERDR_PANE_ID", "HC_TERMINAL_ID", "SSH_TTY", "LANG"].map((k) => [k, process.env[k]]),
      ),
      watcherPid,
      dir: run.dir,
    });
    process.on("exit", (code) => {
      debugEvent("session.exit", { code });
      process.stderr.write(`keryx debug log: ${run.dir}\n`);
    });
  }
  // Start exactly once, before provider detection, renderer creation, or
  // readline. Nothing below awaits this promise during startup.
  const versionCheck = (runtime.checkVersion ?? (() => checkVersion({
    currentVersion: packageJson.version,
    ...(runtime.cacheDir !== undefined ? { cacheDir: runtime.cacheDir } : {}),
  })))();
  const providerArg = flags.providerArg;
  const modelArg = flags.modelArg;
  let baseUrl = flags.baseUrl;
  // Mode precedence: an explicit `--agent`/`--chat` flag wins; otherwise the
  // interactive picker asks (agent-default), and the non-interactive path
  // defaults to agent. `undefined` = "no explicit flag given".
  let modeFlag = flags.modeFlag;
  // `--fork` / `--take-over` (flow 271): passed to every surface's session opts.
  const leaseFlagOpts: { fork?: boolean; takeOver?: boolean } = {
    ...(flags.fork === true ? { fork: true } : {}),
    ...(flags.takeOver === true ? { takeOver: true } : {}),
  };

  // OpenTUI path (default when TTY): OpenTUI owns the terminal from the START —
  // NO readline is created here, so it cannot consume the terminal's responses
  // to OpenTUI's capability queries (the flows 065/066 corruption).
  // Provider/model come from flags, the persisted config, or an in-TUI picker.
  // On no-TTY / absent optional dep / init failure / `--no-tui` it falls through
  // to the readline shell below.
  //
  // BOTH modes since flow 112 (AC12): the guard no longer excludes `--chat`, it
  // dispatches on the mode — agent → `launchTuiAgentShell`, chat → the chat
  // driver, which renders `ShellIO` through the same chrome and is driven by the
  // very `runShell` the readline fallback runs.
  // Before any surface builds a provider from a stored grant (K-013). This ran
  // only inside the TUI's start-up, so the readline surface — `--no-tui`,
  // `--print`, every scripted run — sent an access token hours past its expiry.
  //
  // Bounded, because it runs before anything else and a network that drops
  // packets silently would otherwise hang a scripted run for good. Only the
  // provider the flags name, when they name one — the TUI picker may choose any.
  //
  // flow 268 T16 (AC11): the `/reasoning <level>` shell command's session
  // override — shared between the TUI (`makeAgentDeps` below, and the
  // `setReasoningOverride` threaded through `opts` to `tui-shell.ts`) and the
  // readline agent REPL (`agentDepsBase` below), since both branches are
  // sequential code in THIS function, not two separate closures. Outranks
  // `KERYX_REASONING_EFFORT` and the persisted global setting (see
  // `hostReasoningEffortSource`'s precedence doc) for as long as THIS process
  // runs; a fresh process instead reads the persisted
  // `ShellConfig.reasoningEffort` the command also writes, so the choice
  // survives a restart even though this in-memory override does not.
  let reasoningSessionOverride: string | undefined;
  // Flow 303 (AC14): both this grant refresh and `resolveTuiStartup` further
  // down run BEFORE OpenTUI's renderer exists — no splash, no chrome, nothing
  // mounted yet, on a plain terminal. Reordering this well-tested startup
  // sequence to run credential refresh and provider detection only AFTER the
  // renderer starts would be a much larger, riskier change than the gap it
  // closes is worth; a single plain-terminal line instead guarantees the
  // terminal is never silently inert from the very first moment.
  //
  // Gated on the SURFACE (PR #669 review, HIGH 2 fix) — NOT raw `isTty` as
  // before, which printed even under `--print` on a real TTY.
  // `chooseShellSurface` sends `--print` to "readline" unconditionally, so
  // gating on it excludes that case by construction, along with every other
  // readline path (`--no-tui`, no TTY, CI). Called here a second time,
  // deliberately, rather than hoisting the OFFICIAL `const surface =`
  // assignment below earlier: it is pure and cheap, and hoisting it would
  // reorder it ahead of the grant refresh, breaking
  // `shell-grant-refresh.test.ts`'s "refresh before surface" pin (K-013 —
  // the refresh must run before ANY surface-specific branch is reachable in
  // the source, so a future edit cannot accidentally nest it inside one).
  // One `write` call, the trailing `\n` included in the same string, so a
  // later failure can never leave a partial line for something else to print
  // onto.
  if (chooseShellSurface(flags, runtime.isTty ?? process.stdout.isTTY === true) !== "readline") {
    process.stderr.write("keryx: starting…\n");
  }
  {
    const { refreshSavedGrants } = await import("../lib/oauth/login");
    const oauthFetch = (input: string, init?: RequestInit) => globalThis.fetch(input, init);
    const http = { fetch: oauthFetch, signal: AbortSignal.timeout(GRANT_REFRESH_TIMEOUT_MS) };
    const warnings = await refreshSavedGrants(http, runtime.cacheDir, providerArg === undefined ? undefined : [providerArg]);
    for (const warning of warnings) process.stderr.write(`keryx: ${warning}\n`);
    const { subagentMaxPausedWarning } = await import("../harness/tool/builtin/reviewer-activity");
    const capWarning = subagentMaxPausedWarning();
    if (capWarning !== undefined) process.stderr.write(`keryx: ${capWarning}\n`);
  }
  const surface = chooseShellSurface(flags, runtime.isTty ?? process.stdout.isTTY === true);
  // Session sync (hub-session-sync 5.2): one sender per process, and only in a run a person drives. The full-screen
  // shell is one; the readline shell is one when its input is a terminal and it was given no one-shot prompt. A
  // `--print` or piped run records nothing, so it starts no sender: it uploads nothing and its exit never waits on
  // the network. The sender is told the checkout it works in, and reports every upload outcome and every change of
  // a session's outbox record to the status feed the shells and their notices read.
  const readlineIsInteractive = isInteractiveReplRun({ stdinIsTty: process.stdin.isTTY, oneShotPrompt: flags.printPrompt });
  const noteSessionSync = sessionSyncOutcomeObserver();
  let sessionSync: SessionSyncSender = surface !== "readline" || readlineIsInteractive
    ? (runtime.startSessionSync ?? startSessionSyncSender)({
        // The root a session records (the nearest `.git`), which is the one the outbox entries name.
        projectPaths: [resolveSessionProjectRoot(process.cwd())],
        onOutcome: noteSessionSync,
        onRecorded: noteSessionSync,
      })
    : NO_SESSION_SYNC;
  // Every exit of this run, a signal included, flushes the sender it holds at that moment.
  const flushSessionSyncAtExit = sessionSyncExitFlush(() => sessionSync);
  // R700-01 fix (flow 319): shared across the TUI attempt AND the readline
  // fallback below — built at most once per process (`getShellHooks` caches
  // it) and its notices consumed at most once (`takeNotices()`, from
  // `agent-hooks.ts`). Before this fix each branch called
  // `buildShellHookRuntime` separately: a TUI session that starts, prints
  // its "gate stays on"/"not trusted" notices, then hits an unrelated
  // exception deep in the session and falls through to the readline shell
  // (the broad `catch { return false; }` in `tui-shell.ts`'s
  // `launchTuiAgentShell`) rebuilt the SAME hook config and printed the
  // SAME notices a second time — the operator saw every line twice for no
  // reason tied to the hooks themselves. One shared, lazily-built context
  // with a consume-once notices getter fixes both the redundant rebuild and
  // the redundant print, without changing what a single surface prints.
  const shellHookSessionId = randomUUID();
  // Persist immediately, including review startup; stall dumps remain available via /diag.
  // The periodic snapshot timer is unref'd and never keeps the process alive.
  callDiagnostics.start({ sessionId: shellHookSessionId, continuous: true, ...(runtime.cacheDir === undefined ? {} : { configDir: runtime.cacheDir }) });
  if (callDiagnostics.journalError() === undefined) {
    process.stderr.write(`keryx: continuous diagnostics -> ${callDiagnostics.journalPath()}\n`);
  }
  callDiagnostics.probe("dock", () => composerDockDiagnostics());
  callDiagnostics.probe("env", () => ({
    version: packageJson.version,
    spawnCallWatchdogMs: process.env.KERYX_SPAWN_CALL_WATCHDOG_MS ?? null,
    phaseTrace: process.env.KERYX_PHASE_TRACE !== undefined,
  }));
  let shellHooks: ShellHookContext | undefined;
  const getShellHooks = (): ShellHookContext | undefined => {
    if (shellHooks === undefined) {
      shellHooks = buildShellHookRuntime({
        projectRoot: resolveProjectRoot(process.cwd()),
        sessionId: shellHookSessionId,
        runId: randomUUID(),
        interactive: true,
        profileId: "monitored-trusted-local",
        ...(runtime.cacheDir === undefined ? {} : { configDir: runtime.cacheDir }),
      });
    }
    return shellHooks;
  };
  if (surface !== "readline") {
    const cwd = process.cwd();
    const tuiProviderFactory = realMakeProvider(() => {});
    // Search credentials stay inside the controller/transport boundary. The
    // model only sees the read-only `web_search` tool and its redacted result.
    const searchProviderController = createDefaultSearchProviderController();
    // Flow 173 (AC7): ONE session-scoped JobRegistry, created here — OUTSIDE
    // `makeAgentDeps` — and closed over by every call. `makeAgentDeps` is
    // invoked multiple times per TUI session (initial launch, `/model`/
    // `/connect` rebuild, a read-only side-worker rebuild); without this, each
    // rebuild would fall through to `buildInteractiveAgentTools`'s own
    // internal `jobRegistry ?? createJobRegistry(...)` fallback and mint a
    // fresh, unreachable registry, orphaning any job started before a switch.
    // `onEvent: emitBackgroundJob` feeds the TUI's Background Jobs sidebar/
    // inspector live (flow 173, AC8) via `job-bridge.ts`'s module-level
    // listener; a safe no-op whenever no TUI is mounted to register one.
    // The catalogue this session's dispatcher routes from, handed to each command the session starts so a plan made
    // there (`keryx review tier`) reads the same list. Set by `makeAgentDeps`, which rebuilds on a model switch.
    const dispatchCatalogue: { read?: () => readonly CatalogueRow[] } = {};
    process.once("exit", () => removeCallerCatalogue());
    // Routing moves a child to another model only on rows observed within the availability window. The rows startup
    // detected age out of it, and a launch on a saved selection detects nothing, so the dispatcher reads the shared
    // provider catalogue and reloads it before a dispatch, as `keryx acp` does (`session-catalogue.ts`).
    const routingCatalogue = createSessionRoutingCatalogue((force) => loadRoutingProviders(force, { baseUrl }));
    const sessionCatalogueEnv = (): Record<string, string> => {
      // A command plans from the rows handed to it and cannot wait for a load, so one is started for the commands
      // after it. Only where routing can name another model: a session that routes nowhere makes no provider calls.
      if (routingMaySwitchModel(cwd)) void routingCatalogue.refresh();
      return callerCatalogueEnv(() => dispatchCatalogue.read?.());
    };
    const jobRegistry = createJobRegistry({ cwd, onEvent: emitBackgroundJob, childEnv: sessionCatalogueEnv });
    // Flow 347 T17: ONE control-nudge nonce per session, outside
    // `makeAgentDeps` for the same reason as the registry above — a `/model`
    // rebuild must not change the marker nudges already in history carry.
    const controlNonce = generateControlNonce();
    let reviewAgentsHost: ReturnType<typeof createReviewAgentHost> | undefined;
    let reviewAgentsSessionOpen = true;
    try { reviewAgentsHost = createReviewAgentHost({ projectRoot: cwd, configDir: keryxConfigDir(runtime.cacheDir) }); }
    catch { /* Plain/incomplete projects do not advertise Review agents tools. */ }
    // Session-scoped, and LAZY.
    //
    // Session-scoped for the reason spelled out above for the registry:
    // `makeAgentDeps` runs again on every `/model` or `/connect` rebuild, and
    // a runtime built inside it would spawn a second set of server processes
    // and orphan the first. So it is created at most once and captured.
    //
    // Lazy because `keryx shell --chat` never calls `makeAgentDeps` at all —
    // it has no tool list. Creating eagerly here spawned every configured
    // server for a surface that cannot use one, held them for the session,
    // and closed them at exit having consulted none.
    let mcpRuntime: McpRuntime | undefined;
    const getMcpRuntime = (): McpRuntime => {
      mcpRuntime ??= createMcpRuntime({
        cwd,
        // The PROJECT root, not `cwd`. `projectConfigFiles` walks cwd → the
        // root it is given, so passing `cwd` collapsed the walk to a single
        // directory: a server configured at the repo root was invisible to a
        // shell started in `packages/web`, while `keryx mcp list` — which
        // does resolve the root — listed it. Two surfaces, two answers.
        gitRoot: resolveProjectRoot(cwd),
        ...(runtime.cacheDir === undefined ? {} : { configDir: runtime.cacheDir }),
      });
      return mcpRuntime;
    };
    // Flow 306 (W6 T9): session-scoped, built ONCE like `mcpRuntime` above —
    // `makeAgentDeps` reruns on every `/model`/`/connect` rebuild, and a fresh
    // `HookRuntime` per rebuild would re-read both config files and reset
    // `HookRuntime.inheritedHookIds()`'s dedup state for no reason.
    // `getShellHooks`/`shellHooks` themselves are declared ABOVE, shared with
    // the readline fallback below (R700-01 fix, flow 319) — see the comment
    // there for why.
    const makeAgentDeps = async (
      sel: { provider: string; model: string; baseUrl?: string },
      getSlateSession: () => SlateSessionRef | undefined,
      // Flow 274 (agent bus P3, T6/T7 contract): `tui-shell.ts`'s own live
      // getter over ITS `liveBus` — see that file's widened `opts.makeAgentDeps`
      // doc comment. Optional so every existing caller (tests) that predates
      // the bus is unaffected.
      bus?: { client: () => BusClient | undefined },
      options?: { deferCallerExport: true },
    ): Promise<AgentDeps> => {
      const trace = startShellStartupTrace("shell.make-agent-deps");
      try {
        // Finding 1 fix (fix round, code review of PR #306): this parameter
        // used to be `getSessionDir: () => string | undefined`, matching only
        // what `buildInteractiveAgentTools` needs — but `createSpawnSubagentTool`
        // below never received ANY slate ref at all, so SLATE-6's child-slate
        // fold mechanism silently never fired for a real `keryx shell` TUI
        // session (there was no `slateSession`/`getSlateSession` field passed
        // to it whatsoever). Widened to match `tui-shell.ts`'s own widened
        // `opts.makeAgentDeps` contract (see that file's doc comment); the
        // `.dir`-only shape `buildInteractiveAgentTools` still wants is derived
        // locally right below, not threaded in from the caller.
        const getSessionDir = (): string | undefined => getSlateSession()?.dir;
        // Rebuilt on launch and on every `/model` switch, so this is the live session.
        // A Hub model selection commits only if its original session still owns the idle shell.
        if (options?.deferCallerExport !== true) exportCallerSession(sel.provider, sel.model);
        const agentProvider = tuiProviderFactory(sel.provider, sel.model, sel.baseUrl);
        const getReviewAgentIo = (bus as ({ reviewAgentsIo?: () => AgentIO | undefined }) | undefined)?.reviewAgentsIo;
        const reviewAgentsTools = reviewAgentsHost === undefined || getReviewAgentIo === undefined ? [] : reviewAgentsHost.tools({
          provider: agentProvider, providerId: sel.provider, modelId: sel.model, io: getReviewAgentIo,
          authorizeReviewAgentAction: ({ signal }) => reviewAgentsSessionOpen && signal?.aborted !== true && bus?.client()?.leaseView().held() !== true,
        });
        // flow 268: resolved fresh on every `makeAgentDeps` call (launch,
        // `/model`, `/connect`) — same lifecycle as `agentProvider` above. `{}`
        // for a native adapter with no OpenAI-compatible registry entry.
        const resolvedModelParams = resolveProviderModelParamsByName(
          sel.provider,
          loadShellConfig(runtime.cacheDir),
          runtime.cacheDir,
        );
        trace.mark("provider-config");
        let orient: string;
        try {
          orient = await buildOrientation(cwd);
        } catch {
          orient = "";
        }
        const linkedProjects = await loadLinkedProjectsPromptBlock(cwd);
        trace.mark("orientation");
        const metaprojectPort = createMetaprojectAdapter(cwd);
        trace.mark("metaproject-adapter");
        // MAE multi-agent: parent can spawn bounded subagents (ledger + fleet events).
        let resetSubagentBudget: (() => void) | undefined;
        // The wiring itself (parent model, provider factory, routing hints, hooks, slate) is
        // `buildSessionSpawnDeps`, shared with `keryx acp --profile shell`; what follows is what is
        // the TUI's own: the module-global fleet bridge, the detected providers, the external runtime.
        // The allowlist AND the candidate set for routing: the shared catalogue, reloaded before a dispatch that may
        // switch models; until its first load, `tuiDetected` with its models carried through (see
        // `withSessionProvider`). The live Codex list is merged into either.
        const dispatchRouting = routingCatalogueSpawnDeps(
          routingCatalogue,
          () => sel.provider,
          () => withSessionProvider(sel.provider, tuiDetected),
          (rows) => mergeLiveCodexModels(rows, startLiveCodexModels().models(), startLiveCodexModels().observedAt?.()),
        );
        dispatchCatalogue.read = () => dispatchRouting.getDetectedProviders();
        const spawnTool = createSpawnSubagentTool(
          buildSessionSpawnDeps({
            cwd,
            onFleetEvent: emitSubagentFleet,
            onChildCall: (call) => recordSpend({ ...call, sessionId: spendSessionId(getSlateSession()), projectRoot: cwd, surface: "child", parentSurface: "shell" }),
            // Flow 306 (W6 T13): the TUI session's own hook runtime, so `SubagentStart`/`SubagentStop`
            // fire and a native child's tool calls run under `hooks.forChild(...)`. `getShellHooks()` is
            // the same lazily-built-once runtime `deps.hooks` below is populated from.
            ...((): { hooks: HookRuntime } | Record<string, never> => {
              const h = getShellHooks();
              return h !== undefined ? { hooks: h.runtime } : {};
            })(),
            onLedgerReady: (controls) => {
              resetSubagentBudget = controls.resetBudget;
            },
            getParentModel: () => ({
              providerId: sel.provider,
              modelId: sel.model,
              ...(sel.baseUrl !== undefined ? { baseUrl: sel.baseUrl } : {}),
            }),
            providerFactory: tuiProviderFactory,
            ...dispatchRouting,
            // Finding 1 fix: the LIVE getter, read at fold time, so a dispatched subagent's Seeds and
            // Anchors fold into this TUI session's slate once it opens.
            getSlateSession,
            // External agent runtime (flow 176). Lazy: the gate reads config and the project manifest,
            // and this tool is built synchronously. Off by default, so the common path resolves to a
            // `Denied` with a named reason and nothing is ever spawned. The seams flow 176 T18 added go
            // through `tui/external-bridge.ts` for the same reason `emitBackgroundJob` does: this factory
            // is built before any renderer exists. `approve` is NOT optional-in-practice:
            // `externalAgents.spawnDecision` defaults to "ask" and `createRunExternal` fails closed with
            // no approver; `approveExternalSpawn` still refuses, with a named reason, whenever no
            // interactive host has registered itself.
            runExternal: createLazyRunExternal({
              cwd,
              observer: externalRunBridgeObserver,
              approve: approveExternalSpawn,
              // The shell renders the live transcript and offers a per-addressee message queue, so a
              // steerable run pays for its open stdin pipe.
              steerable: true,
              onRunSpend: (run) => recordSpend({ ...externalRunCall(run), sessionId: spendSessionId(getSlateSession()), projectRoot: cwd, surface: "child", parentSurface: "shell" }),
            }),
          }),
        );
        // A rebuild owns its probe, so late responses cannot change another model.
        // Do not wait for a network request behind the TUI startup indicator.
        trace.mark("spawn-tool-and-hooks");
        const limits = startSessionLimits({
          provider: sel.provider,
          model: sel.model,
          ...(sel.baseUrl !== undefined ? { baseUrl: sel.baseUrl } : {}),
          ...(runtime.cacheDir !== undefined ? { configDir: runtime.cacheDir } : {}),
        });
        trace.mark("session-limits");
        const deps = {
          provider: agentProvider,
          providerId: sel.provider,
          modelId: sel.model,
          controlNonce,
          tools: buildInteractiveAgentTools({
            cwd,
            metaprojectPort,
            searchController: searchProviderController,
            spawnTool,
            getSessionDir,
            jobRegistry,
            mcp: getMcpRuntime(),
            ...(flags.denyTools !== undefined ? { denyTools: flags.denyTools } : {}),
            ...(flags.allowTools !== undefined ? { allowTools: flags.allowTools } : {}),
            // Flow 274 (agent bus P3, T6/T7 contract); review r1 F2 (AC9): the
            // wrapper is passed whenever the caller (`tui-shell.ts`) even
            // attempts to join a bus — side workers pass `undefined` instead
            // (review r1 F9) — but `buildInteractiveAgentTools` itself now
            // gates actual INCLUSION on `bus.client() !== undefined` at build
            // time, so `bus_list`/`bus_send` are absent from the very first
            // call (before any join has settled) and only appear once
            // `tui-shell.ts`'s join-success rebuild calls this again with
            // `busClientRef.client()` finally resolving.
            ...(bus !== undefined ? { bus } : {}),
            // Flow 295 (AC7): the TUI's approver renders schedule_create's card.
            schedules: { projectRoot: cwd, defaults: () => ({ provider: sel.provider, model: sel.model }) },
            // Flow 456 (AC1): operator decisions as yes/no cards instead of a terminal.
            operatorConfirm: {
              projectRoot: cwd,
              // Flow 464: the second check of a remote answer, read fresh so a config edit applies without a restart.
              allowedUserIds: () => remoteAllowedUserIds(),
            },
            ...(reviewAgentsTools.length === 0 ? {} : { reviewAgents: { tools: reviewAgentsTools } }),
          }),
          // The EXISTING runtime, never a new one. `/mcp` is a read-only
          // view; opening it must not be the thing that spawns every
          // configured server, which calling `getMcpRuntime()` here would
          // do for `--chat` sessions that never build a tool list.
          mcpRuntime: () => mcpRuntime,
          // No `maxRounds` here on purpose: the turn resolves its own limit from
          // the live permission mode (40 in ask, 200 in trust and auto), and an
          // explicit value would pin it for the whole session.
          // Precedence: KERYX_MAX_OUTPUT_TOKENS env > this session's
          // per-provider override (`resolvedModelParams.maxOutputTokens`,
          // resolved above via `resolveProviderModelParamsByName` — an
          // operator-saved `ShellConfig.modelParams[provider]` override, else
          // the provider's own `CustomCompatProvider.maxOutputTokens`; absent
          // for a built-in with no override) > the operator's persisted global
          // setting > DEFAULT_MAX_OUTPUT_TOKENS. Routed through
          // `resolvedModelParams` (rather than a second, independent
          // `providerByName(...).maxOutputTokens` lookup) so there is exactly
          // one computation of the provider's effective override — see
          // `resolveAgentMaxOutputTokens`'s doc comment.
          maxOutputTokens: resolveAgentMaxOutputTokens({
            providerMaxOutputTokens: resolvedModelParams.maxOutputTokens,
            globalMaxOutputTokens: loadShellConfig(runtime.cacheDir).maxOutputTokens,
          }),
          // Precedence: this session's `/reasoning` override (set below, via
          // `setReasoningOverride`) > KERYX_REASONING_EFFORT env > the
          // operator's persisted global setting > "off". See
          // `hostReasoningEffortSource`'s doc comment.
          ...resolveReasoningEffortFields({
            sessionOverride: reasoningSessionOverride,
            globalEffort: loadShellConfig(runtime.cacheDir).reasoningEffort,
          }),
          idSeq: () => randomUUID(),
          askUser: journaledAskUser(cwd),
          sweepBackgroundJobs: () => jobRegistry.sweepAll(),
          jobRegistry,
          ...(resetSubagentBudget !== undefined ? { resetSubagentBudget } : {}),
          getContextWindow: limits.getContextWindow,
          ...(runtime.cacheDir !== undefined ? { modelProfileDir: runtime.cacheDir } : {}),
          ...(Object.keys(resolvedModelParams).length > 0 ? { modelParams: resolvedModelParams } : {}),
          ...((): { hooks: ShellHookContext } | Record<string, never> => {
            const h = getShellHooks();
            return h !== undefined ? { hooks: h } : {};
          })(),
        };
        trace.mark("tools-mcp-and-config");
        // The instruction is built from the roster it describes, so it never
        // names a tool this session was not given.
        const result = {
          ...deps,
          systemInstruction: buildAgentSystemInstruction(orient, {
            providerId: sel.provider,
            modelId: sel.model,
            toolNames: interactiveAgentToolNames(deps.tools),
            herdrCore: herdrCoreSectionFromEnv(process.env, { keryxPath: startupKeryxPath(), busName: bus?.client()?.name }),
            linkedProjects,
            // Flow 274 (T6/T7 contract): true only once `bus.client()` actually
            // resolves. `tui-shell.ts` rebuilds via this same function right
            // after its own join settles, so a session that starts before the
            // join finishes (always true for the FIRST call) still ends up
            // with the conduct block once that rebuild runs.
            busJoined: bus?.client() !== undefined,
          }),
        };
        trace.mark("system-instruction");
        return result;
      } finally {
        trace.finish();
      }
    };
    const redetect = (): Promise<DetectedProvider[]> =>
      detectProviders({
        fetch: globalThis.fetch,
        env: process.env,
        ...(baseUrl !== undefined ? { baseUrl } : {}),
      });
    // Persisted config (flow 080/085): reuse the last
    // provider/model and every saved provider API key so the user need not
    // re-enter them. Applied in BOTH modes since flow 112 — chat used to skip
    // this entirely (AC12).
    const startup = await resolveTuiStartup({
      providerArg,
      modelArg,
      baseUrl,
      detect: redetect,
      ...(runtime.cacheDir !== undefined ? { configDir: runtime.cacheDir } : {}),
    });
    if (startup.refused !== undefined) {
      process.stderr.write(`${startup.refused}\n`);
      process.exitCode = 1;
      return;
    }
    const tuiInitial = startup.initial;
    const tuiDetected = startup.detected;
    startLiveCodexModels();
    // The chat TUI's session lease (flow 271), written by `runShell` and
    // released in the `finally` below on every exit from the TUI branch.
    const chatLeaseBox: { current: SessionLeaseHandle | undefined } = { current: undefined };
    // The chat TUI's bus client (flow 273 T6), left in that same `finally`.
    const chatBusBox: { current: BusClient | undefined } = { current: undefined };
    // The tui-agent surface's session opts (flow 273 T6: carries `busName`
    // for T7's `joinBus` wiring — see the call site below for why this is a
    // named variable rather than an inline literal).
    const tuiAgentSessionOpts = {
      cwd,
      ...(flags.continueLast === true ? { continueLast: true } : {}),
      ...(flags.resumeId !== undefined ? { resumeId: flags.resumeId } : {}),
      ...(flags.resumePick === true ? { pickOnStart: true } : {}),
      // Flow 271: `--fork` / `--take-over` for the TUI's leased open (T8).
      ...leaseFlagOpts,
      ...(flags.name !== undefined ? { busName: flags.name } : {}),
    };

    // False while the full-screen shell is the whole run: it returned, or it threw. True only on the way to the readline shell.
    let fallsThroughToReadline = false;
    try {
    if (surface === "tui-chat") {
      // Chat: the SAME `runShell` the readline fallback below runs, rendered
      // through the shared chrome.
      const chatFactory = realMakeProvider(() => {});
      let chatResumeId = flags.resumeId;
      // Bare `-r` never picks a session another shell holds (§6.1, AC4). The
      // renderer is not up yet, so the skipped-session line is held and shown
      // in the transcript once the chat driver starts.
      const chatNotes: string[] = [];
      if (flags.resumePick === true && chatResumeId === undefined) {
        chatResumeId = bareResumeTarget(cwd, (text) => {
          chatNotes.push(text);
        });
      }
      if (
        await (runtime.launchChat ?? launchTuiChatShell)({
          detected: tuiDetected,
          redetect,
          ...(tuiInitial !== undefined ? { initial: tuiInitial } : {}),
          // A held `-r <id>` makes `runShell` throw `SessionLeasedError`; the
          // chat surface offers fork / view / cancel (/ take over) instead.
          runShell: async (chatIo, chatDeps) => {
            const code = await runLeasedChatShell(chatIo, chatDeps, runShell, chatNotes.splice(0));
            if (code !== undefined) {
              process.exitCode = code;
            }
          },
          makeShellDeps: (sel) => {
            // flow 268: resolved fresh on every chat `/model`/`/connect`
            // rebuild, same as the agent-mode `makeAgentDeps` above.
            const resolvedModelParams = resolveProviderModelParamsByName(
              sel.provider,
              loadShellConfig(runtime.cacheDir),
              runtime.cacheDir,
            );
            return {
              makeProvider: chatFactory,
              clock: () => new Date().toISOString(),
              idSeq: () => randomUUID(),
              initial:
                Object.keys(resolvedModelParams).length > 0 ? { ...sel, modelParams: resolvedModelParams } : sel,
              session: {
                cwd,
                ...(flags.continueLast === true ? { continueLast: true } : {}),
                ...(chatResumeId !== undefined ? { resumeId: chatResumeId } : {}),
                ...leaseFlagOpts,
                ...(flags.name !== undefined ? { busName: flags.name } : {}),
                busSurface: "tui",
                interactive: true,
                leaseBox: chatLeaseBox,
                busBox: chatBusBox,
              },
            };
          },
          versionCheck,
        })
      ) {
        return;
      }
      // else: optional dep absent / init failed → readline chat below.
    } else if (
      await (runtime.launchAgent ?? launchTuiAgentShell)({
        detected: tuiDetected,
        makeAgentDeps,
        describeProvider: (providerId, modelId) =>
          tuiProviderFactory(providerId, modelId).describe(),
        // Flow 268 T16 (AC11): the TUI's `/reasoning` command updates THIS
        // session's override through here, so a later `/model`/`/connect`
        // rebuild (a fresh `makeAgentDeps` call) resolves the same level.
        setReasoningOverride: (level) => {
          reasoningSessionOverride = level;
        },
        // `/connect` and `/model` re-probe providers fresh.
        redetect,
        ...(tuiInitial !== undefined ? { initial: tuiInitial } : {}),
        // `tuiAgentSessionOpts` (below), not an inline literal here: passed as
        // a variable so TS checks it structurally instead of as a fresh
        // object literal. `launchTuiAgentShell`'s own `session` option type
        // (`src/tui/tui-shell.ts`, T7's file) does not (yet) declare
        // `busName` — a fresh literal here would fail an excess-property
        // check that a variable's assignability does not run, so this reaches
        // T7's own `joinBus` wiring there without this file depending on, or
        // needing to touch, that type's shape.
        session: tuiAgentSessionOpts,
        ...(flags.permissionModeFlag !== undefined ? { initialPermissionMode: flags.permissionModeFlag } : {}),
        // Flow 329: `--guard` turns the turn guard on for THIS session only
        // (never persisted) — `undefined` lets the TUI fall back to the
        // persisted `ShellConfig.turnGuard.enabled` default (off).
        ...(flags.guard === true ? { initialGuardEnabled: true } : {}),
        ...(flags.initialPrompt !== undefined ? { takeInitialPrompt } : {}),
        ...(runtime.issuePreparation ? { admitInitialPrompt } : {}),
        versionCheck,
        // The same assistant directory the readline `/assistant` reads.
        configDir: keryxConfigDir(runtime.cacheDir),
      })
    ) {
      return;
    }
    // else: optional dep absent / init failed → fall through to the readline shell.
    fallsThroughToReadline = true;
    } finally {
      try {
        reviewAgentsSessionOpen = false;
        const reviewAgentsStop = await reviewAgentsHost?.close();
        if (reviewAgentsStop !== undefined) reportReviewAgentShutdown(reviewAgentsStop, "tui");
        // The chat TUI's bus client and lease (flow 273 T6, flow 271, AC7).
        // Idempotent: `runShell` usually released both already on its own
        // return. Bus first, so a peer never sees presence outlive the lease.
        chatBusBox.current?.leave();
        chatBusBox.current = undefined;
        releaseSessionLease(chatLeaseBox.current);
        chatLeaseBox.current = undefined;
        // Runs on every exit from the TUI branch — the two `return`s above and
        // the fall-through to readline alike. Each connected server is a child
        // process holding a pipe; on fall-through the readline path builds its
        // own runtime, so not closing here would leave two sets alive.
        // `mcpRuntime` is undefined when nothing ever asked for it, which is
        // the `--chat` case.
        if (mcpRuntime !== undefined) {
          await mcpRuntime.close();
          // AFTER the alternate screen is gone. Printed at start-up it lands
          // ~170 lines before the renderer mounts and is wiped by it, so the
          // operator never sees "your mcp-servers.json has a trailing comma"
          // — the exact bargain `reportMcpProblems` exists to honour.
          reportMcpProblems(mcpRuntime);
        }
      } finally {
        if (!fallsThroughToReadline) {
          // The full-screen shell finalized its session before it returned. The flush is the last thing the exit
          // does, after the review agents, the lease and the MCP servers are gone: nothing is held for a slow Hub.
          // Bounded, and it never rejects.
          await flushSessionSyncAtExit();
          // An upload still in flight past the flush deadline must not hold the process until its request times out.
          sessionSync.stop();
        } else if (!readlineIsInteractive) {
          // No session ended, and the readline shell that follows is not driven by a person: it needs no sender.
          sessionSync.stop();
          sessionSync = NO_SESSION_SYNC;
        }
        // Otherwise the readline shell that follows keeps the sender, and flushes and stops it at its own exit.
      }
    }
  }

  const rl = readline.createInterface({ input: process.stdin });

  // The readline agent session's MCP runtime, reachable from the signal
  // handler below. Assigned when the agent branch builds one.
  let readlineMcp: McpRuntime | undefined;
  // The session lease the readline REPL holds (flow 271), written by the REPL
  // and released by the signal handler below before `process.exit` (AC7).
  const leaseBox: { current: SessionLeaseHandle | undefined } = { current: undefined };
  // The bus client the readline REPL joined (flow 273 T6), released by the
  // same signal handler before the lease (specification §5.4).
  const busBox: { current: BusClient | undefined } = { current: undefined };
  // AC7 (flow 352 audit): the readline agent session's JobRegistry, same
  // reachable-from-the-signal-handler box as `readlineMcp` above. Before
  // this, EOF and `/exit` (inside `runAgentRepl`, via `deps.sweepBackgroundJobs`)
  // were the only two paths that swept tracked background jobs on real
  // session exit — Ctrl-C/SIGTERM killed the readline process without ever
  // sweeping, leaving every job's process group running.
  const jobRegistryBox: { current: JobRegistry | undefined } = { current: undefined };
  const finalizerBox: { current: (() => Promise<void>) | undefined } = { current: undefined };

  // SIGINT: exit, but CLOSE FIRST.
  //
  // Registered for TTY as well as non-TTY now. `process.exit` runs no
  // `finally`, so Ctrl-C used to skip `mcpRuntime.close()` entirely and
  // leave a child process per connected server behind; on a TTY there was
  // no handler at all, so Node's default disposition did the same thing
  // faster. This interface is created without an `output`, so it is not in
  // terminal mode and readline raises no SIGINT of its own — there is no
  // confirmation flow here to preserve, and the observable outcome is
  // unchanged apart from the cleanup.
  //
  // `close()` is bounded (see `CLOSE_GRACE_MS`), so this cannot turn Ctrl-C
  // into a hang.
  const readlineAbort = new AbortController();
  const signalGuard: { startedAt: number | undefined } = { startedAt: undefined };
  const closeAndExit = (code: number): (() => void) =>
    makeSignalShutdown(
      {
        guard: signalGuard,
        busBox,
        leaseBox,
        jobRegistryBox,
        preserve: async () => { await finalizerBox.current?.(); },
        flushSessionSync: flushSessionSyncAtExit,
        closeMcp: () => readlineMcp?.close(),
        closeReadline: () => rl.close(),
        beforeAbort: () => {
          // Flow 487: Ctrl-C here is the only interrupt the readline shell has; dump what a long wait left.
          const note = maybeDumpOnInterrupt();
          if (note !== undefined) process.stderr.write(note);
        },
        abortTurn: () => readlineAbort.abort("shell shutdown"),
        releaseLease: releaseSessionLease,
        exit: (c) => process.exit(c),
      },
      code,
    );
  process.on("SIGINT", closeAndExit(130));
  // SIGTERM too. Only SIGINT was handled, so `kill <pid>` — what a
  // supervisor, a CI job or a terminal-closing window manager sends — took
  // the default disposition and left one child process per connected
  // server behind.
  process.on("SIGTERM", closeAndExit(143));
  process.on("SIGHUP", closeAndExit(129));
  // A SINGLE shared line iterator so the picker and the REPL consume stdin in
  // sequence (two independent iterators would race over the same readline).
  const lineIterator = rl[Symbol.asyncIterator]();
  // `--print` supplies the one line the REPL would have read, so the turn runs
  // through the same loop a person drives. The iterator ends immediately after,
  // which is what makes the process exit rather than wait for a second turn.
  const oneShotPrompt = flags.printPrompt;
  const sharedLines: AsyncIterable<string> =
    oneShotPrompt === undefined
      ? { [Symbol.asyncIterator]: () => lineIterator }
      : {
          async *[Symbol.asyncIterator]() {
            yield oneShotPrompt;
          },
        };
  // Flow 481 T7: the positional prompt reaches the REPL alone. The provider/mode pickers read
  // `io.lines` (= `sharedLines`) and the held-session choice reads `lineIterator`, so neither can
  // take the task as a menu answer. `takeInitialPrompt()` is empty if the TUI already submitted it.
  const readlineInitialPrompt = oneShotPrompt === undefined ? takeInitialPrompt() : undefined;

  const { io, emitSystem, printHeader, printPrompt, destroy } = createRichIo(sharedLines, versionCheck);

  // Flow 271 (§6.1): what to do when the session to open is held by another
  // shell. The choice reads from the same shared line iterator as the REPL;
  // `--print` has no one to answer, so it takes the non-interactive refusal.
  const leaseChoiceRuntime: LeaseChoiceRuntime = {
    isTty: process.stdin.isTTY === true && oneShotPrompt === undefined,
    io: {
      write: (text) => {
        io.write(text);
      },
      readLine: async () => {
        const next = await lineIterator.next();
        return next.done === true ? undefined : next.value;
      },
    },
    writeError: (text) => {
      process.stderr.write(text);
    },
  };
  const bareResumeId = (): string | undefined => bareResumeTarget(process.cwd(), emitSystem);
  const finishLeased = (code: number | undefined): void => {
    if (code !== undefined) {
      process.exitCode = code;
    }
  };

  let provider: string;
  let model: string;
  let detectAt = baseUrl;
  try {
    if (providerArg === undefined) {
      // No provider flag: detect + interactively pick.
      let detected = await detectProviders({
        fetch: globalThis.fetch,
        env: process.env,
        ...(baseUrl !== undefined ? { baseUrl } : {}),
      });
      if (baseUrl !== undefined) {
        detected = modelServerAt(detected, baseUrl);
        if (detected.length === 0) {
          process.stderr.write(`${noModelServerMessage(baseUrl)}\n`);
          process.exitCode = 1;
          return;
        }
      } else {
        detected = withSavedBaseUrls(detected, loadShellConfig(runtime.cacheDir));
      }
      const picked = await pickProviderModel(io, detected, { env: envWithSavedApiKeys(process.env) });
      provider = picked.provider;
      model = picked.model;
      if (picked.baseUrl !== undefined) {
        baseUrl = picked.baseUrl;
        // Later detection looks for a local model server there, so only that server's address counts.
        if (provider === "ollama") detectAt = baseUrl;
      }
      // Offer the agent/chat choice only when no explicit flag was given. An initial prompt is
      // agent-mode only (parseShellCliFlags refuses it with --chat), and only the agent REPL reads
      // it, so there is nothing to choose: picking chat here would drop the task without a word.
      if (modeFlag === undefined) {
        if (readlineInitialPrompt !== undefined) {
          modeFlag = true;
          io.write("Agent mode: the initial prompt runs as the first turn.\n");
        } else {
          modeFlag = await pickAgentMode(io);
          io.write("\n");
        }
      }
    } else {
      provider = providerArg;
      // The endpoint saved for the named provider; `--base-url` wins. Without it the saved key goes to the default address.
      baseUrl ??= savedEndpointIn(loadShellConfig(runtime.cacheDir), providerArg);
      // Detection asks for a local model server at the address it is given: a saved one counts only when it is that server's.
      detectAt = flags.baseUrl ?? (providerArg === "ollama" ? baseUrl : undefined);
      if (modelArg !== undefined) {
        model = modelArg;
      } else {
        // Resolve the provider's first detected model (no hardcoded default).
        const detected = await detectProviders({
          fetch: globalThis.fetch,
          env: process.env,
          ...(detectAt !== undefined ? { baseUrl: detectAt } : {}),
        });
        const match = detected.find((d) => d.name === providerArg);
        model = match?.models[0] ?? "fake-echo";
      }
    }

    const baseFactory: ShellDeps["makeProvider"] = process.env[DESK_REVIEW_SHELL] === "1"
      ? (provider, model) => makeDeskReviewProvider(provider, model, runtime.cacheDir)
      : realMakeProvider(emitSystem);
    // flow 268: resolved once at readline startup, same as the TUI branches
    // above; re-resolved on every `/model`/`/connect` re-selection
    // by `realSelectProviderModel`'s own wrapping (see its definition).
    const initialModelParams = resolveProviderModelParamsByName(
      provider,
      loadShellConfig(runtime.cacheDir),
      runtime.cacheDir,
    );
    const deps: ShellDeps = {
      makeProvider: baseFactory,
      clock: () => new Date().toISOString(),
      idSeq: () => randomUUID(),
      initial: {
        provider,
        model,
        ...(baseUrl === undefined ? {} : { baseUrl }),
        ...(Object.keys(initialModelParams).length > 0 ? { modelParams: initialModelParams } : {}),
      },
      selectProviderModel: realSelectProviderModel(detectAt, runtime.cacheDir, flags.baseUrl === undefined ? undefined : providerArg),
    };

    // Resolve the mode: explicit flag wins; otherwise default to agent.
    const agentMode = modeFlag ?? true;
    const modeLabel = agentMode ? " · agent" : " · chat";
    const cwdLabel = collapseHome(process.cwd());
    printHeader(
      "keryx",
      `${provider}/${model}${baseUrl !== undefined ? ` (${baseUrl})` : ""}${modeLabel} · ${cwdLabel}`,
    );

    if (agentMode) {
      // Agent mode: give the model read-only hands + metaproject orientation.
      const scheduled = oneShotPrompt === undefined ? undefined : scheduledSessionFromEnv(process.env);
      exportCallerSession(provider, model);
      const events =
        flags.eventsFile === undefined
          ? undefined
          : createFileEventSink(
              flags.eventsFile,
              (message) => {
                emitSystem(`${message}\n`);
              },
              flags.eventsMaxField,
            );
      const meter = process.env[ENV_REVIEW_SYSTEM] === AUTONOMOUS_PROFILE.reviewSystem ? events : undefined;
      const budgetFile = meter ? requestBudgetFile(process.env) : undefined;
      const port = baseFactory(provider, model, baseUrl);
      const configDir = keryxConfigDir(runtime.cacheDir);
      const measuredReviewProvider = (providerPort: ProviderPort, owner: Parameters<typeof observeReviewProvider>[2], providerName: string, modelName: string) =>
        meter ? guardReviewRequests(observeReviewProvider(providerPort, meter, owner, providerName, modelName, configDir), budgetFile) : providerPort;
      const agentProvider = measuredReviewProvider(port, { participant: "coordinator" }, provider, model);
      let orient: string;
      try {
        orient = await buildOrientation(process.cwd());
      } catch {
        orient = ""; // orientation is best-effort; the builder falls back
      }
      const linkedProjects = await loadLinkedProjectsPromptBlock(process.cwd());
      // In-process metaproject access (flow 037): the adapter serves graph +
      // memory in-process; search_code still falls back to the subprocess runner.
      const metaprojectPort = createMetaprojectAdapter(process.cwd());
      const agentCwd = process.cwd();
      const metaprojectNotice = metaprojectIncompleteNotice(agentCwd);
      if (metaprojectNotice !== undefined) {
        console.log(metaprojectNotice);
      }
      // As in the TUI: each command this session starts is handed the catalogue its dispatcher routes from.
      const readlineCatalogue: { read?: () => readonly CatalogueRow[] } = {};
      process.once("exit", () => removeCallerCatalogue());
      const sessionCatalogueEnv = (): Record<string, string> => callerCatalogueEnv(() => readlineCatalogue.read?.());
      const jobRegistry = createJobRegistry({ cwd: agentCwd, childEnv: sessionCatalogueEnv });
      // AC7 (flow 352 audit): reachable from the SIGINT/SIGTERM handler
      // above, same reasoning as `readlineMcp = mcpRuntime;` just below.
      jobRegistryBox.current = jobRegistry;
      // One MCP runtime per session, for the same reason as `jobRegistry`
      // above: server processes must not be re-spawned and orphaned on every
      // tool-list rebuild. Non-blocking — the dials run behind the prompt.
      const mcpRuntime = createMcpRuntime({
        cwd: agentCwd,
        gitRoot: resolveProjectRoot(agentCwd),
        ...(runtime.cacheDir === undefined ? {} : { configDir: runtime.cacheDir }),
      });
      // Reachable from the SIGINT handler above, which is registered before
      // this point and would otherwise have nothing to close.
      readlineMcp = mcpRuntime;
      reportMcpProblems(mcpRuntime);
      // R700-01 fix (flow 319): the SAME shared, lazily-built context the TUI
      // branch above would have used (`getShellHooks`, declared before the
      // surface split) — never a second `buildShellHookRuntime` call. A
      // fresh call here re-read both config files AND re-printed every
      // "not trusted"/"gate stays on" notice a second time whenever the TUI
      // attempt had already started (and already shown them) before an
      // unrelated failure fell through to this readline path.
      const shellHooks = getShellHooks();
      // R700-01: the readline path fires SessionStart before the TUI ever
      // paints, so the notice goes to stderr right here — the one place this
      // branch can still say it before the hooks that would have run are
      // silently skipped. `takeNotices()` (falling back to `.notices` for a
      // `ShellHookContext` built by hand, e.g. in a test) returns the lines
      // only the FIRST time anything asks — empty if the TUI attempt above
      // already showed them.
      for (const line of shellHooks?.takeNotices?.() ?? shellHooks?.notices ?? []) console.error(line);
      const searchProviderController = createDefaultSearchProviderController();
      // SLATE-3a (flow 161, AC5): `slate_read`/`slate_write_seed` need the
      // CURRENT session dir at tool-invoke time, not whatever was true when
      // `tools` was built (`runAgentRepl`'s own `slateSession` is only known
      // once the REPL loop opens/resumes a session, well after this point).
      // A shared mutable box is the side-channel `runAgentRepl` writes into on
      // every `slateSession` reassignment (see its own body below); the
      // getter here reads the box BY REFERENCE, never a snapshot.
      const slateSessionBox: { current: SlateSessionRef | undefined } = { current: undefined };
      let readlineReviewIo: AgentIO | undefined;
      let readlineReviewAgentHost: ReturnType<typeof createReviewAgentHost> | undefined;
      let readlineReviewAgentOpen = true;
      try { readlineReviewAgentHost = createReviewAgentHost({ projectRoot: agentCwd, configDir: keryxConfigDir(runtime.cacheDir) }); }
      catch { /* Plain/incomplete projects do not advertise Review agents tools. */ }
      // Same reset-per-turn wiring as the TUI's makeAgentDeps (own spawn_subagent instance).
      let resetSubagentBudget: (() => void) | undefined;
      const reviewerRoutingRoot = deskReviewRoutingRoot();
      const reviewOptions = deskReviewOptions();
      const soloReview = reviewOptions?.orchestrator === false;
      const reviewHead = reviewerRoutingRoot ? process.env[DESK_REVIEW_HEAD] : undefined;
      // Only an operator-specified pool can need non-session candidates. Discover them
      // with the normal credentialed adapter; the names in a pool do not prove availability.
      const liveReviewModels = startLiveCodexModels();
      const reviewCatalog = reviewOptions && Object.values(reviewOptions.modelPools).some(pool => pool.length)
        ? await Promise.all([
            detectProviders({ fetch: globalThis.fetch, env: envWithSavedApiKeys(process.env, configDir) }),
            liveReviewModels.start(),
          ]).then(([catalog]) => catalog)
        : [{ name: provider }];
      const reviewerProviders = reviewCatalog.some(candidate => candidate.name === provider)
        ? reviewCatalog : [...reviewCatalog, { name: provider }];
      const askReviewerContext = reviewerRoutingRoot ? desktopReviewerQuestion(agentCwd, process.env, {
        port: agentProvider, provider, model,
        onReuse: ({ reviewer }) => { if (reviewer) meter?.emit({ type: "desktop_context_reused", reviewer }); },
      }) : undefined;
      readlineCatalogue.read = () => mergeLiveCodexModels(reviewerProviders, liveReviewModels.models(), liveReviewModels.observedAt?.());
      const spawnTool = createSpawnSubagentTool({
        cwd: agentCwd,
        onChildCall: (call) => recordSpend({ ...call, sessionId: spendSessionId(slateSessionBox.current), projectRoot: agentCwd, surface: "child", parentSurface: "shell" }),
        ...(askReviewerContext ? { askReviewerContext } : {}),
        ...(reviewOptions ? { deskOptions: reviewOptions } : {}),
        ...(reviewerRoutingRoot ? { routingProjectRoot: reviewerRoutingRoot, preparedReviewOnly: true } : {}),
        ...(meter ? { onReviewerActivity: meter.emit, observeExternal: (reviewer: string, runtime: string) => observeExternalReview(meter, reviewer, runtime),
          observeProvider: (port: ProviderPort, reviewer: string, provider: string, model: string, sessionId?: string) =>
          measuredReviewProvider(port, { participant: "reviewer", reviewer, ...(sessionId && { sessionId }) }, provider, model) } : {}),
        // Flow 306 (W6 T13): same `shellHooks` as `agentDepsBase.hooks` below.
        ...(shellHooks !== undefined ? { hooks: shellHooks.runtime } : {}),
        getParentModel: () => ({
          providerId: provider,
          modelId: model,
          ...(baseUrl !== undefined ? { baseUrl } : {}),
        }),
        makeProvider: (providerId, modelId, childBaseUrl) =>
          baseFactory(providerId, modelId, childProviderBaseUrl({ providerId: provider, baseUrl }, providerId, childBaseUrl, runtime.cacheDir)),
        describeProvider: (providerId, modelId, childBaseUrl) =>
          baseFactory(providerId, modelId, childProviderBaseUrl({ providerId: provider, baseUrl }, providerId, childBaseUrl, runtime.cacheDir)).describe(),
        getDetectedProviders: () => readlineCatalogue.read!(),
        // Finding 1 fix (fix round, code review of PR #306): read
        // `slateSessionBox.current` BY REFERENCE, at fold time — same
        // "live box" idiom this exact call site already uses for
        // `getSessionDir` below (`slateSessionBox` is only populated once
        // `runAgentRepl` opens/resumes a session, well after this tool is
        // constructed). Before this fix, this call passed no slate ref at
        // all, so a dispatched subagent's Seeds/Anchors silently never
        // folded anywhere in a real readline `keryx shell` agent session.
        getSlateSession: () => slateSessionBox.current,
        onLedgerReady: (controls) => {
          resetSubagentBudget = controls.resetBudget;
        },
      });
      const agentDepsBase = {
        provider: agentProvider,
        providerId: provider,
        modelId: model,
        tools: buildInteractiveAgentTools({
          cwd: agentCwd,
          metaprojectPort,
          searchController: searchProviderController,
          spawnTool,
          ...(reviewHead ? { reviewSource: reviewSourceTool(agentCwd, reviewHead) } : {}),
          getSessionDir: () => slateSessionBox.current?.dir,
          jobRegistry,
          mcp: mcpRuntime,
          ...(soloReview || readlineReviewAgentHost === undefined ? {} : { reviewAgents: { tools: readlineReviewAgentHost.tools({
            provider: agentProvider, providerId: provider, modelId: model, io: () => readlineReviewIo,
            ...(meter ? {
              providerForReviewer: (reviewer: string) => measuredReviewProvider(port, { participant: "reviewer", reviewer }, provider, model),
              observeExternal: (reviewer: string) => observeExternalReview(meter, reviewer, provider, model),
            } : {}),
            authorizeReviewAgentAction: ({ signal }) => readlineReviewAgentOpen && signal?.aborted !== true && busBox.current?.leaseView().held() !== true,
          }) } }),
          denyTools: [...flags.denyTools ?? [], ...(soloReview ? ["spawn_subagent"] : [])],
          ...(flags.allowTools !== undefined ? { allowTools: flags.allowTools } : {}),
          // review r1 F2 (AC9): NO `bus` option here. `busBox` (declared
          // above) is always still empty at THIS point — the join itself
          // happens later, inside `runAgentRepl` — and `buildInteractiveAgentTools`
          // now gates inclusion on `client() !== undefined` AT BUILD TIME, so
          // passing the box here would (correctly) still omit the tools; the
          // comment claiming otherwise was itself the AC9 regression this
          // review fixed. `runAgentRepl` splices `bus_list`/`bus_send` in
          // directly (`buildBusTools`) right after its own join succeeds.
        }),
        // Same precedence as the TUI's `makeAgentDeps` above — routed through
        // `initialModelParams.maxOutputTokens` (resolved once above) rather
        // than a second, independent `providerByName(...).maxOutputTokens`
        // lookup, so there is exactly one computation of the provider's
        // effective override.
        maxOutputTokens: resolveAgentMaxOutputTokens({
          providerMaxOutputTokens: initialModelParams.maxOutputTokens,
          globalMaxOutputTokens: loadShellConfig(runtime.cacheDir).maxOutputTokens,
        }),
        // Same precedence as the TUI's `makeAgentDeps` above. The readline
        // `/reasoning` handler (inside `runAgentRepl`) mutates `agentDeps.
        // reasoningEffort` directly for the CURRENT session (this object is
        // built once and never rebuilt — readline agent mode has no
        // `/model`-style deps-rebuild path), and also updates
        // `reasoningSessionOverride` so a value stays consistent if anything
        // else in this scope ever reads it, plus persists to `ShellConfig`.
        ...resolveReasoningEffortFields({
          sessionOverride: scheduled?.effort ?? reasoningSessionOverride,
          globalEffort: loadShellConfig(runtime.cacheDir).reasoningEffort,
        }),
        ...(scheduled !== undefined ? { hardDeny: (tool: string, input: Record<string, unknown>) => scheduledRefusal(tool, input, scheduled) } : {}),
        idSeq: () => randomUUID(),
        askUser: journaledAskUser(agentCwd),
        mcpRuntime: () => mcpRuntime,
        sweepBackgroundJobs: () => jobRegistry.sweepAll(),
        // Without it a command that outlives the first wait of `shell_exec` is never picked up again here.
        jobRegistry,
        ...(resetSubagentBudget !== undefined ? { resetSubagentBudget } : {}),
        // flow 268: `initialModelParams` is resolved once above (same
        // provider/model this whole readline session was started with — no
        // rebuild-on-switch path exists in this branch, unlike the TUI).
        ...(Object.keys(initialModelParams).length > 0 ? { modelParams: initialModelParams } : {}),
        ...(runtime.cacheDir !== undefined ? { modelProfileDir: runtime.cacheDir } : {}),
        ...(shellHooks !== undefined ? { hooks: shellHooks } : {}),
      };
      // The instruction is built from the roster it describes, so it never
      // names a tool this session was not given.
      const agentDeps: AgentDeps = {
        ...agentDepsBase,
        ...(reviewOptions?.maxParallel ? { maxSubagentConcurrency: reviewOptions.maxParallel } : {}),
        // Flow 347 T17: one control-nudge nonce for this readline session.
        controlNonce: generateControlNonce(),
        systemInstruction: buildAgentSystemInstruction(orient, {
          providerId: provider,
          modelId: model,
          toolNames: interactiveAgentToolNames(agentDepsBase.tools),
          herdrCore: herdrCoreSectionFromEnv(process.env, { keryxPath: startupKeryxPath(), busName: busBox.current?.name }),
          linkedProjects,
          // Flow 274 (T6/T7 contract): always `false` here — the bus join
          // happens later, inside `runAgentRepl` (`busBox.current` is still
          // empty at this point, and `agentDepsBase.tools` above was built
          // with no `bus` option at all, review r1 F2) — `runAgentRepl`
          // rebuilds this exact instruction (AND the tool roster) with
          // `busJoined: true` once its own join succeeds (see its own doc
          // comment on the `orient` parameter below).
          busJoined: busBox.current !== undefined,
        }),
      };
      // OpenTUI is handled EARLIER (default when TTY), before readline is
      // created (flow 067), so it never runs here. This is the readline agent
      // REPL — fallback for `--no-tui`, no-TTY, or TUI init failure.
      // Resume pick without TUI → latest session in this project.
      let resumeId = flags.resumeId;
      if (flags.resumePick === true && resumeId === undefined) {
        resumeId = bareResumeId();
      }
      // One REPL run per session opts: `runWithLeaseChoice` re-runs it with
      // `fork`/`takeOver`, or as a new session, after a leased refusal.
      //
      // Flow 306 (W6 T14): `SessionStart` fires once the session/agent deps
      // are fully set up, before `runAgentRepl`'s first turn; `SessionEnd`
      // fires on every exit (normal return, an operator abort surfacing as a
      // thrown error, or any other error) via the `finally` below. Absent
      // `shellHooks` (e.g. `KERYX_HOOKS=off`) both are no-ops, byte-identical
      // to before this task.
      const runRepl = async (session: ShellSessionOpts, readlineInitialPrompt: string | undefined): Promise<void> => {
        const decisionTerminal = process.platform === "darwin" && process.stdin.isTTY && process.stdout.isTTY && oneShotPrompt === undefined ? rl : undefined;
        const replLines: AsyncIterable<string> =
          oneShotPrompt === undefined ? withInitialLine(readlineInitialPrompt, lineIterator) : sharedLines;
        if (shellHooks !== undefined) {
          await shellHooks.runtime
            .fire("SessionStart", {
              sessionId: shellHooks.sessionId,
              runId: shellHooks.runId,
              projectRoot: resolveProjectRoot(agentCwd),
              policyProfile: "monitored-trusted-local",
              provider,
              model,
            })
            .catch(() => {
              // Best-effort; a SessionStart hook failure must never block the shell.
            });
        }
        // A `--print` one-shot run and piped stdin are not a person at the keyboard.
        const replInteractive = isInteractiveReplRun({ stdinIsTty: process.stdin.isTTY, oneShotPrompt });
        let endReason = "normal";
        let answered = true;
        try {
          const replLimits = { onTurnSettled: (ok: boolean) => { answered = ok; }, allowTools: flags.allowTools, ...(scheduled === undefined ? {} : { scheduled }), ...(flags.retryLimitSeconds === undefined ? {} : { recovery: { maxTotalMs: flags.retryLimitSeconds * 1_000 } }) };
          await runAgentRepl(replLines, { printPrompt, ...(decisionTerminal ? { decisionTerminal } : {}), safeBoundary: io.onSafeBoundary, signal: readlineAbort.signal, interactive: replInteractive, ...replLimits, ...(readlineInitialPrompt !== undefined ? { initialPrompt: readlineInitialPrompt } : {}) }, agentDeps, metaprojectPort, session, flags.permissionModeFlag, slateSessionBox, events, runtime.cacheDir, orient, (agentIo) => { readlineReviewIo = agentIo; });
          // A script that runs `--print` learns from the exit code that the model gave no answer.
          if (oneShotPrompt !== undefined && !answered) process.exitCode = 1;
        } catch (cause) {
          endReason = "error";
          throw cause;
        } finally {
          if (shellHooks !== undefined) {
            await shellHooks.runtime
              .fire("SessionEnd", { sessionId: shellHooks.sessionId, runId: shellHooks.runId, endReason })
              .catch(() => {
                // Best-effort; a SessionEnd hook failure must never mask the real outcome.
              });
          }
          readlineReviewAgentOpen = false;
          const reviewAgentsStop = await readlineReviewAgentHost?.close();
          if (reviewAgentsStop !== undefined) reportReviewAgentShutdown(reviewAgentsStop, "readline");
        }
      };
      try {
        finishLeased(
          await runWithLeaseChoice(
            {
              cwd: process.cwd(),
              ...(flags.continueLast === true ? { continueLast: true } : {}),
              ...(resumeId !== undefined ? { resumeId } : {}),
              ...leaseFlagOpts,
              ...(flags.name !== undefined ? { busName: flags.name } : {}),
              leaseBox,
              busBox,
              finalizerBox,
            },
            // Admission belongs to the selected session after it has acquired its write lease.
            (session) => runRepl(session, readlineInitialPrompt !== undefined && admitInitialPrompt(readlineInitialPrompt) ? readlineInitialPrompt : undefined),
            leaseChoiceRuntime,
          ),
        );
      } finally {
        // Each connected server is a child process holding a pipe. Exiting
        // without closing them leaks one per session — and `closeServers`
        // already swallows a close that throws, so this cannot turn a clean
        // exit into an error about exiting.
        await mcpRuntime.close();
      }
    } else {
      let resumeId = flags.resumeId;
      if (flags.resumePick === true && resumeId === undefined) {
        resumeId = bareResumeId();
      }
      finishLeased(
        await runWithLeaseChoice(
          {
            cwd: process.cwd(),
            ...(flags.continueLast === true ? { continueLast: true } : {}),
            ...(resumeId !== undefined ? { resumeId } : {}),
            ...leaseFlagOpts,
            ...(flags.name !== undefined ? { busName: flags.name } : {}),
            interactive: readlineIsInteractive,
            leaseBox,
            busBox,
            finalizerBox,
          },
          (session) => runShell(io, { ...deps, session }),
          leaseChoiceRuntime,
        ),
      );
    }
  } finally {
    // Every exit closes the readline session's MCP runtime (K-012). The agent
    // branch creates it before building the tool list, and a start-up refusal
    // thrown while the list is built — an unknown `--deny-tools` name — used to
    // leave before the REPL's own `finally` was reached: a connected server then
    // kept its child and pipe open, the error printed, and the shell never
    // exited. On the normal path the REPL has already closed it, and a second
    // `close()` finds nothing left to close.
    try {
      await readlineMcp?.close();
    } catch {
      // Exiting; a failed close must not become the last thing printed.
    }
    await flushSessionSyncAtExit();
    sessionSync.stop();
    destroy();
    rl.close();
  }
}
