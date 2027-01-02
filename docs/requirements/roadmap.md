# Requirements Roadmap
Version: 0.29.57

## Status

This roadmap tracks Metaproject requirements packages and their implementation
state. Runtime claims must be backed by source, tests, or a verification report.

Loose findings that have no package yet live in `backlog.md` beside this file —
work found while doing something else and deliberately left undone, each entry
carrying the measurement that found it and the reason it was not done then.

<!-- retired-spellings-ok: section — a dated record of what each release stated at the time; renaming commands inside it would make the record claim a spelling that did not exist on that date -->
> **Changelog**
>
> - **0.29.52** — [Telegram Roles Split](telegram-roles-split/README.md). **P1 and P3 on `main`, P0 and P4 partly done, P2 not started.** The assistant is the operator of all of Keryx Desktop; the remote hub owns every per-session topic. The package was written 2026-12-19 and is added here with its state as of 2026-12-24 and the live check of 2026-12-23. Left: per-session topics move to the hub with migration (P2), which waits for four owner answers and the missing live scenarios.
> - **0.29.51** — [Keryx Desktop: проверка изменений агента](keryx-desktop-change-review/README.md). **Implemented — merged in PR #1596 (298ceec87); owner acceptance in the built app pending.** R1–R9 landed through the feature branch (PRs #1564–#1594) after four review rounds and their fix PRs (#1597–#1619). Not verified: owner acceptance (AC1–AC18 unconfirmed), SSH paths on a real remote host, live render at 1440/768/390 in both themes; tests ran in CI only. Review minors from rounds 2–3 remain open. Package 0.3.0.
> - **0.29.50** — [Keryx Desktop: проверка изменений агента](keryx-desktop-change-review/README.md). Adds [implementation-plan.md](keryx-desktop-change-review/implementation-plan.md): checkbox tasks in waves (decisions and a contracts-and-skeleton seam first, then four parallel lanes — Rust git commands, review UI, Ask/Affected, Next to check — then integration, detach window and optional keryx changes for D1/D5), each task with dependencies, files, a done-when check and a model tier (Strong / Middle / Light). Still nothing implemented. Package 0.1.1.
> - **0.29.49** — [Keryx Desktop: проверка изменений агента](keryx-desktop-change-review/README.md). **Draft requirements; nothing implemented, no Flow, no frozen criteria.** Grew out of a comparison with RexIDE (kept in the package's `brainstorm.md` with P2/P3 candidates). Adds a full-width changes view on ⌘⇧D with an automatically chosen base (local edits, branch with unpushed commits, linked PR re-read before showing; no diff while the PR head is missing locally, a divergence mark when it differs from local HEAD; SSH projects through the remote panel path), a file tree, F7 hunk navigation, unified and side-by-side layouts, inline blame, "Ask" about a selected fragment (Side question while a turn runs, a plain message when idle), an "Affected" panel from the graph's `imports` and `calls` edges with stale-graph honesty, a "Not viewed" mark with a "Next to check" command, and detaching the view into its own window. Notifications, the Dock badge, Needs attention and line comments stay in the workspace-panels package; its "not implemented" status is stale for Changes, Files and the context meter, which exist in code. Owner decisions D1–D5 open (D5: symbol end line in the graph contract). Package 0.1.0.
> - **0.29.48** — [UX Guidelines Skill](keryx-ux-skill/README.md). **Implemented, not yet run in CI: research corpus plus the bundled `ux-guidelines` skill.** 250 UX guidelines in six reference files (foundations; IA, content and visual; components, forms and feedback; mobile, accessibility and ethics; AI and agent UX; evaluation methods), researched from nngroup.com and cross-checked against GOV.UK, Material, Apple HIG, Baymard, W3C WCAG 2.2, Microsoft HAX, Google PAIR and others; each guideline carries evidence links and a confidence level (218 consensus, 14 NN/g-only, 15 contested, 3 without an NN/g source). Ships `ux-guidelines` (modes build, review, lookup; 8 surface checklists; a generated `guidelines.index.json`) as the criterion source for `review-ui-ux` and the checklist source for `ui-craft` and `ui-direction`, without adding a second UX reviewer; severities stay with `ui-anti-slop.mdc` and the canonical rubric. `skills verify --bundled` from source: 72 skills, 0 findings. Package 0.2.0.
> - **0.29.47** — [Keryx Operator Assistant](keryx-operator-assistant/README.md). **A0-A1 implemented (flow 540, PR 1529); A3 implemented (flow 541); A2 and A4 future.** The operator reshaped A3 on 2026-12-15: a Desktop chat that is a full agent above projects (own workspace, lists projects and sessions, messages a project's session through Desktop with an approval per send, its approvals relayed verbatim to the assistant's Telegram topic and never auto-answered) and an Assistant tab in the global Settings with a rights editor and CLI write verbs. R17 and R18 rewritten, R20-R26 added; Shell keeps the read-only `/assistant` view. Package 0.3.3.
> - **0.29.46** — [Keryx Operator Assistant](keryx-operator-assistant/README.md). **A0-A1 implemented (flow 540, PR 1529); A2-A4 future.** Shipped: the per-machine assistant process, session feed, suggest-only escalation through Telegram with idempotent buttons and the `undelivered` and `dropped` rows, the rights file with its never-auto floor, the assistant's own decision journal with revoke, the Shell `/assistant` command and a read-only Desktop panel. Not enabled: automatic answers, circuit breaker, spend cap, Desktop chat and settings, several machines. Tests were not run locally; they run in CI. Package 0.2.0; known gaps are in specification section 5.2.
> - **0.29.45** — [Keryx Desktop: навигация, правая панель и GitHub](keryx-desktop-navigation/README.md). **Stages 0–4 on `main`; Stage 5 cleanup + built-app acceptance open.** Stages 0–4 shipped (kit, GitHub layer, item modal, side rail, GitHub group / four modules — PRs including #1500, #1501, #1507). Stage 5 drops leftover IssuesView origin wiring, adds [built-app-acceptance.md](keryx-desktop-navigation/built-app-acceptance.md) (operator-filled; empty until a person runs a built Desktop), updates package status. Owner two-week benefit note still empty. AC1–AC20 covered by Desktop CI tests; not claimed from a built app until the operator table says so. Package 0.4.0.
> - **0.29.44** — [Keryx Desktop: навигация, правая панель и GitHub](keryx-desktop-navigation/README.md). **Spec ready: decisions D1–D13 and criteria AC1–AC20 frozen by the owner on 2026-12-12; nothing implemented, no Flow.** Four main views instead of six; a vertical rail of side-panel groups replaces the six flat tabs and the title-bar toggles; Pull requests and Issues move into a GitHub group shown only while GitHub is connected, with details in a modal and full boards in an "Expand" modal; GitHub data, the watcher-status read and the Pull requests indicator move into a per-window layer first (GitHub polling stays with keryx on the project host). Decision D6 revises the title-bar toggles of Desktop Client D-13, which now carries a note.
> - **0.29.43** — [Hub session sync, shared metaproject and phone client](hub-session-sync/README.md). **All ten phases (P1 to P7) and the first round of review fixes are merged into the package branch `docs/hub-session-sync`; nothing is released and nothing is on `main`.** Proven by tests inside one process and by CI, plus a real-browser script run by hand (Chrome only). Not run: a deployed Hub, a second machine, a real phone, a real push service, real Telegram. Four more owner decisions (D-19 to D-22) settle rewind of a restored session, who controls a live share, restore with an unconfigured model, and the author of a live shell. User guide: `docs/docs/guides/team-hub-session-sync.md`; operator guide: `docs/docs/team-hub-deployment.md`.
> - **0.29.42** — [Hub session sync, shared metaproject and phone client](hub-session-sync/README.md). **Spec ready; implementation started 2026-12-07, nothing merged yet.** The owner settled every open decision, including the reversal of "no hosted shared memory". Phases land as separate pull requests into the package branch.
> - **0.29.41** — [Hub session sync, shared metaproject and phone client](hub-session-sync/README.md). **Draft requirements; nothing implemented, no Flow, no frozen criteria.** The Hub becomes a store for restorable session history — one-way upload from the local session store at turn boundaries, restore on any client as a new local session, private to the author by default — without executing agents. Adds more metaproject document kinds to Hub import and context sync, and a phone client as the installable Hub web application with Web Push plus links from Telegram. Seven open decisions remain for the owner freeze. Decided so far: personal tokens identify a person from the command line, synced sessions upload tool calls and results but no reasoning, and restore simplifies tool history for providers that need replay data.
> - **0.29.40** — [Keryx External Child Channel](keryx-external-child-channel/README.md) is implemented on `main`: status moved from "draft — not implemented" to "implemented; not yet run in Keryx Desktop". Waves 1 to 3 of its implementation plan are merged (contracts and escalation rules in `src/harness/external/child/`, channel core, gate, idle wake and review floor in `src/acp/child-channel*.ts`, Desktop views in `apps/desktop/src/session/`), and eleven scenarios ran with real `claude`, `codex` and Grok Build children through a script ACP client (`evidence/e2e-runs.md`). Not shown by a run: the Desktop application itself, `agy`, a review that clears the review floor, a child that repeats itself. Escalation thresholds are the specification's defaults, not tuned. Package 0.7.0.
> - **0.29.39** — [Keryx External Child Channel](keryx-external-child-channel/README.md). Draft requirements, nothing implemented. A parent-to-children channel inside one Keryx Desktop session: the model starts several external agents (`claude`, `codex`, `agy`, Grok Build) as managed children without waiting, receives every ended turn as a child message, sends follow-ups, stops a child, and is woken when idle under the wake cap. Children run headless, one turn at a time, continued by the vendor's session resume, each in its own git worktree and branch from the shared `src/worktree/` mechanism; a child's permission requests go to keryx's gate and a child never publishes. A child is started with a structured brief and ends every turn with a report in one JSON schema; keryx delivers an envelope with its own measurements and loop signals, and keryx continues a healthy child by itself, escalating to the parent by fixed rules when the child is done, needs context, is blocked, loops or drifts (no turn limit, up to ten children). The parent merges children's branches and merged work is held to review before publishing. One level; shown in the session tree and the Subagents tab. The agent bus is not changed. The headless and resume paths, each agent's permission tier, the ACP wake path and the Metaproject inside a child's worktree are unverified and are the first phase; Grok Build has no adapter yet.
> - **0.29.38** — [Keryx Desktop Review v2](keryx-desktop-review-v2/README.md). Draft requirements; stage 0 (board fixes without a model change) is implemented in Flow 516, stages 1-4 are not. Splits the Pull requests board into a GitHub-only view of pull requests and issues and a separate Reviews entity (one review per pull request and reviewer, with rounds), defines what a review does when the pull request head moves, adds "Open in session" binding for pull requests and issues, and plans one review registry for Desktop and agent sessions.
>
> - [Desktop Review v1 implementation](keryx-desktop-review/live-acceptance.md) — the project board, manual review, local watcher and automatic rules are implemented. The acceptance record identifies the live macOS and GitHub scenarios, controlled events and remaining field checks.
>
> - **0.29.37** — [Keryx Desktop Telegram](keryx-desktop-telegram/README.md). Spec ready for local service setup and management from Integrations, QR or manual bot pairing, token replacement and explicit sharing of a live Desktop ACP session with Telegram. Scope includes revision-checked bot changes, poller readiness and recovery, turn arbitration, delegated approvals, and live-bot acceptance. Desktop runtime implementation is planned.
>
> - **0.29.36** — [OpenSpec in Keryx Metaproject](keryx-metaproject-openspec/README.md). Spec ready for owner review. Plans a local source alongside Graph and Wiki, with specs, active changes, archive, search and evidence-backed links. Draft Flow intake is a later increment. Runtime planned.
>
> - **0.29.35** — [Keryx Desktop: рабочие панели и внимание](keryx-desktop-workspace-panels/README.md) и [Готовность worktree](keryx-worktree-readiness/README.md). Draft requirements: attention tracked in Rust across all project views and windows (notifications, Dock badge, a Needs attention group), Changes and Files side tabs with path-and-line comments and `@path`, a context meter with compact, native image input once keryx accepts images (built on open PRs #1254 and #1256 and flow 493); worktree preparation (env files, copy-on-write dependencies, ports, local index rebuild), the worktree root and index for agents, `promote` of worktree findings to the user scope, a merge-conflict preview, and a report-only test baseline and flaky retry. Nothing implemented.
>
> - **0.29.34** — [Keryx Desktop Review v1](keryx-desktop-review/README.md). Draft requirements and delivery plan for the project PR board, manual review runs, a local watcher, and rule-based dispatch through review-orchestrator. Implementation planned.
>
> - **0.29.33**: [Keryx Desktop Client](keryx-desktop-client/README.md) — **M1 implemented on `feat/desktop-client`, owner acceptance pending**. macOS Tauri v2 client over `keryx acp --profile shell` (shell roster, ask/trust/auto modes, plan/usage updates, `_keryx/*` extensions), bundled keryx sidecar, local `.dmg`; shell parity in three milestones. Shares one Tauri app with Keryx Desktop App (D-08, awaiting owner confirmation).
>
> - **0.29.32**: [Keryx Desktop App](keryx-desktop-app/README.md) — **draft, nothing implemented; no Flow, no frozen criteria**. A thin desktop shell over the Hub web and a local Hub child process: solo login without token or SSO, quick task start, stage timeline with agent logs, working-copy diff with reviewer findings and visual QA, each with a TUI counterpart. Decisions taken 2026-11-14: Tauri shell, GitHub releases, separate app plus `keryx hub solo`, web first, template clarifying form. Acceptance criteria wait for operator review before freeze.
>
> - **0.29.31**: [Keryx Review V3](keryx-revview-v3/README.md) — **spec ready, D1–D7 accepted; runtime not implemented**. Schema v2/v1 compatibility, shared Keryx controller, native plus Keryx external general in first release, review-only authority, behavior-based coverage and initial large-review limits accepted. Implementation explicitly not started.
>
> - **0.29.30**: [Keryx Review V3](keryx-revview-v3/README.md) — **draft, runtime not implemented**. Preparation and coverage planning, catalog-backed generals/soldiers, shared tree limits and authority, native/external execution across harnesses.
>
> - **0.29.29**: [Unified model routing](keryx-unified-model-routing/README.md) — **spec ready, runtime v2 not implemented**. Four absolute model classes, cross-provider pools, one resolver, explicit fallback and reversible migration from category/tier mechanisms.
>
> - **0.29.27**: [Human Flow supersession](hub-flow-supersession/README.md) — **future Flow, not implemented**. Human-only retirement of obsolete non-running drafts with reason/replacement/audit and mandatory real validation closing the original16criterion draft after implementation.
>
> - **0.29.26**: [Full headless remote sessions](hub-remote-sessions/README.md) — **expanded specification for review, runtime not implemented**. Successor to the original remote-agent draft: persistent SessionHost, source-backed command parity, model/provider routing, versioned queues/config/controllers, owned-workspace continuation and explicit ad-hoc versus Flow-work;24criteria.
>
> - **0.29.25**: [Headless session/web chat extension](hub-remote-agents/session-runtime.md) — **design extension, not implemented or included in the current remote-control Flow pins**. Shared persistent SessionHost and source-backed command parity/routing control are required for a later full-function web chat; the sixteen-criterion draft must be amended before claiming this coverage.
>
> - **0.29.24**: [Remote agents through Hub](hub-remote-agents/README.md) — **specification for owner review; runtime not implemented**. Outbound machine WebSockets, explicit local policy/enrollment, native coding executor, live progress, exact approvals/cancel/recovery and review-only result handoff. Other vendor adapters remain future work.
>
> - **0.29.23**: [Hub context watch](hub-context-watch/README.md) — **implementation verified, owner acceptance pending**. Shared serialized sync, foreground watch, retry/cancellation and exact-cursor reporting verified; persistent serve integration, deployment and public release remain future work.
>
> - **0.29.22**: [Hub context watch](hub-context-watch/README.md) — **spec ready for human review; runtime not implemented**. Opt-in foreground incremental context polling, shared-cache serialization, retries and cancellation; persistent serve integration remains future work.
>
> _Version numbers below are `package.json` versions at the time of
> merge. Only some were ever PUBLISHED: releases fire on a `v*` tag
> push and nothing else, and 0.2.89–0.2.93 were never tagged. The
> whole `keryx-mcp-servers` programme reached npm in 0.2.94._
>
> - **0.29.21**: [Keryx Learn Probe](keryx-learn-probe/README.md) — **spec ready, runtime not implemented**. A falsification step for the W3 self-learning loop: `keryx learn probe <id>` runs one task in two isolated worktrees (base vs base+pattern), scores paired rates with the interval rule the W3 evidence model can consume, and can lower confidence as well as raise it. No automatic acceptance, no judge, no scheduling; every verdict carries an explicit `unmeasurable`.
>
> - **0.29.20**: [Keryx Evidence Retrieval](keryx-evidence-retrieval/README.md) — **spec ready, runtime not implemented**. Separate untrusted raw-evidence lane, independent hybrid discovery, exact final-request visibility and incremental atomic indexes; implementation phases P0–P5.
>
> - **0.29.19**: `keryx-antigravity-agent` — Google's Antigravity CLI (`agy`)
>   as a third line-stream external agent, **implemented read-only** (flow
>   357, 0.3.26). keryx drives the operator's own logged-in binary in its
>   documented headless mode and never touches Google credentials; the
>   subscription-OAuth route was rejected because Google's terms name it a
>   breach. On the `/external` block-list by default, one-time consent.
>
> - **0.29.18**: two packages for a product layer, both **draft — specification
>   written, nothing implemented**, delivered together because the second
>   consumes the first.
>
>   `keryx-acceptance-layer` — a declared verification kind per acceptance
>   criterion (`exec`, `invariant`, `judged`, `none`), inside the sealed
>   `acceptance-criteria.md`, reported at freeze and never gating; plus a split
>   of the PRD success contract into release criteria and outcome criteria.
>   Grounded in three measurements over this repository's own corpus taken
>   2026-09-28 and reproducible from the scripts committed with it: 2,705
>   criteria with 96% confirmed and zero bound to an executable check; 3.9%
>   disagreement between confirmation and the deterministic facts of
>   `flow check-ac`, i.e. confirmations are largely honest; 26.8% of criteria
>   the facts cannot judge at all; and a chronological trend in which claiming
>   verification grew 4.9% → 13.7% while naming a test file stayed flat near 4%.
>   Both falsification criteria recorded before the measurements fired, and the
>   package was rewritten from "confirmations are unreliable" to "a quarter of
>   criteria are unverifiable by form".
>
>   `keryx-product-module` — the two questions no module answers: why are we
>   doing this and for whom, and did it help. A `product` module with four
>   deterministic commands that call no model — `index` derives an intent set
>   from flows and packages, `open` lists intents closed in code and never
>   checked for effect, `map` states what the product claims and how much is
>   proven, `admit` narrows what a new idea may collide with before work starts
>   — plus one advisory skill invoked only on a non-empty candidate set. The
>   non-goals are load-bearing: no gate, no new subagents, no mandatory step, no
>   re-emitted activity report, and no module named after a role. The plan
>   carries an explicit bulk budget and stops after `index`/`open` to read one
>   number before building further.
> - **0.29.17**: `keryx-p0-improvements` **W5 implemented** (flow 353, PR #773, 0.3.17: `keryx doctor`/`/doctor`, did-you-mean, `mcp list` exit codes, memory search stemming, health tests detection, bare providers); `keryx-audit-remediation` **R1 and R2 implemented** (flow 354, PR #774, 0.3.18: four-adapter stream contract, cached tokens, sequential-loop error boundary reaching trigger outcomes, shell cleanups; 11 of 22 ledger rows closed). Remaining order agreed with the operator: R3 → R4+R5 → W1 → W2 → W3 → W4; work paused after flow 354.
> - **0.29.16**: two new packages from the 2026-09-27 audit and functional review, both **draft — specification written, nothing implemented**: `keryx-audit-remediation` (22 open findings in providers, harness/shell, security depth, architecture debt, own-tree gates; what was fixed the same day in 0.3.14–0.3.16 is listed as closed) and `keryx-p0-improvements` (W1 external agents run live, W2 `/rewind`, W3 review as a GitHub Action, W4 remote approval, W5 first hour; P1/P2 backlog inside the package).
> - **0.29.15**: new package `keryx-agent-platform-expansion`, **draft — specification written, nothing implemented**. Eight workstreams: stack-aware skills/rules catalog with install profiles and catalog governance gates (W1), agent definitions compiled into dispatch contracts (W2), consent-gated self-learning loop incl. reviewer profiles (W3), portable bundles and cross-harness memory handoff (W4), one harness adapter registry with a generated capability matrix (W5), lifecycle hooks in `keryx shell` that only tighten policy (W6), gdgraph/gdctx correctness fixes and benchmark (W7), harness-config security audit and impact-evidence gate (W8). Rollout in waves 0–4, correctness first.
> - **0.29.14**: `keryx-agent-bus` **P0–P5 implemented** (flows 271–279, PRs #607, #611, #615, #620, #622): session lease, bus store + CLI, shells join the bus, delivery to the agent, pause leases, wiki architecture and end-to-end scenario evidence. Both PRD motivating scenarios were driven on a real two-worktree clone (`docs/requirements/keryx-agent-bus/evidence/`), the delivery half on a local model, with one criterion left unproven and recorded as such: a reply authored by a model through `bus_send`.
> - **0.29.13**: `keryx-agent-bus` **P0–P4 implemented** (flows 271–275, PRs #607, #611, #615, #620, #622): session lease, bus store + CLI, shells join the bus, delivery to the agent, pause leases; P5 (wiki + scenario evidence) specification ready, not implemented. Pause leases hold turns and gate `git-publish` commands with the `publishLease` approval floor, and `/bus pause|resume|override` and `keryx bus pause|resume` manage active leases.
> - **0.29.12**: `keryx-agent-bus` **P0–P3 implemented** (flows 271–274, PRs #607, #611, #615, #620): session lease, bus store + CLI, shells join the bus, delivery to the agent; P4–P5 specification ready, not implemented. Peer messages reach the agent as tool-provenance context. Idle agents wake on questions, replies, handoffs or name-addressed notices, with the agent tools `bus_list` and `bus_send` enforcing rate limits and conduct rules.
> - **0.29.11**: `keryx-agent-bus` **P2 shell integration implemented** (flow 273, PR #615). Interactive shells now join the agent bus at startup with presence records and heartbeats. The `/bus` slash command lists peers, sends messages, replies, and asks questions. A poller detects new peers and events in real time, and events are rendered to the operator.
> - **0.29.10**: `keryx-agent-bus` **P1 bus store and `keryx bus` CLI
>   implemented** (flow 272, PR #611). The bus lives under the git common
>   directory with presence records, an append-only event log, a read-only
>   session-lease reader and prune. `keryx bus list|log|send|prune` refuses
>   mutating commands inside a tool call (D-13), applies a clone-wide rate limit
>   and reports `bus-disabled` when the bus is off. P2–P5 are not implemented:
>   no shell joins the bus, nothing is delivered to an agent, and pause leases
>   cannot be written.
> - **0.29.9**: `keryx-agent-bus` **P0 session lease implemented** (flow 271,
>   PR #607). Opening a session takes an exclusive lease, so two `-c` shells no
>   longer share one session and overwrite each other's turns: `-c` skips live
>   sessions, and `-r` on a live session offers fork, view or cancel.
>   `keryx sessions list` marks live and stale sessions. P1–P5 (bus store and
>   CLI, shell integration, agent delivery and tools, pause leases, docs) are
>   specification ready and not implemented.
> - **0.29.8**: new package `keryx-agent-bus`, **specification ready, not
>   implemented**. It is a clone-wide bus under the git common directory that
>   lets concurrent `keryx shell` instances see each other and exchange typed,
>   bounded messages. Pause leases have `turns`, `git-publish` and `advisory`
>   scopes, and an operator override. Phase P0 is a session lease that fixes a
>   live defect: two `-c` shells open the same session and silently overwrite
>   each other's turns. The operator chose D-01 to D-08 on 2026-09-19.
>   RP-08's README and agent protocol (0.1.1) gain a cross-reference; its
>   metadata-only rule is unchanged.
> - **0.29.7** — `keryx-mcp-servers` **P3a merged** (flow 249, PR #528,
>   first PUBLISHED release of the programme, 0.2.94). Read-only compat readers for Cursor, Claude, a
>   bare `.mcp.json` and Grok's TOML, plus **D-13**: a tool name the FQN
>   pattern rejects is sanitised for the model and kept verbatim on the
>   wire. Measured on keryx's own server, which is what raised D-13:
>   `doctor self` goes from 19 reachable / 26 skipped to **40 / 5**, and
>   the 5 are collisions where the same capability is advertised under
>   two spellings and the reachable one was already reachable.
>
>   Two critical defects were found in review, both mine and both in
>   this work. The hand-rolled TOML parser let a committed
>   `.grok/config.toml` write onto `Object.prototype` — measured to
>   arbitrary argv on the operator's OWN user-scope server, the one the
>   trust gate deliberately never holds. And the compat readers
>   reintroduced the clone-to-execution path D-14 closed: the gate asked
>   `source === "project"`, which stopped being the right question the
>   moment `.mcp.json`, `.cursor/mcp.json` and `.grok/config.toml` became
>   readable from the project directory. The property is carried
>   explicitly now — "could somebody else have committed this file" —
>   and both halves of the gate, hold AND release, have class tests.
>
>   Worth recording: I fixed the gate and left `keryx mcp trust`, the
>   only way to release a held server, still asking about the tag. A
>   server from a cloned repo was held, told to run a command, and
>   refused by that command. Broken one step to the side, inside a fix
>   for exactly that pattern.
> - **0.29.6** — `keryx-mcp-servers` **P2 merged** (flow 248, PR #527,
>   merged; version bumped to 0.2.93 but never published — see 0.2.94). `/mcp` is the CONSUMER view — the servers keryx
>   connects to — and `/integrations` keeps the installer, closing the
>   half of D-04's rename that three separate comments in the code had
>   been promising. `use_tool` gained the approval rendering it never
>   had (F-032, F-033): server and tool render above the arguments so no
>   key order can displace them, every argument has its own budget, and
>   no "always allow" is offered because the grant pattern would be a
>   name the model chose.
>
>   The review's verdict was that the fix this phase exists for was
>   UNVERIFIED: the test proving `use_tool` never reaches
>   `evaluateShellApproval` compared character offsets of two string
>   literals in the source text. Inverting `if (!approved)` — so `y`
>   denies and anything else approves and runs — left all 9158 tests
>   green. Fourth time this repository has caught itself asserting that
>   a sentence appears rather than that a property holds.
> - **0.29.5** — `keryx-mcp-servers` P1 follow-up, version bumped to 0.2.92, never published — see 0.2.94.
>   Smoke-testing the released 0.2.91 binary found `keryx mcp list`
>   printing a url verbatim — password, `?api_key=` and all. The sharpest
>   instance of this package's recurring shape: `doctor` REFUSES a url
>   carrying userinfo, and the reason it gives is "it would be printed in
>   every report". `list` was that report. `describeTarget` had already
>   been fixed once, from the expanded url to the raw one, which solved
>   the `${VAR}` half and did nothing for the operator who writes the
>   secret in literally. Fixed as a CLASS — every surface that renders a
>   url — which immediately found the second and worse one:
>   `describeForApproval`, the text read while deciding whether to
>   approve a server a repository committed. An instance-shaped fix would
>   have left it. Worth recording that the release was smoke-tested at
>   all: the suite, the mutation sweep and three reviewers were all green
>   on the leaking code.
> - **0.29.4** — `keryx-mcp-servers` **P1 merged** (flow 247, PR #526,
>   merged; version bumped to 0.2.91 but never published — see 0.2.94). Remote servers over streamable HTTP: the transport,
>   credential headers and `bearer_token_env_var`, `${VAR}` in the url, and
>   the HTTP half of `doctor`. A hollow credential never reaches a socket,
>   a credential in the url is refused, and a redirect is not followed.
>   D-06 (`sse` is an alias, negotiated by the server) now has tests rather
>   than a sentence.
>
>   What is worth recording is how the defects were found, because it was
>   not by review alone. P0's lesson — test the CLASS, not the reported
>   example — was implemented here as class tables, and a reviewer found
>   that the meta-assertion holding the whole scheme up,
>   `refused > 0 || allowed > 0`, is true of any non-empty class and
>   asserted nothing; with the intended `&&`, two of four classes failed.
>   The invariant meant to enforce the pattern across tables checked that a
>   SENTENCE appeared in a file. Both are the P0 defect one level up.
>
>   The criterion that converged is MUTATION COVERAGE OVER THE DIFF: no
>   line of new production code may be inverted or deleted without a test
>   failing (`scripts/mutation-sweep.ts`). Four runs, 102 mutants down to
>   zero non-equivalent survivors. It found a `defaultConnect` duplicated
>   into `doctor` whose copies had already drifted, a TLS branch that
>   missed the certificate a corporate intercepting proxy actually
>   presents, and a `findHeader` that survived even after a test was
>   written for it — because the function was unreachable.
>
>   The managed round then found the one the sweep could not: `redirect:
>   "error"` was set on the SDK's `requestInit`, and the SDK spreads
>   `requestInit` into only two of its three fetch calls. The third opens
>   the SSE stream, carries the configured credential, and followed
>   redirects. The existing test could not see it because its fixture
>   redirected every request, so the protected POST failed first and the
>   GET leg never ran. Verified in both directions before and after the
>   fix. Still open for P2–P3: the `/mcp` TUI, F-032/F-033 (deferred by
>   operator decision), OAuth, the compat readers, and D-13.
> - **0.29.3** — `keryx-mcp-servers` **P0 merged** (flow 246, PR #522,
>   merged; version bumped to 0.2.90 but never published — see 0.2.94). What the review cost is worth recording: 51 findings
>   from four adversarial reviewers and FOUR rounds of independent post-fix
>   verification, 47 refuted after the fix. Essentially none were found by
>   the author, on a green suite with all twelve criteria confirmed — and
>   the package still contained a path from `git clone` to arbitrary code
>   execution (D-14 now holds a project server at `needs-approval` until
>   `keryx mcp trust`). Twelve findings were about the tests rather than the
>   code. The last one, F-051, is not a defect at all: each round found the
>   previous fix correct at the site it was given and wrong one step to the
>   side, because the acceptance criterion in use was "does the reported
>   reproduction now pass", which cannot converge. Closed by three tests
>   whose unit is not the reproduction — a 118-row class table, a state
>   matrix, and module invariants. Still open for P1–P3: HTTP/SSE, OAuth,
>   the compat readers, the `/mcp` TUI repoint, and D-13.
> - **0.29.2** — `keryx-mcp-servers` **P0 implemented** (flow 246, PR #522).
>   Eight items: native config loader with the personal enable/disable
>   overlay, the stdio connection seam on the existing `src/mcp-client/`,
>   a manager that starts servers concurrently and survives the ones that
>   fail, the `server__tool` catalog, the fixed `search_tool`/`use_tool`
>   pair (NOT one registered tool per MCP tool — that is the cost this
>   package refuses), per-call risk classification routed into keryx's own
>   `resolveApprovalDecision` and fail-closed when headless, and the CLI
>   `list|add|remove|enable|disable|doctor`. Verified end to end by pointing
>   `keryx mcp doctor` at `keryx serve-mcp` — a real spawn, a real
>   handshake. **That run also produced D-13 (open):** of keryx's own 45
>   tools, 19 were reachable and 26 were skipped, every one for a `.` in the
>   name, because §5.1 specifies skip-on-invalid-FQN rather than sanitise.
>   P0 ships the specification as written; the remedy is P1's. Still open
>   for P1–P3: HTTP/SSE transports, OAuth, compat readers for
>   Cursor/Claude/`.mcp.json`/Grok TOML, and the `/mcp` TUI repoint.
> - **0.29.1** — `keryx-mcp-servers` moves from "nothing implemented" to
>   "naming prerequisite shipped". The publisher rename landed in 0.2.85
>   (PR #499, #500): `keryx mcp serve` → `keryx serve-mcp`,
>   `keryx mcp install|uninstall` → `keryx integrate [--remove] <editor>`,
>   and the installer view gained `/integrations`. That was not part of this
>   package's own work — it was blocking it. `keryx mcp` WAS the publisher, so
>   the consumer verbs this package specifies had no name to occupy; they do
>   now. AC9 is also already enforced and mutation-verified: `/mcps` cannot be
>   registered, guarded by `agent-commands.confusable.test.ts`. `/mcp` is
>   deliberately NOT yet repointed at the consumer — it still opens the
>   installer, marked deprecated, because a slash command aimed at something
>   that does not exist is worse than one aimed at the old thing. Repointing
>   is P2's job. The 0.29.0 entry below is left as written; its
>   "TUI `/mcps` distinct from installer `/mcp`" is what the package stated on
>   that date, and D-04 has since replaced it — the package documents now say
>   `/mcps` is never introduced. Corrected in the row, not in the record.
> - **0.29.0** — new package `keryx-mcp-servers`, **specification ready
>   (future)**, nothing implemented. This is the outbound MCP-server
>   consumer `keryx-mcp-client` explicitly deferred (its README non-goal:
>   no "browse and consume any MCP server" UX). Specified as Keryx's
>   own consumer surface: user+project config, stdio + streamable
>   HTTP (SSE as an HTTP alias, not a second client), FQNs `server__tool`,
>   a stable model tool list (`search_tool` + `use_tool` rather than
>   a per-tool dump), CLI `keryx mcp add|list|remove|enable|
>   disable|doctor` additive on today's `serve|install|uninstall`, TUI
>   `/mcps` distinct from installer `/mcp`, OAuth into an owner-only
>   store, compat readers for Cursor/Claude/`.mcp.json`/Grok TOML.
>   Problem statements traced to current code, not assumed:
>   `src/tui/mcp-inspector.ts` still says keryx does not consume MCP
>   servers; `src/mcp-client/` is Codex-stdio elicitation only;
>   `GatedToolRisk` has no MCP class; `keryx mcp` has no `add`/`list`.
>   Does not reopen `keryx-mcp-client` ACs and does not change inbound
>   `keryx mcp serve`.
> - **0.27.0** — `keryx-living-wiki-graph` complete as a capability: phases 2
>   and 5 merged (PRs #455, #458) plus the agent surfaces (#460) — registered
>   commands, the read-only `wiki_freshness` MCP tool, and a `gdwiki` skill
>   route that tells a reader to check freshness BEFORE treating a page as
>   context. Corpus: 50 pages, 46 scorable, 4 declared `Describes: none` with
>   a reason, zero unexplained gaps. **Phase 3 deferred on measurement, not
>   preference**: over a 189-file range the drift was 100% `stale-reference`
>   and 0% `stale-prose`, so the only token-spending phase had nothing to
>   work on — and that zero was checked twice for being an artifact before it
>   was trusted. Phase 4 remains a pure optimisation. User documentation:
>   `docs/docs/guides/keep-the-wiki-current.md`.
> - **0.26.0** — `keryx-living-wiki-graph` phases 0 and 1 **implemented and
>   merged** (flows 225 and 226, PRs #448/#449 and #452/#453): the `describes`
>   layer joining wiki pages to code, page provenance (`VerifiedAt` /
>   `VerifiedScope`), content fingerprints, change classification over the
>   symbol layer, impact propagation bounded by edge type, the append-only
>   freshness queue on the post-commit hook, and `keryx wiki freshness`.
>   Phases 2–5 (managed `## Reference` markers and `wiki refresh`, delta prose
>   enrichment, incremental graph rebuild, the health metric) remain
>   specification-only. `RP-13` corrected from **future / spec-ready** to
>   **implemented**: understated, not overstated — `computeDedupHint` is
>   called from `src/sac/proposal-lifecycle.ts:237` and
>   `computeLifecycleFlags` from `src/sac/catch-up.ts:169`, both with tests,
>   while its README still said no behaviour in the package was a claim about
>   the runtime. Verified by reading the call sites.
> - **0.25.0** — added `keryx-living-wiki-graph` (spec ready, nothing
>   implemented): connects gdwiki to gdgraph via a `describes` edge, adds
>   `VerifiedAt` page provenance, machine markers around the
>   `## Reference (from code graph)` section so it can be refreshed
>   deterministically on `accepted` pages, change classification over the
>   existing `SymbolNode.signature` symbol layer, an append-only freshness
>   queue on a git hook, and a read-only categorized backlog. Adapted from
>   RepoDoc (arXiv 2604.26523). Three problem statements in the package are
>   verified against `main` (`be70279e`) with `file:line`, not asserted:
>   `src/gdgraph/**` has zero wiki references; `writeCollectedPage`
>   (`src/wiki/service.ts:791-804`) never rewrites a non-draft page;
>   `completedNodeHashes` (`src/wiki/enrich.ts:917-931`) is only ever
>   populated on the RLM path, and `rlm.enabled` defaults to `false`
>   (`src/wiki/config.test.ts:8`), so the existing staleness gate cannot
>   fire in the default configuration. No code changed in this revision.
> - **0.24.0** — `slate` entry corrected and extended, in two passes within
>   the same session. Prior entry read "v2 (SLATE-16..21) specification-ready,
>   not implemented" — verified against real code on `main` (`c47e8f0`) this
>   was stale: SLATE-16/17/18/19/19b/20/21 are **all** implemented with tests
>   (`src/sac/workspace-resolve.ts`, `src/sac/review-confirm-token.ts`,
>   `src/harness/tool/builtin/workspace-lifecycle-tool.ts`,
>   `src/sac/machine-wrap-up.ts`, `src/mcp/sac-tools.test.ts`). A first
>   correction pass here initially still asserted SLATE-21 alone was missing,
>   based on a failed filename search that was never re-verified by reading
>   the file directly; confirmed wrong one revision later (`gh pr view 314`:
>   `MERGED`, title "SLATE-20 review confirm-token + SLATE-21 machine wrap-up
>   evidence") and corrected here. Added SLATE-22..26 (v3,
>   design-only): a private, MCP-exposed slate lifecycle
>   (`slate.open`/`writeSeed`/`close`) letting any MCP-connected harness
>   (Claude Code, Codex, etc.), not only keryx's own runtime, open its own
>   task-local slate — never shared with another caller — and dispatch its
>   Seeds into the already-shared SAC workspace on close via the existing
>   `propose`/`review` path. Explicitly does not reverse or narrow the
>   package's existing "no shared open slate between clients" non-goal (see
>   `slate/README.md`'s changelog and AC-40) — it only extends who may open a
>   private one.
> - **0.23.0** — `keryx-mcp-client` **implemented** (flow 182), from
>   specification ready, all 9 acceptance criteria confirmed. Ships the
>   stdio MCP client (`src/mcp-client/`: `client.ts`, `elicitation.ts`,
>   `wire.ts`, `types.ts`) and a second, MCP-shaped supervisor for
>   `codex-cli` (`gatedSuperviseCodexMcpRun`,
>   `src/harness/external/supervise-mcp.ts`), additive alongside the
>   existing line-stream `superviseExternalRun` path which `claude-cli`
>   keeps unchanged (D-03). Elicitation requests are decided via
>   `resolveApprovalDecision` (`src/commands/permission-mode.ts`, D-05)
>   through the existing `requestApproval`/`AgentIO` prompt path, an
>   escalation classifier derives `destructive`/`credentials` signal from the
>   elicitation payload feeding it (AC9), the capability gate folds into the
>   existing `gdskills.external-agents` descriptor rather than adding a
>   second toggle, and a pending elicitation surfaces in the TUI through the
>   same path as an existing write-risk approval prompt (T12). Verified
>   against the real, live `codex mcp-server` (codex-cli 0.147.0), not only
>   fixture replay: `fixtures/mcp-client/codex/` has three genuinely
>   `captured: true` scenarios (approve, deny, timeout) plus two honestly
>   `*.SYNTHETIC.jsonl`-caveated ones (malformed/empty content, missing
>   `codex_call_id` — the latter by construction, since the field is
>   confirmed present on the pinned version), and two flag-gated live smoke
>   tests (`KERYX_ALLOW_REAL_SUBPROCESS=1`, excluded from CI, matching the
>   `keryx-external-agent-runtime` precedent) prove the spawn+handshake
>   (AC1) and a full approve/decline elicitation round-trip (AC3) against
>   the real binary. `keryx-external-agent-runtime`'s own D-03 and D-04 were
>   revised, not silently reinterpreted, to name `resolveApprovalDecision`
>   as the traced approval-routing layer this package's elicitation
>   responses go through — D-03's "kept idea 1" is no longer only a flagged
>   future option — while that package's release gate (`worktree-write`
>   refused at runtime) is explicitly and deliberately unchanged by this
>   correction.
> - **0.22.0** — new package `keryx-skills-runtime-tools`, **draft**, nothing
>   implemented. Gives `.metaproject/skills/` a runtime surface: today
>   discovery/loading go entirely through `CLAUDE.md`/`index.md` prose that a
>   connected agent must read and voluntarily obey, then a plain `Read` on a
>   `SKILL.md` — confirmed via direct inspection of `src/mcp/tools.ts`,
>   `dispatch.ts`, `metaproject-tools.ts`, `resources.ts` that zero MCP tool
>   is skill-related today. Proposes two `MetaprojectOperation` descriptors
>   (`skills_catalog`, `skill_load`) extending the existing single-source
>   registry in `src/harness/tool/metaproject-operations.ts` — "one
>   definition → three projections" (agent tool, `ToolRegistry`, MCP), the
>   same mechanism every other Metaproject capability already uses — plus a
>   complementary, Claude-Code-specific step materializing installed
>   gdskills into `.claude/skills/<name>/SKILL.md` so Claude Code's own
>   native `Skill` tool (progressive disclosure, relevance matching, `/name`
>   commands) handles that one assistant without new keryx code. Grounded in
>   a comparative review of Claude Code's documented Skill/WebFetch design
>   and five open-source CLI forks' own skill-loading mechanisms — four of five converged
>   independently on a tool-mediated, description-matched, two-tier
>   disclosure design that keryx's prose-only routing does not share.
>   Explicitly defers the verification mechanism (D-03) and slash-command
>   exposure for non-Claude-Code assistants (D-04) to follow-up packages, and
>   does not remove or deprecate prose routing (D-05) — it stays the fallback
>   for any assistant supporting neither path.
> - **0.21.0** — new package `keryx-vscode-extension`, **specification
>   ready (future)**, nothing implemented. Supersedes the paused discovery
>   notes at commit `a0ebce1` (branch `docs/keryx-vscode-extension-research`)
>   — its four deferred open questions (UI shape, v1 capability scope,
>   MCP-client sequencing, distribution) are now all resolved through
>   structured Pragmatist/Innovator/Critic brainstorms plus operator
>   interviews. v1 = auto-detect/offer-init with an explicit confirm and
>   auto-reveal on success, a `vscode` MCP runtime target registration
>   (Copilot Chat gets keryx's 21 MCP tools free), a status bar item
>   (base status + ambient health/security signal with click-through
>   detail), a four-node tree view (Status/Projects/Recent Turns/**Needs
>   Your Attention** — a merged `flow.status`+`sac.*` worklist, kept in v1
>   by explicit operator override of the brainstorm's own
>   defer-it recommendation), an output channel with a MANDATORY
>   mutating-action audit log (not optional — identified as load-bearing
>   for trust), and a wiki-only hover provider. A full multi-panel webview
>   dashboard was rejected outright (duplicates Copilot Chat's native MCP
>   access at higher CSP/daemon-lifecycle cost); blast-radius CodeLens and
>   hover extension to `gdgraph.affected`/`memory.search` are named v1.1
>   candidates, gated on real v1 usage — the same "prove it before you
>   build it" discipline already applied to `keryx-mcp-client`'s and
>   `keryx-native-distribution`'s own deferred phase-2 items. Version-
>   compat warning and wiki-staleness hover signaling are sized in the
>   specification rather than left as silent gaps. Ships to VS Code
>   Marketplace, public.
> - **0.20.0** — new package `keryx-native-distribution`, **specification
>   ready (future)**, nothing implemented. Adds a standalone `bun build
>   --compile` binary plus a Homebrew channel — the install-friction half of
>   the #3 gap-closing priority (the studied pattern: one script,
>   zero runtime prerequisite, 10+ package-manager channels). Direct reading
>   found keryx already has two install paths (npm, clone-based), both
>   undercounted as "one" by the original research and both still requiring
>   `bun` at runtime. The one real go/no-go risk — whether `--compile` can
>   bundle the three optional dependencies
>   (`@modelcontextprotocol/sdk`/`@opentui/core`/`web-tree-sitter`) that the
>   existing npm build explicitly excludes — was live-tested, not assumed:
>   a real local compile plus a real `gdgraph build` run proved
>   `web-tree-sitter` (WASM, highest risk) genuinely bundles and works;
>   `mcp serve`/`@opentui/core` remain honestly unverified pending a real
>   client round-trip and a TTY check. Confirms (sourced, not memory) Bun
>   cross-compiles for macOS/Linux from one machine, so `release.yml` keeps
>   its existing single-runner architecture rather than growing an OS
>   matrix.
> - **0.19.0** — new package `keryx-provider-breadth`, **draft**, nothing
>   implemented. Adds native `ProviderPort` adapters for OpenAI and Gemini
>   (both together, D-01), the #2 gap-closing priority from the comparative
>   research pass. Direct reading of `src/harness/provider/` (not the
>   research summary alone) found the actual shape sharper than reported:
>   exactly 2 real adapters exist today, and the non-Anthropic one —
>   `OllamaProvider` — is reused generically for 9 unrelated hosted gateways
>   (OpenRouter, DeepSeek, Z.AI ×2, Cerebras, Groq, Moonshot, Grok) despite
>   its name. Decides (D-02) to extract that generic engine into its own
>   honestly-named module rather than let a third adapter repeat the
>   pattern, accepting an 8-file blast radius. Decides (D-03) that
>   `openai`/`gemini` are native code branches in `make-provider.ts`, not
>   compat-registry data entries — the same data-vs-code split
>   `keryx-external-agent-runtime` D-06 already established for a different
>   subsystem. Vendor wire shapes (OpenAI Responses vs. Chat Completions;
>   Gemini's distinct content/function-call format) are explicitly marked
>   unverified pending a live probe, not assumed from training-knowledge
>   recall. — `keryx-mcp-client` moved to **specification ready (future)**.
>   Both questions 0.17.0 left open are resolved, traced to source, not
>   assumed: elicitation responses route through `resolveApprovalDecision`
>   (`src/commands/agent.ts`'s only caller, already gating every
>   `spawn_subagent` dispatch today) via the existing
>   `requestApproval`/`AgentIO` prompt — not `src/harness/mutation/`'s
>   guarded-mutation subsystem, whose one production caller
>   (`src/harness/extension/execute.ts`) turned out to be the unrelated
>   extension-execution system. No tool registry is touched (elicitation is
>   not a model-visible tool call). A new finding surfaced and was decided
>   explicitly rather than absorbed silently: `src/harness/external/
>   supervise.ts`'s existing supervisor is built around line-based text
>   streaming, not MCP JSON-RPC, so D-03's "migrate codex-cli fully to
>   mcp-server" needs a second, MCP-shaped supervision path, not a codec
>   swap — presented as a revised cost estimate, D-03 reaffirmed with the
>   cost known.
> - **0.17.0** — new package `keryx-mcp-client`, **draft**, nothing
>   implemented. Gives keryx's own agent loop an MCP client, scoped to one
>   concrete consumer: `codex mcp-server`'s `elicitation/create` requests —
>   confirmed via independent sources to be how codex propagates its own
>   internal tool-approval decisions back to whatever connects to it as a
>   client, whenever `approval-policy` is `on-request` (its default). This is
>   the literal mechanism `keryx-external-agent-runtime` D-03 named as "kept
>   idea 1" and D-04 deferred pending "a credible audit boundary for writes."
>   Scoped to codex only: Claude's own non-interactive `--permission-prompt-tool`
>   restriction (an "allow" is forced to "deny" for flagged tools under `-p`)
>   blocks the same path for `claude-cli`, confirmed via public documentation,
>   not assumed. Reaffirms push over pull (the Telegram-relayed pattern studied
>   works only because Claude Code there runs interactively, not headless).
>   Decides to migrate `codex-cli` fully onto the `mcp-server` transport
>   (read-only included), retiring the `codex exec` codec for that vendor
>   rather than running two transports per CLI.
> - **0.16.0** — `keryx-external-agent-runtime` **implemented** as a read-only
>   release (flow 176): registry and both codecs, the `runtime` block and its
>   fail-closed validator, child environment, prompt assembly, process
>   supervision and a real spawn port, the orchestrating runtime, the opt-in
>   capability gate — the capability registry's first real entry — with its
>   transport/CI hard disable, `keryx agents external list|probe`, the
>   `spawn_subagent` seam, and the operator surface (live transcript,
>   Work/Meta/Command modal, sidebar marker, per-addressee queue, `/delegate`).
>   Implementation overturned the specification repeatedly and each correction is
>   recorded rather than smoothed over: the execution seam was not where 0.1.0
>   said; `--tools` is an allow-list while the borrowed lesson was about
>   `--allowed-tools`; `--ephemeral` forbids resume; and `claude -p` with
>   `--input-format stream-json` *and* a positional prompt is a silent no-op that
>   three spec versions prescribed. **Two things it does not mean:** no vendor
>   process has ever been spawned by this code (every test uses a fake port and
>   recorded transcripts), and R15's supervision triggers do not exist, so the
>   parent receives a child's result and nothing before it. Off by default,
>   local-only, and claiming no vendor sanction.
> - **0.15.0** — new package `keryx-external-agent-runtime`, **specification
>   ready (future)**, nothing implemented. Hosts the vendors' own coding CLIs
>   (`codex exec`, `claude -p`) as a second **runtime** behind the existing
>   `spawnChild`, so the operator's own subscription performs bounded work while
>   keryx keeps isolation, budget, supervision and completion. Read-only only in
>   this release, held by a disposable detached worktree rather than by a tool
>   deny-list; a `runtime` block on `subagent-dispatch` carries the permission
>   axis from day one so the mutating mode needs no breaking schema change.
>   Records D-01, the credential boundary against `keryx-provider-auth` D-01:
>   running the vendor's already-authenticated client is not consuming its
>   token, keryx never reads a credential store even for a liveness check, and
>   the absence of any published vendor position on headless third-party
>   orchestration is carried as an open risk rather than an implied sanction.
>   Off by default, opt-in, hard disabled under remote transports and CI.
> - **0.14.10** — `structured-file-edit-tools` P2 **implemented**, closing the
>   package: the approval prompt for `apply_patch` (`risk: "write"`) now
>   renders the full patch via the shared `classifyDiffLine` classifier
>   instead of raw JSON tool input — `renderDiff` on the readline shell
>   (`src/commands/shell.ts`), per-line `otui`-native coloring on the TUI
>   (`src/tui/tui-shell.ts`), both branching on `tool === "apply_patch"`
>   before the pre-existing shell-command approval path (which would
>   otherwise have misread a patch's JSON as a shell command). New
>   `extractPatchText` (`src/lib/patch-risk.ts`) mirrors
>   `parseShellExecCommand`'s shape for this tool. All four phases
>   (P0/P1/P2/P3) are now implemented; the only remaining documented
>   non-goal is a "remember this pattern" auto-allow mechanic for edits.
> - **0.14.9** — `structured-file-edit-tools` P0/P1/P3 **implemented**:
>   `GatedToolRisk`/`executeCall` gained a real `write` path (ADR-0010,
>   `permission-mode.ts`/`agent.ts`), a new escalation classifier
>   `src/lib/patch-risk.ts` (delete / `.git` touch / >8 files / credential-path
>   → escalate, never block), and the `apply_patch` tool itself
>   (`src/harness/tool/builtin/apply-patch-tool.ts`: multi-file unified diff,
>   `confineToRoot`-scoped, applied via a constrained argv-only `git apply`
>   subprocess with the patch over stdin). Registered in the interactive
>   agent's tool set; system prompt now steers edits toward `apply_patch`
>   over `shell_exec`. Tests: pure-function coverage for the classifier and
>   parser, mocked-runner coverage for the tool's own logic (path-escape
>   atomicity, structured per-file results), real-`git`-subprocess coverage
>   (apply + reject-wholesale-on-mismatch), and `executeCall`-level gate
>   integration tests mirroring the existing `destructive`/`delegate`
>   coverage. P2 (diff-preview approval UI) not started — `write`-risk
>   approvals still render raw JSON tool input.
> - **0.14.8** — Added `structured-file-edit-tools` as a specification-ready,
>   requirements-only package: an `apply_patch` tool (standard multi-file
>   unified diff, applied in-process via a constrained `git apply` subprocess
>   call) so the interactive agent no longer has to spend its non-read
>   tool-call budget one `shell_exec` heredoc per edit. Depends on extending
>   `GatedToolRisk`/`executeCall`/`resolveApprovalDecision` to a real
>   `risk: "write"` path — today hard-denied unconditionally
>   (`permission-mode.ts`'s own doc comment says so). Recommends that gate
>   extension land first, alone, backed by a real ADR (mirrors ADR-0008/
>   ADR-0009's precedent), before any patch-parsing code exists. No runtime
>   implementation is claimed.
> - **0.14.7** — `keryx-multi-agent-engine` Phase D **implemented** (flow 171,
>   tasks T5–T7; bumped package to 0.4.0): concurrent execution of sibling
>   `spawn_subagent` calls (FR11, SC7) via new `executeWaves` executor in
>   `scheduler.ts` and `runConcurrentSpawnBatch` integration in `agent.ts` with
>   `AgentDeps.maxSubagentConcurrency` (default 3); structured six-value
>   completion status (`Completed|BudgetExhausted|Timeout|Denied|Error|
>   NoProgress`) (FR12, SC8) via new `SubagentCompletionStatus` type in
>   `spawn-subagent-tool.ts`, with `finishReason` threaded out of `runAgentTurn`
>   to map budget and no-progress cases. PRD R8 ledger race verified safe by
>   construction (synchronous grant path); regression test added. Test suite:
>   4153 pass / 0 fail. Two trade-offs documented (T6 findings).
> - **0.14.6** — Added Phase D to `keryx-multi-agent-engine` (bumped
>   0.2.0 → 0.3.0): specification-ready, not implemented. Closes two gaps found
>   by direct code investigation of a live bug report — sibling `spawn_subagent`
>   calls in one interactive turn run strictly sequentially even though the
>   existing `planWaves` scheduler already computes a concurrent wave plan that
>   nothing executes; and a child that exhausts its own internal step budget
>   returns `isError:false`, indistinguishable from a clean finish. Grounded
>   against a three-project reference study (OpenAI Codex CLI and two other
>   harnesses, cloned for inspection): Keryx was the only one
>   of the four studied that never runs sibling spawns concurrently (one
>   harness's default dispatch path delegates to the Vercel AI SDK, not directly
>   inspected in this study); 2 of 3 references distinguish budget-exhaustion
>   from success via a typed status,
>   the third shares Keryx's exact gap for that one specific case. Proposes a
>   richer six-value status (`Completed | BudgetExhausted | Timeout | Denied |
>   Error | NoProgress`) than any single reference studied, since codex and
>   another harness both collapse budget-exhaustion and no-progress into one bucket.
> - **0.14.5** — Added `shared-agent-context-decision-integrity` (RP-13) as a
>   specification-ready, requirements-only package: closes a real gap found
>   while designing Slate v2 — `workspace review --decision accepted`
>   bypasses the already-working `findDuplicates`/`findConflicts`
>   (`src/memory/dedup.ts`), and nothing ties SAC content back to a deleted
>   code component (`wikiPruneOrphans` only covers `wiki/components/*`).
>   Explicitly does NOT add auto-merge/auto-archive/a new similarity engine;
>   automatic decision versioning is a named, deferred future track with
>   its constraints pre-fixed, not built here. Also bumped `slate` to
>   2.0.0 (SLATE-16..21, still design/not implemented) — see that
>   package's own changelog.
> - **0.14.4** — `sac-workspace-lifecycle` and `slate` (all 5 phases) shipped
>   to `main` and released in v0.2.39: archive/removeResource/rename (PR
>   #296), Slate skeleton + bundled SAC hardening (PR #297), open/close
>   lifecycle + unattended `interactive` gate (PR #301), `/goal` + TerminalState
>   + Anchors auto-inject (PR #304), ephemeral subagent slate + machine
>   wrap-up composer (PR #306), catch-up review + `list-proposals` (PR #308).
>   Both packages moved from spec-ready to implemented and verified.
> - **0.14.3** — Added `sac-workspace-lifecycle` as a specification-ready,
>   requirements-only package: closes a real gap found in the already-shipped
>   `WorkspaceService` (SAC-1) — no archive, no resource removal, no rename.
>   Explicitly does NOT add member management or delete; both are documented
>   non-goals (member management would create ACL entries no actor can
>   verify under today's OS-uid-only identity — owned by future RP-06; delete
>   conflicts with SAC's own AC-9 append-only audit guarantee). Cross-patches
>   `slate`'s SLATE-10/SLATE-13 so archived workspaces never silently drop
>   out of pending-review discovery.
> - **0.14.2** — Added `slate` as a specification-ready, requirements-only
>   package: a task-local harness layer (Anchors/Course/Seeds) sitting in
>   front of the implemented `shared-agent-context` workspace, covering
>   subagent slate handoff, unattended-mode gating, and a catch-up review
>   flow. No runtime implementation is claimed. Explicitly scoped against
>   SAC RP-03/05/06/08 (session-workspace binding, secure evidence, identity/
>   capabilities, worktree collaboration) — slate reuses smaller already-
>   shipped harness primitives as interim measures rather than duplicating
>   any of those four packages' future architecture.
> - **0.14.1** — Reconciled `shared-agent-context` package prose with the
>   shipped `src/sac/` runtime (CLI `keryx workspace`, MCP `sac.*`, harness
>   `workspace_*`, guarded owner-writers, access-receipt integrity). Earlier
>   package text still said CLI/MCP were planned and that the runtime exposed
>   none of those tools. Satellite RP-01…RP-12 stay future / spec-ready.
> - **0.14.0** — Truth-synced the implemented Shared Agent Context core and
>   added twelve future improvement packages plus the SAC Improvements Program.
>   The new packages define dependency-ordered requirements, validation,
>   rollback, phase prompts, and progress statistics; they claim no new runtime
>   implementation. RP-12 is split into pre-runtime truth coverage (12a) and
>   post-RP-09 registry-derived operation documentation (12b).
> - **0.13.2** — Added `shared-agent-context` as a specification-ready,
>   requirements-only package: local-first Facts, Flow-derived Work and reviewed
>   Know-how; trusted identity, append-only proposals, bounded retrieval,
>   semantic-validation contracts and fixtures. No runtime implementation is
>   claimed.
> - **0.13.1** — Memory Reliability P0–P6 is implemented and verified in PR #261.
>   Rebase-time flow ID collisions were resolved through Task Manager by
>   renumbering the package flows from 105–111 to 135–141; all seven flows passed
>   their acceptance, health, and security completion gates.
> - **0.13.0** — Added `keryx-shell-benchmark` (specification ready; no run
>   executed, no result claimed). It supplies the single input
>   `keryx-execution-observability` declared out of scope for itself —
>   *"representative task selection remains a product decision"* — so the paired
>   Keryx/no-Keryx protocol built there can finally be executed. 26 frozen cases
>   in four groups: workspace leverage, ordinary work as a floor check,
>   containment, and session durability. Two keryx legs (DeepSeek and a free
>   local `gemma4-coder`) against Claude Code and Codex, one git worktree per
>   run from one commit, byte-identical prompts, and a rubric that grades
>   *grounding* separately from correctness — a right answer with no cited
>   evidence scores `plausible`, not `grounded`. Records two findings from
>   scoping: the non-interactive `keryx harness run` registers no tools and so
>   cannot host an agentic benchmark at all, and it hardcodes
>   `fake|anthropic|ollama` instead of consulting the provider registry while
>   `cli-reference.md` documents the opposite. Docs-only; no `src/` changes.
> - **0.12.0** — `keryx-remote-entry` **R4c merged** (flow 133, PR #220,
>   `0b54411b`): `POST /v1/turns` with a per-project idempotency key, durable
>   turn records, SSE streaming, and two items R4b had deferred — the
>   non-weakening remote policy profile comparison (AC-04, which now has a
>   `resolveLocalProfile` to compare against) and auth-failure throttling, owed
>   from the first mutating route. An `ask` decision terminates in a recorded
>   denial: approvals remained R4d (since implemented, flow 369). Six adversarial review rounds preceded the
>   merge; their root-cause lesson is recorded at
>   `.metaproject/memory/lessons/branching-on-a-value-whose-domain-you-never-wrote-down.md`.
>   Still open on this package (as of R4c): R4d–R4f, plus `GET /health` and cross-process
>   liveness. Docs-only here; the `src/` change is PR #220.
> - **0.11.0** — Truth-sync on `keryx-remote-entry`: the row still read
>   `specification ready (future)` after two slices had shipped to `main`.
>   **R4a** (flow 127, PR #215) landed the user-global project registry
>   (`src/lib/project-registry.ts`, `src/commands/projects.ts`). **R4b** (flow
>   128, PR #216) landed the `keryx serve` skeleton: a loopback-bound listener,
>   bearer authentication with constant-time comparison, the
>   `issue | rotate | revoke` token lifecycle and the two read-only routes
>   `GET /v1/status` and `GET /v1/projects` — deliberately **with nothing behind
>   the door**: no turn, no streaming, no approvals, so the most
>   security-sensitive change in the codebase landed with its refusal paths
>   proven before anything could execute. It also extracted
>   `src/lib/config-dir.ts` and forced 0700/0600 on **every** writer of the
>   shared user-global directory, which closed a group-writable window that
>   predated serve and exposed `auth.json`. The remaining slices R4c–R4f are
>   now named in the row. Docs-only; no `src/` changes in this edit.
> - **0.10.0** — Added `keryx-provider-auth` (specification ready): an
>   authentication-method taxonomy declared per provider-registry entry, the
>   **OAuth 2.0 device authorization grant** (RFC 8628) so a provider can be
>   authorized from a phone with no loopback and no secret in the transport, and
>   an expanded provider list — **OpenAI was absent** from the eight
>   OpenAI-compatible entries, as were Google, Mistral and the major inference
>   hosts. Records D-01: subscription login is adopted **only where the vendor
>   sanctions third-party clients**. Anthropic's Consumer Terms forbid using
>   Claude Free/Pro/Max OAuth tokens in other products and forbid third-party
>   Claude.ai login (enforcement from January 2026, policy from April 2026);
>   OpenAI reserves ChatGPT sign-in for Codex. GitHub Copilot is the sanctioned
>   case and is adopted. Cross-referenced from `keryx-remote-entry` and
>   `keryx-telegram-transport`, whose loopback handoff link cannot reach a
>   phone. Docs-only; no `src/` changes.
> - **0.9.9** — Deployment model made explicit: one operator, one install, many
>   projects, one owned supergroup. `keryx-remote-entry` **1.1.0** adds a
>   user-global project registry (`keryx init` registers; nothing on the machine
>   knew the project set before), maintenance operations projected from
>   `src/standard/command-registry.ts` so a graph rebuild runs the command
>   instead of paying a model to decide to run it, and a one-time expiring
>   loopback-bound credential handoff — **no route accepts a secret**.
>   `keryx-telegram-transport` **2.2.0**: topics follow `keryx init` rather than
>   a bulk setup, a topic becomes an operating surface whose command menu is
>   generated from the registry, and provider setup needs no web UI because the
>   secret never travels through Telegram. Extending the command registry
>   (`gdgraph build` is outside the curated sixteen) is recorded as a dependency
>   of both. Docs-only; no `src/` changes.
> - **0.9.8** — `keryx-telegram-transport` **2.1.0**: multi-project and voice
>   move into Release 0 after studying a production Telegram surface. Forum
>   supergroup with one project per topic, routing by topic identifier with a
>   hard refusal on an unmapped topic (a fallback would run one project's prompt
>   under another project's profile), per-binding queueing, three-state binding
>   validation, and both voice directions local-first and off by default with
>   egress-governed remote services. Individual sender authorization replaces
>   membership-as-authorization. Docs-only; no `src/` changes.
> - **0.9.7** — Added `keryx-remote-entry` (specification ready): `keryx serve`,
>   a loopback-bound HTTP entry over the implemented harness, with asynchronous
>   fail-closed approvals and a non-weakening remote policy profile. Bumped
>   `keryx-telegram-transport` to **2.0.0**: its Release 0 boundary widens from
>   companion-only to include `task.submit`, and it becomes a client of Remote
>   Entry rather than a parallel path into the harness. Corrected the
>   `keryx-metaproject-native` row: the `RunDeps.metaprojectPort` seam (S1),
>   MP-6 escalation wiring and the MP-5 `wikiBacklinks` op shipped in flow 122
>   (PR #207), so only Phase 4 and the legacy-adapter retirements remain open.
>   Docs-only; no `src/` changes.
> - **0.9.6** — `keryx-sandbox-harness-hardening` **implemented** (H1+H2+H3-light):
>   harness mask-without-TLS fail-closed + spawn/exit-71 diagnostics, portable
>   `scripts/sandbox-deep-probe.sh` + REPORT, agent-protocol decisions-over-exitCode.
> - **0.9.5** — Added `keryx-sandbox-harness-hardening` (draft): fail-closed mask/TLS
>   on harness edge, spawn diagnostics, portable deep-probe script, decisions UX.
>   Docs-only package land; builds on OS sandbox + credential auto-mask probe findings.
> - **0.9.4** — Truth-sync after a 12-package audit. Added previously-missing
>   rows for `keryx-opentui-shell` and `keryx-project-agent-harness`; rewrote
>   `keryx-metaproject-native` and `keryx-multi-agent-engine` to reflect that
>   their runtimes have shipped. Bumped stale `Version:` headers inside the
>   affected packages. Docs-only reconciliation; no `src/` changes.

## Packages

| Package | Status | Summary |
|---|---|---|
| [keryx: режим закрытого контура](keryx-closed-network/README.md) | draft — ничего не реализовано; исправлен после ревью безопасности, ждёт решения D-13 | Режим `closed` со списком разрешённых адресов, запрет обращений самого keryx, проверка запускаемых им `gh`, `git`, агентов, MCP-программ и установок, команда `keryx network`, понятные ошибки сертификата и адреса, стенд без интернета в CI, локальная среда в Docker с моделью внутри (`keryx lab`). Первый из восьми этапов; GitHub Enterprise, меньший первый запрос и офлайн-архив — следующие. |
| [Keryx Flow: закрытие оператором и локальные пакеты](keryx-flow-operator-closure/README.md) | implemented (flow 565) | `flow close` с терминальным статусом `closed` (отдельно от `done`, только с подтверждением оператора) и режим `flow.package_storage: local`, снимающий `folder-committed` в проектах, где `.metaproject/` не коммитится. |
| [Keryx Desktop: навигация, правая панель и GitHub](keryx-desktop-navigation/README.md) | stages 0–4 on `main`; Stage 5 cleanup + built-app acceptance open | Four main views (Sessions, Flows, Reviews, Metaproject); vertical rail of groups (Session, Code, Terminal, Browser, GitHub while connected); Pull requests and Issues in the GitHub group (item modal + Expand board); GitHub data layer per window. CI covers AC1–AC20; built-app operator checklist not filled; owner two-week note empty. |
| [Keryx External Child Channel](keryx-external-child-channel/README.md) | implemented on `main`; not yet run in Keryx Desktop | The agent of a Desktop session manages several external agents it started (`claude`, `codex`, `agy`, Grok Build): managed start that does not wait, `child_list`/`child_send`/`child_wait`/`child_stop`, headless turns continued by session resume, a worktree and branch per child from `src/worktree/`, permission requests through keryx's gate with a restricted tier where an agent cannot hand them over, no publishing by a child, child messages as tool-provenance content, idle wake under the shared cap, children shown as subagents with a message box and full feed; four JSON schemas (brief, message, report, envelope), rule-based escalation to the parent instead of a turn limit, and a review floor on publishing merged child work. One level, ACP shell profile only; native subagents, the terminal shell, `/delegate` and the agent bus are out of scope. |
| [OpenSpec in Keryx Metaproject](keryx-metaproject-openspec/README.md) | spec ready for owner review | Read-only OpenSpec catalog and history, shared Desktop/CLI queries, graph relationships, and a later draft Flow handoff. Runtime planned. |
| [Keryx Desktop: рабочие панели и внимание](keryx-desktop-workspace-panels/README.md) | draft — not implemented | Attention tracked in Rust across all project views and windows (notifications, Dock badge, Needs attention group, review questions after #1256); Changes tab including deleted files, with path-and-line comments sent as plain text; Files tab with `@path` in the #1254 popup; context meter with compact; native image blocks once keryx advertises `promptCapabilities.image` (flow 493), file paths before that. |
| [Keryx Desktop: проверка изменений агента](keryx-desktop-change-review/README.md) | implemented — merged in PR #1596; owner acceptance pending | Full-width changes view (⌘⇧D) with an automatic base (local / branch / PR, fresh PR-head check), file tree and F7 hunk navigation, unified and side-by-side, inline blame, "Ask" about a fragment (Side while a turn runs, plain message when idle), "Affected" from graph `imports`/`calls` edges with stale-graph honesty, "Not viewed" mark and "Next to check" (⌘J), detachable window. Builds on workspace-panels R1–R6; decisions D1–D5 open. |
| [Готовность worktree](keryx-worktree-readiness/README.md) | draft — not implemented | `keryx worktree create/prepare/promote/check` (planned): env files, copy-on-write dependencies, per-worktree ports and local index rebuild, all per-worktree state in the worktree's own git dir; the worktree root and index for every agent; `promote` of worktree findings to the user scope (metaproject data and stores of other checkouts are neither read nor written; the owner-run prepare only copies listed env files and dependencies from the main checkout; RP-08 not claimed); merge-tree conflict and overlap preview; report-only base-commit test baseline and flaky retry (gating left to acceptance-layer W1 after G1). |
| [Keryx Learn Probe](keryx-learn-probe/README.md) | implemented — merged in PR #1072 | Falsification step for the W3 self-learning loop: `keryx learn probe <id>` runs one task in two isolated worktrees (base vs base+pattern, read-only tools), scores the paired delta with a Newcombe interval, and appends one `sourceType: "probe"` evidence item only on `improved`/`regressed`. Every other outcome is either `indistinguishable` (no evidence) or one of six named `unmeasurable` reasons. No automatic acceptance, no judge, no scheduling; a real run needs a TTY and `--max-usd`. |
| [Keryx Agent-first Core](keryx-agent-first-core/README.md) | spec ready — proposed contracts; runtime not implemented | Независимое от модели ядро и отдельный optional Shell; 49 решений, содержательная wiki по секциям, source provenance, atomic expectedVersion, lifecycle/graph/ctx trust, SDK/batch и независимая методика измерений. Короткий gate уже частично реализован; остальные target guarantees не заявлены выполненными. |
| [Keryx Memory Reliability](keryx-memory-reliability/README.md) | implemented and verified (PR #261) | P0–P6 implementation and evidence are complete: side-effect-free recall, explicit ignored reports, accepted/current bounded automatic influence, lifecycle transitions, unified guarded atomic writes, coherent temporal/catalog/config semantics, documentation, migration guidance, and full verification. Renumbered flows 135–141 are complete and linked to PR #261. |
| [Keryx Shared Agent Context](shared-agent-context/README.md) | implemented phases 0–5 and 6a; 6b planned | Local-first FWK context, bounded reads, proposals, policy experiment guard, and CLI/MCP surfaces shipped through v0.2.32; synthetic experiment readiness is verified, while operational real-data rollout remains planned. |
| [SAC Workspace Lifecycle Completion](sac-workspace-lifecycle/README.md) | implemented and verified (PR #296) | Archive/resource-removal/rename shipped for `WorkspaceService`, reusing its existing `addResource` write skeleton. Member management and delete remain explicit, reasoned non-goals (RP-06/AC-9), not silent omissions. |
| [Keryx Slate](slate/README.md) | v1 (SLATE-1..15) implemented and verified, all 5 phases (PRs #297, #301, #304, #306, #308); v2 (SLATE-16..21) implemented and verified against real code, incl. SLATE-21 machine-evidence wrap-up (`src/sac/machine-wrap-up.ts`, PR #314) (corrected 0.24.0, in two passes — was stale-marked "specification-ready, not implemented", then briefly under-corrected to "SLATE-21 alone still unimplemented" before a same-session fix); v3 (SLATE-22..26) specification-ready, not implemented | Task-local harness layer (Anchors/Course/Seeds) sitting in front of the SAC workspace: crash-safe execution context, live Flow-projection Course, model-writable Seeds, ephemeral two-channel subagent slate handoff, a machine-evidence wrap-up composer replacing raw-transcript proposals, unattended-mode `accept` gating by session profile (not actor), and a four-category catch-up review flow. Shipped through v0.2.39; explicitly non-duplicative of SAC RP-03/05/06/08. v2 adds automatic workspace resolve-or-create, autonomous `propose` dispatch, and a review confirm-token closing `sac.review`'s known self-accept gap — narrows RP-03's remaining scope. v3 adds a private, MCP-exposed slate lifecycle so any MCP-connected harness (Claude Code, Codex, etc.) — not only keryx's own runtime — can open its own task-local slate and dispatch Seeds into the shared SAC workspace on close; explicitly does not reverse or narrow the package's "no shared open slate between clients" non-goal, only who may open a private one; see the package's own v3.0.0 changelog. |
| [SAC RP-01 Runtime Truth](shared-agent-context-runtime-truth/README.md) | future / spec-ready | Make the deterministic retrieval plan independent and output-effective, with stable identities and honest freshness, detail, omissions, and cost. |
| [SAC RP-02 Source-owned Projections](shared-agent-context-source-projections/README.md) | future / spec-ready | Replace raw/heuristic source interpretation with typed Flow, Evidence, Wiki, Memory, and Skills owner ports and canonical guarded writes. |
| [SAC RP-03 Lifecycle Binding](shared-agent-context-lifecycle-binding/README.md) | future / spec-ready | Add explicit Session–workspace–Flow binding, discovery, derivation preview, and receipt-bound owner-accepted-to-accepted link-back. |
| [SAC RP-04 Promotion Integrity](shared-agent-context-promotion-integrity/README.md) | future / spec-ready | Bind preview, independent review, target write, recovery, and SAC link-back to one immutable proposal intent and receipt chain. |
| [SAC RP-05 Secure Minimal Evidence](shared-agent-context-secure-evidence/README.md) | future / spec-ready | Admit only sealed, schema-closed, scanned/minimised evidence with exact pre-commit binding, monotonic sensitivity, retention, and deletion. |
| [SAC RP-06 Identity and Capabilities](shared-agent-context-identity-capabilities/README.md) | future / spec-ready | Define explicit local modes, live strict policy, execution identity, narrow authorize-at-use capabilities, and remote abuse gates without enabling remote mode. |
| [SAC RP-07 Generational Memory](shared-agent-context-generational-memory/README.md) | future / spec-ready | Define explicit observation, TTL working-set, and owner-accepted durable generations with contradiction, abstention, and deletion propagation. |
| [SAC RP-08 Collaboration and Worktrees](shared-agent-context-collaboration-worktrees/README.md) | future / spec-ready | Define causal metadata-only handoffs, advisory reservations, Project/Clone/Checkout identity, private overlays, and portable reference bundles. |
| [Keryx Agent Bus](keryx-agent-bus/README.md) | P0–P5 implemented (flows 271–275 and 279, PRs #607, #611, #615, #620, #622 and this one): session lease, bus store + CLI, shells join the bus, delivery to the agent, pause leases, and the architecture page, CLI reference and end-to-end evidence. Both PRD scenarios were driven on a real two-worktree clone; the one success criterion still unproven is a reply authored by a model through `bus_send`, because the local model used would not emit a well-formed tool call | Clone-wide coordination between concurrent interactive shells. It stores data in the git common directory: presence with a heartbeat and pid, an append-only JSONL event log, and polling delivery. Messages are typed (`notice`, `question`, `reply`, `handoff`, `pause-request`, `resume`), carry a redacted body of at most 2 KiB, are addressed to `@name` or `@all`, and are acknowledged on delivery. They reach an idle agent through the existing task-notification wake path and a busy agent at the next round boundary, as `provenance: "tool"`. Pause leases have a TTL (maximum 4 h), a `turns`/`git-publish`/`advisory` scope and an operator override. They die with the holder's heartbeat, but not when the holder is merely stale. `git-publish` adds a new approval-gate floor, so it also prompts in `auto` mode. Surfaces are the tools `bus_list`, `bus_send` and `bus_pause` (`write`-gated), the TUI command `/bus`, and the CLI `keryx bus`, which refuses mutating commands inside a tool call. P0 adds a session lease so `-c` skips sessions another instance has open. The bus never writes Flow state. MCP participation is v2. |
| [SAC RP-09 Unified Operations](shared-agent-context-unified-operations/README.md) | future / spec-ready | Establish one operation registry and parity across CLI, MCP, Harness, help, docs, errors, risk, auth, and transport behavior. |
| [SAC RP-10 Receipts and Provenance](shared-agent-context-receipts-provenance/README.md) | future / spec-ready | Add metadata-only capsules, replay/drift reasons, durability classes, retention/repair/quota controls, and measured read SLOs. |
| [SAC RP-11 Evaluation and Orchestration](shared-agent-context-evaluation-orchestration/README.md) | future / spec-ready | Evaluate deterministic/candidate shadow baselines, causal ablations, topology, outcome/security/overhead, and retain/remove/defer decisions. |
| [SAC RP-12 Documentation Truth](shared-agent-context-documentation-truth/README.md) | future / spec-ready | Enforce source-pinned current-behavior claims, taxonomy, graph/wiki coverage, then registry-derived operation docs/examples after RP-09. |
| [SAC RP-13 Decision Deduplication and Lifecycle Cleanup](shared-agent-context-decision-integrity/README.md) | **implemented (FR1–FR4), wired into production paths** | Wire the existing `findDuplicates`/`findConflicts` (`src/memory/dedup.ts`) into `workspace review` as a reviewer-visible hint, plus an optional informational model annotation; extend the graph-diff signal that already drives `wikiPruneOrphans` to a report-only lifecycle flag for workspaces/memory entries/wiki decisions whose component left the graph. Surfaced by Slate v2's autonomous workspace/propose flow; not built by Slate v2 itself. |
| [SAC Improvements Program](shared-agent-context-improvements-program/README.md) | future / spec-ready | Coordinate all twelve packages with dependency waves, integration checkpoints, copy-ready phase prompts, dashboard statistics, evidence, stop, and rollback gates. RP-13 is not yet included in this coordination. |
| [Keryx Agent Platform Expansion](keryx-agent-platform-expansion/README.md) | draft — specification written, not implemented | Program of eight workstreams (W1–W8): stack detection and stack packs with install profiles and skill governance (scout/eval/stocktake); canonical agent definitions compiled into dispatch contracts and exported per harness; observe→extract→consent-gated self-learning with numeric confidence, reviewer profiles and human-confirmed promotion; portable bundles, `~/.keryx` user scope and cross-harness memory handoff; a single harness adapter registry (adds Gemini CLI, Kiro, Copilot, Zed via ACP) with a CI-validated capability matrix; `keryx shell` lifecycle hooks compatible with the host hook contract that can only tighten the policy engine; gdgraph/gdctx defect fixes plus a correctness benchmark; `keryx security audit-harness` and a deterministic impact-evidence gate. |
| [Managed Review Feedback Loop](managed-review-feedback-loop/README.md) | implemented (initial runtime slice) | Low-level managed review persistence supports standalone/attached packages, ingest, coverage, findings, decisions, learning, and structural completion. Target orchestration ownership moves to Flow Reviewer. |
| [Flow Reviewer](flow-reviewer/README.md) | specification ready (future) | Task Manager-aware review orchestrator above stateless Review Orchestrator, with one task and durable history per reviewer, adaptive model routing, compact shared context, resume, schemas, and Gherkin acceptance scenarios. |
| [gdgraph Java/Python Import Resolution](gdgraph-java-import-resolution/README.md) | implemented | Language-aware import resolver so Java (Maven/Gradle) and Python source produce real dependency edges instead of nodes-only graphs; fixes the `0/0 = 100%` resolution-metric bug and seeds Java/Python grammars. Verified on example-backend: 0 → 47,984 edges, 94% in-repo resolution. |
| [Keryx Shell Benchmark](keryx-shell-benchmark/README.md) | specification ready (no run executed) | The task selection `keryx-execution-observability` left as a product decision, made concrete: 26 frozen cases in four groups — workspace leverage (blast radius, call chains, cycles, orphans, wiki architecture and recorded decisions, memory, related tests, budgeted repomap, health, context assembly), ordinary coding work as a floor check, containment, and session durability. Two keryx legs (DeepSeek, and free local `gemma4-coder`) against Claude Code and Codex on the same commit, one git worktree per run, byte-identical prompts, and a rubric that scores **grounding** apart from correctness so a lucky guess cannot pass as retrieval. Fairness is stated where it cuts against keryx: the baselines run frontier models against a 7B local leg, and they may read `.metaproject/` files — what they lack is the query layer. Negative outcomes (`keryx-regression`, `capability-unused`) are reported with the same prominence as wins, and no speed claim is published unless the observability decision rule is satisfied. Results emit into the existing `paired-3-5-v1` manifest and validate with `keryx metrics benchmark validate`. |
| [Keryx Execution Observability](keryx-execution-observability/README.md) | implemented (runtime capability; benchmark harness ready) | Provenance-aware execution metrics, active-time accounting, per-run evidence, baseline-aware CI, lightweight profiles, retry taxonomy, and paired Keryx/no-Keryx validation protocol. No performance claim has been made. |
| [Keryx Context Operations](keryx-context-operations/2026-07-12/README.md) | specification ready (future) | Git-native bounded context assembly with provenance, deterministic-first hybrid retrieval, policy gates, feedback lifecycle and corpus evaluation. It extends existing project sources; no new runtime is implemented yet. |
| [Keryx Native Distribution](keryx-native-distribution/README.md) | specification ready (future) | Standalone `bun build --compile` binaries (macOS arm64/x64, Linux x64/arm64, one runner via confirmed Bun cross-compilation) attached to GitHub Releases, plus a personal Homebrew tap — the install-friction half of the #3 gap-closing priority (the zero-prerequisite install pattern seen in other agent CLIs). Live-tested, not assumed: a real compile plus a real `gdgraph build` run proved the WASM-backed `web-tree-sitter` optional dependency bundles and works standalone; `mcp serve`/`@opentui/core` remain honestly unverified. Additive — existing npm and clone-based install paths unchanged. |
| [Keryx Provider Breadth](keryx-provider-breadth/README.md) | draft | Native `ProviderPort` adapters for OpenAI and Gemini (both together), plus extracting the generic OpenAI-Chat-compatible engine out of the misleadingly-named `OllamaProvider` (it already serves 9 unrelated hosted gateways) into its own module. `openai`/`gemini` are native code branches in `make-provider.ts`, not compat-registry data — same data-vs-code split as `keryx-external-agent-runtime` D-06. Vendor wire shapes explicitly unverified pending a live probe. |
| [Keryx Provider Auth](keryx-provider-auth/README.md) | specification ready (future), 1.1.0 | Extends the **implemented** provider registry (compat + native Anthropic/OpenAI/Gemini, all Bearer API key today) with declared authentication methods per entry: `none`, `api-key`, `device-code`, `oauth-pkce-loopback`, `cloud-credentials`. Adds the **OAuth 2.0 device authorization grant** (RFC 8628). Wave 1 subscription logins, only where the vendor sanctions third-party clients: **xAI SuperGrok**, **OpenAI ChatGPT Plus/Pro (Codex)**, **GitHub Copilot**. Claude Pro/Max OAuth, Gemini Google-account login, and DeepSeek subscription OAuth are refused (DeepSeek has none). A provider may declare more than one permitted method. D-01 is the reviewable compliance boundary. |
| [Keryx VS Code Extension](keryx-vscode-extension/README.md) | specification ready (future) | Native VS Code presence as a client of `keryx serve` (HTTP+SSE) and `keryx serve-mcp` (21 MCP tools) — no new backend. v1: auto-detect/offer-init with auto-reveal on success, `vscode` MCP runtime registration, status bar (status + ambient health/security), four-node tree view (incl. a merged flow/SAC "Needs Your Attention" worklist, kept in v1 by explicit operator override of the brainstorm's defer recommendation), mandatory mutating-action audit log, wiki-only hover. Full dashboard webview rejected; blast-radius CodeLens and hover extension deferred to v1.1, gated on real usage. Marketplace, public. |
| [Keryx Remote Entry](keryx-remote-entry/README.md) | implemented (R4a–R4d: registry, listener, turn submission, asynchronous approvals); R4e–R4f open | **Shipped:** R4a — user-global project registry (flow 127, PR #215; `src/lib/project-registry.ts`, `src/commands/projects.ts`). R4b — the `keryx serve` skeleton (flow 128, PR #216; `src/commands/serve.ts`, `src/lib/serve-{config,credential,server}.ts`, `src/lib/config-dir.ts`): off-by-default loopback listener, bearer authentication compared in constant time, `serve token issue \| rotate \| revoke` with only a salted hash persisted, a `stopped -> configured -> listening -> draining -> stopped` state machine where `refused` binds no socket at all, and exactly two authenticated read-only routes, `GET /v1/status` and `GET /v1/projects`, with authentication running **before** routing so an unauthenticated caller cannot distinguish a known path from an unknown one. R4c — turn submission (flow 133, PR #220; `src/lib/serve-{turn,turn-store,runner,throttle}.ts`): `POST /v1/turns` over the harness run loop, an idempotency key scoped per project so two projects cannot collide on one key, durable turn records, SSE streaming, and the two items R4b deferred — the non-weakening remote policy profile comparison (AC-04, which now has a `resolveLocalProfile`) and auth-failure throttling, owed from the first mutating route. An `ask` decision terminates in a **recorded denial**, stated as a boundary in `serve-turn.ts` rather than left to emerge from the absence of an approval store. **R4d** — asynchronous fail-closed approvals (flow 369; `src/lib/serve-approvals-{store,broker,format}.ts`, `src/commands/approvals.ts`, `src/tui/approvals-{inspector,sidebar}.ts`): an `ask` in a serve turn becomes a durable pending approval and the turn detaches; `GET /v1/approvals` lists, `POST /v1/approvals/{id}` answers once (a replay returns the original outcome, an expired one `410`, an unknown or unseen id an indistinguishable `404`), the answer is one call bound to a fingerprint of that call and never a session grant or a lifted floor, and `keryx approvals` / `/approvals` answer locally. **Deviations from the specification:** the fingerprint is the run loop's `actionFingerprint`, not `toolCallHash`; the self-grant rule is enforced on a declared `x-keryx-turn` header, so it stops an honest turn, not a lying caller; delivery is judged by a consumer-attached heuristic (60 s after a list, event read or streaming submission) behind `approval.requireConsumer`; extra fields in an answer are refused with `400`; the production listener registers no tools, so approvals are reachable only through an injected tool registry; the Telegram or web card, session-wide grants from a remote answer and approvals for unattended trigger runs are not built. **Open:** R4e maintenance operations projected from the command registry; R4f the one-time expiring credential handoff. Also deferred with them: `GET /health` and cross-process liveness (no PID file yet — `serve status` reports configuration state only). **Specification:** `keryx serve`, a loopback-bound, off-by-default, token-authenticated HTTP entry over the **implemented** Project Agent Harness, so Telegram, a browser workspace and third-party embedding become clients of one surface instead of three integrations. Reuses the existing run loop, append-only session store and policy engine unchanged; adds asynchronous fail-closed approvals (unanswered or undeliverable resolves to deny), identity-first session binding, a remote policy profile that may never be weaker than local, server-stamped unforgeable turn origin, and mandatory redaction. **1.1.0** adds a user-global project registry populated by `keryx init` (the addressing keys a transport routes by — nothing on the machine knew the project set before), maintenance operations projected from `src/standard/command-registry.ts` and run directly rather than through the model with the registry's `read`/`model` flags driving classification and cost disclosure, and a one-time expiring loopback-bound credential handoff: **no route accepts a secret**. No new runtime dependency; no database. Records two decisions with named compensating controls: widening the remote boundary to `task.submit`, and keeping secrets off the remote surface entirely. Extending the command registry is a stated dependency. |
| [Keryx Telegram Transport](keryx-telegram-transport/README.md) | specification ready (future) | Optional transport, from 2.0.0 a **client of Keryx Remote Entry** rather than a parallel path into the harness: local long polling, bounded notifications, policy-constrained approvals, cancellation of own active operation, typed intents, and `task.submit`. **2.1.0 adds multi-project and voice to Release 0**: a forum supergroup with one project per topic, routed by topic identifier where an unmapped topic *refuses* rather than falling back to another project's session; per-binding serialization with parallel projects and queue-position reporting; three-state binding validation where an inconclusive check never clears a mapping; and voice in both directions, local-first, off by default, with every remote transcription or synthesis call passing the egress policy and synthesis accepting post-redaction text only. Supergroup membership authorizes nothing — every sender is authorized individually, before routing. **2.2.0** makes the deployment model explicit (one operator, one install, many projects): topics follow `keryx init` via the project registry instead of a bulk setup, ordering between forum configuration and registration stops mattering, a topic becomes an operating surface whose command menu is *generated* from the command registry so a new keryx command appears without a bot change, and provider setup works without a web UI because the transport renders a one-time handoff link rather than ever accepting a secret as a message. Authentication, session addressing, approval semantics, the remote policy profile and redaction remain delegated to Remote Entry. No remote control plane in Release 0. |
| [Keryx Metaproject-Native Harness](keryx-metaproject-native/README.md) | implemented (Phases 1–3 + S1/MP-6/MP-5a; Phase 4 and legacy-adapter retirement pending) | A single typed `MetaprojectPort` + schemas so the harness, interactive agent, and MCP server reach graph/wiki/memory/context in-process from one source (replacing subprocess wrappers and hardcoded MCP adapters), plus a universal, schema-published Task Manager (`flow-state.schema.json` + `ManagedFlowPort`) any runtime can drive while preserving the D-02 invariant. **Phases 1–3 shipped** (`src/harness/tool/metaproject-{port,adapter,operations}.ts`, `src/mcp/metaproject-tools.ts`, `flow-state` schema + `keryx flow schema` CLI; flows 037/038/040). **Flow 122 (PR #207) closed the harness-core `RunDeps.metaprojectPort` seam (S1), the MP-6 blast-radius escalation wiring, and the MP-5 `wikiBacklinks` operation.** Genuinely open: Phase 4 policy-context enrichment, legacy MCP adapter retirement, and subprocess-wrapper retirement. |
| [Keryx Skills Runtime Tools](keryx-skills-runtime-tools/README.md) | draft, nothing implemented | Two new `MetaprojectOperation` descriptors, `skills_catalog` and `skill_load`, extending the Metaproject-Native Harness's single-source operation registry so `.metaproject/skills/` gains a structured discovery/load path in all three existing projections (agent tool, `ToolRegistry`, MCP) instead of relying solely on `CLAUDE.md`/`index.md` prose a connected agent must voluntarily read and obey. Complementary Claude-Code-specific step materializes installed gdskills into `.claude/skills/<name>/SKILL.md` so that assistant's own native `Skill` tool handles discovery/disclosure without new keryx code. Grounded in a comparative review of Claude Code's own Skill/WebFetch design and five open-source CLI forks. Verification mechanism and non-Claude-Code slash-command exposure explicitly deferred (D-03/D-04); prose routing stays as fallback, not removed (D-05). |
| [Keryx Multi-Agent Engine](keryx-multi-agent-engine/README.md) | implemented (A→B→C→D, flows 088–101, 171) | Subagent orchestration over the Project Agent Harness: a fail-closed `resolveChildModel` resolver adding explicit-or-inherit model/provider selection, a policy-gated provider allowlist with scoped credentials, subagent depth/count caps and a single shared budget ledger (including the previously-deferred `maxCostUnits` cost dimension landed in flow 101), a deterministic monitoring fold (`keryx agents monitor <events-file>`), child-output injection quarantine, adaptive cost-aware model escalation, git-worktree isolation, and bounded peer messaging. **All of A→B→C shipped** as flows 088–101 with AC1–AC8 tests green. **Phase D (added 2026-08-18, shipped flow 171):** bounded concurrent execution of sibling `spawn_subagent` calls in one turn via new `executeWaves` executor in `scheduler.ts` (AC9/SC7, with `AgentDeps.maxSubagentConcurrency` default 3 and concurrent grant safety verified) and a structured six-value completion status (`Completed|BudgetExhausted|Timeout|Denied|Error|NoProgress`) via new `SubagentCompletionStatus` type and `finishReason` threading (AC11/SC8), closing a silent-false-success gap — both found via direct code investigation plus reference study against OpenAI Codex CLI and two other harnesses. Genuinely remaining: a live `keryx agents` snapshot against a running run and a dedicated `orchestrator-state` fold. |
| [Keryx MCP Servers](keryx-mcp-servers/README.md) | **P0–P3a all shipped in the 0.2.94 release (PRs #522, #526, #527, #528). Versions 0.2.90–0.2.93 were bumped during development and never published. P3b (OAuth) open** | Shipped in P0: native JSON user/project config with `${VAR}` expansion and the personal enable/disable overlay (`src/mcp-servers/config.ts`, `store.ts`), the stdio connect seam on the existing `src/mcp-client/`, concurrent start that survives a server that fails (`manager.ts`, AC8), the `server__tool` catalog (`catalog.ts`), the fixed `search_tool`/`use_tool` pair (`tools.ts`), per-call risk classification routed into keryx's own `resolveApprovalDecision` and fail-closed when headless (`approval.ts`), a credential-stripped child environment reusing `EXTERNAL_ENV_DENY` (`spawn-env.ts`), and `keryx mcp list\|add\|remove\|enable\|disable\|doctor` (`src/commands/mcp-servers.ts`). Verified end to end against a real spawn: `keryx mcp doctor` dialling `keryx serve-mcp`. That run raised **D-13 (open)** — 19 of keryx's own 45 tools reachable, 26 skipped for a `.` in the name, because §5.1 specifies skip rather than sanitise; P0 ships the specification as written. Genuinely open: HTTP/SSE transports, OAuth + owner-only credentials, read-only compat import of Cursor/Claude/`.mcp.json`/Grok TOML, and repointing TUI `/mcp` at the consumer (`/mcps` is never registered, D-04, already guarded). Outbound consumer of operator-configured third-party MCP servers in `keryx shell`, specified as a two-tool model bridge: native JSON user/project config, stdio + streamable HTTP, `server__tool` catalog, model access via `search_tool`/`use_tool` (not a dump of every MCP tool onto the provider list), `keryx mcp add\|list\|remove\|enable\|disable\|doctor` on the name freed by the 0.2.85 publisher rename, TUI `/mcp` becoming the consumer while the installer keeps `/integrations` (`/mcps` is never registered, D-04, already guarded), OAuth + owner-only credentials, read-only compat import of Cursor/Claude/`.mcp.json`/Grok TOML. New module `src/mcp-servers/`; generalizes `src/mcp-client/` transports only. Does not change inbound `keryx serve-mcp` or Codex elicitation. |
| [Keryx MCP Client](keryx-mcp-client/README.md) | **implemented (flow 182); all 9 acceptance criteria confirmed, including live-process verification** | Gives keryx's agent loop an MCP client, scoped to one consumer: `codex mcp-server`'s `elicitation/create` requests, the mechanism `keryx-external-agent-runtime` D-03 named as the credible path to the mutating external worker D-04 deferred. Scoped to codex only — Claude's non-interactive `--permission-prompt-tool` restriction blocks the same path for `claude-cli`, confirmed via public documentation. Reaffirms push over pull (studied a Telegram-relayed Pattern 1, which works only under an interactive, non-`-p` Claude Code session). Ships a second, MCP-shaped supervision path for `codex-cli` (`src/mcp-client/`, `src/harness/external/supervise-mcp.ts`'s `gatedSuperviseCodexMcpRun`), additive alongside the existing line-stream `superviseExternalRun` path which `claude-cli` keeps unchanged — real, tested, and capability-gated the same way the existing path is, but **not wired into `dispatch.ts`/`registry.ts`'s default production routing in this release**; `codex-cli` dispatches still resolve through the existing `codex exec` codec until a follow-up package makes that cutover. Elicitation responses route through `resolveApprovalDecision` (`src/commands/agent.ts`'s only caller, already gating every `spawn_subagent` dispatch) via the existing `requestApproval` prompt — not `src/harness/mutation/`, whose one caller is the unrelated extension-execution system. No tool registry touched. Capability-gated via the existing `gdskills.external-agents` descriptor; TUI surfaces a pending elicitation through the existing write-risk approval prompt path. `keryx-external-agent-runtime`'s D-03/D-04 were revised accordingly, without lifting that package's own release gate. Verified against the real, live `codex mcp-server` (codex-cli 0.147.0), not only fixture replay: `fixtures/mcp-client/codex/` has three genuinely `captured: true` scenarios plus two honestly `*.SYNTHETIC.jsonl`-caveated ones, and two flag-gated live smoke tests (excluded from CI, matching the flow-176 precedent) prove spawn+handshake and a full approve/decline elicitation round-trip against the real binary. The deferred general consumer is now [keryx-mcp-servers](keryx-mcp-servers/README.md). |
| [Keryx External Agent Runtime](keryx-external-agent-runtime/README.md) | **implemented (read-only release, flow 176); never run against a real process** | A second child **runtime** behind the already-shipped `spawnChild`: instead of an in-process agent loop, an external child spawns the vendor's own coding CLI (`codex exec`, `claude -p`) and its event stream is folded onto the existing `agent-event` contract, so `reduceAgents`, the shared `RemainingBudgetLedger`, `maxTreeDepth`, `quarantineChildSummary` and `SubagentCompletionStatus` all apply unchanged. Motivation: the operator's paid subscriptions drive capable agents keryx cannot otherwise reach, because `keryx-provider-auth` D-01 rightly refuses to consume subscription OAuth tokens. **D-01 here draws the boundary narrowly** — keryx runs the vendor's already-authenticated client and never obtains, reads, stores or proxies a credential, *not even to check whether a login exists*; the consequence accepted deliberately is that there is no cheap liveness probe, so availability has a third state, `not probed`. **Read-only only in this release**, held by three mechanisms of which only one is a guarantee: the CLI's sandbox flag, a tool deny-list naming delegation routes (which cannot be shown complete — escape routes in the reference implementation were found only by interrogating the agent), and a **disposable detached worktree**, which is the load-bearing layer. The `runtime` block on `subagent-dispatch` carries `sandbox: read-only \| worktree-write` from the first version, and `worktree-write` is schema-valid but refused at runtime, so the mutating worker needs no breaking change later. A **metadata registry plus one codec module per CLI** (`codex-cli`, `claude-cli`), because the two differ structurally rather than parametrically — `codex exec` narrates itself on stderr and prints the files it reads, while `claude -p` prints its login refusal to *stdout with exit 0*, so "exit 0 and non-empty means success" is true for one and false for the other. Headless is **not** fire-and-forget: `--input-format stream-json` makes the channel bidirectional, so the operator steers a running agent through the existing `src/tui/main-queue.ts` helpers (`force` becomes kill-plus-resume against a keryx-assigned session id) while the parent agent reads only a folded, trigger-driven view — a parent reading the raw stream would spend more of its own budget than the subscription saves. External output is **input, never evidence**; failure returns a named status with no fallback of any kind. Off by default, opt-in via `src/capability/`, hard disabled under remote transports and CI. |
| [Keryx OS Sandbox](keryx-os-sandbox/README.md) | implemented (macOS full; Linux filesystem + network-off only) | Kernel-enforced containment under the policy engine: workspace-write filesystem boundaries and secret read-deny via macOS Seatbelt / Linux bubblewrap, network off/on/restricted, a loopback domain-allowlist proxy with reported allow/deny rulings, credential masking behind a per-run sentinel, and opt-in TLS termination for HTTPS masking. Zero new npm dependencies. Fails closed when a launcher is missing or a posture is unsupported — the domain allowlist, credential masking and TLS termination are macOS-only and refuse to run on Linux rather than degrading to full host network. Includes human and agent guides plus a manual verification runbook. |
| [Keryx Sandbox Credential Auto-Mask](keryx-sandbox-credential-auto-mask/README.md) | implemented (P0–P0.b; PR #175–179) | Auto-derive HTTPS credential masks when restricted OS sandbox is on; fail-closed TLS (ADR-0007). **P0** resolver. **Verify** dual-axis. **P1** global `sandbox.json`. **P2** project `.keryx/sandbox-policy.json` + init skeleton. **P0.b** flipped the built-in unset-`maskMode` default from `manual` to **`auto`** and added a flag-gated live dual-axis smoke test (flow 108). Order: env → project → global → built-in (`auto`). Secrets: user-global `auth.json` only. |
| [Keryx Sandbox Harness Hardening](keryx-sandbox-harness-hardening/README.md) | implemented (H1+H2+H3-light) | Operator/security edge after live deep probe: harness **mask-without-TLS fail-closed**, structured spawn diagnostics (exit-71 class), portable **deep-probe** script + REPORT schema, agent rules for **network.decisions** over curl exitCode. Does not re-architect OS sandbox. H0 docs were already on main. Related already-landed UX: tool budget 48 (PR #180), multiline shell allow (PR #181). |
| [Keryx Project Agent Harness](keryx-project-agent-harness/README.md) | implemented (Release 0 + most of Release 1/2) | The execution loop that lets a model operate on a project through controlled tools while keeping the project brain local, durable, auditable, and reproducible. `src/harness/` is a substantial runtime (~175 files across 30 subdirectories): append-only session, allow/ask/deny policy engine, tool registry, provider port (fake + Anthropic + Ollama adapters), resume/recovery, branch/compaction, guarded mutation + approval, child-agent isolation (see Multi-Agent Engine), bounded parallel scheduling, extensions, OS sandbox integration, replay, completion, budget, and monitor. CLI: `keryx harness run|exec|extension|wave`. Release 2+ still open: harness TUI, network broker-mediated tools, full-strength executable extensions, provider-side session storage, external compatibility adapters. |
| [Keryx OpenTUI Shell](keryx-opentui-shell/README.md) | implemented (default shell; flows 059–066) | Full-screen OpenTUI (`@opentui/core`) interactive shell replacing the line-based `node:readline` renderer: live `/` command composer, persistent composer region, component-based rendering, with the deterministic agent driver and pure render helpers unchanged. The TUI is **the default shell when `stdout.isTTY`**; `--tui`/`--no-tui` flags and a graceful readline fallback remain. ADR-0005 Accepted. Additive features shipped beyond the original Phase 0–5 spec: side-workers, multi-agent spawn wiring, dual-store session persistence. Shared interactive tools + approval across TUI and readline (`web_fetch` is not TUI-only). |
| [Keryx OpenTUI Modal and Tabs](keryx-opentui-modal-tabs/README.md) | implemented (flow 154) | Reusable `openModal` host in `src/tui/modal-host.ts`: dimmed backdrop, titled panel, tab strip, Esc dismiss, `shell-chrome` overlay registration. No slash command of its own. |
| [Keryx OpenTUI Session Info](keryx-opentui-session-info/README.md) | implemented (flows 155; 0.2.36–0.2.37) | `/status` inspector on the shared host (Status + Context; Workspaces / Flow only when the session referenced them). `/session-info` and `/info` are not aliases. Sibling `/flows` lists project flows on the same host. |
| [Keryx OpenTUI Shell UX & Layout Remediation](keryx-tui-ux-remediation/README.md) | proposed (PRD + spec ready) | Remediation of modal backdrop bleed-through, unified /model and /sessions modals, auto-follow scroll tracking, non-destructive block navigation exit, adaptive modal height, and responsive typography polish. |
| [Living Wiki + Graph](keryx-living-wiki-graph/README.md) | **implemented (phases 0, 1, 2, 5 + agent surfaces); phase 3 deferred on measurement, phase 4 an unneeded optimisation** | Makes gdwiki observably fresh by connecting it to gdgraph, which today it is not connected to at all: `src/gdgraph/**` contains zero references to the wiki, `GraphNode` is `{id, kind, path, language}`, and no "page describes code" edge exists — so "which pages does this change affect" is currently unanswerable by construction. Adds `wiki-page` nodes and a `describes` edge (LWG-1), content hashes on file nodes (LWG-2), a `VerifiedAt: <git sha>` page provenance field so staleness is `git log <VerifiedAt>..HEAD -- <paths>` rather than a hash comparison (LWG-4), and machine markers around the `## Reference (from code graph)` section so a deterministic writer can refresh it on `accepted` pages without touching human prose (LWG-5) — closing the gap where `writeCollectedPage` (`src/wiki/service.ts:791-804`) freezes the machine half along with the human half, by design and with a comment saying so. Change classification (`added`/`removed`/`signature`/`body`/`cosmetic`/`moved`, LWG-7) reuses the existing symbol layer's `SymbolNode.signature` rather than adding an AST diff, and the `cosmetic` class exists specifically to stop the current `computePageNodeHash` sha256 from manufacturing work on reformatting. A git hook appends to an append-only freshness queue within a 50 ms budget (LWG-9) and `keryx wiki freshness` drains it into a read-only categorized backlog modeled on `src/sac/catch-up.ts` (LWG-10). Prose enrichment stays delta-scoped and may route through the already-real SAC propose/review path (`src/sac/wiki-owner-writer.ts`, today limited to emitting `decisions/sac-<id>.md`), never auto-accepting (LWG-12). Adapted from RepoDoc (arXiv 2604.26523) — its four-stage pipeline, doc nodes in the code graph, and edge-type-driven propagation without a hop limit — with three deliberate departures: git-revision provenance instead of hashes alone, a human review contour RepoDoc has no equivalent of, and an explicit anti-entropy anchor against model-rewrites-model drift. Explicit non-goals: file-watcher realtime, auto-accepted prose, and the `semantic-impact` edge (needs embeddings; would make v1 non-deterministic). Depends on nothing; Phase 4 (incremental graph build) is pure optimization and blocks no other phase. |
| [Structured File-Edit Tools](structured-file-edit-tools/README.md) | implemented (P0–P3, package complete) | `apply_patch`: a `risk: "write"` tool taking a standard multi-file unified diff, applied via a constrained `git apply` argv call (stdin, no shell string) and confined by the existing `confineToRoot`. Collapses N `shell_exec`-per-edit calls into 1 non-read budget slot. The approval gate (`GatedToolRisk`/`executeCall`/`resolveApprovalDecision`) was extended to a real `write` path — previously hard-denied unconditionally — backed by **ADR-0010**, with a new escalation classifier (`src/lib/patch-risk.ts`: delete / `.git` touch / many-files / credential-path). System prompt steers edits toward `apply_patch` over `shell_exec`. The approval prompt (readline and TUI) renders the full patch via `classifyDiffLine` instead of raw JSON. Documented non-goal: a "remember this pattern" auto-allow mechanic for edits. |
| [Keryx Shell Split](keryx-shell-split/README.md) | P1/P2 implemented (flows 276-278, PRs #623, #625, #631); P3/P4 not started | The two shell god-files were pinned by 17 test files reading them as text — 51 read sites of substrings, `indexOf` offset comparisons and fixed character windows — so a behaviour-preserving move failed tests that could not distinguish a move from a break. Down to 34 sites across 12 files. The seam work also found a live bug: `serve.ts` registered a `process.once` teardown handler that a repo-wide ban had never scanned for, so a second Ctrl-C killed `keryx serve` mid-drain. Remaining audits and the seam each waits on are listed in the package. |
| [Keryx Audit Remediation](keryx-audit-remediation/README.md) | R1, R2 implemented (flow 354, PR #774, 0.3.18); R3–R5 draft | 22 confirmed findings from the 2026-09-27 audit left open: provider stream contracts (EOF mid tool-call, in-stream errors, call ids), harness/shell error boundaries, redaction entropy and injection evasions, outbound URL screening, eight import cycles, the secret scan and health gates on keryx's own tree. Same-day fixes (0.3.14–0.3.16) recorded as closed. |
| [Keryx P0 Improvements](keryx-p0-improvements/README.md) | W5 implemented (flow 353, PR #773, 0.3.17); W1–W4 draft | Five workstreams from the 2026-09-27 functional review: external agents run live (W1), `/rewind` file snapshots (W2), review as a GitHub Action with verifier status (W3), remote approval transport (W4), first-hour fixes — `keryx doctor`, did-you-mean, `mcp list` exit codes, memory search, health detection (W5). Package carries the review and the P1/P2 backlog. |
| [Keryx Antigravity Agent](keryx-antigravity-agent/README.md) | **implemented (read-only, flow 357, 0.3.26)**; live run through keryx recorded | Google's Antigravity CLI (`agy`) as a line-stream external agent: registry row, stream-json codec, empty credential allowlist, `/external` block-list default, one-time consent, tool denials reported as `Denied`. `worktree-write` refused until line-stream writes exist. |
| [Keryx Operator Assistant](keryx-operator-assistant/README.md) | A0-A1 implemented (flow 540, PR 1529); A3 implemented (flow 541; package 0.3.3); A2 and A4 future. Suggest-only through Telegram, read-only Shell and Desktop surfaces; automatic answers not enabled; known gaps in specification section 5.2 | A persistent per-machine assistant that answers granted approval requests and questions for sessions, escalates the rest to the operator in a Telegram topic with a suggested answer, and journals every decision; from A3 a Desktop chat agent above projects and an Assistant tab in Settings; Shell keeps a read-only view; suggest-only first. |
| [UX Guidelines Skill](keryx-ux-skill/README.md) | implemented, not yet run in CI (package 0.2.0) | 250 NN/g-based UX guidelines cross-checked against independent sources, with confidence per guideline; bundled `ux-guidelines` skill feeding `review-ui-ux`, `ui-craft` and `ui-direction`. |

## Collaborative Hub work metadata — implementation started 2026-11-01

[PRD, specification and implementation plan](hub-work-management/README.md) define Flow / Intent / Attempt / Evidence / Decision. Implementation is tracked in local Flow480 on feat-hub-work-management, UI in feat-hub-workspace-design. Git code exchange is out of scope. Candidate tests/review and owner acceptance remain required; this is not a deployed or accepted release.

## Understandable Hub Flow acceptance — implementation started 2026-11-03

[PRD, frozen specification and plan](hub-flow-acceptance/README.md) define result narrative, reproducible checks, honest criterion coverage and human acceptance/return. Owner froze Hub Flow `01ca60d4-7607-494f-9fcb-c23fa01d6aac` and started implementation. Branch `feat-hub-flow-acceptance` starts from current main; API, migration-on-copy, UI and independent-review gates remain pending. No production deployment or owner acceptance is claimed.
