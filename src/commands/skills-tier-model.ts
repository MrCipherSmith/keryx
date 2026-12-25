// `keryx skills tier-model`: the model a flow task's tier means on this host
// (flow 571, AC3 and AC4). A thin shell around `resolveTaskTierModel`: it reads
// the session, the host, the project setting and, only where a discovered model
// can be dispatched, the provider catalogue and the routing settings the shell
// dispatches its subagents by. `taskTierModelHere` is the same
// thing for a caller inside keryx (`keryx flow task plan`).

import { readClaudeSubagentAliasesConfig } from "../agents/service";
import { MODEL_TIERS, normaliseModelId, parseModelTier, type DiscoveredProvider, type ModelTier, type SessionModelContext } from "../gdskills/model-tier";
import { resolveTaskTierModel, TASK_TIER_HOSTS, type TaskTierHost, type TaskTierModel } from "../gdskills/task-tier-model";
import { isFreeVariantModelId, isModelDerivable, isNonChatModelId, loadModelProfiles, rankHintsWithOperatorTiers, type ModelProfile } from "../harness/routing/model-profile";
import type { FlatPickerProvider } from "../harness/routing/table";
import { optionValue, rejectUnknownFlags } from "../lib/args";
import { resolveCallerSession } from "../lib/caller-session";
import { printError, printErrorLine, printLine } from "../lib/terminal-print";
import { detectReviewHost } from "../review/host-profile";
import { discoverSessionCatalogue, readCatalogueFile } from "./session-catalogue";
import { routeTaskTierModel } from "./subagent-routing";

type Env = Readonly<Record<string, string | undefined>>;

const VALUE_FLAGS = ["--tier", "--session-provider", "--session-model", "--host", "--catalog"] as const;
const FLAGS = [...VALUE_FLAGS, "--json", "--help"] as const;

export interface TaskTierModelHereInput {
  readonly tier: ModelTier;
  /** Project root holding `.metaproject`; the working directory by default. */
  readonly cwd?: string;
  readonly env?: Env;
  /** The session, when the caller knows it better than the environment does. */
  readonly session?: SessionModelContext;
  /** The host, when the caller knows it; detected from `env` otherwise. */
  readonly host?: TaskTierHost;
  /** Reads the catalogue; live provider detection by default. */
  readonly discover?: (session: SessionModelContext) => Promise<readonly DiscoveredProvider[]>;
  readonly configDir?: string;
  /** Reads the shared catalogue again when the rows at hand are too old to switch models on (keryx shell only). */
  readonly reload?: () => Promise<readonly FlatPickerProvider[]>;
}

export interface TaskTierModelHere {
  readonly record: TaskTierModel;
  /** Things the operator should see that are not part of the record, such as an unreadable setting. */
  readonly notes: readonly string[];
}

/**
 * The host a worker would be dispatched from. The session variables are no evidence:
 * they name a session, and an operator may export them on any host. Every command a
 * keryx shell runs carries its own marker; a caller inside the shell process passes `host`.
 */
export function detectTaskTierHost(env: Env = process.env): TaskTierHost {
  const host = detectReviewHost(env);
  return host === "claude-code" || host === "keryx-shell" ? host : "other";
}

/**
 * The stored profiles of `providerId`, by normalised model id. The session, the catalogue and the store each carry their
 * own spelling, and tiers are resolved without regard to case, so the store is read that way too.
 * Where it holds one model under two spellings, the one the operator set a tier on counts, then one that says the model
 * cannot chat.
 */
function profilesOf(providerId: string, configDir?: string): ReadonlyMap<string, ModelProfile> {
  try {
    const own = Object.values(loadModelProfiles(configDir)).filter((p) => normaliseModelId(p.providerId) === normaliseModelId(providerId));
    const weight = (p: ModelProfile): number => (p.strengthTier.source === "operator" ? 2 : p.chatCapable ? 0 : 1);
    return new Map(own.sort((a, b) => weight(a) - weight(b)).map((p) => [normaliseModelId(p.modelId), { ...p, providerId }]));
  } catch {
    // An unreadable store holds no pins and no profiles; the names still decide.
    return new Map();
  }
}

/**
 * Which of the session provider's models a worker can be given. A size word says nothing about the kind of model
 * (`text-embedding-3-large` is large and cannot do a task), so the routing table's rule applies: no non-chat model, by
 * its id or its stored profile, and no `:free` variant. A tier the operator set on a model names it, and it stays.
 */
function eligibleModels(profiles: ReadonlyMap<string, ModelProfile>): (modelId: string) => boolean {
  return (modelId) => {
    const profile = profiles.get(normaliseModelId(modelId));
    if (profile?.strengthTier.source === "operator") return true;
    return !isNonChatModelId(modelId) && !isFreeVariantModelId(modelId) && (profile === undefined || isModelDerivable(profile));
  };
}

/** Resolve `tier` for the session and host this process runs in. A failed discovery is a reason in the record, never a throw. */
export async function taskTierModelHere(input: TaskTierModelHereInput): Promise<TaskTierModelHere> {
  const env = input.env ?? process.env;
  const host = input.host ?? detectTaskTierHost(env);
  const session = input.session ?? resolveCallerSession({ env });

  if (host === "claude-code") {
    const aliases = await readClaudeSubagentAliasesConfig(input.cwd ?? process.cwd()).catch(() => ({
      enabled: true,
      note: "the claudeSubagentAliases setting could not be read; aliases stayed enabled",
    }));
    return {
      record: resolveTaskTierModel({ tier: input.tier, session, host, claudeSubagentAliases: aliases.enabled }),
      notes: aliases.note === undefined ? [] : [aliases.note],
    };
  }

  let catalog: readonly DiscoveredProvider[] = [];
  let discoveryError: string | undefined;
  if (host === "keryx-shell" && session.providerId !== "" && session.modelId !== "") {
    try {
      catalog = await (input.discover ?? ((s) => discoverSessionCatalogue(s, { env, configDir: input.configDir })))(session);
    } catch (error) {
      discoveryError = error instanceof Error ? error.message : String(error);
    }
  }
  // A shared catalogue gets an empty row in the session's spelling when it lists the provider in another; the row with models counts.
  catalog = [...catalog.filter((row) => row.models.length > 0), ...catalog.filter((row) => row.models.length === 0)];
  const profiles = profilesOf(session.providerId, input.configDir);
  const hints = rankHintsWithOperatorTiers(session.providerId, Object.fromEntries(profiles));
  const eligible = eligibleModels(profiles);
  const record = resolveTaskTierModel({ tier: input.tier, session, host, catalog, hints, eligible, discoveryError });
  if (host !== "keryx-shell" || session.providerId === "" || session.modelId === "") return { record, notes: [] };
  // The shell's dispatcher, not the tier, has the last word on the worker's model: record what it will use.
  const cwd = input.cwd ?? process.cwd();
  return routeTaskTierModel(record, { cwd, session, catalog, env, configDir: input.configDir, reload: input.reload });
}

export function printTierModelHelp(): void {
  console.log(`keryx skills tier-model

The model a flow task's tier means here. Tiers are absolute: deep is the largest size
class of the session's provider, standard the middle one, light the smallest, whatever
the session runs on; inside a class the newest generation of a family wins. In Claude
Code the answer is the host's own word (opus, sonnet, haiku). In keryx shell the routing
settings for \`subagents\` decide, and the answer is the model they give the tier: the
session's own unless they say otherwise (\`keryx routing list\`). Reads only.
(\`keryx review tier\` is the reviewer's rule, relative to the session's model.)

Usage:
  keryx skills tier-model --tier light|standard|deep
      [--session-provider <id> --session-model <id>] [--host claude-code|keryx-shell|other]
      [--catalog <file|->] [--json]

  --session-provider, --session-model   The session; KERYX_SESSION_PROVIDER/_MODEL by default.
  --host      Where the worker is dispatched from; detected by default. A session named by
              hand outside keryx shell needs --host keryx-shell to be resolved.
  --catalog   [{"name": "<provider>", "models": ["<id>", ...]}] instead of live detection.
              Used only for the keryx-shell host (Claude Code takes no other model names),
              but a file that cannot be read is refused on every host.
  --json      The record as JSON.

Embedding, image, speech and other non-chat models and :free variants take no tier, unless
the operator set one with \`keryx routing profile set --tier\` or the session runs on it.
When nothing can be resolved the record keeps the session's model and names the reason.

Exit codes: 0 for every resolution, that one included; 1 the arguments or the --catalog
file are refused.
`);
}

function printRecord(record: TaskTierModel): void {
  console.log("# skills tier-model");
  console.log("");
  printLine(`tier: ${record.tier}`);
  printLine(`host: ${record.host}`);
  printLine(`provider: ${record.provider ?? "none named"}`);
  printLine(`model: ${record.model ?? "none named"}${record.inherit ? " (inherited from the session)" : ""}`);
  printLine(`source: ${record.source}`);
  printLine(`reason: ${record.reason_id}: ${record.reason}`);
  if (record.placement !== null) {
    const placed = MODEL_TIERS.map((tier) => `${tier}=${record.placement?.tiers[tier] ?? "the session's model"}`);
    printLine(`placement: ${placed.join(" ")}`);
  }
  if (record.excluded.length > 0) printLine(`set aside: ${record.excluded.join(" ")}`);
}

export async function skillsTierModelCommand(args: string[], env: Env = process.env): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    printTierModelHelp();
    return;
  }
  try {
    // `--catalog -` is stdin; the bare dash would be judged as a short flag.
    const judged = args.map((arg, i) => (arg === "-" && args[i - 1] === "--catalog" ? "stdin" : arg));
    rejectUnknownFlags(judged, FLAGS, "skills tier-model", { valueFlags: [...VALUE_FLAGS], shortFlags: true });
    for (const flag of VALUE_FLAGS) {
      const given = args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
      if (given && (optionValue(args, flag) ?? "") === "") throw new Error(`${flag} requires a value.`);
    }
    const tier = parseModelTier(optionValue(args, "--tier"));
    if (tier === undefined) throw new Error(`--tier takes one of ${MODEL_TIERS.join(", ")}.`);
    const hostFlag = optionValue(args, "--host");
    const host = TASK_TIER_HOSTS.find((known) => known === hostFlag);
    if (hostFlag !== undefined && host === undefined) throw new Error(`--host takes one of ${TASK_TIER_HOSTS.join(", ")}.`);

    const session = resolveCallerSession({
      flagProvider: optionValue(args, "--session-provider"),
      flagModel: optionValue(args, "--session-model"),
      env,
    });
    // Read up front, so a file the caller got wrong is refused instead of recorded as failed discovery.
    const file = optionValue(args, "--catalog");
    const supplied = file === undefined ? undefined : await readCatalogueFile(file);

    const { record, notes } = await taskTierModelHere({
      tier,
      env,
      session,
      ...(host === undefined ? {} : { host }),
      ...(supplied === undefined ? {} : { discover: async () => supplied }),
    });
    for (const line of notes) printErrorLine(`note: ${line}`);
    if (args.includes("--json")) console.log(JSON.stringify(record, null, 2));
    else printRecord(record);
  } catch (error) {
    printError(error, { before: ["keryx skills tier-model: "] });
    process.exitCode = 1;
  }
}
