import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { openRoundRefusal } from "./open-round";

const REF = "https://github.com/example/project/pull/7";
const HEAD = "b".repeat(40);
let cwd = "";
beforeEach(async () => { cwd = await mkdtemp(path.join(tmpdir(), "gd-open-round-")); });
afterEach(async () => { await rm(cwd, { recursive: true, force: true }); });

async function round(reviewId: string, over: Record<string, unknown> = {}): Promise<void> {
  const dir = path.join(cwd, ".metaproject", "reviews", reviewId);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ reviewId, mode: "review-flow", status: "draft", target: { kind: "pr", ref: REF, head: HEAD }, ...over }), "utf8");
}

test("an open round of the same pull request is named, with the flag that records into it", async () => {
  await round("r1");
  const refusal = await openRoundRefusal(cwd, "https://github.com/Example/Project/pull/7/", undefined);
  expect(refusal).toContain("round r1 of this pull request is still open");
  expect(refusal).toContain("--review-id r1");
  expect(await openRoundRefusal(cwd, REF, HEAD.slice(0, 12))).toContain("r1");
});

const git = (origin: string | undefined) => async () =>
  ({ stdout: origin ?? "", stderr: "", exitCode: origin === undefined ? 2 : 0 });
const ORIGIN = git("git@github.com:Example/project.git");

test("the pull request is found however it is named", async () => {
  await round("r1");
  for (const ref of [REF, `${REF}/files`, "example/project#7", "#7", "7", " 7 "]) {
    expect(await openRoundRefusal(cwd, ref, undefined, ORIGIN)).toContain("round r1");
  }
});

test("a round started by number is found by the address", async () => {
  await round("r1", { target: { kind: "pr", ref: "7", head: HEAD } });
  expect(await openRoundRefusal(cwd, REF, undefined, ORIGIN)).toContain("round r1");
  expect(await openRoundRefusal(cwd, "https://github.com/other/project/pull/7", undefined, ORIGIN)).toBeUndefined();
});

test("a number alone means the repository of origin only", async () => {
  await round("r1");
  expect(await openRoundRefusal(cwd, "7", undefined, git("https://github.com/other/project.git"))).toBeUndefined();
  expect(await openRoundRefusal(cwd, "7", undefined, git(undefined))).toBeUndefined();
});

test("a round stays open after an ingest into it, until it is completed", async () => {
  await round("r1", { mode: "ingest" });
  await continues("r1", "gone");
  expect(await openRoundRefusal(cwd, REF, undefined, ORIGIN)).toContain("round r1");
  await round("r1", { mode: "ingest", status: "closed" });
  expect(await openRoundRefusal(cwd, REF, undefined, ORIGIN)).toBeUndefined();
});

test("a closed round, an imported package, another pull request or another commit does not refuse", async () => {
  await round("closed", { status: "closed" });
  await round("imported", { mode: "ingest" });
  await round("other", { target: { kind: "pr", ref: "https://github.com/example/project/pull/8", head: HEAD } });
  expect(await openRoundRefusal(cwd, REF, undefined)).toBeUndefined();
  await round("open");
  expect(await openRoundRefusal(cwd, REF, "c".repeat(40))).toBeUndefined();
});

/** round.json naming `previous` as the package this one continues (flow 566: a later pass of the round). */
async function continues(reviewId: string, previous: string): Promise<void> {
  await writeFile(path.join(cwd, ".metaproject", "reviews", reviewId, "round.json"), JSON.stringify({
    v: 1, round: 1, source: "local-package", sourcesTried: [], mode: "delta", range: { base: HEAD, head: "c".repeat(40) },
    previous: { reviewId: previous, reviewedHead: HEAD, packagePath: `.metaproject/reviews/${previous}` },
    fixHunks: [], newHunks: [], carried: [],
  }), "utf8");
}

test("flow 566: an earlier pass's package a later pass continues neither refuses nor is named", async () => {
  await round("pass-1", { updatedAt: "2026-12-22T10:00:00.000Z" });
  await round("pass-2", { updatedAt: "2026-12-22T09:00:00.000Z", target: { kind: "pr", ref: REF, head: "c".repeat(40) } });
  await continues("pass-2", "pass-1");
  // Both are open by status; only the current pass is the open round, even when the earlier one was touched later.
  const refusal = await openRoundRefusal(cwd, REF, undefined);
  expect(refusal).toContain("round pass-2 of this pull request is still open");
  expect(refusal).not.toContain("pass-1");
  // Ingesting the earlier pass's head refuses nothing: its round went on in pass-2.
  expect(await openRoundRefusal(cwd, REF, HEAD)).toBeUndefined();
  // The current pass closed: the earlier pass's leftover open status does not refuse.
  await round("pass-2", { status: "closed", target: { kind: "pr", ref: REF, head: "c".repeat(40) } });
  await continues("pass-2", "pass-1");
  expect(await openRoundRefusal(cwd, REF, undefined)).toBeUndefined();
});
