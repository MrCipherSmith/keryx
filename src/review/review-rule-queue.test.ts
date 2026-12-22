// Flow 566 (R1, R4): a scheduled review a rule starts on a new head is placed by the attempt store like any other
// attempt, so on an unpublished round it is the next pass of that round (catch-up semantics), never a new round; only
// after the round is published or skipped does a new head open the next round.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PUBLICATION_SKIPPED } from "./desk-publication-types";
import { DeskRunStore } from "./desk-run-store";
import type { DeskFinish, DeskSchedule } from "./desk-run-types";

const key = { repo: "org/repo", repositoryId: "gid", viewer: "user", number: 12 };
const head = (c: string) => ({ baseSha: "a".repeat(40), headSha: c.repeat(40) });
const schedule = (attemptKey: string): DeskSchedule => ({
  project: "/project", ruleId: "rule1", ruleName: "Team review", attemptKey, event: "push", recipient: null,
  requireGreen: false, author: "", assignee: "", budgetMinutes: 3, budgetTokens: 900,
});
const finish = (reviewed: ReturnType<typeof head>): DeskFinish => ({
  state: "completed", phase: "Complete", reason: "Package complete",
  result: { reviewed, coverage: "complete", verdict: "COMMENT", report: "ok", findings: { blocker: 0, major: 0, minor: 0, info: 0 } },
});

let directory: string;
let store: DeskRunStore;
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), "keryx-rule-queue-"));
  store = new DeskRunStore(directory);
});
afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

const scheduled = (revision: ReturnType<typeof head>, attemptKey: string) => {
  const id = store.atomic(() => store.request("/project", key, revision, schedule(attemptKey)))!;
  expect(id).toBeString();
  store.end(store.byId(id)!, finish(revision));
  return store.byId(id)!.run;
};

test("a rule-triggered run on a new head of an unpublished round is a pass of that round", () => {
  const first = scheduled(head("b"), "push-b");
  expect(first).toMatchObject({ source: "scheduled", round: 1, pass: 1 });
  expect(scheduled(head("c"), "push-c")).toMatchObject({ source: "scheduled", round: 1, pass: 2, reviewId: first.reviewId });
});

test("after the round is closed (skipped publication, D-C1), a rule-triggered run on a new head opens the next round", () => {
  const first = scheduled(head("b"), "push-b");
  mkdirSync(store.directory(first.id), { recursive: true });
  writeFileSync(path.join(store.directory(first.id), PUBLICATION_SKIPPED), "true");
  expect(scheduled(head("c"), "push-c")).toMatchObject({ round: 2, pass: 1, reviewId: first.reviewId });
});
