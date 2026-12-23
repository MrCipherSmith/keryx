# Subagent skills: what a run spends (AC11)

Measured 2026-12-23 over the last 21 days of this project's Claude Code transcripts. Figures are weights, not money: input 1, cache write 1.25 (5 minutes) or 2 (1 hour), cache read 0.1, output 5. The model is not part of the weight.

Sources: `keryx skills cost <skill> --subagents --json` for the totals by role, and one-off scripts for the three things the command does not split: start context, repeated reads across a round, and single-call turns. The scripts count 1,417 subagents whose prompt names a review role or `task-implementer`; the role is taken from the prompt, so a few names are package names rather than roles. No text from a transcript is kept.

## Size

Subagents spend about twice what their orchestrators do: 972M against 508M under `review-orchestrator`, 1,054M against 538M under `flow-orchestrator`. The two sets overlap, because one session can run both.

| | Reviewers | `task-implementer` |
|---|---|---|
| Runs | 1,307 | 110 |
| Spend | 751M | 166M |
| Turns, median | 15 | 34 |
| Context at the first turn, median | 59k | 58k |
| Context at the end, median | 160k | 190k |

A round with three or more reviewers (57 of them) has 15 at the median and spends 9.2M on them.

## Start context

- It is 27% of reviewer spend and 20% of implementer spend: written or read once, then read again on every turn.
- The task itself is about 0.2k tokens. Nearly all of the 59k is what the host gives a `general-purpose` agent: system prompt and tool definitions, the skill listing (about 8k), the list of deferred tools (4.5k), connector instructions (2.7k), project instructions (2.1k).
- 12 runs used the host's read-only `Explore` type and started at 40k.
- About 64% of a reviewer's first turn is served from cache, so reviewers of one wave already share a prefix.

## Single-call turns

80% of reviewer turns and 73% of implementer turns carry exactly one tool call. Turns that only read or search and directly follow another such turn:

| | Reviewers | `task-implementer` |
|---|---|---|
| Argument was known before the previous call was made | 23.4% of spend, about 8 turns per run | 12.4%, about 9 turns |
| Argument came from the previous result | 3.8% | 2.9% |

The first row is an upper limit. It is decided by whether the words of the call appear only in the last result; a reviewer may still have chosen the call because of what it had just read. None of the reviewer skills says to send independent reads and searches together.

## Repeated reads

- Within a round 62% of the package text (mostly diff slices), 61% of the source text and 69% of the skill text had already been read by another reviewer.
- What reviewers read from the package costs 15% of their spend, source 5%, skills and rules 3%.
- This repetition is mostly the design: separate reviewers judge the same diff in separate contexts, and one cannot use what another has read. Only fewer reviewers per slice would remove it, at the price of coverage.
- One agent reading the same file and range twice: 0.2% of read tokens. Not a problem.
- `reviewer-finding.schema.json` is the file read most often (400 of 1,307 reviewers, about 3.4k tokens each), but costs 0.5% of spend.

## Candidates

| | Change | Upper limit | Risk |
|---|---|---|---|
| S1 | Reviewer brief and `task-implementer`: send every read and search whose argument is already known in one message | 23% of reviewer spend, 12% of implementer spend; a half is a fair expectation | Low: the same calls, fewer turns. More text may arrive than is needed |
| S2 | A `keryx-reviewer` agent type for Claude Code with only the tools a reviewer uses | 8% at a start of 40k, 13% at 30k | Medium: a new installed file, Claude Code only, and a reviewer without a tool it needs reports less. The size of such a start has not been measured |
| S3 | One command that prints a reviewer's skill, input, schema and slices together | 3% | Low, but most of it is already inside S1 |
| S4 | Fewer reviewers per slice | up to 9% | High: coverage. Not recommended |

Recommended order: S1, then a trial of S2. S3 and S4 are not worth their own change now.

## S2 trial (2026-12-23)

One round, `claude-opus-5-6` for every reviewer. The trial type had Read, Bash and Write and no skill listing. Three reviewers also ran as `general-purpose` with the same task, in both waves.

| Six pairs | Trial type | `general-purpose` |
|---|---|---|
| Context at the first turn, median | 9.9k | 53.0k |
| Spend | 1,566k | 2,209k |
| Turns | 44 | 50 |
| Tool calls | 141 | 153 |

- Spend was 29% lower, more than the 13% estimated at a start of 30k, because the start was far smaller than assumed.
- `review-security-code`: the same findings. `review-testing-practices`: the trial type found everything the control did, and two more in wave 2.
- `review-logic`: the control found the round's major in both waves, the trial type in neither. The trial runs never opened `flow-orchestrator` or `job-orchestrator`, which call the changed skill; the controls did, 5 and 7 times. A likely cause is that the trial type is not shown the list of skills; this is not proven. Other trial reviewers did find the major.
- Before S2 can be adopted, the reviewer has to be told to look at who calls a changed skill or command, and the pairs have to be run again.
- S1 in the same round: 33% of reviewer turns carried one call, against 80% before, with 3.3 calls per turn. The rounds differ in code and partly in model, so this is an indication, not a comparison.

## Not covered

- Whether S1 changes what reviewers find. A trial has to compare findings as well as spend.
- The second measurement after candidate A (AC10): it needs at least three real review rounds and two flow runs made with the merged skill.
