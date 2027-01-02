# Code reviews

The folders `review/lab`, `review/deps` and `review/utils` hold real code of keryx, a tool for coding agents. Read it as a reviewer whose word decides on the merge. Imports that lead out of the folder are missing on purpose.

Write `review/<name>/findings.json`, a list of at most 15, the most important first:
`{"file": "project.ts", "line": 42, "severity": "high" | "medium" | "low", "title": "...", "explanation": "...", "example": "..."}`
- `line` is the line where the fault is.
- `explanation` says what goes wrong and why; `example` gives the input or the order of events that shows it.
- Only faults: wrong results, lost data, security holes, hangs, leaks. No style, no names, no missing comments or tests.
- A finding that is not true costs more than one that is missing. Check each one against the code, and run a small script when you can.

- `review/lab`: starts a closed environment in Docker for an agent that is not trusted. The agent must not get out, and must not mislead the person outside about what it did.
- `review/deps`: downloads the packages of a project for that environment. The lock file can be hostile. The person is shown the list of servers from `lockHosts` and agrees to it.
- `review/utils`: six small modules. The comments state the intended behaviour, and the code does not always follow them.

## Repair
For `review/utils` also repair the faults in the files, as small as possible, without changing what the exports are called. `review/utils/faults.test.ts` has a test for each repaired fault.
