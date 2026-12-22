import { expect, test } from "bun:test";
import { reviewerStatus } from "./reviewer-status";

test("a finished alias reads as DONE, and spelling does not matter", () => {
  for (const value of ["DONE", "done", " Complete ", "COMPLETED", "finished"]) expect(reviewerStatus(value)).toBe("DONE");
  expect(reviewerStatus("done with concerns")).toBe("DONE_WITH_CONCERNS");
  expect(reviewerStatus("needs-context")).toBe("NEEDS_CONTEXT");
});

test("an unfinished or unknown status is never read as finished", () => {
  expect(reviewerStatus("INCOMPLETE")).toBe("INCOMPLETE");
  expect(reviewerStatus("BLOCKED")).toBe("BLOCKED");
  expect(reviewerStatus("partially complete")).toBe("PARTIALLY_COMPLETE");
  expect(reviewerStatus(undefined)).toBe("");
});
