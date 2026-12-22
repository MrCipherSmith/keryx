# Multiple accounts per provider type with names and seamless switching

Status: formalized
Source: user description (2026-12-16, session in this clone)

## Problem

Every provider type holds exactly one credential. An API key is stored by its env var name (`auth.json` `apiKeys[DEEPSEEK_API_KEY]`), an OAuth grant by provider id (`oauthGrants["openai-codex"]`), an endpoint by provider id (`baseUrls[...]`). An operator with two ChatGPT subscriptions (`openai-codex`) or two DeepSeek keys has to reconnect every time they want to use the other one, in the CLI, the TUI and Keryx Desktop alike.

## Expected Outcome

- Several accounts of one provider type can be connected at once.
- Each account has a name the operator can set. The default name is the provider id plus an index (`openai-codex-2`, `deepseek-3`). The first account keeps the plain type id (`openai-codex`) and works exactly as today, with no migration.
- Accounts can be added from Keryx Desktop, the CLI and the TUI.
- Switching between accounts needs no reconnect. An account is a provider id, so it appears in the Desktop model picker, TUI `/connect` → pick, `keryx routing set`, model tiers and review pools. The next turn runs with the chosen account's own credential.
- An account's credential never leaks into another account, into `process.env` or into child process environments.

## Outcome criteria

- An operator with two ChatGPT logins switches between them from the Desktop provider chip without a login prompt, and each turn is billed to the account they picked (checked by the operator after release).

## Out of Scope

- Multiple accounts of `ollama` (instances differ by endpoint) and of custom providers (already multiple by name). Both refuse with a clear message.
- Per-account model profiles, sampling parameters and limits: an account uses its type's. Exception (operator decision, LOG-W4-F-013): a profile correction on a further account stores that account's whole alias set on its first write, and those stored copies no longer follow later changes to the type's profiles.
- Migrating existing configs: nothing changes for a config without accounts.
