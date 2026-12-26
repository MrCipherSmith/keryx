import { describe, expect, test } from "bun:test";
import { classifyCommand } from "./hook-classify";

const lines = (...parts: string[]): string => parts.join("\n");

describe("here-documents are data, not commands", () => {
  test.each([
    ["writing a file", lines("cat > notes.md <<'EOF'", "plain text", "EOF")],
    ["appending to a file", lines("cat >> notes.md <<EOF", "plain text", "EOF")],
    ["the target after the operator", lines("cat <<'EOF' > notes.ts", "export {};", "EOF")],
    ["a body line that names a routed command", lines("python3 - <<'PY'", "cat = 1", "grep foo src/a.ts", "PY")],
    ["a tab-stripped delimiter", lines("cat > a.sh <<-EOF", "\tgit log -p", "\tEOF")],
    ["an apostrophe in the body", lines("cat > a.md <<'EOF'", "don't", "EOF", "echo ok")],
    ["two bodies on one line", lines("diff-tool <<A <<B", "cat x", "A", "cat y", "B")],
  ])("allows %s", (_label, command) => {
    expect(classifyCommand(command).block).toBe(false);
  });

  test("a command after the body is still classified", () => {
    const result = classifyCommand(lines("cat > a.md <<'EOF'", "text", "EOF", "cat src/cli.ts"));
    expect(result).toMatchObject({ block: true, matched: "cat" });
  });

  test("a command on the operator's own line is still classified", () => {
    const result = classifyCommand(lines("python3 - <<'PY' && git log -p", "pass", "PY"));
    expect(result).toMatchObject({ block: true, matched: "git log" });
  });

  test.each(["bash", "sh -s", "/bin/zsh"])("a body executed by `%s` is still classified", (shell) => {
    expect(classifyCommand(lines(`${shell} <<'EOF'`, "grep -rn foo src/", "EOF")).block).toBe(true);
  });

  test("a here-string has no body to skip", () => {
    expect(classifyCommand(lines("wc -c <<< EOF", "cat src/cli.ts", "EOF")).block).toBe(true);
  });
});

describe("output redirected to a file does not reach the context", () => {
  test.each([
    "git show HEAD:src/cli.ts > /tmp/base.ts",
    "cat a.txt b.txt >joined.txt",
    "grep -rn foo src/ &> /tmp/out.log",
    "sed 's/a/b/' in.txt 1> out.txt",
  ])("allows `%s`", (command) => {
    expect(classifyCommand(command).block).toBe(false);
  });

  test.each([
    "cat src/cli.ts 2>/dev/null",
    "cat src/cli.ts 2>&1",
    "cat src/cli.ts > /dev/stdout",
    "cat src/cli.ts >&2",
    "cat < src/cli.ts",
    "cat src/cli.ts | tee copy.ts",
    "git show HEAD:a > /tmp/a; cat /tmp/a",
  ])("still blocks `%s`", (command) => {
    expect(classifyCommand(command).block).toBe(true);
  });

  test("a stderr redirection does not turn a filter into a file read", () => {
    expect(classifyCommand("bun test | tail -5 2>/dev/null").block).toBe(false);
  });
});

describe("connectors inside quotes separate nothing", () => {
  test("a multi-line quoted argument is one argument", () => {
    expect(classifyCommand('git commit -m "fix: x\n\ncat is no longer refused; grep neither"').block).toBe(false);
  });

  test("a command after the quoted argument is still classified", () => {
    expect(classifyCommand('git commit -m "a; b" && cat src/cli.ts').block).toBe(true);
  });

  test("an unbalanced quote hides nothing", () => {
    expect(classifyCommand("echo it's\ncat src/cli.ts").block).toBe(true);
  });

  test("an apostrophe in a comment does not open a quote", () => {
    expect(classifyCommand("# don't\ncat src/cli.ts").block).toBe(true);
  });
});
