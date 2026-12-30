// The tools one `keryx acp --profile shell` session turn is offered
// (Keryx Desktop Client M1, specification §3.3).
//
// Built by `buildInteractiveAgentTools` — the factory `keryx shell` uses — with
// session-scoped inputs, never a fork of it. Like `keryx shell`, a session
// builds it once and reuses it across turns: `server.ts` caches it per session
// and rebuilds only when an input below changes (the session's root, or its
// client MCP servers after a `session/load`). What the factory reads from the
// project at build time — whether the metaproject tools are offered
// (`offersIndexTools`) — is therefore read once per session too, exactly as
// `keryx shell` reads it once per session: a `keryx init` run while the
// session is open shows up in the next session, not the next turn.
//
// `mcp` is `merged-mcp.ts`'s one binding over keryx's servers and the
// client's; a client server named like a keryx one is dropped and reported.
//
//   cwd / metaprojectPort   the session's resolved root, one `createMetaprojectAdapter(root)`
//                           per root per connection (`server.ts`)
//   searchController        `createDefaultSearchProviderController()`, as `keryx shell` builds it
//   jobRegistry             one per ACP session (`server.ts`), swept when the client switches
//                           to another session (after its running turn) or the connection ends
//   getSessionDir           the session's own directory in the keryx session store
//   askUser                 `_keryx/ask_user` to the client (`ask-user.ts`) — or, when the
//                           client did not advertise it, the tool is denied
//   mcp                     keryx's configured servers merged with the client's `mcpServers`
//   spawnTool               `spawn_subagent` over `buildSessionSpawnDeps` — the wiring `keryx shell`
//                           uses — with native children only (`nativeOnly`) unless the client runs terminals (`runExternal`); the session's own
//                           fleet-event closure, hook runtime and live parent model (`spawn`)
//   operatorCards           every decision only the operator takes (the review cards, `flow_confirm`,
//                           `flow_complete_exceptions`, `flow_close`, `flow_reopen`, `external_apply`,
//                           `learn_*`, `schedule_*`), as cards the client shows; only for a client that declared `_meta.keryx.operatorCards`
//                           (TM-04 §6c)
//   bus, reviewAgents       M2: omitted, so the factory never builds them
//   assistant               `--profile assistant` only (flow 541): the registry, the live-session feed and the
//                           client's `_keryx/assistant/send_to_project`, behind the assistant's three tools; the
//                           workspace-bound project tools rebound to a named project, `keryx_query` and the keryx
//                           card tools (`assistant-project-scope.ts`)
//
// `read_file` keeps the client-`fs` routing the editor profile has
// (`acpAwareReadFileTool`).
//
// Untrusted results (`web_fetch`, `web_search`, MCP `search_tool`/`use_tool`)
// ARE offered: `shell-profile.test.ts` (AC7) drives an untrusted result and the
// gated call after it over the real pipe, and proves the approve-before-announce
// path asks once, under the id the client was shown, and runs nothing on deny.

import { buildInteractiveAgentTools, type McpToolBinding } from "../commands/interactive-agent-tools";
import type { SearchProviderController } from "../harness/search";
import type { AskUserFn } from "../harness/tool/builtin/ask-user-tool";
import type { JobRegistry } from "../harness/tool/builtin/background-job-registry";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import type { WorkOriginRef } from "../harness/tool/builtin/work-origin";
import { createSpawnSubagentTool, type SpawnSubagentToolDeps } from "../harness/tool/builtin/spawn-subagent-tool";
import { buildSessionSpawnDeps, type SessionSpawnDepsInput } from "../commands/spawn-deps";
import { scheduleTools, type ScheduleToolBinding } from "../commands/schedule-tools";
import { createMetaprojectAdapter } from "../harness/tool/metaproject-adapter";
import type { MetaprojectPort } from "../harness/tool/metaproject-port";
import { assistantTools, type AcpAssistantToolsInput } from "./assistant-tools";
import { errandTools } from "./assistant-errands";
import { preferenceTools } from "./assistant-preferences";
import { sessionControlTools } from "./assistant-session-control";
import { scopeAssistantTools } from "./assistant-project-scope";
import { acpAwareReadFileTool, type AcpFsReader } from "./capability-tools";
import { prepareReviewTool, type RequestReviewDraft } from "./prepare-review";
import type { AcpClientCapabilities } from "./protocol";
import { withInteractiveKeryxShellPromotion, type TerminalChildLaunch, type TerminalChildShellDeps } from "./terminal-child-shell";

/**
 * What `spawn_subagent` needs from the ACP host, per session. `nativeOnly` and `runExternal` are not here: a
 * model-chosen external runtime is `AcpShellRosterInput.runExternal` (the desktop's terminal run, D-14).
 */
export type AcpShellSpawnInput = Omit<SessionSpawnDepsInput, "cwd" | "nativeOnly" | "runExternal">;

export interface AcpShellRosterInput {
  readonly root: string;
  readonly clientCapabilities: AcpClientCapabilities | undefined;
  readonly readViaClient: AcpFsReader;
  readonly searchController: SearchProviderController;
  readonly jobRegistry: JobRegistry;
  readonly spawn: AcpShellSpawnInput;
  readonly getSessionDir: () => string | undefined;
  /** PAI-FKQQ3KWL96: this ACP session's id for orchestrator-log / package-write isolation. */
  readonly sessionId?: string;
  /**
   * Flow 541: present only when the session runs under `--profile assistant`. Adds the assistant's own tools
   * (`projects_list`, `sessions_list`, `project_session_send`, `assistant-tools.ts`) to the shell roster.
   */
  readonly assistant?: AcpAssistantToolsInput;
  readonly referenceFolders?: readonly string[];
  /** Present only when the client advertised `_meta.keryx.askUser`; absent → `ask_user` is denied. */
  readonly askUser?: AskUserFn;
  readonly requestReviewDraft?: RequestReviewDraft;
  readonly sessionReviews?: InteractiveTool;
  /** keryx's configured servers merged with the client's, or none at all. */
  readonly mcp?: McpToolBinding;
  /** The root's adapter, shared by every build for that root; `createMetaprojectAdapter(root)` when absent. */
  readonly metaprojectPort?: MetaprojectPort;
  /**
   * The client shows operator cards (`clientShowsOperatorCards`): every operator card tool is offered, and a yes is
   * recorded as `desktop-card`. Absent → none of them is offered, as before.
   */
  readonly operatorCards?: boolean;
  /** The session's current provider and model, which the schedule tools use when the model names none. */
  readonly scheduleDefaults?: ScheduleToolBinding["defaults"];
  /** The client opens its task editor on request (`clientOpensScheduleEditor`). Without `operatorCards`: `schedule_editor` and `schedule_list` only. */
  readonly openScheduleEditor?: ScheduleToolBinding["openEditor"];
  /**
   * The model-started external run (trust/auto only, in the client's terminal). Absent → `spawn_subagent`
   * offers native children only and refuses `runtime.kind: "external"` by name.
   */
  readonly runExternal?: SpawnSubagentToolDeps["runExternal"];
  /**
   * Desktop terminal: promote `shell_exec` of an interactive nested `keryx shell` into a terminal child.
   * Absent → `shell_exec` stays fully local (editors, and Desktop before this wiring).
   */
  readonly promoteInteractiveKeryxShell?: (launch: TerminalChildLaunch) => void;
  /**
   * The calling turn's permission mode for a promoted nested shell. Required with
   * `promoteInteractiveKeryxShell` so the child inherits ask/trust/auto.
   */
  readonly permissionMode?: TerminalChildShellDeps["permissionMode"];
}

/**
 * True when the client declared `_meta.keryx.operatorCards`: it renders `toolCall._meta.keryx.card` of a permission
 * request as a yes/no card with No as the default, instead of the generic "allow this tool" dialog.
 */
export function clientShowsOperatorCards(capabilities: AcpClientCapabilities | undefined): boolean {
  const meta = capabilities?._meta?.["keryx"];
  return typeof meta === "object" && meta !== null && (meta as Record<string, unknown>)["operatorCards"] === true;
}

/** True when the client declared `_meta.keryx.prepareSchedule`: it answers `_keryx/prepare_schedule` by opening its task editor. */
export function clientOpensScheduleEditor(capabilities: AcpClientCapabilities | undefined): boolean {
  const meta = capabilities?._meta?.["keryx"];
  return typeof meta === "object" && meta !== null && (meta as Record<string, unknown>)["prepareSchedule"] === true;
}

/** The names the shell profile denies for this input: `ask_user` without a client to ask. */
export function acpShellDeniedTools(askUserOffered: boolean): string[] {
  return askUserOffered ? [] : ["ask_user"];
}

export function buildAcpShellSessionTools(input: AcpShellRosterInput): InteractiveTool[] {
  const { root } = input;
  const scheduleParts = {
    ...(input.scheduleDefaults !== undefined ? { defaults: input.scheduleDefaults } : {}),
    ...(input.openScheduleEditor !== undefined ? { openEditor: input.openScheduleEditor } : {}),
  };
  const tools = buildInteractiveAgentTools({
    cwd: root,
    metaprojectPort: input.metaprojectPort ?? createMetaprojectAdapter(root),
    searchController: input.searchController,
    spawnTool: createSpawnSubagentTool(buildSessionSpawnDeps({
      ...input.spawn,
      cwd: root,
      ...(input.runExternal !== undefined ? { runExternal: input.runExternal } : { nativeOnly: true }),
      ...(input.sessionId === undefined ? {} : { getSessionId: () => input.sessionId }),
    })),
    getSessionDir: input.getSessionDir,
    ...(input.sessionId === undefined ? {} : { getSessionId: () => input.sessionId }),
    ...(input.referenceFolders ? { referenceFolders: input.referenceFolders } : {}),
    jobRegistry: input.jobRegistry,
    ...(input.askUser !== undefined ? { askUser: input.askUser } : {}),
    ...(input.mcp !== undefined ? { mcp: input.mcp } : {}),
    denyTools: acpShellDeniedTools(input.askUser !== undefined),
    ...(input.operatorCards === true
      ? {
          operatorConfirm: { projectRoot: root, localVia: "desktop-card" as const },
          schedules: { projectRoot: root, ...scheduleParts },
        }
      : {}),
  });
  // The assistant service shows no operator cards (ADR-0002), but its apps can open the task editor: of the schedule
  // tools only the two that change nothing are offered.
  if (input.operatorCards !== true && input.openScheduleEditor !== undefined) {
    tools.push(...scheduleTools({ projectRoot: root, ...scheduleParts }).filter((tool) => tool.definition.risk === "read"));
  }
  if (input.requestReviewDraft) tools.push(prepareReviewTool(input.requestReviewDraft));
  if (input.sessionReviews) tools.push(input.sessionReviews);
  if (input.assistant !== undefined) tools.push(...assistantTools(input.assistant), ...sessionControlTools(input.assistant));
  if (input.assistant?.preferences !== undefined) tools.push(...preferenceTools(input.assistant.preferences, input.assistant.now));
  if (input.assistant?.errands !== undefined) tools.push(...errandTools(input.assistant.errands, input.assistant, input.assistant.now));
  // The assistant chat runs in its own workspace: its project tools take a `project` instead (`assistant-project-scope.ts`).
  const roster =
    input.assistant === undefined
      ? tools
      : scopeAssistantTools(tools, { ...input.assistant, schedules: scheduleParts }, input.operatorCards === true);
  return roster.map((tool) => {
    if (tool.definition.name === "read_file") {
      return acpAwareReadFileTool(tool, root, input.clientCapabilities, input.readViaClient);
    }
    if (tool.definition.name === "shell_exec" && input.promoteInteractiveKeryxShell !== undefined) {
      return withInteractiveKeryxShellPromotion(tool, root, {
        openTerminal: input.promoteInteractiveKeryxShell,
        // Absent getter → ask (DEFAULT_PERMISSION_MODE): never promote without a parent mode source.
        permissionMode: input.permissionMode ?? (() => "ask"),
      });
    }
    return tool;
  });
}

/**
 * `tool` with the host's id for each call passed as `InteractiveToolContext.toolCallId`. `idFor` is read
 * at invoke time, from the turn's own `AgentIO` (`AcpAgentIo.toolCallIdFor`): the id the client was
 * shown is minted there, not by the model.
 */
export function withHostToolCallId(
  tool: InteractiveTool,
  idFor: (name: string, input: Record<string, unknown>) => string | undefined,
): InteractiveTool {
  return {
    ...tool,
    invoke: (input, ctx) => {
      const toolCallId = idFor(tool.definition.name, input);
      return tool.invoke(input, toolCallId === undefined ? ctx : { ...ctx, toolCallId });
    },
  };
}

/** Tools whose work outlives the call or brings back a child's: they are told where the turn began. */
const CARRIES_ORIGIN: ReadonlySet<string> = new Set([
  "spawn_subagent",
  "shell_exec",
  "child_send",
  "child_wait",
  // The assistant's: a text it passes on makes a project's session work, and that work asks as this turn's sender must be asked.
  "project_session_send",
  "project_session_stop",
  // An unattended run cannot ask at all.
  "schedule_create",
  "schedule_edit",
  "schedule_run",
  // It opens a screen, which only helps somebody in front of the app.
  "schedule_editor",
]);

/** `tool` with its turn's origin passed as `InteractiveToolContext.workOrigin`: bound to the turn, so a call that outlives it still says the same. */
export function withWorkOrigin(tool: InteractiveTool, workOrigin: WorkOriginRef): InteractiveTool {
  if (!CARRIES_ORIGIN.has(tool.definition.name)) return tool;
  const { refuseBeforeApproval, confirmation } = tool;
  return {
    ...tool,
    invoke: (input, ctx) => tool.invoke(input, { ...ctx, workOrigin }),
    ...(confirmation === undefined ? {} : { confirmation: (input) => confirmation(input, { workOrigin }) }),
    ...(refuseBeforeApproval === undefined ? {} : { refuseBeforeApproval: (input) => refuseBeforeApproval(input, { workOrigin }) }),
  };
}
