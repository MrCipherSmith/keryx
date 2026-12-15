# Keryx Operator Assistant: Implementation Plan
Version: 0.2.0

Status: A0-A1 implemented (flow 540, PR 1529); A2-A4 future. Each phase ends with a state the operator can use and stop at.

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

### A3 Desktop and Shell surfaces

- A3.1 Desktop global panel: chat, session list, pending view. Covers R17.
- A3.2 Desktop settings: tier, rights editor that writes the rights file as the operator, cap, Telegram.
- A3.3 Shell `/assistant` command and `keryx assistant` subcommands. Covers R17.
- A3.4 Parity check: same pending list in both surfaces. Covers R18.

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
| R17 | A1.8 (read-only slice), A3.1, A3.3 |
| R18 | A3.4 |
| R19 | A1.9 |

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
