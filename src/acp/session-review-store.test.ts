import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { hostedReviewForTurn, readHostedSessionReview, writeHostedSessionReview } from "./session-review-store";

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "keryx-session-review-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const options = { mode: "auto" as const, adaptive: true,
  modelPools: { strong: [], middle: [{ provider: "anthropic", model: "fixture-middle" }], light: [] } };

test("the host's word about a session's review is read back as it was written", () => {
  expect(readHostedSessionReview(dir)).toBeUndefined();
  expect(writeHostedSessionReview(dir, { options })).toBe(true);
  expect(readHostedSessionReview(dir)).toEqual({ options });
  // A later review started with no settings replaces the earlier one's pools.
  expect(writeHostedSessionReview(dir, {})).toBe(true);
  expect(readHostedSessionReview(dir)).toEqual({});
  expect(readdirSync(dir)).toEqual(["review-launch.json"]);
});

test("the review id is kept with the settings, and an unsafe one is dropped", () => {
  expect(writeHostedSessionReview(dir, { options, reviewId: "org-repo-12-user" })).toBe(true);
  expect(readHostedSessionReview(dir)).toEqual({ options, reviewId: "org-repo-12-user" });
  writeFileSync(path.join(dir, "review-launch.json"), JSON.stringify({ version: 1, reviewId: "../x" }));
  expect(readHostedSessionReview(dir)).toEqual({});
});

test("a Continue of the same review keeps its pools; another review, or a record with no review id, holds none", () => {
  const held = { options, reviewId: "org-repo-12-user" };
  // A launch with settings replaces whatever was held.
  const other = { ...options, maxParallel: 3 };
  expect(hostedReviewForTurn("org-repo-12-user", other, held)).toEqual({ options: other, reviewId: "org-repo-12-user" });
  // A Continue (no settings) of the same review keeps them: the continued round dispatches on the operator's pools.
  expect(hostedReviewForTurn("org-repo-12-user", undefined, held)).toEqual(held);
  // Another review never inherits them.
  expect(hostedReviewForTurn("org-repo-13-user", undefined, held)).toEqual({ reviewId: "org-repo-13-user" });
  // A record written before review ids were kept names no review: it is not carried over.
  expect(hostedReviewForTurn("org-repo-12-user", undefined, { options })).toEqual({ reviewId: "org-repo-12-user" });
  expect(hostedReviewForTurn("org-repo-12-user", undefined, undefined)).toEqual({ reviewId: "org-repo-12-user" });
});

test("a record that does not parse is no record, and a missing directory is not an error", () => {
  writeFileSync(path.join(dir, "review-launch.json"), JSON.stringify({ version: 1, options: { ...options, modelPools: { strong: "anthropic" } } }));
  expect(readHostedSessionReview(dir)).toBeUndefined();
  writeFileSync(path.join(dir, "review-launch.json"), JSON.stringify({ version: 2 }));
  expect(readHostedSessionReview(dir)).toBeUndefined();
  writeFileSync(path.join(dir, "review-launch.json"), "not json");
  expect(readHostedSessionReview(dir)).toBeUndefined();
  expect(writeHostedSessionReview(path.join(dir, "absent"), { options })).toBe(false);
  expect(readHostedSessionReview(path.join(dir, "absent"))).toBeUndefined();
});
