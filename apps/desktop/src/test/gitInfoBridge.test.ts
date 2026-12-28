import { expect, test } from "bun:test";
import { parseGitInfo } from "../../dev/gitInfo";

test("the browser bridge preserves complete SHA-1 and SHA-256 object IDs and rejects malformed IDs", () => {
  const read = (oid: string) => parseGitInfo(`# branch.oid ${oid}\n# branch.head (detached)\n`).commit;
  for (const oid of ["abcdef0123".repeat(4), "0123456789abcdef".repeat(4)]) expect(read(oid)).toBe(oid);
  for (const oid of ["(initial)", "abcdef012", "a".repeat(39) + "?", "a".repeat(40) + "suffix"]) expect(read(oid)).toBeNull();
});

test("the dev bridge reads a real detached checkout with its complete HEAD", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { readGitInfo } = await import("../../dev/gitInfo");
  const cwd = await mkdtemp(join(tmpdir(), "keryx-info-"));
  const git = (...args: string[]) => execFileSync("git", [
    "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false",
    "-c", "user.name=Fixture", "-c", "user.email=fixture@localhost.invalid", ...args,
  ], { cwd, encoding: "utf8" }).trim();
  try {
    git("init", "-q", "-b", "main");
    git("commit", "--allow-empty", "-qm", "Fixture");
    git("checkout", "-q", "--detach");
    const info = await readGitInfo(cwd);
    expect(info?.branch).toBeNull();
    expect(info?.commit).toBe(git("rev-parse", "HEAD"));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("the browser bridge counts keryx's own files apart, as the native backend does", () => {
  const info = parseGitInfo("# branch.head main\n1 .M N... 100644 100644 100644 a b .metaproject/index.md\n2 R. N... 100644 100644 100644 a b R100 .metaproject/b c.md\told.md\nu UU N... 1 2 3 4 a b c .metaproject/u.md\n? .metaproject/data/x.json\n? \".metaproject/caf\\303\\251.md\"\n? src/.metaproject/x\n? .metaproject-old/x\n");
  expect([info.changed, info.service]).toEqual([7, 5]);
});
