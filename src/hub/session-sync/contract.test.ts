import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  canonicalLine,
  contextDigest,
  EMPTY_ARCHIVE_DIGEST,
  EMPTY_CONTEXT_DIGEST,
  extendPrefixDigest,
  lineDigest,
  SESSION_SYNC_ERROR_CODES,
  syncedSessionArchivePath,
  syncedSessionAppendPath,
  syncedSessionPath,
  syncedSessionsListPath,
} from "./contract";

// Vectors were computed once with a standalone script (node:crypto SHA-256 over
// the literal canonical texts), not with the module under test.
const USER_LINE = { role: "user", content: "hello" };
const ASSISTANT_LINE = { content: [{ type: "text", text: "hi" }], role: "assistant" };

describe("contract module imports", () => {
  it("imports nothing but node:crypto", () => {
    const source = readFileSync(new URL("./contract.ts", import.meta.url), "utf8");
    const specifiers = [...source.matchAll(/(?:^|\n)\s*(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["']/g)].map(
      (match) => match[1],
    );
    const bare = [...source.matchAll(/(?:^|\n)\s*import\s+["']([^"']+)["']/g)].map((match) => match[1]);
    const dynamic = [...source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']/g)].map((match) => match[1]);
    const all = [...specifiers, ...bare, ...dynamic];
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((specifier) => specifier === "node:crypto")).toBe(true);
  });
});

describe("digest vectors", () => {
  it("pins the empty digests", () => {
    expect(EMPTY_ARCHIVE_DIGEST).toBe("e20a7998f893c43b430019dcc66e3f7bcf9a9edb75c1d8778fe8b67b90f3a80c");
    expect(EMPTY_CONTEXT_DIGEST).toBe("79d27ebd5c98e03f50a99dfe5a3975114885980ed919175085a27ad1ce6dec79");
  });

  it("pins canonical text and line digests", () => {
    expect(canonicalLine(USER_LINE)).toBe('{"content":"hello","role":"user"}');
    expect(canonicalLine(ASSISTANT_LINE)).toBe('{"content":[{"text":"hi","type":"text"}],"role":"assistant"}');
    expect(lineDigest(USER_LINE)).toBe("f4f7e767b9a1966921d93f1818bb0238c1633ed715f29a789b4e3a624ab16512");
    expect(lineDigest(ASSISTANT_LINE)).toBe("b3ed6373ccad47e53c1273ab1509548f77d47df63710da894efb97bf6f642b9e");
  });

  it("pins the prefix digest fold", () => {
    const first = extendPrefixDigest(EMPTY_ARCHIVE_DIGEST, USER_LINE);
    expect(first).toBe("edda0c3511f409860cb1d4f2d58db25ac9bfe7b08dd9d044bb14b4e56217daaa");
    expect(extendPrefixDigest(first, ASSISTANT_LINE)).toBe(
      "0e6eaf07d3b2e77bdb1fcc4b7e586fdef4549e41283766c901299702053b388a",
    );
  });

  it("pins the context digest fold and its empty value", () => {
    expect(contextDigest([])).toBe(EMPTY_CONTEXT_DIGEST);
    expect(contextDigest([USER_LINE, ASSISTANT_LINE])).toBe(
      "cdd3f7946c9cf6adf00404dd293c4a4b3b2353195550e15cb61b2585725db689",
    );
  });
});

describe("line digest sensitivity", () => {
  it("ignores key order and the top-level ts key", () => {
    const reordered = { role: "assistant", content: [{ type: "text", text: "hi" }], ts: "2026-01-01T00:00:00.000Z" };
    expect(lineDigest(reordered)).toBe(lineDigest(ASSISTANT_LINE));
    expect(lineDigest({ ...ASSISTANT_LINE, ts: "other" })).toBe(lineDigest(ASSISTANT_LINE));
  });

  it("changes with a nested ts key", () => {
    const nested = { role: "assistant", content: [{ type: "text", text: "hi", ts: "2026-01-01" }] };
    expect(lineDigest(nested)).toBe("36f4e0d61f873364330b4bbb5acc1a956130d3f525733144f1ecd5aaf9a5e3eb");
    expect(lineDigest(nested)).not.toBe(lineDigest(ASSISTANT_LINE));
  });

  it("changes with any other value", () => {
    const changed = { content: [{ type: "text", text: "hi" }], role: "user" };
    expect(lineDigest(changed)).toBe("da3ac0b4d79dbe28c3c6684e1e4d037992df0e519e410c56436a23ecadf5c3c1");
    expect(lineDigest(changed)).not.toBe(lineDigest(ASSISTANT_LINE));
  });

  it("changes with array order", () => {
    const ab = { items: ["a", "b"] };
    const ba = { items: ["b", "a"] };
    expect(lineDigest(ab)).not.toBe(lineDigest(ba));
    expect(lineDigest({ ...ab })).toBe(lineDigest(ab));
  });

  it("keeps an own __proto__ key of a parsed line, sorted like any other", () => {
    const parsed = JSON.parse('{"b":2,"__proto__":{"a":1}}') as Record<string, unknown>;
    expect(canonicalLine(parsed)).toBe('{"__proto__":{"a":1},"b":2}');
    expect(lineDigest(parsed)).toBe("8d6c652f4aa72c9b091d3bbace50453a7acf63914c029720b36c6feb1db06324");
    expect(lineDigest(parsed)).not.toBe(lineDigest({ b: 2 }));
    expect(lineDigest(JSON.parse('{"__proto__":{"a":2},"b":2}') as Record<string, unknown>)).not.toBe(lineDigest(parsed));
  });

  it("depends on line order in the fold", () => {
    expect(contextDigest([USER_LINE, ASSISTANT_LINE])).not.toBe(contextDigest([ASSISTANT_LINE, USER_LINE]));
  });
});

describe("route builders and error codes", () => {
  it("url-encodes the project and session ids", () => {
    expect(syncedSessionPath("p/1", "s 2")).toBe("/hub/v1/projects/p%2F1/synced-sessions/s%202");
    expect(syncedSessionAppendPath("p", "s")).toBe("/hub/v1/projects/p/synced-sessions/s/append");
    expect(syncedSessionArchivePath("p", "s", { fromSeq: 5, limit: 100 })).toBe(
      "/hub/v1/projects/p/synced-sessions/s/archive?fromSeq=5&limit=100",
    );
    expect(syncedSessionArchivePath("p", "s")).toBe("/hub/v1/projects/p/synced-sessions/s/archive");
    expect(syncedSessionsListPath("p")).toBe("/hub/v1/projects/p/synced-sessions");
    expect(syncedSessionsListPath("p", { limit: 50, cursor: "a+b/c=" })).toBe("/hub/v1/projects/p/synced-sessions?limit=50&cursor=a%2Bb%2Fc%3D");
  });

  it("lists each error code once", () => {
    expect(new Set(SESSION_SYNC_ERROR_CODES).size).toBe(SESSION_SYNC_ERROR_CODES.length);
  });

  it("holds every code the session-sync route modules answer", () => {
    const directory = new URL(".", import.meta.url).pathname;
    const sources = readdirSync(directory).filter((name) => name.endsWith(".ts") && !name.includes(".test"));
    expect(sources).toContain("http.ts");
    const answered = new Set<string>();
    for (const name of sources) {
      for (const match of readFileSync(join(directory, name), "utf8").matchAll(/\b(?:fail|refuse)\(\s*\d{3},\s*"([a-z-]+)"/g)) answered.add(match[1]!);
    }
    expect(answered.size).toBeGreaterThan(10);
    const listed = new Set<string>(SESSION_SYNC_ERROR_CODES);
    expect([...answered].filter((code) => !listed.has(code))).toEqual([]);
  });
});
