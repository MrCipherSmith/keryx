# ADR-0004: A capability for every assistant action; approval of project requests by capability

- **Status:** Proposed (2026-12-20), assistant v2 P4 slice 3 (flow 556). The approval change is behind
  `KERYX_ASSISTANT_CAPABILITIES=1`, off by default; the owner decides when it is turned on and what of the open
  questions below to settle first. On 2026-12-24 the owner turned the other assistant features on by default; this one
  stays off, because it sends every command and edit to a card and the owner wants routine work approved by the
  assistant (decision of 2026-12-23).
- **Scope:** `src/assistant/capabilities.ts` (the vocabulary and the inventory), `src/assistant/keryx-allowlist.ts`
  (each `keryx_query` verb declares its capability; the verbs it refuses are listed), `src/assistant/request-answer.ts`
  (`assistantMayAnswer` decides by capability under the flag), `src/commands/assistant.ts`
  (`keryx assistant capabilities`)
- **Relates to:** assistant v2 PRD P4 (AV-4.1, AV-4.2), specification §P4 ("every tool in `assistant-tools.ts` and every
  verb in `keryx-allowlist.ts` gets a capability; replace `shell-answerable` matching in the approval decision with
  capability lookup; keep the never-auto floor"), ADR-0003 (the shell audit journal, which records what the chat's own
  shell ran while this inventory does not cover it), owner decision 2026-12-18 ("чтение + карточки": reads unasked,
  changes on cards)

## Context

Two things decided what the assistant may do, both by matching text:

- A project session's request (a permission card or a question of a session the chat sent work to) is answered by the
  assistant itself when `assistantMayAnswer` lets it. For a shell command that meant `shellAnswerable`
  (`shell-answerable.ts`, about 600 lines of program, verb and option allowlists): `bun test` was answered, `rm -rf x`
  was the operator's. Every new shell spelling was a new refusal or a new hole, and the PR #1633 review measured
  several bypasses of the lexical first version.
- `keryx_query` runs a keryx command when its argv fits `keryx-allowlist.ts`.

Nothing said what an action *is*, so there was no list the owner could read and approve.

## Decision

### Three capabilities

| Capability | For the assistant |
|---|---|
| `read` | it does it itself, unasked: nothing changes in a project, in Keryx or outside them |
| `change-with-card` | it changes something: the operator confirms it on a card first (the chat's approval card, or for a project session's request the operator's answer relayed through `project_request_answer`'s card) |
| `never` | the assistant never does it and never answers it; the operator does, on their own surface. This is the never-auto floor |

### The inventory

`src/assistant/capabilities.ts` holds four parts; `keryx assistant capabilities [--json]` prints them.

1. **The chat's operator tools** (`assistant-tools.ts`, `keryx_query`, `schedule_list`, `schedule_create`), declared by
   name with a one-line reason. A `read` tool is `risk: "read"` and a `change-with-card` tool `risk: "write"`; no
   operator tool is `never` (a tool the assistant must never use is not offered).
2. **Operator cards** (every `OperatorConfirmSpec`: the review, flow, learn and schedule cards and the keryx cards
   `project_flow_start`, `project_flow_block`, `project_gdgraph_build`): `change-with-card` by construction, because the
   card is the tool. Listed by name from the registries, so a new card is in the inventory without an edit here.
3. **keryx verbs.** Each `VerbSpec` in `keryx-allowlist.ts` declares `capability: "read"`, and the field's type admits
   only `read`: a verb that writes cannot be added to `keryx_query` without changing the type. The verbs it refuses on
   purpose (`KERYX_QUERY_LEFT_OUT`) are listed too: `change-with-card` with the card that runs them (`gdgraph build` →
   `project_gdgraph_build`, `flow init`, `flow block`, the schedule changes), `never` otherwise (`update`, `wiki
   refresh`, `test run`, `ctx`, calls to GitHub, npm or a model).
4. **Project-session requests**, one capability per request class (`classifier.ts`):

| Class | Capability |
|---|---|
| `read-only-tool`, `question-clarify` | `read` |
| `project-shell`, `project-write`, `review-confirm` | `change-with-card` |
| `agent-launch-unbounded`, `publish`, `destructive`, `escalated-by-permission-layer`, `self-request`, `unknown` | `never` |

`requestCapability(request)` reads the *effective* class (`answer-provider.ts`: a publish or destructive command is
that class whatever the row says) and adds two rules: any `shell_exec` is at least `change-with-card` (a command's
text is never read to call it a read), and a question classed `unknown` only for its shape (free-form, or an option
count outside the bounded list) is `read`, as `assistantMayAnswer` has always answered it.

Tests hold the inventory complete: `src/acp/assistant-capabilities.test.ts` builds the tools the chat is really offered
and fails on an operator tool without a declaration, a declaration without a tool, a capability that does not match the
tool's risk, a card that is not write-risk with a confirmation, and a refused verb naming a card that does not exist.

### Approval by capability, behind a flag

With `KERYX_ASSISTANT_CAPABILITIES=1`, `assistantMayAnswer` takes the request's capability where it used to call
`shellAnswerable`:

- `never` → refused, the operator answers;
- `change-with-card` → refused for the assistant ("the operator confirms it on a card"); in the chat,
  `project_request_answer` then routes the operator's answer through its confirmation card, as it already does for
  every request the assistant may not answer itself;
- `read` → on to the existing checks.

Everything else in the decision is unchanged and runs in both modes: the assistant chat's own requests and
operator-only rows are refused first; the `ASSISTANT_NEVER_ANSWERS` classes are refused; a project folder that does not
resolve is refused; a read's paths must stay in the project; a question asked after untrusted content is the
operator's; the rights file's `never` refuses; `requestCut` (hidden characters, a cut request) limits an answer to deny.

The flag is read from the environment of the process that decides. Both deciders (the chat's
`assistant-project-requests.ts` and the session leg's `answer-provider.ts`) call `assistantMayAnswer`; a process
without the flag decides by text as before. A mismatch is fail-closed toward the operator: whichever side refuses
sends the request to the card.

With the flag off nothing changes: `shellAnswerable` still decides, and `shell-answerable.ts` is not removed.

### Why a flag, and why off

The owner allowed the assistant to answer routine project commands (2026-12-18: tests, builds, `git status`). With the
flag on it answers none of them itself: every project shell command and edit goes to the operator's card. That is the
spec's intent ("not by matching shell text"), but it is a visible change in how often the owner is asked, and release
0.7.0 is being cut. The flag lets the owner read the inventory first and turn it on when ready.

## Consequences

- The owner can read, in one command, what the assistant does unasked, what needs their card and what it never does.
- A new `keryx_query` verb, operator tool or card cannot be added without a capability: the type or a test refuses it.
- With the flag on, the shell matcher is out of the approval path; its bypass surface stops mattering there. It still
  decides with the flag off, and `agent.ts` still uses `shellReadOnly` for the chat's own read-only lookups (out of this
  slice).
- With the flag on, project work that used to flow without the owner (running the tests) waits on the owner's card.

## Open questions for the owner

1. **Typed project actions.** Should "run the project's tests" (and build, lint) become typed actions with a declared
   capability (for example a `project_run_check` operator tool bound to the project's own configured test command), so
   the assistant can answer them again under the flag? Until then they are `change-with-card`.
2. **`review-confirm`.** Declared `change-with-card` (a review confirmation decides something about the review), so
   under the flag the assistant no longer answers it; with the flag off it does, as before. Is that the intent, or
   should a bounded review confirmation be `read` like any bounded question?
3. **The chat's general tools.** `shell_exec`, the file tools and `spawn_subagent` in the chat's own roster are gated
   by its permission mode, as in every session, and are not in this inventory (ADR-0003 audits what its shell ran).
   Should they get capabilities too, which would mean an inventory of the shell roster, not only of the assistant's
   operator tools?
4. **Turning it on.** When the flag is on by default, `shellAnswerable` and its tests can go (a later slice), and
   `shellReadOnly` stays only where `agent.ts` uses it.

## Not in this slice

- AV-4.4 (marking project text as untrusted and the injection scenario): its own slice, with the security lens review
  the spec asks for. The marking is in `src/acp/assistant-outside-text.ts`, which marks every tool of the chat not
  listed there as its own. A message the owner forwards in Telegram is marked too, by a tag put on in
  `src/assistant/forwarded-message.ts` (owner decision, 2026-12-22). The scenario is `test/scenarios/assistant/injection.scenario.test.ts`. Its model is
  scripted, so a run with a real model is still open.
- Removing `shell-answerable.ts`.
