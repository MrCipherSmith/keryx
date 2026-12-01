# Acceptance Criteria

Rules:

- Criteria lines use the exact format `- ACn: <criterion>`.
- Every criterion ends with [verify: exec `<command>`],
  [verify: invariant `<command>`], [verify: judged] or
  [verify: none — <reason>].
- After `flow freeze` this file is checksum-protected: any edit outside
  `keryx flow ac update` fails every gate and status transition.
- Completion requires every ACn to be confirmed via
  `keryx flow ac confirm <id> <ACn>`.

## Criteria

- AC1: The fixture prints its Desktop Flow lifecycle QA marker. [verify: exec `test "$(cat message.txt)" = "Desktop Flow lifecycle QA"`]
- AC2: The existing fixture check passes on the pull request head, and the application source is outside the diff. [verify: judged]
