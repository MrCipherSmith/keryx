import { test, expect } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { withGithubEnv } from "../../lib/github-env-scope";
import { githubAdapter, githubPostReview, githubPrFiles } from "./github";

test("parseRef extracts repo and issue number from GitHub URLs", () => {
  expect(githubAdapter.parseRef("https://github.com/acme/my-app/issues/123")).toEqual({
    repo: "acme/my-app",
    number: 123,
  });
  expect(
    githubAdapter.parseRef("https://github.com/a-b/c.d/issues/7#issuecomment-1"),
  ).toEqual({ repo: "a-b/c.d", number: 7 });
});

test("parseRef rejects non-issue URLs", () => {
  expect(githubAdapter.parseRef("https://github.com/acme/my-app/pull/123")).toBe(null);
  expect(githubAdapter.parseRef("https://example.com/issues/1")).toBe(null);
  expect(githubAdapter.parseRef("just a description of a problem")).toBe(null);
});

test("prStatus passes the URL to gh as an operand, never as an option", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-gh-argv-"));
  try {
    await writeFile(path.join(dir, "gh"), `#!/bin/sh\necho "$*" >> "${dir}/argv"\necho '{"state":"OPEN"}'\n`, { mode: 0o755 });
    const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env["PATH"] ?? ""}` };
    expect((await withGithubEnv(env, () => githubAdapter.prStatus("-Rother/repo"))).state).toBe("OPEN");
    const argv = (await readFile(path.join(dir, "argv"), "utf8")).trim().split("\n");
    expect(argv).toHaveLength(2);
    for (const line of argv) expect(line).toEndWith(" -- -Rother/repo");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the PR file list and the posted review pass the reference to gh as an operand, never as an option", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-gh-argv-"));
  try {
    await writeFile(path.join(dir, "gh"), `#!/bin/sh\necho "$*" >> "${dir}/argv"\necho 'src/a.ts'\n`, { mode: 0o755 });
    const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env["PATH"] ?? ""}` };
    await withGithubEnv(env, async () => {
      expect(await githubPrFiles("-Rother/repo")).toEqual(["src/a.ts"]);
      expect((await githubPostReview("-Rother/repo", "COMMENT", "body")).ok).toBe(true);
    });
    expect((await readFile(path.join(dir, "argv"), "utf8")).trim().split("\n")).toEqual([
      "pr view --json files --jq .files[].path -- -Rother/repo",
      "pr review --comment --body-file - -- -Rother/repo",
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
