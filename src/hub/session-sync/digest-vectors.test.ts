import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import {
  EMPTY_ARCHIVE_DIGEST,
  EMPTY_CONTEXT_DIGEST,
  canonicalLine,
  contextDigest,
  extendPrefixDigest,
  lineDigest,
  type SessionLine,
} from "./contract";

// The fixture is shared with the client's own test (`src/session/sync/digest-vectors.test.ts`):
// both sides must compute the same digests for the same lines. Nothing here
// imports the client.

type VectorCase = {
  name: string;
  lines: SessionLine[];
  expected: {
    lines: { canonical: string; lineDigest: string; archivePrefixDigest: string }[];
    archiveDigest: string;
    contextDigest: string;
  };
};

const MIN_CASES = 10;

const fixture = JSON.parse(readFileSync(new URL("./digest-vectors.fixture.json", import.meta.url), "utf8")) as {
  cases: VectorCase[];
};

describe("digest vectors shared with the client", () => {
  test("the fixture holds at least the stated number of cases", () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(MIN_CASES);
  });

  for (const vector of fixture.cases) {
    test(vector.name, () => {
      expect(vector.expected.lines).toHaveLength(vector.lines.length);
      let prefix = EMPTY_ARCHIVE_DIGEST;
      vector.lines.forEach((line, index) => {
        const expected = vector.expected.lines[index]!;
        expect(canonicalLine(line)).toBe(expected.canonical);
        expect(lineDigest(line)).toBe(expected.lineDigest);
        prefix = extendPrefixDigest(prefix, line);
        expect(prefix).toBe(expected.archivePrefixDigest);
      });
      expect(prefix).toBe(vector.expected.archiveDigest);
      expect(contextDigest(vector.lines)).toBe(vector.expected.contextDigest);
    });
  }

  test("the seeds are the documented literals", () => {
    expect(EMPTY_ARCHIVE_DIGEST).toBe("e20a7998f893c43b430019dcc66e3f7bcf9a9edb75c1d8778fe8b67b90f3a80c");
    expect(EMPTY_CONTEXT_DIGEST).toBe("79d27ebd5c98e03f50a99dfe5a3975114885980ed919175085a27ad1ce6dec79");
  });
});
