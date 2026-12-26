import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { RewindEntry } from "./manifest";
import {
  PACK_BACKLOG_PER_RUN,
  PACK_CONSOLIDATE_PACKS,
  packBacklog,
  PACK_SNAPSHOT_FANOUT,
  schedulePack,
  scheduleSnapshotPack,
  shadowLockPath,
  withShadowLock,
} from "./pack";
import { restoreTree } from "./restore";
import { enforceRetention } from "./retention";
import { gitOk, initShadow, shadowRepo, type ShadowRepo } from "./shadow";
import { captureTree, writeSnapshotRef } from "./snapshot";
import { makeProject, read, type TestProject, write } from "./rewind.test-helpers";

const now = { minFanout: 0, cooldownMs: 0 };

async function setup(): Promise<{ project: TestProject; repo: ShadowRepo }> {
  const project = makeProject();
  const repo = shadowRepo(project.rewindDir, project.root);
  await initShadow(repo);
  return { project, repo };
}

async function snapshot(project: TestProject, repo: ShadowRepo, seq: number): Promise<string> {
  write(project.root, "a.txt", `${"line of text\n".repeat(200)}version ${seq}\n`);
  write(project.root, `files/${seq}.bin`, new Uint8Array([0, 1, 2, seq, 255]));
  const { tree } = await captureTree(repo);
  await writeSnapshotRef(repo, seq, tree);
  return tree;
}

/** Every path, blob id and blob content a tree reaches. */
async function contents(repo: ShadowRepo, tree: string): Promise<string> {
  const listing = await gitOk(repo, ["ls-tree", "-r", "-z", "-l", tree]);
  const blobs: string[] = [];
  for (const line of listing.split("\0").filter(Boolean)) blobs.push(await gitOk(repo, ["cat-file", "blob", line.split(/\s+/)[2]!]));
  return listing + blobs.join("\0");
}

async function counts(repo: ShadowRepo): Promise<{ loose: number; packs: number }> {
  const out = await gitOk(repo, ["count-objects", "-v"]);
  const value = (key: string): number => Number(new RegExp(`^${key}: (\\d+)`, "m").exec(out)?.[1]);
  return { loose: value("count"), packs: value("packs") };
}

async function packNow(rewindDir: string): Promise<void> {
  const run = schedulePack(rewindDir, now);
  expect(run).toBeDefined();
  expect(await run!.done).toBe(0);
}

function fill17(rewindDir: string, count: number): void {
  const dir = path.join(rewindDir, "shadow.git", "objects", "17");
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < count; i += 1) writeFileSync(path.join(dir, i.toString(16).padStart(38, "0")), "");
}

test("snapshots restore byte-identically after packing, and no reachable object stays loose", async () => {
  const { project, repo } = await setup();
  const trees: string[] = [];
  for (let seq = 1; seq <= 4; seq += 1) trees.push(await snapshot(project, repo, seq));
  const before = await Promise.all(trees.map((tree) => contents(repo, tree)));
  const first = read(project.root, "a.txt");

  await packNow(project.rewindDir);

  expect(await counts(repo)).toEqual({ loose: 0, packs: 1 });
  expect(await Promise.all(trees.map((tree) => contents(repo, tree)))).toEqual(before);
  await restoreTree(repo, trees[0]!);
  expect(read(project.root, "a.txt")).toBe(first.replace("version 4", "version 1"));
  expect(existsSync(shadowLockPath(project.rewindDir))).toBe(false);
}, 30_000);

test("retention still prunes packed stores, and consolidation keeps every snapshot", async () => {
  const { project, repo } = await setup();
  const entries: RewindEntry[] = [];
  for (let seq = 1; seq <= PACK_CONSOLIDATE_PACKS + 1; seq += 1) {
    const tree = await snapshot(project, repo, seq);
    entries.push({ seq, kind: "turn", tree, at: "2026-01-01T00:00:00.000Z", archiveIndex: null, prompt: "", skipped: [] });
    await gitOk(repo, ["repack", "-d", "-q"]);
  }
  const { keep, dropped } = await enforceRetention(repo, entries, 4);
  expect(dropped).toBe(PACK_CONSOLIDATE_PACKS - 3);
  const before = await Promise.all(keep.map((entry) => contents(repo, entry.tree)));

  await packNow(project.rewindDir);

  expect((await counts(repo)).packs).toBe(1);
  expect(await Promise.all(keep.map((entry) => contents(repo, entry.tree)))).toEqual(before);
}, 60_000);

test("snapshots taken while a repack runs survive it", async () => {
  const { project, repo } = await setup();
  const trees: string[] = [];
  for (let seq = 1; seq <= 3; seq += 1) trees.push(await snapshot(project, repo, seq));
  const run = schedulePack(project.rewindDir, now)!;
  let exclusive: boolean | undefined;
  await withShadowLock(project.rewindDir, async (held) => {
    exclusive = held;
    trees.push(await snapshot(project, repo, 4));
  });
  expect(await run.done).toBe(0);
  expect(exclusive).toBeDefined();
  for (const tree of trees) expect((await contents(repo, tree)).length).toBeGreaterThan(0);
  await restoreTree(repo, trees[3]!);
}, 30_000);

test("a held shadow lock stops a repack and leaves a snapshot non-exclusive", async () => {
  const { project, repo } = await setup();
  await snapshot(project, repo, 1);
  await withShadowLock(project.rewindDir, async (outer) => {
    expect(outer).toBe(true);
    expect(schedulePack(project.rewindDir, now)).toBeUndefined();
    await withShadowLock(project.rewindDir, async (inner) => expect(inner).toBe(false));
  });
}, 30_000);

test("the snapshot trigger respects the loose-object threshold and the cooldown", async () => {
  const { project } = await setup();
  fill17(project.rewindDir, PACK_SNAPSHOT_FANOUT - 1);
  expect(scheduleSnapshotPack(project.rewindDir)).toBeUndefined();
  fill17(project.rewindDir, PACK_SNAPSHOT_FANOUT);
  const run = scheduleSnapshotPack(project.rewindDir);
  expect(run).toBeDefined();
  await run!.done;
  expect(scheduleSnapshotPack(project.rewindDir)).toBeUndefined();
}, 30_000);

test("the backlog packs at most the per-run cap, skips open sessions, and is throttled", async () => {
  const project = makeProject();
  const root = path.join(path.dirname(project.root), "sessions");
  const dirs = ["s1", "s2", "open"].map((id) => path.join(root, "proj", id, "rewind"));
  for (const [index, dir] of dirs.entries()) {
    await initShadow(shadowRepo(dir, project.root));
    fill17(dir, 1 + index);
  }
  const lease = path.join(root, "proj", "open", "active.lease");
  mkdirSync(lease, { recursive: true });
  writeFileSync(path.join(lease, "owner.json"), "{}");
  // An old session's work tree may no longer exist.
  rmSync(project.root, { recursive: true, force: true });

  const first = packBacklog(root);
  expect(first).toHaveLength(PACK_BACKLOG_PER_RUN);
  expect(first[0]!.rewindDir).toBe(dirs[1]!);
  expect(await first[0]!.done).toBe(0);
  expect(packBacklog(root)).toHaveLength(0);

  utimesSync(path.join(root, ".rewind-pack-sweep"), new Date(0), new Date(0));
  const second = packBacklog(root);
  expect(second.map((run) => run.rewindDir)).toEqual([dirs[0]!]);
  expect(await second[0]!.done).toBe(0);
  expect(readdirSync(path.join(root, "proj"))).toHaveLength(3);
}, 30_000);
