# Slop audit: handoff

Status: **stopped part-way on 2026-12-26** because the operator's usage limit was running out. No product code was changed.
Audited commit: `f6f19755c79deeeb47efcf9bc014a349827e4289`. All line numbers refer to it.

## The request

1. Search the web for real examples of the junk LLMs add to codebases and turn them into a catalog.
2. Read every source and test file in full against that catalog, no sampling.
3. Give every finding to a second agent whose job is to prove the code is needed. Imports are not the only callers: check config, entry points, build scripts, dynamic loading and anything other people install or fork.
4. Merge duplicates so each line is counted once.

Do not change any code yet. Report the types of slop, where they are, how many lines can go, how risky each group is, and any real bugs found along the way. The operator asked for replies in Russian; repository files stay in English.

## State

| Step | State |
|---|---|
| Catalog | Done: 57 categories, 96 sources. 18 sources are marked `[S]`: seen only as search snippets or not confirmed as read |
| Full read | Done: 413 of 413 shards, 6,089 files, 1,586,896 lines. A script compared the readers' Read output with the shard list: 0 lines unread |
| Second-agent challenge | 163 of 413 shards; 250 pending, listed in `pending-shards.json` |
| Repository-wide duplicate search | Not started |
| Merge, risk grouping, final report | Not started (the figures below come from a provisional merge) |
| Baseline test run | Parts 1-3 of 5 finished; parts 4-5 were cut off by a two-hour limit |

Not in the shards: 150 source-type files, namely `src/remote-control/generated/`, two `*.generated.ts` files, `.metaproject/flows/` review evidence and `.metaproject/keryx-dashboard.html`. Nobody has assessed them. Markdown, JSON, logs and diffs were also outside the read.

## Provisional results

7,690 findings. Verdicts on the 2,681 challenged so far: 2,165 removable, 420 partly, 91 needed, 5 unproven.

| Group | Found | Challenged | Fully or partly removable | Net lines so far |
|---|---|---|---|---|
| U duplication | 2,193 | 965 | 954 | 17,098 |
| T tests | 1,752 | 578 | 527 | 7,281 |
| C comments | 1,897 | 588 | 575 | 6,442 |
| X dead code | 966 | 260 | 247 | 3,855 |
| W wrappers | 551 | 185 | 181 | 979 |
| D defensive | 261 | 82 | 81 | 443 |
| L legacy | 58 | 14 | 11 | 209 |
| O other | 12 | 9 | 9 | 171 |

About 36,500 net lines, for the challenged shards only. By the skeptics' rating: 33,444 low risk, 3,024 medium, 10 high. This is not a final count: overlapping ranges are counted once, but the same duplicate reported from both sides is not yet reconciled. Do not extrapolate it to the pending shards without saying so.

Bugs: 882 candidates. Of the 314 challenged, 274 were reproduced by running code, 36 confirmed by reading and 4 rejected; 568 are unchecked.

**Bug details are deliberately not in this folder.** The repository is public and some candidates are unfixed security defects. The operator has them in `slop-audit-bugs-PRIVATE.jsonl`; ask for that file and do not commit it.

## Files

- `catalog.md`: the slop catalog, including the "Do not flag" rules.
- `shards.jsonl`: per shard, `[path, first line, last line]` entries.
- `findings.jsonl`: one line per shard: `findings[]`, each with `verdict` (null when unchallenged). Inside a verdict, `ranges` are the corrected lines and `also_remove` lists lines that go with them.
- `pending-shards.json`: shard ids still to challenge.
- `resume-challenge.workflow.js`: Workflow script for the pending shards. It passes a syntax check but has not been run.
- `baseline-test-failures.json`: failing files per part.

## How to continue

1. Make a scratch directory with a clone of the audited commit in `audit/`, an empty `work/`, and an executable `bin/keryx`. In the clone, run `bun install --frozen-lockfile --ignore-scripts`, install the packages of `apps/desktop`, `apps/hub-web` and `vscode-extension`, run `keryx gdgraph build`, then bundle `src/cli.ts` into `dist/` using the `bun build ./src/cli.ts ...` part of the `build` script. Point `bin/keryx` at `dist/cli.js`: running from source used about twice the CPU per search.
2. Run `resume-challenge.workflow.js` with the pending ids. Its header documents the arguments. Three workflows at once drove a 4-core machine to a load of about 40, so run one or two.
3. Retry failed shards and any finding left without a verdict, then write the results back into `findings.jsonl`.
4. Search for duplicates across the whole repository. Shard readers only saw exact copies from a script plus what was in their shard; the same logic under different names in distant folders is likely under-reported.
5. Re-check every "nobody uses this" verdict (X, L1, W7) with an exhaustive name search. `keryx ctx rg` prints only a sample of matches and saves the full list to a raw log, so a skeptic may have missed a caller.
6. Merge. Count each line once per file, count a duplicate only on the copies that go, and make sure two findings do not each delete the copy the other keeps.
7. On an idle machine, run test parts 4-5 and re-run the failing files from parts 1-3.
8. Write the final report. Change no code until the operator approves.

## Baseline tests

168 failures in 70 files, including those logged by parts 4-5 before the cutoff. Many are timeouts or speed limits on an overloaded machine, but the causes were not investigated. Treat none as a bug, or as harmless, before a quiet re-run. The type check (`tsc --noEmit`) passed.
