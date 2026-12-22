import { OPENAI_CODEX_TYPE } from "../lib/codex-type";
import { loadOAuthGrant } from "../lib/oauth/grants";
import { accountsOfType } from "../lib/provider-accounts";
import { fetchOpenAiCodexModels } from "./subscription-models";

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
 * The `openai-codex`-type accounts that hold a grant, in order (flow 542). The
 * live list is the same for every account of the type, so one account that
 * answers is enough, and an account is only ever asked with its own grant.
 */
export function codexAccountsWithGrant(configDir?: string): string[] {
  return accountsOfType(OPENAI_CODEX_TYPE, configDir).filter((id) => loadOAuthGrant(id, configDir) !== undefined);
}

/**
 * The shell's detected catalogue names a single stale `openai-codex` model; the
 * live `/models` list (what the picker uses) is the only place the current
 * lineup exists. Tier resolution and routing check models against the detected
 * catalogue, so without this the live models are invisible to them.
 */
export function createLiveCodexModels(configDir?: string, deps: LiveCodexModelsDeps = {}): LiveCodexModels {
  const hasGrant =
    deps.hasGrant ?? (() => process.env.NODE_ENV !== "test" && codexAccountsWithGrant(configDir).length > 0);
  const fetchModels =
    deps.fetchModels ??
    (async () => {
      // A grant that is stored but revoked or unrefreshable must not hide a healthy
      // account behind it: ask each in order until one answers live (LOG-R3-W7-F-003).
      // Only a failure that belongs to the account sends the search on: a revoked or
      // unrefreshable grant (`rejected`) or an empty list. A timeout, an unreachable
      // host or an HTTP error would hit every account the same way, so it ends the search
      // (LOG-R4-W1-F-001) instead of costing one more timeout per account.
      let last: { models: readonly string[]; source: string } = { models: [], source: "fallback" };
      for (const account of codexAccountsWithGrant(configDir)) {
        const result = await fetchOpenAiCodexModels(fetch, { account, ...(configDir === undefined ? {} : { configDir }) });
        last = result;
        if (result.source === "live" && result.models.length > 0) return result;
        const kind = result.failure?.kind;
        if (kind !== "rejected" && kind !== "empty") return result;
      }
      return last;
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

/**
 * `detected` with a freshly fetched live Codex list merged in; for one-shot CLI
 * callers that have no shell-lifetime fetch. `configDir` scopes both the fetch
 * (when `live` is not given) and the account lookup of the merge.
 */
export async function withLiveCodexModels(
  detected: readonly DetectedLike[],
  live?: LiveCodexModels,
  configDir?: string,
): Promise<(DetectedLike & { models: readonly string[] })[]> {
  const source = live ?? createLiveCodexModels(configDir);
  await source.start();
  return mergeLiveCodexModels(detected, source.models(), source.observedAt?.(), configDir);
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
  const codexIds = new Set(accountsOfType(OPENAI_CODEX_TYPE, configDir));
  return out.map((d) => (codexIds.has(d.name) ? { ...d, models: live, ...(observedAt === undefined ? {} : { observedAt }) } : d));
}
