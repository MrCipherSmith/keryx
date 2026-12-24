import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { OVERLAY_RECORD_PATH, readOverlayRecord } from "./copy-state";
import { syncOverlay, type SyncOverlayOptions } from "./overlay";

let base: string;
let project: string;
let repo: string;
let clones: string;

// Each of these starts git or the CLI several times; under load that passes the 5 s default.
const TIMEOUT = 60_000;

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "keryx-overlay-git-"));
  project = path.join(base, "project");
  repo = path.join(base, "repo");
  clones = path.join(base, "clones");
  await mkdir(path.join(base, "no-templates"), { recursive: true });
  await mkdir(clones);
  await put(project, ".metaproject/metaproject.json", "{}\n");
  await mkdir(repo);
  git("init", "-q", "-b", "main");
  await commit("acme/skills/review-house/SKILL.md", skill("one"));
}, TIMEOUT);

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

function skill(body: string): string {
  return `---\nname: review-house\nmetadata:\n  category: review\n---\n\n# House\n\n${body}\n`;
}

async function put(root: string, relative: string, content: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
  await writeFile(path.join(root, relative), content, "utf8");
}

function git(...args: string[]): string {
  const result = Bun.spawnSync(
    ["git", "-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args],
    { env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TEMPLATE_DIR: path.join(base, "no-templates") } },
  );
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

async function commit(file: string, content: string): Promise<string> {
  await put(repo, file, content);
  git("add", file);
  git("commit", "-q", "-m", `add ${file}`);
  return git("rev-parse", "HEAD");
}

const url = (): string => pathToFileURL(repo).href;
const SKILL_MD = ".metaproject/project-skills/review/review-house/SKILL.md";

function run(command: "install" | "update", extra: Partial<SyncOverlayOptions> = {}) {
  return syncOverlay({ projectRoot: project, command, tempRoot: clones, ...extra });
}

const installed = () => readFile(path.join(project, SKILL_MD), "utf8");

/** Exit code and message of a run that must fail. */
async function failure(extra: Partial<SyncOverlayOptions>): Promise<string> {
  try {
    await run("install", extra);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("the run did not fail");
}

async function untouched(): Promise<void> {
  expect(await readdir(path.join(project, ".metaproject"))).toEqual(["metaproject.json"]);
  expect(await readFile(path.join(project, ".metaproject/metaproject.json"), "utf8")).toBe("{}\n");
  expect(await readdir(clones)).toEqual([]);
}

describe("overlay from a git repository", () => {
  test("installs from a branch and a path, records the commit and leaves no clone", async () => {
    const head = git("rev-parse", "HEAD");
    const result = await run("install", { from: url(), ref: "main", path: "acme" });

    expect(result.commit).toBe(head);
    expect(await installed()).toContain("one");
    expect(await installed()).toContain(`Origin: git+${url()}#${head}:acme/skills/review-house/SKILL.md`);
    const record = await readOverlayRecord(project);
    expect(record).toMatchObject({ source: url(), ref: "main", path: "acme", commit: head });
    expect(await readdir(clones)).toEqual([]);
  }, TIMEOUT);

  test("update re-reads the recorded source, and --ref pins another revision", async () => {
    const first = git("rev-parse", "HEAD");
    git("tag", "-a", "v1", "-m", "v1");
    await run("install", { from: url(), path: "acme" });
    const second = await commit("acme/skills/review-house/SKILL.md", skill("two"));

    const updated = await run("update");
    expect(updated.commit).toBe(second);
    expect(await installed()).toContain("two");

    const back = await run("update", { ref: "v1" });
    expect(back.commit).toBe(first);
    expect(await installed()).toContain("one");

    const bySha = await run("update", { ref: second });
    expect(bySha.commit).toBe(second);
    expect(await readdir(clones)).toEqual([]);
  }, TIMEOUT);

  test("a hook the repository or a template would run is not run", async () => {
    const marker = path.join(base, "hook-ran");
    await put(repo, ".git/hooks/post-checkout", `#!/bin/sh\ntouch ${marker}\n`);
    await chmod(path.join(repo, ".git/hooks/post-checkout"), 0o755);
    await run("install", { from: url(), path: "acme" });
    expect(existsSync(marker)).toBe(false);
  }, TIMEOUT);

  test("a missing ref fails, changes nothing and leaves no clone", async () => {
    const message = await failure({ from: url(), ref: "no-such-branch" });
    expect(message).toContain("no-such-branch");
    await untouched();
  }, TIMEOUT);

  test("a clone that fails changes nothing", async () => {
    await failure({ from: pathToFileURL(path.join(base, "absent")).href });
    await untouched();
  }, TIMEOUT);

  test.each([
    "https://user:s3cret-value@example.invalid/acme.git",
    "https://s3cret-value@example.invalid/acme.git",
    "git+https://user:s3cret-value@example.invalid/acme.git",
    "ssh://user:s3cret-value@example.invalid/acme.git",
    "https://example.invalid/acme.git?access_token=s3cret-value",
    "user:s3cret-value@example.invalid:acme.git",
    "http://user:s3cret-value@example.invalid/acme.git",
    "git://user:s3cret-value@example.invalid/acme.git",
    "ext::sh -c 'echo s3cret-value'",
    "https://user:s3cret-value@[bad/acme.git",
  ])("refuses %s without printing the credential", async (from) => {
    const message = await failure({ from });
    expect(message).not.toContain("s3cret-value");
    // Refused from the value itself: git is never started with it.
    expect(message).not.toContain("cannot fetch");
    await untouched();
  });

  test.each(["--upload-pack=touch x", "-x", "main:refs/heads/x", "+main", "a b"])("refuses the ref %p", async (ref) => {
    expect(await failure({ from: url(), ref })).toContain("--ref");
    await untouched();
  });

  test("a URL that starts with a dash is not passed to git", async () => {
    expect(await failure({ from: "--upload-pack=x" })).toContain("--from");
    await untouched();
  });

  test.each(["../outside", "/etc", "acme/../..", "-x"])("refuses --path %p", async (inside) => {
    expect(await failure({ from: url(), path: inside })).toContain("--path");
    await untouched();
  });

  test("a --path that leaves the clone through a symlink is refused", async () => {
    const outside = path.join(base, "outside");
    await put(outside, "skills/review-leak/SKILL.md", skill("leak"));
    await symlink(outside, path.join(repo, "escape"));
    git("add", "escape");
    git("commit", "-q", "-m", "symlink");
    expect(await failure({ from: url(), path: "escape" })).toContain("--path");
    await untouched();
  }, TIMEOUT);

  test("--ref with a directory source is refused", async () => {
    expect(await failure({ from: path.join(repo, "acme"), ref: "main" })).toContain("--ref");
    await untouched();
  });

  test("--path narrows a directory source and is recorded", async () => {
    await run("install", { from: repo, path: "acme" });
    expect(await readOverlayRecord(project)).toMatchObject({ path: "acme" });
    expect(existsSync(path.join(project, OVERLAY_RECORD_PATH))).toBe(true);
  });
});

describe("keryx skills overlay, from the command line", () => {
  const cli = path.join(import.meta.dir, "..", "cli.ts");
  const keryx = (...args: string[]) => {
    const result = Bun.spawnSync([process.execPath, cli, "skills", "overlay", ...args], { cwd: project });
    return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
  };

  test("exit codes: 0 done, 1 refused or usage, 2 could not tell, and no credential in any output", async () => {
    expect(keryx("install", "--from", url(), "--path", "acme").code).toBe(0);
    for (const args of [
      ["install", "--from", "https://user:s3cret-value@example.invalid/a.git", "--json"],
      ["install", "https://user:s3cret-value@example.invalid/a.git"],
      ["install", "--from", url(), "--frm=https://user:s3cret-value@example.invalid/a.git"],
    ]) {
      const refused = keryx(...args);
      expect(refused.code).toBe(1);
      expect(refused.out + refused.err).not.toContain("s3cret-value");
    }
    const missing = keryx("update", "--ref", "no-such-branch", "--json");
    expect(missing.code).toBe(2);
    expect(JSON.parse(missing.out)).toMatchObject({ schemaVersion: 1, outcome: "error" });
  }, TIMEOUT);
});
