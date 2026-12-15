# Keryx Operator Assistant: Specification
Version: 0.2.0

Status: A0-A1 implemented (flow 540, PR 1529); A2-A4 future. Parts of this specification that belong to A2-A4 (automatic answers, circuit breaker, spend cap, Desktop chat and settings, several machines) are planned, not built. Where an existing seam is named, it was found in the code on main at bde606294.

## 1. Identity

- Module name: `assistant`. Planned code: `src/assistant/`, Desktop panel `apps/desktop/src/assistant/`, Shell command `src/commands/assistant.ts`.
- CLI: `keryx assistant start|stop|status|pending|rights|revoke <id>|reset-breaker`.
- One process per machine. Data directory: `<keryx-global-dir>/assistant/` (the user-global keryx directory that already holds `remote/`).

## 2. Storage

```text
<keryx-global-dir>/assistant/
  state/             durable request rows and the breaker state (format chosen in plan task A0.2)
  rights.json        the rights file; written only by the operator (section 4)
  config.json        telegram topic, deadlines, breaker limits
  journal/           local copy of what was written to src/decisions
```

The assistant process opens `rights.json` read-only and has no tool that writes it. The file mode is `0444`, and the process checks on every read that no write bit is set, refusing to answer otherwise. Limit, stated honestly: the process runs as the operator's own user, so the mode check stops accidents and a model-driven write through the assistant's own tools, not a deliberate `chmod` by code running as the same user. A separate user or an immutable flag is the stronger option and is task A1.3's open choice.

## 3. Request pipeline

```text
request raised -> AnswerProvider.consider(request)
  1 classify          -> class | unknown
  2 floor check       -> if class in floor or unknown: escalate
  3 rights lookup     -> never | suggest-only | answer
  4 breaker, cap     -> if tripped or over cap: escalate
  5 model proposes    -> { answer, reason, confidence }   (tier light, then standard)
  6 code decides      -> answer only if rights = answer and proposal is within the class's allowed answers
  7 re-check state    -> if session state changed since raise: drop and ask again
  8 deliver           -> send answer, write journal
  otherwise           -> escalate to the operator with the proposal as suggestion
```

`AnswerProvider` returns `answer | escalate`. Unavailability, a timeout, an exception, or a cap return `escalate`.

### 3.1 Request classes

| Class | Examples | Floor |
|---|---|---|
| `read-only-tool` | read, search, list | no |
| `project-write` | edit or create files in the project | no |
| `project-shell` | shell command inside the project, non-destructive | no |
| `question-clarify` | `_keryx/ask_user` with a bounded set of options | no |
| `review-confirm` | review confirmation prompts | no |
| `agent-launch-unbounded` | agent launch outside Keryx limits | yes |
| `publish` | push, release, merge, post externally | yes |
| `destructive` | delete, reset, force, drop | yes |
| `escalated-by-permission-layer` | any request `permissionIsEscalated` flags | yes |
| `self-request` | request raised by the assistant | yes |
| `unknown` | anything the classifier cannot place | yes |

The class names above are the spec's; the classifier is built in task A1.2 from the existing permission reason codes in `src/acp/permission.ts`.

### 3.2 What the model sees

Kind, tool name, arguments, project name, session name, and the stated reason. It does not see the asking agent's reasoning, earlier messages, or other requests. Text from the request is wrapped as untrusted data in the prompt.

## 4. Rights file

```json
{
  "version": 1,
  "default": "suggest-only",
  "classes": { "read-only-tool": "answer", "project-write": "suggest-only" },
  "projects": { "<project-path>": { "project-shell": "never" } },
  "breaker": { "consecutive": 3, "flood": 20 },
  "deadlineSeconds": 120
}
```

- Classes in the floor accept only `never` or `suggest-only`; a file that sets one to `answer`, or that sets `"default": "answer"`, is rejected at load and the assistant refuses to start.
- In phases A0-A1 the value `answer` is loaded and validated but treated as `suggest-only`: nothing is answered without a button press. Automatic answering starts in A2.
- The rights file version is recorded in every journal record.
- The assistant cannot write this file. Its own tools do not include a write to it.

## 5. Telegram contract

- One bot per machine; one shared supergroup; one topic per machine named `<host> assistant`.
- Topic checked before each send with a probe that confirms the returned `message_thread_id`; the topic id is read again from state on every send, never cached.
- Escalation message, in this order: the request in one line; project and session; the reason for escalation; the suggested answer with its reason; buttons.
- Callback data: `ast:<verb>:<requestId>`, at most 64 bytes in total, so `requestId` is at most 40 bytes. Verbs: `allow`, `deny`, and `other`, which opens a reply in the topic whose text becomes the operator's own answer.
- A button press is handled only when the request row is `pending`, the chat matches, and the user passes the single allow-check. That check tests both the sender id and the chat id and denies when its config is missing.
- A send failure sets the row `undelivered`; a deadline (`deadlineSeconds`) sets the row `dropped`. In both cases the request is not answered; it stays with the other channels.
- Rate: one budget per chat with a priority lane for escalations and a background lane for status.
- Corporate networks: the bot connection uses long polling only and needs no inbound endpoint. It honours `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`, and trusts extra root certificates from `NODE_EXTRA_CA_CERTS` or the system store, because a TLS-inspecting proxy re-signs `api.telegram.org`. Errors are classified as `proxy-blocked` (the proxy refused or returned a block page), `tls-untrusted` (certificate chain not trusted, with the issuer named), `token-invalid` (Telegram answered 401) or `network-down`; each names the host that failed. No code path tunnels around or disables the proxy; if the proxy blocks the host, the fix is an allow rule or a trusted certificate, and the assistant says so.
- Voice replies: not in scope for A0-A2.

### 5.1 Files created by phase A1 (Telegram and journal)

Added in 0.1.4 to record what flow 540 task T7 built; no requirement above changed.

- `<assistant dir>/bot-token`: the assistant's own bot token, owner-only. It is never the serve-side hub's `remote/bot-token`.
- `<assistant dir>/config.json`, `telegram` block: `chatId`, `allowedUserIds`, `topicName` (default `<hostname> assistant`). Without `chatId` and `allowedUserIds`, or without the token file, the assistant stays idle on Telegram and `status` shows `telegram: not-configured`.
- `<assistant dir>/telegram-poller.lock`: the assistant's own `getUpdates` lock. The hub's `remote/poller.lock` is never read or written.
- `<assistant dir>/inbox/<id>.escalation.json`: the posted message id, topic id and the text as sent, kept beside the row. It is a separate file so the request and resolution formats do not change.
- `<assistant dir>/journal/decisions.jsonl`: the assistant's own append-only decision journal (records of `AssistantDecision` plus session, project and class, and revocation records). Mirroring into `src/decisions` is deferred.
- The assistant topic record lives in the shared service-topics file, `<keryx-global-dir>/remote/service-topics.json`, written through `ServiceTopics` under the topic's name (the hub's file, not a file of the assistant's own), and is read again on every send. The probe is `sendChatAction` with `messageThreadId`; a refusal that names the topic makes the assistant forget the id, create the topic again and retry once.
- Source: `src/assistant/telegram-config.ts`, `telegram-topic.ts`, `telegram-lock.ts`, `escalation.ts`, `callbacks.ts`, `journal.ts`; wired into `process.ts`.

### 5.2 Known gaps after A0-A1

Stated so the package does not claim more than the code does.

- Automatic answers are not enabled. `answer` in the rights file is loaded and validated but treated as `suggest-only`; nothing is answered without a button press (A2).
- The stale-state reference (`sessionStateRef`) is minted by the session but compared only through the race abort: the answer is dropped when the session's own race has already ended, not by comparing the reference to the live session state.
- The assistant topic record is stored in the hub's shared service-topics file (`remote/service-topics.json`), not in a file of the assistant's own.
- Mirroring the assistant journal into `src/decisions` is deferred; R16 is met by the assistant's own `journal/decisions.jsonl`.
- `keryx assistant telegram` config is read per press, not cached, so a config change applies to the next press and a missing or unreadable config denies it.
- The Desktop panel is read-only: session list and pending requests. Chat, settings and the rights editor are A3.
- Tests were not run locally for this revision; they run in CI.

## 6. Data contracts

The contracts below are inline in this version. Machine-readable `schemas/*.json` for the rights file, `AssistantRequest` and `AssistantDecision` are produced in task A0.2 and referenced from here when they exist.

`AssistantRequest`: `id`, `sessionId`, `project`, `class`, `kind`, `tool`, `args`, `reason`, `raisedAt`, `sessionStateRef`.

`AssistantDecision`: `requestId`, `outcome` (`answered` | `escalated` | `dropped`), `answer`, `ruleMatched`, `rightsVersion`, `model`, `decidedBy` (`assistant` | `operator`), `decidedAt`.

`decidedBy: assistant` is written through the `src/decisions` journal. The assistant cannot write `decidedBy: operator`; only a verified operator answer from Telegram, Desktop or Shell can.

## 7. Integration points (found on main, not verified to fit)

- Interception seam: the approval and choice calls in `src/remote/client.ts` (`askApproval`, `askChoice`) and the ACP prompts `session/request_permission` and `_keryx/ask_user` in `src/acp/server.ts` and `src/acp/ask-user.ts`. Child agents pass through `decideChildRequest` in `src/acp/child-channel-gate.ts`.
- Model tiers: `resolveRoutingDecision` in `src/harness/routing/resolver.ts` and `routingDigest` in `src/harness/routing/config.ts`.
- Sessions: `src/remote/registry.ts`, `src/acp/hub-sessions.ts`, the bus presence in `src/bus`.
- Spend: `src/governance/spend.ts`.
- Decisions: `src/decisions`.
- Desktop: `AcpClient` in `apps/desktop/src/acp/client.ts`, settings in `RoutingSettings.tsx`, panels registered through `sideSlots.ts`.
- Telegram: `src/remote/hub.ts`, `command-router.ts`, `service-topics.ts`. Whether service topics can host the assistant chat is an open question (plan task A0.1).

## 8. Acceptance criteria

1. A session that opted in and raises a `read-only-tool` request under `answer` is answered by the assistant, and the journal has one record with `decidedBy: assistant`.
2. The same request under `suggest-only` produces one Telegram message with a suggested answer, no answer reaches the session until a button is pressed, and the journal records `decidedBy: operator`.
3. For each floor class, a rights file set to `answer` is rejected at load.
4. Stopping the assistant while a request is pending leaves the request with the operator. No allow and no deny is recorded for it.
5. A duplicate button press changes nothing.
6. A request whose session state changed before delivery is dropped and asked again.
7. After a restart, a pending request is shown again and can still be answered once.
8. Revoking an answer sets the record to revoked and shows it in Desktop and Shell.
9. The Desktop panel and `keryx assistant pending` show the same pending list for the same state.
10. With a spend cap of zero, every request is escalated.

Verification for each criterion is the test named in the PRD requirement it covers. Mapping of specification criteria to the PRD requirements and tests:

| Criterion | Requirement | Test |
|---|---|---|
| 1 | R5, R16 | `src/assistant/answer-provider.test.ts` (A2), `audit-journal.test.ts` |
| 2 | R13, R14, R16 | `telegram-escalation.test.ts`, `audit-journal.test.ts` |
| 3 | R8, R11 | `never-auto-floor.test.ts`, `rights-file.test.ts` |
| 4 | R6 | `fail-open-to-human.test.ts` |
| 5 | R14 | `telegram-callbacks.test.ts` |
| 6 | R10 | `stale-answer.test.ts` |
| 7 | R15 | `restart-recovery.test.ts` |
| 8 | R16 | `audit-journal.test.ts` |
| 9 | R17 | `src/commands/assistant.test.ts`, `apps/desktop/src/assistant/` |
| 10 | R3 | `spend-cap.test.ts` (A2) |

Criteria 1 and 10 need phase A2 and are not in flow 540; the flow's own criteria are in its `acceptance-criteria.md`.
