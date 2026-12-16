// `keryx review release` through the command: the sessions it lets go of when the operator runs it at a terminal (no
// session id in the environment), and a Desktop round that never got a package. Before, the terminal form cleared only
// the project pointer and the reminders of the session kept going; a round with no package could not be released at all.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { reviewCommand } from "./review";
import { resolveActiveReview, sessionReleasedReviewIds, writeActiveReview } from "../review/active-review";
import { openReviewRound, reviewStatePath } from "../review/review-state";

const ORIGINAL_CWD = process.cwd();
const ORIGINAL_SESSION = process.env.KERYX_REVIEW_SESSION_ID;
const SESSION_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
let ROOT = "";
let printed: string[] = [];
const realLog = console.log;

beforeEach(async () => {
  ROOT = await mkdtemp(path.join(tmpdir(), "keryx-release-cli-"));
  await mkdir(path.join(ROOT, ".metaproject"), { recursive: true });
  delete process.env.KERYX_REVIEW_SESSION_ID;
  printed = [];
  console.log = (...parts: unknown[]) => printed.push(parts.join(" "));
  process.exitCode = 0;
  process.chdir(ROOT);
});

afterEach(async () => {
  console.log = realLog;
  process.chdir(ORIGINAL_CWD);
  if (ORIGINAL_SESSION === undefined) delete process.env.KERYX_REVIEW_SESSION_ID;
  else process.env.KERYX_REVIEW_SESSION_ID = ORIGINAL_SESSION;
  process.exitCode = 0;
  if (ROOT) await rm(ROOT, { recursive: true, force: true });
  ROOT = "";
});

async function draftPackage(id: string): Promise<string> {
  const dir = path.join(ROOT, ".metaproject", "reviews", id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ reviewId: id, status: "draft" }));
  return dir;
}

test("at a terminal, release lets go of every session bound to the package and stamps each one", async () => {
  const dir = await draftPackage("pkg-terminal");
  await writeActiveReview(ROOT, { id: "pkg-terminal", dir, sessionId: SESSION_A });
  await writeActiveReview(ROOT, { id: "pkg-other", dir: await draftPackage("pkg-other"), sessionId: SESSION_B });

  await reviewCommand(["release", "pkg-terminal"]);

  expect(process.exitCode).toBe(0);
  expect(await resolveActiveReview(ROOT, SESSION_A)).toBeUndefined();
  expect((await sessionReleasedReviewIds(ROOT, SESSION_A)).has("pkg-terminal")).toBe(true);
  // Another session's binding to another package is untouched.
  expect((await resolveActiveReview(ROOT, SESSION_B))?.id).toBe("pkg-other");
  expect((await sessionReleasedReviewIds(ROOT, SESSION_B)).size).toBe(0);
  expect(printed.join("\n")).toContain(`sessions: ${SESSION_A}`);
});

test("--session releases that session only, from any shell", async () => {
  const dir = await draftPackage("pkg-flag");
  await writeActiveReview(ROOT, { id: "pkg-flag", dir, sessionId: SESSION_A });
  await reviewCommand(["release", "--session", SESSION_B, "pkg-flag"]);
  expect((await sessionReleasedReviewIds(ROOT, SESSION_B)).has("pkg-flag")).toBe(true);
  expect((await sessionReleasedReviewIds(ROOT, SESSION_A)).size).toBe(0);
});

test("--session refuses a value that is not a session id", async () => {
  await draftPackage("pkg-bad-flag");
  await reviewCommand(["release", "pkg-bad-flag", "--session", "../x"]);
  expect(process.exitCode).toBe(1);
});

test("a Desktop round with no package is released by the Desktop review id, for the sessions of that round", async () => {
  const opened = await openReviewRound(ROOT, {
    pr: { repo: "o/r", number: 9409, url: "https://github.com/o/r/pull/9409" },
    viewer: "me",
    baseSha: "a".repeat(40),
    headSha: "b".repeat(40),
    sessionId: SESSION_A,
    source: "desktop",
  });
  const stateId = opened.review.id;
  expect(opened.round.package).toBeNull();

  await reviewCommand(["release", stateId]);

  expect(process.exitCode).toBe(0);
  expect((await sessionReleasedReviewIds(ROOT, SESSION_A)).has(stateId)).toBe(true);
  const out = printed.join("\n");
  expect(out).toContain(`desktop review: ${stateId} (round 1)`);
  expect(out).toContain("the round has no package");
});

test("a Desktop review whose round has a package releases that package under both ids", async () => {
  const dir = await draftPackage("pkg-desktop");
  const opened = await openReviewRound(ROOT, {
    pr: { repo: "o/r", number: 9766, url: "https://github.com/o/r/pull/9766" },
    viewer: "me",
    baseSha: "c".repeat(40),
    headSha: "d".repeat(40),
    sessionId: SESSION_A,
    source: "desktop",
  });
  const file = reviewStatePath(ROOT, opened.review.id);
  const record = JSON.parse(await readFile(file, "utf8")) as { rounds: Array<{ package: string | null }> };
  record.rounds[record.rounds.length - 1]!.package = path.relative(ROOT, dir);
  await writeFile(file, JSON.stringify(record));
  await writeActiveReview(ROOT, { id: "pkg-desktop", dir, sessionId: SESSION_A });

  await reviewCommand(["release", opened.review.id]);

  const released = await sessionReleasedReviewIds(ROOT, SESSION_A);
  expect(released.has("pkg-desktop")).toBe(true);
  expect(released.has(opened.review.id)).toBe(true);
  expect(await resolveActiveReview(ROOT, SESSION_A)).toBeUndefined();
});
