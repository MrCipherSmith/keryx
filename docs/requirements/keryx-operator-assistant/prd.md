# Keryx Operator Assistant: PRD
Version: 0.2.0

Status: A0-A1 implemented (flow 540, PR 1529); A2-A4 future. R3, R12 and R18 are `future`; the other requirements are implemented for A0-A1 only, with the limits named in each Status line and in the specification section "Known gaps after A0-A1".

## Problem

Several sessions run at once, in several projects and on several machines. Each one stops and waits for the operator: a tool approval, a clarifying question, a review confirmation. Most of these are routine and low risk, but each one still needs the operator's attention, wherever the session happens to be. Today only a client attached to that exact session can answer. The existing Telegram path delivers a question to the operator but has no one in front of it who can answer the routine ones, and the permission modes (`ask`, `trust`, `auto`) are per session and all-or-nothing.

## Goal

A persistent per-machine assistant that answers the requests the operator has granted it rights over, escalates the rest to the operator in Telegram with a short explanation and a suggested answer, and leaves a decision record for every answer. The operator can read, revoke and tighten what it did.

## Users

- The operator running several sessions in Keryx Desktop and Keryx Shell, on one or more machines.
- A session (agent) that raises an approval request or a question and needs an answer.
- Anyone auditing what was decided on the operator's behalf.

## Requirements

### Process and model

**R1.** One assistant process per machine, with its own data directory, independent of any session or project, started and stopped from Desktop and from the CLI.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/process.test.ts`

**R2.** The assistant resolves its model through the global routing tiers (`light` for triage, `standard` for judgement) and never stores a model id. A change to the routing config takes effect without a restart.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/model-tier.test.ts`

**R3.** The assistant has a spend cap enforced by governance. When the cap is reached it stops answering and escalates everything.
Status: future.
Verification: exec `bun test src/assistant/spend-cap.test.ts`

### Seeing sessions

**R4.** The assistant has one read-only list of every live session on the machine, across projects, built from the remote-session registry, Hub sessions and bus presence. It shows project, session name and pending request count.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/session-feed.test.ts`

### Interception and answering

**R5.** A request (tool approval, `ask_user` question, review confirmation) from a session that opted in goes to the assistant before it goes to a human. The interception sits behind one `AnswerProvider` interface returning `answer` or `escalate`. A request from a session that did not opt in is untouched.
Status: implemented for A0-A1 (flow 540, PR 1529); automatic answers and the child-agent path are A2.
Verification: exec `bun test src/assistant/answer-provider.test.ts`

**R6.** If the assistant is stopped, unreachable, over its cap, or fails to answer within its deadline, the request goes to the operator as if the assistant did not exist. It never denies by default and never allows by default.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/fail-open-to-human.test.ts`

**R7.** The deciding layer is deterministic code over a rights file. The model proposes an answer and a reason. Code decides whether that proposal may be sent. The model cannot widen its own rights.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/rights-policy.test.ts`

**R8.** A hard floor of request classes is never answered automatically, in any mode and by any rights file: agent launch outside Keryx limits, publish or push, destructive shell, any request the permission layer marks as escalated, any request whose asker is the assistant itself, and any request in a class the assistant cannot classify.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: invariant `bun test src/assistant/never-auto-floor.test.ts`

**R9.** The assistant sees only the request fields (kind, tool, arguments, project, session name, stated reason). It never receives the asking agent's reasoning, and it treats tool output and question text as untrusted data.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/input-minimisation.test.ts`

**R10.** An answer is never sent against stale state. If the session state differs from the state recorded when the request was raised, the answer is dropped and the request is asked again.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/stale-answer.test.ts`

### Rights and modes

**R11.** The rights file belongs to the operator. The assistant has no tool that writes it, the file carries no write bit, and the process refuses to answer if it finds one; a deliberate `chmod` by code running as the same user is out of reach of this check and is a stated limit. A default or floor class set to `answer` is rejected at load. In phases A0-A1 the value `answer` is treated as `suggest-only`. It lists, per request class and per project, `answer`, `suggest-only` or `never`. The default for every class is `suggest-only`.
Status: implemented for A0-A1 (flow 540, PR 1529); `answer` is treated as `suggest-only`.
Verification: exec `bun test src/assistant/rights-file.test.ts`

**R12.** A circuit breaker stops automatic answering after a configured number of consecutive escalations, denials or errors, or on a flood of requests, and tells the operator. It stays stopped until the operator resets it.
Status: future.
Verification: exec `bun test src/assistant/circuit-breaker.test.ts`

### Telegram

**R13.** Each machine's assistant is a bot of its own and posts into one topic of a shared Telegram supergroup, named for the machine. An escalation is one message: what is asked, project and session, why it was escalated, the suggested answer with its reason, and buttons. The topic is verified to exist before each send.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/telegram-escalation.test.ts src/assistant/telegram-topic.test.ts`

**R14.** Buttons are idempotent: a second press, a press on an answered request, or a press by a user who is not allowed is ignored, and the message shows the answered state. A send failure or an unanswered timeout leaves the request with the operator's other channels and records `undelivered`.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/telegram-callbacks.test.ts`

**R15.** Pending requests survive a restart of the assistant or of Keryx: each request has a durable row with a status, and the assistant resumes the pending ones.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/restart-recovery.test.ts`

**R19.** The assistant's Telegram connection works from a machine behind a TLS-inspecting corporate proxy. It uses long polling (outbound HTTPS only, no inbound endpoint), honours `HTTPS_PROXY` and the usual proxy variables, and trusts extra root certificates named by `NODE_EXTRA_CA_CERTS` or the system store. A failure caused by a blocked or intercepted connection is reported distinctly from an invalid token and from a network outage, with the host that failed. It does not tunnel around, disguise or disable the proxy.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/telegram-proxy.test.ts`

### Audit and control

**R16.** Every answer, whether by the assistant or by the operator through it, is written to the decision journal with request id, session, project, class, matched rule, rights file version, model, and who decided. The operator can revoke one answer, and can stop the assistant at once.
Status: implemented for A0-A1 (flow 540, PR 1529); the assistant's own journal, mirroring into `src/decisions` deferred.
Verification: exec `bun test src/assistant/audit-journal.test.ts`

### Interfaces

**R17.** Keryx Desktop has a global assistant panel, outside any project window, with a chat, the session list, a pending-requests view, and settings for tier, rights, spend cap and Telegram. Keryx Shell has an `/assistant` command with the same status and the pending list.
Status: implemented for A0-A1 (flow 540, PR 1529); read-only surface only (Shell `/assistant`, read-only Desktop panel), chat, settings and rights editor are A3.
Verification: exec `bun test apps/desktop/src/assistant/ src/commands/assistant.test.ts`

**R18.** Each capability reachable through the assistant has a Desktop surface and a Shell surface, or states in this package why it has only one.
Status: future.
Verification: judged

## Success criteria

### Release criteria

1. `bun run check:static` passes on the branch.
2. Every requirement R1-R17 has a passing test at the path named in its `Verification:` field.
3. A test proves that each class in the R8 floor is escalated under a rights file that says `answer` for it.
4. A test proves that stopping the assistant mid-request leaves the request with the operator, with no allow and no deny recorded.
5. A live run against a fake Telegram Bot API posts one escalation, handles a duplicate press, and returns the answer to the session (`bun test src/assistant/telegram-live-fake.test.ts`).
6. Desktop and Shell show the same pending list for the same state.

### Outcome criteria

1. After one week of use in suggest-only mode, the share of suggested answers the operator accepted unchanged is read from the decision journal. Target not set; measured to decide which classes may move to `answer`.
2. After classes are moved to `answer`, the number of approval prompts that reach the operator per session-hour is compared with the suggest-only week, using the decision journal. No baseline exists from before the assistant, so that first week is the baseline.
3. Wrong answers the operator revoked are counted from the journal each week. Observation: `keryx governance report` once it reads the new records. A single revoked answer in a never-auto class is treated as a defect.
4. Operator trust in answering from the Telegram topic of another machine: not measured — no instrument exists and one would have to be built for a single user.

## Risks

- Prompt injection through request text or tool output tries to make the assistant approve something. Mitigated by R7, R8 and R9. Not eliminated.
- Approval fatigue moves from the operator to the escalation topic. Mitigated by the suggest-only default and by grouping, which this package does not yet specify.
- A sub-agent or child agent bypasses the gate. Mitigated by R5 only for sessions that opted in; the managed child channel needs the same interception, and the plan carries it as a task.
- Telegram quirks: duplicate callbacks, a deleted topic that still accepts messages, stale cached topic ids. Mitigated by R13 and R14.
- Several machines in one group: bots do not see each other's messages, and a request belongs to the topic of its own machine. Answering one machine's request from another machine's topic is an open decision.
- The model is wrong and the operator trusts it. Mitigated by the rights floor, the journal and revoke, not by the model.

## Recommendation

Build in this order: suggest-only first, so no request is answered without the operator; automatic answering only for classes the operator moves to `answer` after reading a week of suggestions. Reuse the Telegram path of the existing transport and desktop packages and add only the interception seam, the rights policy and the assistant topic. Freeze the acceptance criteria with the operator before implementation.
