import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as discussion from "./board-detail";
import * as github from "./board-github";
import type { ReviewBoardSnapshot, ReviewCard } from "./board-types";
import { applyReviewRuleAction } from "./review-rules";
import { configureWatcher, pollWatcher } from "./watcher";
import * as ownership from "./watcher-rebase";
import type { RunPrRepair } from "./watcher-repair";

const key = { repo: "example/fixture", repositoryId: "fixture-id", viewer: "owner" };
const pr = 2;
const branch = "feature";
const message = {
  id: "review-1", author: "contributor", own: false, body: "Correct the greeting.",
  state: "CHANGES_REQUESTED", createdAt: "2026-11-23T10:00:00Z", url: "https://github.com/example/fixture/pull/2#pullrequestreview-123",
};
let fixture: string;
let previousDataDir: string | undefined;
beforeEach(() => {
  fixture = mkdtempSync(path.join(tmpdir(), "keryx-watcher-repair-"));
  previousDataDir = process.env.KERYX_DATA_DIR;
  process.env.KERYX_DATA_DIR = path.join(fixture, "data");
});
afterEach(() => {
  if (previousDataDir === undefined) delete process.env.KERYX_DATA_DIR;
  else process.env.KERYX_DATA_DIR = previousDataDir;
  rmSync(fixture, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture", "-c",
    "user.email=fixture@example.invalid", ...args], { cwd, encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: fixture, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } }).trim();
}

function createRemote() {
  const repo = path.join(fixture, "upstream.git");
  git(fixture, "init", "--quiet", "--bare", repo);
  git(fixture, "init", "--quiet", "-b", "main");
  writeFileSync(path.join(fixture, "greeting.txt"), "Start\n");
  git(fixture, "add", "greeting.txt");
  git(fixture, "commit", "--quiet", "-m", "Initial greeting");
  const base = git(fixture, "rev-parse", "HEAD");
  git(fixture, "checkout", "--quiet", "-b", branch);
  writeFileSync(path.join(fixture, "greeting.txt"), "Helo\n");
  git(fixture, "commit", "--quiet", "-am", "Change greeting");
  git(fixture, "push", "--quiet", repo, "main", branch, "HEAD:refs/pull/2/head");

  // The product pins https://github.com/<repo>.git. Exercise its actual fetch, commit, pre-push
  // hook and push while allowing only the local file transport, even if a URL changes unexpectedly.
  const bin = path.join(fixture, "bin");
  mkdirSync(bin);
  symlinkSync(Bun.which("git")!, path.join(bin, "fixture-git"));
  // Git 2.43's checkout does not accept --end-of-options. Reproduce that behavior even on newer Git.
  writeFileSync(path.join(bin, "git"), `#!/bin/sh
export GIT_ALLOW_PROTOCOL=file
command=
for arg do
  case "$arg" in
    checkout) command=checkout ;;
    --end-of-options) [ "$command" != checkout ] || exit 128 ;;
  esac
done
exec "$HOME/bin/fixture-git" -c "url.file://$HOME/upstream.git.insteadOf=https://github.com/example/fixture.git" "$@"
`, { mode: 0o700 });
  return { base, repo, head: () => git(repo, "rev-parse", branch), env: { HOME: fixture, PATH: bin + path.delimiter + process.env.PATH } };
}

for (const postReply of [false, true]) {
  test(`poll fixes an outside review, ${postReply ? "posts one granted reply" : "never posts a reply"}, and skips replay`, async () => {
    const { base, repo, head, env } = createRemote();
    const prior = head();
    const source = { branch, repositoryId: key.repositoryId };
    const subject = spyOn(ownership, "readOwnedPullRequest").mockImplementation(async () => ({
      checkout: fixture, auth: { login: key.viewer, env }, pull: {
        id: "PR2", state: "OPEN", author: { login: key.viewer }, headRefOid: head(), baseRefOid: base,
        headRefName: branch, baseRefName: "main", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN",
        headRepository: { id: key.repositoryId, nameWithOwner: key.repo, viewerPermission: "WRITE", defaultBranchRef: { name: "main" } },
      },
    }));
    const read = spyOn(discussion, "readReviewBoardDetail").mockImplementation(async () => ({
      version: 1, ...key, number: pr, headSha: head(), fetchedAt: message.createdAt,
      comments: [], threads: [], reviews: [message], checks: [], warnings: [],
    }));
    const external = spyOn(github, "boardGraphql").mockResolvedValue({ addComment: { commentEdge: { node: { id: "reply" } } } });
    try {
      configureWatcher(fixture, key, 5);
      applyReviewRuleAction(fixture, key, { kind: "subscription", number: pr, topics: ["reviews"], repair: {
        model: { provider: "fixture", model: "fixture" }, ci: false, conflicts: false, draftWhileRepairing: false,
        readyAfterPush: false, reviews: postReply, ...(!postReply && { reviewFixOnly: true }),
      } }, source);

      const evidence: unknown[] = [];
      const runPrRepair: RunPrRepair = async input => {
        input.authorize();
        evidence.push(input.evidence);
        writeFileSync(path.join(input.cwd, "greeting.txt"), "Hello\n");
      };
      const tick = (hasFeedback: boolean) => pollWatcher(fixture, key, { runPrRepair, fetch: async (): Promise<ReviewBoardSnapshot> => {
        const card: ReviewCard = {
          number: pr, title: "Greeting", url: message.url.split("#")[0]!, state: "open", draft: false, author: key.viewer,
          assignees: [], reviewers: [], decision: null, ci: "none", baseSha: base, headSha: head(), updatedAt: message.createdAt,
          watcherReviews: hasFeedback ? [{ id: message.id, login: message.author, state: message.state }] : [],
        };
        return { version: 1, ...key, repositories: [key.repo], fetchedAt: message.createdAt, warnings: [], cards: [card] };
      } });

      await tick(false);
      expect(head()).toBe(prior);
      await tick(true);
      expect(evidence).toEqual([{ body: message.body }]);
      expect(git(repo, "show", branch + ":greeting.txt")).toBe("Hello");
      expect(git(repo, "rev-parse", branch + "^")).toBe(prior);
      expect(readFileSync(path.join(fixture, "greeting.txt"), "utf8")).toBe("Helo\n");
      const pushed = head();
      await tick(true);
      expect(head()).toBe(pushed);
      expect(evidence).toHaveLength(1);
      expect(external.mock.calls).toHaveLength(postReply ? 1 : 0);
      if (postReply) {
        const [, mutation, variables] = external.mock.calls[0]!;
        expect(mutation).toContain("addComment");
        expect(variables).toMatchObject({ id: "PR2" });
        expect(variables.body).toContain(pushed);
      }
    } finally {
      external.mockRestore();
      read.mockRestore();
      subject.mockRestore();
    }
  }, 20_000);
}
