# Delta review of the fix range of round 1

- Pull request: 1397. Range: `f8ed34b3c..ece24239e` (`bf5942505` web fixes, `ece24239e` Hub tests and the browser journey).
- Verdict: **clean** — 0 blocker, 0 major, 12 minor, 9 info.
- Reviewers: three read-only reviewers that wrote none of the range, one lens each: logic and state; frontend, focus and accessibility; tests. Each worked on a copy outside the checkout for its mutations and probes.

## How it was run, and what that means

`keryx review start --prior` did not open a delta round: round 1 is a draft (completing it is an operator act), so
the tool offered a second full review with the prior findings as context. The delta review was therefore run as
three direct dispatches on the fix range, outside the round machinery. No package, ledger, premise pass or
verifier pass exists for it; the reviewers' reports are summarised here, not stored as raw results.

## Round 1 majors

- R1-009 (a session answered 404 stays on screen from the cache): fixed. Mutations of every part of the fix
  (session query kept, archive query kept, list row kept, transcript still rendering, query left enabled) each fail
  at least one test.
- R1-015 (a confirmed change overwritten by an older read): fixed. In the query library version in use the
  restore on cancel runs synchronously before the write; removing the cancel fails its test.

## Minor findings left open (none fixed after this review, so the reviewed range stays the last fix range)

Logic and state:
1. A list re-read already in flight when a session is refused can put that session's row (its title) back into
   the cached list until the next list read (`hooks.ts`, `sessionRefused` does not cancel the list read).
2. When the 404 comes from a transcript page, the title, facts and owner controls stay for one more commit
   before the missing notice replaces them.
3. No test pins that the render bringing a session-read 404 already shows nothing.
4. After a refusal, a Retry that succeeds leaves the list without the row until the next list read.

Frontend, focus and accessibility:
5. Back from a refused session leaves focus on the document body: the row to focus is gone and there is no
   fallback target.
6. A row arriving with a slow first list page takes focus even if the person has moved it meanwhile (same as
   before the range).
7. On an older WebKit the fold may show the browser's own triangle beside the new marker (not run in a browser).
8. On a failed owner action the connection sentence says "try again" next to "the result is unknown".

Tests:
9. The delete leg of the confirmed-change fix has no test of its own (same function as the visibility leg).
10. The same-render hiding on the session-read path is unpinned (same as 3).
11. Clearing the deleted-session announcement when another session is opened is untested.
12. Step 17 of the browser journey watches for an unwanted list read for one second only.

Info: the header Refresh does not read a refused session although a comment lists it; the sidebar item of the
library ends with focus on the last opened row; the fake Hub of the web tests has no caller and answers owner
actions to anyone (no test depends on it); two 404 tests mount as the owner; one test of the project navigation
failed in 2 of 11 mutated runs and 0 of 7 unmutated ones, not investigated.

## Not checked by the delta review

Any real browser by the reviewers (the orchestrator ran the browser journey on this range: four cells, steps
1 to 17 pass); screen readers; forced-colours mode; React StrictMode double effects; mutation of Hub source
against the changed Hub tests (the fix worker did that for four of them).
