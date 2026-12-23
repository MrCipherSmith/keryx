// A managed child's edit as the patch its card shows, for both CLIs. Each patch is checked by git itself: applied to the
// file the child would edit, it must give what the child's own tool would write.

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ChildEditChange, ChildPermissionRequest } from "./child-channel-gate";
import { childEditPatch } from "./child-edit-patch";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function worktree(files: Record<string, string> = {}): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-edit-patch-")));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

const claude = (tool: string, input: Record<string, unknown>): ChildPermissionRequest => ({ tool, kind: "edit", paths: [String(input["file_path"])], input });
const codex = (changes: readonly ChildEditChange[], paths = changes.map((change) => change.path)): ChildPermissionRequest => ({ tool: "fileChange", kind: "edit", paths, input: { paths }, changes });

/** What `file` holds once git has applied `patch` in `dir`. */
function applied(dir: string, patch: string | undefined, file: string): string {
  expect(patch).toBeDefined();
  const run = Bun.spawnSync(["git", "apply", "--unidiff-zero", "-"], { cwd: dir, stdin: Buffer.from(patch!) });
  expect(run.stderr.toString()).toBe("");
  return readFileSync(path.join(dir, file), "utf8");
}

const LONG = Array.from({ length: 20 }, (_unused, at) => `line ${at + 1}`).join("\n");

for (const [what, before, tool, input, after] of [
  ["a new file", undefined, "Write", { content: "one\ntwo\n" }, "one\ntwo\n"],
  ["a file written over", "one\ntwo\n", "Write", { content: "one\n2\n" }, "one\n2\n"],
  ["a replaced text in the middle", `${LONG}\n`, "Edit", { old_string: "line 10\nline 11", new_string: "changed" }, `${LONG}\n`.replace("line 10\nline 11", "changed")],
  ["every place of a text", "a\nb\na\n", "Edit", { old_string: "a", new_string: "c", replace_all: true }, "c\nb\nc\n"],
  ["a last line without a line break", "one\ntwo", "Edit", { old_string: "two", new_string: "2" }, "one\n2"],
  ["a line break added at the end", "one", "Write", { content: "one\n" }, "one\n"],
  ["several edits, one after the other", "a\nb\n", "MultiEdit", { edits: [{ old_string: "a", new_string: "x" }, { old_string: "x", new_string: "y" }] }, "y\nb\n"],
] as const) {
  test(`claude: ${what}`, () => {
    const dir = worktree(before === undefined ? {} : { "src/a.txt": before });
    const patch = childEditPatch(claude(tool, { file_path: path.join(dir, "src/a.txt"), ...input }), dir);
    expect(applied(dir, patch, "src/a.txt")).toBe(after);
  });
}

test("codex: an updated, an added and a deleted file in one patch", () => {
  const dir = worktree({ "a.txt": "one\ntwo\n", "old.txt": "gone\n" });
  const patch = childEditPatch(codex([
    { path: path.join(dir, "a.txt"), kind: "update", diff: "@@ -1,2 +1,2 @@\n one\n-two\n+2\n" },
    { path: path.join(dir, "new.txt"), kind: "add", diff: "fresh\n" },
    { path: "old.txt", kind: "delete", diff: "gone\n" },
  ]), dir);
  expect(applied(dir, patch, "a.txt")).toBe("one\n2\n");
  expect(readFileSync(path.join(dir, "new.txt"), "utf8")).toBe("fresh\n");
  expect(() => readFileSync(path.join(dir, "old.txt"))).toThrow();
});

test("an edit keryx cannot tell for sure has no patch, so its card shows the call as it came", () => {
  const dir = worktree({ "a.txt": "a a\n", "bin": "x\0y" });
  symlinkSync(path.join(dir, "a.txt"), path.join(dir, "link"));
  const at = (name: string): string => path.join(dir, name);
  for (const request of [
    claude("Edit", { file_path: at("a.txt"), old_string: "missing", new_string: "b" }),
    claude("Edit", { file_path: at("a.txt"), old_string: "a", new_string: "b" }),
    claude("Write", { file_path: at("../outside.txt"), content: "b" }),
    claude("Write", { file_path: at("bin"), content: "b" }),
    claude("Write", { file_path: at("link"), content: "b" }),
    claude("Write", { file_path: at("a.txt"), content: 7 }),
    claude("Write", { file_path: at("a\nb"), content: "b" }),
    claude("NotebookEdit", { file_path: at("a.txt"), content: "b" }),
    codex([]),
    codex([{ path: at("a.txt"), kind: "update" }]),
    codex([{ path: at("a.txt"), kind: "update", diff: "@@ -1 +1 @@\n-a a\n+b\n", movedTo: at("b.txt") }]),
    codex([{ path: at("a.txt"), kind: "update", diff: "@@ -1 +1 @@\n-a a\n+b\n" }], [at("a.txt"), "/elsewhere"]),
    { ...claude("Bash", { file_path: at("a.txt"), content: "b" }), kind: "execute" as const },
  ]) expect(childEditPatch(request, dir)).toBeUndefined();
});
