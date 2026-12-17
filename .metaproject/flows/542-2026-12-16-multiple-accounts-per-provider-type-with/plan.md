# Implementation Plan

Status: approved by the operator in session (2026-12-16) before init.

## Approach

**An account is a provider id.** The first account of a type keeps the type id (`openai-codex`) with no record. Every further account gets its own id `<type>-<n>` (the next `n ≥ 2` never issued for that type — a per-type counter in auth.json, so a removed account's id is never reused — and not taken by an account, a built-in or a custom provider) and a stored record naming its type. Everything that already keys on provider id — the saved selection, the Desktop picker, TUI `/connect` → pick, `keryx routing set`, model tiers, review pools, the catalogue cache, `baseUrls`, `oauthGrants` — then carries accounts with no change. The work is to make every place that assumes "id == type" ask a single resolver.

Rejected alternatives:
- An account segment inside the model value (`openai-codex/work/gpt-5.6`): every parser of `<provider>/<model>` (routing, review pools, ACP wire, saved selection) would change.
- Deriving the type from the id by suffix: custom provider names like `foo-2` are legal; the mapping must be stored.

### Storage (`auth.json`, existing fields unchanged)

```ts
providerAccounts?: Record<string /* account id */, {
  type: string;        // "openai-codex", "deepseek", …
  name: string;        // display name; default = account id
  apiKey?: string;     // key of a non-first account; never in apiKeys, never copied into process.env
  createdAt: string;
}>;
providerAccountCounters?: Record<string /* type */, number>; // highest n ever issued per type; ids are never reused (AC3)
```

- OAuth grant of an account: `oauthGrants[accountId]`. Endpoint: `baseUrls[accountId]`.
- The first account gets a record (with `type === id`) only when renamed.
- Supported types: built-ins with an API key or device code (OpenAI-compatible registry, anthropic, openai, gemini, openai-codex, grok, github-copilot). `ollama` and custom providers refuse with a message.

### Resolver — new `src/lib/provider-accounts.ts`

`providerTypeOf(id, dir)`, `providerAccountName(id, dir)`, `listProviderAccounts(dir)`, `addProviderAccount(type, {name?}, dir)` → id, `renameProviderAccount`, `removeProviderAccount`, `nextAccountId(type, dir)`, `accountCredentialEnv(id, env, dir)` (for a non-first account: the type's env key overridden by the account's key or OAuth access; first account: env unchanged), name validation (the name is trimmed and NFC-normalised, then: non-empty, ≤ 64 chars, no control characters, no format characters `\p{Cf}`, no line or paragraph separators U+2028/U+2029; unique among accounts and not equal to any account id — a stored account id, the type of a stored account, or the id of any type that can have accounts — both compared case-insensitively. Names of other built-in providers and of custom providers are not refused).

### Steps (each a flow task)

1. **Storage and resolver** — `provider-accounts.ts` + tests.
2. **Provider construction and OAuth per account** — `makeProvider` (switch on type, credentials from `accountCredentialEnv`, codex grant by account), `providerDescriptorId`, `realMakeProvider`/`oauthCredentialsFor`, `grants.ts` type checks, `openai-subscription.ts` grant key + lock + in-flight map per account, `login.ts` (`loginDeviceCode`, `refreshProviderGrant` with an explicit copilot/grok check, `refreshSavedGrants` over accounts, copilot endpoint saved per account), `subscription-models.ts`/`live-codex-models.ts` per account.
3. **Registry, discovery, catalogue, policies, per-type data** — `providerByName`/`connectionProviderByName` return the type entry with `name: id, label: <name>`; `catalog.ts` helpers by type; `single-turn.ts` `hasCredential`/`defaultModelFor`; `providerClass`; `isProviderIdExternal`/`externalBlockReason` match id **or** type; `detectProviders` emits one row per account; `provider-catalog.ts`; model profiles fall back to the type's; `turn-cost`, `shell-events`, `model-limits`, `provider-default`; `disconnectProvider` for an account removes key, grant, endpoint and record; reserved-name checks reject account ids.
4. **CLI** — `keryx auth login <type> --new [--name <n>]`, `keryx auth login <accountId>`; `keryx providers add <type> [--name <n>] [--key-stdin]`; `keryx providers rename <id> <name>`; `list|status|test|remove` show accounts with name and type.
5. **ACP + Desktop** — list rows `{id, label: name, accountOf?}`; `_keryx/providers/connect` and `_keryx/providers/login` accept `newAccount: {name?}` and return the created `providerId` (login challenges carry it); new `_keryx/providers/rename`; ProvidersDialog "Add another account" with a Name field (default suggested id), rename and disconnect per account row; picker choices and the Composer provider chip show the account name.
6. **TUI** — `/connect` Add tab: "+ another account" for a connected provider → name prompt → `runProviderConnectSequence` with the new id; `collectCredential`'s "already has a key" guard checks that account; Connected rows show the account name.
7. **Verify** — focused tests per layer; `bun run typecheck`; lint; CI.

## State × event matrix

Applies to the Desktop ProvidersDialog (UI with state) and the TUI `/connect` modal.

| state \ event | add another account | rename | disconnect one account | session switches to another account |
|---|---|---|---|---|
| type has one account | new row with suggested name; on failure nothing is saved and no record is left | first account gets a record with the new name; id unchanged | today's behaviour | — |
| type has ≥ 2 accounts | id = next free index; name must be unique, refusal shown inline | name changes in Connected list and picker; routing pins by id keep working | only that account's key/grant/endpoint/record removed; siblings and their sessions untouched | next turn uses the chosen account's credential; no login prompt |
| login in progress for account A | a login for B may run at the same time; challenges are routed by account id | — | cancels A's login only | — |

## Risks

- ~70 call sites assume id == type; a missed one silently degrades to `FakeProvider` or a curated list. Mitigation: choke points first, tests that build a provider for a second account end to end.
- Security: external block list and the copilot refresh endpoint fail open for an unknown id — covered by dedicated criteria.
- Credential leakage between accounts through `process.env` — keys of non-first accounts are never written to `apiKeys` or the env.
