import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readHostedSessionReview, writeHostedSessionReview } from "./session-review-store";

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
