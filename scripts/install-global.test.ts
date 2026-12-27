// Flow 114 / AC4 — the testable half of open item O-4: `scripts/install.sh
// --global` produces a wrapper that actually runs the CLI.
//
// O-4's second clause split in two (flow 113): "the global install produces a
// working CLI" is testable and was deferred as an installer concern; "…launches
// the TUI" needs a pty CI does not have and stays open. This is the first half.
//
// ISOLATION — the whole point, because a global installer defaults to the
// developer's real home:
//   * KERYX_HOME / KERYX_BIN_DIR point at a fresh temp prefix, never ~/.keryx or
//     ~/.local/bin. Asserted below by checking the real paths are untouched.
//   * KERYX_REPO_URL points at a bare clone of THIS checkout, so the install
//     clones locally with no network to the published repository. KERYX_REF is a
//     throwaway branch in that bare repo.
//   * HOME is redirected too, so `install.sh`'s own `$HOME/.bun/bin/bun` /
//     `$HOME/.local/bin` fallbacks cannot reach the real home either.
//
// The suite skips cleanly, with a visible reason, when `git` is genuinely absent
// (install.sh requires it) — it does not silently pass.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, stat, access } from "node:fs/promises";
import { constants as FS } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const INSTALL_SH = join(REPO_ROOT, "scripts", "install.sh");
const INSTALL_REF = "keryx-install-global-test";

const hasGit = Bun.which("git") !== null;
const hasBun = Bun.which("bun") !== null || (await fileExists(join(homedir(), ".bun", "bin", "bun")));
/** install.sh needs both git (to clone) and bun (to install + run). */
const installable = hasGit && hasBun;
const guardedTest = test.skipIf(!installable);

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path, FS.F_OK);
    return true;
  } catch {
    return false;
  }
}

if (!installable) {
  const missing = [!hasGit ? "git" : undefined, !hasBun ? "bun" : undefined]
    .filter((value): value is string => value !== undefined)
    .join(" + ");
  // A visible reason, not a silent green: bun prints the skip, and this makes the
  // WHY explicit in the log next to it.
  console.warn(`[install-global.test] SKIPPED — install.sh prerequisite missing: ${missing}`);
}

let workspace: string;
let originGit: string;
let prefixHome: string;
let binDir: string;
let fakeHome: string;

/**
 * Budget for anything in this file that shells out to git or runs install.sh
 * (which itself runs `bun install` inside a fresh clone). Generous on purpose:
 * these steps are I/O- and contention-bound, so a tight bound produces a flake
 * that looks like a product bug — a SIGTERM'd git — rather than a slow fixture.
 *
 * 120 s was not generous enough, and that is measured rather than guessed: the
 * fixture clones this repository (bare) and installs into a temp prefix, which
 * took 131 s for the FILE on an otherwise idle, loaded-by-one-model machine —
 * and inside a full `bun run check` run (849 files competing for the same CPU)
 * the `beforeAll` hook hit the cap, which is how `bun run check` came back
 * `(fail) (unnamed) 120006ms: a beforeEach/afterEach hook timed out`. The
 * failure names no test and reads like an infrastructure fault, so the cap is
 * now five times the observed cost.
 */
const FIXTURE_TIMEOUT_MS = 600_000;

beforeAll(async () => {
  if (!installable) {
    return;
  }
  workspace = await mkdtemp(join(tmpdir(), "keryx-install-global-"));
  originGit = join(workspace, "origin.git");
  prefixHome = join(workspace, "prefix", "keryx");
  binDir = join(workspace, "bin");
  fakeHome = join(workspace, "home");

  // A bare local origin, on a throwaway ref, that install.sh clones from — so no
  // network reaches the published repository.
  //
  // It is built from a SNAPSHOT of HEAD's *tree* (`git archive` → fresh
  // single-commit repo), NOT by pushing REPO_ROOT's history. That is deliberate
  // and load-bearing: GitHub Actions (`actions/checkout@v4`) checks the repo out
  // as a SHALLOW clone by default, and `git push` from a shallow clone is
  // rejected with exit 128. The previous `git -C REPO_ROOT push … HEAD:…`
  // therefore failed silently on CI (its exit code was never checked), leaving
  // this origin empty, so install.sh's `git clone --branch` failed with 128 —
  // green locally (full history), red in CI (shallow). Snapshotting the tree
  // sidesteps history entirely, so shallow vs. full makes no difference, and a
  // real user (who clones GitHub's full history) was never affected. The steps
  // below use runOk so any future fixture breakage fails LOUDLY instead of
  // silently emptying the origin again.
  const snapshot = join(workspace, "snapshot");
  const snapshotTar = join(workspace, "snapshot.tar");
  await mkdir(snapshot, { recursive: true });

  await runOk(["git", "init", "--bare", "-b", INSTALL_REF, originGit]);
  await runOk(["git", "-C", REPO_ROOT, "archive", "--format=tar", "-o", snapshotTar, "HEAD"]);
  await runOk(["tar", "-xf", snapshotTar, "-C", snapshot]);
  await runOk(["git", "-c", `init.defaultBranch=${INSTALL_REF}`, "init", snapshot]);
  await runOk(["git", "-C", snapshot, "add", "-A"]);
  await runOk([
    "git",
    "-C",
    snapshot,
    "-c",
    "user.email=install-global-test@keryx.local",
    "-c",
    "user.name=keryx install-global test",
    "commit",
    "--quiet",
    "-m",
    "flow114 install-global test snapshot",
  ]);
  await runOk(["git", "-C", snapshot, "push", "--quiet", originGit, `HEAD:refs/heads/${INSTALL_REF}`]);
  // Bun's default hook timeout is 5s. This fixture shells out to git five times
  // (archive, init, add, commit, push) over the whole worktree, which fits well
  // under 5s on an idle machine and does NOT on a loaded one — the failure then
  // surfaces as a SIGTERM'd `git commit` (exit 143), which reads like a hung git
  // rather than a budget the fixture outgrew. Observed failing 5/5 on a busy
  // laptop while passing in CI and on an idle checkout.
}, FIXTURE_TIMEOUT_MS);

afterAll(async () => {
  if (workspace !== undefined) {
    await rm(workspace, { recursive: true, force: true });
  }
}, FIXTURE_TIMEOUT_MS);

interface Ran {
  exitCode: number;
  stdout: string;
  stderr: string;
}

async function run(argv: string[], opts?: { env?: Record<string, string>; cwd?: string }): Promise<Ran> {
  const proc = Bun.spawn(argv, {
    cwd: opts?.cwd ?? workspace,
    stdout: "pipe",
    stderr: "pipe",
    stdin: new Blob([""]),
    env: opts?.env ?? { PATH: process.env.PATH ?? "" },
  });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode: await proc.exited, stdout, stderr };
}

/**
 * Like {@link run} but throws — with the captured stderr/stdout — on a non-zero
 * exit. Used for fixture setup so a broken origin build (e.g. a `git push` that
 * fails on a shallow CI checkout) fails LOUDLY here instead of silently leaving
 * an empty origin that only surfaces later as an opaque install.sh exit 128.
 */
async function runOk(argv: string[], opts?: { env?: Record<string, string>; cwd?: string }): Promise<Ran> {
  const result = await run(argv, opts);
  if (result.exitCode !== 0) {
    throw new Error(
      `command failed (exit ${result.exitCode}): ${argv.join(" ")}\n` +
        `----- stderr -----\n${result.stderr}\n----- stdout -----\n${result.stdout}`,
    );
  }
  return result;
}

/** The env that pins install.sh to the temp prefix and the local origin. */
function installEnv(overrides?: Record<string, string>): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "",
    HOME: fakeHome,
    KERYX_HOME: prefixHome,
    KERYX_BIN_DIR: binDir,
    KERYX_REPO_URL: originGit,
    KERYX_REF: INSTALL_REF,
    ...overrides,
  };
}

// install.sh runs `bun install` inside the clone; 4 min keeps a slow-network
// dev machine safe while still failing rather than hanging forever.
const INSTALL_TIMEOUT_MS = 240_000;

guardedTest(
  "AC4: install.sh --global produces a wrapper that runs the CLI, in a temp prefix",
  async () => {
    const install = await run(["bash", INSTALL_SH, "--global"], { env: installEnv() });
    expect(install.stderr).not.toContain("Missing required command");
    // Surface WHY install.sh failed in the CI log — a bare `Expected 0` hides the
    // installer's own stderr, which is exactly what made the original CI-only
    // failure (git exit 128) undiagnosable from the run log.
    if (install.exitCode !== 0) {
      console.error(
        `[install-global.test] install.sh --global exited ${install.exitCode}\n` +
          `----- stderr -----\n${install.stderr}\n----- stdout -----\n${install.stdout}`,
      );
    }
    expect(install.exitCode).toBe(0);

    const wrapper = join(binDir, "keryx");

    // Executable …
    const mode = (await stat(wrapper)).mode;
    expect(mode & 0o111).not.toBe(0);

    // … and it actually runs the CLI. `--version` is a pure, network-free path
    // that still exercises argv parsing through the real cli.ts entrypoint.
    const version = await run([wrapper, "--version"], {
      env: { PATH: process.env.PATH ?? "", HOME: fakeHome },
    });
    expect(version.exitCode).toBe(0);
    expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);

    // The wrapper points into the temp prefix, not anywhere real.
    const wrapperText = await Bun.file(wrapper).text();
    expect(wrapperText).toContain(prefixHome);
    expect(wrapperText).not.toContain(join(homedir(), ".keryx"));
  },
  INSTALL_TIMEOUT_MS,
);

guardedTest("AC4: the real ~/.keryx and ~/.local/bin are never touched", async () => {
  // The install above wrote only under the temp workspace. Prove the real
  // locations the installer defaults to were not created by this run: if they
  // already exist (a real install on the dev box), their mtime must predate the
  // test workspace; if they do not, they must still not.
  const realKeryx = join(homedir(), ".keryx");
  const realBin = join(homedir(), ".local", "bin", "keryx");
  const workspaceBirth = (await stat(workspace)).birthtimeMs;

  for (const path of [realKeryx, realBin]) {
    if (await fileExists(path)) {
      const touched = (await stat(path)).mtimeMs;
      expect(touched).toBeLessThan(workspaceBirth);
    }
  }
});
