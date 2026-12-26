import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { renderGdgraphPostCommitHook } from "./templates";

// The gdgraph post-commit hook is the automatic half of the graph freshness
// contract in `modules/gdgraph.md`: after a graph-relevant commit it must
// actually rebuild the graph, and it must never cost the user a commit. These
// tests run the rendered shell body, so a claim in the docs cannot outlive the
// behaviour it describes (the previous body only printed a reminder while the
// skill file said it refreshed the graph).

type HookRun = {
  exitCode: number;
  stdout: string;
  stderr: string;
  calls: string;
};

async function withRepo(
  run: (ctx: {
    root: string;
    git: (args: string[]) => void;
    runHook: (env?: Record<string, string>) => Promise<HookRun>;
  }) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-gdgraph-hook-"));
  const home = path.join(root, "home");
  const binDir = path.join(root, "bin");
  const callLog = path.join(root, "keryx-calls.log");

  const git = (args: string[]) => {
    Bun.spawnSync({
      cmd: ["git", ...args],
      cwd: root,
      env: {
        ...process.env,
        HOME: home,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.com",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
  };

  const runHook = async (env: Record<string, string> = {}): Promise<HookRun> => {
    const file = path.join(root, "post-commit");
    await writeFile(file, `#!/usr/bin/env sh\n\n${renderGdgraphPostCommitHook()}`, "utf8");
    await chmod(file, 0o755);
    const proc = Bun.spawnSync({
      cmd: ["sh", file],
      cwd: root,
      env: {
        PATH: `${binDir}:/usr/bin:/bin`,
        HOME: home,
        KERYX_CALL_LOG: callLog,
        // The outcome of the build is only the hook's to report when the hook waits for it.
        KERYX_GDGRAPH_HOOK_REBUILD: "wait",
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    let calls: string;
    try {
      calls = await readFile(callLog, "utf8");
    } catch {
      calls = "";
    }
    return {
      exitCode: proc.exitCode ?? -1,
      stdout: proc.stdout.toString(),
      stderr: proc.stderr.toString(),
      calls,
    };
  };

  try {
    await mkdir(home, { recursive: true });
    await mkdir(binDir, { recursive: true });
    // A fake `keryx` that records its arguments and honours a forced exit code,
    // so the test observes what the hook invoked without building a real graph.
    const fake = path.join(binDir, "keryx");
    await writeFile(
      fake,
      [
        "#!/usr/bin/env sh",
        'printf "%s\\n" "$*" >> "$KERYX_CALL_LOG"',
        // Held open until the test creates the file, to observe a hook that returned before its build did.
        'if [ -n "${FAKE_KERYX_HOLD:-}" ]; then while [ ! -e "$FAKE_KERYX_HOLD" ]; do sleep 0.05; done; fi',
        'exit "${FAKE_KERYX_EXIT:-0}"',
        "",
      ].join("\n"),
      "utf8",
    );
    await chmod(fake, 0o755);

    git(["init", "-q"]);
    await run({ root, git, runHook });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function commitFile(
  root: string,
  git: (args: string[]) => void,
  relPath: string,
  body: string,
): Promise<void> {
  const abs = path.join(root, relPath);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, body, "utf8");
  git(["add", relPath]);
  git(["commit", "-q", "-m", `touch ${relPath}`]);
}

test("rebuilds the graph after a graph-relevant commit", async () => {
  await withRepo(async ({ root, git, runHook }) => {
    await commitFile(root, git, "src/a.ts", "export const a = 1;\n");

    const result = await runHook();

    expect(result.calls.trim()).toBe("gdgraph build");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("rebuilding gdgraph");
    expect(result.stdout).toContain("gdgraph rebuilt");
  });
});

test("does not rebuild after a commit that touched no graph-relevant path", async () => {
  await withRepo(async ({ root, git, runHook }) => {
    await commitFile(root, git, "README.md", "# readme\n");

    const result = await runHook();

    expect(result.calls).toBe("");
    expect(result.exitCode).toBe(0);
  });
});

// The detector used a hand-written list of directory prefixes — src/, lib/,
// app/, packages/, services/, scripts/, docs/ — while the builder indexes any
// source file anywhere except the directories it never walks. Everything in
// between was indexed AND undetected: committed, stale, and silent. Silent is
// the part that matters. Every other path in this hook says something when the
// graph may be stale; this one returned 0 with no output, which is the exact
// failure the hook was written to end.
//
// keryx's own tree holds three shapes of it, so these are real paths, not
// hypotheticals.
test.each([
  ["a nested package's source", "vscode-extension/src/extension.ts", "export const activate = () => {};\n"],
  ["a source file at the repository root", "install.ts", "export const install = 1;\n"],
  ["a source file under an unlisted directory", "fixtures/sample/leaf.ts", "export const leaf = 1;\n"],
  ["Python, which the builder also indexes", "tools/report.py", "VALUE = 1\n"],
])("rebuilds after committing %s, which the graph indexes", async (_label, relPath, body) => {
  await withRepo(async ({ root, git, runHook }) => {
    await commitFile(root, git, relPath, body);

    const result = await runHook();

    expect(result.calls.trim()).toBe("gdgraph build");
    expect(result.stdout).toContain("rebuilding gdgraph");
  });
});

// The widening must stop where the builder stops. `node_modules` and the rest
// are never walked, so a commit touching them leaves the graph correct, and
// rebuilding on every dependency bump would be a rebuild that proves nothing.
test.each([
  ["node_modules", "node_modules/left-pad/index.js"],
  ["dist", "dist/cli.js"],
  ["a nested node_modules", "vscode-extension/node_modules/dep/index.ts"],
])("does not rebuild for source under %s, which the builder never walks", async (_label, relPath) => {
  await withRepo(async ({ root, git, runHook }) => {
    await commitFile(root, git, relPath, "export const x = 1;\n");

    const result = await runHook();

    expect(result.calls).toBe("");
    expect(result.exitCode).toBe(0);
  });
});

test("KERYX_GDGRAPH_HOOK_REBUILD=0 falls back to the printed reminder", async () => {
  await withRepo(async ({ root, git, runHook }) => {
    await commitFile(root, git, "src/a.ts", "export const a = 1;\n");

    const result = await runHook({ KERYX_GDGRAPH_HOOK_REBUILD: "0" });

    expect(result.calls).toBe("");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("KERYX_GDGRAPH_HOOK_REBUILD=0");
    expect(result.stdout).toContain("keryx gdgraph build");
  });
});

test("a failing build warns but never fails the commit", async () => {
  await withRepo(async ({ root, git, runHook }) => {
    await commitFile(root, git, "src/a.ts", "export const a = 1;\n");

    const result = await runHook({ FAKE_KERYX_EXIT: "1" });

    expect(result.calls.trim()).toBe("gdgraph build");
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("gdgraph build failed");
  });
});

// Flow 290 (AC9): `keryx gdgraph build` now waits on the project's shared
// maintenance lock and exits 75 when another run held it for the whole wait.
// That is "did not start", not "failed", and the hook must say which.
test("exit 75 (maintenance lock held elsewhere) is reported as skipped, not as a failed build", async () => {
  await withRepo(async ({ root, git, runHook }) => {
    await commitFile(root, git, "src/a.ts", "export const a = 1;\n");

    const result = await runHook({ FAKE_KERYX_EXIT: "75" });

    expect(result.calls.trim()).toBe("gdgraph build");
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("rebuild skipped — another keryx run holds the maintenance lock");
    expect(result.stderr).not.toContain("gdgraph build failed");
  });
});

test("a missing keryx prints the manual command instead of failing", async () => {
  await withRepo(async ({ root, git, runHook }) => {
    await commitFile(root, git, "src/a.ts", "export const a = 1;\n");

    // PATH without the fake binary and a HOME without ~/.local/bin/keryx: the
    // hook must degrade to a message, exactly like the security hook does on
    // version skew.
    const result = await runHook({ PATH: "/usr/bin:/bin" });

    expect(result.calls).toBe("");
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("keryx command not found");
  });
});

test("does nothing outside a git work tree", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-gdgraph-hook-nogit-"));
  try {
    const file = path.join(dir, "post-commit");
    await writeFile(file, `#!/usr/bin/env sh\n\n${renderGdgraphPostCommitHook()}`, "utf8");
    await chmod(file, 0o755);
    const proc = Bun.spawnSync({
      cmd: ["sh", file],
      cwd: dir,
      // GIT_CEILING_DIRECTORIES stops git from discovering a repository above
      // the OS temp dir on machines where one exists.
      env: { PATH: "/usr/bin:/bin", HOME: dir, GIT_CEILING_DIRECTORIES: dir },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString()).toBe("");
    expect(proc.stderr.toString()).toBe("");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resolves keryx from $HOME/.local/bin when it is not on PATH", async () => {
  await withRepo(async ({ root, git, runHook }) => {
    await commitFile(root, git, "src/a.ts", "export const a = 1;\n");

    const fallbackBin = path.join(root, "home", ".local", "bin");
    await mkdir(fallbackBin, { recursive: true });
    const fake = path.join(fallbackBin, "keryx");
    await writeFile(
      fake,
      ["#!/usr/bin/env sh", 'printf "%s\\n" "$*" >> "$KERYX_CALL_LOG"', "exit 0", ""].join("\n"),
      "utf8",
    );
    await chmod(fake, 0o755);

    const result = await runHook({ PATH: "/usr/bin:/bin" });

    expect(result.calls.trim()).toBe("gdgraph build");
    expect(result.exitCode).toBe(0);
  });
});

const BACKGROUND = { KERYX_GDGRAPH_HOOK_REBUILD: "1" };

async function until(what: string, check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}

const exists = (file: string): Promise<boolean> => access(file).then(() => true, () => false);
const buildsIn = async (root: string): Promise<number> =>
  (await readFile(path.join(root, "keryx-calls.log"), "utf8").catch(() => "")).split("\n").filter(Boolean).length;
const idle = async (root: string): Promise<boolean> => {
  const state = path.join(root, ".git", "keryx-gdgraph-build");
  return !(await exists(`${state}.lock`)) && !(await exists(`${state}.pending`));
};

describe("the background rebuild", () => {
  test("the hook returns while the build still runs", async () => {
    await withRepo(async ({ root, git, runHook }) => {
      await commitFile(root, git, "src/a.ts", "export const a = 1;\n");
      const hold = path.join(root, "release");

      const result = await runHook({ ...BACKGROUND, FAKE_KERYX_HOLD: hold });

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("in the background");
      await until("the build to start", async () => (await buildsIn(root)) === 1);
      expect(await idle(root)).toBe(false);
      await writeFile(hold, "");
      await until("the worker to finish", () => idle(root));
      expect(await readFile(path.join(root, "keryx-calls.log"), "utf8")).toBe("gdgraph build\n");
    });
  });

  test("commits made during a build share one more build, and never run beside it", async () => {
    await withRepo(async ({ root, git, runHook }) => {
      await commitFile(root, git, "src/a.ts", "export const a = 1;\n");
      const hold = path.join(root, "release");
      const env = { ...BACKGROUND, FAKE_KERYX_HOLD: hold };
      await runHook(env);
      await until("the first build to start", async () => (await buildsIn(root)) === 1);

      for (let i = 0; i < 4; i++) await runHook(env);
      await Bun.sleep(300);
      expect(await buildsIn(root)).toBe(1);

      await writeFile(hold, "");
      await until("the worker to finish", () => idle(root));
      expect(await buildsIn(root)).toBe(2);
    });
  });

  test("a lock left by a killed worker does not stop the next rebuild", async () => {
    await withRepo(async ({ root, git, runHook }) => {
      await commitFile(root, git, "src/a.ts", "export const a = 1;\n");
      const gone = Bun.spawn(["true"]);
      await gone.exited;
      const lock = path.join(root, ".git", "keryx-gdgraph-build.lock");
      await mkdir(lock);
      await writeFile(path.join(lock, "pid"), `${gone.pid}\n`);

      await runHook(BACKGROUND);

      await until("the rebuild", async () => (await buildsIn(root)) === 1 && (await idle(root)));
    });
  });

  test("a failed build is reported once, by the next graph-relevant commit", async () => {
    await withRepo(async ({ root, git, runHook }) => {
      await commitFile(root, git, "src/a.ts", "export const a = 1;\n");
      const first = await runHook({ ...BACKGROUND, FAKE_KERYX_EXIT: "1" });
      expect(first.exitCode).toBe(0);
      expect(first.stderr).toBe("");
      await until("the failed build", async () => (await buildsIn(root)) === 1 && (await idle(root)));

      const second = await runHook(BACKGROUND);
      expect(second.stderr).toContain("previous background gdgraph rebuild failed");
      await until("the second build", async () => (await buildsIn(root)) === 2 && (await idle(root)));

      expect((await runHook(BACKGROUND)).stderr).toBe("");
      await until("the third build", async () => (await buildsIn(root)) === 3 && (await idle(root)));
    });
  });
});
