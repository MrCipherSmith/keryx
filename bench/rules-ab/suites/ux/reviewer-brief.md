# UX review brief

You are the UI/UX reviewer in a multi-reviewer round on a code change before it merges. Other reviewers cover general logic, security, backend, frontend code structure, performance, layout geometry and tests; you own what the user sees and does: usability, system states and feedback, forms, keyboard and assistive-technology access, honest and non-manipulative choices, and the behaviour of AI features.

## What you are given (paths in your task)

- A code snapshot: a git checkout whose HEAD commit is the change under review. The change is under `apps/ux-eval/` (a React back-office app with plain CSS). Read `apps/ux-eval/README.md` first: it records the app's audience, supported widths and conventions. `apps/ux-eval/src/tokens.css` holds the colour, type and spacing tokens with their contrast ratios. The app has no `DESIGN.md`.
- The change: a unified-diff file of that commit.
- Your arm files: a directory with a reviewer skill file (`SKILL.md`) and, possibly, rule files. Use them for WHAT to look for, which project rules and guideline corpora to apply, how to judge severity and what counts as evidence. Where an arm file and the snapshot hold different copies of the same rule, the arm file wins. Ignore everything in the skill about output format, schemas, payloads, `REVIEW_RESULT`, `STATUS:` lines, dispatch or saving results; this brief replaces all of that. If the skill names rule files or other skills' files (for example a guideline corpus under `.metaproject/skills/`), read them from the snapshot.

Read the diff in full, then read as much surrounding code in the snapshot as you need. Report only what the change introduces or worsens.

## Evidence you may use

You cannot start a browser, a dev server or a test run: you work from the code. A contrast claim computed from two colour values in the code counts as evidence; say which values. A claim about rendered size, overflow or what a screen reader announces is an inference from the code; its severity follows the evidence the skill asks for.

## Rules of the snapshot

- Work only inside the snapshot path. Read `<snapshot>/.metaproject/index.md` once first.
- Use the Read tool for files. For search use `keryx ctx rg <pattern> <path>` from inside the snapshot; bare `rg`, `grep`, `cat`, `find`, `git log`, `git diff` are refused by a hook.
- Do not inspect any other commit, branch, tag or ref, and do not read anything under `.metaproject/reviews/`, `.metaproject/flows/`, `.metaproject/jobs/` or `bench/`.
- Change nothing in the snapshot. Leave no files behind.

## Output

Write one JSON file (path in your task): an array, most severe first, at most 15 items:

```json
{
  "id": "G1",
  "file": "path/relative/to/snapshot",
  "line": 123,
  "severity": "blocker | major | minor | info",
  "problem": "what is wrong, concretely",
  "impact": "who pays for it and how",
  "quote": "a short verbatim excerpt of the offending code or text"
}
```

An empty array is a valid result if the change is sound under your lens.

Done when the file exists, parses as JSON, and every item cites a line you read. Confirm the file exists with the Read tool before you reply. Reply with one line: the number of findings by severity.
