// The access token of a saved login, kept current for as long as a provider lives.
//
// A provider is built once and may answer for days (the assistant service, Keryx Desktop, an open shell); the access
// token it was built with lasts hours. Refreshing at start-up only (`refreshSavedGrants`) therefore left every
// long-lived session sending an expired token. A provider built from a login asks here before each request instead.
// The ChatGPT subscription has its own per-request path (`openai-subscription.ts`).
import { resolve, join } from "node:path";
import { keryxConfigDir } from "../config-dir";
import { withFileLock } from "../fs";
import { isFurtherAccount, providerTypeOf } from "../provider-account-records";
import { loadShellConfig, savedCredentialEnvKeys } from "../shell-config";
import type { OAuthFetch } from "./device-code";
import { grantNeedsRefresh, loadOAuthGrant, oauthEnvKeyFor } from "./grants";
import { refreshProviderGrant } from "./login";

export type LiveAccess =
  | { readonly ok: true; readonly access: string }
  /** `loginRefused`: the issuer refused the refresh, so only a new login helps; otherwise the request may be tried again. */
  | { readonly ok: false; readonly loginRefused: boolean; readonly message: string };

export interface LiveLoginInput {
  /** The provider or account id the provider was built for. */
  readonly account: string;
  /** The env key its credential was read from. */
  readonly envKey: string | undefined;
  /** The credential it was built with. */
  readonly credential: string;
  readonly fetch: OAuthFetch;
  readonly configDir?: string;
  readonly now?: () => number;
}

const REFRESH_TIMEOUT_MS = 15_000;
/** An account id also names a lock file, so nothing else is accepted. */
const ACCOUNT_ID = /^[a-z0-9][a-z0-9._-]*$/i;

/** Refreshes in flight in this process, by config dir and account: parallel subagents share one. */
const refreshes = new Map<string, Promise<void>>();

/**
 * True when `credential` is the access token of `account`'s saved login, not an API key. At start-up keryx copies the
 * first account's token into the env, where it goes stale once the login is refreshed; that copy still counts.
 */
function isLoginToken(input: LiveLoginInput): boolean {
  const { account, envKey, credential, configDir } = input;
  if (envKey === undefined || !ACCOUNT_ID.test(account) || oauthEnvKeyFor(providerTypeOf(account, configDir)) !== envKey) return false;
  const grant = loadOAuthGrant(account, configDir);
  if (grant === undefined) return false;
  if (grant.access === credential) return true;
  return holdsEnvCopy(input, credential) && loadShellConfig(configDir).apiKeys?.[envKey] === undefined;
}

/** The env value of the first account's key is `value`, and keryx put it there (never one the operator exported). */
function holdsEnvCopy(input: LiveLoginInput, value: string): boolean {
  return input.envKey !== undefined && !isFurtherAccount(input.account, input.configDir) &&
    savedCredentialEnvKeys().has(input.envKey) && process.env[input.envKey] === value;
}

/**
 * The per-request token source for a provider built from a saved login; `undefined` when it was built from an API key,
 * which never changes. Reads the saved login each time, so a refresh or a new login made by another keryx process is
 * used at once, and refreshes it when it is about to expire.
 */
export function liveLoginAccess(input: LiveLoginInput): ((signal?: AbortSignal) => Promise<LiveAccess>) | undefined {
  if (!isLoginToken(input)) return undefined;
  const now = input.now ?? Date.now;
  let last = input.credential;
  return async (signal) => {
    const before = loadOAuthGrant(input.account, input.configDir);
    let failure: unknown;
    if (before !== undefined && grantNeedsRefresh(before, now)) {
      try {
        await untilAborted(refreshOnce(input), signal);
      } catch (error) {
        failure = error;
      }
    }
    const grant = loadOAuthGrant(input.account, input.configDir);
    // Signed out while the session runs: as before, it keeps what it was built with.
    if (grant === undefined) return { ok: true, access: last };
    if (grant.expires !== undefined && grant.expires <= now()) return expired(input.account, grant.refresh, failure);
    // Later constructions and the model list read the env copy, so it follows the login.
    if (input.envKey !== undefined && holdsEnvCopy(input, last)) process.env[input.envKey] = grant.access;
    last = grant.access;
    return { ok: true, access: grant.access };
  };
}

function expired(account: string, refresh: string | undefined, failure: unknown): LiveAccess {
  const login = `Run \`keryx auth login ${account}\`.`;
  if (refresh === undefined || refresh.length === 0) {
    return { ok: false, loginRefused: true, message: `the saved login has expired and holds no refresh token. ${login}` };
  }
  // By name: the class lives in a module this one only needs a type from.
  const refused = failure instanceof Error && failure.name === "DeviceCodeError";
  const reason = failure instanceof Error ? failure.message : String(failure);
  return { ok: false, loginRefused: refused, message: `the saved login has expired and could not be refreshed (${reason}). ${login}` };
}

function refreshOnce(input: LiveLoginInput): Promise<void> {
  const configDir = resolve(input.configDir ?? keryxConfigDir());
  const key = JSON.stringify([configDir, input.account]);
  const running = refreshes.get(key);
  if (running !== undefined) return running;
  // The lock keeps two processes from spending one rotating refresh token: whoever waits finds the login fresh, and
  // `refreshProviderGrant` returns it without a request. A process that cannot write here never spends the token.
  const started = withFileLock(join(configDir, `.login-refresh.${input.account}.lock`), async () => {
    await refreshProviderGrant(
      input.account,
      { fetch: input.fetch, signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS), ...(input.now !== undefined ? { now: input.now } : {}) },
      input.configDir,
    );
  }, { timeoutMs: REFRESH_TIMEOUT_MS + 5_000 }).finally(() => refreshes.delete(key));
  refreshes.set(key, started);
  return started;
}

/** Stops waiting when `signal` aborts; the refresh itself goes on, since others may share it. */
function untilAborted(work: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) return work;
  return new Promise((resolveWork, reject) => {
    const abort = (): void => reject(new Error("cancelled"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    work.then(resolveWork, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
