// A command downstream of a pipe reads STDIN. It is filtering a stream, not
// searching a tree.
//
// The classifier split on `||`, `&&`, `;`, `|` and newline all at once and
// classified every piece as though it named a file. So the guard refused
// `npm test | grep -E 'Tests'`, `bun test 2>&1 | tail -5`, and — the case that
// gives the game away — `keryx ctx rg 'foo' | grep -c 'bar'`: routing the search
// exactly as the rule demands and then counting the results was refused. That is
// the failure mode that gets a hook uninstalled, and the most likely reason this
// guard is opt-in while every other module hook is installed by `keryx init`.
//
// The fix must not overshoot in the other direction, which is the expensive one:
// piping a code search into a pager does not stop it being a code search.

import { describe, expect, test } from "bun:test";
import { classifyCommand } from "./hook-classify";

const verdict = (command: string) => (classifyCommand(command).block ? "block" : "pass");

describe("filtering piped output is not a code search", () => {
  const ALLOWED = [
    "npm run test:unit | grep -E 'Test Files|Tests '",
    "bun test 2>&1 | tail -5",
    "echo hi | grep hi",
    "keryx ctx rg 'foo' | grep -c 'bar'",
    "bun run typecheck | grep error",
    "ls -la | head -20",
  ];

  for (const command of ALLOWED) {
    test(`pass: ${command}`, () => {
      expect(verdict(command)).toBe("pass");
    });
  }
});

describe("the first stage of a statement is still classified", () => {
  const BLOCKED: ReadonlyArray<readonly [string, string]> = [
    ["grep -rn 'foo' src/", "a plain recursive search"],
    ["grep -n 'foo' src/some/file.ts", "a search with a file operand"],
    ["grep -rn 'foo' src/ | head -20", "piping a code search into a pager does not stop it being one"],
    ["rg 'foo' src/ | wc -l", "same, counted rather than paged"],
    ["cd x && rg y", "the sequencing case the shallow split exists to catch"],
    ["cat f | rg y", "now caught at `cat f`, which is the more accurate place"],
    ["find . -name '*.ts'", "large listings are routed too"],
  ];

  for (const [command, why] of BLOCKED) {
    test(`block: ${command} — ${why}`, () => {
      expect(verdict(command)).toBe("block");
    });
  }
});

describe("round-3 siblings: the fix repaired the named site and left these", () => {
  // Every string below is one a reviewer produced by running the guard, and
  // every one of them appears here because the previous round's comment named
  // the regression and no test contained it. That is the defect class this
  // whole PR is about, reproduced three rounds running.
  const CASES: ReadonlyArray<readonly [string, "pass" | "block", string]> = [
    // A stream filter whose first operand is a SCRIPT, not a path. The fix gave
    // the operand allowance only to search-like commands, so it moved the
    // false-block class from grep to sed/awk.
    ["bun test | sed -n '1,5p'", "pass", "sed script is not a path"],
    ["bun test | awk '{print $1}'", "pass", "awk program is not a path"],
    ["true | sed 's/a/b/'", "pass", "inline sed expression"],
    ["true | awk -F, '{print $2}'", "pass", "awk with a value flag"],
    ["sed -n '1,50p' src/cli.ts", "block", "sed READING a file still blocks"],
    ["awk '{print}' src/cli.ts", "block", "awk reading a file still blocks"],
    // The pattern supplied by a flag never spends the operand allowance, so the
    // allowance was absorbing the FILE instead.
    ["grep -e foo src/cli.ts", "block", "-e supplies the pattern"],
    ["grep --regexp=foo src/cli.ts", "block", "attached long form"],
    ["grep -efoo src/cli.ts", "block", "attached short form"],
    ["grep -f pats.txt src/cli.ts", "block", "-f supplies the pattern"],
    ["grep --file=pats.txt src/cli.ts", "block", "attached --file"],
    // `-f` is "follow" to tail: the pattern-flag rule must not reach a command
    // that has no pattern. This is the same per-command asymmetry as VALUE_FLAGS
    // and it was re-broken once while fixing the line above.
    ["tail -f app.log", "block", "tail -f is not a pattern flag"],
    // The short-only recursive regex could never match a long option.
    ["true | grep --recursive foo", "block", "long-form recursive"],
    ["true | grep --dereference-recursive foo", "block", "long-form recursive alias"],
    ["cd src && grep --recursive foo", "block", "long form after a statement split"],
    // Over-blocking is the direction that gets a hook uninstalled, and it had no
    // coverage: none of the ALLOWED cases exercised a value flag or a piped rg.
    ["bun test | head -n 20", "pass", "head value flag"],
    ["bun test | tail -n 5", "pass", "tail value flag"],
    ["npm test | grep -m 3 error", "pass", "grep -m takes a value"],
    ["bun test | grep -C 2 fail", "pass", "grep -C takes a value"],
    ["echo hi | rg hi", "pass", "rg downstream is a filter"],
    [
      "git log --format=%B | grep -v '^Co-Authored-By'",
      "block",
      // A deliberate divergence from an outside proposal, which wanted this to pass.
      "`git log` is guarded for output volume, not as a code search: a downstream filter does not bound it, and `keryx ctx run -- <command>` or the escape marker covers the exception",
    ],
  ];

  for (const [command, want, why] of CASES) {
    test(`${want}: ${command} — ${why}`, () => {
      expect(verdict(command)).toBe(want);
    });
  }
});

describe("the escape marker still works", () => {
  test("a raw command with a reason is allowed, and the reason is returned", () => {
    const result = classifyCommand("grep -rn 'foo' src/ # keryx:raw comparing against a vendored copy");
    expect(result.block).toBe(false);
    expect(result.escapeReason).toBe("comparing against a vendored copy");
  });
});
