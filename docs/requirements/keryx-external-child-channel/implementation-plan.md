# Implementation Plan: Keryx External Child Channel
Version: 0.1.0

Status: **plan — nothing implemented.** A box is ticked only when its work is
merged and its acceptance criteria pass in CI.

The phases and acceptance criteria are those of
[specification.md](specification.md) §11 and §12. This file adds the order of
work, what can run at the same time, and which files each piece owns, so that
two pieces never edit the same file at once.

## Rules for every piece of work

- Branch from `origin/main`. The specification was written against a branch 76
  commits behind it; lane 1C re-checks every cited code fact first.
- One piece, one branch, one pull request. No piece merges itself.
- Tests run in CI, not locally; a quick type or lint check before a push is
  the only local run.
- Rust under `apps/desktop/src-tauri/` can be checked only in CI.
- A worktree comes from the shared mechanism (`keryx worktree`).
- A probe of a vendor CLI runs in a scratch repository outside this one, uses
  a handful of short turns, never passes a flag that skips permissions, and
  stores only redacted transcripts.

## Wave 0 — requirements

- [x] README, PRD, specification, four schemas (this package, version 0.4.0).
- [x] Roadmap entry.

## Wave 1 — three lanes in parallel, one blocked

No lane depends on another. Their files do not overlap.

### 1A — Contracts and escalation engine

Pure code, no process, no ACP. Owns new files only:
`src/harness/external/child/` and the schema copies under
`src/gdskills/contracts/`.

- [ ] The four schemas shipped with the code, with valid and invalid fixtures (AC33).
- [ ] Brief validation and rendering of the brief plus report contract into a prompt (AC27, AC28).
- [ ] Message validation, including `repair` and `origin`.
- [ ] Report parsing and validation of a turn's final text (AC29, validation half).
- [ ] Envelope builder: `measured` and `signals` from injected worktree and event facts (AC30).
- [ ] Escalation rules: one function from an envelope and the child's history to a decision with reasons (AC34, AC35, AC36 rule half).
- [ ] Config shape `externalAgents.managed` with defaults and validation.

### 1B — Real-CLI evidence: `claude`, `codex`, `agy`

Investigation. Owns `docs/requirements/keryx-external-child-channel/evidence/`
and recorded transcripts under the codecs' fixture directories.

- [x] `claude`: headless turn, resumed turn in the same directory, output schema enforced; can a permission request be handed to an outside program (OQ-1). *Yes, through `--permission-prompt-tool stdio`; the schema is enforced only without its top-level `allOf` ([evidence](evidence/claude-cli.md)).*
- [x] `codex`: `codex mcp-server` first turn, second turn in the same thread, worktree as directory, elicitation shape, write versions (OQ-2). *`codex mcp-server` does not exist on 0.169.0; answered on `codex app-server`; 0.169.0 is outside the write range ([evidence](evidence/codex-cli.md)).*
- [x] `agy`: print-mode turn, resumed conversation, what it does without an approval (OQ-6). *Auto mode: edits and commands run unasked; `--mode accept-edits` restricts ([evidence](evidence/antigravity-cli.md)).*
- [x] For each: the share of valid reports under the report schema, by CLI enforcement and by prompt only (OQ-12). *[evidence/README.md](evidence/README.md).*
- [x] The permission tier of each agent stated, with the transcript that shows it. *claude `gated`, codex `gated` (app-server), agy `restricted` ([evidence/README.md](evidence/README.md)).*

### 1C — Code facts on `main`

Investigation, read-only on source. Owns
`docs/requirements/keryx-external-child-channel/evidence/code-facts.md`.

- [ ] Every code fact the specification cites, re-checked on `origin/main`; each difference listed.
- [ ] How the ACP server starts a turn by itself and whether it keeps a wake counter (OQ-3).
- [ ] Whether a worktree from `createWorktree` has the Metaproject when `.metaproject` is not tracked (OQ-4).
- [ ] What the review process stores and how a review can be matched to a commit range (OQ-11).
- [ ] Which `prepare` steps a child's worktree needs and how long they take here (OQ-8).

### 1D — Grok Build evidence and adapter — blocked

`grok` is not installed on this machine. The adapter is written from a
recorded transcript, not from the vendor's documents, so it cannot start.

- [ ] Install and sign in to Grok Build (owner).
- [ ] Headless turn, resumed turn, flags, event shapes, permission path (OQ-5).
- [ ] Registry entry, alias and codec (AC21); adapter contract suite (AC20).

## Wave 2 — two lanes in parallel

Starts when 1A is merged and 1B and 1C have reported. The specification is
corrected from their findings first.

### 2A — Channel core (P1 and P2)

Owns `src/acp/child-channel*.ts`, the wiring in `src/acp/server.ts` and
`src/acp/profile.ts`, the drain in `src/commands/agent.ts`, and the managed
branch of `src/harness/tool/builtin/spawn-subagent-tool.ts`.

- [ ] Registry and storage under the session directory; restore on load (AC24).
- [ ] Adapter contract, with `claude-cli` and `antigravity-cli` adapters (AC20 for these two).
- [ ] Managed start with a brief; worktree per child through `src/worktree/` (AC1–AC3, AC13, AC14, AC16).
- [ ] `child_list`, `child_stop`, end-of-child worktree rule (AC4, AC8, AC15).
- [ ] Turn loop: report validation, `repair`, envelope, escalation, automatic `continue` (AC29, AC31, AC36).
- [ ] Child inbox, envelope in the banner, three drains, `child_wait` (AC9–AC11, AC22).
- [ ] `child_send`, queue, resumed turns (AC5–AC7).
- [ ] Refusals for `ask` mode and for a client without `managedChildren` (AC23, AC26).

### 2B — Desktop surface

Built against specification §7 with a dev fixture; no dependence on 2A's
code. Owns `apps/desktop/src/session/` and `apps/desktop/src/acp/types.ts`.

- [ ] `managedChildren` capability; new fields of `_keryx/subagent` in the model.
- [ ] Session tree: name, tier, branch state.
- [ ] Subagents tab: brief, last report as a criteria table, signals, turns, cost.
- [ ] Message box and stop button (`_keryx/child_send`, `_keryx/child_stop`) (AC25, client half).
- [ ] Older feed entries on request (`_keryx/child_log`).
- [ ] A child's permission request shown with the child's name.
- [ ] "Continue in terminal" for a stopped child.

## Wave 3 — after 2A

3A and 3C both wire into `src/acp/server.ts`: they run in parallel only if 2A
left one seam for each; otherwise 3C follows 3A. 3B follows 3A.

### 3A — The gate (P3)

- [ ] `codex-cli` adapter over `codex mcp-server` (AC20 for codex).
- [ ] A child's requests through `resolveApprovalDecision`; human requests to the client with the child's name; timeout as denial (AC17).
- [ ] Publish and out-of-worktree requests denied in every mode (AC18).
- [ ] `restricted` tier for an agent with no request path (AC19).

### 3B — Review floor

- [ ] Unreviewed-child-work record when a child's commit reaches the session's branch (AC32).
- [ ] Publish floor while the record stands; cleared by a covering review.

### 3C — Idle wake (P5, server and client)

- [ ] `_keryx/child_wake`, the client's empty prompt of origin `child-message`, the cap (AC12).

## Wave 4 — evidence and close

- [ ] End-to-end runs of the PRD's release criteria, recorded.
- [ ] Thresholds of the escalation rules tuned on those runs.
- [ ] Wiki page; README and roadmap status.

## Dependency map

```text
1A contracts ───────────────┐
1B CLI evidence ────────────┼──> 2A channel core ──> 3A gate ──> 3B review floor
1C code facts ──────────────┘         │                 └──────> 3C idle wake
                                      │
            specification §7 ──> 2B Desktop surface ─────────────┐
                                                                  ├──> 4 evidence
1D Grok Build (blocked) ──> joins after 2A ──────────────────────┘
```
