---
Title: Module src/lib/oauth
Version: 1.0.0
Type: component
Status: accepted
Summary: "OAuth support layer for device-code login (xAI Grok, GitHub Copilot, ChatGPT/Codex), grant storage in auth.json, token refresh, and environment injection of saved access tokens."
---

# Module src/lib/oauth

## Overview

`src/lib/oauth` is the sign-in layer for the three providers that log in with a device code: xAI Grok, GitHub Copilot and ChatGPT/Codex. It runs the device-code login, stores the resulting grant in `auth.json`, and refreshes grants before they expire. For Grok and GitHub Copilot it also copies the access token into the environment variable the provider runtime reads. The prompts and product flows stay with the callers in `src/commands` and `src/tui`.

## How it works

`catalog.ts` is the bottom layer. Its `PROVIDER_AUTH_CATALOG` lists, per provider, the sanctioned auth methods and the device endpoints (`XAI_GROK_DEVICE`, `GITHUB_COPILOT_DEVICE`). `authCatalogEntry` returns one provider's entry. Anthropic, Gemini and DeepSeek have no grant here. Their entries carry a `refusal` message instead, which `catalogRefusal` returns.

Protocol code sits beside the catalog. `device-code.ts` holds the generic RFC 8628 steps: `requestDeviceCode`, `pollDeviceCodeToken` and `refreshAccessToken`. `openai-codex.ts` holds the ChatGPT device endpoints (`requestCodexDeviceCode`, `pollCodexDeviceToken`). `copilot.ts` exchanges a GitHub token for a Copilot token with `exchangeGithubTokenForCopilot`. `openai-subscription.ts` refreshes ChatGPT grants through `refreshOpenAiCodexGrant`.

`grants.ts` is the storage layer. It reads and writes the `oauthGrants` map in `auth.json` through `src/lib/shell-config`, keyed by provider. `grantFromTokens` turns a token set into a stored grant with an absolute expiry. `oauthGrantStatus` returns the view that status commands print, without token values. `envWithOAuthAccess` and `applyOAuthAccessToEnv` copy access tokens into the variables in `OAUTH_ENV_KEYS`.

`login.ts` is the orchestrator. `loginDeviceCode` checks the catalog, runs `loginCodex` for ChatGPT or `loginRfc8628` for the others, passes the challenge to the caller's `onChallenge`, and saves the grant. `refreshProviderGrant`, `refreshSavedGrants` and `logoutProvider` cover the rest of the lifecycle. `open-url.ts` opens the verification page with `openVerificationUrl`. `codex-catalog-version.ts` resolves the Codex catalog version and caches it for 24 hours.

## Key concepts

- **`OAuthGrant`**: the stored credential for one provider. It holds `access`, an optional `refresh`, `expires` (epoch milliseconds, absent when the issuer sent no `expires_in`), `accountId`, `obtainedAt` and `lastRefreshedAt`. It is stored under `oauthGrants` in `auth.json`.
- **`OAuthGrantMethod`**: `"device-code"` or `"oauth-pkce-loopback"`. The login paths here write `"device-code"`.
- **`LoginChallenge`**: what the user needs to finish sign-in in a browser: `userCode`, `verificationUri`, an optional `verificationUriComplete`, and instructions.
- **Provider alias**: `openai` is read and cleared as `openai-codex` in `loadOAuthGrant`, `listOAuthGrantProviders` and `logoutProvider`.
- **Refresh window**: `grantNeedsRefresh` returns true when `expires` falls within `ACCESS_TOKEN_REFRESH_SKEW_MS`, 120,000 ms. A grant with no refresh token is never refreshed.
- **OAuth environment mapping**: `OAUTH_ENV_KEYS` maps `grok` to `XAI_API_KEY` and `github-copilot` to `GITHUB_COPILOT_TOKEN`. An env var that is already set is not overwritten.

## Main flows

1. **Device login.** `loginDeviceCode` checks the catalog first and refuses a provider without the `device-code` method. For `openai-codex` it runs `loginCodex`, which needs an account identity in the result. For the other providers it runs `loginRfc8628`, which requests a code, reports the challenge through `onChallenge`, and polls. For `github-copilot` the GitHub token is then exchanged for a Copilot token. The result becomes a grant through `grantFromTokens`, which `saveOAuthGrant` writes. Errors are returned as `{ ok: false, error }`, not thrown.

2. **Refresh saved grants.** `refreshSavedGrants` runs over `grok`, `github-copilot` and `openai-codex`, one after another, because each refresh rewrites `auth.json`. For each stored grant it calls `grantNeedsRefresh`. If a refresh is due, `refreshProviderGrant` calls `refreshOpenAiCodexGrant`, the GitHub exchange, or `refreshAccessToken` with the endpoints from the catalog, then saves the result. Failures come back as warning strings, and an expired grant with no refresh token gets a message that names the login command.

3. **Hand an access token to the environment.** `applyOAuthAccessToEnv` calls `envWithOAuthAccess`, which reads each mapped provider's access token with `oauthAccessToken`. It writes a value only when the env var is unset or empty. The ChatGPT token is never copied to `OPENAI_API_KEY`.

## Public API

### Device login

- `LoginChallenge` — Interface with challenge details for the user
- `DeviceLoginInput` — Interface with input parameters for login
- `DeviceLoginResult` — Result of a completed device login
- `loginDeviceCode` — Initiates the device-code login flow

### Grant lifecycle

- `OAuthGrant` — Interface representing a stored OAuth credential
- `OAuthGrantMethod` — Enum or type for grant acquisition methods
- `loadOAuthGrant` — Load a saved grant for a provider
- `saveOAuthGrant` — Persist a grant after login or refresh
- `deleteOAuthGrant` — Remove a saved grant
- `listOAuthGrantProviders` — Enumerate providers with stored grants
- `oauthGrantStatus` — Get the current status of a grant
- `logoutProvider` — Revoke a grant and clean up stored credentials

### Token refresh and access

- `oauthAccessToken` — Extract a usable access token from a grant
- `grantNeedsRefresh` — Check if a grant's token is expired or invalid
- `refreshProviderGrant` — Refresh credentials for a specific provider
- `refreshSavedGrants` — Refresh all stored provider grants

### Environment helpers

- `envWithOAuthAccess` — Build an environment object with OAuth access
- `applyOAuthAccessToEnv` — Add OAuth access to an existing environment
- `grantFromTokens` — Construct a grant from raw OAuth tokens

## Dependencies

| Module | Imports | Role |
|--------|---------|------|
| `src/lib` | 7 | Shared library primitives |
| `src/commands` | 10 | CLI login and credential workflows |
| `src/tui` | 4 | Interactive login and credential display |
| `src/harness/provider` | 1 | Authenticated provider access |

---

## Reference

### Key file stats

| File | Imported by | Imports |
|------|-------------|---------|
| `src/lib/oauth/grants.ts` | 9 | 1 |
| `src/lib/oauth/catalog.ts` | 7 | 1 |
| `src/lib/oauth/device-code.ts` | 6 | 0 |
| `src/lib/oauth/login.ts` | 5 | 6 |
| `src/lib/oauth/open-url.ts` | 5 | 0 |
| `src/lib/oauth/login.test.ts` | 0 | 5 |

### Graph signals

- Files: 15
- Cross-module imports: 7
- Public symbols: 19

---

## Related pages

- [Module src/lib](src-lib.md)
- [Module src/commands](src-commands.md)
- [Module src/tui](src-tui.md)
- [Module src/harness/provider](src-harness-provider.md)

---

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- **0.1.0** — Initial prose draft generated by `keryx wiki collect` (2026-09-16)
