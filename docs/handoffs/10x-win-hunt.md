# Runtime performance hunt: handoff

Status as of 2026-12-26, about 16:35 UTC. Measurements were taken against `main` at `eb6007ae` unless noted; the two prototypes included in section 4 were re-checked on `main` at `a39d54b9`.

## 1. The task

The owner asked for a hunt for a 10x or larger performance win in Keryx's runtime: startup, rendering, network, database, memory and background work. The rules they set:

- Measure today's behaviour before proposing anything. No number, no theory.
- Build each confident win in its own worktree and measure before and after, including bad conditions: huge accounts, slow networks, old devices, dropped connections.
- File a PR per win. The first line of every description is `10WH (10x Win Hunt)`.
- Keep a running ranking by size of win and level of risk (high, medium, low for each).
- PRs stay drafts. Nothing is merged or released without the owner's explicit request. The repository's CLAUDE.md applies, including its rule against AI attribution.
- To limit cost: one candidate at a time, at most two subagents at once.

Nine areas were measured. Three fixes are in draft PRs. Section 3 ranks what is left.

## 2. Pull requests

All three branch from `main`, are drafts, and had no review comments at the time of writing. The full test suite was left to CI in every case.

| PR | Branch, head | Win | Risk | CI |
|---|---|---|---|---|
| [#1840](https://github.com/MrCipherSmith/keryx/pull/1840) session save | `perf/session-save-redaction`, `5048b96d` | high | medium | green |
| [#1841](https://github.com/MrCipherSmith/keryx/pull/1841) streamed replies | `perf/tui-stream-incremental`, `d4759da2` | high for long blocks, low for short replies | low | green except the macOS job |
| [#1842](https://github.com/MrCipherSmith/keryx/pull/1842) session listing | `perf/session-list-summary`, `6f8a5765` | high | medium | running, no failure so far |

**#1840: redact a message again only when its text changed.** `persistHistory` in `src/session/store.ts` ran every detector over the whole context and archive on each save. Saves run on every history change and every 300 ms while a reply streams.

- One save: 330 to 24 ms CPU at 200 tool rounds; 1,208 to 75 ms at 800. A whole 100-round `shell -p` run: 35.7 to 8.4 s wall. Longest event-loop block while a 150 KB reply streams: 817 to 123 ms.
- 4,800 random saves gave byte-identical files. 30 SIGKILLs during saves lost no session.
- Open: peak memory is 76 to 85 MB higher in the 50- and 100-round runs. Kept results explain under 1 MB when nothing is masked, about 16 MB at 800 rounds when every result is. The rest was not traced.
- Not tested: macOS and Windows by hand, a really slow CPU, reuse rate in the ACP server and session host. The first save after a resume is as slow as before.

**#1841: pace repaints of a streamed reply by their own cost.** Every delta re-rendered the whole open segment (`src/tui/transcript-blocks.ts`).

- 16,000 characters of code at 80 deltas/s (3 runs): CPU 26.5 to 4.8 s, lag after the last delta 14.4 to 0.1 s, slowest keypress over 10 s to 24 ms. With a quarter of a CPU and 4,000 characters: slowest key 3,429 to 85 ms.
- 6,351 cell-by-cell screen comparisons, colours included, showed no difference.
- Price: a 64,000-character block repaints once or twice a second, and each repaint blocks for about 150 ms. Median keypress latency rose 1 to 3 ms in several cases, up to about 6 ms.
- Not tested: Windows, a real terminal emulator, a real provider.
- CI: `macOS real-host legs` was cancelled because GitHub assigned no macOS runner within 15 minutes. It was re-run once. **Next: check that result.** If it was cancelled again for the same reason, it is still not a code failure.

**#1842: list sessions without reading their history.** `listSessions` read, hashed and parsed each session's whole generation to get its summary. A save now also writes `preservation/SUMMARY`, trusted only when it names the generation that `HISTORY` names.

- 10 / 100 / 300 / 1,000 sessions: 53 / 505 / 1,581 / 4,995 ms to 0.3 / 1.9 / 6.6 / 21.5 ms. ACP `session/list` at 300: 1,494 to 7.5 ms. Longest block in `buildCatchUp`, which the TUI runs after a turn, at 300: 2,972 to 31 ms (called directly, not through a running TUI).
- 6,000 random mixed old/new steps and 14,036 listings during killed concurrent writers showed no difference and no missing session.
- Behaviour change: a generation damaged without a size change is no longer noticed by a listing. Loading the transcript still refuses it.
- The first listing of an old store is as slow as today.
- Not tested: Windows, macOS by hand, a read-only mount, power loss, a listing that races with moving a session to a trash on another file system.
- **Next: let CI finish and fix any failure.** It merges cleanly with #1840, but the combined tree was not tested. Whichever of the two merges second should have its session tests re-run.

## 3. Full ranking

"Measured" numbers come from runs. "Guess" marks what was not measured.

| # | Candidate | Win | Risk | State |
|---|---|---|---|---|
| 1 | Session listing | high | medium | draft #1842 |
| 2 | Session save | high | medium | draft #1840 |
| 3 | Streamed replies | high / low (see above) | low | draft #1841 |
| 4 | Security findings are quadratic | high on output with many matches, low on normal output | low to medium | prototype in section 4, **recommended next** |
| 5 | Hub web: opening a long run | high | low to medium | prototype in section 4 |
| 6 | Every command loads the whole CLI bundle | high for some commands, 3-8x for most measured | medium | prototype described |
| 7 | Impact evidence on the first edit of a file | high from five files, medium for one | medium | prototype described |
| 8 | Desktop review status polls | high (projected) | medium | no prototype |
| 9 | Hub: control actions scan all past commands | high for heavy use | medium | SQL in section 4 |
| 10 | `wiki freshness` starts git per file | medium | low to medium | prototype described |
| 11 | Hub: log quota re-summed per event | medium | medium | prototype described |
| 12 | Desktop sidebar redraws while streaming | medium | low | prototype described |
| 13 | Hub: GETs parse the whole state | unclear | medium | prototype described |
| 14 | Shell sidebar polls re-read whole stores | low | low | no prototype |
| 15 | Assistant inbox rescan | low | low to medium | on hold |

### Candidate 4: Security findings
- **Where:** `locationFor` and `buildRedactedPreview` in `src/security/redact.ts`, called from `buildFinding` in `src/security/resolve.ts`. Each finding rescans the text from offset 0 and filters all matches. `redactCommandResult` in `src/commands/ctx.ts` also redacts raw output and stdout separately and discards the findings.
- **Measured:** three separate investigations found it. `ctx run` on a 1 MB synthetic log with one IP per line: 18.9 s CPU (2 runs) to 2.4 s (5 runs). Finding construction at 10,071 matches: 10,530 to 36 ms (single run). `ctx rg "async function" src` in this repository: 7.1 s (locked) to 2.4 s (unlocked). Re-checked with the script in section 5: 5,496 to 380 ms CPU at 12,000 findings, identical output hash; 129 existing security tests pass with the prototype.
- **Realistic size:** real 2 MB samples with 0-54 matches cost at most 170 ms. How often users produce dense output is not known. #1836 reports 20,094 `ctx rg` calls in 30 days in one local history, so the command itself is very frequent.
- **Fix:** index line starts and spans once per decision. Then consider redacting identical raw and stdout text once.
- **Overlap:** #1836 changes how `ctx` is loaded, not this code. #1840 also edits `redact.ts`, in another place.

### Candidate 5: Hub web: opening a long run
- **Where:** `appendRunPage` in `apps/hub-web/src/features/remote/run-timeline.ts`. Above 256 KB it re-serialises the whole timeline for each event it drops.
- **Measured** (locked, median of 5, real function in Bun): opening 1k / 2k / 5k / 10k events takes 153 / 779 / 2,304 / 6,809 ms, prototype 2.1 / 4.1 / 10 / 17 ms. In Chromium with a 4x CPU throttle, opening used 2.9 s of main-thread time at 0 events and 11.0 s at 5k (before only).
- **Not proven:** the fix in a real browser. The limit is reached at roughly 500 to 1,000 small deltas.
- **Risk:** the drop order (logs first, then superseded states, then oldest) and the `gap` and `overflow` flags must stay the same. `use-run-timeline.ts` is the caller.

### Candidate 6: Whole CLI bundle loaded for every command
- **Where:** `src/cli-registry.ts` imports nearly every command eagerly; `dist` is one 23.8 MB file. Leaving on the bundle's first line still costs 472 of 583 ms CPU.
- **Measured** (median of 5, before #1829 merged): with lazy routes and `bun build --splitting`, `--version` 564 to 33 ms, `status` 624 to 37, `health status` 596 to 71, `sessions list` 619 to 94, `memory search` 717 to 117, `flow status` 664 to 175, `gdgraph affected` 804 to 226, `wiki ask` 1,086 to 351, `flow list` 1,409 to 858. MCP initialize 637 to 206 ms wall, RSS 129 to 72 MB. Output matched on 20 commands.
- **Prototype:** each static `import { x } from "./commands/y"` became `const x = (...a) => import("./commands/y").then((m) => m.x(...a))`. A real fix needs types and care with synchronous help printers and import-time registrations. The test suite was not run on it. Minify alone gave nothing; bytecode did not build with the current entry.
- **Overlap:** #1829 (merged) and #1836 (open) route some commands to a small bundle. Re-measure on top of them first; the remaining gain is for all other commands. Check packaging, the compiled binary and the global install with a multi-file `dist`.

### Candidate 7: Impact evidence
- **Where:** `src/impact-evidence/provider.ts` calls `computeImpactEvidence` (`evidence.ts`) per file. Each call reloads the graph, runs git, walks the tree and reads about 2,900 test files (`findTestsByImportedTargets` in `src/testing/service.ts`). It is on by default and runs before the first edit of each file.
- **Measured** in this repository: 1 file 542 ms (locked) to 94 ms; 5 files 1,405 (locked) to 106; 10 files 2.6-4.6 s (unlocked) to 143; 20 files reach the 5 s timeout and lose the evidence, prototype 188 ms. The first cached call costs 300-375 ms. Evidence text was identical.
- **Fix:** share graph, freshness, tree listing and memory entries within one batch; cache each test file's imports by mtime and size. **Risk:** staleness.

### Candidate 8: Desktop review status polls
- **Where:** `SessionReviewActivity.tsx` (every 6 s) and `useReviewRuns.ts` (every 3 s) make the Rust side (`review.rs`) start a new `keryx` process, which makes one `gh` call.
- **Measured:** 1.21-1.48 s CPU per poll with `dist/cli.js`, 0.66-0.80 s with a compiled binary (7 runs each). 10 polls a minute with a running review card, 30 with its PR panel open (one 60 s run each, mocked host). The same read in a warm process took about 7 ms.
- **Guess:** 13x (compiled) to 25x from serving it over the window's running ACP process. Not prototyped. Watch the GitHub account binding, SSH projects and older CLIs. Candidate 6 would shrink this one, so do that first.
- **Trap:** reading the status of a seeded, queued review attempt starts a real review worker. Use a sandboxed HOME, no credentials and a fake `gh`.

### Candidate 9: Hub control actions
- **Where:** `dispatchCommands` and `expiringCommands` in `src/hub/remote-v2/storage.ts`, and the controller route in `src/hub/remote-v2/index.ts`, which loads every command of a session. Finished commands are never deleted.
- **Measured** (locked, 15 iterations), CPU per lease renewal at 0 / 2k / 10k / 40k finished commands: 7 / 67 / 319 / 1,310 ms to about 5-7 ms. Heartbeat at 10k: 56 to 0.7 ms.
- **Realistic size:** a browser holding control added 3 commands a minute, so 10k is about 55 hours of chat. Team Hub is documented as beta.
- **Risk:** the queries decide delivery and expiry of commands. Compare old and new result sets on random states.

### Candidate 10: `wiki freshness`
- **Where:** `collectChanges` in `src/wiki/freshness/run.ts` runs `git show` up to twice per changed file; `src/review/layers.ts` calls it too.
- **Measured:** 23 files 519 to 188 ms, 131 to 5 git processes (locked). 156 files 4.3 s to 284 ms (locked). 622 files 12.0 s (single run) to 1.0 s. Reports were identical. The 156-file case reads 650 MB of committed review artifacts, which is specific to this repository.
- **Fix:** `git diff --raw --no-abbrev -z -M` for object ids, and one `git cat-file --batch` for the content that is needed.

### Candidate 11: Hub log quota
- **Where:** `src/hub/remote-v2/events.ts` calls `repo.runLogBytes(run.runId)` for every log event.
- **Measured** (locked), CPU per event at 1k / 3k / 6k events: 1.34 / 3.85 / 8.89 ms to about 0.5-0.6. Under 10x below about 5k events.
- **Fix:** keep a byte counter on the run row, filled from the sum when absent. It must reproduce the exact quota boundary.

### Candidate 12: Desktop sidebar
- **Where:** `SessionView.tsx` passes new arrays and callbacks on each render, which defeats `memo` in `SessionSidebar.tsx`; dates are formatted per row (`format.ts`, `dayBucket` in `sessionGroups.ts`).
- **Measured**, script ms per render at 5x CPU throttle (n=5): 20 sessions 26 to 16, 50: 45 to 15, 100: 64 to 14, 500: 526 to 18. Sessions auto-archive after 4 days, so 20-100 is the likely range: 2-4x.
- **Fix:** `useMemo` for the titled sessions, reuse unchanged marks, and stable callbacks through a ref. Relative times then need a timer. The prototype type-checks; UI tests were not run.

### Candidate 13: Hub GETs
- **Where:** `src/hub/remote-v2/read-model.ts` calls `store.load()` to check project scope, and history pages load all messages.
- **Measured:** run GET at 1 / 5 / 20 MB of state 2.1 / 7.4 / 36 ms (unlocked) to 0.3-0.4 (locked). History page at 20k messages 39 to 0.7 ms. Realistic state size is not known.
- Related: the shared-terminal page refetches its whole body every second (67-718 MB an hour before compression for 19-223 KB bodies); an ETag prototype cut that to about 1 MB an hour while nothing changed.

### Candidate 14: Shell sidebar polls
`external-diff-sidebar.ts`, `decisions-surface.ts` (up to five full report loads) and `approvals-sidebar.ts` re-read whole stores every 3-5 s. An idle shell went from 15.7 to 63.6 ms/s CPU at 1,500 records of each kind (single unlocked runs). `src/tui/trigger-ledger.ts` already has a stat gate to copy.

### Candidate 15: Assistant inbox
`recoverPending` in `src/assistant/broker.ts` checks every request ever made, about three times per one-second tick with Telegram connected. The scan alone costs 11.7 ms per tick at 1,000 closed requests and 49.7 ms at 5,000 (locked); a whole daemon tick measured 138 ms at 5,000 and the gap was not explained. One directory listing gives 3-5x, a cache more, with some risk of showing a new card late. No evidence that users reach the size where it matters.

## 4. Prototypes worth reusing

### 4a. Security findings (applies to `main` at `a39d54b9`)

In `src/security/redact.ts`, before `locationFor`:

```ts
// One index per decision: line starts and spans sorted by start, so each finding
// costs O(log n) instead of a rescan of the text and of every match.
export interface FindingIndex { newlines: number[]; spans: DetectorMatch[]; maxEnd: number[] }
export function buildFindingIndex(content: string, matches: DetectorMatch[]): FindingIndex {
  const newlines: number[] = [];
  for (let i = content.indexOf("\n"); i !== -1; i = content.indexOf("\n", i + 1)) newlines.push(i);
  const spans = [...matches].sort((a, b) => a.start - b.start);
  const maxEnd: number[] = [];
  let furthest = -1;
  for (const span of spans) maxEnd.push((furthest = Math.max(furthest, span.end)));
  return { newlines, spans, maxEnd };
}
function countBelow(size: number, at: (i: number) => number, value: number): number {
  let low = 0, high = size;
  while (low < high) { const mid = (low + high) >> 1; if (at(mid) < value) low = mid + 1; else high = mid; }
  return low;
}
export function spansNear(index: FindingIndex, target: DetectorMatch): DetectorMatch[] {
  const winStart = Math.max(0, target.start - PREVIEW_WINDOW);
  const winEnd = target.end + PREVIEW_WINDOW;
  const near: DetectorMatch[] = [];
  for (let i = countBelow(index.spans.length, (k) => index.spans[k]!.start, winEnd) - 1; i >= 0 && index.maxEnd[i]! > winStart; i -= 1) near.push(index.spans[i]!);
  return near.reverse();
}
export function locationAt(index: FindingIndex, match: DetectorMatch): SecurityLocation {
  const before = countBelow(index.newlines.length, (k) => index.newlines[k]!, match.start);
  return { line: before + 1, column: match.start - (before === 0 ? -1 : index.newlines[before - 1]!), start: match.start, end: match.end };
}
```

In `src/security/resolve.ts`: add `index?: FindingIndex` to the options of `buildFinding`; use `opts.index ? spansNear(opts.index, match) : opts.allMatches ?? [match]` for the preview and `opts.index ? locationAt(opts.index, match) : locationFor(opts.content, match)` for the location; in the function that maps `opts.matches` to findings, build the index once and pass it instead of `allMatches`.

Before a PR: compare old and new findings on overlapping, nested, zero-mask and adjacent matches, text without newlines and CRLF, and add a test that counts work, not time.

### 4b. Hub web timeline

A working replacement for `appendRunPage`. Its output was identical to the current function at 250 to 10,000 events. It is written compactly; make it readable before a PR. It leans on `localSeq` being unique and events being immutable.

```ts
const enc = new TextEncoder(), memo = new WeakMap<object, number>();
const sz = (e: RunEvent) => { let n = memo.get(e); if (n === undefined) { n = enc.encode(JSON.stringify(e)).length; memo.set(e, n); } return n; };
export function appendRunPage(previous: Timeline, page: RunEventPage): Timeline {
  const seen = new Map(previous.events.map(e => [e.localSeq, e]));
  let events = [...previous.events]; let conflict = previous.conflict, gap = previous.gap || !!page.gap;
  for (const e of page.events) {
    const old = seen.get(e.localSeq);
    if (old) { if (JSON.stringify(old) !== JSON.stringify(e)) conflict = true; continue; }
    if (e.localSeq <= previous.cursor) continue;
    events.push(e); seen.set(e.localSeq, e);
  }
  events.sort((a, b) => a.localSeq - b.localSeq);
  let overflow = previous.overflow;
  let bytes = 2 + Math.max(0, events.length - 1); for (const e of events) bytes += sz(e);
  let count = events.length; const drop = new Set<number>();
  const del = (i: number) => { drop.add(i); bytes -= sz(events[i]!) + (count > 1 ? 1 : 0); count--; gap = true; };
  for (let i = 0; i < events.length && bytes > TIMELINE_BYTES; i++) { const k = events[i]!.kind; if (k === 'log' || k === 'log-gap') del(i); }
  let last = -1; events.forEach((e, i) => { if (e.kind === 'state') last = i; });
  for (let i = 0; i < last && bytes > TIMELINE_BYTES; i++) if (events[i]!.kind === 'state') del(i);
  if (bytes > TIMELINE_BYTES) overflow = true;
  if (overflow) { for (let i = 0; i < events.length && bytes > TIMELINE_BYTES; i++) if (!drop.has(i)) del(i); gap = true; }
  if (drop.size) events = events.filter((_, i) => !drop.has(i));
  return { events, cursor: conflict ? previous.cursor : Math.max(previous.cursor, page.cursor), gap, overflow, conflict };
}
```

### 4c. Hub command queries

Indexes used by the prototype (`remote_command` in `src/hub/remote-v2/storage.ts`; `ENDED_COMMANDS_SQL` already exists there):

```sql
CREATE INDEX IF NOT EXISTS remote_command_status ON remote_command(json_extract(body,'$.status'),json_extract(body,'$.envelope.expiresAt'));
CREATE INDEX IF NOT EXISTS remote_command_open ON remote_command(machineId,seq) WHERE COALESCE(json_extract(body,'$.capacityReleased'),0)=0 AND COALESCE(json_extract(body,'$.status'),'unknown') NOT IN <ENDED_COMMANDS_SQL>;
CREATE INDEX IF NOT EXISTS remote_command_claims ON remote_command(sessionId,seq) WHERE json_extract(body,'$.envelope.kind')='claim-controller' AND json_extract(body,'$.status')='applied';
```

- `dispatchCommands`: replace the single `OR` condition with `id IN (SELECT ... status='pending' UNION SELECT ... status IN ('unknown','expired-unconfirmed') ... UNION SELECT ... id IN (<commands pending on sessions>) ...)`, keeping every other condition and the ORDER BY.
- `expiringCommands`: add `status IN ('pending','received','admitted')` as the first condition so the first index is usable.
- Controller route: iterate only applied `claim-controller` commands of the session, newest first, instead of loading all commands.

## 5. Setting up and measuring

```
git worktree add <dir> origin/main && cd <dir> && bun install --frozen-lockfile   # also builds dist/
```

Read `.metaproject/index.md` in each worktree first (CLAUDE.md requires it). Keep a second worktree at the old commit as "before". Interleave before and after runs, take the median of five or more, and prefer CPU time and counts of reads, bytes and processes to wall time. Output hashes must match before and after.

`bench-findings.ts` (candidate 4), run as `bun bench-findings.ts <absolute repo root> 1000,3000,6000`:

```ts
const [root, sizes = "1000,3000,6000"] = process.argv.slice(2);
const { createSecurityService } = await import(root + "/src/security/service.ts");
const service = createSecurityService(process.cwd());
for (const n of sizes.split(",").map(Number)) {
  const text = Array.from({ length: n }, (_, i) =>
    `10.${i % 250}.${(i >> 8) % 250}.${(i * 7) % 250} - - [26/Dec/2026:10:00:00] "GET /page/${i} HTTP/1.1" 200 ${i}`).join("\n");
  const cpu: number[] = [];
  let result: any;
  for (let k = 0; k < 3; k++) {
    const from = process.cpuUsage();
    result = await service.redact(text);
    const used = process.cpuUsage(from);
    cpu.push((used.user + used.system) / 1000);
  }
  const hash = Bun.hash(result.redacted + JSON.stringify(result.findings.map((f: any) => [f.id, f.location, f.action, f.redactedPreview])));
  console.log(n, "lines", result.findings.length, "findings", cpu.sort((a, b) => a - b)[1]!.toFixed(0), "ms CPU", hash.toString(16));
}
```

Result here: before 261 / 1,478 / 5,496 ms, prototype 120 / 249 / 380 ms, same hashes.

`bench-timeline.ts` (candidate 5), run as `bun bench-timeline.ts <absolute repo root> 500,1000,2000`:

```ts
const [root, sizes = "500,1000,2000"] = process.argv.slice(2);
const { appendRunPage, emptyTimeline } = await import(root + "/apps/hub-web/src/features/remote/run-timeline.ts");
const id = "00000000-0000-4000-8000-000000000000";
const event = (q: number) => ({ runId: id, projectId: id, checkoutId: "checkout", sessionId: id, turnId: id, localSeq: q, observedAt: "2026-12-26T00:00:00.000Z",
  ...(q % 400 === 0 ? { kind: "state", state: "running" } : { kind: "log", stream: "assistant", text: `word${q} and more ж` }) });
for (const n of sizes.split(",").map(Number)) {
  const ms: number[] = [];
  let timeline: any;
  for (let k = 0; k < 5; k++) {
    timeline = emptyTimeline();
    const pages = Array.from({ length: Math.ceil(n / 500) }, (_, p) => Array.from({ length: Math.min(500, n - p * 500) }, (_, j) => event(p * 500 + j + 1)));
    const from = performance.now();
    for (const events of pages) timeline = appendRunPage(timeline, { events, cursor: events.at(-1)!.localSeq, gap: null });
    ms.push(performance.now() - from);
  }
  console.log(n, "events", ms.sort((a, b) => a - b)[2]!.toFixed(1), "ms to open", Bun.hash(JSON.stringify(timeline)).toString(16));
}
```

Result here: before 1.7 / 110 / 489 ms, prototype 0.7 / 1.6 / 2.9 ms, same hashes.

Rebuilding the other benchmarks:

- **Session save (#1840):** build an archive of N rounds (an assistant message with one tool call, then a 5 KB tool result), call `createSession` and `persistHistory(handle, archive.slice(-24), { archive })` with a scratch `dataDir`, append one round and time the next save.
- **Session listing (#1842):** save 20 sessions of 0.05-4 MB the same way, hard-link copies up to N under new UUID directory names, time `listSessions(cwd, dataDir)`, and read bytes from `/proc/self/io`. Delete `preservation/SUMMARY` files to imitate an old store.
- **Streaming (#1841):** run `keryx shell` in a pty against a local fake OpenAI-compatible server that streams one fenced block at a fixed delta rate; measure process CPU and the time from the last delta to the finished screen.
- **CLI startup:** user plus system time of `dist/cli.js <command>`, started with the flags from its shebang line. Plain `bun dist/cli.js` re-executes itself and doubles the cost.
- **Impact evidence:** call the provider from `createImpactEvidenceProvider` with `toolName: "apply_patch"` and k graph-known files, in a clone with a built graph, after deleting `.metaproject/data/security/impact-evidence`.

## 6. Traps

- Set `HOME` and `XDG_*` in the environment that **starts** the process. Bun's `homedir()` ignores later changes, and one investigation wrote fixtures into the real Keryx data directory that way.
- Check for an inherited `BUN_OPTIONS=--smol`; it skews Bun benchmarks. Unset it.
- On a small machine, parallel benchmarks disturb each other. Put a shared lock (`flock <file> <command>`) around timed runs, keep each under a minute, and use `timeout -k 2`, because a plain `timeout` did not stop one run.
- `tsc` peaks at about 3 GB. Run one at a time.
- These tests failed in a container running as root, with and without the changes, and pass in CI: "native runtime stop awaits its supervised process group", "native run-scope stop leaves another run's ... job running", "a moved entry that could not be given its name back is not deleted" (`src/session/sync/outbox.test.ts`), and, in one run, one test in `bridge.network.test.ts`.
- Do not disable git hooks to commit. No active hooks were found in the worktrees used here.
- `ctx rg` writes logs under `.metaproject/data` in the checkout it runs in.
- Some CPU profiles miss the re-executed child process of the CLI. Profile the source entry or the function instead.

## 7. Ruled out

Measured, with no realistic 10x win:

- **Network and agent loop:** request building (37 ms CPU for an 8.6 MB body), normal SSE parsing, slow links (within 2% of plain fetch), connection reuse (one connection for 176 requests), process spawn (10 ms), output capture. A dropped connection recovers in about 1-6 s, nearly all deliberate backoff. A connection that goes silent without closing waits for the 120 s idle limit; that is a policy choice, not a speed problem.
- **Read-only tools run one after another:** parallel runs could gain at most the batch size, and only for slow reads.
- **TUI:** keypress, scroll, resize and tool cards stay at about 7 ms or less with 5,000 entries, because at most 256 are mounted. An idle shell uses under 2% of a core.
- **CLI at scale:** graph queries at 20,000 files take 1.1-1.3 s, almost all startup. Flow, health and governance commands stay at or under 3 s with 2,000 flows.
- **`memory check`** is quadratic (38 s at 2,000 entries), but this repository has about 63.
- **`review ingest`** starts about one git process per finding, but 200 findings add only about 0.4 s.
- **Append-only session archive:** a save still rewrites the history (20 MB written at an 8 MB archive), but with #1840 it takes about 0.1 s at that size. High risk for the gain.
- **`content-visibility` for the Desktop transcript:** about 1.2x.
- **Freezing 24-line pieces while streaming:** replaced by the simpler pacing in #1841.
- **Comparing file times for session summaries:** unsafe after a crash; replaced by the content id in #1842.

Not measured: OS sandbox overhead, `src/mcp-client`, most of `src/acp`, scheduler, triggers, intake, sync, `src/metrics` aggregation, long-run memory growth of the shell and daemon, reconnect storms (code reading only), the real Desktop window, embeddings, fan-out to many Hub browsers, `health run` in detail, macOS and Windows.

## 8. Questions for the owner

1. The three commits have the author name "Claude", taken from the machine's git configuration. The messages carry no attribution lines. Is that author acceptable under conduct rule 1, or should the commits be re-authored before merge?
2. Is 76-85 MB more peak memory acceptable for #1840, or should the untraced part be explained first?
3. Is the behaviour change in #1842 acceptable (a listing no longer notices a same-size damaged generation)?
4. How large are real session stores, and how often do users run commands with thousands of IP or email matches? Those answers decide how much #1842 and candidate 4 matter in practice.

## 9. Recommended next steps

1. Check CI on #1841 (macOS job) and #1842. Fix real failures only.
2. Get the owner's answers to questions 1-3. When #1840 or #1842 merges, re-run the session tests on the other.
3. Build candidate 4 from the prototype in 4a.
4. Build candidate 5 from the prototype in 4b, and measure it in a real browser with a throttled CPU.
5. After #1836 is settled, re-measure and design candidate 6.
6. Then candidate 7, and candidate 9 if Hub use justifies it.
