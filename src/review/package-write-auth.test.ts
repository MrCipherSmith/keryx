// A session that opened a Desktop review may keep writing its package after the active-review binding is gone: the
// review's current round in review.json names the package and lists the session.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { authorizePackageWrite } from "./package-write-auth";
import { openReviewRound, updateReviewRound } from "./review-state";
import { REVIEW_STATE_FILE, reviewStateRelativeDir } from "./review-state-id";
import { ENV_REVIEW_SESSION_ID } from "./orchestrator-log";

const SESSION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "pkg-write-auth-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const sha = (c: string): string => c.repeat(40);
const envOf = (id: string): NodeJS.ProcessEnv => ({ [ENV_REVIEW_SESSION_ID]: id });
const reviewFile = (id: string): string => path.join(root, reviewStateRelativeDir(id), REVIEW_STATE_FILE);

async function writePackage(name: string): Promise<string> {
  const dir = path.join(root, ".metaproject", "reviews", name);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ reviewId: name, mode: "review-flow", status: "draft" }));
  return dir;
}

async function openRound(session: string, headChar = "b"): Promise<string> {
  const pr = { repo: "acme/app", number: 9409, url: "https://github.com/acme/app/pull/9409" };
  const { review } = await openReviewRound(root, { pr, viewer: "alice", baseSha: sha("a"), headSha: sha(headChar), sessionId: session });
  return review.id;
}

/** A review opened by SESSION whose round names `pkg`. */
async function reviewNaming(pkg: string): Promise<string> {
  const id = await openRound(SESSION);
  await updateReviewRound(root, id, { package: path.relative(root, pkg), state: "dispatching" });
  return id;
}

test("the session listed in the current round of an open review writes its package without a binding", async () => {
  const pkg = await writePackage("2026-r05");
  await reviewNaming(pkg);
  expect(await authorizePackageWrite(pkg, envOf(SESSION))).toEqual({ allowed: true });
  expect(await authorizePackageWrite(pkg, envOf(SESSION), { cwd: root })).toEqual({ allowed: true });
});

test("another session is refused", async () => {
  const pkg = await writePackage("2026-r05");
  await reviewNaming(pkg);
  expect((await authorizePackageWrite(pkg, envOf(OTHER))).allowed).toBe(false);
});

test("a closed review grants nothing", async () => {
  const pkg = await writePackage("2026-r05");
  const id = await reviewNaming(pkg);
  const record = JSON.parse(await readFile(reviewFile(id), "utf8")) as { state: string };
  record.state = "closed";
  await writeFile(reviewFile(id), JSON.stringify(record));
  expect((await authorizePackageWrite(pkg, envOf(SESSION))).allowed).toBe(false);
});

test("a closed package is not reopened for writing by the round that names it", async () => {
  const pkg = await writePackage("2026-r05");
  await reviewNaming(pkg);
  await writeFile(path.join(pkg, "manifest.json"), JSON.stringify({ reviewId: "2026-r05", mode: "review-flow", status: "closed" }));
  const decision = await authorizePackageWrite(pkg, envOf(SESSION));
  expect(decision.allowed).toBe(false);
  if (!decision.allowed) expect(decision.reason).toContain("the package is closed");
});

test("a package named only by an earlier round is refused, and the refusal names the current round's package", async () => {
  const first = await writePackage("2026-r05");
  const second = await writePackage("2026-r06");
  const id = await reviewNaming(first);
  await openRound(SESSION, "c");
  await updateReviewRound(root, id, { package: path.relative(root, second), state: "dispatching" });
  expect(await authorizePackageWrite(second, envOf(SESSION))).toEqual({ allowed: true });
  const decision = await authorizePackageWrite(first, envOf(SESSION));
  expect(decision.allowed).toBe(false);
  if (!decision.allowed) expect(decision.reason).toContain(second);
});

test("a current round naming another package does not grant this one, and the refusal says which it names", async () => {
  const mine = await writePackage("2026-r05");
  const other = await writePackage("2026-r06");
  await reviewNaming(other);
  const decision = await authorizePackageWrite(mine, envOf(SESSION));
  expect(decision.allowed).toBe(false);
  if (!decision.allowed) expect(decision.reason).toContain(other);
});

test("a review.json that cannot be read grants nothing and never throws", async () => {
  const pkg = await writePackage("2026-r05");
  const id = await reviewNaming(pkg);
  await writeFile(reviewFile(id), "{ not json");
  expect((await authorizePackageWrite(pkg, envOf(SESSION))).allowed).toBe(false);
});
