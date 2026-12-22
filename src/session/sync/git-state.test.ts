import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "bun:test";
import { ISOLATED_GIT_OPTIONS, isolatedGitEnvironment } from "./fixture.test-support";
import { collectCheckoutGitState, normalizeGitRemote } from "./git-state";

const run = promisify(execFile);

// Assembled at run time: no literal in this file has the shape of a credential.
const PASSWORD = ["fixture", "pass", "9".repeat(6)].join("-");
const TOKEN = `gh${"p_"}${"Zq4".repeat(12)}`;

describe("normalizeGitRemote", () => {
  const table: ReadonlyArray<readonly [string, string | undefined]> = [
    ["https://git.example.test/org/repo.git", "git.example.test/org/repo"],
    ["https://git.example.test/org/repo", "git.example.test/org/repo"],
    ["https://git.example.test/org/repo/", "git.example.test/org/repo"],
    ["https://git.example.test/org/repo.git/", "git.example.test/org/repo"],
    ["HTTPS://Git.Example.TEST/Org/Repo.git", "git.example.test/Org/Repo"],
    [`https://fixture-user:${PASSWORD}@git.example.test/org/repo.git`, "git.example.test/org/repo"],
    [`https://${TOKEN}@git.example.test/org/repo.git`, "git.example.test/org/repo"],
    [`https://git.example.test/org/repo.git?token=${TOKEN}#frag`, "git.example.test/org/repo"],
    ["ssh://git@git.example.test:2222/org/repo.git", "git.example.test:2222/org/repo"],
    ["ssh://git@git.example.test:22/org/repo.git", "git.example.test/org/repo"],
    ["ssh://git@git.example.test/org/repo.git", "git.example.test/org/repo"],
    ["https://git.example.test:443/org/repo.git", "git.example.test/org/repo"],
    ["https://git.example.test:8443/org/repo.git", "git.example.test:8443/org/repo"],
    ["git@git.example.test:org/repo.git", "git.example.test/org/repo"],
    ["git@Git.Example.Test:org/sub/repo", "git.example.test/org/sub/repo"],
    ["git.example.test:org/repo.git", "git.example.test/org/repo"],
    [`fixture-user:${PASSWORD}@git.example.test:org/repo.git`, "git.example.test/org/repo"],
    ["git://git.example.test/org/repo", "git.example.test/org/repo"],
    ["git+ssh://git@git.example.test/org/repo.git", "git.example.test/org/repo"],
    ["ssh://git@[2001:db8::1]:2222/org/repo.git", "[2001:db8::1]:2222/org/repo"],
    ["  https://git.example.test/org/repo.git\n", "git.example.test/org/repo"],
    // Local, file and unparseable remotes carry no shareable identity.
    ["/srv/git/repo.git", undefined],
    ["./repo", undefined],
    ["../repo.git", undefined],
    ["~/repo", undefined],
    ["file:///srv/git/repo.git", undefined],
    ["C:\\git\\repo", undefined],
    ["C:/git/repo", undefined],
    ["c:repo", undefined],
    ["ftp://git.example.test/org/repo.git", undefined],
    ["https://git.example.test", undefined],
    ["https://git.example.test/", undefined],
    ["https:///org/repo", undefined],
    [`fixture-user:${PASSWORD}@git.example.test`, undefined],
    ["repo", undefined],
    ["", undefined],
    ["   ", undefined],
    ["https://git.example.test/org/re po", undefined],
    // A URL that does not parse as it was meant: what looks like the path may hold the credential.
    [`https://fixture-user:123/${PASSWORD}@git.example.test/org/repo.git`, undefined],
    [`https://git.example.test/org\\${PASSWORD}/repo.git`, undefined],
    [`https://git.example.test/org/repo.git;password=${PASSWORD}`, undefined],
    [`https://git.example.test/org:${PASSWORD}/repo.git`, undefined],
  ];

  for (const [input, expected] of table) {
    test(`${JSON.stringify(input.replace(PASSWORD, "<password>").replace(TOKEN, "<token>"))} -> ${String(expected)}`, () => {
      expect(normalizeGitRemote(input)).toBe(expected);
    });
  }

  test("no normalized remote carries a credential, a scheme or user info", () => {
    for (const [input] of table) {
      const normalized = normalizeGitRemote(input);
      if (normalized === undefined) continue;
      expect(normalized).not.toContain(PASSWORD);
      expect(normalized).not.toContain(TOKEN);
      expect(normalized).not.toContain("fixture-user");
      expect(normalized).not.toContain("@");
      expect(normalized).not.toContain("://");
      expect(normalized.endsWith(".git")).toBe(false);
      expect(normalized.endsWith("/")).toBe(false);
    }
  });

  test("an input that does not parse is never echoed back", () => {
    const odd = `weird-scheme://fixture-user:${PASSWORD}@git.example.test/org/repo`;

    expect(normalizeGitRemote(odd)).toBeUndefined();
  });
});

describe("collectCheckoutGitState", () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  async function tempDir(): Promise<string> {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-sync-git-")));
    roots.push(root);
    return root;
  }

  // Hooks, the file-system monitor and signing are switched off per command, and neither the
  // machine's nor the user's configuration is read: a machine-wide git template may install a
  // hook that refuses fixture identities, and nothing here depends on one.
  const git = (cwd: string, ...args: string[]): Promise<{ stdout: string }> =>
    run("git", [...ISOLATED_GIT_OPTIONS, ...args], { cwd, env: isolatedGitEnvironment() });

  test("a directory outside any work tree has no git state", async () => {
    expect(await collectCheckoutGitState(await tempDir())).toBeUndefined();
  });

  test("a directory that does not exist has no git state and does not throw", async () => {
    expect(await collectCheckoutGitState(path.join(await tempDir(), "missing"))).toBeUndefined();
  });

  test("a repository with no commit reports its branch and no head", async () => {
    const repo = await tempDir();
    await git(repo, "init", "-q", "-b", "trunk");

    expect(await collectCheckoutGitState(repo)).toEqual({ branch: "trunk", dirty: false });
  });

  test("remote, branch, head and the uncommitted-changes flag of a committed checkout", async () => {
    const repo = await tempDir();
    await git(repo, "init", "-q", "-b", "trunk");
    await writeFile(path.join(repo, "a.txt"), "one\n");
    await git(repo, "add", "a.txt");
    await git(repo, "commit", "-q", "--no-verify", "-m", "first");
    await git(repo, "remote", "add", "origin", `https://fixture-user:${PASSWORD}@Git.Example.Test/Org/Repo.git`);
    const head = (await git(repo, "rev-parse", "HEAD")).stdout.trim();

    const clean = await collectCheckoutGitState(repo);

    expect(clean).toEqual({ remote: "git.example.test/Org/Repo", branch: "trunk", head, dirty: false });
    expect(head).toMatch(/^[0-9a-f]{40}$/);
    expect(JSON.stringify(clean)).not.toContain(PASSWORD);

    await writeFile(path.join(repo, "a.txt"), "two\n");
    expect((await collectCheckoutGitState(repo))?.dirty).toBe(true);
  });

  test("an untracked file counts as an uncommitted change", async () => {
    const repo = await tempDir();
    await git(repo, "init", "-q", "-b", "trunk");
    await writeFile(path.join(repo, "new.txt"), "x\n");

    expect((await collectCheckoutGitState(repo))?.dirty).toBe(true);
  });

  test("a detached head has no branch; without origin the first remote is used", async () => {
    const repo = await tempDir();
    await git(repo, "init", "-q", "-b", "trunk");
    await writeFile(path.join(repo, "a.txt"), "one\n");
    await git(repo, "add", "a.txt");
    await git(repo, "commit", "-q", "--no-verify", "-m", "first");
    await git(repo, "remote", "add", "upstream", "git@git.example.test:org/upstream.git");
    await git(repo, "checkout", "-q", "--detach");
    const head = (await git(repo, "rev-parse", "HEAD")).stdout.trim();

    expect(await collectCheckoutGitState(repo)).toEqual({ remote: "git.example.test/org/upstream", head, dirty: false });
  });

  test("the git directory itself is not a work tree and has no git state", async () => {
    const repo = await tempDir();
    await git(repo, "init", "-q", "-b", "trunk");

    expect(await collectCheckoutGitState(path.join(repo, ".git"))).toBeUndefined();
  });

  test("a staged change counts as an uncommitted change, and an ignored file does not", async () => {
    const repo = await tempDir();
    await git(repo, "init", "-q", "-b", "trunk");
    await writeFile(path.join(repo, ".gitignore"), "ignored.txt\n");
    await git(repo, "add", ".gitignore");
    await git(repo, "commit", "-q", "--no-verify", "-m", "first");
    await writeFile(path.join(repo, "ignored.txt"), "x\n");

    expect((await collectCheckoutGitState(repo))?.dirty).toBe(false);

    await writeFile(path.join(repo, "staged.txt"), "x\n");
    await git(repo, "add", "staged.txt");
    expect((await collectCheckoutGitState(repo))?.dirty).toBe(true);
  });

  test("a branch that shares its name with a tag is reported by its own name", async () => {
    const repo = await tempDir();
    await git(repo, "init", "-q", "-b", "trunk");
    await writeFile(path.join(repo, "a.txt"), "one\n");
    await git(repo, "add", "a.txt");
    await git(repo, "commit", "-q", "--no-verify", "-m", "first");
    await git(repo, "tag", "trunk");

    expect(await collectCheckoutGitState(repo)).toMatchObject({ branch: "trunk", dirty: false });
  });

  test("a signal that is already aborted starts no git process", async () => {
    const repo = await tempDir();
    await git(repo, "init", "-q", "-b", "trunk");

    expect(await collectCheckoutGitState(repo, AbortSignal.abort())).toBeUndefined();
    expect(await collectCheckoutGitState(repo, new AbortController().signal)).toEqual({ branch: "trunk", dirty: false });
  });

  test("an aborted signal ends the running git process, and the state is not answered", async () => {
    if (process.platform === "win32") return;
    const repo = await tempDir();
    const bin = await tempDir();
    const started = path.join(bin, "started");
    // The stand-in for a git that hangs: it says which process it is, then does nothing for far longer than the query timeout.
    await writeFile(path.join(bin, "git"), `#!/bin/sh\necho $$ > ${JSON.stringify(started)}\nexec sleep 60\n`, { mode: 0o755 });
    const caller = new AbortController();
    const searchPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${searchPath ?? ""}`;
    try {
      const pending = collectCheckoutGitState(repo, caller.signal);
      while (!existsSync(started) || (await readFile(started, "utf8")).trim().length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
      const pid = Number((await readFile(started, "utf8")).trim());
      const abortedAt = Date.now();
      caller.abort();

      expect(await pending).toBeUndefined();
      // Well inside the 5 seconds a query may take: the stop ended it, not the timeout.
      expect(Date.now() - abortedAt).toBeLessThan(2_000);
      const alive = (): boolean => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      for (let turn = 0; turn < 200 && alive(); turn += 1) await new Promise((resolve) => setTimeout(resolve, 10));
      expect(alive()).toBe(false);
    } finally {
      if (searchPath === undefined) delete process.env.PATH;
      else process.env.PATH = searchPath;
    }
  });

  test("a file-system monitor command planted in the repository's configuration is not run", async () => {
    if (process.platform === "win32") return;
    const repo = await tempDir();
    const outside = await tempDir();
    const ranMarker = path.join(outside, "monitor-ran");
    const monitor = path.join(outside, "monitor.sh");
    await writeFile(monitor, `#!/bin/sh\ntouch ${JSON.stringify(ranMarker)}\n`, { mode: 0o755 });
    await git(repo, "init", "-q", "-b", "trunk");
    await writeFile(path.join(repo, "a.txt"), "one\n");
    await git(repo, "add", "a.txt");
    await git(repo, "commit", "-q", "--no-verify", "-m", "first");
    await git(repo, "config", "core.fsmonitor", monitor);

    const state = await collectCheckoutGitState(repo);

    expect(state).toMatchObject({ branch: "trunk", dirty: false });
    expect(existsSync(ranMarker)).toBe(false);
    // The planted command is one git would run: a status without the override runs it.
    await run("git", ["status", "--porcelain"], { cwd: repo, env: isolatedGitEnvironment() });
    expect(existsSync(ranMarker)).toBe(true);
  });

  test("a remote whose name starts with a dash is read as a name, not as an option", async () => {
    const repo = await tempDir();
    await git(repo, "init", "-q", "-b", "trunk");
    await writeFile(path.join(repo, ".git", "config"), '[remote "--all"]\n\turl = https://git.example.test/org/dashed.git\n', { flag: "a" });

    expect(await collectCheckoutGitState(repo)).toMatchObject({ remote: "git.example.test/org/dashed" });
  });

  test("a subdirectory of the checkout reports the checkout's state", async () => {
    const repo = await tempDir();
    await git(repo, "init", "-q", "-b", "trunk");
    await writeFile(path.join(repo, "a.txt"), "one\n");
    await git(repo, "add", "a.txt");
    await git(repo, "commit", "-q", "--no-verify", "-m", "first");
    await mkdir(path.join(repo, "nested", "deeper"), { recursive: true });

    expect(await collectCheckoutGitState(path.join(repo, "nested", "deeper"))).toMatchObject({ branch: "trunk", dirty: false });
  });
});
