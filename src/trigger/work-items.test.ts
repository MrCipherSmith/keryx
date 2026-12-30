// What a working schedule picks up from one GitHub answer, and what it leaves alone.

import { describe, expect, test } from "bun:test";
import { normalizeWorkConfig, workConfigProblems, workPermissionLines, type WorkConfig } from "./work-config";
import { openWork, parseWorkSnapshot, workQueryArgs, type PrFixItem } from "./work-items";

const A = "a".repeat(40);
const B = "b".repeat(40);
const WORK: WorkConfig = { repo: "me/app", sources: ["prs", "issues", "reviews"], maxItems: 3, allow: [] };

const pull = (extra: Record<string, unknown> = {}) => ({
  number: 12, title: "Add a thing", url: "https://github.com/me/app/pull/12", state: "OPEN", isCrossRepository: false,
  headRefName: "feature", headRefOid: A, baseRefName: "main", baseRefOid: B, mergeable: "MERGEABLE", author: { login: "me" },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] }, reviewThreads: { nodes: [] }, reviews: { nodes: [] }, ...extra,
});
const thread = (id: string, author: string, association: string, extra: Record<string, unknown> = {}, total = 1) => ({
  isResolved: false, isOutdated: false, path: "src/a.ts", line: 3,
  comments: { totalCount: total, nodes: [{ author: { login: author } }] },
  last: { nodes: [{ id, body: "rename this", author: { login: author }, authorAssociation: association }] }, ...extra,
});
const failed = { commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] } };

const snapshot = (data: { prs?: unknown[]; issues?: unknown[]; reviews?: unknown[] }, answered?: ReadonlySet<string>) =>
  parseWorkSnapshot(JSON.stringify({ data: {
    viewer: { login: "me", databaseId: 7 },
    repository: { nameWithOwner: "Me/App", defaultBranchRef: { name: "main", target: { oid: B } } },
    prs: { nodes: data.prs ?? [] }, issues: { nodes: data.issues ?? [] }, reviews: { nodes: data.reviews ?? [] },
  } }), WORK, answered);

describe("work items", () => {
  test("a healthy pull request is no work; a conflict, failed CI or an open comment is", () => {
    expect(snapshot({ prs: [pull()] }).items).toEqual([]);
    expect(snapshot({ prs: [pull({ mergeable: "CONFLICTING", ...failed })] }).items).toMatchObject([{ kind: "pr-fix", conflict: true, ci: false }]);
    expect(snapshot({ prs: [pull(failed)] }).items).toMatchObject([{ ci: true, conflict: false }]);
    expect(snapshot({ prs: [pull({ reviewThreads: { nodes: [thread("c1", "ann", "MEMBER")] } })] }).items).toMatchObject([{ feedback: [{ id: "c1", path: "src/a.ts", line: 3 }] }]);
  });

  test("never somebody else's pull request, a fork's, or one whose branch is the default or the base", () => {
    for (const extra of [{ author: { login: "ann" } }, { isCrossRepository: true }, { headRefName: "main" }, { baseRefName: "feature" }, { state: "MERGED" }]) {
      expect(snapshot({ prs: [pull({ ...failed, ...extra })] }).items).toEqual([]);
    }
  });

  test("only people with write access can ask for a change, and an answered or resolved thread is closed", () => {
    const nodes = [
      thread("stranger", "eve", "NONE"), thread("contributor", "bob", "CONTRIBUTOR"),
      thread("resolved", "ann", "MEMBER", { isResolved: true }), thread("outdated", "ann", "MEMBER", { isOutdated: true }),
      thread("my-answer", "me", "OWNER", {}, 2),
    ];
    expect(snapshot({ prs: [pull({ reviewThreads: { nodes } })] }).items).toEqual([]);
    // Someone who works alone reviews their own pull request: a comment of theirs nobody answered is a request.
    expect(snapshot({ prs: [pull({ reviewThreads: { nodes: [thread("mine", "me", "OWNER")] } })] }).items).toHaveLength(1);
  });

  test("a comment an earlier push answered is not work again on the new head", () => {
    const pr = pull({ reviewThreads: { nodes: [thread("c1", "ann", "MEMBER")] } });
    expect(snapshot({ prs: [pr] }, new Set(["c1"])).items).toEqual([]);
  });

  test("issues: skipped while an open pull request closes them; a bot's comment does not make new work", () => {
    const issue = (extra: Record<string, unknown> = {}) => ({
      number: 5, title: "It breaks", url: "https://github.com/me/app/issues/5", state: "OPEN", body: "steps", author: { login: "ann" },
      comments: { nodes: [] }, closedByPullRequestsReferences: { nodes: [] }, ...extra,
    });
    const [plain] = snapshot({ issues: [issue()] }).items;
    expect(plain).toMatchObject({ kind: "issue-fix", base: B, baseBranch: "main" });
    expect(snapshot({ issues: [issue({ closedByPullRequestsReferences: { nodes: [{ state: "OPEN" }] } })] }).items).toEqual([]);
    const commented = (login: string) => snapshot({ issues: [issue({ comments: { nodes: [{ id: "x", body: "hi", author: { login }, authorAssociation: "MEMBER" }] } })] }).items[0]!.key;
    expect(commented("robot")).toBe(plain!.key);
    expect(commented("me")).not.toBe(plain!.key);
  });

  test("another repository's answer is an error, not an empty list", () => {
    expect(() => parseWorkSnapshot("{}", WORK)).toThrow("did not return me/app");
    expect(() => parseWorkSnapshot("nope", WORK)).toThrow("could not be read");
  });

  test("the query names only the operator's own work, and sends text without gh's file expansion", () => {
    const args = workQueryArgs({ ...WORK, sources: ["issues"], issueLabel: "keryx" });
    expect(args).toContain('issues=repo:me/app is:issue is:open assignee:@me label:"keryx" sort:updated-desc');
    expect(args).toContain("withPrs=false");
    expect(args.every((arg, i) => arg !== "-F" || args[i + 1]!.startsWith("with"))).toBe(true);
  });

  test("each state of the work is tried once; a new head replaces the waiting result", () => {
    const item = snapshot({ prs: [pull(failed)] }).items[0] as PrFixItem;
    const known = (status: string, key: string, head: string) => ({ attempts: {}, proposals: [{ id: "p", kind: "pr-fix" as const, number: 12, key, status, head }] });
    expect(openWork([item], { proposals: [], attempts: {} })).toEqual([{ item, replaces: [] }]);
    expect(openWork([item], known("discarded", item.key, A))).toEqual([]);
    expect(openWork([item], known("pending", "other", A))).toEqual([]);
    expect(openWork([item], known("pending", "other", B))).toEqual([{ item, replaces: ["p"] }]);
    expect(openWork([item], { proposals: [], attempts: { [item.key]: 2 } })).toEqual([]);
  });
});

describe("the work block", () => {
  const action = { dispatch: { permissionMode: "trust" }, grants: { network: "off", tools: ["gh.pr.view", "gh.issue.view"], repos: ["me/app"] } };
  const problems = (work: unknown, extra: Record<string, unknown> = {}) => workConfigProblems(work, { ...action, ...extra }).join("\n");

  test("nothing is allowed unless it was asked for", () => {
    expect(problems({ repo: "me/app", sources: ["prs"] })).toBe("");
    expect(normalizeWorkConfig({ repo: "me/app", sources: ["prs"] } as unknown as WorkConfig)).toMatchObject({ allow: [], maxItems: 3 });
    expect(workPermissionLines([])[0]).toContain("nothing");
    expect(workPermissionLines(["push-fixes"])[0]).toContain("WITHOUT asking you: PUSH");
  });

  test("only the two permissions exist, each with its source", () => {
    expect(problems({ repo: "me/app", sources: ["prs", "reviews"], allow: ["push-fixes", "publish-reviews"] })).toBe("");
    for (const allow of [["merge"], ["open-pr"], ["push-fixes", "push-fixes"], "push-fixes"]) {
      expect(problems({ repo: "me/app", sources: ["prs"], allow })).toContain("nothing else can be allowed");
    }
    expect(problems({ repo: "me/app", sources: ["issues"], allow: ["push-fixes"] })).toContain('needs the "prs" source');
    expect(problems({ repo: "me/app", sources: ["prs"], allow: ["publish-reviews"] })).toContain('needs the "reviews" source');
  });

  test("no network, no ask mode, no other kind of schedule, no unknown field", () => {
    const work = { repo: "me/app", sources: ["prs"] };
    expect(problems(work, { grants: { ...action.grants, network: "full" } })).toContain('must stay "off"');
    expect(problems(work, { dispatch: { permissionMode: "ask" } })).toContain("needs permission mode");
    expect(problems(work, { gate: {} })).toContain("cannot be combined with action.gate");
    expect(problems({ ...work, merge: true })).toContain("unknown field");
    expect(problems({ ...work, sources: ["issues"], issueLabel: 'a" author:x' })).toContain("issueLabel");
  });
});
