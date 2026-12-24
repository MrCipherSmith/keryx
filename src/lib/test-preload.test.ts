// The preload is actually in effect: no test run resolves the real config dir.
//
// This asserts the PROPERTY rather than scanning test sources for a call. The
// polluting path was `keryx modules enable` → `initCommand` → registry write,
// which no source-level scan of `modules.test.ts` would ever have found: that
// file does not mention `init`. What can be checked directly is whether the
// resolver, right now, inside the suite, points anywhere near the developer's
// home — and that is what this does.
//
// It fails if `bunfig.toml` loses the `[test].preload` entry, if the preload
// stops setting either variable, or if the resolver stops honouring them.
//
// This file deliberately does NOT import `./test-preload`. An earlier version
// did, to read the root as a module export — which EXECUTED the preload, set
// the variables, and passed with the `bunfig.toml` wiring deleted. Removing that
// wiring was mutation-checked and produced zero failures. The root is read from
// the environment instead, so it is present only if something ran the preload
// before this file loaded.

import { describe, expect, test } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { operatorDenied, recordOperatorDenial, reviewAutoMayAnswer } from "../review/review-system";
import { keryxConfigDir } from "./config-dir";
import { projectRegistryPath } from "./project-registry";
import { shellConfigPath } from "./shell-config";

/** Where the config directory would resolve with no redirection at all. */
function realConfigDir(): string {
  const home = homedir();
  return process.platform === "win32"
    ? path.join(home, "AppData", "Roaming", "keryx")
    : path.join(home, ".local", "share", "keryx");
}

/** The root the preload published, or "" when the preload never ran. */
const TEST_CONFIG_ROOT = process.env.KERYX_TEST_CONFIG_ROOT ?? "";

describe("the test preload isolates the user-global config directory", () => {
  test("the preload ran at all", () => {
    // The first thing to fail when `bunfig.toml` loses its `[test].preload`
    // entry, which is the change every other assertion here must not survive.
    expect(TEST_CONFIG_ROOT).not.toBe("");
  });

  test("the resolver does not point at the developer's real directory", () => {
    expect(keryxConfigDir()).not.toBe(realConfigDir());
  });

  test("it points at this run's temp root, so the redirect is the reason and not an accident", () => {
    // Without this the assertion above would also pass if the resolver had been
    // broken into returning something arbitrary.
    expect(keryxConfigDir()).toBe(path.join(TEST_CONFIG_ROOT, "keryx"));
  });

  test("nothing under the real home is reachable through the user-global paths", () => {
    // The two files a test run actually wrote into: the registry that
    // accumulated 1006 fixture entries, and the credential file beside it.
    const home = homedir();
    expect(projectRegistryPath().startsWith(home)).toBe(false);
    expect(shellConfigPath().startsWith(home)).toBe(false);
  });

  test("the temp directory is canonical, so tmpdir()-built paths equal what the product resolves", () => {
    // macOS `$TMPDIR` is a symlink (/var → /private/var); without the preload's
    // realpath, this differs there.
    expect(tmpdir()).toBe(realpathSync(tmpdir()));
    expect(process.env.TMPDIR).toBe(realpathSync(process.env.TMPDIR ?? tmpdir()));
  });

  test("a symlinked TMPDIR is canonicalised by the preload (portable: builds its own symlink)", () => {
    // The assertion above only bites where the host's temp dir is already a
    // symlink (macOS). Here the symlink is created, so Linux CI exercises it too.
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-preload-symlink-")));
    try {
      const realDir = path.join(base, "real");
      const linkDir = path.join(base, "link");
      mkdirSync(realDir);
      symlinkSync(realDir, linkDir, "dir");
      const preload = path.join(import.meta.dir, "test-preload.ts");
      const script = `await import(${JSON.stringify(preload)}); console.log(JSON.stringify({ tmpdir: require("node:os").tmpdir(), env: process.env.TMPDIR }));`;
      const proc = Bun.spawnSync([process.execPath, "-e", script], {
        cwd: base,
        env: { ...process.env, TMPDIR: linkDir },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(proc.stderr.toString()).toBe("");
      expect(proc.exitCode).toBe(0);
      const out = JSON.parse(proc.stdout.toString().trim()) as { tmpdir: string; env: string };
      expect(out.env).toBe(realDir);
      expect(out.tmpdir).toBe(realDir);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("both platform variables are set, not just the one this host reads", () => {
    // A preload that set only `XDG_DATA_HOME` would leave Windows CI writing to
    // the real directory while every assertion above still passed on Linux.
    expect(process.env.XDG_DATA_HOME).toBe(TEST_CONFIG_ROOT);
    expect(process.env.APPDATA).toBe(TEST_CONFIG_ROOT);
  });
});

describe("a test run keeps its temp files in one directory and removes it", () => {
  const RUN_ROOT = process.env.KERYX_TEST_TMP_ROOT ?? "";
  const PRELOADS = ["test-preload.ts", "test-preload-hooks.ts"].map((name) => path.join(import.meta.dir, name));

  /** Run a real `bun test` of one fixture file, with `base` as the temp directory it starts from. */
  function runFixture(base: string, body: string, extraEnv: Record<string, string> = {}, args: string[] = []) {
    const project = mkdtempSync(path.join(tmpdir(), "keryx-preload-project-"));
    writeFileSync(
      path.join(project, "fixture.test.ts"),
      `import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
test("leaves a directory behind", () => {
  console.log("made=" + mkdtempSync(path.join(tmpdir(), "keryx-leak-")));
  ${body}
}, 30_000);
`,
    );
    const env: Record<string, string | undefined> = { ...process.env, TMPDIR: base, TEMP: base, TMP: base };
    delete env.KERYX_TEST_TMP_ROOT;
    delete env.KERYX_TEST_TMP_OWNER;
    delete env.KERYX_TEST_KEEP_TMP;
    const proc = Bun.spawnSync(
      [process.execPath, "test", ...PRELOADS.flatMap((file) => ["--preload", file]), ...args, "./fixture.test.ts"],
      { cwd: project, env: { ...env, ...extraEnv }, stdout: "pipe", stderr: "pipe" },
    );
    const output = proc.stdout.toString() + proc.stderr.toString();
    return { exitCode: proc.exitCode, made: /made=(.*)/.exec(output)?.[1]?.trim() ?? "", output };
  }

  function withBase(check: (base: string) => void): void {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), "kb-")));
    try {
      check(base);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }

  test("this run's temp directory is its own", () => {
    expect(RUN_ROOT).not.toBe("");
    expect(tmpdir()).toBe(RUN_ROOT);
    expect(TEST_CONFIG_ROOT.startsWith(RUN_ROOT + path.sep)).toBe(true);
  });

  test("a directory a test never removes is gone after the run, whether the test passed or failed", () => {
    withBase((base) => {
      const passed = runFixture(base, "expect(1).toBe(1);");
      expect(passed.exitCode).toBe(0);
      expect(passed.made.startsWith(base + path.sep)).toBe(true);
      expect(readdirSync(base)).toEqual([]);

      const failed = runFixture(base, "expect(1).toBe(2);");
      expect(failed.exitCode).toBe(1);
      expect(failed.made.startsWith(base + path.sep)).toBe(true);
      expect(readdirSync(base)).toEqual([]);
    });
  });

  test("a removal that outlasts the default hook timeout does not fail the run", () => {
    // `--timeout` is the default for hooks too, so 1 ms stands in for the ten seconds a full run's tree takes.
    withBase((base) => {
      const many = "for (let i = 0; i < 500; i += 1) mkdirSync(path.join(tmpdir(), `d${i}`));";
      const slow = runFixture(base, many, {}, ["--timeout", "1"]);
      expect(slow.output).not.toContain("timed out");
      expect(slow.exitCode).toBe(0);
      expect(readdirSync(base)).toEqual([]);
    });
  });

  test("KERYX_TEST_KEEP_TMP=1 keeps the directory and names it", () => {
    withBase((base) => {
      const kept = runFixture(base, "expect(1).toBe(1);", { KERYX_TEST_KEEP_TMP: "1" });
      expect(existsSync(kept.made)).toBe(true);
      expect(kept.output).toContain(`test temp directory kept: ${path.dirname(kept.made)}`);
    });
  });

  test("a run started by a test shares the directory and does not remove it", () => {
    const nested = runFixture(tmpdir(), "expect(1).toBe(1);", {
      KERYX_TEST_TMP_ROOT: RUN_ROOT,
      KERYX_TEST_TMP_OWNER: String(process.pid),
    });
    expect(nested.exitCode).toBe(0);
    expect(path.dirname(nested.made)).toBe(RUN_ROOT);
    expect(existsSync(nested.made)).toBe(true);
  });

  test("a later run removes only an old directory whose run is gone", () => {
    withBase((base) => {
      const exited = Bun.spawnSync([process.execPath, "-e", ""]).pid;
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1_000);
      const runDirectory = (name: string, owner: number | undefined, old: boolean): void => {
        const dir = path.join(base, name);
        mkdirSync(dir);
        if (owner !== undefined) writeFileSync(path.join(dir, ".keryx-test-owner"), String(owner));
        if (old) utimesSync(dir, twoHoursAgo, twoHoursAgo);
      };
      runDirectory("kt-dead-old", exited, true);
      runDirectory("kt-dead-new", exited, false);
      runDirectory("kt-live-old", process.pid, true);
      runDirectory("kt-not-ours", undefined, true);

      expect(runFixture(base, "expect(1).toBe(1);").exitCode).toBe(0);
      expect(readdirSync(base).sort()).toEqual(["kt-dead-new", "kt-live-old", "kt-not-ours"]);
    });
  });
});

describe("the runner-only preload clears the operator-refusal memory before each test", () => {
  const PERMISSION = {
    question: "Allow the agent to read the credentials file?",
    options: [
      { id: "yes", label: "Yes", description: "" },
      { id: "no", label: "No", description: "" },
    ],
  };

  test("bunfig.toml lists both preloads", () => {
    const toml = readFileSync(path.join(import.meta.dir, "..", "..", "bunfig.toml"), "utf8");
    const preload = /^preload\s*=\s*\[([^\]]*)\]/m.exec(toml)?.[1] ?? "";
    expect(preload).toContain("./src/lib/test-preload.ts");
    expect(preload).toContain("./src/lib/test-preload-hooks.ts");
  });

  // These two run in order: the first leaves a refusal behind, the second must not see it.
  test("first: a refusal is recorded", () => {
    recordOperatorDenial("fingerprint-from-the-previous-test");
    expect(operatorDenied("fingerprint-from-the-previous-test")).toBe(true);
    expect(reviewAutoMayAnswer(PERMISSION)).toBe(false);
  });

  test("second: the refusal of the previous test is gone", () => {
    expect(operatorDenied("fingerprint-from-the-previous-test")).toBe(false);
    expect(reviewAutoMayAnswer(PERMISSION)).toBe(true);
  });
});
