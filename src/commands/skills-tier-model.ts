// `keryx skills tier-model`: the model a flow task's tier means on this host
// (flow 571, AC3 and AC4). A thin shell around `resolveTaskTierModel`: it reads
// the session, the host, the project setting and, only where a discovered model
// can be dispatched, the provider catalogue. `taskTierModelHere` is the same
// thing for a caller inside keryx (`keryx flow task plan`).

import { readClaudeSubagentAliasesConfig } from "../agents/service";
import { MODEL_TIERS, parseModelTier, type DiscoveredProvider, type ModelTier, type SessionModelContext } from "../gdskills/model-tier";
import { resolveTaskTierModel, TASK_TIER_HOSTS, type TaskTierHost, type TaskTierModel } from "../gdskills/task-tier-model";
import { isFreeVariantModelId, isNonChatModelId, loadRankHints } from "../harness/routing/model-profile";
import { optionValue, rejectUnknownFlags } from "../lib/args";
import { resolveCallerSession } from "../lib/caller-session";
import { detectReviewHost } from "../review/host-profile";
import { discoverSessionCatalogue, readCatalogueFile } from "./session-catalogue";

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
 * The models a worker can be given without the operator naming them: the routing table's own rule, since a size word
 * says nothing about the kind of model (`text-embedding-3-large` is large and cannot do a task).
 */
function dispatchable(catalog: readonly DiscoveredProvider[]): DiscoveredProvider[] {
  return catalog.map((row) => ({ ...row, models: row.models.filter((id) => !isNonChatModelId(id) && !isFreeVariantModelId(id)) }));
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
      catalog = dispatchable(catalog);
    } catch (error) {
      discoveryError = error instanceof Error ? error.message : String(error);
    }
  }
  const hints = loadRankHints(session.providerId, input.configDir);
  return { record: resolveTaskTierModel({ tier: input.tier, session, host, catalog, hints, discoveryError }), notes: [] };
}

export function printTierModelHelp(): void {
  console.log(`keryx skills tier-model

The model a flow task's tier means here. Tiers are absolute: deep is the largest size
class of the session's provider, standard the middle one, light the smallest, whatever
the session runs on; inside a class the newest generation of a family wins. In Claude
Code the answer is the host's own word (opus, sonnet, haiku). Reads only.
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

When nothing can be resolved the record keeps the session's model and names the reason.

Exit codes: 0 for every resolution, that one included; 1 the arguments or the --catalog
file are refused.
`);
}

function printRecord(record: TaskTierModel): void {
  console.log("# skills tier-model");
  console.log("");
  console.log(`tier: ${record.tier}`);
  console.log(`host: ${record.host}`);
  console.log(`provider: ${record.provider ?? "none named"}`);
  console.log(`model: ${record.model ?? "none named"}${record.inherit ? " (inherited from the session)" : ""}`);
  console.log(`source: ${record.source}`);
  console.log(`reason: ${record.reason_id}: ${record.reason}`);
  if (record.placement !== null) {
    const placed = MODEL_TIERS.map((tier) => `${tier}=${record.placement?.tiers[tier] ?? "the session's model"}`);
    console.log(`placement: ${placed.join(" ")}`);
  }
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
    for (const line of notes) console.error(`note: ${line}`);
    if (args.includes("--json")) console.log(JSON.stringify(record, null, 2));
    else printRecord(record);
  } catch (error) {
    console.error(`keryx skills tier-model: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
