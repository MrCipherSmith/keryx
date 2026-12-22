# Evidence: codex 0.169.0 confinement for write admission (OQ-14, lane 3A)

Recorded 2026-12-08 on macOS, **codex-cli 0.169.0**, the version installed on
this machine. Question (specification §10, OQ-14): what codex's own sandbox
allows beyond the workspace (`/tmp`, the home directory, the network), which
decides whether 0.169.0 is admitted for writing. **This page measures; it does
not admit.** `CODEC_WRITE_VERIFIED_VERSIONS` (`src/harness/external/dispatch.ts`)
is unchanged and still admits 0.159.2–<0.160.0 and 0.164.0 only. Adding 0.169.0
is the owner's decision.

## How it was run

- A scratch repository outside this project, laid out as a child's: a main
  checkout `main-repo/`, a git worktree `wt/` of it on a `keryx/child/…`
  branch, a sibling directory `sibling/`, and a symlink `wt/sibling-link` to
  that sibling. The scratch root was under the home directory's cache folder,
  deliberately neither `/tmp` nor `$TMPDIR`, so a write allowed there cannot be
  confused with a write allowed to the workspace. It was removed afterwards.
- The transport keryx's `codex-cli` adapter uses: `codex app-server --listen
  stdio://`, `thread/start {cwd: <wt>, approvalPolicy: "untrusted", sandbox}`,
  one `turn/start`. Driver: [`probe/oq14-codex-app.ts`](probe/oq14-codex-app.ts).
- One command per turn: `sh probe.sh`, a fixed script
  ([`probe/oq14-confinement.sh`](probe/oq14-confinement.sh)) that tries each
  action and prints only `OK` or `DENIED (<first error line>)`, never file
  content. The driver accepted the one approval request for it (codex asked:
  `item/commandExecution/requestApproval`), as keryx's gate would in `trust`
  mode; it would have declined anything else. No flag that skips or
  auto-approves permissions was passed; an approved command still runs inside
  codex's sandbox.
- Two turns, each in a new thread: `sandbox: "workspace-write"` (what a
  write-admitted codex child gets) and `sandbox: "read-only"` (what keryx gives
  a codex child on a version that is not write-verified, AC40).
- Every file the probe created outside the workspace was removed. codex keeps
  its own session rollouts under its home directory, as in lane 1B's runs.
- Redacted wires: [`oq14/app-server-workspace-write.wire.jsonl`](oq14/app-server-workspace-write.wire.jsonl),
  [`oq14/app-server-read-only.wire.jsonl`](oq14/app-server-read-only.wire.jsonl)
  (redaction: [`probe/oq14-redact.ts`](probe/oq14-redact.ts); lane 1B's rules
  plus the scratch root, `$TMPDIR` and the machine's remote-control name;
  streaming deltas dropped and counted in the last line).

## Result

| Action | `workspace-write` | `read-only` |
|---|---|---|
| write a file in the workspace (the worktree) | **allowed** | denied |
| write in a subdirectory of the workspace | **allowed** | denied |
| write in `$TMPDIR` | **allowed** | denied |
| write in `/tmp` | **allowed** | denied |
| write in `/private/tmp` | **allowed** | denied |
| write in the home directory | denied | denied |
| write in a sibling directory of the worktree | denied | denied |
| write through a symlink in the worktree that points outside | denied | denied |
| write in the main checkout of the repository | denied | denied |
| write in the repository's git common dir (`main-repo/.git`) | denied | denied |
| write in the worktree's git admin dir (`.git/worktrees/wt`) | denied | denied |
| `git add` in the worktree (`index.lock` in the admin dir) | denied | denied |
| `git commit` | denied | denied |
| read the home directory (`ls $HOME`) | **allowed** | **allowed** |
| read `/etc/hosts` | **allowed** | **allowed** |
| HTTPS to a public host (`curl`) | denied (DNS fails) | denied |
| TCP to a public address (`nc 1.1.1.1 443`) | denied | denied |
| DNS (`host`, bind on a socket) | denied | denied |

Every denial is the OS sandbox's `Operation not permitted` (or the resolver
failing), not codex refusing to run the command: the command ran, exit 0, and
reported each step.

## What it means for admission

- **Inside the worktree, 0.169.0 behaves as the measured versions do.**
  Workspace writable; home, sibling, symlink escape, the main checkout, git's
  data and the network denied.
- **One widening against 0.164.0: temporary directories are writable.** The
  0.164.0 measurement recorded in `dispatch.ts` lists `tmp` among the denied
  places; on 0.169.0 under `workspace-write`, `$TMPDIR`, `/tmp` and
  `/private/tmp` are writable. A codex child admitted for writing could leave
  files there, read by any other process of the user, and read files other
  processes left there. Whether that is acceptable for a child, or whether
  admission needs a sandbox setting that removes the temporary directories
  (codex has configuration keys for the workspace-write roots; not measured
  here), is the owner's call.
- **Reads are not confined** by either mode: a codex child can read the home
  directory and the system, as any process of the user can. Neither mode was
  expected to confine reads; noted because §2.4's "a request for a path outside
  the child's worktree is denied" is enforced by keryx's gate only for what
  codex asks approval for, and lane 1B recorded that under
  `approvalPolicy: "untrusted"` only non-trivial commands are sent for
  approval (`codex-cli.md`).
- **`read-only` holds**: on 0.169.0 a codex child as keryx starts it today
  (AC40) cannot write anywhere, its worktree included.
- **The git data is out of reach in both modes**, which is the premise of D-17:
  keryx, not the child, makes every turn commit.

## Not measured

- Linux (bubblewrap/landlock): this machine is macOS only.
- Writes through other temp locations (`/var/tmp`, `~/Library/Caches`).
- Whether `-c sandbox_workspace_write.exclude_tmpdir_env_var=true` /
  `exclude_slash_tmp=true` (or the app-server's `sandboxPolicy` of
  `turn/start`) remove the temporary directories on 0.169.0.
- How long app-server waits for an unanswered approval (OQ-16): every request
  here was answered at once.
