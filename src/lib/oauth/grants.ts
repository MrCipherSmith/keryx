// OAuth grants in the existing user-global auth.json (mode 0600).
// Secrets live only in this file. Status/list surfaces never copy them.

//
// Flow 542: a grant is keyed by provider id, so every account of a type keeps its
// own (`oauthGrants["openai-codex-2"]`). The legacy `openai` key is an alias of
// the FIRST ChatGPT account only; JWT metadata enrichment applies to every
// `openai-codex`-type account. Account types come from the leaf
// `../provider-account-records`, never from `provider-accounts` (which imports
// this module), so there is no import cycle.
import { codexTokenMetadata } from "./openai-token";
import { ownAccountRecord, providerTypeOf } from "../provider-account-records";
import { loadShellConfig, noteSavedCredentialEnv, updateShellConfig, withProviderBaseUrl, type ShellConfig } from "../shell-config";
import { OPENAI_CODEX_TYPE as CODEX_TYPE } from "../codex-type";

export type OAuthGrantMethod = "device-code" | "oauth-pkce-loopback";

export interface OAuthGrant {
  method: OAuthGrantMethod;
  access: string;
  accountId?: string;
  refresh?: string;
  /** Epoch milliseconds. Absent when the issuer did not return expires_in. */
  expires?: number;
  obtainedAt: string;
  lastRefreshedAt?: string;
}

const ACCESS_TOKEN_REFRESH_SKEW_MS = 120_000;

/** The pre-subscription key of the first ChatGPT account's grant. */
const LEGACY_CODEX_KEY = "openai";

/**
 * The id a grant operation acts on: the legacy key `openai` is the first ChatGPT
 * account (`openai-codex`); any other id is itself. `openai` is also the API-key
 * provider's type, so this is the one place that reads it as the ChatGPT account.
 */
export function canonicalGrantId(provider: string): string {
  return provider === LEGACY_CODEX_KEY ? CODEX_TYPE : provider;
}

/**
 * Whether `provider` is the FIRST `openai-codex` account in `config`, the only
 * one the legacy `openai` key belongs to. The one body of this rule: the loader,
 * the guarded write and the delete all decide it here, over a config they hold.
 */
function isFirstCodexIn(config: ShellConfig, provider: string): boolean {
  return provider === CODEX_TYPE && (ownAccountRecord(config.providerAccounts, provider)?.type ?? provider) === CODEX_TYPE;
}

/** `provider`'s stored grant in `config`, the first ChatGPT account's legacy key included; read from `config` alone. */
function storedGrantIn(config: ShellConfig, provider: string): OAuthGrant | undefined {
  const grants = config.oauthGrants;
  if (grants === undefined) return undefined;
  const own = Object.hasOwn(grants, provider) ? grants[provider] : undefined;
  if (own !== undefined) return own;
  return isFirstCodexIn(config, provider) ? grants[LEGACY_CODEX_KEY] : undefined;
}

/** Whether `provider`'s grant is a ChatGPT token whose JWT carries the account id and expiry. */
function isCodexGrant(provider: string, dir?: string): boolean {
  return provider === LEGACY_CODEX_KEY || providerTypeOf(provider, dir) === CODEX_TYPE;
}

export function loadOAuthGrant(provider: string, dir?: string): OAuthGrant | undefined {
  const grant = storedGrantIn(loadShellConfig(dir), provider);
  if (grant === undefined || typeof grant.access !== "string" || grant.access.length === 0) {
    return undefined;
  }
  if (grant.method !== "device-code" && grant.method !== "oauth-pkce-loopback") {
    return undefined;
  }
  if (isCodexGrant(provider, dir)) {
    const metadata = codexTokenMetadata(grant.access);
    return { ...grant,
      ...(grant.accountId === undefined && metadata.accountId !== undefined ? {accountId: metadata.accountId} : {}),
      ...(grant.expires === undefined && metadata.expiresAt !== undefined ? {expires: metadata.expiresAt} : {}) };
  }
  return grant;
}

// Both apply their one-provider change to auth.json as it is at write time
// (`updateShellConfig`), never to a map read earlier: a refresh in one session
// and any settings write in another used to put a spent refresh token back.
export function saveOAuthGrant(provider: string, grant: OAuthGrant, dir?: string): void {
  updateShellConfig((current) => ({ ...current, oauthGrants: { ...(current.oauthGrants ?? {}), [provider]: grant } }), dir);
}

/** What a guarded grant write must find in auth.json at write time before it writes. */
export interface OAuthGrantWriteGuard {
  /** `provider` is a further account: its `providerAccounts` record must still exist. */
  account?: boolean;
  /** The stored grant must still hold these tokens: the one a refresh started from. */
  expected?: Pick<OAuthGrant, "access" | "refresh">;
  /** An endpoint saved under `provider` in the same write (the Copilot plan endpoint). */
  baseUrl?: string;
  /**
   * A new device login: drop the account record's own API key in the same write,
   * so the grant just obtained is the credential and not shadowed by the key
   * (`accountCredential` reads a stored key first).
   */
  replaceApiKey?: boolean;
}

export type OAuthGrantWriteOutcome = "saved" | "account-removed" | "grant-changed" | "failed";

/**
 * Save `provider`'s grant, and `guard.baseUrl` with it, in ONE write that runs
 * only when auth.json at write time still passes `guard`. A device login or a
 * refresh awaits the vendor for seconds to minutes; the account may be removed
 * or logged out meanwhile, and an unconditional write would put its credential
 * back with no record — where the next account given the same id adopts it.
 */
export function saveOAuthGrantIf(
  provider: string,
  grant: OAuthGrant,
  guard: OAuthGrantWriteGuard,
  dir?: string,
): OAuthGrantWriteOutcome {
  let refused: "account-removed" | "grant-changed" | undefined;
  const outcome = updateShellConfig((current) => {
    refused = undefined;
    if (guard.account === true && ownAccountRecord(current.providerAccounts, provider) === undefined) {
      refused = "account-removed";
      return undefined;
    }
    if (guard.expected !== undefined) {
      const stored = storedGrantIn(current, provider);
      if (stored?.access !== guard.expected.access || stored.refresh !== guard.expected.refresh) {
        refused = "grant-changed";
        return undefined;
      }
    }
    let next: ShellConfig = { ...current, oauthGrants: { ...(current.oauthGrants ?? {}), [provider]: grant } };
    const record = ownAccountRecord(current.providerAccounts, provider);
    if (guard.replaceApiKey === true && record?.apiKey !== undefined) {
      const { apiKey: _replaced, ...rest } = record;
      next = { ...next, providerAccounts: { ...current.providerAccounts, [provider]: rest } };
    }
    return guard.baseUrl !== undefined ? withProviderBaseUrl(next, provider, guard.baseUrl) : next;
  }, dir);
  if (refused !== undefined) return refused;
  return outcome === "failed" ? "failed" : "saved";
}

export function deleteOAuthGrant(provider: string, dir?: string): void {
  updateShellConfig((current) => {
    const existing = { ...(current.oauthGrants ?? {}) };
    const withLegacy = isFirstCodexIn(current, provider);
    if (existing[provider] === undefined && !(withLegacy && existing[LEGACY_CODEX_KEY] !== undefined)) {
      return undefined;
    }
    delete existing[provider];
    if (withLegacy) delete existing[LEGACY_CODEX_KEY];
    return { ...current, oauthGrants: existing };
  }, dir);
}

export function listOAuthGrantProviders(dir?: string): string[] {
  const grants = loadShellConfig(dir).oauthGrants ?? {};
  return [...new Set(Object.keys(grants).map((name) => name === LEGACY_CODEX_KEY ? CODEX_TYPE : name))]
    .filter((name) => loadOAuthGrant(name, dir) !== undefined).sort();
}

/** Public metadata for `keryx auth status`. Never includes token values. */
export function oauthGrantStatus(
  provider: string,
  dir?: string,
  now: () => number = Date.now,
): { provider: string; method: OAuthGrantMethod; state: "active" | "expired"; expiresAt?: string; refreshable: boolean } | undefined {
  const grant = loadOAuthGrant(provider, dir);
  if (grant === undefined) {
    return undefined;
  }
  const expired = grant.expires !== undefined && grant.expires - now() <= 0;
  return {
    provider,
    method: grant.method,
    state: expired ? "expired" : "active",
    ...(grant.expires !== undefined ? { expiresAt: new Date(grant.expires).toISOString() } : {}),
    refreshable: typeof grant.refresh === "string" && grant.refresh.length > 0,
  };
}

export function oauthAccessToken(provider: string, dir?: string): string | undefined {
  const grant = loadOAuthGrant(provider, dir);
  return grant?.access;
}

export function grantNeedsRefresh(grant: OAuthGrant, now: () => number = Date.now): boolean {
  if (grant.refresh === undefined || grant.refresh.length === 0) {
    return false;
  }
  if (grant.expires === undefined) {
    return false;
  }
  return grant.expires - now() <= ACCESS_TOKEN_REFRESH_SKEW_MS;
}

// The FIRST account of each type only. A further account's token reaches its
// provider through `accountCredentialEnv`, never through the env: one env slot
// per type cannot hold two accounts, and every child process inherits the env.
const OAUTH_ENV_KEYS: ReadonlyArray<{ provider: string; envKey: string }> = [
  { provider: "grok", envKey: "XAI_API_KEY" },
  { provider: "github-copilot", envKey: "GITHUB_COPILOT_TOKEN" },
];

/** The env var an OAuth grant for `provider` is copied onto (`envWithOAuthAccess`), if any. */
export function oauthEnvKeyFor(provider: string): string | undefined {
  return OAUTH_ENV_KEYS.find((entry) => entry.provider === provider)?.envKey;
}

/**
 * Copy OAuth access tokens into an env map under the provider's API-key name
 * so existing Bearer construction works. Does not overwrite a non-empty env
 * var. Does not copy ChatGPT OAuth onto OPENAI_API_KEY (that token is not a
 * platform key).
 */
export function envWithOAuthAccess(
  env: Record<string, string | undefined> = process.env,
  dir?: string,
): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = { ...env };
  for (const { provider, envKey } of OAUTH_ENV_KEYS) {
    const current = merged[envKey];
    if (typeof current === "string" && current.length > 0) {
      continue;
    }
    const access = oauthAccessToken(provider, dir);
    if (access !== undefined) {
      merged[envKey] = access;
    }
  }
  return merged;
}

/** Load OAuth access tokens into `process.env` without overwriting existing vars. */
export function applyOAuthAccessToEnv(dir?: string): string[] {
  const applied: string[] = [];
  const merged = envWithOAuthAccess(process.env, dir);
  for (const { envKey } of OAUTH_ENV_KEYS) {
    const value = merged[envKey];
    const current = process.env[envKey];
    if (typeof value === "string" && value.length > 0 && (current === undefined || current.length === 0)) {
      process.env[envKey] = value;
      applied.push(envKey);
    }
  }
  noteSavedCredentialEnv(applied);
  return applied;
}

export function grantFromTokens(
  method: OAuthGrantMethod,
  tokens: { accessToken: string; refreshToken?: string; expiresInSeconds?: number; accountId?: string; expiresAt?: number },
  now: () => number = Date.now,
): OAuthGrant {
  const obtainedAt = new Date(now()).toISOString();
  return {
    method,
    access: tokens.accessToken,
    ...(tokens.refreshToken !== undefined ? { refresh: tokens.refreshToken } : {}),
    ...(tokens.expiresInSeconds !== undefined ? { expires: now() + tokens.expiresInSeconds * 1000 } : {}),
    ...(tokens.accountId !== undefined ? { accountId: tokens.accountId } : {}),
    ...(tokens.expiresInSeconds === undefined && tokens.expiresAt !== undefined ? { expires: tokens.expiresAt } : {}),
    obtainedAt,
  };
}
