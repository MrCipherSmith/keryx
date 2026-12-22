import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  EMPTY_CONTEXT_DIGEST,
  EMPTY_PREFIX_DIGEST,
  canonicalLine,
  contextDigest,
  decideArchiveUpload,
  extendPrefixDigest,
  lineDigest,
  prefixDigest,
  prefixDigestAt,
} from "./canonical";

const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

function canonicalOf(contents: readonly string[]): string[] {
  return contents.map((content) => canonicalLine({ role: "user", content, ts: "2026-01-01T00:00:00.000Z", kind: "message" }));
}

describe("canonicalLine", () => {
  test("two writes of one message that differ only in ts are byte-identical", () => {
    const first = { role: "assistant", content: "hello", ts: "2026-01-01T00:00:00.000Z", kind: "message" };
    const second = { ...first, ts: "2026-06-30T12:34:56.789Z" };

    expect(canonicalLine(first)).toBe(canonicalLine(second));
    expect(canonicalLine(first)).toBe(canonicalLine({ role: "assistant", content: "hello", kind: "message" }));
  });

  test("key order is irrelevant at every depth", () => {
    const a = { role: "assistant", content: "x", toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] };
    const b = { toolCalls: [{ arguments: "{}", name: "read_file", id: "c1" }], content: "x", role: "assistant" };

    expect(canonicalLine(a)).toBe(canonicalLine(b));
    expect(canonicalLine(a)).toBe('{"content":"x","role":"assistant","toolCalls":[{"arguments":"{}","id":"c1","name":"read_file"}]}');
  });

  test("arrays keep their order, nested ones included", () => {
    const forward = canonicalLine({ role: "assistant", content: "", toolCalls: [{ id: "a" }, { id: "b" }], nested: [[1, 2], [3]] });
    const swapped = canonicalLine({ role: "assistant", content: "", toolCalls: [{ id: "b" }, { id: "a" }], nested: [[1, 2], [3]] });
    const innerSwapped = canonicalLine({ role: "assistant", content: "", toolCalls: [{ id: "a" }, { id: "b" }], nested: [[2, 1], [3]] });

    expect(forward).not.toBe(swapped);
    expect(forward).not.toBe(innerSwapped);
  });

  test("only the top-level ts is dropped; a nested ts and a content change still count", () => {
    const base = { role: "tool", content: "out", ts: "t1", meta: { ts: "inner-1" } };

    expect(canonicalLine(base)).not.toBe(canonicalLine({ ...base, meta: { ts: "inner-2" } }));
    expect(canonicalLine(base)).not.toBe(canonicalLine({ ...base, content: "out!" }));
    expect(canonicalLine(base)).toContain('"ts":"inner-1"');
  });

  test("properties whose value is undefined are left out and an own __proto__ key is kept", () => {
    expect(canonicalLine({ b: undefined, a: 1, c: { d: undefined } })).toBe('{"a":1,"c":{}}');
    expect(canonicalLine(JSON.parse('{"b":1,"__proto__":{"x":1}}') as Record<string, unknown>)).toBe('{"__proto__":{"x":1},"b":1}');
  });

  test("an empty line has a canonical form and does not mutate its input", () => {
    const line = { ts: "t", b: 1, a: 2 };

    expect(canonicalLine({})).toBe("{}");
    expect(canonicalLine(line)).toBe('{"a":2,"b":1}');
    expect(Object.keys(line)).toEqual(["ts", "b", "a"]);
  });
});

describe("prefix digest", () => {
  test("is the documented chain of sha256 values", () => {
    const [one = "", two = ""] = canonicalOf(["one", "two"]);

    expect(lineDigest(one)).toBe(sha(one));
    expect(EMPTY_PREFIX_DIGEST).toBe(sha("keryx-synced-session-archive-v1"));
    expect(extendPrefixDigest(EMPTY_PREFIX_DIGEST, one)).toBe(sha(`${EMPTY_PREFIX_DIGEST}\n${sha(one)}`));
    expect(prefixDigest([one, two])).toBe(extendPrefixDigest(extendPrefixDigest(EMPTY_PREFIX_DIGEST, one), two));
    expect(prefixDigest([])).toBe(EMPTY_PREFIX_DIGEST);
  });

  test("the context digest has its own seed and the same fold", () => {
    const [one = "", two = ""] = canonicalOf(["one", "two"]);

    expect(EMPTY_CONTEXT_DIGEST).toBe(sha("keryx-synced-session-context-v1"));
    expect(EMPTY_CONTEXT_DIGEST).not.toBe(EMPTY_PREFIX_DIGEST);
    expect(contextDigest([])).toBe(EMPTY_CONTEXT_DIGEST);
    expect(contextDigest([one, two])).toBe(extendPrefixDigest(extendPrefixDigest(EMPTY_CONTEXT_DIGEST, one), two));
  });

  test("chaining is order-sensitive", () => {
    const [one = "", two = ""] = canonicalOf(["one", "two"]);

    expect(prefixDigest([one, two])).not.toBe(prefixDigest([two, one]));
  });

  test("prefixDigestAt covers exactly the first count lines", () => {
    const lines = canonicalOf(["one", "two", "three"]);

    expect(prefixDigestAt(lines, 0)).toBe(EMPTY_PREFIX_DIGEST);
    expect(prefixDigestAt(lines, 2)).toBe(prefixDigest(lines.slice(0, 2)));
    expect(prefixDigestAt(lines, 3)).toBe(prefixDigest(lines));
  });

  test("a count outside the lines is refused, not answered", () => {
    const lines = canonicalOf(["one"]);

    expect(() => prefixDigestAt(lines, 2)).toThrow(RangeError);
    expect(() => prefixDigestAt(lines, -1)).toThrow(RangeError);
    expect(() => prefixDigestAt(lines, 0.5)).toThrow(/0\.5 lines requested from 1 lines/);
  });
});

describe("decideArchiveUpload", () => {
  const acknowledged = canonicalOf(["one", "two", "three"]);
  const ack = { seq: acknowledged.length, prefixDigest: prefixDigest(acknowledged) };

  test("no acknowledgement is a first upload: append from 0", () => {
    expect(decideArchiveUpload(acknowledged, undefined)).toEqual({ mode: "append", fromSeq: 0 });
    expect(decideArchiveUpload([], undefined)).toEqual({ mode: "append", fromSeq: 0 });
  });

  test("unchanged earlier lines with a tail: append from the acknowledged seq", () => {
    const local = [...acknowledged, ...canonicalOf(["four", "five"])];

    expect(decideArchiveUpload(local, ack)).toEqual({ mode: "append", fromSeq: 3 });
  });

  test("the same lines rewritten with fresh timestamps still append", () => {
    const restamped = ["one", "two", "three", "four"].map((content) =>
      canonicalLine({ kind: "message", ts: "2027-02-02T02:02:02.000Z", content, role: "user" }),
    );

    expect(decideArchiveUpload(restamped, ack)).toEqual({ mode: "append", fromSeq: 3 });
  });

  test("nothing new: none", () => {
    expect(decideArchiveUpload(acknowledged, ack)).toEqual({ mode: "none" });
    expect(decideArchiveUpload([], { seq: 0, prefixDigest: EMPTY_PREFIX_DIGEST })).toEqual({ mode: "none" });
  });

  test("a removed tail (rewind) replaces", () => {
    expect(decideArchiveUpload(acknowledged.slice(0, 2), ack)).toEqual({ mode: "replace" });
  });

  test("a rewind followed by new lines of the same count replaces", () => {
    const local = [...acknowledged.slice(0, 2), ...canonicalOf(["other"])];

    expect(decideArchiveUpload(local, ack)).toEqual({ mode: "replace" });
  });

  test("a changed earlier line replaces, even with a tail after it", () => {
    const local = [...canonicalOf(["one", "TWO", "three"]), ...canonicalOf(["four"])];

    expect(decideArchiveUpload(local, ack)).toEqual({ mode: "replace" });
  });

  test("reordered lines replace", () => {
    const local = canonicalOf(["two", "one", "three"]);

    expect(decideArchiveUpload(local, ack)).toEqual({ mode: "replace" });
  });

  test("a shorter archive replaces, down to an empty one", () => {
    expect(decideArchiveUpload([], ack)).toEqual({ mode: "replace" });
  });

  test("an acknowledgement that cannot describe a prefix replaces", () => {
    const digest = prefixDigest(acknowledged);

    expect(decideArchiveUpload(acknowledged, { seq: -1, prefixDigest: digest })).toEqual({ mode: "replace" });
    expect(decideArchiveUpload(acknowledged, { seq: 1.5, prefixDigest: digest })).toEqual({ mode: "replace" });
    expect(decideArchiveUpload(acknowledged, { seq: Number.NaN, prefixDigest: digest })).toEqual({ mode: "replace" });
  });
});
