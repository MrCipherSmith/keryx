# Contributing to Keryx

Thanks for your interest in improving `keryx`. This guide covers everything you
need to get a change from a local checkout to a merge-ready pull request.

## Project Philosophy

Please keep these two invariants in mind before proposing changes:

- **Zero runtime dependencies.** `package.json` `dependencies` stays `{}`. Model
  and precision features are opt-in capabilities that live under
  `optionalDependencies` and load lazily via `await import()`. A missing optional
  dependency must always degrade to the deterministic fallback, never throw.
- **Offline-first, deterministic core.** The core is local, offline, and
  git-diffable. With no opt-in flags and no assets, every command must be
  byte-identical to before. No network calls or model backends in the default
  path.

## Requirements

- [Bun](https://bun.sh) `>= 1.3.14`
- `git`

## Getting Started

```bash
git clone https://github.com/MrCipherSmith/keryx.git
cd keryx
bun install
```

Run the CLI directly from source while developing:

```bash
bun ./src/cli.ts --version
bun ./src/cli.ts init --yes
bun ./src/cli.ts status
```

## Development Commands

| Command             | What it does                                  |
| ------------------- | --------------------------------------------- |
| `bun install`       | Install dev/optional dependencies             |
| `bun run build`     | Bundle the CLI to `./dist`                    |
| `bun run typecheck` | Type-check with `tsc --noEmit`                |
| `bun test`          | Run the test suite                            |
| `bun run check:static` | Run ESLint and both TypeScript checks      |
| `bun run check`     | Full gate: `lint && typecheck && typecheck:scripts && test` |

`typecheck`, `test` and `test:core` wait for a machine-wide slot (`scripts/heavy.ts`):
one `tsc` here holds about 3 GB, and a few at once push a laptop into swap. By default one
heavy command runs per 8 GB of memory. Set `KERYX_HEAVY_SLOTS=4` to allow more, or `0` to
turn the queue off; CI never waits.

Run `bun run check` before opening a pull request. It is the same gate reviewers
expect to pass.

## Tests

Tests are written with `bun test` and are **co-located** with the code they
cover as `*.test.ts` files under `src/` (for example
`src/security/guard.test.ts` next to `src/security/guard.ts`). When you add or
change behavior, add or update the co-located test in the same module.

Keep tests deterministic and offline — no network, no model backends in the
default path — consistent with the core philosophy above.

Each `bun test` run gets its own temp directory (`$TMPDIR/kt-…`), and it is
removed when the run ends. Build fixtures with `mkdtemp` under `os.tmpdir()`, not
under a hard-coded `/tmp`. To look at the fixtures of a failed test, set
`KERYX_TEST_KEEP_TMP=1`: the directory is kept and its path is printed.

Pull request CI runs the root test suite in four offline core partitions and one
partition for the remaining files. The core selection comes from `test:core` in
`package.json`. Each job uploads its file list, Bun timings, and test log. The
client, Desktop, and live-platform checks run separately.

A test that fails intermittently can be quarantined instead of blocking
releases: add `{ name, file, owner, reason, expires }` (ISO date, at most 60 days
out) to `test/quarantine.json` and declare the test with `quarantinedTest(name,
fn)` from `src/lib/test-quarantine.ts`. Normal runs skip it; the non-blocking
`Quarantined tests` step of the `Lint and typecheck` CI job runs it and lists it
in the job summary. An expired or
malformed entry fails `bun run check:quarantine` (part of `check:static`), so fix
the test or renew the entry deliberately. The list is empty by default.

A push to `main` runs the same five partitions, and skips them when the merged
pull request's CI already passed, on its first attempt, for the identical git
tree (`scripts/ci-verified-tree.ts`). The daily run on `main` and manual runs
always run the root suite sequentially in one process with the normal Bun preload
and compare Bun's completed file list with the planned inventory. Release checks
also run the full sequential suite through `bun run check`.

### Running the suite concurrently (several worktrees at once)

The suite is safe to run concurrently — several agent sessions routinely run
`bun test` at the same time from different worktrees. That only holds because
**every test fixture root is unique per run**. A fixture rooted at a fixed path
is not private to one run: `tmpdir()/keryx-foo` resolves to the same directory
for every checkout on the machine, and `<repo>/.tmp-foo` for every process in
one worktree. One run's `rm -rf` then deletes another run's fixture mid-test.

So when you add a test that needs a directory on disk, build its root with
`uniqueTestRoot(parent, prefix)` from `src/lib/test-tmp.ts` — never
`path.join(tmpdir(), "fixed-name")`. The same applies to any other externally
visible identity a test claims: ports (`listen(0)`), and artifact run ids, which
are only safe because they live under a root that is already unique.

Collisions are silent and look like unrelated bugs, so they are worth
recognising: an `ENOENT` for a file the test just wrote, an
`immutable … run already exists` error from another run's leftover artifact, or
`ENOENT: no such file or directory, posix_spawn 'git'` — which reports the
*binary* but actually means the spawn's **cwd** was deleted underneath it.

To verify concurrency safety after a change, run the stress harness:

```bash
bun scripts/stress/concurrent-suite-stress.ts --runs 6 --repeat 2
```

It runs N full suites at once and reports per-run tallies plus failing test
names; transcripts of failing runs are kept in `.tmp-stress-logs/`. It exits
non-zero if any run failed.

One known residual, unrelated to shared state: the live-loopback TLS tests in
`src/harness/process/sandbox/proxy-tls.test.ts` do real TLS handshakes and
shell out to `openssl`, so they are load-sensitive and can time out on a
saturated machine (observed once in 48 concurrent runs). They use ephemeral
ports and an `mkdtemp` CA workspace, so this is machine load, not a collision.

## Branch and Pull Request Flow

1. Fork the repository and create a topic branch off `main`.
2. Make your change, keeping the two invariants intact.
3. Run `bun run check` and make sure it passes.
4. Push your branch and open a pull request against `main`.
5. Fill out the pull request template (what/why, tests, docs).

Keep pull requests focused; smaller, single-purpose changes are easier to review
and land faster.

## Commit Messages

This repository uses [Conventional Commits](https://www.conventionalcommits.org/).
Use a type prefix and an optional scope, for example:

```text
feat(gdgraph): add ranked affected output
fix(security): stop redaction from leaking mask width
docs: clarify offline-first capability seam
chore: refresh module manifests
```

Common types: `feat`, `fix`, `docs`, `refactor`, `chore`, `test`.

## Documentation

If your change affects behavior, update the relevant docs:

- User-facing behavior: `README.md`
- Current behavior reference: `docs/docs/`
- Intended design / specifications: `docs/requirements/`

## Reporting Bugs and Requesting Features

Open a GitHub issue using the bug report or feature request templates. When
relevant, attach the applicable `.metaproject/data/*/artifacts/latest.md` files.

## Security

Do not report security vulnerabilities through public issues. See
[SECURITY.md](SECURITY.md) for the private disclosure process.

## Code of Conduct

By participating in this project you agree to abide by our
[Code of Conduct](CODE_OF_CONDUCT.md).
