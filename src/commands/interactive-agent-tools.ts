// Single factory for the interactive agent tool set (TUI + readline).
// Adding a tool here is the only way either surface gets it.

import { scheduleTools, type ScheduleToolBinding } from "./schedule-tools";
import { operatorConfirmTools, type OperatorConfirmBinding } from "./operator-confirm-tools";
import { randomUUID } from "node:crypto";
import { buildBusTools } from "../bus/agent-tools";
import type { BusClient } from "../bus/client";
import { applyPatchTool } from "../harness/tool/builtin/apply-patch-tool";
import { createAskUserTool } from "../harness/tool/builtin/ask-user-tool";
import {
  shellJobKillTool,
  shellJobOutputTool,
  shellTaskKillTool,
  shellTaskOutputTool,
  shellTaskWaitTool,
  type JobRegistry,
} from "../harness/tool/builtin/background-job-registry";
import { builtinReadOnlyTools, type InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import { REVIEW_DISPATCH_TOOL, reviewDispatchTool } from "../harness/tool/builtin/review-dispatch-tool";
import { shellExecTool } from "../harness/tool/builtin/shell-exec-tool";
import { withSpillSearch } from "../harness/tool/builtin/spill-search";
import { executionPlanTools } from "../harness/tool/builtin/execution-plan-tool";
import { slateReadTool, slateWriteSeedTool } from "../harness/tool/builtin/slate-tool";
import { historySearchTool, recallStepTool, slateNoteTool, slateTrailTool } from "../harness/tool/builtin/slate-memory-tools";
import { webFetchTool } from "../harness/tool/builtin/web-fetch-tool";
import { webSearchTool } from "../harness/tool/builtin/web-search-tool";
import { workspaceOverviewTool, workspaceReadTool } from "../harness/tool/builtin/workspace-context-tool";
import { workspaceCreateTool, workspaceListTool, workspaceProposeTool, workspaceShowTool } from "../harness/tool/builtin/workspace-lifecycle-tool";
import type { SearchProviderController } from "../harness/search";
import type { MetaprojectPort } from "../harness/tool/metaproject-port";
import type { ServerCatalog } from "../mcp-servers/catalog";
import type { ServerState } from "../mcp-servers/manager";
import { createMcpInteractiveTools } from "../mcp-servers/tools";
import { githubAdapter } from "../flow/service";
import { issueShellAsk } from "../session/issues/runtime";
import { journaledAskUser } from "../tui/ask-user-bridge";
import type { AskUserFn } from "../harness/tool/builtin/ask-user-tool";
import { CALLER_ORCHESTRATOR, withOrchestratorLog } from "../review/orchestrator-log";
import { flowDraftTool } from "./flow-draft-tool";
import { buildProjectTools } from "./project-tools";

export type InteractiveAgentToolsInput = {
  /** Session-owned question service. Headless sessions never register a process-global TUI host. */
  askUser?: AskUserFn;
  cwd: string;
  metaprojectPort: MetaprojectPort;
  searchController: SearchProviderController;
  spawnTool: InteractiveTool;
  /** Read-only pinned source reader supplied by the isolated Desktop review host. */
  reviewSource?: InteractiveTool;
  /**
   * SLATE-3a (flow 161, AC5): a LAZY getter for the running session's Slate
   * dir, threaded down into `slate_read`/`slate_write_seed`. Lazy, not a
   * static dir, because in `tui-shell.ts` `deps = await opts.makeAgentDeps(sel)`
   * runs before that surface's own `slateSession` variable is ever assigned —
   * a snapshot taken at tool-build time would freeze on `undefined` forever.
   * Every real call site now passes a closure reading its own session-tracking
   * variable BY REFERENCE (see `shell.ts`/`tui-shell.ts`); omitted here only by
   * call sites that predate session-dir threading (and by tests that do not
   * care about Slate content) — the two Slate tools still get REGISTERED in
   * that case, they just report "no active session" on every invocation
   * rather than being silently dropped from the tool list.
   */
  getSessionDir?: () => string | undefined;
  /**
   * PAI-FKQQ3KWL96: the ACP / shell session id for orchestrator-log isolation. When set, memory
   * calls record only into this session's active-review binding — never another session's package
   * via the project-wide pointer.
   */
  getSessionId?: () => string | undefined;
  getCallerToken?: () => string | undefined;
  referenceFolders?: readonly string[];
  /** Injected id source for `slate_write_seed` — defaults to `randomUUID`. */
  idSeq?: () => string;
  /** Injected clock for `slate_write_seed` — defaults to `new Date().toISOString()`. */
  clock?: () => string;
  /**
   * The session's shell-task supervisor: since flow 263 it backs EVERY
   * `shell_exec` call (each command is a supervised task that yields a handle
   * when it outlives `KERYX_SHELL_YIELD_MS`), not just the `background:true`
   * path it was introduced for in flow 173, plus `shell_job_output`/
   * `shell_job_kill`. A caller that wants tasks to survive across
   * turns/`makeAgentDeps` rebuilds MUST create this ONCE at session scope
   * (mirrors `getSessionDir`'s own session-lived closure) and pass the SAME
   * instance on every call — a registry created fresh inside this function
   * would lose every task the moment the tool list is rebuilt.
   *
   * Omitted (flow 173 review finding F-010): NO fallback registry is minted
   * here. A silently-created, orphaned registry is unreachable by any
   * session-exit sweep and worse than simply not offering the capability — so
   * `shell_job_output`/`shell_job_kill` are OMITTED from the returned tool
   * list entirely and `shell_exec` falls back to its synchronous runner
   * (flow 263 D-17: no supervision, no yield, the pre-flow-173 behaviour),
   * rather than silently using a registry nothing else can see or clean up.
   * Both production call sites in `shell.ts` pass one; the fallback exists for
   * tests and direct callers (pinned by `shell-task-registry-wiring.test.ts`).
   */
  jobRegistry?: JobRegistry;
  /**
   * The session's MCP runtime, if the surface built one.
   *
   * Session-scoped for the same measured reason as `jobRegistry`: this
   * function is called again on every tool-list rebuild, and a runtime
   * created inside it would spawn a fresh set of server processes each time
   * and orphan the previous ones. It is created once by the surface that
   * owns the session and closed when that session ends.
   *
   * Omitted → `search_tool` and `use_tool` are NOT registered at all, on the
   * same principle `jobRegistry` established: advertising a tool backed by
   * nothing is worse than not offering the capability.
   */
  mcp?: McpToolBinding;
  /**
   * Tool names this session must not have, by exact name.
   *
   * Exists because there was no way to say "this session does not need the web".
   * Both other agent CLIs offer one — `claude --disallowedTools`,
   * `grok --disable-web-search` — and keryx already treats egress as a product
   * concern elsewhere (`keryx harness exec --allowed-domains`, `sandbox.json`),
   * so a session-level roster it cannot narrow was the inconsistent part.
   *
   * Two uses it was written for: running against a sensitive checkout where a tool
   * that fetches from outside it is a liability, and any comparison that needs the
   * roster to be the same as another tool's.
   */
  denyTools?: readonly string[];
  /** `--allow-tools`: the only tools the session may have. Everything built here and not named is withheld. */
  allowTools?: readonly string[];
  /**
   * Flow 274 T6 (specification §7.1); review r1 F2: when `client()` resolves
   * to a live `BusClient` AT THE MOMENT this factory runs, `bus_list` and
   * `bus_send` are added to the roster, and `client` (the live getter, not a
   * snapshot) is threaded into `buildBusTools` so a later disconnect within
   * the SAME already-joined roster still reports `bus-disabled` at
   * invoke-time rather than the tool vanishing mid-session.
   *
   * review r1 F2 (AC9): inclusion itself is gated on `client() !== undefined`
   * at THIS call, not merely on `bus` being supplied — a session that has
   * never joined (KERYX_BUS=off, sessions off, or a join still in flight)
   * must not see `bus_*` in its tool roster at all. This means a caller whose
   * bus join settles AFTER its first tool-list build (every real call site:
   * `commands/shell.ts`'s `makeAgentDeps`, and the readline `agentDepsBase`)
   * gets no `bus_*` tools from that first build — it must rebuild the roster
   * once the join actually succeeds, the same way it already rebuilds
   * `AgentInstructionContext.busJoined`'s conduct block.
   *
   * Omitted entirely (every subagent/child tool-build path, any surface that
   * never joins the bus, and a side worker — review r1 F9) → no `bus_*` tool
   * is offered at all, matching specification §7.1: "None of these tools is
   * offered to subagents or external children in v1."
   */
  bus?: { client: () => BusClient | undefined };
  /**
   * Flow 295 (AC7): `schedule_create` / `schedule_list`. Passed only by the TUI's
   * main-session roster, the one surface whose approver renders the confirmation
   * card. Omitted → no schedule tools, the same way `bus` is scoped.
   */
  schedules?: ScheduleToolBinding;
  /**
   * Flow 456 (AC1): the operator-confirmed gates (`./operator-confirm-tools.ts`), each a yes/no card the
   * operator answers in the shell. Like `schedules`, only the interactive shell passes it; subagents,
   * side workers and unattended runs never get these tools.
   */
  operatorConfirm?: OperatorConfirmBinding;
  /** Session-owned Review agents tools. Omitted for side workers and hosts without live authority. */
  reviewAgents?: { readonly tools: readonly InteractiveTool[] };
};

/**
 * What the MCP pair needs from the session, and nothing more.
 *
 * Declared here rather than importing `McpRuntime` so this factory does not
 * depend on how the runtime is built — a test can bind a catalog directly.
 *
 * There is no approval hook, on purpose. `use_tool` is declared
 * `risk: "destructive"`, so every call already goes through the agent's own
 * gate; a hook here would be the fourth decision layer D-05 rules out.
 */
export type McpToolBinding = {
  readonly catalog: () => ServerCatalog;
  readonly servers: () => readonly ServerState[];
  readonly toolTimeoutSec?: ((server: string, rawName: string) => number | undefined) | undefined;
  /** Scrubs output before it reaches the model (`keryx acp` strips a client's MCP secrets). Identity otherwise. */
  readonly redact?: ((text: string) => string) | undefined;
};

/**
 * Remove tools a caller asked this session not to have.
 *
 * Filtered after the list is built rather than threaded through every factory:
 * the factories are the place where a tool's construction lives, and a denial is
 * a property of the SESSION, not of any one tool. Built once and filtered once
 * also means `interactiveAgentToolNames` reports what the turn actually ran with
 * rather than what it would have run with.
 *
 * An unknown name is not silently ignored — see `assertDeniableTools`. A typo in a
 * denial is the failure mode that matters here: the operator believes a capability
 * is gone and it is not.
 */
export function denyInteractiveTools(
  tools: readonly InteractiveTool[],
  denied: readonly string[],
): InteractiveTool[] {
  if (denied.length === 0) return [...tools];
  const deny = new Set(denied);
  return tools.filter((tool) => !deny.has(tool.definition.name));
}

/**
 * Refuse a denial naming a tool that does not exist.
 *
 * `--deny-tools web_serch` must not leave the session with web search and a clear
 * conscience. The error lists what is deniable, because a name the operator cannot
 * look up is a name they will get wrong again.
 */
export function assertDeniableTools(tools: readonly InteractiveTool[], denied: readonly string[], flag = "--deny-tools"): void {
  const known = new Set(tools.map((tool) => tool.definition.name));
  const unknown = denied.filter((name) => !known.has(name));
  if (unknown.length > 0) {
    throw new Error(
      `unknown tool name(s) in ${flag}: ${unknown.sort().join(", ")} — ` +
        `${flag === "--deny-tools" ? "deniable tools" : "the tools"} are: ${[...known].sort().join(", ")}`,
    );
  }
}

// Re-exported: the set moved to `./project-tools.ts` with the gate it belongs to.
export { METAPROJECT_FREE_TOOLS } from "./project-tools";

export function buildInteractiveAgentTools(input: InteractiveAgentToolsInput): InteractiveTool[] {
  const getSessionDir = input.getSessionDir ?? (() => undefined);
  const idSeq = input.idSeq ?? (() => randomUUID());
  const clock = input.clock ?? (() => new Date().toISOString());
  const jobRegistry = input.jobRegistry;
  // The project tools and their gate (K-009), assembled by the one function
  // `keryx acp` also calls — so the two rosters cannot drift (flow 288, AC1).
  const logBind = {
    ...(input.getSessionId === undefined ? {} : { getSessionId: input.getSessionId }),
    ...(input.getCallerToken === undefined ? {} : { getCallerToken: input.getCallerToken }),
  };
  const project = buildProjectTools(input.cwd, input.metaprojectPort, logBind);
  // Flow 387 T14: `search_code` is wrapped (not widened in its three backings) so an
  // absolute path inside this session's spilled-output dir is searchable. `offered`
  // is rebuilt from the wrapped objects so the project filter below still matches.
  const wrap = new Map(project.all.map((tool) => [tool, withSpillSearch(tool, getSessionDir)] as const));
  const metaprojectTools = project.all.map((tool) => wrap.get(tool) ?? tool);
  const projectOffered = project.offered.map((tool) => wrap.get(tool) ?? tool);
  const built: InteractiveTool[] = [
    ...builtinReadOnlyTools(input.cwd, { getSessionDir, ...(input.referenceFolders ? { referenceFolders: input.referenceFolders } : {}) }),
    ...metaprojectTools,
    webFetchTool({ cwd: input.cwd, pageFetcher: input.searchController }),
    webSearchTool(input.searchController, { cwd: input.cwd }),
    withOrchestratorLog(shellExecTool(input.cwd, undefined, jobRegistry), { cwd: input.cwd, caller: CALLER_ORCHESTRATOR, ...logBind }),
    // Flow 266: the task tools proper, plus the two old names kept as
    // deprecated aliases for one release. `observer` is what decides whether a
    // read counts as delivery — this roster is the MAIN session's, so its copy
    // marks a finished task observed; the side-worker roster is built
    // separately and never does (D-16).
    ...(jobRegistry !== undefined
      ? [
          shellTaskOutputTool(jobRegistry, { observer: "main" }),
          shellTaskWaitTool(jobRegistry),
          shellTaskKillTool(jobRegistry),
          shellJobOutputTool(jobRegistry),
          shellJobKillTool(jobRegistry),
        ]
      : []),
    applyPatchTool(input.cwd),
    workspaceOverviewTool(input.cwd),
    workspaceReadTool(input.cwd),
    workspaceCreateTool(input.cwd, getSessionDir),
    workspaceListTool(input.cwd),
    workspaceShowTool(input.cwd),
    workspaceProposeTool(input.cwd, getSessionDir),
    // Flow 392: the same picker, with the recommendation journal around it.
    createAskUserTool(input.askUser ?? issueShellAsk(input.getSessionDir, journaledAskUser(input.cwd))),
    slateReadTool(input.cwd, getSessionDir),
    slateWriteSeedTool(getSessionDir, idSeq, clock),
    // Flow 393: working-memory tools. Offered to the model only by hosts that keep working
    // memory (`runAgentTurn` filters them out of every other host's request).
    slateNoteTool(getSessionDir, clock),
    slateTrailTool(getSessionDir),
    recallStepTool(getSessionDir),
    historySearchTool(getSessionDir),
    ...executionPlanTools(getSessionDir),
    flowDraftTool(input.cwd, input.metaprojectPort, () => new Date(clock())),
    ...(input.schedules === undefined ? [] : scheduleTools(input.schedules)),
    ...(input.operatorConfirm === undefined ? [] : operatorConfirmTools(input.operatorConfirm)),
    ...(input.reviewAgents?.tools ?? []),
    // Flow 274 T6: main-agent-only bus tools (specification §7.1). Never
    // reached by a subagent or external child — neither tool-build path calls
    // this factory (see `spawn-subagent-tool.ts`, which builds its own child
    // roster from `builtinReadOnlyTools`/`builtinMetaprojectTools` only).
    //
    // review r1 F2 (AC9): gated on `client() !== undefined` AT THIS CALL, not
    // merely on `input.bus` being present — see that field's own doc comment.
    ...(input.bus?.client() === undefined ? [] : buildBusTools(input.bus.client)),
    // Two tools of fixed cost, whatever the operator has connected — never
    // one registered tool per MCP tool. That refusal is the package's whole
    // shape, and `mcp-tool-surface.test.ts` is what keeps it true from here.
    ...(input.mcp === undefined
      ? []
      : createMcpInteractiveTools({
          catalog: input.mcp.catalog,
          servers: input.mcp.servers,
          ...(input.mcp.toolTimeoutSec === undefined ? {} : { toolTimeoutSec: input.mcp.toolTimeoutSec }),
          ...(input.mcp.redact === undefined ? {} : { redact: input.mcp.redact }),
        })),
    input.spawnTool,
    // Flow 567: a whole review wave in one call, spawned through the session's own `spawn_subagent` above.
    reviewDispatchTool({
      cwd: input.cwd, spawnTool: input.spawnTool, jobRegistry,
      prLookup: async (ref) => ((await githubAdapter.detect()) ? githubAdapter.prStatus(ref) : null),
    }),
    ...(input.reviewSource ? [input.reviewSource] : []),
  ];
  // `review_dispatch` spawns through `spawn_subagent`, so a session denied the one is denied the other.
  const requested = input.denyTools ?? [];
  const denied = requested.includes("spawn_subagent") && !requested.includes(REVIEW_DISPATCH_TOOL) ? [...requested, REVIEW_DISPATCH_TOOL] : requested;
  // Checked against the FULL set, before the project filter: `--deny-tools graph_find`
  // names a real tool whether or not this project can run it, and refusing it as
  // "unknown" in a plain repository would make the same command line fail in one
  // directory and pass in the next.
  assertDeniableTools(built, denied);
  if (input.allowTools !== undefined) assertDeniableTools(built, input.allowTools, "--allow-tools");
  const allowed = input.allowTools === undefined ? undefined : new Set(input.allowTools);
  const offered = built.filter((tool) => (!metaprojectTools.includes(tool) || projectOffered.includes(tool)) && (allowed === undefined || allowed.has(tool.definition.name)));
  return denyInteractiveTools(offered, denied);
}

export function interactiveAgentToolNames(tools: readonly InteractiveTool[]): string[] {
  return tools.map((tool) => tool.definition.name).sort();
}
