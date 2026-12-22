---
Title: Module src/flow/tracker
Version: 1.0.2
Type: component
Status: accepted
Summary: "Bridges keryx flow management to external issue trackers via a pluggable adapter interface. Currently ships a GitHub adapter (`githubAdapter`) that delegates all operations to the `gh` CLI."
---
# Module src/flow/tracker

VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:68f4e5bc6e40f1e215f733e3d25215468a17112a72f7b97201135d8bb81b8a28

## Summary

`src/flow/tracker` groups 2 file(s). Exposes 1 public symbol(s): `githubAdapter`. The module owns integration between keryx flow management and external issue trackers, bridging a flow's linked issue URL to a concrete tracker platform.

## Overview

`src/flow/tracker` connects keryx flows to external issue trackers. Callers pass in a flow's issue URL and get back the issue, the state of its pull request, or the result of a comment, without knowing which tracker sits behind the call. One tracker exists, `githubAdapter`, and it runs every operation through the `gh` CLI.

Because it has no HTTP client and no token handling, GitHub authentication is whatever `gh` already has configured. Inside a project card, `githubEnv()` from `src/lib/github-env-scope.ts` supplies the project's account environment; elsewhere the process environment is used.

### Requirements

- `gh` CLI must be installed and available on `PATH`
- `gh` must have an active authenticated session (`gh auth login` previously run)

## How it works

`githubAdapter` in `github.ts` implements `TrackerAdapter`, imported from `../types` (`src/flow/types.ts`). Its methods go through the private `gh(args)` helper, which runs `gh` with `Bun.spawn` under the environment from `githubEnv()` and returns stdout and the exit code. `githubPrFiles` also uses that helper. `githubPostReview` calls `Bun.spawn` itself, with the review body on stdin, so `gh()` is not the only spawn point.

Three properties follow from the code. Each method catches its errors and reports failure in its return value (`null`, `false`, or `exists: false` from `prStatus`), so nothing throws to the caller. Nothing is cached, so each call starts a new `gh` process. Results come from `gh`'s `--json` output, and authentication stays with `gh`.

`detect()` runs `Bun.which("gh")` and then `gh auth status`, and returns true only when the second command exits 0.

`parseRef(input)` matches `github.com/<owner>/<repo>/issues/<n>` and returns `{ repo, number }`, or `null`. It makes no network call.

`prStatus(url)` runs `gh pr view` for `isDraft`, `state`, `headRefOid` and `baseRefName`. Only if that succeeds does it run `gh pr checks`, whose zero exit code means the checks are green. If the PR cannot be read, it returns `exists: false` with the other fields empty. The adapter does no retries or polling.

Two helpers sit beside the adapter. `githubPrFiles(url)` lists a PR's changed file paths, and `githubPostReview(url, event, body)` posts a review with the body sent on stdin, not on the command line.

## Key concepts

**TrackerAdapter** — the interface in `src/flow/types.ts` that `githubAdapter` implements. `githubAdapter` exposes `detect`, `parseRef`, `fetchIssue`, `prStatus` and `comment`, and a caller that is written against the interface does not depend on GitHub.

**TrackerRef** — `{ repo, number }`, produced by `parseRef` and consumed by `fetchIssue` and `comment`.

**Unknown versus empty** — `prStatus` returns `null` for `headSha`, `baseRefName` and `state` when `gh` does not report them, and it treats an empty string the same as a missing value. A gate can then tell "unknown" from a real value.

**PR state** — `state` carries the `gh` value `OPEN`, `MERGED` or `CLOSED`.

## Public API

### `githubAdapter`

The sole exported symbol. Implements `TrackerAdapter` with `id: "github"`.

#### Methods

| Method | Description |
|--------|-------------|
| `detect()` | Returns `true` if `gh` CLI is installed and authenticated |
| `parseRef(url: string)` | Extracts `{ repo, number }` from a GitHub issue/PR URL |
| `fetchIssue(ref: TrackerRef)` | Fetches issue title and body via `gh issue view` |
| `prStatus(url: string)` | Returns PR existence, draft state, and CI status |
| `comment(ref: TrackerRef, body: string)` | Posts a comment to the issue/PR |

All methods return `null` or `false` on any error. No exceptions are thrown.

## Main flows

1. **Detection.** A caller runs `githubAdapter.detect()`. If `gh` is missing or `gh auth status` fails, the caller gets `false` and can skip or warn.
2. **Reading an issue.** `parseRef(url)` turns the issue URL into a `TrackerRef`. `fetchIssue(ref)` runs `gh issue view <number> --repo <repo> --json title,body` and returns `{ title, body }`, or `null`.
3. **PR status.** `prStatus(url)` returns whether the PR exists, its draft flag, whether its checks are green, its head commit, its base branch and its state. The caller in `src/commands` decides what to do with the result.
4. **Posting.** `comment(ref, body)` runs `gh issue comment` and returns `true` on exit 0. `githubPostReview` posts a review the same way, with the body on stdin.

## Error handling

The adapter employs defensive error handling:

- All subprocess failures return `null` or `false` — no exceptions surface to callers
- Callers in `src/commands` are responsible for interpreting `null`/`false` responses
- This design allows the adapter to be swapped without changing caller error-handling logic

## Testing

`src/flow/tracker/github.test.ts` contains unit tests for the adapter. Tests mock `Bun.spawn` calls to verify correct argument construction and response parsing without requiring a real `gh` CLI or GitHub API access.

---

<!-- keryx:reference:begin v=1 hash=d17be8620a5dcdc171c3a5e724a7d1f390e892bbf35278473f085083ad3ae9c4 -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `githubAdapter`
- `githubPrFiles` (function)
- `githubPostReview` (function)

### Key files

- `src/flow/tracker/github.ts` - imported by 4, imports 1
- `src/flow/tracker/github.test.ts` - imported by 0, imports 1

### Depends on

- `src/flow` - 1 import(s)

### Depended on by

- `src/commands` - 2 import(s)
- `src/harness/tool` - 1 import(s)

### Graph signals

- Files: 2
- Cross-module imports: 1
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/commands](src-commands.md)

## Changelog

- 1.0.2 - Reference refreshed from the code graph (1675e433).
- 1.0.1 - Reference refreshed from the code graph (5886c474beb774901805417efb1cc4d1a03935df)
- 1.0.0 - Prose sections enriched by agent (gdwiki enrich workflow) on 2026-07-10. Status set to accepted.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow.
