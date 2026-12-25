import { test, expect, spyOn } from "bun:test";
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

/** Runs `read` with a stand-in `gh`; returns its answer and the argument lines `gh` got. */
async function withGh<T>(script: string, read: () => Promise<T>): Promise<{ result: T; argv: string[] }> {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-gh-read-"));
  try {
    await writeFile(path.join(dir, "gh"), `#!/bin/sh\necho "$*" >> "${dir}/argv"\n${script}\n`, { mode: 0o755 });
    const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env["PATH"] ?? ""}` };
    const result = await withGithubEnv(env, read);
    // A stand-in killed at once may not have written its arguments.
    const argv = await readFile(path.join(dir, "argv"), "utf8").catch(() => "");
    return { result, argv: argv.trim().split("\n") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("prStatus asks for the head branch, and leaves the checks unread when told to", async () => {
  const url = "https://github.com/acme/app/pull/7";
  const { result, argv } = await withGh(`echo '{"state":"MERGED","headRefName":"b"}'`, () => githubAdapter.prStatus(url, { checks: false }));
  expect(result).toMatchObject({ exists: true, state: "MERGED", headRefName: "b", checksGreen: null });
  expect(argv).toEqual([`pr view --json isDraft,state,headRefOid,baseRefName,headRefName -- ${url}`]);
});

// `sleep` runs as a child of the stand-in, so it outlives the kill and keeps the pipes open.
test("prStatus gives up on a gh that does not answer, and says so", async () => {
  const { result } = await withGh("sleep 30", () => githubAdapter.prStatus("u", { timeoutMs: 300 }));
  expect(result).toMatchObject({ exists: false, state: null, error: expect.stringContaining("gh was stopped before it answered") });
}, 15_000);

// A dead `gh auth status` is not "signed out": callers would then skip the pull request checks.
test("detect gives up on a gh that does not answer, and leaves the read to say so", async () => {
  const detect = githubAdapter.detect as (options: { timeoutMs: number }) => Promise<boolean>;
  const { result } = await withGh("sleep 30", () => detect({ timeoutMs: 300 }));
  expect(result).toBe(true);
}, 15_000);

test("every gh call of the adapter has a time limit", async () => {
  const spawn = spyOn(Bun, "spawn");
  try {
    await withGh(`echo '{}'`, async () => {
      await githubAdapter.detect();
      await githubAdapter.fetchIssue({ repo: "acme/app", number: 1 });
      await githubAdapter.comment({ repo: "acme/app", number: 1 }, "body");
      await githubPrFiles("u");
      await githubPostReview("u", "COMMENT", "body");
    });
    const limits = spawn.mock.calls.map((call) => (call as unknown as [string[], { timeout?: number }])[1].timeout);
    expect(limits).toEqual([20_000, 20_000, 60_000, 20_000, 60_000]);
  } finally {
    spawn.mockRestore();
  }
});

test("both reads of prStatus are limited when the caller names no limit", async () => {
  const spawn = spyOn(Bun, "spawn");
  try {
    await withGh(`echo '{"state":"OPEN"}'`, () => githubAdapter.prStatus("u"));
    const limits = spawn.mock.calls.map((call) => (call as unknown as [string[], { timeout?: number }])[1].timeout);
    expect(limits).toEqual([20_000, 20_000]);
  } finally {
    spawn.mockRestore();
  }
});

test("only GitHub's own answer that there is no such pull request reads as missing", async () => {
  for (const [stderr, missing] of [
    ["GraphQL: Could not resolve to a PullRequest with the number of 9. (repository.pullRequest)", true],
    ["GraphQL: Could not resolve to a Repository with the name 'acme/app'. (repository)", true],
    ["error connecting to api.github.com: could not resolve host", false],
    ["HTTP 401: Bad credentials", false],
  ] as const) {
    const { result } = await withGh(`echo "${stderr}" >&2; exit 1`, () => githubAdapter.prStatus("u"));
    expect(result).toMatchObject({ exists: false, error: stderr, missing });
  }
});

test("the cause of a failed read is cut to 300 characters", async () => {
  const { result } = await withGh(`printf '%0400d' 0 >&2; exit 1`, () => githubAdapter.prStatus("u"));
  expect(result.error).toBe("0".repeat(300));
});

test("checks that did not answer are unknown, not red; checks that failed are red", async () => {
  const checks = (then: string) =>
    withGh(`[ "$2" = checks ] && { ${then}; }\necho '{"state":"OPEN"}'`, () => githubAdapter.prStatus("u"));
  expect((await checks("kill -9 $$")).result).toMatchObject({ exists: true, checksGreen: null });
  expect((await checks("exit 1")).result.checksGreen).toBe(false);
  expect((await checks("exit 0")).result.checksGreen).toBe(true);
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

// The pipes of a `gh` that is a wrapper script stay open while its child lives; neither the call nor the process waits.
test.each([
  ["a gh that hangs", "sleep 40", { exists: false }],
  ["a gh that answered and left a child", "echo '{\"state\":\"OPEN\"}'; sleep 40 &", { exists: true, state: "OPEN" }],
] as const)("%s does not keep the command running", async (_name, script, expected) => {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-gh-child-"));
  try {
    await writeFile(path.join(dir, "gh"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    const read = `const { githubAdapter } = await import(${JSON.stringify(path.join(import.meta.dir, "github.ts"))});
      console.log(JSON.stringify(await githubAdapter.prStatus("u", { checks: false, timeoutMs: 2000 })));`;
    const started = Date.now();
    const proc = Bun.spawn([process.execPath, "-e", read], {
      env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env["PATH"] ?? ""}` },
      stdout: "pipe",
    });
    const out = await new Response(proc.stdout).text();
    await proc.exited;
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(JSON.parse(out)).toMatchObject(expected);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
