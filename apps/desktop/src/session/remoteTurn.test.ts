import { describe, expect, test } from "bun:test";
import { sourceMark } from "./remoteTurn";

describe("the mark of a message another side sent", () => {
  test("each known source has its own wording", () => {
    expect(sourceMark("telegram")).toBe("Via Telegram");
    expect(sourceMark("hub")).toBe("Via Team Hub");
    // Flow 542 (review r1 F-024): a text the operator's assistant chat sent to this session.
    expect(sourceMark("assistant")).toBe("From the assistant");
  });

  test("no source and a source this window does not know get no mark, never the Team Hub's", () => {
    expect(sourceMark(undefined)).toBeNull();
    expect(sourceMark("slack")).toBeNull();
    expect(sourceMark("")).toBeNull();
    expect(sourceMark("toString")).toBeNull(); // an inherited property is not a source
  });
});
