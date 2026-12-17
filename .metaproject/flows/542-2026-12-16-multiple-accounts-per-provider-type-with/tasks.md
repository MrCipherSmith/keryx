# Tasks

Task definitions live here; task **statuses** live in flow.json and are managed
only via `keryx flow task done <id> <taskId>`.

T1–T4 are the `keryx flow init` scaffold, closed as skipped: context was collected before init (see context.md), tests are written inside each implement task, and review runs in Phase 3.

| ID | Kind | Depends | Title | Definition | ACs |
|----|------|---------|-------|------------|-----|
| T1 | context | — | Collect remaining context | skipped — superseded | — |
| T2 | implement | — | Implement per plan | skipped — superseded | — |
| T3 | test | — | Add/adjust tests | skipped — superseded | — |
| T4 | review | — | Self-review and draft PR | skipped — superseded | — |
| T5 | implement | — | Storage and resolver | New `src/lib/provider-accounts.ts`: `providerAccounts` field on `ShellConfig`; `providerTypeOf`, `providerAccountName`, `listProviderAccounts`, `nextAccountId`, `addProviderAccount`, `renameProviderAccount`, `removeProviderAccount` (record + its key/grant/endpoint), name validation, `accountCredentialEnv`, `isAccountableType` (refuses ollama and custom providers). Tests: `src/lib/provider-accounts.test.ts`. | AC2, AC3, AC10 |
| T6 | implement | T5 | Provider construction and OAuth per account | `makeProvider` switches on the type and takes credentials from `accountCredentialEnv`; `providerDescriptorId`; `realMakeProvider`/`oauthCredentialsFor`; `grants.ts` type checks; `openai-subscription.ts` grant key, lock file and in-flight map per account; `login.ts` `loginDeviceCode`/`refreshProviderGrant` (explicit copilot vs grok)/`refreshSavedGrants` over accounts, copilot endpoint per account; `subscription-models.ts`/`live-codex-models.ts` per account. Tests: `src/harness/provider/make-provider.accounts.test.ts`, `src/lib/oauth/accounts.test.ts`. | AC1, AC2, AC7 |
| T7 | implement | T5 | Registry, discovery, catalogue, policies, per-type data | `providerByName`/`connectionProviderByName` for an account id; `catalog.ts` helpers by type; `hasCredential`/`defaultModelFor`; `providerClass`; `isProviderIdExternal`/`externalBlockReason` by id or type; `detectProviders` one row per account; `provider-catalog.ts`; model profiles fall back to the type's; `turn-cost`, `shell-events`, `model-limits`, `provider-default`; `disconnectProvider` for an account; reserved-name checks for custom providers. Tests: `src/lib/provider-accounts.policy.test.ts`. | AC5, AC6, AC10 |
| T8 | implement | T6, T7 | CLI | `keryx auth login <type> --new [--name]`, `keryx auth login <accountId>`, `keryx providers add <type> [--name] [--key-stdin]`, `keryx providers rename <id> <name>`, accounts in `list/status/test/remove`. Tests: `src/commands/providers.accounts.test.ts`. | AC3, AC8, AC9 |
| T9 | implement | T6, T7 | ACP + Desktop | ACP rows carry name and `accountOf`; `_keryx/providers/connect` and `_keryx/providers/login` take `newAccount: {name?}` and return the created id (challenges carry it); new `_keryx/providers/rename`; ProvidersDialog "Add another account", Name field, rename and disconnect per account; picker choice and Composer chip show the account name. Tests: `src/acp/shell-providers.test.ts`, `apps/desktop/src/session/ProvidersDialog.dom.test.tsx`, `Composer.dom.test.tsx`. | AC3, AC4, AC8, AC9, AC10 |
| T10 | implement | T6, T7 | TUI | `/connect` Add tab "+ another account" for a connected provider → name prompt → `runProviderConnectSequence` with the new id; `collectCredential` guard per account; Connected rows show the name; rename and disconnect per account. Tests: `src/tui/connect-accounts.test.ts` (behavioural; no new source-text audits of `tui-shell.ts`). | AC3, AC4, AC8 |
| T11 | verify | T8, T9, T10 | Verify | Run every AC command, `bun run typecheck`, lint on changed files, `keryx health run`; regression files of AC11. | all |
