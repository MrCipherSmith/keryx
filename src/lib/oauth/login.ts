import { isFurtherAccount, providerTypeOf } from "../provider-account-records";
import { catalogRefusal, deviceCodeMethodLabel, GITHUB_COPILOT_DEVICE, XAI_GROK_DEVICE, authCatalogEntry } from "./catalog";
import { exchangeGithubTokenForCopilot } from "./copilot";
import {
  DeviceCodeError,
  pollDeviceCodeToken,
  refreshAccessToken,
  requestDeviceCode,
  type DeviceCodeChallenge,
  type DeviceCodeHttp,
  type DeviceTokenSet,
} from "./device-code";
import {
  deleteOAuthGrant,
  grantFromTokens,
  grantNeedsRefresh,
  listOAuthGrantProviders,
  loadOAuthGrant,
  saveOAuthGrantIf,
  type OAuthGrant,
} from "./grants";
import { pollCodexDeviceToken, requestCodexDeviceCode, type CodexTokenSet } from "./openai-codex";
import { CodexAccountRemovedError, refreshOpenAiCodexGrant } from "./openai-subscription";
import { OPENAI_CODEX_TYPE as CODEX_TYPE } from "../codex-type";

// Flow 542: `provider` may be an account id (`openai-codex-2`, `github-copilot-2`).
// Every catalogue check and endpoint choice decides by the account's TYPE; the
// grant and the Copilot plan endpoint are saved under the account id itself.
//
// A login or refresh awaits the vendor before it writes, and the account may be
// removed (or logged out) meanwhile; every write after that await goes through
// `saveOAuthGrantIf`, which writes nothing once a further account's record is
// gone or, for a refresh, once the grant it started from was replaced. Whether
// the id is a further account is read BEFORE that await: read after it, a
// removed account would look like a first account and be written back.


/** What the operator is told when auth.json could not be written (the `failed` outcome). */
const LOGIN_NOT_SAVED = "Could not save the login: auth.json could not be written. Check the Keryx config directory permissions.";

export interface LoginChallenge {
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  instructions: string;
}

export interface DeviceLoginInput {
  provider: string;
  fetch: import("./device-code").OAuthFetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  signal?: AbortSignal;
  dir?: string;
  onChallenge: (challenge: LoginChallenge) => void;
}

export type DeviceLoginResult = { ok: true; provider: string } | { ok: false; error: string; refused?: true };

function httpOf(input: DeviceLoginInput): DeviceCodeHttp {
  return {
    fetch: input.fetch,
    ...(input.sleep !== undefined ? { sleep: input.sleep } : {}),
    ...(input.now !== undefined ? { now: input.now } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  };
}

function present(challenge: Pick<DeviceCodeChallenge, "userCode" | "verificationUri" | "verificationUriComplete">, type: string): LoginChallenge {
  return {
    userCode: challenge.userCode,
    verificationUri: challenge.verificationUri,
    ...(challenge.verificationUriComplete !== undefined
      ? { verificationUriComplete: challenge.verificationUriComplete }
      : {}),
    instructions: `Open ${challenge.verificationUri} and enter code: ${challenge.userCode} (${deviceCodeMethodLabel(type)}).` +
      (type === CODEX_TYPE ? " Enable device code login in ChatGPT Settings > Security if required. Cancel with Ctrl+C." : ""),
  };
}

/** An RFC 8628 login's tokens, and the Copilot plan endpoint to save with them. */
interface Rfc8628Login {
  tokens: DeviceTokenSet;
  apiBaseUrl?: string;
}

async function loginRfc8628(input: DeviceLoginInput, type: string): Promise<Rfc8628Login> {
  const endpoints = deviceEndpointsFor(type);
  const http = httpOf(input);
  const challenge = await requestDeviceCode(
    {
      deviceAuthorizationEndpoint: endpoints.deviceAuthorizationEndpoint,
      clientId: endpoints.clientId,
      scope: endpoints.scope,
      ...(endpoints.extraForm !== undefined ? { extraForm: endpoints.extraForm } : {}),
      ...(endpoints.headers !== undefined ? { headers: endpoints.headers } : {}),
    },
    http,
  );
  input.onChallenge(present(challenge, type));
  const tokens = await pollDeviceCodeToken(
    challenge,
    {
      tokenEndpoint: endpoints.tokenEndpoint,
      clientId: endpoints.clientId,
      ...(endpoints.headers !== undefined ? { headers: endpoints.headers } : {}),
    },
    http,
  );
  if (endpoints.afterToken === "github-copilot") {
    const copilot = await exchangeGithubTokenForCopilot(tokens.accessToken, http);
    return {
      tokens: {
        accessToken: copilot.accessToken,
        refreshToken: tokens.accessToken,
        ...(copilot.expiresInSeconds !== undefined ? { expiresInSeconds: copilot.expiresInSeconds } : {}),
      },
      ...(copilot.apiBaseUrl !== undefined ? { apiBaseUrl: copilot.apiBaseUrl } : {}),
    };
  }
  return { tokens };
}

export async function loginDeviceCode(input: DeviceLoginInput): Promise<DeviceLoginResult> {
  const type = providerTypeOf(input.provider, input.dir);
  const entry = authCatalogEntry(type);
  if (entry === undefined) {
    return { ok: false, error: `unknown provider: ${input.provider}` };
  }
  if (!entry.methods.includes("device-code")) {
    const refusal = catalogRefusal(type);
    if (refusal !== undefined) {
      return { ok: false, error: refusal, refused: true };
    }
    return { ok: false, error: `${input.provider} does not support device authorization` };
  }
  // A further account has a record; the first account of a type has none to lose.
  const further = isFurtherAccount(input.provider, input.dir);
  try {
    const { tokens, apiBaseUrl } =
      type === CODEX_TYPE
        ? { tokens: await loginCodex(input), apiBaseUrl: undefined }
        : await loginRfc8628(input, type);
    const saved = saveOAuthGrantIf(
      input.provider,
      grantFromTokens("device-code", tokens, input.now),
      { account: further, replaceApiKey: true, ...(apiBaseUrl !== undefined ? { baseUrl: apiBaseUrl } : {}) },
      input.dir,
    );
    if (saved === "account-removed") {
      return { ok: false, error: `${input.provider} was removed while signing in; nothing was saved.` };
    }
    if (saved === "failed") {
      return { ok: false, error: LOGIN_NOT_SAVED };
    }
    return { ok: true, provider: input.provider };
  } catch (err) {
    const message =
      input.signal?.aborted === true ? "Device authorization was cancelled." :
      type === CODEX_TYPE && !(err instanceof DeviceCodeError)
        ? `ChatGPT device authorization failed. Run \`keryx auth login ${input.provider}\` to retry.`
        : err instanceof DeviceCodeError
        ? err.message
        : err instanceof Error
          ? err.message
          : "device authorization failed";
    return { ok: false, error: message };
  }
}

async function loginCodex(input: DeviceLoginInput): Promise<CodexTokenSet> {
  const timeout = AbortSignal.timeout(15 * 60 * 1000);
  const http = { ...httpOf(input), signal: input.signal === undefined ? timeout : AbortSignal.any([input.signal, timeout]) };
  const challenge = await requestCodexDeviceCode(http);
  input.onChallenge(
    present(
      {
        userCode: challenge.userCode,
        verificationUri: challenge.verificationUri,
      },
      CODEX_TYPE,
    ),
  );
  const tokens = await pollCodexDeviceToken(challenge, http);
  if (tokens.accountId === undefined) {
    throw new DeviceCodeError("failed", `ChatGPT login returned no account identity. Run \`keryx auth login ${input.provider}\` to retry.`);
  }
  return tokens;
}

/** The RFC 8628 endpoints of a device-code type; refuses any type that has none (never defaults to xAI). */
function deviceEndpointsFor(type: string): typeof GITHUB_COPILOT_DEVICE {
  if (type === "github-copilot") return GITHUB_COPILOT_DEVICE;
  if (type === "grok") return XAI_GROK_DEVICE;
  throw new DeviceCodeError("failed", `no device-code token endpoint is defined for provider type ${type}`);
}

/**
 * Refresh `provider`'s grant when it is due. `provider` may be an account id: the
 * token endpoint is chosen by its TYPE — `github-copilot` exchanges at GitHub,
 * `grok` refreshes at xAI, `openai-codex` at OpenAI — and any other type is
 * refused before a request is sent. The result is saved under `provider` only.
 */
export async function refreshProviderGrant(
  provider: string,
  http: { fetch: import("./device-code").OAuthFetch; signal?: AbortSignal; now?: () => number },
  dir?: string,
): Promise<OAuthGrant | undefined> {
  // `openai` is the legacy key of the first ChatGPT account.
  const account = provider === "openai" ? CODEX_TYPE : provider;
  const type = providerTypeOf(account, dir);
  if (type === CODEX_TYPE) {
    if (loadOAuthGrant(account, dir) === undefined) return undefined;
    try {
      return await refreshOpenAiCodexGrant({ ...http, account, ...(dir !== undefined ? { configDir: dir } : {}) });
    } catch (error) {
      // A removed account has no grant, as if it had never had one (as for grok and Copilot below).
      if (error instanceof CodexAccountRemovedError) return undefined;
      throw error;
    }
  }
  const grant = loadOAuthGrant(provider, dir);
  if (grant === undefined || !grantNeedsRefresh(grant, http.now)) {
    return grant;
  }
  if (grant.refresh === undefined) {
    return grant;
  }
  const refresh = grant.refresh;
  const further = isFurtherAccount(provider, dir);
  let next: OAuthGrant;
  let apiBaseUrl: string | undefined;
  try {
    ({ next, apiBaseUrl } = await requestRefreshedGrant(type, refresh, http));
  } catch (error) {
    // Another keryx process may have refreshed this grant first and spent a
    // rotating refresh token: its grant is then the answer, not a re-login.
    const adopted = grantStoredMeanwhile(provider, grant, http.now, dir);
    if (adopted !== undefined) return adopted;
    throw error;
  }
  // Written only if the account still exists and still holds the grant this
  // refresh started from: a removal or logout meanwhile is never undone.
  const saved = saveOAuthGrantIf(
    provider,
    next,
    {
      account: further,
      expected: { access: grant.access, refresh },
      ...(apiBaseUrl !== undefined ? { baseUrl: apiBaseUrl } : {}),
    },
    dir,
  );
  // A removed account has no grant, as if it had never had one.
  if (saved === "account-removed") return undefined;
  if (saved === "grant-changed") {
    // Lost a race with another refresh (or a new login): adopt what it stored.
    // A logout, or a replacement that itself needs a refresh, is reported.
    const adopted = grantStoredMeanwhile(provider, grant, http.now, dir);
    if (adopted !== undefined) return adopted;
    throw new DeviceCodeError("failed", "login changed during token refresh");
  }
  if (saved === "failed") {
    throw new DeviceCodeError("failed", "could not save the refreshed login; auth.json could not be written");
  }
  return next;
}

/** Ask the type's token endpoint for a fresh grant (and, for Copilot, the plan endpoint). */
async function requestRefreshedGrant(
  type: string,
  refresh: string,
  http: { fetch: import("./device-code").OAuthFetch; signal?: AbortSignal; now?: () => number },
): Promise<{ next: OAuthGrant; apiBaseUrl: string | undefined }> {
  const endpoints = deviceEndpointsFor(type);
  let next: OAuthGrant;
  let apiBaseUrl: string | undefined;
  if (type === "github-copilot") {
    const copilot = await exchangeGithubTokenForCopilot(refresh, http);
    apiBaseUrl = copilot.apiBaseUrl;
    next = grantFromTokens("device-code", {
      accessToken: copilot.accessToken,
      refreshToken: refresh,
      ...(copilot.expiresInSeconds !== undefined ? { expiresInSeconds: copilot.expiresInSeconds } : {}),
    }, http.now);
  } else {
    const tokens = await refreshAccessToken(
      {
        tokenEndpoint: endpoints.tokenEndpoint,
        clientId: endpoints.clientId,
        refreshToken: refresh,
        ...(endpoints.headers !== undefined ? { headers: endpoints.headers } : {}),
      },
      http,
    );
    next = grantFromTokens("device-code", tokens, http.now);
  }
  next.lastRefreshedAt = new Date((http.now ?? Date.now)()).toISOString();
  return { next, apiBaseUrl };
}

/**
 * The grant stored under `provider` now, when it replaced the one a refresh
 * started from and is usable as it is: not expired and not itself due for a
 * refresh. `undefined` for a logout (nothing stored) or a stale replacement.
 */
function grantStoredMeanwhile(
  provider: string,
  started: OAuthGrant,
  now: (() => number) | undefined,
  dir?: string,
): OAuthGrant | undefined {
  const stored = loadOAuthGrant(provider, dir);
  if (stored === undefined) return undefined;
  if (stored.access === started.access && stored.refresh === started.refresh) return undefined;
  if (stored.expires !== undefined && stored.expires <= (now ?? Date.now)()) return undefined;
  return grantNeedsRefresh(stored, now) ? undefined : stored;
}

/** Provider types whose stored grant a session refreshes before building a provider from it. */
const SESSION_REFRESHED_GRANTS: readonly string[] = ["grok", "github-copilot", "openai-codex"];

/**
 * The ids a default refresh run covers: the first account of each refreshed type,
 * then every further account (a stored grant whose type is one of them).
 */
function defaultRefreshTargets(dir?: string): string[] {
  const stored = listOAuthGrantProviders(dir)
    .filter((id) => !SESSION_REFRESHED_GRANTS.includes(id) && SESSION_REFRESHED_GRANTS.includes(providerTypeOf(id, dir)))
    .sort();
  return [...SESSION_REFRESHED_GRANTS, ...stored];
}

/**
 * Refresh every stored grant that has expired or is about to, before any surface
 * builds a provider from one (K-013).
 *
 * This used to run only in the TUI's start-up, with each failure swallowed. The
 * readline surface — `--no-tui`, `--print`, every scripted run — then sent an
 * access token hours past its expiry, and the 403 it got back ("could not be
 * validated") read as a revoked login, not an expired one. Returns one line per
 * grant that needed a refresh and could not get one, for the caller to show.
 *
 * `providers` names the ids to refresh (an account id is accepted); omitted, every
 * account of a session-refreshed type is covered (flow 542).
 */
export async function refreshSavedGrants(
  http: { fetch: import("./device-code").OAuthFetch; signal?: AbortSignal; now?: () => number },
  dir?: string,
  providers?: readonly string[],
): Promise<string[]> {
  const warnings: string[] = [];
  const now = http.now ?? Date.now;
  // One after the other, not in parallel: each refresh rewrites the whole
  // `auth.json`, and two concurrent read-modify-writes would lose one grant.
  // The caller bounds the total with `http.signal`.
  for (const provider of providers ?? defaultRefreshTargets(dir)) {
    const type = providerTypeOf(provider, dir);
    if (!SESSION_REFRESHED_GRANTS.includes(type)) continue;
    const grant = loadOAuthGrant(provider, dir);
    if (grant === undefined) continue;
    if (grant.refresh === undefined || grant.refresh.length === 0) {
      // Not refreshable, so `grantNeedsRefresh` says no — and the same opaque 403
      // follows unless someone says why first.
      if (grant.expires !== undefined && grant.expires <= now()) {
        warnings.push(
          `${provider}: the saved login has expired and holds no refresh token. Run \`keryx auth login ${provider}\`.`,
        );
      }
      continue;
    }
    if (!grantNeedsRefresh(grant, http.now) && !(type === CODEX_TYPE && grant.expires === undefined)) continue;
    try {
      await refreshProviderGrant(provider, http, dir);
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      warnings.push(
        `${provider}: the saved login is expiring or expired and could not be refreshed (${reason}). ` +
          `Run \`keryx auth login ${provider}\`.`,
      );
    }
  }
  return warnings;
}

/** Delete `provider`'s grant — that id's only; `openai` is the first ChatGPT account's legacy name. */
export function logoutProvider(provider: string, dir?: string): void {
  deleteOAuthGrant(provider === "openai" ? CODEX_TYPE : provider, dir);
}
