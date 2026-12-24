// The model a keryx shell will run a flow task's worker on, asked before the dispatch (flow 571).
//
// `spawn_subagent` picks a worker's model from the operator's routing settings (category `subagents`). The task's tier
// reaches it only as `model_class`, a recommendation that counts while that category is `auto`; no caller can name a
// model. A record that names the tier's own model therefore can name one that does no work. This module puts the same
// request to the same resolver over the same facts (`childRoutingFacts`), and rewrites the record to what routing answers.

import { normaliseModelId, type ModelTier, type SessionModelContext } from "../gdskills/model-tier";
import type { TaskTierModel } from "../gdskills/task-tier-model";
import { makeProvider } from "../harness/provider/make-provider";
import { childRoutingFacts } from "../harness/routing/child-routing-facts";
import type { NormalizedRoutingConfig } from "../harness/routing/config";
import type { RoutingDecision } from "../harness/routing/decision";
import { modelRefKey, type ModelClass, type ModelRef } from "../harness/routing/model-class";
import { resolveRoutingDecision } from "../harness/routing/resolver";
import type { RoutingRequest } from "../harness/routing/routing-request";
import { observedWithinAvailabilityWindow } from "../harness/routing/session-catalogue";
import { loadRouting } from "../harness/routing/settings";
import type { FlatPickerProvider } from "../harness/routing/table";
import { readCallerCatalogue } from "../lib/caller-catalogue";
import { envWithSavedApiKeys } from "../lib/shell-config";
import { loadRoutingProviders, sessionRoutingCatalogue } from "./routing-providers";

/** The class a tier is sent as (`model_class`). The flow-orchestrator's `task-lanes.md` states the same mapping. */
export const TIER_MODEL_CLASS: Readonly<Record<ModelTier, ModelClass>> = { light: "light", standard: "standard", deep: "frontier" };

/** A usual worker brief. The dispatcher measures the real one, which only matters to a model with a very small context. */
const REQUIREMENTS: RoutingRequest["requirements"] = { capabilities: ["tools"], inputTokensRequired: 4_096, outputTokensReserved: 4_096 };

export interface SubagentRoutingInput {
  readonly cwd: string;
  /** The session as the shell names it: the dispatcher's baseline. */
  readonly session: SessionModelContext;
  /** What discovery returned; the rows may carry when they were observed. */
  readonly catalog: readonly FlatPickerProvider[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly configDir?: string | undefined;
  /** Reads the shared catalogue again. A caller that asks for several tiers passes one that reads it once. */
  readonly reload?: (() => Promise<readonly FlatPickerProvider[]>) | undefined;
}

export interface RoutedTaskTierModel {
  readonly record: TaskTierModel;
  /** For the operator's eyes only: the record is stored in a tracked file, and an error's text may name local paths. */
  readonly notes: readonly string[];
}

/** The rows a decision rests on. `unread`: no provider answered, so a model missing from them proves nothing. */
interface RoutingRows {
  readonly rows: readonly FlatPickerProvider[];
  readonly unread: boolean;
}

const nameOf = (ref: ModelRef): string => `${ref.providerId}/${ref.modelId}`;
const listsModels = (rows: readonly FlatPickerProvider[]): boolean => rows.some((row) => (row.models ?? []).length > 0);
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The rows a new route may rest on. The dispatcher reloads the shared catalogue before it switches models, so rows a
 * shell handed over that are undated or aged out are replaced by that catalogue. Rows from elsewhere were read just now.
 */
async function rowsToSwitchOn(input: SubagentRoutingInput): Promise<RoutingRows> {
  const now = Date.now();
  const provider = input.session.providerId;
  if (input.catalog.some((row) => observedWithinAvailabilityWindow(row, now))) {
    return { rows: sessionRoutingCatalogue(input.catalog, provider, now), unread: !listsModels(input.catalog) };
  }
  if (readCallerCatalogue(input.env) !== undefined) {
    const reload = input.reload ?? (() => loadRoutingProviders(false));
    const rows = await reload().catch((): readonly FlatPickerProvider[] => []);
    return { rows: sessionRoutingCatalogue(rows, provider), unread: !listsModels(rows) };
  }
  const observedAt = new Date(now).toISOString();
  const rows = input.catalog.map((row) => ({ ...row, observedAt: row.observedAt ?? observedAt }));
  return { rows: sessionRoutingCatalogue(rows, provider, now), unread: !listsModels(rows) };
}

/** The rows for a worker that stays on the session's model. The dispatcher reloads nothing for it, so neither does this. */
function rowsToStayOn(input: SubagentRoutingInput): readonly FlatPickerProvider[] {
  const provider = input.session.providerId;
  return input.catalog.some((row) => row.name === provider) ? input.catalog : [{ name: provider, models: [] }, ...input.catalog];
}

/** `spawn_subagent`'s decision for a worker sent with `modelClass`, or with none. Nothing is dispatched or journaled. */
async function decide(
  input: SubagentRoutingInput,
  config: NormalizedRoutingConfig,
  catalog: readonly FlatPickerProvider[],
): Promise<(modelClass?: ModelClass) => RoutingDecision> {
  const { configDir } = input;
  const env = envWithSavedApiKeys(input.env, configDir);
  const baseline: ModelRef = { providerId: input.session.providerId, modelId: input.session.modelId };
  const facts = await childRoutingFacts({
    session: baseline,
    catalog,
    projectRoot: input.cwd,
    configDir,
    observedAt: new Date().toISOString(),
    describe: (target) =>
      makeProvider(target.providerId, target.modelId, { fetch, env, ...(configDir === undefined ? {} : { configDir }) }).describe(),
  });

  return (modelClass) => {
    const request: RoutingRequest = {
      requestId: `task-tier:${modelClass ?? "none"}`,
      category: "subagents",
      origin: "subagent",
      baseline,
      requirements: REQUIREMENTS,
      // With no class and no classifier to ask, the dispatcher routes by the setting for a failed classification.
      ...(modelClass === undefined ? { classification: { status: "failed" } } : { recommendation: { modelClass, source: "agent" } }),
    };
    return resolveRoutingDecision(request, facts.snapshot(request, config.configDigest), config);
  };
}

/** Why a decision selected nothing. */
function refusal(decision: RoutingDecision): string {
  return decision.status === "blocked" ? decision.reason : decision.status;
}

/** The tier's own model, where discovery placed one: a remark for a reason that names another model. */
function ownModelNote(record: TaskTierModel): string {
  return record.source === "discovered" && record.model !== null ? ` (the tier's own model is "${record.model}")` : "";
}

/** The worker runs on the session's model and is sent without a class. */
function keptOnSession(record: TaskTierModel, session: SessionModelContext, reasonId: string, why: string): TaskTierModel {
  return {
    ...record,
    provider: session.providerId,
    model: session.modelId,
    inherit: true,
    source: "session-fallback",
    reason_id: reasonId,
    reason: `${why}; the task keeps the session's model`,
  };
}

/** The shell would not start the worker at all. */
function refused(record: TaskTierModel, reasonId: string, why: string): TaskTierModel {
  return {
    ...record,
    provider: null,
    model: null,
    inherit: false,
    source: "routing",
    reason_id: reasonId,
    reason: `${why}; the shell will refuse to dispatch the worker until that is fixed (see \`keryx routing list\`)`,
  };
}

/** Default routing: the session's model for every tier, if the shell lets a worker have it. */
async function routeOnBaseline(record: TaskTierModel, input: SubagentRoutingInput, config: NormalizedRoutingConfig): Promise<TaskTierModel> {
  const { session } = input;
  const decision = (await decide(input, config, rowsToStayOn(input)))();
  if (decision.status !== "selected") {
    return refused(record, "routing-refused", `keryx shell's routing refuses the session's model to subagents: ${refusal(decision)}`);
  }
  // The tier's own answer already is the session's model: its reason says more than this one would.
  if (record.inherit || record.model === null || normaliseModelId(record.model) === normaliseModelId(session.modelId)) return record;
  return keptOnSession(
    record,
    session,
    "routing-baseline",
    `keryx shell routes subagents to the session's model whatever their tier${ownModelNote(record)}; ` +
      "`keryx routing set subagents auto`, with models in the routing classes, lets the tier choose",
  );
}

/** Routing that may give the worker another model: the tier is sent as its class. */
async function routeByClass(record: TaskTierModel, input: SubagentRoutingInput, config: NormalizedRoutingConfig): Promise<TaskTierModel> {
  const { session } = input;
  const { mode } = config.categories.subagents;
  const modelClass = TIER_MODEL_CLASS[record.tier];
  const { rows, unread } = await rowsToSwitchOn(input);
  const at = await decide(input, config, rows);
  const decision = at(modelClass);
  if (decision.status === "selected") {
    const chosen = decision.selectedClass === undefined ? "" : `, class ${decision.selectedClass}`;
    return {
      ...record,
      provider: decision.selection.providerId,
      model: decision.selection.modelId,
      inherit: false,
      source: "routing",
      reason_id: "routing-selected",
      reason: `keryx shell routes tier ${record.tier} (model_class ${modelClass}) to "${nameOf(decision.selection)}" (subagents: ${mode}${chosen})${ownModelNote(record)}`,
    };
  }
  // No evidence that the routed model is missing, and the dispatcher reads the catalogue again: not a refusal.
  if (unread) {
    return record.inherit
      ? record
      : keptOnSession(record, session, "discovery-failed", "the provider catalogue could not be read again, so routing has no answer");
  }
  const why = `keryx shell's routing refuses tier ${record.tier} (model_class ${modelClass}): ${refusal(decision)}`;
  // An inherited record is dispatched without a class. Only `auto` reads the class, so only there can that differ.
  if (mode === "auto" && config.classifier.chain.length === 0) {
    const plain = at();
    if (plain.status === "selected" && modelRefKey(plain.selection) === modelRefKey(session)) {
      return keptOnSession(record, session, "routing-class-refused", why);
    }
  }
  return refused(record, "routing-refused", why);
}

/**
 * `record` (the tier's own size class) as the shell's routing will carry it out. `placement` is kept, so the tier's own
 * model stays visible where routing decides otherwise. Never throws.
 */
export async function routeTaskTierModel(record: TaskTierModel, input: SubagentRoutingInput): Promise<RoutedTaskTierModel> {
  let config: NormalizedRoutingConfig;
  try {
    config = loadRouting(input.cwd, input.configDir);
  } catch (error) {
    const what = "the routing settings are invalid";
    return { record: refused(record, "routing-invalid", what), notes: [`${what}: ${messageOf(error)}`] };
  }
  const assignment = config.categories.subagents;
  const route = assignment.mode === "baseline" && assignment.fallbackClass === undefined ? routeOnBaseline : routeByClass;
  try {
    return { record: await route(record, input, config), notes: [] };
  } catch (error) {
    const what = "keryx shell's routing could not be resolved";
    return { record: refused(record, "routing-refused", what), notes: [`${what}: ${messageOf(error)}`] };
  }
}
