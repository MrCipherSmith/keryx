// The assistant chat's session is bound to its own workspace (`~/.keryx/assistant`, `assistant-workspace.ts`), so
// every tool the shell roster binds to the session root would act on that folder: the operator cards (`review_*`,
// `flow_confirm`, `flow_complete_exceptions`, `flow_close`, `flow_reopen`, `external_apply`, `learn_*`,
// `schedule_*`), `schedule_create`, `schedule_edit`, `schedule_editor` and `schedule_list`. In the assistant profile each of them is replaced by a project-scoped copy: it takes a required
// `project` (a path, name or projectId from projects_list, resolved as project_session_send resolves it) and runs the
// same tool bound to that project's root. A call that names no project, or one nobody knows, is refused before anyone
// is asked.
//
// `search_code` is left out of the assistant roster altogether: it runs `keryx ctx rg`, which writes gdctx logs into
// the folder it searches, so a project-scoped copy would write into the project unasked, and the workspace-bound one
// searches only the chat's own folder. `keryx_query` (read-only, untrusted result) is the assistant's way into a
// project's code knowledge.
//
// One bound instance per project root, kept for the session: an operator card's one-time token lives in the instance
// that issued it, so the yes reaches the instance whose card was shown. A project that resolves to another root
// between the card and the yes finds no token there and changes nothing. The same holds for a plain approval: the
// root the approval prompt named is remembered, and a run that would land in another root is refused.

import path from "node:path";
import { operatorConfirmSpecs, operatorConfirmTool, type OperatorConfirmSpec } from "../commands/operator-confirm-tools";
import { scheduleTools, type ScheduleToolBinding } from "../commands/schedule-tools";
import type { InteractiveTool, InteractiveToolResult } from "../harness/tool/builtin/interactive-tools";
import { sanitizeForDisplay } from "../lib/project-registry";
import { assistantKeryxCardSpecs, keryxQueryTool, projectRoot, type AssistantKeryxDeps } from "./assistant-keryx";

const PROJECT_PROPERTY = {
  type: "string",
  description: "The project this acts on: its path, name or projectId, as projects_list shows it. Required in the assistant chat.",
} as const;

function withoutProject(input: Record<string, unknown>): Record<string, unknown> {
  const { project: _project, ...rest } = input;
  return rest;
}

/** `schema` with a required `project` property. */
function scopedSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const properties = typeof schema["properties"] === "object" && schema["properties"] !== null ? (schema["properties"] as Record<string, unknown>) : {};
  const required = Array.isArray(schema["required"]) ? (schema["required"] as string[]) : [];
  return { ...schema, type: "object", properties: { project: PROJECT_PROPERTY, ...properties }, required: ["project", ...required.filter((name) => name !== "project")] };
}

/**
 * `sample` (the tool as the roster built it) made to take `project`, every call delegated to `build(root)` for that
 * project's root. `sample` itself is never invoked: it only lends its name, description, risk and gate shape.
 */
export function projectScopedTool(sample: InteractiveTool, build: (root: string) => InteractiveTool, deps: AssistantKeryxDeps): InteractiveTool {
  const name = sample.definition.name;
  const bound = new Map<string, InteractiveTool>();
  const toolFor = (root: string): InteractiveTool => {
    let tool = bound.get(root);
    if (tool === undefined) {
      tool = build(root);
      bound.set(root, tool);
    }
    return tool;
  };
  // The root each approval prompt named, by the `project` words it was asked for; the run must land there.
  const shown = new Map<string, string>();
  const projectKey = (input: Record<string, unknown>): string => (typeof input["project"] === "string" ? input["project"].trim() : "");
  const resolveNow = (input: Record<string, unknown>) => {
    const where = projectRoot(deps.listProjects(() => undefined), input["project"], name);
    if (where.ok) shown.set(projectKey(input), where.value.root);
    return where;
  };
  const resolveFresh = async (input: Record<string, unknown>) =>
    projectRoot(deps.refreshProjects !== undefined ? await deps.refreshProjects(() => undefined) : deps.listProjects(() => undefined), input["project"], name);
  const refusal = (error: string): InteractiveToolResult => ({ output: error, isError: true });

  const scoped: InteractiveTool = {
    definition: {
      ...sample.definition,
      description: `${sample.definition.description} In this assistant chat it acts on the project you name in \`project\`, never on the chat's own folder.`,
      inputSchema: scopedSchema(sample.definition.inputSchema as Record<string, unknown>),
    },
    ...(sample.autoModeGrant === true ? { autoModeGrant: true } : {}),
    refuseBeforeApproval: (input, ctx) => {
      const where = resolveNow(input);
      if (!where.ok) return refusal(where.error);
      return toolFor(where.value.root).refuseBeforeApproval?.(withoutProject(input), ctx);
    },
    approvalSummary: (input) => {
      const where = resolveNow(input);
      if (!where.ok) return undefined;
      const inner = toolFor(where.value.root).approvalSummary?.(withoutProject(input));
      return `${inner ?? name} in ${sanitizeForDisplay(where.value.root)}`;
    },
    invoke: async (input, ctx) => {
      const asked = shown.get(projectKey(input));
      shown.delete(projectKey(input));
      const where = await resolveFresh(input);
      if (!where.ok) return refusal(where.error);
      if (asked !== undefined && asked !== where.value.root) {
        return refusal(
          `${name} refused: the approval named ${sanitizeForDisplay(asked)}, but "${sanitizeForDisplay(projectKey(input))}" now resolves to ` +
            `${sanitizeForDisplay(where.value.root)}; nothing was run. Ask again so the operator sees the folder it runs in.`,
        );
      }
      return toolFor(where.value.root).invoke(withoutProject(input), ctx);
    },
  };
  if (sample.confirmation !== undefined) {
    scoped.confirmation = async (input, ctx) => {
      const where = await resolveFresh(input);
      if (!where.ok) return { error: where.error };
      const inner = toolFor(where.value.root).confirmation;
      if (inner === undefined) return { error: `${name}: nothing to confirm` };
      const card = await inner(withoutProject(input), ctx);
      if ("error" in card) return card;
      const project = `Project: ${sanitizeForDisplay(where.value.root)}`;
      const [title, ...lines] = card.card;
      const shown = lines.includes(project) ? card.card : [title ?? name, project, ...lines];
      const titled = card.title !== undefined ? `${card.title} (project ${sanitizeForDisplay(path.basename(where.value.root))})` : undefined;
      return { ...card, card: shown, ...(titled !== undefined ? { title: titled } : {}) };
    };
    scoped.confirmationDeclined = (token) => {
      for (const tool of bound.values()) tool.confirmationDeclined?.(token);
    };
  }
  if (sample.confirmationApplies !== undefined) {
    scoped.confirmationApplies = (input, untrusted) => {
      const where = resolveNow(input);
      // Unknown project: the card path, whose confirmation refuses it.
      return !where.ok || (toolFor(where.value.root).confirmationApplies?.(withoutProject(input), untrusted) ?? true);
    };
  }
  return scoped;
}

export interface AssistantProjectScopeInput extends AssistantKeryxDeps {
  /** As the shell roster's schedule binding: the session's provider and model for `schedule_create`, and the client's task editor. */
  readonly schedules?: Pick<ScheduleToolBinding, "defaults" | "openEditor">;
  /** Spec list seam for tests; `operatorConfirmSpecs()` otherwise. */
  readonly specs?: readonly OperatorConfirmSpec[];
}

/** The workspace-bound tools this module rebinds (and only when the roster offered them). */
export const PROJECT_SCOPED_NAMES: ReadonlySet<string> = new Set(["schedule_create", "schedule_edit", "schedule_list", "schedule_editor"]);

/** Workspace-bound tools the assistant roster drops: see the header (`search_code` writes gdctx logs where it searches). A flow is discussed in its project's own session, so `flow_draft` stays there. */
export const ASSISTANT_DROPPED_NAMES: ReadonlySet<string> = new Set(["search_code", "flow_draft"]);

/**
 * The assistant roster: `tools` without {@link ASSISTANT_DROPPED_NAMES}, every workspace-bound project tool replaced by its
 * project-scoped copy, plus
 * `keryx_query` and, when the roster offers operator cards, the keryx card tools.
 */
export function scopeAssistantTools(tools: readonly InteractiveTool[], input: AssistantProjectScopeInput, operatorCards: boolean): InteractiveTool[] {
  const specs = input.specs ?? operatorConfirmSpecs();
  const cardSpecs = new Map(specs.map((spec) => [spec.name, spec] as const));
  const binding = (root: string) => ({ projectRoot: root, localVia: "desktop-card" as const });
  const scheduleBinding = (root: string): ScheduleToolBinding => ({ projectRoot: root, ...input.schedules });
  const builderFor = (name: string): ((root: string) => InteractiveTool) | undefined => {
    const spec = cardSpecs.get(name);
    if (spec !== undefined) return (root) => operatorConfirmTool(spec, binding(root));
    if (PROJECT_SCOPED_NAMES.has(name)) {
      return (root) => scheduleTools(scheduleBinding(root)).find((tool) => tool.definition.name === name) as InteractiveTool;
    }
    return undefined;
  };
  const scoped = tools.filter((tool) => !ASSISTANT_DROPPED_NAMES.has(tool.definition.name)).map((tool) => {
    const name = tool.definition.name;
    if (!cardSpecs.has(name) && !PROJECT_SCOPED_NAMES.has(name)) return tool;
    const build = builderFor(name);
    if (build === undefined) return tool;
    // A card's gate shape comes from its spec, so the scoped copy is a card whatever the roster passed.
    const spec = cardSpecs.get(name);
    return projectScopedTool(spec !== undefined ? operatorConfirmTool(spec, binding("")) : tool, build, input);
  });
  scoped.push(keryxQueryTool(input));
  if (operatorCards) {
    for (const spec of assistantKeryxCardSpecs(input.runKeryx)) {
      // The sample is bound to no folder; only the per-project instances run.
      scoped.push(projectScopedTool(operatorConfirmTool(spec, binding("")), (root) => operatorConfirmTool(spec, binding(root)), input));
    }
  }
  return scoped;
}
