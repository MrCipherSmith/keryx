// Flow 566 (R6, AC7): a session attempt records the launch settings of the run that made it, so a later pass or round of
// that review keeps them instead of the defaults.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SESSION_REVIEW_OPTIONS_ENV, type DeskReviewOptions } from "./desk-run-options";
import { DeskRunStore } from "./desk-run-store";
import type { DeskRunKey } from "./desk-run-types";
import { registerSessionPackage, sessionRunOptions } from "./session-attempt";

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

function sessionPackage(name: string): string {
  const dir = path.join(root, "project", ".metaproject", "reviews", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({
    reviewId: name, createdAt: "2026-12-22T09:00:00.000Z", artifacts: {},
    target: { kind: "pr", ref: "https://github.com/org/repo/pull/7", base: "a".repeat(40), head: "b".repeat(40) },
  }));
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
