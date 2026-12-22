# Assistant v2 P4: capability inventory and approval by capability (AV-4.1, AV-4.2)

Status: formalized
Source: assistant v2 PRD P4 (AV-4.1, AV-4.2), specification §P4 (branch `docs/assistant-v2`), owner "Делай" 2026-12-20

## Problem

What the assistant may do is decided by matching text. A project session's shell command is allowed by the assistant
when `shell-answerable.ts` (597 lines of allowlists of programs, verbs and options) reads it as ordinary project work;
`keryx_query` runs a keryx command when `keryx-allowlist.ts` matches its argv. Nothing declares what an action IS
(a read, a change, something the assistant must never do), so there is no list the owner can review, and every new
shell form is a new hole or a new refusal in the matcher.

## Expected Outcome

- Every operator tool of the assistant chat (`assistant-tools.ts`, and `keryx_query`) and every keryx verb
  `keryx_query` may run has a declared capability: `read`, `change-with-card` or `never`. The verbs `keryx_query`
  deliberately leaves out are listed as `never` with the reason. A test fails when a tool or verb has none.
- Every class of project-session request has a capability.
- `keryx assistant capabilities [--json]` prints the inventory.
- Behind `KERYX_ASSISTANT_CAPABILITIES=1` (off by default), whether the assistant may answer a project session's
  request itself is decided by the capability of the action, not by `shellAnswerable`: `read` it may answer (the
  existing path, rights and cut checks still apply), `change-with-card` goes to the operator's card, `never` stays the
  operator's. The never-auto floor (`ASSISTANT_NEVER_ANSWERS`, floor classes, the rights file, hidden characters) is
  unchanged. With the flag off nothing changes.
- A new ADR next to ADR-0003 records the shape and the decisions.

## Outcome criteria

- not measured — the owner reviews the inventory (`keryx assistant capabilities`) and decides when to turn the flag on.

## Out of Scope

- AV-4.4 (untrusted marking of project text, the injection scenario): its own slice.
- Typed tools for project work the flag sends to the card (e.g. "run the project's tests"): a later slice, after the
  owner reviews the inventory.
- The chat's own `shell_exec` and the read-only shell lookup of a request turn (`agent.ts` `shellReadOnly`).
- Removing `shell-answerable.ts`: it stays the rule while the flag is off.
- `package.json` versions and the CHANGELOG "Live check" block (release 0.7.0 is being cut).
