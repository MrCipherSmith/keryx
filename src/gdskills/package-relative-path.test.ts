/**
 * `packageRelativePath` regression coverage (flow 347 R2-1).
 *
 * The old implementation derived the package root from THIS MODULE's own
 * depth under it (`path.join(here, "..", "..")`), assuming `here` is always
 * `<pkg>/dist/gdskills`. The real build (`bun build ./src/cli.ts --outdir
 * ./dist`, see package.json `build`) emits one bundled `dist/cli.js`, so at
 * runtime `here` is `<pkg>/dist` — one level shallower — and the depth-based
 * root resolved ABOVE the package. An installed package then reported
 * `keryx/src/gdskills/bundled/skills/review/<name>` instead of
 * `src/gdskills/bundled/skills/review/<name>`.
 *
 * Approach: unit-test the root-derivation function directly against a path
 * shaped like the one `bundledSkillMarkdownPath` hands it, rather than running
 * a real `bun build` in this test. `packageRelativePath` takes the
 * already-resolved candidate path as its only input and no longer reads
 * `import.meta.url` (and `path.join` collapses `dist/..`, so both layouts hand
 * it the same string). A synthetic path exercises the exact same code a real
 * build would, without paying for an actual bundle step (`bun build` of the
 * full CLI takes several seconds). Chosen for speed and determinism; see
 * `catalog-single-source.test.ts` and `src/review/reviewers.test.ts` for tests
 * that exercise the real, unbundled source tree end to end.
 */
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { packageRelativePath } from "./catalog";

describe("packageRelativePath", () => {
  test("a candidate under src/gdskills/bundled is reported relative to the package, in either layout", () => {
    const pkgRoot = path.join("/", "opt", "keryx");
    const skillDir = path.join(pkgRoot, "src", "gdskills", "bundled", "skills", "review", "review-orchestrator");

    expect(packageRelativePath(skillDir)).toBe("src/gdskills/bundled/skills/review/review-orchestrator");
  });

  test("throws rather than silently mis-resolving a path outside the bundled tree", () => {
    expect(() => packageRelativePath(path.join("/", "opt", "keryx", "dist", "cli.js"))).toThrow();
  });
});
