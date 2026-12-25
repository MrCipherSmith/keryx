import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { mergedNotice } from "./merged-notice";

const REF = "https://github.com/example/project/pull/7";
let dir = "";
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "gd-merged-notice-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
const target = (value: unknown) => writeFile(path.join(dir, "manifest.json"), JSON.stringify({ target: value }), "utf8");

test("a merged or closed pull request is said, an open one is not", async () => {
  await target({ kind: "pr", ref: REF });
  expect(await mergedNotice(dir, async () => ({ exists: true, state: "MERGED" }))).toContain("the pull request is merged");
  expect(await mergedNotice(dir, async () => ({ exists: true, state: "CLOSED" }))).toContain("the pull request is closed without a merge");
  expect(await mergedNotice(dir, async () => ({ exists: true, state: "OPEN" }))).toBeUndefined();
});

test("nothing is said, and nothing fails, without an answer from the tracker", async () => {
  expect(await mergedNotice(dir, async () => ({ exists: true, state: "MERGED" }))).toBeUndefined();
  await target({ kind: "pr", ref: REF });
  expect(await mergedNotice(dir, async () => null)).toBeUndefined();
  expect(await mergedNotice(dir, async () => { throw new Error("gh: not logged in"); })).toBeUndefined();
  expect(await mergedNotice(dir, () => new Promise(() => {}), 5)).toBeUndefined();
});

test("a package with no pull request never asks the tracker", async () => {
  await target({ kind: "branch", ref: "feature" });
  let asked = 0;
  await mergedNotice(dir, async () => { asked += 1; return null; });
  expect(asked).toBe(0);
});
