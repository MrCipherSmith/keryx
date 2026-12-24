// Test preload: no test run touches the developer's real user-global config.
//
// `keryx init` registers the project it initializes in the user-global project
// registry (flow 127), which `keryxConfigDir` resolves from `XDG_DATA_HOME` on
// Unix and `APPDATA` on Windows. Most tests that drive `initCommand` never
// redirect either, so the registration landed in `~/.local/share/keryx`.
//
// Measured, not theorised: a review of PR #216 found 1006 entries in the real
// registry on this machine, every one a `/tmp/…` fixture path from a past
// `bun test`, and the count grew by one on each further run. The same exposure
// covers `auth.json` — a test that saved an API key would write it into the
// developer's real credential file, at 0600, indistinguishable from a real one.
//
// This is fixed HERE rather than per test file for one reason: the reach is not
// visible in a test's own source. `modules.test.ts` never mentions `init`, but
// `keryx modules enable` calls `initCommand`, so it registered a project too.
// Any guard that scans test sources for a call misses that path; redirecting the
// resolver before any test module loads does not.
//
// A test that wants its own isolated directory still sets `XDG_DATA_HOME`
// itself and overrides this. A test that deliberately exercises the
// un-redirected resolver deletes the variable, which `config-dir.test.ts` does.
//
// Wired through `bunfig.toml` `[test].preload`.

import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Canonicalise the temp directory before anything builds a path from it.
//
// On macOS `$TMPDIR` is `/var/folders/…`, a symlink to `/private/var/folders/…`.
// Tests build fixture paths from `os.tmpdir()`, while the product canonicalises
// (`process.cwd()` after `chdir`, `realpathSync.native`, git's absolute paths),
// so string comparisons disagree. `os.tmpdir()` re-reads the env var on every
// call, so fixing the variable fixes every `mkdtemp(tmpdir())` in the suite.
// A no-op on Linux, where the temp directory is not a symlink.
try {
  process.env.TMPDIR = realpathSync(tmpdir());
} catch {
  // An unresolvable tmpdir keeps whatever the environment gave us.
}

// Give the whole run ONE temp directory, removed when the run ends.
//
// Over a thousand test files build fixtures with `mkdtemp(tmpdir())`, and many never remove them: one developer
// machine held about 150 000 leftover `keryx-*` entries, all less than a week old. `os.tmpdir()` re-reads the
// variable, so pointing it at a per-run directory contains every fixture, including those of tests not written yet.
//
// `test-preload-hooks.ts` removes the directory in a global `afterAll`; it lives there because this file is also
// imported outside the test runner. A run that dies first (a kill, `--bail`) is swept by a later one, below.
//
// The name is short on purpose: a unix socket path is limited to 104 bytes on macOS, and `$TMPDIR` takes 56.
// A `bun test` or a script started by a test inherits the directory and does not nest or remove one of its own.
const RUN_PREFIX = "kt-";
const OWNER_FILE = ".keryx-test-owner";
const tempBase = tmpdir();
const inheritedRun = process.env.KERYX_TEST_TMP_ROOT;
const insideInheritedRun =
  inheritedRun !== undefined &&
  existsSync(inheritedRun) &&
  (tempBase === inheritedRun || tempBase.startsWith(inheritedRun + path.sep));
if (!insideInheritedRun) {
  const runRoot = mkdtempSync(path.join(tempBase, RUN_PREFIX));
  writeFileSync(path.join(runRoot, OWNER_FILE), String(process.pid));
  process.env.KERYX_TEST_TMP_ROOT = runRoot;
  process.env.KERYX_TEST_TMP_OWNER = String(process.pid);
  process.env.TMPDIR = runRoot;
  if (process.platform === "win32") {
    process.env.TEMP = runRoot;
    process.env.TMP = runRoot;
  }
}

const root = mkdtempSync(path.join(tmpdir(), "keryx-test-config-"));
process.env.XDG_DATA_HOME = root;
process.env.APPDATA = root;
// The decisions journal keeps its arm salt under `$XDG_CONFIG_HOME/keryx` (flow 400): same temp root, so no test reads or writes ~/.config.
process.env.XDG_CONFIG_HOME = root;
// Published through the ENVIRONMENT, not as a module export, and that is
// load-bearing. The guard in `test-preload.test.ts` originally imported this
// module to read the root — which executed it, set the variables, and passed
// whether or not `bunfig.toml` still wired the preload. Removing the wiring was
// mutation-checked and produced no failure at all: a guard that could not fail.
// An env var is only present if something actually ran this file first.
process.env.KERYX_TEST_CONFIG_ROOT = root;

// The decisions journal asks for an optional reason on a deterministic third of the questions, chosen from a
// hash of the per-repository salt (flow 400). The salt is random per fixture, so a test that expects "a followed
// recommendation shows no prompt" would fail one run in three. Off by default here; a test of the subsample
// itself deletes the variable (src/decisions/reasons.test.ts) and picks its draw with the `salt` and `seq` seams.
if (process.env.KERYX_DECISIONS_REASON_SUBSAMPLE === undefined) {
  process.env.KERYX_DECISIONS_REASON_SUBSAMPLE = "off";
}

// Default the lifecycle-hook runtime OFF for every test (flow 306, W6, T16).
//
// `buildShellHookRuntime`/`buildRemoteHookRuntime`/ACP's hook wiring spawn the
// built-in gate hooks (ctx-guard, the two security scans) as real `keryx …`
// commands, resolved from the running process's own entry. Under `bun test`
// that entry is the test runner, not keryx — so an integration test that
// builds a real shell/ACP/serve dependency graph without explicitly turning
// hooks off got a crashing spawn, which the runtime (correctly, on its own
// terms) treats as fail-closed: every PreToolUse/UserPromptSubmit denied,
// every prompt and tool call refused.
//
// The overwhelming majority of tests inject a fake `HookRuntime` directly (or
// never touch the hook-wiring seam at all) and have no opinion about
// `KERYX_HOOKS`; defaulting it to `"off"` here matches what those tests
// already assume. A test that deliberately exercises the real runtime sets
// `KERYX_HOOKS` itself (to `"off"` explicitly for its off-path assertions, or
// deletes/overrides it around the real-runtime path it wants to test) — this
// only fills in the default when the test leaves the variable untouched.
if (process.env.KERYX_HOOKS === undefined) {
  process.env.KERYX_HOOKS = "off";
}

// `keryx review start|attach|ingest` of a pull request target asks `gh pr view` for the PR's own base (flow 460). A test that
// reaches it without the `prBase` seam would run a real `gh` against GitHub (up to 15 s offline); off by default here. A test of
// the real reader sets `KERYX_REVIEW_PR_BASE` to something else around a stand-in `gh` on PATH (src/commands/review-pr-base.test.ts).
if (process.env.KERYX_REVIEW_PR_BASE === undefined) {
  process.env.KERYX_REVIEW_PR_BASE = "off";
}

// The session sync client (flow 531) is OFF for every test. `keryx shell` and `keryx acp` start a sender that drains the
// outbox of the data directory and uploads to the Team Hub the checkout is bound to; a test that runs either command
// without redirecting the data directory would drain the developer's real outbox. Tests of the sender itself pass their
// own `env`, which the switch is read from, so they are not affected.
if (process.env.KERYX_SESSION_SYNC === undefined) {
  process.env.KERYX_SESSION_SYNC = "off";
}

// Sweep the run directories of earlier runs that never reached their `afterAll`.
//
// Only a directory that carries the owner file is ours. It goes when its process is gone AND nothing was added to it
// for an hour: the age covers a temp directory shared between containers, where another run's process is not visible.
const STALE_MS = 60 * 60 * 1_000;

function processIsGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // EPERM means the process exists and belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

if (!insideInheritedRun) {
  try {
    const now = Date.now();
    for (const entry of readdirSync(tempBase, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith(RUN_PREFIX)) {
        continue;
      }
      const candidate = path.join(tempBase, entry.name);
      try {
        const owner = Number.parseInt(readFileSync(path.join(candidate, OWNER_FILE), "utf8"), 10);
        if (owner > 0 && processIsGone(owner) && now - statSync(candidate).mtimeMs > STALE_MS) {
          rmSync(candidate, { recursive: true, force: true });
        }
      } catch {
        // Not a run directory, already gone, or not ours to remove.
      }
    }
  } catch {
    // An unreadable tmpdir is not worth failing a test run over.
  }
}
