# Acceptance Criteria

Rules:

- Criteria lines use the exact format `- ACn: <criterion>`.
- Every criterion ends with [verify: exec `<command>`],
  [verify: invariant `<command>`], [verify: judged] or
  [verify: none — <reason>].
- After `flow freeze` this file is checksum-protected: any edit outside
  `keryx flow ac update` fails every gate and status transition.
- Completion requires every ACn to be confirmed via
  `keryx flow ac confirm <id> <ACn>`.

## Criteria

- AC1: Two `openai-codex` accounts (`openai-codex` and `openai-codex-2`) each keep their own OAuth grant: a provider built for either sends that account's access token and ChatGPT account id, refreshing one account's token neither reads nor rewrites the other's grant, and two accounts refreshing at the same time do not wait on one lock or share one in-flight refresh. [verify: exec `bun test src/lib/oauth/accounts.test.ts src/harness/provider/make-provider.accounts.test.ts`]
- AC2: Two DeepSeek accounts with different API keys: a request built for each carries its own key in the Authorization header; the second account's key is never written to `apiKeys`, `process.env` or the environment handed to child processes. [verify: exec `bun test src/harness/provider/make-provider.accounts.test.ts src/lib/provider-accounts.test.ts`]
- AC3: A new account's default name is its id (`<type>-<n>`, the next `n ≥ 2` never issued for that type: a removed account's id is never reused); the operator can set a name when adding and rename later from the CLI, Keryx Desktop and the TUI; a duplicate, empty or control-character name is refused with a message; the name is what the provider lists and model pickers show. [verify: exec `bun test src/lib/provider-accounts.test.ts src/commands/providers.accounts.test.ts src/acp/shell-providers.test.ts src/tui/connect-accounts.test.ts && cd apps/desktop && bun test src/session/ProvidersDialog.dom.test.tsx src/session/Composer.dom.test.tsx`]
- AC4: A session switched to a model of another account of the same type (Desktop model picker over ACP, TUI `/connect` → pick) needs no login or key prompt, and its next provider request uses the chosen account's credential. [verify: exec `bun test src/acp/shell-providers.test.ts src/tui/connect-accounts.test.ts`]
- AC5: `keryx routing set <category> <accountId>/<model>`, a model tier holding an account's model and a review launch pool holding one route the work to that account, built with that account's credential and saved endpoint. [verify: exec `bun test src/lib/provider-accounts.policy.test.ts`]
- AC6: A provider type on the `keryx external` block list blocks every account of that type when external sending is off, in subagent routing, the TUI route, unattended runs and review planning. · sensitive: failure-scenario [verify: exec `bun test src/lib/provider-accounts.policy.test.ts`]
- AC7: Refreshing a `github-copilot` account other than the first posts its token only to GitHub's endpoint and saves the plan endpoint under that account, never under the first account and never to the xAI endpoint. · sensitive: failure-scenario [verify: exec `bun test src/lib/oauth/accounts.test.ts`]
- AC8: Removing an account (CLI `keryx providers remove <id>`, Desktop Disconnect, TUI Disconnect) deletes that account's key, grant, endpoint and record and nothing of the first account or any sibling account. [verify: exec `bun test src/commands/providers.accounts.test.ts src/acp/shell-providers.test.ts`]
- AC9: A failed add — a key the live check rejects, or a cancelled or failed device login — leaves no account record, key, grant or endpoint behind, and the error is shown on the surface that started it. · sensitive: failure-scenario [verify: exec `bun test src/commands/providers.accounts.test.ts src/acp/shell-providers.test.ts`]
- AC10: Adding an account of `ollama` or of a custom provider is refused with a message, and a custom provider cannot be created under an id an account holds or could be given. [verify: exec `bun test src/lib/provider-accounts.test.ts src/acp/shell-providers.test.ts`]
- AC11: A config with no `providerAccounts` behaves exactly as before: the existing provider, auth, ACP provider/model and TUI connect test files pass with their expectations unchanged. [verify: exec `bun test src/commands/providers.test.ts src/commands/providers.disconnect.test.ts src/commands/auth.test.ts src/acp/shell-providers.test.ts src/acp/models.test.ts src/tui/connect-modal.test.ts src/tui/connect-provider-buttons.test.ts src/harness/provider/make-provider.test.ts`]
- AC12: With two real ChatGPT logins in Keryx Desktop, the operator switches between them from the provider chip without a login prompt and a turn on each account succeeds. [verify: judged]
