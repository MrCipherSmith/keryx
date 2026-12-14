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

Draft for the operator's review. Not frozen. Scope: phases A0 and A1 of `docs/requirements/keryx-operator-assistant/`.

## Criteria

- AC1: `keryx assistant start` and `stop` run one assistant process per machine with its own data directory, and `keryx assistant status` lists the machine's live sessions with project, session name and pending count. [verify: exec `bun test src/assistant/process.test.ts src/assistant/session-feed.test.ts`]
- AC2: The assistant resolves its model through the routing tiers and re-reads the routing config without a restart; no model id is stored in its data directory. [verify: exec `bun test src/assistant/model-tier.test.ts`]
- AC3: A request from an opted-in session is offered to the assistant through one `AnswerProvider` interface before it reaches a human; a session that did not opt in is untouched. [verify: exec `bun test src/assistant/answer-provider.test.ts`]
- AC4: When the assistant is stopped, unreachable, past its deadline or failing, the request reaches the operator as if the assistant did not exist, with no allow and no deny recorded. [verify: exec `bun test src/assistant/fail-open-to-human.test.ts`]
- AC5: Every request class in the floor (unbounded agent launch, publish, destructive, escalated by the permission layer, self-request, unknown) is escalated under a rights file that says `answer` for it, and a rights file that sets such a class to `answer` is rejected at load. [verify: invariant `bun test src/assistant/never-auto-floor.test.ts src/assistant/rights-file.test.ts`]
- AC6: The assistant has no tool that writes the rights file and finds a write bit on it refuses to answer; the default for every class is `suggest-only`; a default or floor class set to `answer` is rejected at load; in this flow `answer` is treated as `suggest-only`; and a model output cannot change the decision (the decide step is code). [verify: exec `bun test src/assistant/rights-file.test.ts src/assistant/rights-policy.test.ts`]
- AC7: The model receives only kind, tool, arguments, project, session name and stated reason of a request, never the asking agent's reasoning, and request text is wrapped as untrusted data. [verify: exec `bun test src/assistant/input-minimisation.test.ts`]
- AC8: A suggest-only request posts one Telegram message in the machine's topic containing the request, project and session, the reason for escalation, the suggested answer with its reason, and buttons; no answer reaches the session until a button is pressed. [verify: exec `bun test src/assistant/telegram-escalation.test.ts`]
- AC9: A duplicate press, a press on an answered request and a press by a user who is not allowed change nothing, and a send failure or timeout records `undelivered` and leaves the request with the operator. [verify: exec `bun test src/assistant/telegram-callbacks.test.ts`]
- AC10: The topic is verified to exist before each send and its id is read again on every send. [verify: exec `bun test src/assistant/telegram-topic.test.ts`]
- AC11: A pending request survives a restart of the assistant and is shown again and answerable exactly once. [verify: exec `bun test src/assistant/restart-recovery.test.ts`]
- AC12: An answer is dropped and the request asked again when the session state changed since the request was raised. [verify: exec `bun test src/assistant/stale-answer.test.ts`]
- AC13: Every answer is written to the decision journal with request id, session, project, class, matched rule, rights version, model and who decided, and `keryx assistant revoke <id>` marks one answer revoked. [verify: exec `bun test src/assistant/audit-journal.test.ts`]
- AC14: Keryx Shell shows the pending list through `/assistant` and `keryx assistant pending`, and Keryx Desktop has a read-only panel with the session list and pending requests that matches the Shell for the same state. [verify: exec `bun test src/commands/assistant.test.ts apps/desktop/src/assistant/`]
- AC15: A live run against a fake Telegram Bot API posts one escalation, handles a duplicate press, and returns the operator's answer to the session. [verify: exec `bun test src/assistant/telegram-live-fake.test.ts`]
- AC16: `bun run check:static` passes on the branch. [verify: exec `bun run check:static`]
- AC17: Requirements package version and roadmap row are updated to match what shipped, with phases A2-A4 still marked future. [verify: judged]
- AC18: The assistant's Telegram connection uses long polling only, honours HTTPS_PROXY and NO_PROXY, trusts extra root certificates from NODE_EXTRA_CA_CERTS or the system store, and reports a blocked or intercepted connection (proxy-blocked, tls-untrusted) distinctly from an invalid token and from a network outage, naming the host; no code path tunnels around or disables the proxy. [verify: exec `bun test src/assistant/telegram-proxy.test.ts`]
