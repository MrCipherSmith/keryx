# Flow Journal

- 2026-12-24T14:43:15.246Z - flow created
- 2026-12-24T14:44:02.114Z - task-added: T5: Shell skill tools list and load project skills (AC1)
- 2026-12-24T14:44:03.480Z - task-added: T6: keryx update backs up an edited bundled skill (AC2, AC3)
- 2026-12-24T14:44:03.980Z - task-added: T7: review reviewers reports copy state and origin (AC4)
- 2026-12-24T14:44:04.486Z - task-added: T8: skills overlay install and update from folder or repository (AC5-AC9)
- 2026-12-24T14:44:04.899Z - task-added: T9: Document overlay commands and reviewer fields (AC10)
- 2026-12-24T14:44:05.287Z - task-added: T10: Run the overlay path end to end on a temporary project (AC11, AC12)
- 2026-12-24T14:44:15.194Z - frozen: 12 criteria; checksum recorded
- 2026-12-24T14:44:15.613Z - started
- 2026-12-24T14:44:16.455Z - task-done: T1: Collect remaining context
- 2026-12-24T14:44:16.869Z - task-done: T2: Implement per plan
- 2026-12-24T14:44:17.278Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-24T14:44:55.084Z - task-attempt: T5: started (attempt 1) — 575-T5
- 2026-12-24T14:44:55.858Z - task-attempt: T6: started (attempt 1) — 575-T6
- 2026-12-24T14:44:56.595Z - task-attempt: T7: started (attempt 1) — 575-T7

## 2026-12-24 T5-T7 first results

- T5 DONE_WITH_CONCERNS, T7 DONE_WITH_CONCERNS, T6 BLOCKED on one existing test outside its lane (`install.test.ts`, a hand-written SKILL.detail.md now rightly warns).
- Operator answered the behaviour questions (context.md, Operator decisions); each task goes back to its worker for the answers that differ from what was built.
- For T8: rule paths in overlay.json must stay under rules/project, because update deletes by them; a malformed record is not "no overlay".
- 2026-12-24T15:10:29.981Z - task-attempt: T5: started (attempt 2) — 575-T5 operator answers
- 2026-12-24T15:10:32.964Z - task-attempt: T6: started (attempt 2) — 575-T6 operator answers
- 2026-12-24T15:10:36.636Z - task-attempt: T7: started (attempt 2) — 575-T7 operator answers
- 2026-12-24T15:15:47.726Z - task-done: T5: Shell skill tools list and load project skills (AC1)
- 2026-12-24T15:20:08.375Z - task-done: T6: keryx update backs up an edited bundled skill (AC2, AC3)
- 2026-12-24T15:20:08.752Z - task-done: T7: review reviewers reports copy state and origin (AC4)
- 2026-12-24T15:20:27.319Z - task-attempt: T8: started (attempt 1) — 575-T8

- T5 c6be55818, T6 20ef87fe3, T7 a7aa06786 committed after the operator answers. The read-only rules/core test in install.test.ts also fails on clean main 707a57d48. T8 dispatched.

- T8 DONE_WITH_CONCERNS; the operator accepted every behaviour choice as built (context.md). To look at in review: copy-state.ts and import-skills.ts now import each other.
- 2026-12-24T16:02:36.932Z - task-done: T8: skills overlay install and update from folder or repository (AC5-AC9)
- 2026-12-24T16:02:53.097Z - task-attempt: T9: started (attempt 1) — 575-T9

- T8 committed as cf95928cb. T9 dispatched.

- T10 first pass at cf95928cb, through `bun src/cli.ts` on a temporary project with a local git overlay: install (3 installed), second install (unchanged), `review reviewers` (copy: unmodified), an edit plus a new upstream commit, `update` (edited kept as modified, unedited updated, dropped rule removed), `--force` replaces, a URL with a credential refused with exit 1 and not printed. To repeat after the review fixes.
- Seen there: a long digit run in a local source path is masked as a phone in the recorded Origin, so rows say "redacted by the security gate". Not caused by commit hashes: 0 of 1500 random hashes in a github.com origin were touched.
- 2026-12-24T16:14:40.290Z - task-done: T9: Document overlay commands and reviewer fields (AC10)

- T9 committed as 40f6b18ae; a follow-up adds the changelog, two installed copies and a test timeout (the CLI exit-code test hits 5 s under load).
- First-green gate: the operator chose the standard review, no hardening. The review starts once the follow-up is committed. Known and not taken: https/ssh sources unexercised, digits in a local origin path masked as a phone, a removed overlay skill returns on the next update.
- 2026-12-24T16:35:21.508Z - decision d-my1s8xdn-b79289 [review override-reviewers, ordinary]: chose override; no recommendation

- Review round 1 opened on 46be6e38c, base 707a57d48 (package reviews/2026-12-24-branch-feat-skill-overlays-p1). Operator decision: 7 reviewers, without review-performance and review-highload (review-flow-graph, review-layout and review-ui-ux have no matching paths); 23 dispatches. Models: opus for logic, security, regression and degradation, sonnet for the rest. First batch of 9 dispatched over the code slices.
- Two packages under .metaproject/reviews/2026-12-24-* are false starts (one matched an unrelated November round, one had a mistyped base); they are not part of this round and are not committed.
- 2026-12-24T17:19:36.984Z - decision d-my1ttucu-26cddd [review decide-premise, ordinary]: chose uphold; no recommendation
- 2026-12-24T17:20:18.638Z - task-added: T11: Fix the findings of review round 1

- Review round 1 finished on 46be6e38c: 23 of 23 dispatches and the extra regression pass over 31 left-out consumers. 56 findings: 23 major (15 distinct defects), 28 minor, 5 info, no blocker. The verifier confirmed all 23 majors, 22 of them from saved runs. The premise judge upheld 49, lowered review-regression-w4:F-001 to minor and held review-degradation-w3:F-003, which the operator upheld (fix it here).
- 280 impacted test files: 111 failures in 11 files, all from this machine's git template; the files pass with a template without that hook. Mutants: 3 of 7 killed.
- T11 added: one fix dispatch for every major and minor (fix-r1.json). The 5 info findings are not fixed as such.
- 2026-12-24T17:20:32.193Z - task-attempt: T11: started (attempt 1) — 575-T11 review round 1 fixes
- 2026-12-24T18:30:05.476Z - task-done: T11: Fix the findings of review round 1

- T11 accepted and committed as 2adbb9f4c. Rerun by the orchestrator: the saved probes for all 15 majors no longer reproduce; src/gdskills, src/bundle, src/harness/tool and three neighbours: 9870 pass, 1 fail (the read-only rules/core case, which fails on clean main too); typecheck, lint and docs:check exit 0. The two needs_operator changes were accepted by the operator (context.md).
- 2026-12-24T19:27:46.721Z - decision d-my1yensr-a3d7a6 [review override-reviewers, ordinary]: chose override; no recommendation
- 2026-12-24T20:11:33.415Z - task-added: T12: Fix the findings of review round 2
- 2026-12-24T20:11:34.430Z - task-attempt: T12: started (attempt 1) — 575-T12 review round 2 fixes
- Review round 2 recorded (35 reviewers, 22 confirmed majors in 12 defects, 22 minors, 3 regressions of the T11 fixes). The package is NOT READY: review-clean-code and review-style, which the gate now asks for, were not in the operator's chosen set. T12 added: one fix dispatch (fix-r2.json).
- 2026-12-24T21:08:31.969Z - task-done: T12: Fix the findings of review round 2
- T12 accepted and committed as da864ef99. Rerun by the orchestrator: no round 2 probe shows its defect; 10452 pass, 1 fail (the read-only rules/core case) before the last follow-up, 310 pass after it; typecheck and lint exit 0.
- 2026-12-24T21:15:59.311Z - decision d-my229tig-ff73e0 [review override-reviewers, ordinary]: chose override; no recommendation
- 2026-12-25: review round 3 opened (package 2026-12-24-branch-feat-skill-overlays-p1-r02): a full review of the branch, because round 2 is not READY. Nine reviewers, 49 dispatches; review-performance and review-highload left out by the operator.
- 2026-12-24T21:48:10.214Z - task-added: T13: Fix review round 3: one owner for the header of a SKILL.md
- 2026-12-24T21:48:10.607Z - task-added: T14: Fix review round 3: overlay layout, record and SSH command
- 2026-12-24T21:48:10.992Z - task-added: T15: Fix review round 3: untrusted text in terminal output
- Review round 3 recorded and READY (package 2026-12-24-branch-feat-skill-overlays-p1-r02): 49 reviewer dispatches, one pass over 46 left-out files, 17 majors in 7 defects, all confirmed by execution, 43 minors, 9 info, no blocker; 45 of 48 round 2 findings closed, 1 partial, 2 open info. The premise judge upheld all 60. Impacted tests 6091 pass, 0 fail. Mutants: 8 of 25 killed.
- `keryx review loop` escalated on a repeated finding (extractImportHeader unused, info in two rounds and never handed to a fixer). Re-planned instead of repeating one broad fix: the likely cause of the cycle is that fixes went site by site, so rounds 2 and 3 found the neighbours, and that each broad fix brought three new defects. Now three narrow tasks in a row, each closing a class at its cause: T13 the header of a SKILL.md has one owner; T14 overlay layout, record, SSH and test gaps; T15 untrusted text, with a guard test over all commands.
- 2026-12-24T21:48:12.771Z - task-attempt: T13: started (attempt 1) — 575-T13 review round 3 fixes, header
- 2026-12-25T00:17:57.251Z - task-done: T13: Fix review round 3: one owner for the header of a SKILL.md
- T13 accepted and committed as 527e6e96b. Rerun by the orchestrator: probe-r3-rest A, B, C and G no longer show their defects; src/gdskills and two neighbours 8958 pass, 1 fail (the read-only rules/core case, which fails on clean main too); typecheck and lint exit 0. The three needs_operator changes were accepted by the operator (context.md).
- 2026-12-25T00:17:57.983Z - task-attempt: T14: started (attempt 1) — 575-T14 review round 3 fixes, layout, record, SSH
- 2026-12-25T01:18:12.570Z - task-done: T14: Fix review round 3: overlay layout, record and SSH command
- T14 accepted and committed as 618abcfd4. Rerun by the orchestrator: probe-r3-move and section E of probe-r3-rest no longer show their defects; src/gdskills, src/harness/tool, reviewers and the skills and update commands 10039 pass, 1 fail (the read-only rules/core case); typecheck and lint exit 0. A wider run over all of src/commands was stopped after 10 minutes, unfinished; its 27 failures in research-sync came from this machine's temporary git template (no info/exclude), pass with a complete one, and fail the same way on the base. Both needs_operator changes were accepted by the operator (context.md).
- 2026-12-25T01:18:13.244Z - task-attempt: T15: started (attempt 1) — 575-T15 review round 3 fixes, untrusted text
- 2026-12-25T02:58:43.578Z - task-done: T15: Fix review round 3: untrusted text in terminal output
- T15 accepted and committed as e869a2b9c. Rerun by the orchestrator: probe-r3-rest D and probe-r3-esc no longer show their defects; 677 test files 20737 pass, 41 fail on a machine under load from another checkout (54 min); the 22 files concerned rerun with a longer limit: 595 pass, 1 fail (the read-only rules/core case); typecheck and lint exit 0.
- Round 4 opened after the re-plan. The repetition signal is the same one (extractImportHeader); T13 removed that function.
- 2026-12-25T04:45:29.036Z - decision d-my2ibvhg-427fdf [review override-reviewers, ordinary]: chose override; no recommendation
- Incident in round 4: a reviewer's search pattern held a backtick in double quotes, the shell ran it and printed environment variables with keys into a local, git-ignored gdctx log and that reviewer's transcript. No review file or tracked file holds them. The log is now readable by the owner only; the remaining dispatches forbid backticks in commands.
- 2026-12-25T06:25:27.231Z - decision d-my2lwfq0-928b3b [review decide-premise, ordinary]: chose uphold; no recommendation
- 2026-12-25T06:25:27.675Z - decision d-my2lwg2f-d2efb7 [review decide-premise, ordinary]: chose uphold; no recommendation
- 2026-12-25T06:26:29.265Z - task-added: T16: Fix review round 4: what an overlay run counts as lost, records and stamps
- 2026-12-25T06:26:29.601Z - task-added: T17: Fix review round 4: terminal output guarded over the source
- Review round 4 recorded and READY (package 2026-12-24-branch-feat-skill-overlays-p1-r03): 72 reviewer dispatches, one pass over 14 left-out files, 20 majors in 12 defects, all confirmed by execution, 27 minors, 12 info, no blocker; 64 of 69 round 3 findings closed, 5 open info. The verifier would rate 6 of the 20 minor. The premise judge upheld 45 of 47; the operator upheld the other two (an edited copy does not stop the run). Impacted tests 7310 pass, 1 fail (the read-only rules/core case, red on clean main too).
- Three majors came from the round 3 fixes and three are older than the branch. Changed the approach again: T16 replaces the condition of refuseMoved by a decision over what the run would remove; T17 makes the claim about terminal output a test over the source, with the unconverted files named in it. Six info findings are not handed on (architecture-w7, logic-w3, security-code-w3, w12:F-002, w13:F-002, w9:F-002): no change asked, or older than the branch. Round 5 is the last one the limit allows.
- 2026-12-25T06:26:31.237Z - task-attempt: T16: started (attempt 1) — 575-T16 review round 4 fixes, overlay
- 2026-12-25T07:25:36.196Z - task-done: T16: Fix review round 4: what an overlay run counts as lost, records and stamps
- T16 accepted and committed as 24a3f01d6. Rerun by the orchestrator: probes r4-move, r4-apply and sections 7 and 9 of r4-rest no longer show their defects; src/gdskills, reviewers, url-credentials and the skills commands 9263 pass, 1 fail (the read-only rules/core case); typecheck and lint exit 0. The one needs_operator change was accepted by the operator (context.md).
- 2026-12-25T07:25:36.934Z - task-attempt: T17: started (attempt 1) — 575-T17 review round 4 fixes, terminal output
- 2026-12-25T08:47:15.038Z - task-done: T17: Fix review round 4: terminal output guarded over the source
- T17 accepted and committed as d2f17c315. Rerun by the orchestrator: no round 4 probe shows its defect; 769 test files 22781 pass, 2 fail (the read-only rules/core case, and the pending-DNS case of proxy.allowlist.test.ts, which fails the same way on 707a57d48 and is in no file of this branch); typecheck and lint exit 0. The 26 files exempt from the source guard are unchanged by the branch.
- Round 5 opened, the last one under the limit. The repetition signal is still the one of round 3 (extractImportHeader, removed by T13).
- The layers refresh started by `review attach` for round 5 (keryx 0.7.1) spun at 100% CPU for 78 minutes after the graph was built; stopped by the orchestrator.
- Cause of the hang: graph build and wiki freshness in one process exhaust the parser (`Aborted()`), then the freshness step never returns; it does so on d2f17c315 and not on e869a2b9c, with the released 0.7.1 and with the tree's code. Worked around: the graph saved first by the same refreshLayers, then `keryx review layers refresh` in its own process.
- 2026-12-25T13:41:59.838Z - decision d-my31hu2f-cd6f44 [review override-reviewers, ordinary]: chose override; no recommendation
- 2026-12-25T14:22:22.046Z - decision d-my32xr2c-289ebf [review decide-premise, ordinary]: chose uphold; no recommendation
- 2026-12-25T14:22:56.812Z - task-added: T18: Fix the confirmed defects of review round 5
- 2026-12-25T14:22:57.675Z - task-attempt: T18: started (attempt 1) — 575-T18 review round 5 fixes
- 2026-12-25T15:48:23.479Z - task-done: T18: Fix the confirmed defects of review round 5
- 2026-12-25T17:06:27.021Z - task-added: T19: Correct what the round 5 fixes broke
- 2026-12-25T17:06:27.636Z - task-attempt: T19: started (attempt 1) — 575-T19 defects of the T18 check
- 2026-12-25T17:25:42.013Z - task-done: T19: Correct what the round 5 fixes broke
- 2026-12-25T17:26:26.399Z - task-done: T10: Run the overlay path end to end on a temporary project (AC11, AC12)
