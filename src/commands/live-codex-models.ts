import { loadOAuthGrant } from "../lib/oauth/grants";
import { accountsOfType, listProviderAccounts } from "../lib/provider-accounts";
import { fetchOpenAiCodexModels } from "./subscription-models";

const CODEX_TYPE = "openai-codex";

interface DetectedLike {
  readonly name: string;
  readonly models?: readonly string[];
  readonly observedAt?: string;
}

export interface LiveCodexModels {
  /** Fetches once; never throws, never blocks the shell. Failure keeps the curated list. */
  start(): Promise<void>;
  /** The live list, or undefined while unfetched or after a failure. */
  models(): readonly string[] | undefined;
  /** Timestamp of the successful live response; never refreshed by merging. */
  observedAt?(): string | undefined;
}

export interface LiveCodexModelsDeps {
  hasGrant?: () => boolean;
  fetchModels?: () => Promise<{ models: readonly string[]; source: string }>;
}

/**
 * The first `openai-codex`-type account that holds a grant (flow 542). The live
 * list is the same for every account of the type, so one signed-in account is
 * enough, and an account is only ever asked with its own grant.
 */
function codexAccountWithGrant(configDir?: string): string | undefined {
  return accountsOfType(CODEX_TYPE, configDir).find((id) => loadOAuthGrant(id, configDir) !== undefined);
}

/**
 * The shell's detected catalogue names a single stale `openai-codex` model; the
 * live `/models` list (what the picker uses) is the only place the current
 * lineup exists. Tier resolution and routing check models against the detected
 * catalogue, so without this the live models are invisible to them.
 */
export function createLiveCodexModels(configDir?: string, deps: LiveCodexModelsDeps = {}): LiveCodexModels {
  const hasGrant =
    deps.hasGrant ?? (() => process.env.NODE_ENV !== "test" && codexAccountWithGrant(configDir) !== undefined);
  const fetchModels =
    deps.fetchModels ??
    (async () => {
      const account = codexAccountWithGrant(configDir);
      if (account === undefined) return { models: [], source: "fallback" };
      return fetchOpenAiCodexModels(fetch, { account, ...(configDir === undefined ? {} : { configDir }) });
    });
  let live: readonly string[] | undefined;
  let observedAt: string | undefined;
  let started: Promise<void> | undefined;
  async function discover() {
    try {
      if (!hasGrant()) return;
      const result = await fetchModels();
      if (result.source === "live" && result.models.length > 0) {
        live = [...result.models];
        observedAt = new Date().toISOString();
      }
    } catch {
      // keep the curated list
    }
  }
  return {
    start: () => (started ??= discover()),
    models: () => live,
    observedAt: () => observedAt,
  };
}

let shared: LiveCodexModels | undefined;

/** The process-wide instance; the first call starts the fetch in the background. */
export function startLiveCodexModels(): LiveCodexModels {
  if (shared === undefined) {
    shared = createLiveCodexModels();
    void shared.start();
  }
  return shared;
}

/** `detected` with a freshly fetched live Codex list merged in; for one-shot CLI callers that have no shell-lifetime fetch. */
export async function withLiveCodexModels(
  detected: readonly DetectedLike[],
  live: LiveCodexModels = createLiveCodexModels(),
): Promise<(DetectedLike & { models: readonly string[] })[]> {
  await live.start();
  return mergeLiveCodexModels(detected, live.models(), live.observedAt?.());
}

/**
 * `detected` with the live Codex list replacing the curated one in every row whose
 * type is `openai-codex` — the first account and each further one (flow 542);
 * the provider set itself is never widened. `configDir` scopes the account lookup.
 */
export function mergeLiveCodexModels(
  detected: readonly DetectedLike[],
  live: readonly string[] | undefined,
  observedAt?: string,
  configDir?: string,
): (DetectedLike & { models: readonly string[] })[] {
  const out = detected.map((d) => ({ ...d, models: d.models ?? [] }));
  if (live === undefined || live.length === 0) return out;
  const codexIds = new Set([
    CODEX_TYPE,
    ...listProviderAccounts(configDir).filter((account) => account.type === CODEX_TYPE).map((account) => account.id),
  ]);
  return out.map((d) => (codexIds.has(d.name) ? { ...d, models: live, ...(observedAt === undefined ? {} : { observedAt }) } : d));
}
