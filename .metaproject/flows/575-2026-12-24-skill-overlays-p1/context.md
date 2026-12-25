# Context

Collected deterministically by `keryx flow init` at 2026-12-24T14:43:13.307Z.
The flow-init skill enriches this with formalization, brainstorm results, and
interview answers.

## Related Memory

1. [1.566] gdctx-flag-allowlist-no-bundle-expansion (known-mistake/accepted) - known-mistakes/gdctx-flag-allowlist-no-bundle-expansion.md
   A per-flag string allowlist that doesn't expand POSIX-bundled short flags rejects the idiomatic form of a tool's own CLI habits (`-il` vs `-i -l`); expand-then-check, not check-then-reject, for any allowlisted boolean-flag set.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:ctx, ripgrep, flag-parsing, entity:buildRgCommand, RG_SAFE_FLAGS, RG_SAFE_VALUE_FLAGS
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-3) author=unknown confirmedBy=Reproduced this session via `keryx ctx rg -il "todo" src`
2. [1.566] gdctx-redaction-ignores-trust-tag (known-mistake/accepted) - known-mistakes/gdctx-redaction-ignores-trust-tag.md
   A `SecuritySource` tag (`trusted-project`) can be threaded all the way to a redaction call and still have zero effect on the policy outcome if the resolver only branches on `category`. Verify a trust axis actually changes a decision before shipping the tag, not just that the tag is present in the type.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:security, redaction, policy-resolution, entity:resolveDecision, buildFinding, SecuritySource, policyFor, image-url policy
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-2) author=unknown confirmedBy=Reproduced this session via `keryx ctx read README.md --mode full`
3. [1.492] The keryx on PATH is a stale build; the review pipeline does not exercise the code under review (constraint/accepted) - constraints/stale-installed-keryx-binary.md
   `~/.local/bin/keryx` is an installed build, and its version lags the working tree. It is NOT the working tree. Every `keryx …` invocation — including `keryx review ingest`, which is how a managed review package is recorded — runs that build, so the review pipeline routinely does not exercise the code being reviewed.
   claimType: constraint | confidence: high | version: 0.1.0
   scope: module:review, memory, entity:managed-review-package
   provenance: source=fix-round review of PR #220 (flow 133) link=https://github.com/MrCipherSmith/keryx/pull/220 author=unknown confirmedBy=unknown
4. [1.481] Findings reach a review round through the report's keryx:findings block, and a round without one silently records none (known-mistake/accepted) - known-mistakes/review-ingest-discards-verdicts.md
   `keryx review ingest --report <md>` reads structured findings from a fenced ` ```json keryx:findings ` block inside the report. A report without that block ingests as `findings: in=0`, and every `--verifications` claim naming one of its findings is then discarded as unresolvable — because the finding it names is not in the round.
   claimType: known-mistake | confidence: high | version: 0.3.0
   scope: module:review, flow, entity:parseEmbeddedFindings, ManagedReviewInput.findings, flow-complete gate
   provenance: source=manual link=https://github.com/MrCipherSmith/keryx/pull/499 author=MrCipherSmith confirmedBy=flow 243 closed through the gate on round r06 with 3 findings, 3 refuted verdicts, 0 discarded
   caveat: Version 0.2.0 of this entry asserted the opposite — that `review ingest`
5. [1.478] OpenTUI: alignSelf on a transcript box collapses its intrinsic height (lesson/accepted) - lessons/tui-alignself-height-collapse.md
   In a `@opentui/core` ScrollBox column, a child `BoxRenderable` carrying `alignSelf: "flex-start"` stops measuring its intrinsic HEIGHT: it collapses to the viewport height, squeezes its children, and makes the ScrollBox under-report `scrollHeight`. Hug content with `maxWidth` instead.
   claimType: lesson | confidence: high | version: 1.0.0
   scope: module:tui, entity:transcript-blocks, shell-chrome
   provenance: source=flow 115 link=.metaproject/flows/115-2026-07-21-tui-dim-collapsible-thought-blocks-fix-a author=unknown confirmedBy=unknown

## Code Graph

- `.metaproject/data/gdgraph/artifacts/summary.md`
- `.metaproject/data/gdgraph/artifacts/module-map.json`

Use `keryx gdgraph affected <file>` for blast radius.

## Enabled Metaproject Modules

- gdgraph
- gdctx
- gdskills
- memory
- tasks
- health
- testing
- gdwiki
- security
- mcp

## Agent Findings

_(flow-init skill appends here)_

## Findings (read on main at 707a57d48)

- Shell tools: `src/harness/tool/metaproject-adapter.ts` `confineToSkills` (~557), `walkSkillCatalog` (~625), `skillsCatalog` (1523), `loadSkill` (1556); port types `metaproject-port.ts:642`; text and descriptions `metaproject-operations.ts:345,1926,1947`; schemas `docs/requirements/keryx-skills-runtime-tools/schemas/`.
- Update: `installGdskills` loop `src/gdskills/install.ts:158`; precedent `preserveEditedStackRules` (597), `knownStackRuleHashes` (572), record written at 517. Backups live in tracked `.metaproject/data/gdskills/`.
- Reviewers: `src/review/reviewers.ts` `ProjectReviewer` (105), `driftFor` (257), renderer (439). A non-https Origin is resolved as a path, so a git origin needs its own case. Import header: `IMPORT_HEADER_LABELS`, `stampImportHeader` in `src/gdskills/import-skills.ts:1566`.
- Import: `gateText`, `gateRowParts`, `portableOriginRef` exported from `import-skills.ts`; rules through `import-rules.ts` and `project-rules.ts`; registry and lock in `project-skills.ts`; removal in `remove-skill.ts` and `remove-rules.ts`.
- Clone precedents: `src/hub/git-delivery.ts`, `src/review/desk-run-executor.ts`.

## Operator decisions

- 2026-12-24: before the Hub exists `keryx review reviewers` shows the state of the copy and leaves `accepted` empty.
- 2026-12-24: no execution metrics for this flow.
- 2026-12-24 (after T5-T7): an edited bundled skill file whose backup fails is NOT replaced; the warning says it was not updated.
- 2026-12-24: `skills import` and `skills create` record the hash of the installed text in the skill header; `copyState` is judged by it, with the old comparison for skills that have none.
- 2026-12-24: `skill_load` refuses a bare name that two project modules share and lists the paths. A bundled skill of that name still wins.
- 2026-12-24: accepted as built: the `project` mark in the shell list, `(no description)`, the separate `copy` line, added files not counting as an edit, the update record under `.metaproject/core/gdskills/`.
- 2026-12-24 (after T8): `overlay install` from the recorded source acts like `update`, removals included; `--force` never deletes an edited file of a package or rule the source dropped; a flat-layout package with no known module stops the whole run. The other behaviour choices listed in result-T8.json are accepted as built.
- Review round 1, 2026-12-24: an edited stack rule under `rules/stacks/` whose backup cannot be saved is left as it is, and `keryx update` warns. This is the same rule as for edited bundled skills (finding review-degradation-w3:F-003, upheld).
- 2026-12-24 (after T11): a source in which nothing could be read and that holds nothing installed stops with `nothing to install`, exit 2, and names the unread entries.
- 2026-12-24 (after T11): `Origin` is read only from the header keryx stamped, or from the text below the frontmatter when there is no header. A skill with a hand-written `Origin:` in its frontmatter alone is no longer updated from it.
- 2026-12-24 (review round 2): the record keeps which layout of the source was installed, and `update` reads only that one and lists the others. When the recorded layout is gone, the run stops and removes nothing. Another layout is taken only by an explicit command.
- 2026-12-25 (after T12): only `overlay update --path` chooses the source layout again; `overlay install` from the recorded source, also with the recorded `--path`, stays on the recorded layout.
- 2026-12-25 (after T12): accepted as built: a clone ignores the user's `core.autocrlf`, so one commit installs the same bytes everywhere; layouts that are not read are listed on a first install too.
- 2026-12-25: review round 3 runs the same seven reviewers plus review-clean-code and review-style.
- 2026-12-25 (after T13): correcting the origin of an unedited SKILL.md resets `Last Verified` to `never`, like any update; a package adopted from an earlier `skills import` gets the overlay's origin on the next `overlay update`, not on the install; a label missing from keryx's header is read only above the first `## ` heading of a stamped skill.
- 2026-12-25 (after T14): a source counts as reorganised, and the run stops and removes nothing, when the recorded layout lost all installed skills (or all rules) and another layout holds some, or when a lost one is in another layout under the same name. Any other single loss counts as dropped. A skill kept in two layouts and dropped only from the recorded one stops the run too; to remove it, delete the other copy or mark it deprecated.
- 2026-12-25 (review round 4): an edited unit that left the recorded layout does not stop the run, also when another layout has one of its name: it is kept and reported as `orphaned`, and the rest is updated. The stop is for runs that would remove something unedited.
- 2026-12-25 (after T16): a source that has one rule under both its old core/ name and the name keryx moved it to gets that rule refused, with both files named; an installed copy stays, the rest is updated, exit 1. The other visible changes listed in result-T16.json follow from earlier decisions.

## Owner decisions after review round 5 (2026-12-25)

- Round 5 is the last review round. Its 15 confirmed major defects are fixed in one narrow task (T18), a test for each; then the probes, the test suite and one independent verifier over those fixes only. The 41 minor findings stay a list in the round 5 report.
- `review-logic-w2:F-002`: when the recorded layout holds nothing but skills marked deprecated and no rule, `overlay update` removes the unedited installed copies. Edited copies stay. A source that is really empty still stops the update.
- `--from` with an `@` in a path name (`https://host/acme/repo@2.git`, `/@my.org/repo.git`) stays refused as carrying a credential, because it cannot be told from a secret with a slash in it. The page says to write `%40`. `/@scope/repo.git` keeps working.

## Merge of main (1.0.1)

- keryx 1.0.1 shipped its own copy-before-replace for edited bundled skills (`src/gdskills/skill-backups.ts`) while this flow built one. The merge keeps this flow's version, because it leaves a file in place when its copy cannot be saved, and removes the other. It reads and writes the record in the form 1.0.1 uses (paths relative to `.metaproject`) and keeps the copies out of git as 1.0.1 does.
- Checked by installing with 1.0.1, then with this tree, then with 1.0.1 again: only the one edited file was named, and its copy was saved.
- The review rounds did not read this merge.
- Raw review packages (replies, slices, evidence) stay on the machine that ran them; `review-round-5.md` holds the last report with the open minor findings.
