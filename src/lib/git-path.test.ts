import { describe, expect, test } from "bun:test";
import { buildReviewScope } from "../review/scope";
import { diffGitPath, diffHeaderPath, unquoteGitPath } from "./git-path";

describe("paths as git prints them", () => {
  test("a quoted name is decoded, any other is left alone", () => {
    expect(unquoteGitPath('"src/\\303\\251.ts"')).toBe("src/\u00e9.ts");
    expect(unquoteGitPath('"a\\tb\\"c\\\\d"')).toBe('a\tb"c\\d');
    expect(unquoteGitPath("src/a b.ts")).toBe("src/a b.ts");
    expect(unquoteGitPath('"bad\\q"')).toBe('"bad\\q"');
  });

  test("header prefixes and git's trailing tab go", () => {
    expect(diffHeaderPath("b/src/a b.ts\t")).toBe("src/a b.ts");
    expect(diffHeaderPath('"b/src/\\303\\251.ts"')).toBe("src/\u00e9.ts");
    expect(diffHeaderPath("/dev/null")).toBe("/dev/null");
  });

  test("the diff --git line names the new side", () => {
    expect(diffGitPath("diff --git a/src/a.ts b/src/a.ts")).toBe("src/a.ts");
    expect(diffGitPath("diff --git a/src/a b.ts b/src/a b.ts")).toBe("src/a b.ts");
    expect(diffGitPath('diff --git "a/\\303\\251.ts" "b/\\303\\251.ts"')).toBe("\u00e9.ts");
    expect(diffGitPath("diff --git a/old.ts b/new.ts")).toBe("new.ts");
  });
});

describe("a file entry with nothing to read", () => {
  const drops = (...lines: string[]): string[] => buildReviewScope(lines.join("\n")).drops.map((drop) => `${drop.path} ${drop.reason}`);

  test("an exact move, a mode change and an empty file are named", () => {
    expect(drops("diff --git a/a.ts b/b c.ts", "similarity index 100%", "rename from a.ts", "rename to b c.ts")).toEqual(["b c.ts no-content-change"]);
    expect(drops("diff --git a/a.ts b/a.ts", "old mode 100644", "new mode 100755")).toEqual(["a.ts no-content-change"]);
    expect(drops("diff --git a/a.ts b/a.ts", "new file mode 100644", "index 0000000..e69de29")).toEqual(["a.ts no-content-change"]);
  });

  test("anything git does not say is unchanged stays unaccounted", () => {
    expect(drops("diff --git a/a.ts b/b.ts", "similarity index 90%", "rename from a.ts", "rename to b.ts", "index 1111111..2222222 100644")).toEqual([]);
    expect(drops("diff --git a/a.ts b/b.ts", "similarity index 100%", "copy from a.ts", "copy to b.ts")).toEqual([]);
    expect(drops("diff --git a/a.ts b/a.ts", "old mode 100644", "new mode 100755", "index 1111111..2222222")).toEqual([]);
    expect(drops("diff --git a/a.ts b/a.ts", "index 1111111..2222222 100644")).toEqual([]);
  });
});
