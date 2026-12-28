// AFC-10 (flow 234, phase 2): the graph "staleness" signal must actually track
// the five triggers the frozen AC3 names — new commit, untracked, delete,
// rename, config change — and a git failure must never collapse into "fresh".
//
// Before this task, the boolean `graphMaybeStale` (removed in flow 237 T11,
// F4, once it had no production caller left) compared `.git/HEAD`'s own mtime to
// `nodes.jsonl`'s. That misses every trigger here: `.git/HEAD` is a symbolic
// ref ("ref: refs/heads/<branch>") whose CONTENT (and often mtime) does not
// change on an ordinary commit to the current branch, and it never reflects
// untracked/deleted/renamed working-tree state or a config-file edit at all.
// These tests build a real git fixture per trigger (never the project repo
// itself) and assert against `checkGraphStaleness`'s structured result.

import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { checkGraphStaleness } from "./staleness";
import { recordProvenance } from "../sync/provenance";

let root: string;

function git(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

/**
 * A minimal built-graph fixture: a real git repo with one committed source
 * file, a `nodes.jsonl` "graph storage" file, and recorded build provenance
 * pointing at the current HEAD — i.e. the state right after a clean
 * `keryx gdgraph build` with nothing having moved since.
 */
async function makeBuiltFixture(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-staleness-"));
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "test@test.com"]);
  git(dir, ["config", "user.name", "test"]);
  await mkdir(path.join(dir, "src"), { recursive: true });
  await mkdir(path.join(dir, ".metaproject", "data", "gdgraph", "storage"), { recursive: true });
  await writeFile(path.join(dir, "src", "a.ts"), "export const a = 1;\n");
  await writeFile(
    path.join(dir, ".metaproject", "data", "gdgraph", "storage", "nodes.jsonl"),
    '{"id":"src/a.ts","kind":"file","path":"src/a.ts","language":"typescript"}\n',
  );
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "initial build fixture"]);
  // `recordProvenance` reads `git rev-parse HEAD`, which fails with zero
  // commits — it must run AFTER the first commit exists, or it silently
  // no-ops (by design: "no-op outside a git repo", which a HEAD-less repo
  // with no commits yet also satisfies). It is deliberately left UNCOMMITTED
  // here, matching the real project's own state (`.provenance.json` sits
  // modified/untracked in the working tree right after every build) — the
  // staleness check must treat that as normal build residue, not a trigger.
  await recordProvenance(dir, "gdgraph", new Date().toISOString());
  // Ensure nodes.jsonl's mtime is not accidentally newer than a config file
  // written a moment later in the same test (mtime resolution on some
  // filesystems is coarse) by nudging it slightly into the past.
  const past = new Date(Date.now() - 5000);
  await utimes(path.join(dir, ".metaproject", "data", "gdgraph", "storage", "nodes.jsonl"), past, past);
  return dir;
}

beforeEach(async () => {
  root = await makeBuiltFixture();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test("AFC-10 control — a clean tree right after build reports fresh", async () => {
  const result = await checkGraphStaleness(root);
  expect(result.status).toBe("fresh");
  expect(result.reasons).toEqual([]);
});

test("an untracked linked worktree does not stale the parent graph", async () => {
  git(root, ["worktree", "add", "--detach", ".review-checkout"]);
  expect(await checkGraphStaleness(root)).toMatchObject({ status: "fresh", reasons: [] });

  await writeFile(path.join(root, "src", "untracked.ts"), "export const u = 1;\n");
  const result = await checkGraphStaleness(root);
  expect(result.status).toBe("stale");
  expect(result.reasons.join(" ")).toContain("src/untracked.ts");
  expect(result.reasons.join(" ")).not.toContain(".review-checkout");
});

test("an existing graph containing a linked worktree still requests a rebuild", async () => {
  git(root, ["worktree", "add", "--detach", ".review-checkout"]);
  await writeFile(path.join(root, ".metaproject", "data", "gdgraph", "storage", "nodes.jsonl"),
    JSON.stringify({ id: ".review-checkout/src/a.ts", kind: "file", path: ".review-checkout/src/a.ts" }) + "\n");
  const result = await checkGraphStaleness(root);
  expect(result.status).toBe("stale");
  expect(result.reasons.join(" ")).toContain(".review-checkout/");
});

const STORED = [".metaproject", "data", "gdgraph", "storage", "nodes.jsonl"];
/** What a rebuild does for this check: the graph holds exactly these files and is newer than every edit so far. */
async function rebuild(files: string[], dir = root): Promise<void> {
  await writeFile(path.join(dir, ...STORED), files.map((file) => JSON.stringify({ id: file, kind: "file", path: file }) + "\n").join(""));
  const soon = new Date(Date.now() + 1000);
  await utimes(path.join(dir, ...STORED), soon, soon);
}

test("untracked files a build never indexes do not stale the graph", async () => {
  for (const file of [".keryx/sandbox-policy.json", "openspec/specs/checkout/spec.md", "NOTES.md", "dist/out.js", "web/build/out.js"]) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), "x\n");
  }
  expect(await checkGraphStaleness(root)).toEqual({ status: "fresh", reasons: [] });
});

test("a rebuild clears untracked, deleted and renamed files before they are committed", async () => {
  await writeFile(path.join(root, "src", "gone.ts"), "export const gone = true;\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "a second file"]);
  await recordProvenance(root, "gdgraph", new Date().toISOString());
  await rebuild(["src/a.ts", "src/gone.ts"]);
  expect((await checkGraphStaleness(root)).status).toBe("fresh");

  await rm(path.join(root, "src", "gone.ts"));
  git(root, ["mv", "src/a.ts", "src/moved.ts"]);
  await mkdir(path.join(root, "lib", "deep"), { recursive: true });
  await writeFile(path.join(root, "lib", "deep", "new.ts"), "export const n = 1;\n");
  const before = (await checkGraphStaleness(root)).reasons.join(" ");
  for (const file of ["src/gone.ts", "src/moved.ts", "lib/deep/new.ts"]) expect(before).toContain(file);

  await rebuild(["src/moved.ts", "lib/deep/new.ts"]);
  expect(await checkGraphStaleness(root)).toEqual({ status: "fresh", reasons: [] });
});

test("an untracked file the graph holds stales it again when it is edited or removed", async () => {
  await mkdir(path.join(root, "lib"));
  for (const name of ["one.ts", "two.ts"]) await writeFile(path.join(root, "lib", name), "export const n = 1;\n");
  await rebuild(["src/a.ts", "lib/one.ts", "lib/two.ts"]);
  expect((await checkGraphStaleness(root)).status).toBe("fresh");

  const later = new Date(Date.now() + 5000);
  await utimes(path.join(root, "lib", "one.ts"), later, later);
  const edited = (await checkGraphStaleness(root)).reasons.join(" ");
  expect(edited).toContain("lib/one.ts");
  expect(edited).not.toContain("lib/two.ts");

  await rebuild(["src/a.ts", "lib/one.ts", "lib/two.ts"]);
  await utimes(path.join(root, "lib", "one.ts"), new Date(0), new Date(0));
  await rm(path.join(root, "lib", "two.ts"));
  expect((await checkGraphStaleness(root)).reasons.join(" ")).toContain("lib/two.ts");
});

test("in a repository with several projects only this project's files count", async () => {
  const project = path.join(root, "packages", "proj");
  await mkdir(path.join(project, "src"), { recursive: true });
  await mkdir(path.dirname(path.join(project, ...STORED)), { recursive: true });
  await writeFile(path.join(project, "src", "a.ts"), "export const a = 1;\n");
  await recordProvenance(project, "gdgraph", new Date().toISOString());
  await rebuild(["src/a.ts"], project);
  await writeFile(path.join(root, "src", "sibling.ts"), "export const s = 1;\n");
  // The whole project is untracked: git reports only "packages/".
  expect(await checkGraphStaleness(project)).toEqual({ status: "fresh", reasons: [] });
  await writeFile(path.join(project, "src", "b.ts"), "export const b = 1;\n");
  expect((await checkGraphStaleness(project)).reasons.join(" ")).toContain("packages/proj/src/b.ts");
});

test("AFC-10 trigger 1/5 — a new commit since the build invalidates the snapshot", async () => {
  await writeFile(path.join(root, "src", "b.ts"), "export const b = 1;\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "a new commit after the graph was built"]);

  const result = await checkGraphStaleness(root);
  expect(result.status).not.toBe("fresh");
});

test("AFC-10 trigger 2/5 — an untracked file invalidates the snapshot", async () => {
  await writeFile(path.join(root, "src", "untracked.ts"), "export const u = 1;\n");

  const result = await checkGraphStaleness(root);
  expect(result.status).not.toBe("fresh");
});

test("AFC-10 trigger 3/5 — a deleted tracked file invalidates the snapshot", async () => {
  await rm(path.join(root, "src", "a.ts"));

  const result = await checkGraphStaleness(root);
  expect(result.status).not.toBe("fresh");
});

test("AFC-10 trigger 4/5 — a rename invalidates the snapshot even though file count and content are unchanged", async () => {
  // The subtle case: `git mv` keeps the file count and byte content identical
  // to the fixture's committed state — only the path moved.
  git(root, ["mv", "src/a.ts", "src/a-renamed.ts"]);

  const result = await checkGraphStaleness(root);
  expect(result.status).not.toBe("fresh");
});

test("AFC-10 trigger 5/5 — a gdgraph.config.json change invalidates the snapshot", async () => {
  await writeFile(
    path.join(root, ".metaproject", "gdgraph.config.json"),
    JSON.stringify({ affected: { defaultDepth: 2 } }) + "\n",
  );

  const result = await checkGraphStaleness(root);
  expect(result.status).not.toBe("fresh");
});

test("AFC-10 group 3 — a git failure is reported as unknown, never as fresh", async () => {
  // Delete the .git directory entirely so every git invocation the check
  // makes fails (spawn succeeds, git exits non-zero / "not a git repository").
  await rm(path.join(root, ".git"), { recursive: true, force: true });

  const result = await checkGraphStaleness(root);
  expect(result.status).toBe("unknown");
  expect(result.reasons.length).toBeGreaterThan(0);
});

test("a selective show-prefix failure is unknown and recovery is fresh", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-prefix-probe-"));
  const oldPath = process.env.PATH;
  const realGit = Bun.which("git");
  expect(realGit).not.toBeNull();
  try {
    const wrapper = path.join(dir, "git");
    await writeFile(wrapper, `#!/bin/sh
if [ "$1" = "rev-parse" ] && [ "$2" = "--show-prefix" ]; then exit 1; fi
exec "${realGit}" "$@"
`);
    await chmod(wrapper, 0o755);
    process.env.PATH = `${dir}${path.delimiter}${oldPath ?? ""}`;
    const result = await checkGraphStaleness(root);
    expect(result.status).toBe("unknown");
    expect(result.reasons).toContain("git rev-parse --show-prefix failed");
    if (oldPath === undefined) delete process.env.PATH;
    else process.env.PATH = oldPath;
    expect((await checkGraphStaleness(root)).status).toBe("fresh");
  } finally {
    if (oldPath === undefined) delete process.env.PATH;
    else process.env.PATH = oldPath;
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test("AFC-10 — graph never built at all is reported as stale (not fresh), not a git failure", async () => {
  await rm(path.join(root, ".metaproject", "data", "gdgraph", "storage", "nodes.jsonl"));

  const result = await checkGraphStaleness(root);
  expect(result.status).toBe("stale");
});

// ---------------------------------------------------------------------------
// T19 finding 3 (flow 234 review) — `git status --porcelain` prints paths
// relative to the REPOSITORY ROOT, not to the directory git was invoked in.
// The `.metaproject/` exclusion in `categorizeStatusLines` compared a bare
// `.metaproject/` prefix against those repo-root-relative paths, which only
// ever matches when the project root IS the git root. In a monorepo where the
// project root sits below the git root, the prefix never matches, so the
// graph's own build residue (`.provenance.json`, `artifacts/*` — expected to
// sit modified/untracked right after every build) reads as a real untracked
// file and the graph reports stale immediately after every clean build.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// F9 (fix round 1) — with `core.quotePath` at its default (on), `git status
// --porcelain` octal-escapes and double-quotes a non-ASCII path
// (`"src/caf\303\251.ts"` for `src/café.ts`), so the previous line-oriented,
// quote-stripping parser read the ESCAPED text as the path and every
// `stat()` against it missed — the edit went unreported ("fresh" instead of
// "stale"). `-z` output is never quoted/escaped, sidestepping this entirely.
// ---------------------------------------------------------------------------

test("F9 — editing a non-ASCII-named tracked file invalidates the snapshot (core.quotePath escaping)", async () => {
  // A dedicated fixture (not the shared `root`, which never has a non-ASCII
  // file in it): `café.ts` must be TRACKED (committed) before the build, so
  // the only thing that trips afterward is a pure content edit — the
  // `modified` bucket the octal-escaping bug lived in. `core.quotePath`
  // defaults to on (nothing here disables it), which is exactly the
  // condition F9 names.
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-staleness-nonascii-"));
  try {
    git(dir, ["init", "-q"]);
    git(dir, ["config", "user.email", "test@test.com"]);
    git(dir, ["config", "user.name", "test"]);
    await mkdir(path.join(dir, "src"), { recursive: true });
    await mkdir(path.join(dir, ".metaproject", "data", "gdgraph", "storage"), { recursive: true });
    await writeFile(path.join(dir, "src", "café.ts"), "export const original = 1;\n");
    await writeFile(
      path.join(dir, ".metaproject", "data", "gdgraph", "storage", "nodes.jsonl"),
      '{"id":"src/café.ts","kind":"file","path":"src/café.ts","language":"typescript"}\n',
    );
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "initial build fixture with a non-ascii filename"]);
    await recordProvenance(dir, "gdgraph", new Date().toISOString());
    const past = new Date(Date.now() - 5000);
    await utimes(path.join(dir, ".metaproject", "data", "gdgraph", "storage", "nodes.jsonl"), past, past);

    // Right after the "build": a clean tree, same commit as provenance.
    expect((await checkGraphStaleness(dir)).status).toBe("fresh");

    // A pure content edit to the non-ASCII-named file — HEAD does not move,
    // only the working tree does.
    await writeFile(path.join(dir, "src", "café.ts"), "export const original = 2;\n");

    const result = await checkGraphStaleness(dir);
    expect(result.status).toBe("stale");
    expect(result.reasons.some((reason) => reason.includes("café.ts"))).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("T19 finding 3 — a project root below the git root still excludes its own .metaproject build residue", async () => {
  const gitRoot = await mkdtemp(path.join(tmpdir(), "keryx-staleness-monorepo-"));
  try {
    git(gitRoot, ["init", "-q"]);
    git(gitRoot, ["config", "user.email", "test@test.com"]);
    git(gitRoot, ["config", "user.name", "test"]);

    const projectDir = path.join(gitRoot, "packages", "proj");
    await mkdir(path.join(projectDir, "src"), { recursive: true });
    await mkdir(path.join(projectDir, ".metaproject", "data", "gdgraph", "storage"), { recursive: true });
    await writeFile(path.join(projectDir, "src", "a.ts"), "export const a = 1;\n");
    await writeFile(
      path.join(projectDir, ".metaproject", "data", "gdgraph", "storage", "nodes.jsonl"),
      '{"id":"src/a.ts","kind":"file","path":"src/a.ts","language":"typescript"}\n',
    );
    git(gitRoot, ["add", "-A"]);
    git(gitRoot, ["commit", "-q", "-m", "initial monorepo build fixture"]);

    // Mirrors `makeBuiltFixture`: `recordProvenance` leaves `.provenance.json`
    // UNCOMMITTED, exactly like a real `keryx gdgraph build` does — this is
    // the graph's own bookkeeping the exclusion exists to skip, and (per the
    // reviewer's repro) the ONLY dirty entry in the working tree here.
    await recordProvenance(projectDir, "gdgraph", new Date().toISOString());
    const past = new Date(Date.now() - 5000);
    await utimes(
      path.join(projectDir, ".metaproject", "data", "gdgraph", "storage", "nodes.jsonl"),
      past,
      past,
    );

    const result = await checkGraphStaleness(projectDir);
    // Before the fix: `git status --porcelain` (run with cwd=projectDir)
    // prints "packages/proj/.metaproject/data/gdgraph/.provenance.json",
    // which does not start with the bare ".metaproject/" prefix the old
    // check compared against — so it read as a real untracked file and this
    // was "stale" on a repo with nothing but the graph's own residue dirty.
    expect(result.status).toBe("fresh");
    expect(result.reasons).toEqual([]);
  } finally {
    await rm(gitRoot, { recursive: true, force: true });
  }
});
