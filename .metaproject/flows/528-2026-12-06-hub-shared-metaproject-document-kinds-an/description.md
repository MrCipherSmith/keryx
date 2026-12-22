# Hub shared metaproject document kinds and import secret scan (hub-session-sync P7)

Status: formalized
Source: phase P7 of `docs/requirements/hub-session-sync/` (R10, specification section 8, AC-16..AC-18)

## Problem

`keryx hub import` uploads only `openspec/specs`, `openspec/changes` and `.metaproject/wiki`
Markdown, as document kinds `wiki` and `spec`. Project memory, rules, skills and decision
records stay in each checkout, so a team cannot share them through the Hub. Import also
uploads whatever the files contain: nothing checks a document for a credential first.

## Expected Outcome

- The Hub document kind set is `wiki | spec | memory | rule | skill | decision`, with the
  checkout root of every kind fixed from the module manifests and recorded in the package
  specification.
- `keryx hub import` uploads the new kinds under every existing guarantee, withholds any
  document with a secret finding and reports it by path, and keeps importing the rest.
- `keryx hub sync` and its watch mode deliver the new kinds into the same cache through the
  same merge; the Hub MCP tools, the index pointer and the Hub web context view name them.
- A Hub that holds only `wiki`/`spec` documents keeps working unchanged.

## Outcome criteria

- not measured — no telemetry is collected in this product; the owner trial of the whole
  program is recorded in the requirements package.

## Out of Scope

Hub authentication, personal tokens, synced-session storage and routes (P1); `src/session`,
`src/commands/shell.ts`, `src/tui`, `src/acp` (P2a); installing synced rules or skills into
a checkout; machine-local or generated metaproject data.
