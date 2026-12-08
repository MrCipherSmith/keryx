import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { EMPTY_CONTEXT_DIGEST, EMPTY_PREFIX_DIGEST, canonicalLine, contextDigest, extendPrefixDigest, lineDigest } from "./canonical";

// The fixture is shared with the Hub's own test (`src/hub/session-sync/digest-vectors.test.ts`):
// both sides must compute the same digests for the same lines.

type VectorCase = {
  name: string;
  lines: Record<string, unknown>[];
  expected: {
    lines: { canonical: string; lineDigest: string; archivePrefixDigest: string }[];
    archiveDigest: string;
    contextDigest: string;
  };
};

const MIN_CASES = 10;

const fixture = JSON.parse(readFileSync(new URL("../../hub/session-sync/digest-vectors.fixture.json", import.meta.url), "utf8")) as {
  cases: VectorCase[];
};

describe("digest vectors shared with the Hub contract", () => {
  test("the fixture holds at least the stated number of cases", () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(MIN_CASES);
  });

  for (const vector of fixture.cases) {
    test(vector.name, () => {
      expect(vector.expected.lines).toHaveLength(vector.lines.length);
      let prefix = EMPTY_PREFIX_DIGEST;
      const canonicals: string[] = [];
      vector.lines.forEach((line, index) => {
        const expected = vector.expected.lines[index]!;
        const canonical = canonicalLine(line);
        canonicals.push(canonical);
        expect(canonical).toBe(expected.canonical);
        expect(lineDigest(canonical)).toBe(expected.lineDigest);
        prefix = extendPrefixDigest(prefix, canonical);
        expect(prefix).toBe(expected.archivePrefixDigest);
      });
      expect(prefix).toBe(vector.expected.archiveDigest);
      expect(contextDigest(canonicals)).toBe(vector.expected.contextDigest);
    });
  }

  test("the seeds are the documented literals", () => {
    expect(EMPTY_PREFIX_DIGEST).toBe("e20a7998f893c43b430019dcc66e3f7bcf9a9edb75c1d8778fe8b67b90f3a80c");
    expect(EMPTY_CONTEXT_DIGEST).toBe("79d27ebd5c98e03f50a99dfe5a3975114885980ed919175085a27ad1ce6dec79");
  });
});
