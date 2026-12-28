import { expect, test } from "bun:test";
import { patchFiles } from "./patch";

const PATCH = `diff --git a/src/a.ts b/src/a.ts
index 111..222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,2 +1,3 @@
 one
-two
+2
+three
--- /dev/null
+++ b/new.txt
@@ -0,0 +1 @@
+hello
`;

test("a patch is split by file, with its counts and without the repeated headers", () => {
  const files = patchFiles(PATCH)!;
  expect(files.map(({ path, change, added, removed }) => ({ path, change, added, removed }))).toEqual([
    { path: "src/a.ts", change: "changed", added: 2, removed: 1 },
    { path: "new.txt", change: "new", added: 1, removed: 0 },
  ]);
  expect(files[0]!.lines.map((l) => l.text)).toEqual(["@@ -1,2 +1,3 @@", " one", "-two", "+2", "+three"]);
});

test("a removed line that looks like a header stays a removed line", () => {
  const files = patchFiles("--- a/q.sql\n+++ b/q.sql\n@@ -1,2 +1,1 @@\n--- old comment\n keep\n")!;
  expect(files).toHaveLength(1);
  expect(files[0]!.lines[1]).toEqual({ kind: "del", text: "--- old comment" });
});

test("a rename, a deletion and lines the view cannot place are all kept visible", () => {
  const files = patchFiles("old mode 100644\nnew mode 100755\n--- a/x\n+++ b/y\n@@ -1 +1 @@\n-1\n+2\nstray text\n--- a/z\n+++ /dev/null\n@@ -1 +0,0 @@\n-z\n")!;
  expect(files.map((f) => [f.path, f.change])).toEqual([["x → y", "changed"], ["z", "deleted"]]);
  expect(files[0]!.lines.map((l) => l.text)).toEqual(["old mode 100644", "new mode 100755", "@@ -1 +1 @@", "-1", "+2", "stray text"]);
});

test("text that is not a patch with file headers is left to the raw view", () => {
  expect(patchFiles("just words")).toBeNull();
  expect(patchFiles("@@ -1 +1 @@\n-a\n+b\n")).toBeNull();
});
