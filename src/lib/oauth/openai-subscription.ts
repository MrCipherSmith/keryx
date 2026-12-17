import { resolve, join } from "node:path";
import { keryxConfigDir } from "../config-dir";
import { withFileLock } from "../fs";
import { isFurtherAccount } from "../provider-account-records";
import type { OAuthFetch } from "./device-code";
import { OPENAI_CODEX_TYPE } from "../codex-type";
import { loadOAuthGrant, saveOAuthGrantIf, type OAuthGrant } from "./grants";
import { OPENAI_CODEX_CLIENT_ID, OPENAI_CODEX_ISSUER } from "./openai-codex";
import { codexTokenMetadata } from "./openai-token";
export interface OpenAiCodexGrantInput {
  configDir?: string;
  /** The `openai-codex`-type account whose grant is used (flow 542); defaults to the first account. */
  account?: string;
  fetch: OAuthFetch;
  signal?: AbortSignal;
  now?: () => number;
  forceRefresh?: boolean;
}
const FIRST_ACCOUNT = OPENAI_CODEX_TYPE;
/** An account id is a provider id (`openai-codex-2`); it also names a lock file, so nothing else is accepted. */
const ACCOUNT_ID = /^[a-z0-9][a-z0-9._-]*$/i;
/** In-flight refreshes, keyed by config dir AND account: two accounts never share one. */
const refreshes = new Map<string, Promise<OAuthGrant>>();
class SubscriptionAuthError extends Error {
}
/**
 * A further ChatGPT account was removed while its token refresh was in flight;
 * nothing was written. It names no login command: the id no longer exists.
 */
export class CodexAccountRemovedError extends SubscriptionAuthError {
  constructor(account: string) {
    super(`ChatGPT subscription: ${account} was removed during token refresh; nothing was saved.`);
  }
}
function failure(detail: string, account: string = FIRST_ACCOUNT): Error {
  return new SubscriptionAuthError(`ChatGPT subscription: ${detail}. Run \`keryx auth login ${account}\`.`);
}
function accountOf(input: OpenAiCodexGrantInput): string {
  const account = input.account ?? FIRST_ACCOUNT;
  if (!ACCOUNT_ID.test(account)) throw failure("invalid account id");
  return account;
}
/** The first account keeps the historical lock name, so an older keryx still excludes it. */
function refreshLockName(account: string): string {
  return account === FIRST_ACCOUNT ? ".openai-codex-refresh.lock" : `.openai-codex-refresh.${account}.lock`;
}
function enrich(grant: OAuthGrant): OAuthGrant {
  const metadata = codexTokenMetadata(grant.access);
  return { ...grant, ...(grant.accountId === undefined && metadata.accountId !== undefined ? { accountId: metadata.accountId } : {}),
    ...(grant.expires === undefined && metadata.expiresAt !== undefined ? { expires: metadata.expiresAt } : {}) };
}
function cancelled(signal: AbortSignal | undefined, account: string): void { if (signal?.aborted)
  throw failure("authorization cancelled", account); }
/** Refresh metadata independently of account validation, for startup/status compatibility. */
export async function refreshOpenAiCodexGrant(input: OpenAiCodexGrantInput): Promise<OAuthGrant> {
  const account = accountOf(input);
  cancelled(input.signal, account);
  const loaded = loadOAuthGrant(account, input.configDir);
  if (loaded === undefined)
    throw failure("not signed in", account);
  const grant = enrich(loaded);
  const now = input.now ?? Date.now;
  if (!input.forceRefresh && grant.expires !== undefined && grant.expires > now() + 120000)
    return grant;
  if (!grant.refresh) {
    if (input.forceRefresh || (grant.expires !== undefined && grant.expires <= now()))
      throw failure("login expired and cannot be refreshed", account);
    return grant;
  }
  const configDir = resolve(input.configDir ?? keryxConfigDir());
  const key = JSON.stringify([configDir, account]);
  let pending = refreshes.get(key);
  if (pending === undefined) {
    pending = refreshWithLock(grant, input, configDir, account);
    refreshes.set(key, pending);
    void pending.finally(() => { if (refreshes.get(key) === pending)
      refreshes.delete(key); }).catch(() => { });
  }
  // A cancelled waiter must not cancel another request's token rotation.
  if (input.signal === undefined)
    return pending;
  return new Promise((resolveGrant, reject) => {
    const abort = () => { cleanup(); reject(failure("authorization cancelled", account)); };
    const cleanup = () => input.signal?.removeEventListener("abort", abort);
    input.signal?.addEventListener("abort", abort, { once: true });
    if (input.signal?.aborted) {
      abort();
      return;
    }
    void pending!.then((result) => { cleanup(); resolveGrant(result); }, (error: unknown) => { cleanup(); reject(error); });
  });
}
async function refreshWithLock(initial: OAuthGrant, input: OpenAiCodexGrantInput, configDir: string, account: string): Promise<OAuthGrant> {
  try {
    return await withFileLock(join(configDir, refreshLockName(account)), async () => {
      const current = loadOAuthGrant(account, input.configDir);
      if (current === undefined || current.obtainedAt !== initial.obtainedAt || (initial.accountId !== undefined && current.accountId !== initial.accountId)) {
        throw failure("login changed while waiting for token refresh", account);
      }
      // Another process already rotated this token while we were waiting. Do not spend it twice.
      if (current.access !== initial.access || current.refresh !== initial.refresh)
        return enrich(current);
      return refreshGrant(current, input, account);
    }, { timeoutMs: 35000, retryMs: 50, staleMs: 30000, heartbeatMs: 1000 });
  }
  catch (error) {
    if (error instanceof SubscriptionAuthError)
      throw error;
    throw failure("could not acquire or release the token refresh lock", account);
  }
}
async function refreshGrant(grant: OAuthGrant, input: OpenAiCodexGrantInput, account: string): Promise<OAuthGrant> {
  const now = input.now ?? Date.now;
  // Read before the request: once the account is removed it reads as a first account.
  const further = isFurtherAccount(account, input.configDir);
  try {
    const response = await input.fetch(`${OPENAI_CODEX_ISSUER}/oauth/token`, {
      method: "POST", signal: AbortSignal.timeout(30000),
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ grant_type: "refresh_token", client_id: OPENAI_CODEX_CLIENT_ID, refresh_token: grant.refresh }),
    });
    if (!response.ok)
      throw failure(`token refresh failed (HTTP ${response.status})`, account);
    const json: unknown = await response.json();
    if (typeof json !== "object" || json === null)
      throw failure("invalid token refresh response", account);
    const rec = json as Record<string, unknown>;
    if (typeof rec.access_token !== "string" || rec.access_token.length === 0)
      throw failure("token refresh returned no access token", account);
    const id = codexTokenMetadata(rec.id_token);
    const access = codexTokenMetadata(rec.access_token);
    const expires = typeof rec.expires_in === "number" && Number.isFinite(rec.expires_in) && rec.expires_in > 0
      ? now() + rec.expires_in * 1000 : access.expiresAt;
    const accountId = id.accountId ?? access.accountId ?? grant.accountId;
    if (grant.accountId !== undefined && accountId !== grant.accountId)
      throw failure("refreshed account does not match saved login", account);
    const next: OAuthGrant = { ...grant, access: rec.access_token,
      ...(typeof rec.refresh_token === "string" && rec.refresh_token.length > 0 ? { refresh: rec.refresh_token } : {}),
      ...(accountId !== undefined ? { accountId } : {}), lastRefreshedAt: new Date(now()).toISOString() };
    if (expires !== undefined)
      next.expires = expires;
    else
      delete next.expires;
    // Do not resurrect a grant after a removal or logout, or replace a newer login,
    // while the refresh was in flight: checked inside the write (login.ts does the same).
    const saved = saveOAuthGrantIf(account, next,
      { account: further, expected: { access: grant.access, ...(grant.refresh !== undefined ? { refresh: grant.refresh } : {}) } },
      input.configDir);
    if (saved === "account-removed")
      throw new CodexAccountRemovedError(account);
    if (saved === "grant-changed")
      throw failure("login changed during token refresh", account);
    if (saved === "failed")
      throw failure("could not save refreshed login", account);
    const persisted = loadOAuthGrant(account, input.configDir);
    if (persisted?.access !== next.access || persisted.refresh !== next.refresh)
      throw failure("could not save refreshed login", account);
    return next;
  }
  catch (error) {
    // Never echo remote response bodies, transport errors, tokens, or authorization headers.
    if (error instanceof SubscriptionAuthError)
      throw error;
    throw failure("token refresh failed", account);
  }
}
export async function ensureOpenAiCodexGrant(input: OpenAiCodexGrantInput): Promise<OAuthGrant & {
  accountId: string;
}> {
  const account = accountOf(input);
  const grant = await refreshOpenAiCodexGrant(input);
  cancelled(input.signal, account);
  if (grant.accountId === undefined || grant.accountId.length === 0 || /[\r\n]/.test(grant.accountId))
    throw failure("saved login has no account identity", account);
  if (grant.expires !== undefined && grant.expires <= (input.now ?? Date.now)())
    throw failure("login has expired", account);
  return { ...grant, accountId: grant.accountId };
}
