// The configuration block of a schedule that WORKS on code: `action.work` on an `agent-task` entry.
//
// Like the digest and the scheduled review, this is not a second scheduler. The block is covered by
// `confirmedHash`, so the repository and the kinds of work are exactly what the operator confirmed.
//
// A run finds work on GitHub and prepares each result locally as a proposal, which the operator publishes
// or discards (`./work-proposals.ts`, `../commands/schedule-proposals.ts`). `allow` names what THIS schedule
// may send without asking (owner decision 2026-12-30: allowed separately for each task). The default is
// nothing. There is no permission for opening a pull request, merging, or pushing to the default branch.
//
// Pure: no I/O.

/** What a run looks for. `prs`: the operator's own open pull requests; `issues`: open issues assigned to them; `reviews`: pull requests that ask for their review. */
export const WORK_SOURCES = ["prs", "issues", "reviews"] as const;
export type WorkSource = (typeof WORK_SOURCES)[number];

/** What one schedule may send to GitHub without asking. `push-fixes`: to the branch of the operator's own pull request; `publish-reviews`: as a Comment. */
export const WORK_PERMISSIONS = ["push-fixes", "publish-reviews"] as const;
export type WorkPermission = (typeof WORK_PERMISSIONS)[number];

export const WORK_DEFAULT_MAX_ITEMS = 3;
export const WORK_MAX_ITEMS = 10;
/** Per item. A fix that runs the project's tests needs longer than a report. */
export const WORK_DEFAULT_MAX_SECONDS = 1800;

/**
 * Granting these pins the `gh` binary keryx itself uses. The working agent does not get them: their answer is
 * external content, and after it an unattended turn may not write a file or run a command any more, so an agent
 * that looked up its own pull request could no longer fix it. What GitHub says is in its prompt instead.
 */
export const WORK_TOOL_IDS: readonly string[] = ["gh.pr.view", "gh.issue.view"];

export interface WorkConfig {
  /** `owner/name`; the project's own checkout must be a clone of it. */
  readonly repo: string;
  readonly sources: readonly WorkSource[];
  /** Only issues that carry this label. */
  readonly issueLabel?: string;
  /** How many items one run works on. */
  readonly maxItems: number;
  /** Empty: every push and every review waits for the operator. */
  readonly allow: readonly WorkPermission[];
}

const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
/** No quote, backslash or control character: the label goes into a GitHub search query between quotes. */
const LABEL = /^[^"\\\p{Cc}\p{Cf}]{1,50}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every problem with a raw `action.work` block; empty means valid. `undefined` (no block) is valid. */
export function workConfigProblems(raw: unknown, action: Readonly<Record<string, unknown>>): string[] {
  if (raw === undefined) return [];
  if (!isRecord(raw)) return ["action.work: must be an object { repo, sources, issueLabel?, maxItems?, allow? }"];
  const problems: string[] = [];
  const known = new Set(["repo", "sources", "issueLabel", "maxItems", "allow"]);
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) problems.push(`action.work.${key}: unknown field (known: ${[...known].join(", ")})`);
  }
  const repo = raw["repo"];
  if (typeof repo !== "string" || !REPO.test(repo)) problems.push("action.work.repo: must be one repository, owner/name");
  const sources = raw["sources"];
  if (!Array.isArray(sources) || sources.length === 0 || new Set(sources).size !== sources.length ||
      sources.some((source) => !(WORK_SOURCES as readonly unknown[]).includes(source))) {
    problems.push(`action.work.sources: must list one or more of ${WORK_SOURCES.join(", ")}, each once`);
  }
  const label = raw["issueLabel"];
  if (label !== undefined) {
    if (typeof label !== "string" || !LABEL.test(label)) problems.push("action.work.issueLabel: must be 1-50 characters without quotes, backslashes or control characters");
    if (Array.isArray(sources) && !sources.includes("issues")) problems.push('action.work.issueLabel: only used with the "issues" source');
  }
  const max = raw["maxItems"];
  if (max !== undefined && !(Number.isSafeInteger(max) && (max as number) >= 1 && (max as number) <= WORK_MAX_ITEMS)) {
    problems.push(`action.work.maxItems: must be an integer from 1 to ${WORK_MAX_ITEMS}`);
  }
  const allow = raw["allow"];
  if (allow !== undefined) {
    if (!Array.isArray(allow) || new Set(allow).size !== allow.length || allow.some((entry) => !(WORK_PERMISSIONS as readonly unknown[]).includes(entry))) {
      problems.push(`action.work.allow: may list ${WORK_PERMISSIONS.join(" and ")}, each once; nothing else can be allowed`);
    } else if (Array.isArray(sources)) {
      if (allow.includes("push-fixes") && !sources.includes("prs")) problems.push('action.work.allow: "push-fixes" needs the "prs" source');
      if (allow.includes("publish-reviews") && !sources.includes("reviews")) problems.push('action.work.allow: "publish-reviews" needs the "reviews" source');
    }
  }
  for (const other of ["digest", "review", "gate"]) {
    if (action[other] !== undefined) problems.push(`action.work: cannot be combined with action.${other}`);
  }
  const dispatch = action["dispatch"];
  if (isRecord(dispatch) && dispatch["permissionMode"] !== "trust" && dispatch["permissionMode"] !== "auto") {
    problems.push('action.work: needs permission mode "trust" or "auto" — in "ask" every edit is denied, because nobody answers an unattended run');
  }
  const grants = action["grants"];
  if (isRecord(grants)) {
    // The agent reads issues and comments other people wrote. With a network it could send the code somewhere.
    if ((grants["network"] ?? "off") !== "off") problems.push('action.work: the sandbox network must stay "off" — the agent reads text other people wrote');
    const tools = Array.isArray(grants["tools"]) ? grants["tools"] : [];
    if (WORK_TOOL_IDS.some((id) => !tools.includes(id))) problems.push(`action.work: needs the read-only tools ${WORK_TOOL_IDS.join(", ")}`);
    const repos = Array.isArray(grants["repos"]) ? grants["repos"] : [];
    if (typeof repo === "string" && !repos.includes(repo)) problems.push(`action.work.repo: ${repo} must be in action.grants.repos`);
  }
  return problems;
}

/** Fill the defaults of a (validated) block. */
export function normalizeWorkConfig(raw: WorkConfig): WorkConfig {
  return {
    repo: raw.repo,
    sources: [...raw.sources],
    ...(raw.issueLabel !== undefined ? { issueLabel: raw.issueLabel } : {}),
    maxItems: raw.maxItems ?? WORK_DEFAULT_MAX_ITEMS,
    allow: [...(raw.allow ?? [])],
  };
}

/** The card's lines for a working schedule: what it looks for, and what it can never do. */
export function workCardLines(work: WorkConfig): string[] {
  const what: Record<WorkSource, string> = {
    prs: "your open pull requests (merge conflicts, failed CI, review comments from people with write access)",
    issues: `open issues assigned to you${work.issueLabel !== undefined ? ` with the label "${work.issueLabel}"` : ""}`,
    reviews: "pull requests that ask for your review",
  };
  return [
    `work: ${work.repo} — ${work.sources.map((source) => what[source]).join("; ")}; at most ${work.maxItems} item(s) a run`,
    "  each fix is made in its own checkout and kept on a local branch; each review is kept as a draft",
  ];
}

/** The card's lines for what this schedule may send by itself. Always shown, also when it is nothing. */
export function workPermissionLines(allow: readonly WorkPermission[]): string[] {
  const meaning: Record<WorkPermission, string> = {
    "push-fixes": "PUSH a fix to the branch of your own pull request",
    "publish-reviews": "PUBLISH a finished review, as a comment, in your name",
  };
  return [
    allow.length === 0
      ? "sends without asking you: nothing — every push and every review waits for your confirmation (keryx schedule proposals)"
      : `sends WITHOUT asking you: ${allow.map((entry) => meaning[entry]).join("; ")}. Everything else waits for your confirmation (keryx schedule proposals)`,
    "  never, whatever is allowed: merge, push to the default branch, or open a pull request without your confirmation",
  ];
}
