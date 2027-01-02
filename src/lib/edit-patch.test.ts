import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { newFilePatch, recountPatch, textEditPatch } from "./edit-patch";
import { withoutGitDiscoveryOverrides } from "./git-env";
import { parsePatchTargets } from "./patch-risk";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "keryx-edit-patch-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** The file after real `git apply`, or git's error. */
async function applied(before: string, patch: string, name = "f.txt"): Promise<string> {
  await writeFile(path.join(dir, name), before);
  const git = Bun.spawnSync(["git", "apply", "-p1"], { cwd: dir, stdin: new TextEncoder().encode(patch), env: withoutGitDiscoveryOverrides(process.env) });
  return git.exitCode === 0 ? await readFile(path.join(dir, name), "utf8") : `GIT: ${git.stderr.toString()}`;
}

const edit = (before: string, oldText: string, newText: string, replaceAll = false, name = "f.txt") => textEditPatch(name, before, { oldText, newText, replaceAll });

const TEN = Array.from({ length: 10 }, (_, i) => `line ${i + 1}\n`).join("");

describe("textEditPatch", () => {
  const edits: [title: string, before: string, oldText: string, newText: string, name?: string][] = [
    ["the middle of a line", TEN, "line 5", "LINE 5"],
    ["the first line", TEN, "line 1\n", "one\nuno\n"],
    ["the last line", TEN, "line 10\n", "ten\n"],
    ["several lines", TEN, "line 4\nline 5\nline 6", "x"],
    ["a whole line away", TEN, "line 5\n", ""],
    ["a line end only, joining two lines", TEN, "5\nline", "5 line"],
    ["the last line without a newline", "a\nb", "b", "c"],
    ["the newline at the end away", "a\nb\n", "b\n", "b"],
    ["a newline at the end added", "a\nb", "b", "b\n"],
    ["everything", "a\nb\n", "a\nb\n", ""],
    ["Windows line ends", "a\r\nb\r\nc\r\n", "a\nb", "a\nB"],
    ["text that looks like a diff", "x\n-- a/y\n++ b/y\n@@ -1 +1 @@\nz\n", "-- a/y\n++ b/y", "-- a/q\n++ b/q"],
    ["a path with a space", TEN, "line 5", "LINE 5", "my file.txt"],
  ];
  for (const [title, before, oldText, newText, name = "f.txt"] of edits) test(title, async () => {
    const r = edit(before, oldText, newText, false, name);
    if (!("patch" in r)) throw new Error(r.problem);
    const crlf = before.includes("\r\n");
    const want = crlf ? before.replace(oldText.replaceAll("\n", "\r\n"), newText.replaceAll("\n", "\r\n")) : before.replace(oldText, newText);
    expect(await applied(before, r.patch, name)).toBe(want);
    expect(parsePatchTargets(r.patch)).toEqual([{ path: name, action: "modify" }]);
  });

  test("any edit of any text gives what replacing the text gives (400 random cases through git)", async () => {
    let seed = 7;
    const rnd = (n: number): number => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const word = (): string => ["a", "b", "ab", " ", "\n", "\n", "-", "+", "@@", "\t"][rnd(10)]!;
    const text = (n: number): string => Array.from({ length: rnd(n) + 1 }, word).join("");
    const cases = Array.from({ length: 400 }, () => {
      const before = text(60);
      const at = rnd(before.length);
      const oldText = before.slice(at, at + 1 + rnd(6));
      return { before, oldText, newText: rnd(4) === 0 ? "" : text(5), all: rnd(2) === 0 };
    });
    let checked = 0;
    for (const c of cases) {
      const r = edit(c.before, c.oldText, c.newText, c.all);
      if (!("patch" in r)) continue;
      const want = c.all ? c.before.split(c.oldText).join(c.newText) : c.before.replace(c.oldText, () => c.newText);
      // Joining matches can put the same text back.
      if (want === c.before) continue;
      // git takes a patch that empties a file as its text being removed; the file stays.
      expect({ ...c, got: await applied(c.before, r.patch) }).toEqual({ ...c, got: want });
      // Correct counts are left alone.
      expect(recountPatch(r.patch)).toBe(r.patch);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(150);
  }, 60_000);

  test("text that is missing, repeated or unchanged is refused with what to do", () => {
    expect(edit(TEN, "line 77", "x")).toEqual({ problem: expect.stringContaining("not in the file") });
    expect(edit(TEN, "line", "x")).toEqual({ problem: expect.stringContaining("occurs 10 times") });
    expect(edit(TEN, "line 5", "line 5")).toEqual({ problem: expect.stringContaining("nothing to change") });
    expect(edit(TEN, "", "x")).toEqual({ problem: expect.stringContaining("old_string is empty") });
  });

  test("text that differs only in indentation is answered with the real lines", () => {
    const r = edit("if (a) {\n\treturn 1;\n}\n", "if (a) {\n  return 1;\n}", "x");
    expect(r).toEqual({ problem: expect.stringContaining("Lines 1-3 of the file are:\nif (a) {\n\treturn 1;\n}\n") });
  });
});

test("newFilePatch creates the file, with and without a newline at the end", async () => {
  for (const [i, content] of ["a\nb\n", "a\nb"].entries()) {
    const git = Bun.spawnSync(["git", "apply", "-p1"], { cwd: dir, stdin: new TextEncoder().encode(newFilePatch(`new${i}.txt`, content)), env: withoutGitDiscoveryOverrides(process.env) });
    expect(git.stderr.toString()).toBe("");
    expect(await readFile(path.join(dir, `new${i}.txt`), "utf8")).toBe(content);
  }
});

describe("recountPatch", () => {
  const good = "--- a/f.txt\n+++ b/f.txt\n@@ -3,4 +3,5 @@ fn\n line 3\n-line 4\n+four\n+4\n line 5\n line 6\n@@ -9,2 +10,1 @@\n line 9\n-line 10\n";

  test("wrong counts are corrected and the patch then applies", async () => {
    for (const wrong of ["@@ -3,9 +3,9 @@ fn", "@@ -3,1 +3,1 @@ fn", "@@ -3 +3 @@ fn", "@@ -3,0 +3,0 @@ fn"]) {
      expect(recountPatch(good.replace("@@ -3,4 +3,5 @@ fn", wrong))).toBe(good);
    }
    expect(await applied(TEN, recountPatch(good.replace("-9,2 +10,1", "-9,6 +10,6")))).toContain("four\n4\nline 5");
  });

  test("a correct patch comes back unchanged", () => {
    for (const patch of [good, good.slice(0, -1), good.replaceAll("\n", "\r\n"), "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n", "--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n a\n\n-b\n+c\n", "not a patch"]) {
      expect(recountPatch(patch)).toBe(patch);
    }
  });

  test("a header that claims too many lines cannot hide the next file from the approval", () => {
    const hidden = "--- a/ok.txt\n+++ b/ok.txt\n@@ -1,9 +1,9 @@\n-a\n+b\n--- a/.env\n+++ b/.env\n@@ -1 +1 @@\n-x\n+y\n";
    expect(parsePatchTargets(hidden).map((t) => t.path)).toEqual(["ok.txt"]);
    expect(parsePatchTargets(recountPatch(hidden)).map((t) => t.path)).toEqual(["ok.txt", ".env"]);
  });
});
