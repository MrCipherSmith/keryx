import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { openRoundRefusal } from "./open-round";

type Git = NonNullable<Parameters<typeof openRoundRefusal>[3]>;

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

test("a number alone means the repository of origin or upstream only", async () => {
  await round("r1");
  expect(await openRoundRefusal(cwd, "7", undefined, git("https://github.com/other/project.git"))).toBeUndefined();
  const fork: Git = async (args) => ({ stderr: "", exitCode: 0,
    stdout: args.at(-1) === "upstream" ? "https://github.com/example/project.git" : "git@github.com:me/project.git" });
  expect(await openRoundRefusal(cwd, "7", undefined, fork)).toContain("round r1");
});

test("with no repository to read, an open round with that number refuses", async () => {
  await round("r1");
  for (const origin of [undefined, "/srv/mirrors/project.git"]) {
    expect(await openRoundRefusal(cwd, "7", undefined, git(origin))).toContain("round r1");
    expect(await openRoundRefusal(cwd, "8", undefined, git(origin))).toBeUndefined();
  }
});

const SPELLINGS = [
  REF, `${REF}/`, `${REF}/files`, `${REF}/commits`, `${REF}/checks?x=1`, `${REF}#discussion_r1`,
  "https://github.com:443/example/project/pull/7", "http://someone@www.github.com/Example/Project/pull/7",
  "github.com/example/project/pull/7", "example/project#7", "#7", "7", "pull/7", "PR 7", "pr #7",
];
test.each(SPELLINGS)("a round opened as %s is found by every other spelling, and by no other number or repository", async (opened) => {
  await round("r1", { target: { kind: "pr", ref: opened, head: HEAD } });
  for (const ref of SPELLINGS) {
    expect({ ref, found: (await openRoundRefusal(cwd, ref, undefined, ORIGIN))?.includes("round r1") }).toEqual({ ref, found: true });
  }
  for (const ref of ["8", "pull/8", "PR 77", "example/other#7", "https://github.com/other/project/pull/7", `${REF}7/files`]) {
    expect({ ref, refusal: await openRoundRefusal(cwd, ref, undefined, ORIGIN) }).toEqual({ ref, refusal: undefined });
  }
});

const GHE = "https://ghe.example.com/team/app/pull/7";
test.each([
  "https://ghe.example.com/team/app.git", "https://ghe.example.com:8443/team/app", "git@ghe.example.com:team/app.git",
  "ssh://git@ghe.example.com:22/team/app.git", "git@ghe-work:team/app.git",
])("on another host, with origin %s", async (url) => {
  const forms = [GHE, `${GHE}/files`, "https://ghe.example.com:8443/team/app/pull/7/commits?a=1#b", "7", "pull/7"];
  for (const opened of forms) {
    await round("r1", { target: { kind: "pr", ref: opened, head: HEAD } });
    for (const ref of forms) {
      expect({ opened, ref, found: (await openRoundRefusal(cwd, ref, undefined, git(url)))?.includes("round r1") }).toEqual({ opened, ref, found: true });
    }
    expect(await openRoundRefusal(cwd, "https://ghe.example.com/team/other/pull/7", undefined, git(url))).toBeUndefined();
    expect(await openRoundRefusal(cwd, "8", undefined, git(url))).toBeUndefined();
  }
});

test.each(["ssh://git@github.com:22/example/project.git", "ssh://git@ssh.github.com:443/example/project.git",
  "git@github-work:example/project.git", "git@github.com-work:example/project", "https://github.com:443/example/project.git",
])("a bare number is read from origin %s", async (url) => {
  await round("r1");
  expect(await openRoundRefusal(cwd, "7", undefined, git(url))).toContain("round r1");
  await round("r1", { target: { kind: "pr", ref: "7", head: HEAD } });
  expect(await openRoundRefusal(cwd, REF, undefined, git(url))).toContain("round r1");
  expect(await openRoundRefusal(cwd, "https://github.com/other/project/pull/7", undefined, git(url))).toBeUndefined();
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
