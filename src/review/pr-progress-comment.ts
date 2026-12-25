/**
 * Live GitHub PR progress comments for managed reviews (KER-18).
 *
 * One issue comment per pull request: heading carries status, stage/findings sit
 * under a collapsible `<details>` block. Comment id is persisted PR-keyed under
 * `.metaproject/reviews/pr-progress/` and recovered via a hidden
 * `<!-- keryx:progress -->` marker when local state is missing.
 *
 * Own GitHub port (GET / POST / PATCH). Do not fold edits into `pr-comments.ts`
 * — that module's allow-list deliberately forbids PATCH so reply traffic cannot
 * edit or resolve threads.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic, withFileLock } from "../lib/fs";
import { terminalSafe } from "../lib/terminal-safe";
import { publicReviewText } from "./desk-public-text";
import { projectGithubEnvironment } from "./project-github-env";
import { pullRequestOf } from "./prior-round";
import { parseGhJson } from "./pr-comments";

// ---------------------------------------------------------------------------
// Status + snapshot
// ---------------------------------------------------------------------------

export const PROGRESS_STATUSES = ["started", "in_progress", "completed", "partial", "failed", "cancelled"] as const;
export type ProgressStatus = (typeof PROGRESS_STATUSES)[number];
/** A status after which the run is over: the comment says how it ended. */
export type ProgressTerminalStatus = "completed" | "partial" | "failed" | "cancelled";

export const PROGRESS_STATUS_LABELS: Record<ProgressStatus, string> = {
  started: "started",
  in_progress: "in progress",
  completed: "completed",
  partial: "partial",
  failed: "failed",
  cancelled: "cancelled",
};

export function isTerminalProgressStatus(status: ProgressStatus): status is ProgressTerminalStatus {
  return status === "completed" || status === "partial" || status === "failed" || status === "cancelled";
}

export type ProgressFinding = {
  severity: string;
  summary: string;
};

/** Structured, already-public-safe inputs. Never feed raw tool dumps here. */
export type ProgressSnapshot = {
  status: ProgressStatus;
  /** Public-safe stage label (role catalog names, wave counts — no paths). */
  stageLabel: string;
  findings: ProgressFinding[];
  headSha?: string;
  reviewId: string;
};

export const PROGRESS_STATE_VERSION = 1;
export const PROGRESS_MARKER_VERSION = 1;
export const MAX_PROGRESS_FINDINGS = 8;
/** Default throttle between non-terminal progress PATCHes (design: 30–60s). */
export const DEFAULT_PROGRESS_COMMENT_INTERVAL_MS = 45_000;

export type ProgressCommentState = {
  schemaVersion: typeof PROGRESS_STATE_VERSION;
  repo: string;
  number: number;
  commentId: number | null;
  htmlUrl: string | null;
  status: ProgressStatus | null;
  reviewId: string | null;
  /** Relative package path only when known; never posted to GitHub. */
  packageDir: string | null;
  updatedAt: string | null;
  /** Throttle key of the last write (the stage without its changing detail). */
  stageLabel: string | null;
  headSha: string | null;
  /** Soft-skip reason (403 / no token / fork). Cleared on a successful write. */
  skipReason: string | null;
  /** True after an uncertain create until marker recovery decides. */
  uncertainCreate: boolean;
};

export type ProgressMarker = {
  v: typeof PROGRESS_MARKER_VERSION;
  repo: string;
  number: number;
  reviewId: string;
};

// ---------------------------------------------------------------------------
// GitHub port (own allow-list — includes PATCH)
// ---------------------------------------------------------------------------

export type ProgressGitHubMethod = "GET" | "POST" | "PATCH";

export type ProgressGitHubRequest = {
  method: ProgressGitHubMethod;
  /** API path with no leading slash. */
  path: string;
  body?: unknown;
};

export type ProgressGitHubPort = {
  request(request: ProgressGitHubRequest): Promise<unknown>;
};

export type ProgressGitHubError = Error & {
  status?: number;
  uncertain?: boolean;
};

const ALLOWED_PROGRESS_READS: readonly RegExp[] = [
  /^repos\/[^/]+\/[^/]+\/issues\/\d+\/comments(\?[^\s]*)?$/,
  /^repos\/[^/]+\/[^/]+\/issues\/comments\/\d+$/,
];

const ALLOWED_PROGRESS_WRITES: readonly RegExp[] = [
  /^repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/,
  /^repos\/[^/]+\/[^/]+\/issues\/comments\/\d+$/,
];

export function guardProgressGitHubRequest(request: ProgressGitHubRequest): void {
  const allowed =
    request.method === "GET"
      ? ALLOWED_PROGRESS_READS
      : request.method === "POST" || request.method === "PATCH"
        ? ALLOWED_PROGRESS_WRITES
        : [];
  if (allowed.some((pattern) => pattern.test(request.path))) return;
  throw new Error(
    `Refusing a GitHub ${request.method} to \`${request.path}\`: progress comments may only read issue comments ` +
      `and create/update an issue comment. Resolving, deleting, and GraphQL stay unreachable here.`,
  );
}

export async function callProgressGitHub(
  port: ProgressGitHubPort,
  request: ProgressGitHubRequest,
): Promise<unknown> {
  guardProgressGitHubRequest(request);
  return port.request(request);
}

type GhSpawn = (
  argv: string[],
  stdin?: string,
) => Promise<{ stdout: string; stderr: string; exitCode: number }>;

function httpStatusFromStderr(stderr: string): number | undefined {
  const match = /\(HTTP (\d{3})\)/.exec(stderr);
  return match ? Number(match[1]) : undefined;
}

function progressError(message: string, status?: number, uncertain?: boolean): ProgressGitHubError {
  const error = new Error(message) as ProgressGitHubError;
  if (status !== undefined) error.status = status;
  if (uncertain === true) error.uncertain = true;
  return error;
}

async function defaultGhSpawn(
  argv: string[],
  stdin?: string,
  env?: NodeJS.ProcessEnv,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const proc = Bun.spawn(argv, {
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
    ...(env === undefined ? {} : { env: env as Record<string, string> }),
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
}

/** Live adapter: `gh api` with GET / POST / PATCH. No logic beyond parsing. */
export function createProgressGhPort(
  spawn: GhSpawn = (argv, stdin) => defaultGhSpawn(argv, stdin),
): ProgressGitHubPort {
  return {
    async request(request: ProgressGitHubRequest): Promise<unknown> {
      guardProgressGitHubRequest(request);
      const argv =
        request.method === "GET"
          ? ["gh", "api", "--paginate", request.path]
          : ["gh", "api", "--method", request.method, request.path, "--input", "-"];
      let result: { stdout: string; stderr: string; exitCode: number };
      try {
        result = await spawn(
          argv,
          request.method === "GET" ? undefined : JSON.stringify(request.body ?? {}),
        );
      } catch (error) {
        throw progressError(error instanceof Error ? error.message : String(error));
      }
      if (result.exitCode !== 0) {
        const status = httpStatusFromStderr(result.stderr);
        const detail = result.stderr.trim() || `gh exited ${result.exitCode}`;
        // 4xx from GitHub is certain; anything else may have landed.
        const uncertain = status === undefined || status < 400 || status >= 500;
        throw progressError(detail, status, uncertain && request.method !== "GET");
      }
      return parseGhJson(result.stdout);
    },
  };
}

/** Port bound to the project's selected GitHub account when one is set. */
export async function createProjectProgressGhPort(cwd: string): Promise<ProgressGitHubPort> {
  const env = await projectGithubEnvironment(cwd);
  return createProgressGhPort((argv, stdin) => defaultGhSpawn(argv, stdin, env));
}

export type ProgressFixturePort = ProgressGitHubPort & {
  readonly calls: readonly ProgressGitHubRequest[];
  readonly writes: readonly ProgressGitHubRequest[];
  /** Mutable comment store keyed by id for PATCH/GET-by-id. */
  readonly comments: Map<number, { id: number; body: string; html_url: string }>;
};

/** Offline port for tests: in-memory issue comments with create + patch. */
export function createProgressFixturePort(
  initial: Array<{ id: number; body: string; html_url?: string }> = [],
  options: { postUrlPrefix?: string; fail?: Partial<Record<ProgressGitHubMethod, number>> } = {},
): ProgressFixturePort {
  const calls: ProgressGitHubRequest[] = [];
  const writes: ProgressGitHubRequest[] = [];
  const comments = new Map(
    initial.map((entry) => [
      entry.id,
      { id: entry.id, body: entry.body, html_url: entry.html_url ?? `https://github.com/fixture/pull/1#issuecomment-${entry.id}` },
    ]),
  );
  let nextId = Math.max(0, ...comments.keys()) + 1;
  const prefix = options.postUrlPrefix ?? "https://github.com/fixture/pull/1#issuecomment-";

  return {
    get calls() {
      return calls;
    },
    get writes() {
      return writes;
    },
    get comments() {
      return comments;
    },
    async request(request: ProgressGitHubRequest): Promise<unknown> {
      calls.push(request);
      guardProgressGitHubRequest(request);
      if (request.method !== "GET") writes.push(request);
      const failStatus = options.fail?.[request.method];
      if (failStatus !== undefined) {
        throw progressError(`fixture HTTP ${failStatus}`, failStatus, false);
      }
      if (request.method === "GET") {
        const byId = /^repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+)$/.exec(request.path);
        if (byId) {
          const comment = comments.get(Number(byId[1]));
          if (!comment) throw progressError("Not Found", 404, false);
          return comment;
        }
        return [...comments.values()];
      }
      if (request.method === "POST") {
        const body = String((request.body as { body?: unknown } | undefined)?.body ?? "");
        const id = nextId++;
        const row = { id, body, html_url: `${prefix}${id}` };
        comments.set(id, row);
        return row;
      }
      const patchId = /^repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+)$/.exec(request.path);
      if (!patchId) throw progressError(`unexpected PATCH path ${request.path}`);
      const id = Number(patchId[1]);
      const existing = comments.get(id);
      if (!existing) throw progressError("Not Found", 404, false);
      const body = String((request.body as { body?: unknown } | undefined)?.body ?? existing.body);
      const row = { ...existing, body };
      comments.set(id, row);
      return row;
    },
  };
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

export function prProgressStatePath(cwd: string, repo: string, number: number): string {
  return path.join(cwd, ".metaproject", "reviews", "pr-progress", `${repo.replace(/\//g, "__")}__${number}.json`);
}

export function emptyProgressCommentState(repo: string, number: number): ProgressCommentState {
  return {
    schemaVersion: PROGRESS_STATE_VERSION,
    repo,
    number,
    commentId: null,
    htmlUrl: null,
    status: null,
    reviewId: null,
    packageDir: null,
    updatedAt: null,
    stageLabel: null,
    headSha: null,
    skipReason: null,
    uncertainCreate: false,
  };
}

export async function readProgressCommentState(
  cwd: string,
  repo: string,
  number: number,
): Promise<ProgressCommentState> {
  const file = prProgressStatePath(cwd, repo, number);
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as Partial<ProgressCommentState>;
    return {
      ...emptyProgressCommentState(repo, number),
      ...parsed,
      commentId: typeof parsed.commentId === "number" ? parsed.commentId : null,
      htmlUrl: typeof parsed.htmlUrl === "string" ? parsed.htmlUrl : null,
      status: isProgressStatus(parsed.status) ? parsed.status : null,
      reviewId: typeof parsed.reviewId === "string" ? parsed.reviewId : null,
      packageDir: typeof parsed.packageDir === "string" ? parsed.packageDir : null,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : null,
      stageLabel: typeof parsed.stageLabel === "string" ? parsed.stageLabel : null,
      headSha: typeof parsed.headSha === "string" ? parsed.headSha : null,
      skipReason: typeof parsed.skipReason === "string" ? parsed.skipReason : null,
      uncertainCreate: parsed.uncertainCreate === true,
    };
  } catch {
    return emptyProgressCommentState(repo, number);
  }
}

export async function writeProgressCommentState(cwd: string, state: ProgressCommentState): Promise<void> {
  await writeFileAtomic(prProgressStatePath(cwd, state.repo, state.number), `${JSON.stringify(state, null, 2)}\n`);
}

async function withProgressStateLock<T>(
  cwd: string,
  repo: string,
  number: number,
  run: () => Promise<T>,
): Promise<T> {
  const lock = path.join(
    cwd,
    ".metaproject",
    "data",
    "review-write-locks",
    `pr-progress-${repo.replace(/\//g, "__")}-${number}`,
  );
  return withFileLock(lock, run, { timeoutMs: 15_000 });
}

// ---------------------------------------------------------------------------
// Marker + scrub + render
// ---------------------------------------------------------------------------

const PROGRESS_MARKER = /<!-- keryx:progress (\{.*?\}) -->/g;
const METAPROJECT_PATH = /\.metaproject\//i;
const ABSOLUTE_PATH = /(?:^|[\s`"'(])(?:\/(?:Users|home|var|tmp|private|opt|root)\/|\w:\\)/;
const PACKAGE_ID_HINT = /\b20\d{2}-\d{2}-\d{2}-review-[a-z0-9._/-]+\b/i;

export function isProgressStatus(value: unknown): value is ProgressStatus {
  return typeof value === "string" && (PROGRESS_STATUSES as readonly string[]).includes(value);
}

export function renderProgressMarker(marker: ProgressMarker): string {
  const json = JSON.stringify(marker).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
  return `<!-- keryx:progress ${json} -->`;
}

export function parseProgressMarkers(body: string): ProgressMarker[] {
  const markers: ProgressMarker[] = [];
  for (const match of body.matchAll(PROGRESS_MARKER)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(match[1]!);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    const raw = parsed as Record<string, unknown>;
    if (raw.v !== PROGRESS_MARKER_VERSION) continue;
    if (typeof raw.repo !== "string" || !/^[^/\s]+\/[^/\s]+$/.test(raw.repo)) continue;
    if (typeof raw.number !== "number" || !Number.isInteger(raw.number) || raw.number < 1) continue;
    if (typeof raw.reviewId !== "string" || raw.reviewId === "") continue;
    markers.push({ v: PROGRESS_MARKER_VERSION, repo: raw.repo, number: raw.number, reviewId: raw.reviewId });
  }
  return markers;
}

/** True when text still looks like an internal path / package id after public scrub. */
export function looksInternalProgressText(value: string): boolean {
  return METAPROJECT_PATH.test(value) || ABSOLUTE_PATH.test(value) || PACKAGE_ID_HINT.test(value);
}

export type ScrubbedProgressSnapshot = {
  status: ProgressStatus;
  stageLabel: string;
  findings: ProgressFinding[];
  truncated: number;
  headSha?: string;
  reviewId: string;
  updatedAt: string;
};

/**
 * Build a public-safe snapshot. Stage/findings go through `publicReviewText`;
 * anything that still carries metaproject/absolute/package paths is dropped.
 */
export function scrubProgressSnapshot(
  snapshot: ProgressSnapshot,
  options: { now?: () => string; maxFindings?: number } = {},
): ScrubbedProgressSnapshot | { refuse: string } {
  if (!isProgressStatus(snapshot.status)) return { refuse: "unknown status" };
  if (typeof snapshot.reviewId !== "string" || snapshot.reviewId.trim() === "") {
    return { refuse: "missing reviewId" };
  }
  // Opaque reviewId is allowed in the marker only; never echo package paths.
  if (looksInternalProgressText(snapshot.reviewId) && METAPROJECT_PATH.test(snapshot.reviewId)) {
    return { refuse: "reviewId looks like a metaproject path" };
  }
  const stageRaw = publicReviewText(String(snapshot.stageLabel ?? "").trim() || "starting", 240);
  if (looksInternalProgressText(stageRaw)) return { refuse: "stage label still contains internal paths" };

  const max = options.maxFindings ?? MAX_PROGRESS_FINDINGS;
  const findings: ProgressFinding[] = [];
  let truncated = 0;
  for (const entry of snapshot.findings ?? []) {
    if (!entry || typeof entry.summary !== "string" || !entry.summary.trim()) continue;
    const severity = String(entry.severity ?? "info").trim().toLowerCase();
    const safeSeverity = ["blocker", "major", "minor", "info"].includes(severity) ? severity : "info";
    const summary = publicReviewText(entry.summary.trim(), 240);
    if (!summary || looksInternalProgressText(summary)) {
      truncated += 1;
      continue;
    }
    if (findings.length >= max) {
      truncated += 1;
      continue;
    }
    findings.push({ severity: safeSeverity, summary });
  }

  const head =
    typeof snapshot.headSha === "string" && /^[0-9a-f]{7,64}$/i.test(snapshot.headSha)
      ? snapshot.headSha.toLowerCase().slice(0, 12)
      : undefined;

  return {
    status: snapshot.status,
    stageLabel: stageRaw,
    findings,
    truncated,
    ...(head === undefined ? {} : { headSha: head }),
    reviewId: snapshot.reviewId.trim(),
    updatedAt: (options.now ?? (() => new Date().toISOString()))(),
  };
}

export function renderProgressCommentBody(
  scrubbed: ScrubbedProgressSnapshot,
  marker: ProgressMarker,
): string {
  const label = PROGRESS_STATUS_LABELS[scrubbed.status];
  const findingsBlock =
    scrubbed.findings.length === 0
      ? "_No findings summarised yet._"
      : scrubbed.findings.map((finding) => `- ${finding.severity}: ${finding.summary}`).join("\n") +
        (scrubbed.truncated > 0 ? `\n- _+${scrubbed.truncated} more_` : "");

  const metaBits = [
    `Updated ${scrubbed.updatedAt}`,
    scrubbed.headSha === undefined ? undefined : `head \`${scrubbed.headSha}\``,
  ].filter(Boolean);

  return [
    `## Keryx review — ${label}`,
    "",
    "<details>",
    "<summary>What’s happening now</summary>",
    "",
    `**Stage:** ${scrubbed.stageLabel}`,
    "",
    "**Findings so far**",
    findingsBlock,
    "",
    `_${metaBits.join(" · ")}_`,
    "",
    "</details>",
    "",
    renderProgressMarker(marker),
    "",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Ensure / update
// ---------------------------------------------------------------------------

export type ProgressCommentResult =
  | { ok: true; commentId: number; url?: string; created: boolean }
  | { ok: false; reason: string };

function isSoftSkipStatus(status: number | undefined): boolean {
  return status === 401 || status === 403 || status === 404;
}

function softSkipReason(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const status = (error as ProgressGitHubError).status;
  if (status === 401) return "GitHub authentication failed (401)";
  if (status === 403) return "insufficient permission to write a PR comment (403)";
  if (status === 404) return "pull request or comment not found (404)";
  const message = error.message.toLowerCase();
  if (message.includes("gh is not installed") || message.includes("enoent")) return "gh is not installed";
  if (message.includes("not logged") || message.includes("auth")) return "GitHub not authenticated";
  return undefined;
}

async function listIssueComments(
  port: ProgressGitHubPort,
  repo: string,
  number: number,
): Promise<Array<{ id: number; body: string; html_url?: string; user?: { login?: string } }>> {
  const raw = await callProgressGitHub(port, {
    method: "GET",
    path: `repos/${repo}/issues/${number}/comments?per_page=100`,
  });
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const row = entry as { id?: unknown; body?: unknown; html_url?: unknown; user?: { login?: unknown } };
    if (typeof row.id !== "number" || typeof row.body !== "string") return [];
    return [
      {
        id: row.id,
        body: row.body,
        ...(typeof row.html_url === "string" ? { html_url: row.html_url } : {}),
        ...(row.user && typeof row.user.login === "string" ? { user: { login: row.user.login } } : {}),
      },
    ];
  });
}

async function findProgressCommentByMarker(
  port: ProgressGitHubPort,
  repo: string,
  number: number,
  reviewId?: string,
): Promise<{ id: number; html_url?: string; marker: ProgressMarker } | undefined> {
  const comments = await listIssueComments(port, repo, number);
  for (const comment of [...comments].reverse()) {
    const markers = parseProgressMarkers(comment.body);
    const match = markers.find(
      (marker) =>
        marker.repo.toLowerCase() === repo.toLowerCase() &&
        marker.number === number &&
        (reviewId === undefined || marker.reviewId === reviewId),
    );
    if (match) {
      return {
        id: comment.id,
        marker: match,
        ...(comment.html_url === undefined ? {} : { html_url: comment.html_url }),
      };
    }
  }
  return undefined;
}

function commentIdFromResponse(raw: unknown): { id: number; html_url?: string } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const row = raw as { id?: unknown; html_url?: unknown };
  if (typeof row.id !== "number" || !Number.isSafeInteger(row.id) || row.id <= 0) return undefined;
  return {
    id: row.id,
    ...(typeof row.html_url === "string" ? { html_url: row.html_url } : {}),
  };
}

async function postOrPatch(
  port: ProgressGitHubPort,
  repo: string,
  number: number,
  body: string,
  commentId: number | null,
): Promise<{ id: number; html_url?: string; created: boolean }> {
  if (commentId !== null) {
    try {
      const patched = commentIdFromResponse(
        await callProgressGitHub(port, {
          method: "PATCH",
          path: `repos/${repo}/issues/comments/${commentId}`,
          body: { body },
        }),
      );
      if (patched) return { ...patched, created: false };
    } catch (error) {
      const status = (error as ProgressGitHubError).status;
      if (status !== 404) throw error;
      // Deleted comment: fall through to create.
    }
  }
  const created = commentIdFromResponse(
    await callProgressGitHub(port, {
      method: "POST",
      path: `repos/${repo}/issues/${number}/comments`,
      body: { body },
    }),
  );
  if (!created) throw progressError("create returned no comment id", undefined, true);
  return { ...created, created: true };
}

export type EnsureProgressCommentInput = {
  cwd: string;
  repo: string;
  number: number;
  snapshot: ProgressSnapshot;
  port: ProgressGitHubPort;
  packageDir?: string;
  now?: () => string;
  /** Throttle key stored with this write; defaults to the stage label. */
  stageKey?: string;
  /**
   * Throttle across processes, for callers with no long-lived {@link ProgressCommentThrottle}
   * (CLI stage hooks of a session review): skip when the stored write has the same review,
   * status and stage key and is younger than this. A terminal status already written with the
   * same key is skipped at any age.
   */
  persistentThrottleMs?: number;
  /** Skip when the stored comment belongs to another review id (a newer round owns it). */
  onlyOwnReview?: boolean;
  /** Only update a comment this checkout already posted; never create one. */
  updateOnly?: boolean;
};

/**
 * Create or update the progress comment for a PR. Soft-fails with `ok: false`
 * on auth/permission gaps so the review start path is never aborted.
 */
export async function ensurePrProgressComment(input: EnsureProgressCommentInput): Promise<ProgressCommentResult> {
  const repo = input.repo.trim();
  const number = input.number;
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo) || !Number.isInteger(number) || number < 1) {
    return { ok: false, reason: "invalid repo or pull request number" };
  }

  const scrubbed = scrubProgressSnapshot(input.snapshot, {
    ...(input.now === undefined ? {} : { now: input.now }),
  });
  if ("refuse" in scrubbed) return { ok: false, reason: scrubbed.refuse };

  const marker: ProgressMarker = {
    v: PROGRESS_MARKER_VERSION,
    repo,
    number,
    reviewId: scrubbed.reviewId,
  };
  const body = renderProgressCommentBody(scrubbed, marker);
  const stageKey = input.stageKey ?? scrubbed.stageLabel;

  return withProgressStateLock(input.cwd, repo, number, async () => {
    let state = await readProgressCommentState(input.cwd, repo, number);
    if (state.skipReason && (state.skipReason.includes("403") || state.skipReason.includes("401"))) {
      // Durable soft-skip: do not hammer the API every tick.
      return { ok: false, reason: state.skipReason };
    }
    if (input.updateOnly === true && state.commentId === null && !state.uncertainCreate) {
      return { ok: false, reason: "no progress comment to update" };
    }
    if (input.onlyOwnReview === true && state.reviewId !== null && state.reviewId !== scrubbed.reviewId) {
      return { ok: false, reason: "the progress comment belongs to another review" };
    }
    if (
      input.persistentThrottleMs !== undefined &&
      state.commentId !== null &&
      state.reviewId === scrubbed.reviewId &&
      state.status === scrubbed.status &&
      state.stageLabel === stageKey
    ) {
      const age = Date.parse(scrubbed.updatedAt) - Date.parse(state.updatedAt ?? "");
      if (isTerminalProgressStatus(scrubbed.status) || (Number.isFinite(age) && age >= 0 && age < input.persistentThrottleMs)) {
        return { ok: false, reason: "throttled" };
      }
    }

    let commentId = state.commentId;

    if (commentId === null || state.uncertainCreate) {
      try {
        const recovered = await findProgressCommentByMarker(
          input.port,
          repo,
          number,
          state.uncertainCreate ? scrubbed.reviewId : undefined,
        );
        if (recovered) {
          commentId = recovered.id;
          state = {
            ...state,
            commentId: recovered.id,
            htmlUrl: recovered.html_url ?? state.htmlUrl,
            uncertainCreate: false,
          };
        } else if (state.uncertainCreate) {
          // No marker found after an uncertain create — safe to create once.
          state = { ...state, uncertainCreate: false };
        }
      } catch (error) {
        const reason = softSkipReason(error) ?? (error instanceof Error ? error.message : String(error));
        if (isSoftSkipStatus((error as ProgressGitHubError).status) || softSkipReason(error)) {
          await writeProgressCommentState(input.cwd, {
            ...state,
            skipReason: reason,
            updatedAt: scrubbed.updatedAt,
          });
          return { ok: false, reason };
        }
        // Marker search failed for another reason; fall through and try create/patch.
      }
    }

    try {
      const posted = await postOrPatch(input.port, repo, number, body, commentId);
      const next: ProgressCommentState = {
        schemaVersion: PROGRESS_STATE_VERSION,
        repo,
        number,
        commentId: posted.id,
        htmlUrl: posted.html_url ?? state.htmlUrl,
        status: scrubbed.status,
        reviewId: scrubbed.reviewId,
        packageDir: input.packageDir ?? state.packageDir,
        updatedAt: scrubbed.updatedAt,
        stageLabel: stageKey,
        headSha: scrubbed.headSha ?? state.headSha,
        skipReason: null,
        uncertainCreate: false,
      };
      await writeProgressCommentState(input.cwd, next);
      return {
        ok: true,
        commentId: posted.id,
        ...(posted.html_url === undefined ? {} : { url: posted.html_url }),
        created: posted.created,
      };
    } catch (error) {
      const status = (error as ProgressGitHubError).status;
      const uncertain = (error as ProgressGitHubError).uncertain === true;
      const reason = softSkipReason(error) ?? (error instanceof Error ? error.message : String(error));
      if (uncertain && commentId === null) {
        await writeProgressCommentState(input.cwd, {
          ...state,
          status: scrubbed.status,
          reviewId: scrubbed.reviewId,
          packageDir: input.packageDir ?? state.packageDir,
          updatedAt: scrubbed.updatedAt,
          stageLabel: stageKey,
          headSha: scrubbed.headSha ?? state.headSha,
          uncertainCreate: true,
          skipReason: null,
        });
        return { ok: false, reason: `uncertain create: ${reason}` };
      }
      if (status === 429) {
        return { ok: false, reason: "rate limited (429); will retry on next tick" };
      }
      if (isSoftSkipStatus(status) || softSkipReason(error)) {
        await writeProgressCommentState(input.cwd, {
          ...state,
          skipReason: reason,
          updatedAt: scrubbed.updatedAt,
          ...(status === 404 ? { commentId: null, htmlUrl: null } : {}),
        });
        return { ok: false, reason };
      }
      return { ok: false, reason };
    }
  });
}

/** Convenience alias: same as ensure (create or patch). */
export async function updatePrProgressComment(input: EnsureProgressCommentInput): Promise<ProgressCommentResult> {
  return ensurePrProgressComment(input);
}

// ---------------------------------------------------------------------------
// Throttle (stage ticks — wire later; exported so callers share one clock)
// ---------------------------------------------------------------------------

export type ProgressThrottleDecision = {
  update: boolean;
  reason: "status-change" | "stage-change" | "interval" | "terminal" | "throttled";
};

/**
 * Decide whether a progress PATCH should fire. Terminal statuses always update.
 * Otherwise: status/stage change or the interval elapsed.
 *
 * Call from desk/autonomous progress ticks via {@link tickPrProgressComment}
 * (`status: "in_progress"`) and from complete/cancel/fail via
 * {@link finalizePrProgressComment}.
 */
export class ProgressCommentThrottle {
  private lastAt = 0;
  private lastStatus: ProgressStatus | undefined;
  private lastStage: string | undefined;

  constructor(
    private readonly intervalMs: number = DEFAULT_PROGRESS_COMMENT_INTERVAL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  shouldUpdate(status: ProgressStatus, stageLabel: string): ProgressThrottleDecision {
    if (isTerminalProgressStatus(status)) {
      this.lastAt = this.now();
      this.lastStatus = status;
      this.lastStage = stageLabel;
      return { update: true, reason: "terminal" };
    }
    if (this.lastStatus !== status) {
      this.lastAt = this.now();
      this.lastStatus = status;
      this.lastStage = stageLabel;
      return { update: true, reason: "status-change" };
    }
    if (this.lastStage !== stageLabel) {
      this.lastAt = this.now();
      this.lastStage = stageLabel;
      return { update: true, reason: "stage-change" };
    }
    const elapsed = this.now() - this.lastAt;
    if (this.lastAt === 0 || elapsed >= this.intervalMs) {
      this.lastAt = this.now();
      return { update: true, reason: "interval" };
    }
    return { update: false, reason: "throttled" };
  }
}

/** Public-safe finding lines from severity counts (no paths / raw dumps). */
export function findingsFromCounts(
  counts?: Partial<Record<"blocker" | "major" | "minor" | "info", number>> | null,
): ProgressFinding[] {
  if (!counts) return [];
  const out: ProgressFinding[] = [];
  for (const severity of ["blocker", "major", "minor", "info"] as const) {
    const n = counts[severity];
    if (typeof n === "number" && n > 0) {
      out.push({ severity, summary: `${n} ${severity} finding${n === 1 ? "" : "s"}` });
    }
  }
  return out;
}

/**
 * Map a Desktop run state onto a progress-comment terminal status. `partial` is a run that
 * stopped with part of the review done (a paused session draft, an incomplete desk outcome).
 */
export function progressStatusFromDeskFinish(state: string): ProgressTerminalStatus {
  if (state === "completed") return "completed";
  if (state === "partial") return "partial";
  if (state === "cancelled" || state === "cancelling") return "cancelled";
  return "failed";
}

/** The stage line, with a detail that changes on every tick (an attempt count) kept out of the throttle key. */
export function progressStageLine(stageLabel: string, stageDetail?: string): string {
  const detail = stageDetail?.trim();
  return detail ? `${stageLabel} (${detail})` : stageLabel;
}

export type TickProgressCommentInput = {
  cwd: string;
  repo: string;
  number: number;
  reviewId: string;
  /** Throttle key and the stage line's stable part. */
  stageLabel: string;
  /** Shown after the stage label; a change here alone waits for the throttle interval. */
  stageDetail?: string;
  findings?: ProgressFinding[];
  headSha?: string;
  packageDir?: string;
  port: ProgressGitHubPort;
  throttle: ProgressCommentThrottle;
  now?: () => string;
};

export type TickProgressCommentResult =
  | ProgressCommentResult
  | { ok: false; reason: "throttled"; decision: ProgressThrottleDecision };

/**
 * Stage/findings tick → `in_progress`, gated by {@link ProgressCommentThrottle}.
 * Soft-fails like ensure; callers should fire-and-forget from hot progress loops.
 */
export async function tickPrProgressComment(input: TickProgressCommentInput): Promise<TickProgressCommentResult> {
  const decision = input.throttle.shouldUpdate("in_progress", input.stageLabel);
  if (!decision.update) return { ok: false, reason: "throttled", decision };
  return ensurePrProgressComment({
    cwd: input.cwd,
    repo: input.repo,
    number: input.number,
    port: input.port,
    ...(input.packageDir === undefined ? {} : { packageDir: input.packageDir }),
    ...(input.now === undefined ? {} : { now: input.now }),
    stageKey: input.stageLabel,
    snapshot: {
      status: "in_progress",
      stageLabel: progressStageLine(input.stageLabel, input.stageDetail),
      findings: input.findings ?? [],
      reviewId: input.reviewId,
      ...(input.headSha === undefined ? {} : { headSha: input.headSha }),
    },
  });
}

export type FinalizeProgressCommentInput = {
  cwd: string;
  repo: string;
  number: number;
  reviewId: string;
  status: ProgressTerminalStatus;
  stageLabel?: string;
  findings?: ProgressFinding[];
  headSha?: string;
  packageDir?: string;
  port: ProgressGitHubPort;
  /** When provided, records the terminal decision on the same clock as ticks. */
  throttle?: ProgressCommentThrottle;
  now?: () => string;
};

/**
 * Terminal update: always PATCHes (or creates) with completed / failed / cancelled.
 * Soft-fails so complete/cancel paths never abort on GitHub gaps.
 */
export async function finalizePrProgressComment(
  input: FinalizeProgressCommentInput,
): Promise<ProgressCommentResult> {
  const stageLabel = input.stageLabel?.trim() || PROGRESS_STATUS_LABELS[input.status];
  input.throttle?.shouldUpdate(input.status, stageLabel);
  return ensurePrProgressComment({
    cwd: input.cwd,
    repo: input.repo,
    number: input.number,
    port: input.port,
    ...(input.packageDir === undefined ? {} : { packageDir: input.packageDir }),
    ...(input.now === undefined ? {} : { now: input.now }),
    snapshot: {
      status: input.status,
      stageLabel,
      findings: input.findings ?? [],
      reviewId: input.reviewId,
      ...(input.headSha === undefined ? {} : { headSha: input.headSha }),
    },
  });
}

// ---------------------------------------------------------------------------
// review start hook
// ---------------------------------------------------------------------------

export type StartedProgressHookInput = {
  cwd: string;
  targetRef: string;
  reviewId: string;
  headSha?: string;
  packageDir?: string;
  /** Injected for tests. Default: project-bound gh port when gh is available. */
  port?: ProgressGitHubPort;
  /** Injected for tests. Default: `gh repo view` when the ref is a bare number. */
  resolveRepo?: (ref: string) => Promise<{ repo: string; number: number } | { reason: string }>;
  /** Injected for tests / Desktop: when provided, a falsy login soft-skips. */
  githubLogin?: (cwd: string) => Promise<string | null>;
  now?: () => string;
};

async function defaultResolveRepo(
  cwd: string,
  ref: string,
): Promise<{ repo: string; number: number } | { reason: string }> {
  const pr = pullRequestOf(ref);
  if (pr === undefined) return { reason: `not a pull request ref: ${terminalSafe(ref).text}` };
  if (pr.repo !== "") return { repo: pr.repo, number: pr.number };
  if (Bun.which("gh") === null) return { reason: "gh is not installed" };
  try {
    const env = await projectGithubEnvironment(cwd);
    const proc = Bun.spawn(["gh", "repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: env as Record<string, string>,
    });
    const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    const repo = stdout.trim();
    if (exitCode !== 0 || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
      return { reason: `pull request #${pr.number} names no repository and this checkout's could not be read` };
    }
    return { repo, number: pr.number };
  } catch (error) {
    return { reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * After a managed `review start` for a PR target: post `status=started` when
 * GitHub is connected. Soft-skips (never throws into the start path) when gh /
 * token / permission is missing.
 */
export async function ensureStartedProgressCommentForReview(
  input: StartedProgressHookInput,
): Promise<ProgressCommentResult> {
  try {
    if (Bun.which("gh") === null && input.port === undefined) {
      return { ok: false, reason: "gh is not installed" };
    }
    // Optional connection probe (Desktop/tests). Unbound CLI still tries ambient gh and soft-skips on 401/403.
    if (input.githubLogin !== undefined && !(await input.githubLogin(input.cwd))) {
      return { ok: false, reason: "GitHub not connected" };
    }

    const resolved = await (input.resolveRepo ?? ((ref) => defaultResolveRepo(input.cwd, ref)))(input.targetRef);
    if ("reason" in resolved) return { ok: false, reason: resolved.reason };

    const port = input.port ?? (await createProjectProgressGhPort(input.cwd));
    return ensurePrProgressComment({
      cwd: input.cwd,
      repo: resolved.repo,
      number: resolved.number,
      port,
      ...(input.packageDir === undefined ? {} : { packageDir: input.packageDir }),
      ...(input.now === undefined ? {} : { now: input.now }),
      snapshot: {
        status: "started",
        stageLabel: "review started",
        findings: [],
        reviewId: input.reviewId,
        ...(input.headSha === undefined ? {} : { headSha: input.headSha }),
      },
    });
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export type TerminalProgressHookInput = {
  cwd: string;
  targetRef: string;
  reviewId: string;
  status: ProgressTerminalStatus;
  stageLabel?: string;
  findings?: ProgressFinding[];
  headSha?: string;
  packageDir?: string;
  port?: ProgressGitHubPort;
  resolveRepo?: (ref: string) => Promise<{ repo: string; number: number } | { reason: string }>;
  githubLogin?: (cwd: string) => Promise<string | null>;
  throttle?: ProgressCommentThrottle;
  now?: () => string;
};

/**
 * After `review complete` (or an explicit fail/cancel) for a PR target: set the
 * progress comment to completed / failed / cancelled. Soft-skips like start.
 */
export async function finalizeProgressCommentForReview(
  input: TerminalProgressHookInput,
): Promise<ProgressCommentResult> {
  try {
    if (Bun.which("gh") === null && input.port === undefined) {
      return { ok: false, reason: "gh is not installed" };
    }
    if (input.githubLogin !== undefined && !(await input.githubLogin(input.cwd))) {
      return { ok: false, reason: "GitHub not connected" };
    }
    const resolved = await (input.resolveRepo ?? ((ref) => defaultResolveRepo(input.cwd, ref)))(input.targetRef);
    if ("reason" in resolved) return { ok: false, reason: resolved.reason };
    const port = input.port ?? (await createProjectProgressGhPort(input.cwd));
    return finalizePrProgressComment({
      cwd: input.cwd,
      repo: resolved.repo,
      number: resolved.number,
      reviewId: input.reviewId,
      status: input.status,
      port,
      ...(input.stageLabel === undefined ? {} : { stageLabel: input.stageLabel }),
      ...(input.findings === undefined ? {} : { findings: input.findings }),
      ...(input.headSha === undefined ? {} : { headSha: input.headSha }),
      ...(input.packageDir === undefined ? {} : { packageDir: input.packageDir }),
      ...(input.throttle === undefined ? {} : { throttle: input.throttle }),
      ...(input.now === undefined ? {} : { now: input.now }),
    });
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Soft desk/autonomous tick helper: builds a project-bound port when omitted and
 * never throws. Returns throttled results without hitting GitHub.
 */
export async function tickProgressCommentForPr(input: {
  cwd: string;
  repo: string;
  number: number;
  reviewId: string;
  stageLabel: string;
  findings?: ProgressFinding[];
  headSha?: string;
  packageDir?: string;
  port?: ProgressGitHubPort;
  throttle: ProgressCommentThrottle;
  now?: () => string;
}): Promise<TickProgressCommentResult> {
  try {
    if (Bun.which("gh") === null && input.port === undefined) {
      return { ok: false, reason: "gh is not installed" };
    }
    const port = input.port ?? (await createProjectProgressGhPort(input.cwd));
    return tickPrProgressComment({ ...input, port });
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Soft desk terminal helper: never throws into the desk finish path.
 */
export async function finalizeProgressCommentForPr(input: {
  cwd: string;
  repo: string;
  number: number;
  reviewId: string;
  status: ProgressTerminalStatus;
  stageLabel?: string;
  findings?: ProgressFinding[];
  headSha?: string;
  packageDir?: string;
  port?: ProgressGitHubPort;
  throttle?: ProgressCommentThrottle;
  now?: () => string;
}): Promise<ProgressCommentResult> {
  try {
    if (Bun.which("gh") === null && input.port === undefined) {
      return { ok: false, reason: "gh is not installed" };
    }
    const port = input.port ?? (await createProjectProgressGhPort(input.cwd));
    return finalizePrProgressComment({ ...input, port });
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}
