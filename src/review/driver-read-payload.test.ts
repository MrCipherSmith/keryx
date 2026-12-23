// A reviewer-input payload saved under drivers/ is not a dispatch (2026-12-22: `review next` counted `*-input.json`
// payloads as drivers, so one reviewer looked dispatched twice). A hand-written driver keeps counting.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isReviewerInputPayload, readDrivers } from "./driver-read";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test("a payload is recognised by its name or by the input schema's fields without a reply path", () => {
  expect(isReviewerInputPayload("review-logic-w1-input.json", { reviewer: "review-logic" })).toBe(true);
  expect(isReviewerInputPayload("review-logic.json", { reviewer: "review-logic", review_context: {}, scope_mode: "diff" })).toBe(true);
  expect(isReviewerInputPayload("review-logic-w1.json", { reviewer: "review-logic", slices: [], result: "raw/review-logic-w1.txt" })).toBe(false);
  expect(isReviewerInputPayload("review-pr-contract.json", { reviewer: "review-pr-contract", result: "raw/review-pr-contract.txt" })).toBe(false);
});

test("readDrivers counts the driver once and ignores the payload beside it", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "keryx-drivers-"));
  dirs.push(root);
  const drivers = path.join(root, "drivers");
  mkdirSync(drivers, { recursive: true });
  writeFileSync(path.join(drivers, "review-logic-w1.json"), JSON.stringify({ reviewer: "review-logic", slices: ["slice-01"], result: "raw/review-logic-w1.txt" }));
  writeFileSync(path.join(drivers, "review-logic-w1-input.json"), JSON.stringify({ reviewer: "review-logic", review_context: {}, scope_mode: "diff" }));
  const records = await readDrivers(root, root);
  expect(records.payloadDispatchCounts["review-logic"]).toBe(1);
});
