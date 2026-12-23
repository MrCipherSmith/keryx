// The provider catalogue a tier is resolved against: read from a file the caller
// names, or discovered for the session. Shared by `keryx review tier` and
// `keryx skills tier-model`, which resolve tiers by different rules over the same list.

import type { DiscoveredProvider, SessionModelContext } from "../gdskills/model-tier";
import { CATALOG_FETCH_TIMEOUT_MS } from "../harness/provider-catalog";
import { hasCredential } from "../harness/provider/single-turn";
import { readCallerCatalogue } from "../lib/caller-catalogue";
import { OPENAI_CODEX_TYPE } from "../lib/codex-type";
import { providerTypeOf } from "../lib/provider-accounts";
import { envWithSavedApiKeys } from "../lib/shell-config";
import { deskReviewRoutingRoot } from "../review/autonomous-profile";
import { withLiveCodexModels } from "./live-codex-models";
import { detectProviders } from "./select";

/**
 * True when this process plans dispatches for a `keryx acp` session and so reads that session's catalogue: the server
 * routes the session's reviewers from the shared provider catalogue, and a plan built from another one can name a
 * model the dispatcher will not select. A detached Desktop worker keeps its own.
 */
export function readsHostCatalogue(env: NodeJS.ProcessEnv = process.env): boolean {
  return deskReviewRoutingRoot(env) === undefined
    && ((env.KERYX_REVIEW_SESSION_ID ?? "") !== "" || readCallerCatalogue(env) !== undefined);
}

/** The catalogue in `file` (`-` is stdin). Throws, naming `--catalog`, when it cannot be read or has another shape. */
export async function readCatalogueFile(file: string): Promise<readonly DiscoveredProvider[]> {
  // The two guards below name the flag, the file and the shape. These two
  // reads are the likelier operator mistakes — a typo'd path and a file that
  // is not JSON — and unguarded they surfaced as `ENOENT: no such file or
  // directory` and `JSON Parse error: Unexpected identifier`, neither of which
  // mentions `--catalog`. Exiting non-zero on bad caller input is right; doing
  // it without naming what the caller passed is not.
  let raw: string;
  try {
    raw = file === "-" ? await Bun.stdin.text() : await Bun.file(file).text();
  } catch (error) {
    // eslint-disable-next-line preserve-caught-error -- Preserve the sanitized public diagnostic without exposing the raw caught value or stack.
    throw new Error(
      `--catalog ${file} could not be read: ${error instanceof Error ? error.message : String(error)}. ` +
        `Pass a readable file containing \`[{"name": "<provider>", "models": ["<id>", …]}]\` — the shape \`detectProviders()\` returns — or \`--catalog -\` to read it from stdin.`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    // eslint-disable-next-line preserve-caught-error -- Preserve the sanitized public diagnostic without exposing the raw caught value or stack.
    throw new Error(
      `--catalog ${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}. ` +
        `Expected \`[{"name": "<provider>", "models": ["<id>", …]}]\` — the shape \`detectProviders()\` returns.`,
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error(
      `--catalog ${file} is not an array of detected providers. Pass \`[{"name": "<provider>", "models": ["<id>", …]}]\` — the shape \`detectProviders()\` returns.`,
    );
  }
  for (const entry of parsed) {
    const provider = entry as Partial<DiscoveredProvider>;
    if (typeof provider?.name !== "string" || !Array.isArray(provider.models)) {
      throw new Error(
        `--catalog ${file} carries an entry with no \`name\` string and \`models\` array. A half-read catalogue would starve discovery and report the fallback as if the environment had been consulted.`,
      );
    }
  }
  return parsed as DiscoveredProvider[];
}

/**
 * `env` picks the source: a handed-over file, the shared catalogue of a `keryx acp` session, or live detection. The other
 * two serve live detection only. The shared catalogue is loaded with this process's own environment, the default config
 * directory and its own timeouts, whatever is passed here.
 */
export interface DiscoverCatalogueOptions {
  readonly configDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  /** How long one `detectProviders` probe may take. */
  readonly timeoutMs?: number | undefined;
}

/** What the session's host handed over, or what live detection reports. Empty when the session names nothing. */
export async function discoverSessionCatalogue(
  session: SessionModelContext,
  options: DiscoverCatalogueOptions = {},
): Promise<readonly DiscoveredProvider[]> {
  if (session.providerId === "" || session.modelId === "") {
    return [];
  }
  const { configDir } = options;
  const processEnv = options.env ?? process.env;
  // `keryx shell` routes from a list it holds in memory and hands it over as a file (`caller-catalogue.ts`).
  const handed = deskReviewRoutingRoot(processEnv) === undefined ? readCallerCatalogue(processEnv) : undefined;
  if (handed !== undefined) return handed.map(row => ({ ...row, models: [...(row.models ?? [])] }));
  if (readsHostCatalogue(processEnv)) {
    // Loaded on demand: only a command inside a keryx acp session reads the shared catalogue.
    const { loadRoutingProviders, sessionRoutingCatalogue } = await import("./routing-providers");
    return sessionRoutingCatalogue(await loadRoutingProviders(false), session.providerId)
      .map(row => ({ ...row, models: [...(row.models ?? [])] }));
  }
  const env = envWithSavedApiKeys(processEnv, configDir);
  const timeoutMs = options.timeoutMs ?? CATALOG_FETCH_TIMEOUT_MS;
  const detected = await detectProviders({
    // `detectProviders`' Ollama probe has no timeout of its own: a listener that accepts and never answers would hold the command.
    fetch: ((input: string | URL | Request, init?: RequestInit) =>
      globalThis.fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) })) as typeof fetch,
    env,
    ...(configDir === undefined ? {} : { configDir }),
  });
  // Anthropic rows (the first account and every further one) only with their own key.
  const catalog = detected.filter(d => providerTypeOf(d.name, configDir) !== "anthropic" || hasCredential(d.name, env, configDir));
  // A Desktop coordinator already authenticated on its own model. Its router
  // still checks credentials, capabilities and project policy for every request.
  if (deskReviewRoutingRoot(processEnv) && providerTypeOf(session.providerId, configDir) === OPENAI_CODEX_TYPE &&
      !catalog.some(entry => entry.name === session.providerId) && hasCredential(session.providerId, env, configDir)) {
    return await withLiveCodexModels([...catalog, { name: session.providerId }], undefined, configDir);
  }
  return await withLiveCodexModels(catalog, undefined, configDir);
}
