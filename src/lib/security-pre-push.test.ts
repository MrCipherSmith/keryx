import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "bun:test";
import { renderSecurityPrePushHook } from "./templates";
import { renderTestingPrePushHook } from "../testing/templates";

// ---------------------------------------------------------------------------
// Fix 1: managed pre-push blocks must propagate a non-zero exit immediately so
// a FAILING earlier block (e.g. the testing gate) can never be masked by a
// later PASSING block (e.g. security) when both are appended to one hook.
// ---------------------------------------------------------------------------

test("rendered pre-push blocks end their trailing call with `|| exit $?`", () => {
  expect(renderTestingPrePushHook()).toContain(
    "keryx_testing_pre_push || exit $?",
  );
  expect(renderSecurityPrePushHook()).toContain(
    'keryx_security_pre_push "$@" || exit $?',
  );
});

async function runSh(script: string): Promise<number> {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-prepush-exit-"));
  try {
    const file = path.join(dir, "hook");
    await writeFile(file, script, "utf8");
    await chmod(file, 0o755);
    const proc = Bun.spawnSync({ cmd: ["sh", file], stdout: "pipe", stderr: "pipe" });
    return proc.exitCode ?? -1;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a failing earlier block fails the whole hook even when a later block passes", async () => {
  // Mirror how installManagedHook concatenates managed blocks: block A fails
  // (exit 1), block B passes (exit 0). With the `|| exit $?` guard the composed
  // hook must exit non-zero.
  const composedWithGuard = [
    "#!/usr/bin/env sh",
    "block_a() { return 1; }",
    "block_a || exit $?",
    "block_b() { return 0; }",
    "block_b || exit $?",
    "",
  ].join("\n");
  expect(await runSh(composedWithGuard)).not.toBe(0);

  // Control: bare trailing calls (the pre-fix behaviour) silently swallow the
  // earlier failure because the script status is the LAST command's.
  const composedBare = [
    "#!/usr/bin/env sh",
    "block_a() { return 1; }",
    "block_a",
    "block_b() { return 0; }",
    "block_b",
    "",
  ].join("\n");
  expect(await runSh(composedBare)).toBe(0);

  // A passing earlier block must still let a later block run and decide.
  const composedBothPass = [
    "#!/usr/bin/env sh",
    "block_a() { return 0; }",
    "block_a || exit $?",
    "block_b() { return 0; }",
    "block_b || exit $?",
    "",
  ].join("\n");
  expect(await runSh(composedBothPass)).toBe(0);
});

// ---------------------------------------------------------------------------
// Fix 3: the security pre-push hook must read the refs git passes on stdin and
// scan EVERY new commit of a push (not just HEAD), including the new-ref
// (all-zero remote sha) first-push case.
// ---------------------------------------------------------------------------

test("rendered security hook reads stdin and handles the new-ref (zero-sha) case", () => {
  const hook = renderSecurityPrePushHook();
  // Reads the per-ref stdin lines.
  expect(hook).toMatch(/while\s+read\s+-r\s+local_ref\s+local_sha\s+remote_ref\s+remote_sha/);
  // Detects an all-zero sha (new ref / deleted ref) via a POSIX case glob.
  expect(hook).toContain("*[!0]*");
  // New-ref path falls back to the empty tree when there is no remote history.
  expect(hook).toContain("git hash-object -t tree /dev/null");
  // Deduplicates the changed-file list before scanning.
  expect(hook).toContain("sort -u");
  // Preserves the tracked-range heuristic as a fallback when stdin is empty.
  expect(hook).toContain("@{push}");
  // Degrades gracefully on version skew: probes `security status` and skips the
  // gate (rather than blocking every push) when the installed keryx predates
  // the `security` command.
  expect(hook).toContain('if ! gdm_status="$("$gdm" security status 2>/dev/null)"');
});

// ---------------------------------------------------------------------------
// T76 F-001/F-004: the hook's own shell comments are written verbatim into
// every scaffolded project's `.git/hooks/pre-push` (`init.ts:1369`,
// `update.ts`'s equivalent call). They must name every mode that actually
// blocks (T61/T65 made `gateway` block identically to `enforced`/`ci`), and
// must not narrow the block condition to "secret/critical" when
// `computeGate` (`resolve.ts:132-161`) blocks on any category's `block`
// action, any category at/above the configured severity, or any category's
// `require-approval` action.
// ---------------------------------------------------------------------------

test("rendered pre-push hook names gateway alongside enforced/ci as a blocking mode, in both comments", () => {
  const hook = renderSecurityPrePushHook();

  // Header comment: the three blocking modes named together, not split across
  // a wrapped line (a line-based sweep for "enforced/ci without gateway on
  // the same line" would otherwise still flag a wrapped split as stale).
  expect(hook).toContain("'enforced'/'ci'/'gateway' exit non-zero");
  expect(hook).not.toMatch(/'enforced'\/'ci'\s+exit non-zero/);

  // Per-file loop comment.
  expect(hook).toContain("# enforced/ci/gateway mode blocked on this file.");
  expect(hook).not.toContain("# enforced/ci mode blocked on this file.");
});

test("rendered pre-push hook does not narrow the block condition to secret/critical", () => {
  const hook = renderSecurityPrePushHook();

  // computeGate blocks on any category's block action or severity, and on
  // any category's require-approval action -- not only a secret/critical
  // finding.
  expect(hook).not.toContain("(secret/critical)");
  expect(hook).toContain("failing or needs-approval gate");
});

test("security hook scans every commit of a first push, not just HEAD", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-prepush-scan-"));
  try {
    const git = (args: string[]) =>
      Bun.spawnSync({
        cmd: ["git", ...args],
        cwd: root,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@example.com",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@example.com",
        },
        stdout: "pipe",
        stderr: "pipe",
      });

    git(["init", "-q"]);
    // Two commits, each introducing a distinct file. On a first push both must
    // be scanned; the old HEAD-only heuristic would have scanned only file-b.
    await writeFile(path.join(root, "file-a.txt"), "alpha\n", "utf8");
    git(["add", "file-a.txt"]);
    git(["commit", "-q", "-m", "add a"]);
    await writeFile(path.join(root, "file-b.txt"), "beta\n", "utf8");
    git(["add", "file-b.txt"]);
    git(["commit", "-q", "-m", "add b"]);

    const localSha = new TextDecoder()
      .decode(git(["rev-parse", "HEAD"]).stdout)
      .trim();

    // A fake `keryx` on PATH records every file it is asked to scan and
    // exits 0 (advisory), so we can observe the computed changed-file set.
    const binDir = path.join(root, "bin");
    await mkdir(binDir, { recursive: true });
    const scanLog = path.join(root, "scanned.log");
    const fakeCli = [
      "#!/usr/bin/env sh",
      "# args: security scan <file> --source trusted-project",
      `if [ "$1" = "security" ] && [ "$2" = "scan" ]; then`,
      `  printf '%s\\n' "$3" >> "${scanLog}"`,
      "fi",
      "exit 0",
      "",
    ].join("\n");
    const fakePath = path.join(binDir, "keryx");
    await writeFile(fakePath, fakeCli, "utf8");
    await chmod(fakePath, 0o755);

    const hookPath = path.join(root, "run-hook");
    await writeFile(hookPath, `#!/usr/bin/env sh\n${renderSecurityPrePushHook()}`, "utf8");
    await chmod(hookPath, 0o755);

    const zero = "0".repeat(40);
    const proc = Bun.spawnSync({
      cmd: ["sh", hookPath],
      cwd: root,
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ""}` },
      stdin: new TextEncoder().encode(
        `refs/heads/main ${localSha} refs/heads/main ${zero}\n`,
      ),
      stdout: "pipe",
      stderr: "pipe",
    });
    // Advisory: the hook allows the push.
    expect(proc.exitCode).toBe(0);

    const scanned = await Bun.file(scanLog).text().catch(() => "");
    expect(scanned).toContain("file-a.txt");
    expect(scanned).toContain("file-b.txt");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);


for (const scenario of ["inherited", "modified", "other-remote", "published-only", "blocked"] as const) {
  test(`security hook preserves unpublished edits: ${scenario}`, async () => {
    const root = await mkdtemp(path.join(tmpdir(), "keryx-prepush-merge-"));
    try {
      const git = (...args: string[]) => {
        const proc = Bun.spawnSync({
          cmd: ["git", ...args], cwd: root,
          env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test",
            GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" },
          stdout: "pipe", stderr: "pipe",
        });
        expect(proc.exitCode).toBe(0);
        return new TextDecoder().decode(proc.stdout).trim();
      };
      git("init", "-q");
      await writeFile(path.join(root, "base.txt"), "base\n");
      git("add", "."); git("commit", "-qm", "base");
      const base = git("rev-parse", "HEAD");
      await writeFile(path.join(root, "published.txt"), "already published\n");
      git("add", "."); git("commit", "-qm", "main advance");
      const main = git("rev-parse", "HEAD");
      git("update-ref", `refs/remotes/${scenario === "other-remote" ? "elsewhere" : "origin"}/main`, main);
      git("checkout", "-qb", "feature", base);
      await writeFile(path.join(root, "feature.txt"), "unpublished\n");
      git("add", "."); git("commit", "-qm", "feature");
      const oldFeature = git("rev-parse", "HEAD");
      git("update-ref", "refs/remotes/origin/feature", oldFeature);
      git("merge", "--no-edit", main);
      if (scenario === "modified") {
        await writeFile(path.join(root, "published.txt"), "unpublished change\n");
        git("add", "."); git("commit", "-qm", "modify inherited file");
      }
      if (scenario !== "published-only") {
        await writeFile(path.join(root, "new.txt"), "new local file\n");
        git("add", "."); git("commit", "-qm", "new file");
      }
      const head = git("rev-parse", "HEAD");
      const binDir = path.join(root, "bin");
      await mkdir(binDir);
      const scanLog = path.join(root, "scanned.log");
      await writeFile(path.join(binDir, "keryx"), [
        "#!/bin/sh",
        'if [ "$1" = security ] && [ "$2" = scan ]; then',
        `  printf '%s\\n' "$3" >> "${scanLog}"`,
        scenario === "blocked" ? "  exit 1" : "  :",
        "fi", "exit 0", "",
      ].join("\n"));
      await chmod(path.join(binDir, "keryx"), 0o755);
      const hook = path.join(root, "hook");
      await writeFile(hook, `#!/bin/sh\n${renderSecurityPrePushHook()}`);
      const proc = Bun.spawnSync({
        cmd: ["sh", hook, "origin"], cwd: root,
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ""}` },
        stdin: new TextEncoder().encode(`refs/heads/feature ${head} refs/heads/feature ${oldFeature}\n`),
        stdout: "pipe", stderr: "pipe",
      });
      expect(proc.exitCode).toBe(scenario === "blocked" ? 1 : 0);
      const scanned = (await Bun.file(scanLog).text().catch(() => "")).trim().split("\n").filter(Boolean);
      if (scenario === "published-only") {
        expect(scanned).toEqual([]);
        return;
      }
      expect(scanned).toContain("new.txt");
      if (scenario === "inherited" || scenario === "blocked") {
        expect(scanned).not.toContain("published.txt");
      } else {
        expect(scanned).toContain("published.txt");
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
}

test("the published-content filter asks git once, however many branches the remote has", async () => {
  const hook = renderSecurityPrePushHook();
  // No loop of diffs over the tips and no early-exit grep fed by a printf (it broke the pipe on every candidate).
  expect(hook).not.toContain("for published_tip in");
  expect(hook).not.toContain("grep -Fqx");
  expect(hook).toContain("git cat-file --batch-check");

  const root = await mkdtemp(path.join(tmpdir(), "keryx-prepush-tips-"));
  try {
    const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" };
    const git = (...args: string[]) => {
      const proc = Bun.spawnSync({ cmd: ["git", ...args], cwd: root, env, stdout: "pipe", stderr: "pipe" });
      expect(proc.exitCode).toBe(0);
      return new TextDecoder().decode(proc.stdout).trim();
    };
    git("init", "-q");
    await writeFile(path.join(root, "base.txt"), "base\n");
    git("add", "."); git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    // 120 distinct remote branches, one of which publishes shared.txt and "with space.txt" as the feature has them.
    await writeFile(path.join(root, "shared.txt"), "published\n");
    await writeFile(path.join(root, "with space.txt"), "published too\n");
    git("add", "."); git("commit", "-qm", "publish");
    const published = git("rev-parse", "HEAD");
    git("update-ref", "refs/remotes/origin/main", published);
    const tree = git("rev-parse", `${base}^{tree}`);
    for (let i = 0; i < 120; i++) git("update-ref", `refs/remotes/origin/b${i}`, git("commit-tree", tree, "-p", base, "-m", `branch ${i}`));
    git("checkout", "-qb", "feature", base);
    git("update-ref", "refs/remotes/origin/feature", base);
    git("merge", "--no-edit", published);
    await writeFile(path.join(root, "new.txt"), "new\n");
    await writeFile(path.join(root, "edited.txt"), "committed\n");
    git("add", "."); git("commit", "-qm", "feature work");
    const head = git("rev-parse", "HEAD");
    // Published as the feature has it, then edited in the working tree: the scan reads the working copy, so it stays.
    git("update-ref", "refs/remotes/origin/edited", head);
    await writeFile(path.join(root, "edited.txt"), "not committed\n");

    const binDir = path.join(root, "bin");
    await mkdir(binDir);
    const scanLog = path.join(root, "scanned.log");
    await writeFile(path.join(binDir, "keryx"), ["#!/bin/sh", 'if [ "$1" = security ] && [ "$2" = scan ]; then',
      `  printf '%s\\n' "$3" >> "${scanLog}"`, "fi", "exit 0", ""].join("\n"));
    await chmod(path.join(binDir, "keryx"), 0o755);
    const file = path.join(root, "hook");
    await writeFile(file, `#!/bin/sh\n${hook}`);
    const started = Date.now();
    const proc = Bun.spawnSync({ cmd: ["sh", file, "origin"], cwd: root, env: { ...env, PATH: `${binDir}:${process.env.PATH ?? ""}` },
      stdin: new TextEncoder().encode(`refs/heads/feature ${head} refs/heads/feature ${base}\n`), stdout: "pipe", stderr: "pipe" });
    expect(proc.exitCode).toBe(0);
    expect(new TextDecoder().decode(proc.stderr)).not.toContain("Broken pipe");
    const scanned = (await Bun.file(scanLog).text().catch(() => "")).trim().split("\n").filter(Boolean).sort();
    // shared.txt is on origin/main as pushed and new.txt on origin/edited, so neither is read again. A path with a blank
    // is not asked about and stays, and so does the file edited after it was published.
    expect(scanned).toEqual(["edited.txt", "with space.txt"]);
    expect(Date.now() - started).toBeLessThan(20_000);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);

/** Runs the hook in a repository of `files`, against either the real CLI of this checkout or a script standing in for it. */
async function pushFiles(files: Record<string, string>, options: { mode?: string; fakeCli?: string }) {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-prepush-batch-"));
  try {
    const env = { ...process.env, NO_COLOR: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" };
    const git = (...args: string[]) => {
      const proc = Bun.spawnSync({ cmd: ["git", ...args], cwd: root, env, stdout: "pipe", stderr: "pipe" });
      expect(proc.exitCode).toBe(0);
      return new TextDecoder().decode(proc.stdout).trim();
    };
    git("init", "-q", "--template=");
    for (const [name, body] of Object.entries(files)) await writeFile(path.join(root, name), body);
    git("add", "."); git("commit", "-qm", "files");
    await mkdir(path.join(root, ".metaproject"));
    await writeFile(path.join(root, ".metaproject", "security.config.json"), JSON.stringify({
      schemaVersion: 1, mode: options.mode ?? "advisory", rawRetention: "off", gate: { failOn: "critical", minConfidence: 0.5 },
      policies: { secrets: { action: "block" }, pii: { action: "redact" }, promptInjection: { action: "warn" }, egress: { action: "warn" }, artifactSafety: { action: "warn" } },
    }));
    const binDir = path.join(root, "bin");
    await mkdir(binDir);
    const calls = path.join(root, "calls.log");
    const cli = options.fakeCli ?? `exec "${process.execPath}" --no-env-file --config=/dev/null "${path.resolve(import.meta.dir, "../cli.ts")}" "$@"`;
    await writeFile(path.join(binDir, "keryx"), `#!/bin/sh\necho "$*" >> "${calls}"\n${cli}\n`);
    await chmod(path.join(binDir, "keryx"), 0o755);
    await writeFile(path.join(root, "hook"), `#!/bin/sh\n${renderSecurityPrePushHook()}`);
    const proc = Bun.spawnSync({ cmd: ["sh", path.join(root, "hook"), "origin"], cwd: root, env: { ...env, PATH: `${binDir}:${process.env.PATH ?? ""}` },
      stdin: new TextEncoder().encode(`refs/heads/main ${git("rev-parse", "HEAD")} refs/heads/main ${"0".repeat(40)}\n`), stdout: "pipe", stderr: "pipe" });
    return { code: proc.exitCode, err: new TextDecoder().decode(proc.stderr), calls: (await Bun.file(calls).text()).trim().split("\n") };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const SECRET_LINE = `key = "AKIA${"IOSFODNN7"}EXAMPLE"\nsecret = "wJalrXUtnFEMI/K7MDENG/bPxRfiCY${"EXAMPLEKEY"}"\n`;
const MANY = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`clean ${i}.txt`, `text ${i}\n`]));

test("the real CLI scans every pushed file in one process and blocks on the one with a secret", async () => {
  const result = await pushFiles({ ...MANY, "leak.txt": SECRET_LINE }, { mode: "enforced" });
  expect(result.calls).toEqual(["security status", "security scan --files-from - --source trusted-project"]);
  expect(result.err).toContain("blocked: leak.txt");
  expect(result.err).toContain("scanned 13 file(s): 1 with findings, 1 blocked");
  expect(result.err).toContain("push blocked");
  expect(result.code).toBe(1);
}, 60_000);

test("advisory mode names the file and lets the push through; a clean push says nothing", async () => {
  const found = await pushFiles({ ...MANY, "leak.txt": SECRET_LINE }, {});
  expect(found.err).toContain("push allowed");
  expect(found.err).toContain("findings: leak.txt");
  expect(found.code).toBe(0);
  const clean = await pushFiles(MANY, { mode: "enforced" });
  expect(clean.err).toBe("");
  expect(clean.code).toBe(0);
}, 60_000);

test("a keryx without --files-from is still asked file by file", async () => {
  const result = await pushFiles({ "a.txt": "a\n", "b.txt": "b\n" }, { fakeCli: "exit 0" });
  expect(result.calls).toEqual(["security status", "security scan a.txt --source trusted-project", "security scan b.txt --source trusted-project"]);
  expect(result.code).toBe(0);
}, 60_000);
