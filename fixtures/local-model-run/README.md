# A long run with a local model

47 tasks for a local model under `/goal --flow`, in a `keryx lab` without internet: an app with a database, a browser game, an analysis of 45,000 messy order lines, code reviews of keryx, tests for keryx modules and a Markdown library after the CommonMark specification.

1. `KERYX=<keryx checkout> bash setup.sh <project>` makes the project, a git repository with a flow in progress.
2. A person starts the lab: `keryx lab up --project <project> --name bench --model <id>`.
3. `bun run.ts keryx-lab-bench-keryx <log folder> 8` carries out the flow for up to 8 hours. It starts keryx again after a stop, leaves out a task whose check failed in two runs, puts back files the model must not change, and writes `events.jsonl`, the output and a copy of the files after every task, outside of the lab.

`specs` and `checks` go into the project, so the model sees them. `judge` and `ref` do not: the planted faults of `review/utils`, the true answers of the data, the reference engine and the original tests of keryx. Do not copy them into the lab.

The code in `review/lab` and `review/deps` is keryx before the fixes of its own reviews (pull requests 1933 and 1938), with faults that were real. Do not use it.

## Scoring a finished run

Unpack `work.tgz` from the log folder into an empty directory. The code in it was written by the model: run it only where that is acceptable, such as a throwaway container.

- `bun judge/hidden.ts <project> <downloads>` checks the repaired modules, the other half of the source changes, mixed Markdown texts against markdown-it, and answers copied from the examples. It writes `judge-result.json` beside the project.
- `node judge/pages.cjs <project> <screenshots>` drives the app and the game in a real browser. It needs Playwright.

Review findings and the written analysis are read by a person; the scripts only put them beside the known faults and events.
