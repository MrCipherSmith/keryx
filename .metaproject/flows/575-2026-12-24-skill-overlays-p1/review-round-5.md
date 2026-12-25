**Changes requested — 19 Major (15 distinct defects), 41 Minor.** 53 of the 59 prior findings are closed; 6 info notes stay open.
Reviewed `d2f17c315` against `e869a2b9c` (the round 4 fixes) · round 5, the last one the flow allows · CI not run (nothing pushed).
Evidence level: ran — 230 impacted test files (4912 pass, 1 fail that is also red on main), two probe scripts on this and the previous head, one of them also on a case-sensitive disk, and the verifier's own runs. Did not run: a live keryx shell or MCP session, a real https or ssh host, GitHub, Linux, Windows.

### Major
**review-logic-w1:F-001. A moved skill is deleted when another module holds a local namesake.** `src/gdskills/overlay.ts`. `aa/house` moved to another layout, the project's own `bb/house` hides that: the update removes `aa/house`, exit 0. The previous head stopped with exit 2. Run: r5-a, lost. New in this round (24a3f01d6).
Fix: Let only a namesake that takes the lost package's place excuse it: build the set from units.packages with no `recorded` whose plan.decision.action is `install` or `adopt`, not from source.packages. Restrict `newRules` the same way. Add a test for a local namesake and one for a refused namesake, beside "an installed namesake in another module does not hide a skill that moved".

**review-degradation-w4:F-001. A rule at a name keryx moved is reported missing by two readers.** `src/gdskills/overlay-source.ts`. `resolve-context` says `core/git-rules.mdc` does not exist and leaves it out; `requires_rules` of a report overlay has the same gap. Run: r5-a, moved. New in this round (24a3f01d6). Also reported as: review-regression-w4:F-001.
Fix: Resolve these two lookups through the move as the reviewers' lookup does: in citationOptions add `${PROJECT_RULES_DIR}/${movedRuleReference(cite) ?? movedRuleReference(`core/${cite}`)}` when it is defined, and in readProjectReviewOverlay try canonicalRuleReference(rule) first, then rule as written. Add a test for each that installs an overlay with rules/core/git-rules.mdc and cites the old name.

**review-architecture-w4:F-001. An unrecorded project copy at the old rule name is not seen.** `src/gdskills/overlay-source.ts`. A second copy is installed beside the project's own, reported only as `installed`. The previous head said `adopted` or `local`. Run: r5-b, unrecorded. New in this round (24a3f01d6).
Fix: Let the ownership step cover unrecorded units too: when a source rule's ref was mapped from a core/ name (or preMoveRuleReferences(unit.ref) is non-empty) and there is no record, read the old place as well. An identical copy there is adopted and ends as the one copy at the new path; a different one gives a `local` row and nothing is written beside it (--force replaces it). Better, apply the same mapping in `skills import --rules` so the two rule writers agree on where a rule lives.

**review-logic-w12:F-001. The completion gate loses the review after some `cd` forms.** `src/commands/review-plan.ts`. `review plan` prints a relative path; after `cd ~/x`, `cd "$HOME/x"` or `cd "$(git rev-parse --show-toplevel)"` the review is not bound and an unfinished review does not hold the stop. Run: r5-b. New in this round (d2f17c315). Also reported as: review-regression-w1:F-001.
Fix: Print the absolute path whenever the escape leaves it unchanged, and the relative one only otherwise. For the `plan:` line: `terminalSafe(plan.package).escaped ? pathFrom(cwd, plan.package) : plan.package`. That restores the base output for ordinary projects and keeps the U+FE0F fix. Alternatively, in SessionReviewTracker.scan, when the `cd` target holds `~`, `$` or a backtick, or the resolved package does not exist, resolve the printed relative path against the session cwd as well. Add a completion-gate case with `cd ~/<project> && keryx review plan` and one with `cd "$(git rev-parse --show-toplevel)"`, fed with the real renderPlanSummary output.

**review-security-code-w10:F-001. The readline `/reviews` prints package text raw.** `src/tui/reviews-inspector-text.ts`. A label or head commit of a committed review package can send an ESC sequence to the terminal. Run: r5-b. Older than the branch; the file is unchanged by it.
Fix: In formatReviewRowLines return the array through `.map((line) => terminalSafe(line).text)` (import terminalSafe from ../lib/terminal-safe), which covers the readline text and the first tab of the modal. In src/commands/terminal-output-guard.test.ts add renderReviewsText(await computeBotMetrics(project), rows) to the review panel test, with a manifest whose ref is a pull URL holding ESC in the owner and whose head starts with ESC; the present fixture ref `acme/app#7<BREAK>` is not parsed as a pull request, so computeBotMetrics drops it.

**review-logic-w3:F-001. Printed absolute paths are escaped.** `src/commands/learn.ts`. `learn graduate apply` and `review verify-run` name a file that does not exist when a directory name holds U+FE0F or a joiner. The verifier would rate it minor. On the branch: learn since e869a2b9c, verify-run since d2f17c315. Also reported as: review-degradation-w2:F-001, review-logic-w12:F-002.
Fix: Print these paths with the existing helper: `pathFrom(deps.cwd ?? process.cwd(), result.path)` in learn.ts, and `pathFrom(process.cwd(), ...)` (or the local `cwd`) at the other four sites. Extend the marked-directory case of review-plan.e2e.test.ts, or add one for learn, that takes the path from the line and asserts that it exists.

**review-degradation-w5:F-001. The confirm command holds a relative path.** `src/review/estimate.ts`. The operator runs it in another terminal, so it may name nothing there. The verifier would rate it minor. Run: r5-b. New in this round (d2f17c315).
Fix: In confirmPlanCommand keep the absolute path when the terminal escape leaves it unchanged, and fall back to the relative one only otherwise: `const shown = terminalSafe(packageDir).escaped ? pathFrom(process.cwd(), packageDir) : path.resolve(packageDir);` then `--package ${shellWord(shown)}`. Add a test that resolves the printed path from a directory other than process.cwd(). The commands the same reader runs next (review next, plan, slice, consolidate) can stay relative.

**review-logic-w16:F-001. `review next` from inside the package prints `.` as the package.** `src/review/review-next.ts`. `review_wave` with that value is refused. The verifier would rate it minor. Run: r5-b. New in this round (d2f17c315).
Fix: Do not use the copy-to-shell form for the tool argument. Print the package of `review_wave` relative to the project root (projectRootOfPackage(result.package)), as dispatch-wave.ts does with its own `rel`; this also corrects the older case of other subdirectories. Smallest change that restores the base: `package: path.relative(relativeTo, entry.reviewWave.package) || entry.reviewWave.package`. Add a case to review-next.test.ts that renders with relativeTo equal to the package.

**review-logic-w2:F-001. The documentation promises that a user's file in a bundled skill is kept.** `docs/docs/cli-reference.md`. `SKILL.codex.md` and the other runtime names are removed with a notice and no backup. The verifier would rate it minor. Run: r5-a, runtime. The sentence is new on the branch (40f6b18ae), the removal is older.
Fix: Either save the file before the unlink, through the same preserveBeforeReplace backup (keeping the file when the backup fails), or state the exception: "Files you added to a bundled skill's directory are left alone, except a `SKILL.<runtime>.md` keryx does not ship (`claude`, `codex`, `cursor`, `zed`, `opencode`): it is taken for an old build and removed without a backup." The deletion itself is older than this branch; the promise is new, so correcting the text is the smallest fix.

**review-logic-w2:F-002. Deprecating the last skill stops every update.** `docs/docs/cli-reference.md`. The page says a deprecated skill is dropped; when no other skill or rule is left the update exits 2 and keeps it. The verifier would rate it minor. The owner decides. Run: r5-a, deprecated. New on the branch.
Fix: In refuseEmpty (src/gdskills/overlay.ts) let a run of the recorded layout go on when every unit it would remove is one the source marks deprecated, using the isDeprecated check lostUnits already has. Add a test beside 'a skill marked deprecated is dropped, a copy of it in another layout or not' with a source whose only skill is deprecated. If the stop is wanted, say so here and in the Troubleshooting row: a layout with nothing but deprecated skills counts as empty, so remove those skills by hand.

**review-logic-w7:F-001. Some source directories do not survive the record.** `src/gdskills/overlay-source.ts`. `./-overlay` and `./team@acme:skills` install, and the next plain update fails. The verifier would rate it minor. Run: r5-a, dash. New on the branch.
Fix: In overlaySourceId, keep the leading ./ when the portable form is not read back as a directory: compute `const id = portableOriginRef(...)` and return `./${id}` when the directory is inside the project and id starts with `-` or `~`, contains `::` after a scheme-like prefix, or matches the user@host: form (a project directory named `~` is recorded as `~/…` and would be expanded to the home directory by resolveOriginPath). Every other record keeps its spelling. Add a test that installs from `./-overlay` and `./team@acme:skills` and then runs update without options.

**review-logic-w6:F-001. `rules/Core/` is not found on a case-sensitive disk.** `src/gdskills/overlay-source.ts`. The rule is installed at `Core/house.mdc` and cited as `core/house.mdc`. The verifier would rate it minor. Run: r5-case-sensitive. New on the branch.
Fix: In scanRules use `ref: canonicalRuleReference(ref)`, and do the same for the `rules` entries that otherLayout adds from `withheld`. Let withheldRule compare canonical spellings too, so that a withheld `Core/` directory still protects a rule recorded under `core/`. Add a test with rules/Core/house.mdc that expects the installed path rules/project/core/house.mdc and an empty unresolvedRuleReferences for a skill citing `Core/house.mdc`; asserting the recorded path makes it fail on macOS as well.

**review-security-code-w8:F-001. A credential with a slash passes the address check.** `src/gdskills/overlay-source.ts`. `https://AbC/dEf@host/x.git` is printed in full in the fetch error, against AC8. The verifier would rate it minor, because such an address cannot be fetched at all. Run: r5-b, slashurl. New on the branch.
Fix: In checkedUrl, for https and ssh, refuse any `@` after the authority with CREDENTIAL_REFUSAL, and say that a literal `@` in a repository path is written `%40`. Leave file:// as it is. Add `https://s3cret-value/x@example.invalid/acme.git`, `https://x/s3cret-value@example.invalid/acme.git` and the ssh:// form of both to the `refuses %s without printing the credential` table in overlay-source.test.ts.

**review-security-code-w12:F-001. A line break in `target.ref` forges a warning line.** `src/commands/review.ts`. `review publish` of a foreign package prints it as a line of its own. The verifier would rate it minor. New in this round against the previous head; the merge base was worse.
Fix: Keep printErrorText for the tool output and escape the foreign value where the message is built, as the comment on printText asks: in src/review/session-attempt.ts:117 use `(${terminalSafe(manifest.target.ref).text})`, and in src/review/pr-progress-comment.ts:996 `not a pull request ref: ${terminalSafe(ref).text}`. For the cannot-scan line use `printError(error, { before: ["cannot-scan: "] })`, which keeps a file error on one line. Add a publish case to terminal-output-guard.test.ts that passes a `registerSession` seam throwing the real refusal (call registerSessionPackage on the hostile manifest); the present case passes seams without registerSession, so this warning is never printed there.

**review-security-code-w13:F-001. A line break in a registered rule path forges lines.** `src/gdskills/update-rules.ts`. `skills update --rules` prints them in its refusal. The verifier would rate it minor. Run: r5-b, rulesbreak. Older than the branch.
Fix: Escape the message where the error is made one line for all callers: in terminal-print.ts printError use `const oneLine = error instanceof ContainedWriteError || (error instanceof Error && "syscall" in error);`, since a containment refusal never has lines of its own. Or wrap assertProjectWritesContained in update-rules.ts, import-rules.ts and remove-rules.ts as refuseUncontainedWrites does, with `terminalSafe(error.message).text`. Add to terminal-output-guard.test.ts a case that registers a copy-mode rule whose path is `../r${BREAK}.mdc` and runs `skills update --rules`.

### Minor
<details open><summary><b>Minor (41)</b></summary>

- **review-architecture-w4:F-002.** `src/gdskills/update-rules.ts` — `movedRulePath` is a pure mapping from a project rule path to its moved path, but it lives in the overlay planner.
- **review-architecture-w5:F-001.** `src/commands/terminal-output-source-guard.test.ts` — The guard that enforces 'text goes to the terminal only through src/lib/terminal-print.ts' for `keryx skills`, `keryx learn` and `keryx review` scans src/commands/(skills|learn|review)*, src/gdskills and src/learning, but not src/review.
- **review-clean-code-w4:F-001.** `src/gdskills/overlay-decide.ts` — Stale comment: an edited file now goes in a second case, when `force` is set and the unit has moved away from it (`state.left`).
- **review-clean-code-w5:F-001.** `src/lib/terminal-print.ts` — The comment added by d2f17c315 is not true.
- **review-degradation-w1:F-001.** `src/commands/review.ts` — The fix prints the paths of review plan, slice, consolidate and next relative to the working directory, so that a parent directory's name never reaches the terminal escape.
- **review-degradation-w3:F-001.** `CHANGELOG.md` — The entry lists eleven `keryx review` commands as converted and says the others are not.
- **review-degradation-w4:F-002.** `src/gdskills/update-rules.ts` — The skip now covers the new place of every moved rule the record has under core/, without asking whose rule is there.
- **review-degradation-w5:F-002.** `src/lib/terminal-print.ts` — The new header says this is the only module that joins escaping and printing and that the source guard 'reads the sources and refuses another'.
- **review-logic-w11:F-001.** `docs/docs/cli-reference.md` — The new sentence, and the new CHANGELOG entry, say that the paths `review next` prints are relative to the directory it runs in.
- **review-logic-w14:F-001.** `src/commands/terminal-output-source-guard.test.ts` — guardedFiles() is documented as "The sources that print for `keryx skills`, `keryx learn` and `keryx review`" and the main test says no file of them prints past terminal-print.ts "the exempt ones apart".
- **review-logic-w14:F-002.** `src/commands/terminal-output-source-guard.test.ts` — directPrints returns nothing for several direct prints of a value: `console.table(value)`, `console.dir(value)` and `console.trace(value)` (a method outside PRINTS falls through without a report); `globalThis.console.log(value)` (an identifier that is the name of a property access is skipped); `import { stdout } from "node:process"; stdout.write(value)` (only the form process.stdout is matched); and `const { note } = await import("../lib/ui")` or a late import of lib/prompt (the import() branch tests only for readline).
- **review-logic-w14:F-003.** `src/review/review-next.ts` — At the parent commit `rel` fell back to the absolute path when the relative one was empty (`path.relative(relativeTo, file) || file`).
- **review-logic-w15:F-001.** `src/gdskills/update-rules.ts` — For a rule the overlay record still has at its old core/ path, the new path is added to the overlay's paths without asking whose file is there.
- **review-logic-w5:F-001.** `src/commands/skills.ts` — `printText` keeps line breaks and its comment says a value that may hold one goes through `terminalSafe` or `terminalSafeLines` first.
- **review-logic-w9:F-001.** `src/review/stack.ts` — The change makes the final return of renderStackScopingMarkdown go through terminalSafeLines, but the early return for an empty decision list still joins the raw lines.
- **review-security-code-w2:F-001.** `docs/docs/cli-reference.md` — The paragraph presents `--allow-flagged` as approval of the refused file the user has read.
- **review-security-code-w3:F-001.** `src/commands/review-jev-rules.ts` — renderJevRulesMarkdown joins its lines with \n and does not escape the values first, so printText keeps a line break that came with a value.
- **review-security-code-w4:F-001.** `src/review/blast-radius.ts` — Two commands that `keryx review` prints for copying still carry a value somebody else chose without quoting it.
- **review-security-code-w4:F-002.** `src/commands/review.ts` — `review comments collect` and `review report-parity` print a report through printText, which keeps every line break, although the renderer puts foreign values into its lines unescaped.
- **review-security-code-w5:F-001.** `src/commands/skills.ts` — `keryx skills verify --bundled` prints its report with `printText`, which keeps every line break.
- **review-security-code-w9:F-001.** `src/lib/url-credentials.ts` — The pattern has no left boundary, so on a long run without whitespace, slash or @ it starts again at every character and scans to the end of the run each time: quadratic time.
- **review-style-w1:F-001.** `src/gdskills/overlay.ts` — Two names in the new move check do not say what they hold.
- **review-style-w1:F-002.** `src/gdskills/project-skills.ts` — `verifiedRun` reads as a run that has been verified.
- **review-style-w2:F-001.** `docs/docs/cli-reference.md` — The moved-rule case was appended to the `--force` sentence between the file/directory swap and the sentence that refers back to it.
- **review-style-w5:F-001.** `src/gdskills/overlay-apply.ts` — In `registerPackage`, `registered` means "the registry entry matches the package's version and task types".
- **review-style-w5:F-002.** `src/gdskills/overlay-apply.ts` — The `current` condition in `registerRule` now has four ungrouped clauses.
- **review-style-w5:F-003.** `src/gdskills/overlay.ts` — `removes` here is true for `remove` only.
- **review-style-w5:F-004.** `src/gdskills/overlay-decide.ts` — `left` means "recorded files at a path the unit has moved away from".
- **review-style-w5:F-005.** `src/gdskills/overlay.ts` — `changedModule` reads as a flag or as one module, but it is a set of the names of source packages that are not installed under their `module/name` key.
- **review-style-w5:F-006.** `src/gdskills/overlay.ts` — `Reorganised` is the input of both stop checks, `refuseEmpty` included, and is built for every run as `decided`.
- **review-style-w6:F-001.** `src/gdskills/overlay-moved-rules.test.ts` — Two helper names in the new tests do not say what they hold.
- **review-style-w7:F-001.** `src/gdskills/overlay-apply.ts` — `registerRule` decides whether the registry entry is current with a four-clause condition without grouping.
- **review-style-w7:F-002.** `src/gdskills/overlay-apply.ts` — Several names added by round 4 say something other than the value they hold.
- **review-testing-practices-w1:F-002.** `src/gdskills/overlay.ts` — Both clauses of the new keepsEdited gate in refuseEmpty are unpinned.
- **review-testing-practices-w1:F-003.** `src/gdskills/project-skills.ts` — Four more changed lines can be removed or replaced with the chosen suites green.
- **review-testing-practices-w2:F-001.** `src/commands/review-plan.ts` — Four printed-path and printed-command gates of the round 4 fixes are unpinned: the `written:` line of review plan and its desktop `Read <path>` line can print the absolute path, the `--package` of the command review consolidate prints next can lose its shell quoting, and review learn can print `<owner/repo>` for every repository.
- **review-testing-practices-w3:F-001.** `src/review/chunks.ts` — Several gates added to the commands and paths that are printed for copying are unpinned: the quoting of the package in the `chunk plan` line (chunks.ts) and in `confirmPlanCommand` (estimate.ts), the relative path in the `is missing` error of `reviewNext` (review-next.ts), the `|| "."` of `pathFrom` (shell-quote.ts) and the unquoted `<slices/manifest.json>` placeholder (ledger.ts).
- **review-testing-practices-w3:F-002.** `src/lib/terminal-print.ts` — Three of the new helpers of the one escaping module have no case: the escapes of `printBanner` and `printNote` can be removed, and `printPatch` can be made to escape (its contract is byte for byte), with the suites run here green.
- **review-testing-practices-w3:F-003.** `src/lib/capture-console.ts` — The reset of the exit code before the captured step is unpinned: capture-console.test.ts sets `process.exitCode = 0` itself before the call, so the fixture cannot tell a run with the reset from one without it.
- **review-testing-practices-w4:F-001.** `src/review/estimate.ts` — d2f17c315 made printed paths relative and shell-quoted, but at 8 sites nothing pins it.
- **review-testing-practices-w4:F-002.** `src/commands/terminal-output-source-guard.test.ts` — Four rules of the new source guard have no sample in its refusal table: an import of src/lib/prompt, a namespace import of src/lib/ui (`import * as ui`), a use of process.stdout or process.stderr other than `write` and the stream facts (for example `process.stdout.on` or `.end`), and `console.debug`.

</details>

### Questions
1. review-architecture-w1:F-001, `src/lib/terminal-print.ts` — The new module header claims more than the code and the guard hold.
2. review-architecture-w6:F-001, `src/gdskills/update-rules.ts` — `skills update --rules` now imports a pure path helper from the overlay planner.
3. review-architecture-w6:F-002, `src/review/estimate.ts` — Functions in src/review now shape their message from the ambient process.cwd() (confirmPlanCommand, and the missing-manifest error of reviewNext), while the renderers beside them (renderNext, renderPlanSummary) take the directory as a parameter.
4. review-clean-code-w2:F-001, `src/commands/learn-probe.ts` — The failure line of runLearnProbe is now written two ways: one for an injected stderr and one for the default, which goes through printError and its one-line rule for file operations.
5. review-clean-code-w2:F-002, `src/commands/learn.ts` — The `?? ""` fallback cannot be reached: parseEnumFlag returns earlier when value is undefined.
6. review-clean-code-w2:F-003, `src/commands/review-slice.ts` — One message now computes the same relative path two ways: `path.relative(process.cwd(), active.dir) || active.dir` in its first half and `pathFrom(process.cwd(), active.dir)` in the command it suggests.
7. review-clean-code-w5:F-002, `src/lib/capture-console.ts` — The exit code is not restored when the caller had none: the function sets it to 0 and then writes back undefined, which Bun ignores, as capture-console.test.ts says itself.
8. review-logic-w10:F-001, `src/tui/reviews-inspector-text.ts` — The branch made every text of review-panel.ts escape control characters, but the /reviews text puts the review rows of formatReviewRowLines in front of that block, and these print the same pull label (and the first 7 characters of head) from manifest.json unescaped.
9. review-logic-w16:F-002, `src/lib/capture-console.ts` — The new module says it restores the exit code, but an original of undefined is not restored under Bun, which ignores that assignment.
10. review-security-code-w11:F-001, `src/commands/flow.ts` — Carried from round 4, now narrower: `keryx flow init`, `list` and `status` still print flow titles, close reasons and gate details raw.
11. review-security-code-w3:F-002, `src/commands/bundle.ts` — Pre-existing and in a file this branch does not change: `keryx bundle inspect` and `verify` print refusals raw.
12. review-security-code-w6:F-001, `src/gdskills/export.ts` — `module` and `name` of a registry entry in the committed .metaproject/metaproject.json are joined into the export directory without a slug or containment check, so `../` segments in `module` move the export out of `.metaproject/runtime/skills/` and out of the project.
13. review-style-w1:F-003, `src/gdskills/overlay-source.ts` — `overlay-source.ts` is a new file of this branch and is 631 lines long, over the 500-line threshold.
14. review-style-w3:F-001, `src/commands/learn.ts` — The `?? ""` fallback cannot be taken: the function returns at `if (value === undefined) return undefined;` just above, so `value` is a `string` here.
15. review-style-w3:F-002, `src/commands/review-slice.ts` — One message builds the same relative path in two ways: the old inline `path.relative(...) || active.dir` for the name, and `pathFrom` for the command to copy.
16. review-style-w7:F-003, `src/gdskills/overlay-source.ts` — The file is new on this branch and has 631 lines, over the 500-line readability threshold.
17. review-style-w7:F-004, `src/commands/learn.ts` — `value ?? ""` cannot take the fallback: `parseEnumFlag` returns earlier when `value === undefined`.
18. review-testing-practices-w2:F-002, `src/commands/terminal-output-source-guard.test.ts` — The source guard judges only these five console methods and `process.stdout`/`process.stderr`.
19. orchestrator:F-001, `src/gdskills/overlay-plan.ts` — With `--from .

## Regressions the fixes introduced

Compared by the verifier on both heads. From 24a3f01d6: a moved skill deleted, a moved rule reported missing, an unrecorded copy not seen. From d2f17c315: the completion gate after some `cd` forms, the relative confirm command, `.` as the package, the escaped `verify-run` path, the forged publish warning.

## Prior findings

| Finding | Severity | Disposition |
|---|---|---|
| review-architecture-w7:F-001 | info | open |
| review-logic-w3:F-001 | info | open |
| review-security-code-w12:F-002 | info | open |
| review-security-code-w13:F-002 | info | open |
| review-security-code-w3:F-001 | info | open |
| review-security-code-w9:F-002 | info | partial |
| review-architecture-w3:F-001 | info | closed |
| review-architecture-w4:F-001 | minor | closed |
| review-architecture-w4:F-002 | info | closed |
| review-clean-code-w1:F-001 | minor | closed |
| review-clean-code-w2:F-002 | major | closed |
| review-clean-code-w3:F-001 | minor | closed |
| review-clean-code-w3:F-002 | minor | closed |
| review-clean-code-w4:F-001 | minor | closed |
| review-clean-code-w5:F-001 | info | closed |
| review-clean-code-w6:F-001 | minor | closed |
| review-degradation-w2:F-001 | minor | closed |
| review-degradation-w3:F-001 | major | closed |
| review-degradation-w3:F-002 | minor | closed |
| review-degradation-w4:F-001 | major | closed |
| review-degradation-w4:F-002 | minor | closed |
| review-degradation-w4:F-003 | minor | closed |
| review-degradation-w5:F-001 | major | closed |
| review-degradation-w6:F-001 | major | closed |
| review-degradation-w6:F-002 | major | closed |
| review-degradation-w7:F-001 | major | closed |
| review-degradation-w8:F-001 | major | closed |
| review-degradation-w8:F-002 | info | closed |
| review-logic-w10:F-001 | minor | closed |
| review-logic-w10:F-002 | info | closed |
| review-logic-w11:F-001 | major | closed |
| review-logic-w12:F-001 | major | closed |
| review-logic-w14:F-001 | minor | closed |
| review-logic-w1:F-001 | major | closed |
| review-logic-w2:F-001 | minor | closed |
| review-logic-w4:F-001 | major | closed |
| review-logic-w4:F-002 | major | closed |
| review-logic-w5:F-001 | major | closed |
| review-logic-w6:F-001 | minor | closed |
| review-logic-w8:F-001 | major | closed |
| review-security-code-w10:F-001 | major | closed |
| review-security-code-w10:F-002 | minor | closed |
| review-security-code-w11:F-001 | major | closed |
| review-security-code-w12:F-001 | major | closed |
| review-security-code-w13:F-001 | minor | closed |
| review-security-code-w1:F-001 | major | closed |
| review-security-code-w8:F-001 | major | closed |
| review-security-code-w8:F-002 | minor | closed |
| review-security-code-w9:F-001 | minor | closed |
| review-style-w1:F-001 | minor | closed |
| review-style-w1:F-002 | minor | closed |
| review-style-w6:F-001 | minor | closed |
| review-style-w6:F-002 | minor | closed |
| review-style-w6:F-003 | info | closed |
| review-testing-practices-w1:F-001 | minor | closed |
| review-testing-practices-w2:F-005 | minor | closed |
| review-testing-practices-w3:F-001 | minor | closed |
| review-testing-practices-w3:F-002 | minor | closed |
| review-testing-practices-w3:F-003 | minor | closed |

The open ones are info notes that were deliberately not handed to a fix task.

<details><summary><b>Verified clean</b></summary>

- Impacted tests — 230 files, 4912 pass. The one failure, the read-only `rules/core` case of install.test.ts, is red on clean main too.
- Files the blast radius left out — 16 source files traced by imports and used exports, nothing found; read, not run. The other 6 are stored output of earlier reviews; classified by path, not read.

</details>

