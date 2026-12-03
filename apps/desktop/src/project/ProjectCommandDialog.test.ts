import { expect, test } from "bun:test";
import { buildProjectArgs } from "./ProjectCommandDialog";

test("retains spaces as part of a path and starts Wiki refresh in preview mode", () => {
  expect(buildProjectArgs("affected", "src/a b.ts")).toEqual(["gdgraph", "affected", "src/a b.ts"]);
  expect(buildProjectArgs("wiki-page", "components/a.md")).toEqual(["wiki", "refresh", "--page", "components/a.md", "--dry-run"]);
  expect(buildProjectArgs("wiki-page", "components/a.md", false)).toEqual(["wiki", "refresh", "--page", "components/a.md"]);
});

test("rejects flags, absolute paths, control characters and parent traversal", () => {
  for (const value of ["", "--force", "/tmp/a.md", "C:\\a.md", "a/../b.md", "a\nb.md"]) {
    expect(buildProjectArgs("wiki-page", value)).toBeUndefined();
  }
});
