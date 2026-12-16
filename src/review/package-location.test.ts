import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { reviewIdProblem, strayMetaprojectDirs, strayMetaprojectWarning } from "./package-location";

let made: string | undefined;
afterEach(() => {
  if (made !== undefined) rmSync(made, { recursive: true, force: true });
  made = undefined;
});

describe("strayMetaprojectDirs", () => {
  test("names a .metaproject inside the reviews root and inside a flow's reviews root, nothing else", async () => {
    made = mkdtempSync(path.join(tmpdir(), "keryx-stray-"));
    mkdirSync(path.join(made, ".metaproject", "reviews", "pkg-1"), { recursive: true });
    mkdirSync(path.join(made, ".metaproject", "flows", "001-x", "reviews", "pkg-2"), { recursive: true });
    expect(await strayMetaprojectDirs(made)).toEqual([]);
    mkdirSync(path.join(made, ".metaproject", "reviews", ".metaproject", "reviews"), { recursive: true });
    mkdirSync(path.join(made, ".metaproject", "flows", "001-x", "reviews", ".metaproject"), { recursive: true });
    const stray = await strayMetaprojectDirs(made);
    expect(stray).toEqual([
      path.join(made, ".metaproject", "reviews", ".metaproject"),
      path.join(made, ".metaproject", "flows", "001-x", "reviews", ".metaproject"),
    ]);
    expect(strayMetaprojectWarning(stray[0]!, made)).toContain(`mv "${stray[0]}"`);
  });

  test("a checkout with no reviews root has none", async () => {
    made = mkdtempSync(path.join(tmpdir(), "keryx-stray-"));
    expect(await strayMetaprojectDirs(made)).toEqual([]);
  });
});

describe("reviewIdProblem: a review id is one path segment", () => {
  test("the ids keryx allocates pass", () => {
    expect(reviewIdProblem("2026-12-16-review-flow-presight-ai-vantage-frontend-pr-9766")).toBeUndefined();
    expect(reviewIdProblem("2026-12-15-review-flow-presight-ai-vantage-frontend-pr-9735-r02")).toBeUndefined();
    expect(reviewIdProblem("pkg-b_write.v2")).toBeUndefined();
  });

  test("a package path is refused, and the hint names its directory", () => {
    const problem = reviewIdProblem(".metaproject/reviews/2026-12-14-review-flow-presight-ai-vantage-frontend-pr-9696");
    expect(problem).toContain("not a path");
    expect(problem).toContain("--review-id 2026-12-14-review-flow-presight-ai-vantage-frontend-pr-9696");
    expect(reviewIdProblem("/abs/.metaproject/reviews/pkg/")).toContain("--review-id pkg");
    expect(reviewIdProblem("a\\b")).toContain("not a path");
  });

  test("empty, dot-led, padded and control-character ids are refused", () => {
    expect(reviewIdProblem("")).toContain("empty");
    expect(reviewIdProblem("..")).toContain('does not start with "."');
    expect(reviewIdProblem(".metaproject")).toContain('does not start with "."');
    expect(reviewIdProblem(" pkg")).toContain("surrounding spaces");
    expect(reviewIdProblem("pkg\nx")).toContain("control characters");
  });
});
