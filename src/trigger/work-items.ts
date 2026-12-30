// What a working schedule (`action.work`) should do next, decided from one GitHub answer.
//
// Finding work costs no model call. Each item carries a KEY that changes only when there is something
// new to do: a new head, a new comment, an edited issue. An item whose key was already proposed, or
// already failed twice, is not picked again, so a schedule that fires every ten minutes does not redo
// the same work all day.
//
// Pure: the GraphQL text, its parsing and the choice. The request itself is the dispatcher's.

import { createHash } from "node:crypto";
import type { WorkConfig } from "./work-config";

export const WORK_MAX_ATTEMPTS = 2;

const FULL_SHA = /^[0-9a-f]{40}$/;
/**
 * Who may ask for a change through a comment. Anyone can comment on a public repository. A member or a
 * collaborator may still have read access only, so `mayAsk` checks the permission itself afterwards.
 */
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

export interface FeedbackNote {
  readonly id: string;
  readonly author: string;
  readonly body: string;
  readonly path?: string;
  readonly line?: number;
}

export interface PrFixItem {
  readonly kind: "pr-fix";
  readonly key: string;
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly url: string;
  readonly head: string;
  readonly headBranch: string;
  readonly base: string;
  readonly baseBranch: string;
  readonly conflict: boolean;
  readonly ci: boolean;
  readonly feedback: readonly FeedbackNote[];
}

export interface IssueFixItem {
  readonly kind: "issue-fix";
  readonly key: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly body: string;
  readonly author: string;
  readonly comments: readonly { readonly author: string; readonly body: string }[];
  /** The default branch and its tip: what the fix starts from. */
  readonly base: string;
  readonly baseBranch: string;
}

export interface ReviewItem {
  readonly kind: "review";
  readonly key: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly head: string;
}

export type WorkItem = PrFixItem | IssueFixItem | ReviewItem;

export interface WorkSnapshot {
  readonly login: string;
  readonly userId: number | undefined;
  readonly defaultBranch: string;
  readonly items: readonly WorkItem[];
}

/** One request for everything a run looks for. A source the schedule does not have is skipped by its `@include`. */
export const WORK_QUERY = `query($owner:String!,$name:String!,$prs:String!,$issues:String!,$reviews:String!,$withPrs:Boolean!,$withIssues:Boolean!,$withReviews:Boolean!) {
  viewer { login databaseId }
  repository(owner:$owner,name:$name) { nameWithOwner defaultBranchRef { name target { oid } } }
  prs: search(query:$prs,type:ISSUE,first:30) @include(if:$withPrs) { nodes { ... on PullRequest {
    number title body url state isCrossRepository headRefName headRefOid baseRefName baseRefOid mergeable author { login }
    commits(last:1) { nodes { commit { statusCheckRollup { state } } } }
    reviewThreads(first:50) { nodes { id isResolved isOutdated path line comments(first:1) { totalCount nodes { author { login } } } last: comments(last:1) { nodes { id body author { login } authorAssociation } } } }
    reviews(last:20) { nodes { id state body author { login } authorAssociation commit { oid } } }
  } } }
  issues: search(query:$issues,type:ISSUE,first:30) @include(if:$withIssues) { nodes { ... on Issue {
    number title url state body author { login }
    comments(last:20) { nodes { id body author { login } authorAssociation } }
    closedByPullRequestsReferences(first:10,includeClosedPrs:false) { nodes { state } }
  } } }
  reviews: search(query:$reviews,type:ISSUE,first:30) @include(if:$withReviews) { nodes { ... on PullRequest {
    number title url state headRefOid author { login }
  } } }
}`;

/** `gh api graphql` arguments for one schedule's work. */
export function workQueryArgs(work: WorkConfig): string[] {
  const [owner, name] = work.repo.split("/") as [string, string];
  const text: Record<string, string> = {
    query: WORK_QUERY,
    owner,
    name,
    prs: `repo:${work.repo} is:pr is:open author:@me sort:updated-desc`,
    issues: `repo:${work.repo} is:issue is:open assignee:@me${work.issueLabel !== undefined ? ` label:"${work.issueLabel}"` : ""} sort:updated-desc`,
    reviews: `repo:${work.repo} is:pr is:open draft:false review-requested:@me sort:updated-desc`,
  };
  const flags = { withPrs: work.sources.includes("prs"), withIssues: work.sources.includes("issues"), withReviews: work.sources.includes("reviews") };
  return [
    "api", "graphql", "--hostname", "github.com",
    // `-f` sends the value as it is; `-F` would read a file for a value that starts with `@`.
    ...Object.entries(text).flatMap(([key, value]) => ["-f", `${key}=${value}`]),
    ...Object.entries(flags).flatMap(([key, value]) => ["-F", `${key}=${value}`]),
  ];
}

type Raw = Record<string, unknown>;
const rec = (value: unknown): Raw => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : {});
const nodes = (value: unknown): Raw[] => {
  const list = rec(value)["nodes"];
  return Array.isArray(list) ? list.map(rec) : [];
};
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const login = (value: unknown): string => text(rec(value)["login"]);
const same = (a: string, b: string): boolean => a.length > 0 && a.toLowerCase() === b.toLowerCase();
const digest = (parts: readonly string[]): string => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);

function feedbackOf(pr: Raw, viewer: string, counts: (note: FeedbackNote) => boolean, head: string): FeedbackNote[] {
  const notes: FeedbackNote[] = [];
  for (const thread of nodes(pr["reviewThreads"])) {
    const last = nodes(thread["last"])[0];
    if (last === undefined || thread["isResolved"] === true || thread["isOutdated"] === true) continue;
    const author = login(last["author"]);
    // The operator's own last word in someone else's thread is an answer. In a thread they opened and nobody
    // answered it is a request: a person who works alone reviews their own pull request this way.
    const opened = rec(thread["comments"]);
    if (same(author, viewer) && !(opened["totalCount"] === 1 && same(login(nodes(opened)[0]?.["author"]), viewer))) continue;
    if (!TRUSTED.has(text(last["authorAssociation"])) || text(last["body"]).trim() === "") continue;
    const line = thread["line"];
    notes.push({ id: text(last["id"]), author, body: text(last["body"]).slice(0, 8000), path: text(thread["path"]), ...(typeof line === "number" ? { line } : {}) });
  }
  for (const review of nodes(pr["reviews"])) {
    const state = text(review["state"]);
    // A review of an earlier commit may be answered already; only the current head's is certainly open.
    if ((state !== "CHANGES_REQUESTED" && state !== "COMMENTED") || text(rec(review["commit"])["oid"]) !== head) continue;
    if (!TRUSTED.has(text(review["authorAssociation"])) || text(review["body"]).trim() === "") continue;
    notes.push({ id: text(review["id"]), author: login(review["author"]), body: text(review["body"]).slice(0, 8000) });
  }
  return notes.filter(counts).slice(0, 20);
}

function prItem(pr: Raw, viewer: string, defaultBranch: string, counts: (note: FeedbackNote) => boolean): PrFixItem | undefined {
  const number = pr["number"];
  const head = text(pr["headRefOid"]);
  const base = text(pr["baseRefOid"]);
  const headBranch = text(pr["headRefName"]);
  const baseBranch = text(pr["baseRefName"]);
  if (typeof number !== "number" || pr["state"] !== "OPEN" || !same(login(pr["author"]), viewer) || pr["isCrossRepository"] !== false) return undefined;
  if (!FULL_SHA.test(head) || !FULL_SHA.test(base) || headBranch === "" || headBranch === defaultBranch || headBranch === baseBranch) return undefined;
  const conflict = pr["mergeable"] === "CONFLICTING";
  const rollup = text(rec(rec(nodes(pr["commits"])[0]?.["commit"])["statusCheckRollup"])["state"]);
  // A conflict is resolved alone: until then CI and the comments are about code that will change.
  const ci = !conflict && (rollup === "FAILURE" || rollup === "ERROR");
  const feedback = conflict ? [] : feedbackOf(pr, viewer, counts, head);
  if (!conflict && !ci && feedback.length === 0) return undefined;
  const causes = [...(conflict ? ["conflict"] : []), ...(ci ? ["ci"] : []), ...feedback.map((note) => note.id)];
  return {
    kind: "pr-fix", key: `pr-fix:${number}:${head}:${digest(causes)}`,
    number, title: text(pr["title"]), body: text(pr["body"]).slice(0, 16_000), url: text(pr["url"]), head, headBranch, base, baseBranch, conflict, ci, feedback,
  };
}

function issueItem(issue: Raw, viewer: string, defaultBranch: string, tip: string): IssueFixItem | undefined {
  const number = issue["number"];
  if (typeof number !== "number" || issue["state"] !== "OPEN" || !FULL_SHA.test(tip)) return undefined;
  if (nodes(issue["closedByPullRequestsReferences"]).some((pr) => pr["state"] === "OPEN")) return undefined;
  const body = text(issue["body"]);
  const comments = nodes(issue["comments"]).filter((comment) => TRUSTED.has(text(comment["authorAssociation"])));
  // Only the issue's own text and the operator's comments make it new work; a bot's comment does not.
  const own = comments.filter((comment) => same(login(comment["author"]), viewer)).map((comment) => text(comment["id"]));
  return {
    kind: "issue-fix", key: `issue-fix:${number}:${digest([text(issue["title"]), body, ...own])}`,
    number, title: text(issue["title"]), url: text(issue["url"]), body: body.slice(0, 16_000), author: login(issue["author"]),
    comments: comments.map((comment) => ({ author: login(comment["author"]), body: text(comment["body"]).slice(0, 4000) })),
    base: tip, baseBranch: defaultBranch,
  };
}

function reviewItem(pr: Raw, viewer: string): ReviewItem | undefined {
  const number = pr["number"];
  const head = text(pr["headRefOid"]);
  if (typeof number !== "number" || pr["state"] !== "OPEN" || !FULL_SHA.test(head) || same(login(pr["author"]), viewer)) return undefined;
  return { kind: "review", key: `review:${number}:${head}`, number, title: text(pr["title"]), url: text(pr["url"]), head };
}

/**
 * GitHub works out conflicts only when somebody asks, and answers UNKNOWN until it has. After a push to the base
 * branch every open pull request is in that state, so one question alone would miss its conflict.
 */
export function conflictsUnknown(output: string): boolean {
  try {
    return nodes(rec(rec(JSON.parse(output))["data"])["prs"]).some((pr) => pr["mergeable"] === "UNKNOWN");
  } catch {
    return false; // parseWorkSnapshot reports an answer that cannot be read
  }
}

/**
 * Read `gh api graphql` output. Throws with a reason when it is not the answer asked for.
 * `mayAsk`: whether this account may start work with a comment; the dispatcher asks GitHub for its permission.
 * `answered`: comments a published fix already answered. Their threads stay open on GitHub until a person
 * resolves them, and each push makes a new head, so without this one comment would be fixed forever.
 */
export function parseWorkSnapshot(output: string, work: WorkConfig, answered: ReadonlySet<string> = new Set(), mayAsk: (login: string) => boolean = () => true): WorkSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error("GitHub's answer could not be read");
  }
  const data = rec(rec(parsed)["data"]);
  const viewer = rec(data["viewer"]);
  const repository = rec(data["repository"]);
  const branch = rec(repository["defaultBranchRef"]);
  const defaultBranch = text(branch["name"]);
  const me = text(viewer["login"]);
  if (me === "" || defaultBranch === "" || !same(text(repository["nameWithOwner"]), work.repo)) {
    throw new Error(`GitHub did not return ${work.repo} with its default branch; it may have been renamed, or this account cannot read it`);
  }
  const tip = text(rec(branch["target"])["oid"]);
  const expected = (item: WorkItem | undefined): item is WorkItem =>
    item !== undefined && item.url.toLowerCase() === `https://github.com/${work.repo}/${item.kind === "issue-fix" ? "issues" : "pull"}/${item.number}`.toLowerCase();
  return {
    login: me,
    userId: typeof viewer["databaseId"] === "number" ? viewer["databaseId"] : undefined,
    defaultBranch,
    items: [
      ...nodes(data["prs"]).map((pr) => prItem(pr, me, defaultBranch, (note) => !answered.has(note.id) && (same(note.author, me) || mayAsk(note.author)))),
      ...nodes(data["reviews"]).map((pr) => reviewItem(pr, me)),
      ...nodes(data["issues"]).map((issue) => issueItem(issue, me, defaultBranch, tip)),
    ].filter(expected),
  };
}

/** What is already known about earlier work: enough of a proposal to decide, and how often each key failed. */
export interface KnownWork {
  readonly proposals: readonly { readonly id: string; readonly kind: WorkItem["kind"]; readonly number: number; readonly key: string; readonly status: string; readonly head: string | undefined }[];
  readonly attempts: Readonly<Record<string, number>>;
}

/** One item to work on, and the waiting proposals it replaces because the pull request moved on. */
export interface OpenWork {
  readonly item: WorkItem;
  readonly replaces: readonly string[];
}

/** The items nothing has been done about yet, in the order found. */
export function openWork(items: readonly WorkItem[], known: KnownWork): OpenWork[] {
  const open: OpenWork[] = [];
  for (const item of items) {
    const earlier = known.proposals.filter((proposal) => proposal.kind === item.kind && proposal.number === item.number);
    if (earlier.some((proposal) => proposal.key === item.key) || (known.attempts[item.key] ?? 0) >= WORK_MAX_ATTEMPTS) continue;
    const waiting = earlier.filter((proposal) => proposal.status === "pending");
    // One result per subject waits at a time, unless the pull request has a new head: then the old one is no use.
    if (waiting.some((proposal) => item.kind === "issue-fix" || proposal.head === item.head)) continue;
    open.push({ item, replaces: waiting.map((proposal) => proposal.id) });
  }
  return open;
}
