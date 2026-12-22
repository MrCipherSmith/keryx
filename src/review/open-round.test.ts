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

test("a closed round, an imported package, another pull request or another commit does not refuse", async () => {
  await round("closed", { status: "closed" });
  await round("imported", { mode: "ingest" });
  await round("other", { target: { kind: "pr", ref: "https://github.com/example/project/pull/8", head: HEAD } });
  expect(await openRoundRefusal(cwd, REF, undefined)).toBeUndefined();
  await round("open");
  expect(await openRoundRefusal(cwd, REF, "c".repeat(40))).toBeUndefined();
});
