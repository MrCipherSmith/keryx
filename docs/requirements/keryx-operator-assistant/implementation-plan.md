# Keryx Operator Assistant: Implementation Plan
Version: 0.3.1

Status: A0-A1 implemented (flow 540, PR 1529); A3 reshaped on 2026-12-15 and implemented in flow 541; A2 and A4 future. Each phase ends with a state the operator can use and stop at. A3 does not depend on A2: it adds the chat agent and the settings, not automatic answers.

## Phases

### A0 Foundations (no request is answered)

- A0.1 Spike: confirm whether `src/remote/service-topics.ts` can host the assistant topic, and whether one bot per machine in a shared supergroup works against a fake Bot API. Result recorded in the package.
- A0.2 Decide the durable store format (existing session store or a small file store) and write the restart contract. Covers R15.
- A0.3 `src/assistant/` skeleton: process, `status`, `start`, `stop`, data directory, `config.json`. Covers R1.
- A0.4 Model tier resolution through routing with config re-read. Covers R2.
- A0.5 Session feed from the registry, Hub sessions and bus presence. Covers R4.

Exit: `keryx assistant status` lists the machine's sessions and shows the model it would use.

### A1 Suggest-only through Telegram

- A1.1 `AnswerProvider` interface and the interception at the remote client and the ACP prompts, opt-in per session. Covers R5, R6.
- A1.2 Request classifier from existing permission reason codes, with `unknown` as a floor class. Covers R8.
- A1.3 Rights file loader, floor validation, read-only mode check. In A0-A1 the value `answer` is loaded and validated but treated as `suggest-only`. The floor test (`never-auto-floor.test.ts`) lands here and is extended in A2.4. Open choice: a separate user or an immutable flag for the file. Covers R7, R8, R11.
- A1.4 Model proposal step with minimised input. Covers R9.
- A1.5 Telegram escalation message, callbacks, idempotence, topic verification, `undelivered`. Covers R13, R14.
- A1.6 Decision journal writes and revoke. Covers R16.
- A1.7 Stale-state re-check. Covers R10.
- A1.9 Corporate network support for the assistant bot connection: proxy variables, extra root certificates, classified errors (`proxy-blocked`, `tls-untrusted`, `token-invalid`, `network-down`). Covers R19.
- A1.8 Read-only surfaces: `keryx assistant pending`, the Shell `/assistant` view, and a read-only Desktop panel with the session list and pending requests. This is the slice of A3 that flow 540 needs; the chat, settings and rights editor stay in A3. Covers R17 in part.

Exit: every request of an opted-in session reaches the operator in Telegram with a suggested answer. Nothing is answered without a button press.

### A2 Automatic answers for granted classes

- A2.1 Deterministic decide step: answer only when rights say `answer` and the proposal is in the class's allowed set. Covers R7.
- A2.2 Circuit breaker and spend cap. Covers R3, R12.
- A2.3 Child-agent path through `decideChildRequest`. Covers R5 for children.
- A2.4 Floor invariants test covering every floor class under a permissive rights file. Covers R8.

Entry condition: one week of suggest-only data and the operator's decision on which classes to open (outcome criterion 1).

### A3 Assistant chat agent and settings (flow 541)

Reshaped by the operator on 2026-12-15 (decisions below). Implemented in flow 541 (A3.1 to A3.4). The live Desktop run of release criterion 7 in the PRD is a separate check.

- A3.1 Chat agent. The ACP profile `assistant`: `shell` behaviour, root pinned to `~/.keryx/assistant`, and the tools `projects_list`, `sessions_list` and `project_session_send` (through Desktop, approval per send). The approval relay of chat-session approvals to the assistant's own Telegram topic, verbatim and never answered. The Desktop chat: sidebar item with the Keryx mark, one session per app in its own ACP process, welcome-screen entry, the former status as a side section, the "Update keryx" / "Check again" gate, the "Use here" takeover of the singleton chat, a composer queue that comes back paused after a re-attach, and a single-process Restart. The Rust side forwards `send_to_project` to the target project's window. Covers R17 (chat), R20, R21, R22, R23.
- A3.2 Settings tab with the rights editor. An Assistant tab in the global Settings, in the project window and on the welcome screen, without a project connection: process start and stop, Telegram (token on standard input), tiers, deadline, and the rights editor. The CLI write verbs it calls: `keryx assistant config set|show`, `telegram set-users|set-topic`, `rights show|set`, documented in `docs/docs/cli-reference.md`. Covers R17 (settings), R24, R25, R26.
- A3.3 Shell read-only stays. Shell keeps the read-only `/assistant` view; no chat in `keryx shell`. The CLI verbs of A3.2 are the Shell side of every setting. Covers R18.
- A3.4 Parity. The capability table of R18 is checked against both surfaces, and Desktop and `keryx assistant pending` show the same pending list for the same state. Covers R18.

Exit: the operator talks to the assistant in Desktop, it lists the machine's projects and sends a message to a project session after an approval in the chat, and every assistant setting can be saved from the Settings tab and from the CLI.

### A4 Several machines

- A4.1 Topic-per-machine naming and the routing of a request to the topic of its own machine.
- A4.2 Decision on answering one machine's request from another machine's topic (open).
- A4.3 Rate budget lanes shared across the assistants in one group.

## Open decisions for the operator

1. Start in suggest-only (recommended), or allow `answer` for `read-only-tool` from the first release.
2. Default model tier for triage and for judgement.
3. Whether a request from machine X may be answered from the topic of machine Y.
4. Which request classes to open first after the suggest-only week.

## Requirement to task map

| Requirement | Tasks |
|---|---|
| R1 | A0.3 |
| R2 | A0.4 |
| R3 | A2.2 |
| R4 | A0.5 |
| R5 | A1.1, A2.3 |
| R6 | A1.1 |
| R7 | A1.3, A2.1 |
| R8 | A1.2, A1.3, A2.4 |
| R9 | A1.4 |
| R10 | A1.7 |
| R11 | A1.3 |
| R12 | A2.2 |
| R13 | A1.5 |
| R14 | A1.5 |
| R15 | A0.2 |
| R16 | A1.6 |
| R17 | A1.8 (read-only slice), A3.1, A3.2 |
| R18 | A3.3, A3.4 |
| R19 | A1.9 |
| R20 | A3.1 |
| R21 | A3.1 |
| R22 | A3.1 |
| R23 | A3.1 |
| R24 | A3.2 |
| R25 | A3.2 |
| R26 | A3.2 |

## Decisions from context collection (flow 540, T1)

Code facts found on main that change the plan; each is a decision of the implementing agent, open to the operator's reversal.

1. **Request channel (A0.2, A1.1).** No transport exists between a separate assistant process and session processes. Decision: a durable directory broker, modelled on `src/lib/serve-approvals-store.ts`. An opted-in session writes `<id>.json` into the assistant inbox, the assistant writes `<id>.resolution.json` with `O_EXCL`, and the session waits with a deadline and then falls back to its human legs. This gives R6 and R15 directly. A0.2 is therefore "store plus request channel".
2. **Interception seam (A1.1).** `RemoteClient.askApproval` and `askChoice` are Telegram transports, not the origin of requests. The seam is a new `assistant` leg in the race the ACP server already runs (`raceProjectedApproval`, `raceAskUser`) and `decideChildRequest` for children. There is no per-session opt-in field today; A1.1 adds one.
3. **Sessions and pending counts (A0.5, R4).** Live sources are the remote registry, session leases (`src/session/lease.ts`) and per-project bus presence; Hub sessions are stored sessions, not live ones. Pending counts are only readable for opted-in sessions, from the assistant's own rows. `status` states which sources it covers.
4. **Model tier (A0.4).** No new routing category. The assistant issues a routing request with `origin: "unattended"`, no user override and `recommendation.modelClass` of `light` or `standard`, and calls `runModelTurn` for the one-shot completion.
5. **Journal (A1.6).** The decision journal has no `decided-by` and is built for a randomised-arm study. Decision: the assistant keeps its own journal under its data directory, with the fields of AssistantDecision; mirroring to the repository decision journal is deferred and recorded as a gap, so R16's wording "written to the decision journal" is met by the assistant journal until then.
6. **Rights file writes (A1.3).** The config-dir guards require `readConfigFile` and `writeOwnerOnlyFile*`, which conflicts with a `0444` file. The assistant reads with `readConfigFile` and `statSync`; the operator-side writer arrives with A3.2.
7. **Telegram (A1.5).** A second bot cannot reuse `RemoteHub` (one token, one config, one poller lock). The assistant owns its token file, its poller and its lock, and reuses `BotApi`, `createHttpBotApi`, `FakeBotApi`, `ServiceTopics({dir})` and the outbound queue. `BotApi` has no topic probe; `sendChatAction` is the candidate.
8. **Surface cost (A1.8).** A new CLI verb needs rows in the CLI registry, usage and group help, `docs/docs/cli-reference.md` and import zones; a Shell slash command needs six edits; the Desktop panel needs a Rust command, a mirror in `dev/bridge.ts` and a view in `AppShell`. Desktop is checked separately (`cd apps/desktop && bun test src`).

## Operator decisions of 2026-12-15 (flow 541)

Taken by the operator after reviewing the read-only Desktop view of flow 540. They reshape A3.

1. The chat is a full agent.
2. It runs above projects: its own workspace (`~/.keryx/assistant`), it sees all projects and sessions, and it acts inside a project by starting or messaging that project's session through Desktop. Amended in review round 1 (operator decision): it is not barred from editing a project's files itself; it keeps the full shell roster, including the unconfined `shell_exec`, under the permission mode, where `trust` and `auto` lift approval.
3. Two roles, one brand: the chat agent is an ordinary agent session with its own approvals; the decider (R7-R9) stays narrow and never receives the chat.
4. Chat-agent approvals go to the chat card and to Telegram through the assistant's own bot. The assistant process relays them verbatim, without a model proposal; when the process is stopped they stay in the chat card only.
5. Acting in a project goes through Desktop, visible in the UI with an approval per send; it works while Desktop is open.
6. The Settings tab includes process, Telegram, config and the rights editor.
7. Sidebar icon: the existing `keryx-mark` asset for now, one asset that can be swapped for a mascot later.

Out of A3 by the same decision: A2 (automatic answers, circuit breaker, spend cap, child-agent path), A4, headless project sessions started without Desktop, a drawn mascot asset, mirroring the assistant journal into `src/decisions`, and a chat inside `keryx shell`.

Rejected for A3, with the reason:

- A third ACP profile branch through the server: about 51 `shellProfile` checks to touch. The profile is an alias of `shell` with a roster and a pinned root instead.
- Messaging other sessions over the agent bus: the bus is per project and absent from ACP, and session leases block a second driver. Desktop forwards the message instead.
- Background project sessions through `keryx trigger run`: headless and invisible in the project window.
- Reusing the project-bound session view for the chat: it is bound to project location, checkout, GitHub and flows.
- The `keryx serve` bot for chat-agent approvals: one bot per machine, the assistant's.
