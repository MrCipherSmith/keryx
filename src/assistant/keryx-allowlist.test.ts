import { describe, expect, test } from "bun:test";
import { checkKeryxQuery, KERYX_QUERY_USAGE } from "./keryx-allowlist";

const ok = (argv: string[]) => checkKeryxQuery(argv);
const refused = (argv: unknown): string => {
  const verdict = checkKeryxQuery(argv);
  if (verdict.ok) throw new Error(`expected a refusal for ${JSON.stringify(argv)}`);
  return verdict.reason;
};

describe("checkKeryxQuery: the reads it runs", () => {
  test("each listed read passes as written", () => {
    for (const argv of [
      ["--version"],
      ["commands", "--json"],
      ["commands", "--intent", "what tests to run"],
      ["flow", "list", "--json"],
      ["flow", "status"],
      ["flow", "status", "541"],
      ["flow", "next", "541"],
      ["review", "status", ".metaproject/reviews/x"],
      ["gdgraph", "affected", "src/a.ts", "--depth", "2", "--ranked", "--json"],
      ["gdgraph", "affected", "src/a.ts", "--depth=2"],
      ["gdgraph", "context"],
      ["gdgraph", "find", "session lease"],
      ["gdgraph", "symbol", "resolveProject", "--json"],
      ["gdgraph", "path", "a", "b"],
      ["gdgraph", "query", "cycles", "--json"],
      ["wiki", "ask", "how does the assistant answer a request?", "--k", "5", "--json"],
      ["wiki", "status"],
      ["memory", "search", "worktree", "--limit", "10", "--json"],
      ["test", "related", "src/acp/assistant-tools.ts"],
      ["health", "status"],
      ["health", "gate", "--strict-warn"],
      ["health", "trend", "--limit", "5"],
      ["governance", "show", "--json"],
      ["schedule", "list"],
      ["schedule", "show", "nightly"],
      ["assistant", "pending", "--json"],
      ["assistant", "spend"],
      ["assistant", "spend", "--day", "2026-12-23", "--by", "session", "--json"],
      ["assistant", "spend", "--since", "24h"],
      ["assistant", "spend", "--days", "7"],
      ["openspec", "list", "--kind", "spec"],
      ["openspec", "show", "openspec/specs/x/spec.md", "--json"],
      ["openspec", "search", "lease", "--scope", "spec"],
    ]) {
      const verdict = ok(argv);
      const expected = argv.flatMap((word) => (/^--[a-z-]+=/.test(word) ? [word.slice(0, word.indexOf("=")), word.slice(word.indexOf("=") + 1)] : [word]));
      expect({ argv, verdict }).toEqual({ argv, verdict: { ok: true, argv: expected, paths: expect.any(Array) } });
    }
  });

  test("operands run first and options after them as --opt value, so keryx reads the operand the model meant", () => {
    expect(ok(["wiki", "ask", "--k", "5", "how are retries done?"])).toEqual({ ok: true, argv: ["wiki", "ask", "how are retries done?", "--k", "5"], paths: [] });
    expect(ok(["memory", "search", "--limit=3", "--json", "lease"])).toEqual({ ok: true, argv: ["memory", "search", "lease", "--limit", "3", "--json"], paths: [] });
    expect(ok(["gdgraph", "affected", "--depth", "2", "src/a.ts"])).toEqual({ ok: true, argv: ["gdgraph", "affected", "src/a.ts", "--depth", "2"], paths: ["src/a.ts"] });
  });

  test("the usage lines name every allowed command", () => {
    expect(KERYX_QUERY_USAGE).toContain("flow list [--json]");
    expect(KERYX_QUERY_USAGE.some((line) => line.startsWith("gdgraph query cycles|orphans --json"))).toBe(true);
    expect(KERYX_QUERY_USAGE.join("\n")).not.toContain("update");
  });
});

describe("checkKeryxQuery: fail closed", () => {
  test("an unknown verb is refused and the refusal lists what runs", () => {
    expect(refused(["frobnicate"])).toContain("is not a read keryx_query runs");
    expect(refused(["flow", "show", "1"])).toContain("flow list [--json]");
    expect(refused(["version"])).toContain("is not a read");
  });

  test("write, spend and network verbs are refused", () => {
    for (const argv of [
      ["update"], ["update", "--skip-runtime"], ["governance", "report"], ["gdgraph", "build"], ["gdgraph", "repomap"], ["wiki", "index"],
      ["wiki", "freshness"], ["health", "run"], ["test", "analyze"], ["test", "run"], ["test", "suggest"], ["flow", "plan", "1"],
      ["flow", "check-complete", "1"], ["flow", "init", "--title", "x"], ["flow", "block", "1"], ["review", "reviews"], ["version", "check"],
      ["doctor"], ["ctx", "rg", "x"], ["ctx", "run", "--", "ls"], ["schedule", "run", "nightly"], ["schedule", "pause", "nightly"],
      ["assistant", "answer", "r1", "allow"], ["harness", "exec"],
    ]) {
      expect({ argv, ok: checkKeryxQuery(argv).ok }).toEqual({ argv, ok: false });
    }
  });

  test("an option not on the verb's list is refused, including ones that write or spend", () => {
    expect(refused(["memory", "search", "x", "--save-report"])).toContain("does not take --save-report");
    expect(refused(["wiki", "ask", "x", "--rerank"])).toContain("does not take --rerank");
    expect(refused(["gdgraph", "affected", "src/a.ts", "--data-dir", "elsewhere"])).toContain("does not take --data-dir");
    expect(refused(["flow", "list", "--out", "x.json"])).toContain("does not take --out");
    expect(refused(["assistant", "pending", "--dir", "x"])).toContain("does not take --dir");
    expect(refused(["assistant", "spend", "--dir", "x"])).toContain("does not take --dir");
    expect(refused(["assistant", "spend", "--by", "key"])).toContain('does not take "key"');
    expect(refused(["flow", "list", "--json", "--json"])).toContain("given twice");
    expect(refused(["flow", "list", "--json=yes"])).toContain("takes no value");
    expect(refused(["gdgraph", "affected", "a.ts", "--depth", "deep"])).toContain('does not take "deep"');
    expect(refused(["gdgraph", "affected", "a.ts", "--depth"])).toContain("needs a value");
    expect(refused(["gdgraph", "query", "cycles"])).toContain("needs --json");
    expect(refused(["openspec", "list"])).toContain("needs --kind");
    expect(refused(["flow", "list", "--", "x"])).toContain("`--` is not accepted");
  });

  test("shell syntax and control characters in any word are refused", () => {
    for (const word of ["a;rm -rf x", "a|b", "a&b", "$(id)", "`id`", "a>b", "a<b", "a\\b", "a\nb", "a\u0000b", "a\u001bb"]) {
      expect({ word, ok: checkKeryxQuery(["wiki", "ask", word]).ok }).toEqual({ word, ok: false });
    }
    expect(refused(["memory", "search", "x;y"])).toContain("shell syntax (;)");
  });

  test("a path operand that leaves the project is refused", () => {
    for (const target of ["/etc/passwd", "../other/src/a.ts", "src/../../x", "~/x", "~", "C:\\x"]) {
      expect({ target, ok: checkKeryxQuery(["gdgraph", "affected", target]).ok }).toEqual({ target, ok: false });
    }
    expect(refused(["test", "related", "/etc/passwd"])).toContain("leaves the project");
    expect(refused(["openspec", "show", "../secret"])).toContain("leaves the project");
    expect(refused(["review", "status", "/tmp/x"])).toContain("leaves the project");
  });

  test("malformed argv: not an array, empty, non-strings, too many or too long words, keryx itself, too many operands", () => {
    expect(refused("flow list")).toContain("non-empty array");
    expect(refused([])).toContain("non-empty array");
    expect(refused(["flow", 1])).toContain("must be a string");
    expect(refused(["flow", ""])).toContain("an empty argument");
    expect(refused(Array.from({ length: 30 }, () => "x"))).toContain("more than");
    expect(refused(["wiki", "ask", "x".repeat(600)])).toContain("longer than");
    expect(refused(["keryx", "flow", "list"])).toContain("leave `keryx` itself out");
    expect(refused(["flow", "next", "1", "2"])).toContain("one too many");
    expect(refused(["flow", "next"])).toContain("needs 1 operand");
    expect(refused(["flow", "status", "1 2"])).toContain("is not an id");
  });
});
