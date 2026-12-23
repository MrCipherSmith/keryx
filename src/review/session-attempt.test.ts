// Flow 566 (R6, AC7): a session attempt records the launch settings of the run that made it, so a later pass or round of
// that review keeps them instead of the defaults.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SESSION_REVIEW_OPTIONS_ENV, type DeskReviewOptions } from "./desk-run-options";
import { DeskRunStore } from "./desk-run-store";
import type { DeskRunKey } from "./desk-run-types";
import { publishReview } from "./publish";
import { laterPassOfAttempt, registerSessionPackage, sessionRunOptions } from "./session-attempt";

const key: DeskRunKey = { repo: "org/repo", repositoryId: "R_1", viewer: "me", number: 7 };
const SESSION = "7e3d06ec-76b0-4a08-8110-188a51944032";
const options: DeskReviewOptions = {
  mode: "auto", adaptive: true, autoPublish: true,
  modelPools: { strong: [{ provider: "anthropic", model: "opus" }], middle: [], light: [{ provider: "openai", model: "mini" }] },
};
let root: string;
let store: DeskRunStore;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "keryx-session-attempt-"));
  store = new DeskRunStore(path.join(root, "store"));
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

function sessionPackage(name: string, head = "b".repeat(40), report?: string): string {
  const dir = path.join(root, "project", ".metaproject", "reviews", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({
    reviewId: name, createdAt: "2026-12-22T09:00:00.000Z", artifacts: {},
    target: { kind: "pr", ref: "https://github.com/org/repo/pull/7", base: "a".repeat(40), head },
  }));
  if (report !== undefined) writeFileSync(path.join(dir, "report.md"), report);
  return dir;
}

test("a session attempt records the run's options, and a later registration without them keeps them", async () => {
  const pkg = sessionPackage("rv-session");
  const first = await registerSessionPackage({ cwd: path.join(root, "project"), packageDir: pkg, sessionId: SESSION, store, options, resolveKey: async () => key });
  if (!("record" in first)) throw new Error(first.skipped);
  expect(store.byId(first.record.attemptId)?.run).toMatchObject({ source: "session", sessionId: SESSION, options });
  const again = await registerSessionPackage({ cwd: path.join(root, "project"), packageDir: pkg, sessionId: SESSION, store, resolveKey: async () => key });
  if (!("record" in again)) throw new Error(again.skipped);
  expect(store.byId(again.record.attemptId)?.run.options).toEqual(options);
  // desk-run status reads the history: the options are there beside the attempt's round and pass.
  expect(store.history(key).runs[0]).toMatchObject({ options, round: 1, pass: 1 });
});

test("a session's host-bound launch settings are read from its environment; unreadable or absent ones are none", () => {
  expect(sessionRunOptions({ [SESSION_REVIEW_OPTIONS_ENV]: JSON.stringify(options) })).toEqual(options);
  expect(sessionRunOptions({ [SESSION_REVIEW_OPTIONS_ENV]: "{not json" })).toBeUndefined();
  expect(sessionRunOptions({})).toBeUndefined();
});

/** Registers a session package on `head`; with a report its attempt has a result, without one it is still running. */
async function register(name: string, head: string, report?: string): Promise<{ dir: string; id: string }> {
  const dir = sessionPackage(name, head, report);
  const result = await registerSessionPackage({ cwd: path.join(root, "project"), packageDir: dir, store, resolveKey: async () => key,
    ...(report === undefined && { sessionId: SESSION }) });
  if (!("record" in result)) throw new Error(result.skipped);
  return { dir, id: result.record.attemptId };
}

test("an attempt with a later pass of its round is not published; the last pass is", async () => {
  const first = await register("rv-pass-1", "b".repeat(40), "# Review\n\nFirst pass.\n");
  const storeRoot = path.join(root, "store");
  expect(laterPassOfAttempt(first.id, storeRoot)).toBeUndefined();
  const second = await register("rv-pass-2", "c".repeat(40));
  expect(store.byId(second.id)?.run).toMatchObject({ round: 1, pass: 2 });
  expect(laterPassOfAttempt(first.id, storeRoot)).toEqual({ pass: 2, status: "running" });
  await register("rv-pass-2", "c".repeat(40), "# Review\n\nSecond pass.\n");
  expect(laterPassOfAttempt(first.id, storeRoot)).toEqual({ pass: 2, status: "ready" });
  expect(laterPassOfAttempt(second.id, storeRoot)).toBeUndefined();

  const posts: string[] = [];
  const publish = (attempt: { dir: string; id: string }) => publishReview(attempt.dir, {
    partial: true, publication: { directory: store.directory(attempt.id), id: attempt.id },
    post: async (_ref, _event, body) => (posts.push(body), { ok: true, detail: "posted" }),
    confirm: async () => true, readiness: { prLookup: async () => null },
  });
  // No seam: the store holding the publishing attempt is what refuses the earlier pass.
  await expect(publish(first)).rejects.toThrow("Pass 2 of this round is newer. Publish from that pass.");
  expect(posts).toEqual([]);
  await publish(second);
  expect(posts).toHaveLength(1);
});

test("a later pass that ended without a result still keeps the earlier pass unpublished", async () => {
  const first = await register("rv-pass-1", "b".repeat(40), "# Review\n\nFirst pass.\n");
  const later = store.request(path.join(root, "project"), key, { baseSha: "a".repeat(40), headSha: "c".repeat(40) })!;
  store.end(store.byId(later)!, { state: "failed", phase: "Failed", reason: "Worker failed.", result: null });
  expect(laterPassOfAttempt(first.id, path.join(root, "store"))).toEqual({ pass: 2, status: "no-result" });
});
