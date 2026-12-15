import { expect, spyOn, test } from "bun:test";
import { checkReviewDeadline } from "./reviewDeadline";

test("send-time deadline permits an absent or future deadline and rejects the boundary", () => {
  const now = spyOn(Date, "now").mockReturnValue(1_000);
  try {
    expect(() => checkReviewDeadline(undefined)).not.toThrow();
    expect(() => checkReviewDeadline(1_001)).not.toThrow();
    expect(() => checkReviewDeadline(1_000)).toThrow("The review time limit has expired.");
    expect(() => checkReviewDeadline(999)).toThrow("The review time limit has expired.");
  } finally {
    now.mockRestore();
  }
});
