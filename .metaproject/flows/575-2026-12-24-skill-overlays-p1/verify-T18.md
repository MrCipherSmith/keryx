# Independent check of task T18

Commit `c6ea2cbfe`, compared by runs with its parent `d2f17c315` and with `e869a2b9c`.

Result: all 19 findings (15 defects) are gone. The commit brings two new major defects and three minor ones. Four of the five are in one function, `unrecordedOlderCopy` (`src/gdskills/overlay-apply.ts:126`), or in what follows from it.

Tests, run in a copy of the commit: the 11 test files with new cases plus `completion-gate.test.ts`, 553 pass, 0 fail. Three of those files (`operator-confirm-other-tools`, `terminal-output-guard`, `review-plan.e2e`) were also run on the code of `d2f17c315`: 9 fail there, all of them cases this commit adds or changes.

## 1. The findings

| Finding | State | Run |
|---|---|---|
| review-architecture-w4:F-001 | gone | own `core/git-rules.mdc`: equal text gives `adopted` and one file, different text gives `local` and one file; also after `skills import --rules`. The case-sensitive variant in N2 is new |
| review-degradation-w2:F-001 | gone | `verify-run` under a U+FE0F directory, from the root and from `src/`: the printed file exists (parent: missing) |
| review-degradation-w4:F-001 | gone | `resolve-context` lists `process/git-rules.mdc` as a contract; `requires_rules: [core/git-rules.mdc]` after `overlay install` gives kind `slots` (parent: warning) |
| review-degradation-w5:F-001 | gone | the confirm command from the root and from `src/` holds the same absolute path. Under a U+FE0F directory it is relative, as the task asks |
| review-logic-w1:F-001 | gone | namesake `local`, and namesake refused by the gate: exit 2, nothing removed (parent: `aa/house` removed) |
| review-logic-w12:F-001 | gone | real `review plan` text: bound with no `cd`, `cd ~/x`, `cd "$HOME/x"`, `cd "$(git rev-parse --show-toplevel)"` |
| review-logic-w12:F-002 | gone | as review-degradation-w2:F-001 |
| review-logic-w16:F-001 | gone | `review next --package .` inside the package: `resolveReviewWave` answers ok (parent: refused). The variant under a U+FE0F directory is N5 |
| review-logic-w2:F-001 | gone | the page now names the exception; a run removes `SKILL.codex.md` and leaves `NOTES.md`, as the page says |
| review-logic-w2:F-002 | gone | only deprecated skills left: unedited removed, edited `orphaned`, exit 0; a source with nothing in it still stops while unedited copies are installed |
| review-logic-w3:F-001 | gone | `estimate --confirm`, `blast-radius`, `release`, `scout --record` under U+FE0F: every printed path exists (parent: none). `learn graduate apply`: by the new test, which fails on the parent |
| review-logic-w6:F-001 | gone | case-sensitive disk: `rules/Core/house.mdc` is installed at `core/house.mdc`, `unresolvedRules` is empty |
| review-logic-w7:F-001 | gone | `-overlay`, `team@acme:skills`, `a@b:c`, `a::b`, `git+-x`, `~`: a plain update reads the same directory |
| review-regression-w1:F-001 | gone | as review-logic-w12:F-001 |
| review-regression-w4:F-001 | gone | as review-degradation-w4:F-001 |
| review-security-code-w10:F-001 | gone | `formatReviewRowLines` escapes; the test that starts from a manifest on disk fails on the parent |
| review-security-code-w12:F-001 | gone | `review publish` on a hostile manifest, with seams: one line with `\x0a` (parent: a line break). `review complete`: the two messages by the new test only, the command was not run |
| review-security-code-w13:F-001 | gone | `skills update --rules`: one line with `\x0a` |
| review-security-code-w8:F-001 | gone | 9 forms with a secret and a late `@` are refused without printing it. Known rest: `https://x/fakesecret/@localhost/a.git` (host without a dot or a port) is still printed, as on the parent |

## 2. New defects

### N1, major: a relative symlink at the old place of a stack rule is moved and then names nothing

- Input: `.metaproject/rules/project/core/nestjs-dto.mdc` is a relative link to a file in the project (`../../../../my/n.mdc`); the source has `rules/core/nestjs-dto.mdc`.
- `c6ea2cbfe`, equal text: `adopted`, exit 0. The link is now at `stacks/nestjs/`, one level deeper, and dangles, so the project has no readable copy. Every later `overlay update` stops with `refuses to write through a broken symlink`, exit 1, for the whole overlay.
- `c6ea2cbfe`, different text with `--force`: exit 2 after the link was moved, then the same stop on every run.
- `d2f17c315`: installs a regular file, the link stays, updates work. `e869a2b9c`: `adopted` in place, updates work.
- Reach: the five rules keryx moved into stack packs (`mobx-store-template`, `nestjs-dto`, `playwright-testing`, `storybook-guidelines`, `code-style-patterns`). For rules moved to `process/` the depth is the same and the link still works (run with `git-rules.mdc`).
- Where: `src/gdskills/overlay-apply.ts:128` (`isThere` accepts any entry), moved at line 287.
- Smallest fix: accept only a regular file at the old place, `(await lstat(...))?.isFile() === true`. A link is then left where it is and a file installed beside it, as at `d2f17c315`.

### N2, major: on a case-sensitive disk an own copy under `Core/` is no longer seen

- Input: the project has an unrecorded `.metaproject/rules/project/Core/house.mdc`, its own or from `skills import --rules` (which keeps the source's spelling); the source has `rules/Core/house.mdc`.
- `c6ea2cbfe`: `installed rule core/house.mdc`, exit 0, and two files. With different texts `resolve-context` gives the worker both, and `--force` does not replace the own one. After an import the registry holds both `core/house.mdc` and `Core/house.mdc`.
- `d2f17c315` and `e869a2b9c`: `adopted` or `local`, one file, and `--force` replaces it.
- This is review-architecture-w4:F-001 again, for a layer directory in other letter case. The case-insensitive disk is not affected.
- `Core/git-rules.mdc` (a moved rule) does the same; there `d2f17c315` already did, `e869a2b9c` did not.
- Where: `overlay-apply.ts:129` looks only at `preMoveRuleReferences(ref)`; `overlay-source.ts:638` drops the source's spelling.
- Smallest fix: keep the ref as the source spells it on `SourceRule` and look at that place too.

### N3, minor: a run that fails between the move and the registry leaves the old entry, and `skills update --rules` writes the old copy again

- Input: `core/git-rules.mdc` imported with `skills import --rules`, then `overlay install` while `metaproject.json` cannot be written (`chmod 555 .metaproject`): `EACCES`, exit 2, the file already moved. Permission restored, `overlay install` again: `adopted`, exit 0.
- `c6ea2cbfe`: the registry keeps `core/git-rules.mdc` for good. `skills update --rules` then writes `rules/project/core/git-rules.mdc` again, and the next `overlay update` changes only the new one: two copies with different texts.
- `d2f17c315`: ends with two copies as well, but it never removed the first. `e869a2b9c`: one copy, one entry.
- Where: `registerRule`, `overlay-apply.ts:440`: the old ref is known only from `renames`, which is empty on the second run.
- Smallest fix: also drop registered `preMoveRuleReferences(ref)` entries whose file is gone.

### N4, minor: a directory at the old place is moved, and the run stops half way

- Input: a directory named `rules/project/core/git-rules.mdc/` with a file in it.
- `c6ea2cbfe`: the directory is renamed to `process/git-rules.mdc/`, exit 2, other rules already written; every later update stops with exit 1. Nothing is deleted.
- `d2f17c315`: installs, the directory stays. `e869a2b9c`: refuses before the first write.
- Where and fix: the same line and the same change as N1.

### N5, minor: `review_wave` from inside a package under a directory the escape changes

- Input: the project lies under a directory with U+FE0F, and `review next --package .` runs inside the package.
- `c6ea2cbfe`: `{"package":"../<id>"}`, which `resolveReviewWave` cannot find from the project root. `d2f17c315`: `.`, refused too. `e869a2b9c`: the absolute path with `\ufe0f`, which JSON reads back correctly, so it resolved.
- Where: `src/review/review-next.ts:349`. Smallest fix: print the package of `review_wave` relative to the project root in that case.

The fixes of N1 to N4 were tried together in a scratch copy, about 10 lines in `overlay-apply.ts` and `overlay-source.ts`: all four inputs then give the wanted result, and the `overlay-*.test.ts` files pass (267, 0 fail). The fix of N5 was not tried.

## 3. Changed on purpose, for the owner to know

- `https://host/a/repo@2.git`, `https://host/@my.org/repo.git` (a scope with a dot) and `https://host/@repo.git` are now refused as carrying a credential; both older trees accepted them. `%40` works. result-T18.json and the page name the first form only; the page says scopes are exempt without the limit on dots.
- A record that holds such an address: a plain `overlay update` says `--from carries a credential`, exit 1, although no `--from` was given. `update --from` with `%40` gets past it. Only records of unreleased builds can hold one.
- Case-sensitive disk, a record of `d2f17c315` with an edited `Core/house.mdc`: the edited copy becomes `orphaned`, the team's is installed at `core/`, and `--force` no longer replaces the edited one. Nothing is lost. Unedited: moved to `core/`, the second update is `unchanged`. On the case-insensitive disk both cases behave as before.
- Under a directory the escape changes, the gate binds after a plain call but not after `cd ~/x`. result-T18.json says so; `e869a2b9c` did not bind there at all.

## 4. Suspects with no defect found

- `--force` over a different own copy at the old place: the text is replaced without a backup, as `e869a2b9c` does at its place and as the help says. Second update after adoption, a registered import (equal, changed, later dropped), CRLF, own copies at both places, a source with both names, `--dry-run`: as expected.
- `refuseEmpty` and `arrives`: deprecated beside a lost skill or a lost rule stops, exit 2; beside an edited or a withheld one it goes on and keeps that one; a first install of only deprecated skills stops; an emptied source with one old deprecated entry stops. A skill moved between modules, unedited and edited: same as the parent.
- Rules in other directories (`House/`, top level) keep their spelling. A `Core/` turned into a link keeps the installed rule.
- Directories with spaces, `~x`, `#x`, `..odd`, outside the project, the project root: the recorded text is unchanged, and an update by this commit of an install by `d2f17c315` counts as the same source. Not so for the names of review-logic-w7:F-001, which `d2f17c315` recorded without `./`.
- `printedPath`: `keryx ctx rg` over `src`, `apps` and `scripts` shows one keryx reader of these lines, the `plan:` line in `completion-gate.ts`. No Desktop reader and no quoting skill was found.
- `ContainedWriteError`: all its messages are built in `contained-write.ts` and have one line, so the one-line print loses nothing in the other callers.

## 5. Not checked

- `review complete` end to end, and anything that needs GitHub or a real SSH or HTTPS host.
- `/reviews` in a running shell, and the Desktop application itself: only sources were searched.
- An `overlay update` killed by a signal; the interruption was made with a write that fails.
- The full test suite, lint and type check; result-T18.json reports them.
- Windows paths.
