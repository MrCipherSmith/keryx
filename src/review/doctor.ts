// `keryx review doctor`: one pull request's review state read from every store that holds a piece of it (review.json,
// the Desktop attempt store, review packages, session bindings, stray directories), and the discrepancies between them.
// The diagnosis only reads. `repairReview` applies the few fixes that are safe and reversible: it never deletes a
// package, never writes review.json and never calls GitHub.
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { readdir, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { flowsRoot } from "../flow/store";
import { terminalSafeLines } from "../lib/terminal-safe";
import { flowReviewsRoot, reviewsRoot, strayMetaprojectDirs } from "./package-location";
import { ACTIVE_REVIEW_DIR } from "./active-review";
import { deskRunRoot } from "./desk-run-store";
import { listReviewStates, type ReviewRecord, type ReviewRound } from "./review-state";
import { reviewStateId } from "./review-state-id";
import { readRoundNumber } from "./round-record";
import { readSessionAttempt } from "./session-attempt";
import { pullRequestPath } from "./session-publish-github";

export const DOCTOR_JSON_VERSION = 1;

export type Severity = "error" | "warning" | "info";
export type RepairKind = "move-stray" | "remove-binding" | "settle-attempt";

export interface DoctorFinding {
  code: string;
  severity: Severity;
  message: string;
  /** The one command or action that fixes it. */
  fix: string;
  /** Present when `--repair` can fix it safely. */
  repair?: { kind: RepairKind; target: string };
}

export interface DoctorRound {
  number: number;
  prRound: number | null;
  state: string;
  baseSha: string;
  headSha: string;
  package: string | null;
  sessionId: string | null;
  sessions: string[];
}
export interface DoctorReview {
  id: string;
  viewer: string | null;
  state: string;
  file: string;
  rounds: DoctorRound[];
}
export interface DoctorAttempt {
  id: string;
  viewer: string;
  state: string;
  phase: string | null;
  /** The store's own count of the pull request's attempts (the `round` column orders rounds). */
  round: number | null;
  /** The package's PR round (`details.prRound`), set on a session attempt that has a package. */
  prRound: number | null;
  source: string | null;
  sessionId: string | null;
  baseSha: string | null;
  headSha: string | null;
  decision: string | null;
  createdAt: string | null;
}
export interface DoctorPackage {
  dir: string;
  name: string;
  status: string | null;
  round: number | null;
  head: string | null;
  attemptId: string | null;
}
export interface DoctorBinding {
  sessionId: string;
  file: string;
  id: string | null;
  dir: string | null;
  /** `missing` (no manifest), `closed`, `outside` (leaves the project) or `ok`. */
  package: "ok" | "missing" | "closed" | "outside" | "unreadable";
  named: boolean;
}
export interface DoctorRelease { sessionId: string; file: string; ids: string[]; releasedAt: string | null }

export interface DoctorReport {
  version: typeof DOCTOR_JSON_VERSION;
  pr: { repo: string; number: number; url: string };
  projectRoot: string;
  deskRoot: string;
  reviews: DoctorReview[];
  attempts: DoctorAttempt[];
  packages: DoctorPackage[];
  bindings: DoctorBinding[];
  releases: DoctorRelease[];
  strayDirs: string[];
  findings: DoctorFinding[];
  repairs?: DoctorRepair[];
}
export interface DoctorRepair { kind: RepairKind; target: string; result: string }

export interface DoctorInput {
  projectRoot: string;
  pr: { repo: string; number: number; url: string };
  viewer?: string | undefined;
  deskRoot?: string | undefined;
  now?: (() => Date) | undefined;
}

const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const WORKING = new Set(["planning", "dispatching", "reconciling"]);
const LIVE_ATTEMPT = new Set(["queued", "running", "cancelling"]);
const FINISHED_ATTEMPT = new Set(["completed", "partial", "failed", "cancelled", "budget", "blocked", "skipped"]);

const posix = (file: string): string => file.split(path.sep).join("/");
const asObject = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const short = (sha: string | null): string => (sha === null ? "?" : sha.slice(0, 12));

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

function roundOf(round: ReviewRound): DoctorRound {
  const prRound = (round as { prRound?: unknown }).prRound;
  return {
    number: round.number,
    prRound: typeof prRound === "number" && Number.isInteger(prRound) ? prRound : null,
    state: round.state,
    baseSha: round.baseSha,
    headSha: round.headSha,
    package: round.package,
    sessionId: round.sessionId,
    sessions: round.sessions.map((session) => session.id),
  };
}

/** The round number review.json shows an operator: `prRound` when the record carries one, else `number`. */
export const shownRound = (round: DoctorRound): number => round.prRound ?? round.number;

/**
 * The PR round a Desktop row stands for: `details.prRound` when the row carries one (a session attempt with a package),
 * else the `round` column, which on such a row is only the store's own count of attempts.
 */
export const attemptRound = (attempt: DoctorAttempt): number | null => attempt.prRound ?? attempt.round;

/** `round 2 (PR round 6)` when the row carries both numbers and they differ, else the one it has. */
function attemptRoundLabel(attempt: DoctorAttempt): string {
  if (attempt.prRound === null) return `round ${attempt.round ?? "-"}`;
  if (attempt.round === null || attempt.round === attempt.prRound) return `PR round ${attempt.prRound}`;
  return `round ${attempt.round} (PR round ${attempt.prRound})`;
}

async function readReviews(input: DoctorInput): Promise<DoctorReview[]> {
  const listing = await listReviewStates(input.projectRoot);
  const wanted = input.viewer === undefined ? undefined : reviewStateId(input.pr.repo, input.pr.number, input.viewer);
  return listing.reviews
    .filter((review: ReviewRecord) => String(review.pr.repo).toLowerCase() === input.pr.repo.toLowerCase() && review.pr.number === input.pr.number)
    .filter((review) => wanted === undefined || review.id === wanted || (review.viewer ?? "").toLowerCase() === input.viewer!.toLowerCase())
    .map((review) => ({
      id: review.id,
      viewer: review.viewer,
      state: review.state,
      file: posix(path.join(".metaproject", "reviews", "pr", review.id, "review.json")),
      rounds: review.rounds.map(roundOf),
    }));
}

/** The attempts of this pull request, read through a read-only handle; a missing store has none. */
function readAttempts(input: DoctorInput, deskRoot: string, repositoryId: string | undefined): DoctorAttempt[] {
  const file = path.join(deskRoot, "runs.sqlite");
  if (!existsSync(file)) return [];
  let db: Database;
  try {
    db = new Database(file, { readonly: true });
  } catch {
    return [];
  }
  try {
    const columns = new Set(db.query<{ name: string }, []>("SELECT name FROM pragma_table_info('runs')").all().map((c) => c.name));
    const round = columns.has("round") ? "round" : "NULL";
    const rows = db.query<{
      id: string; repo: string; viewer: string; state: string; phase: string | null; round: number | null; prRound: unknown; source: string | null;
      sessionId: string | null; baseSha: string | null; headSha: string | null; decision: string | null; createdAt: string | null;
    }, [number]>(`SELECT id, repo, viewer, state, json_extract(details,'$.phase') AS phase, ${round} AS round,
        json_extract(details,'$.prRound') AS prRound, json_extract(details,'$.source') AS source, json_extract(details,'$.sessionId') AS sessionId,
        json_extract(details,'$.baseSha') AS baseSha, json_extract(details,'$.headSha') AS headSha,
        json_extract(details,'$.decision.action') AS decision, json_extract(details,'$.createdAt') AS createdAt
      FROM runs WHERE pr=? ORDER BY json_extract(details,'$.createdAt') DESC, rowid DESC`).all(input.pr.number);
    return rows
      .filter((row) => repositoryId === undefined || row.repo === repositoryId)
      .filter((row) => input.viewer === undefined || row.viewer.toLowerCase() === input.viewer.toLowerCase())
      .filter((row) => row.decision !== "delete")
      .map(({ repo: _repo, prRound, ...row }) => ({
        ...row,
        prRound: typeof prRound === "number" && Number.isSafeInteger(prRound) && prRound >= 1 ? prRound : null,
      }));
  } catch {
    return [];
  } finally {
    db.close();
  }
}

async function packageRoots(projectRoot: string): Promise<string[]> {
  const roots = [reviewsRoot(projectRoot)];
  try {
    for (const entry of await readdir(flowsRoot(projectRoot), { withFileTypes: true })) {
      if (entry.isDirectory()) roots.push(flowReviewsRoot(projectRoot, entry.name));
    }
  } catch {
    // No flows directory.
  }
  return roots;
}

async function readPackages(input: DoctorInput): Promise<DoctorPackage[]> {
  const packages: DoctorPackage[] = [];
  for (const root of await packageRoots(input.projectRoot)) {
    let names: string[];
    try {
      names = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const dir = path.join(root, name);
      const manifest = asObject(await readJson(path.join(dir, "manifest.json")));
      const target = asObject(manifest?.target);
      const ref = text(target?.ref);
      const named = ref === null ? undefined : pullRequestPath(ref);
      if (named === undefined || named.repo.toLowerCase() !== input.pr.repo.toLowerCase() || named.number !== input.pr.number) continue;
      const attempt = await readSessionAttempt(dir);
      packages.push({
        dir: posix(path.relative(input.projectRoot, dir)),
        name,
        status: text(manifest?.status),
        round: readRoundNumber(dir) ?? null,
        head: text(target?.head),
        attemptId: attempt?.attemptId ?? null,
      });
    }
  }
  return packages;
}

/** The status of the package directory `dir` (absolute): `ok`, `closed`, or why it is not a usable package. */
async function packageCondition(projectRoot: string, dir: string): Promise<DoctorBinding["package"]> {
  const relative = path.relative(projectRoot, dir);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return "outside";
  const manifest = asObject(await readJson(path.join(dir, "manifest.json")));
  if (manifest === undefined) return existsSync(dir) ? "unreadable" : "missing";
  return manifest.status === "closed" ? "closed" : "ok";
}

async function readSessionFiles(projectRoot: string): Promise<{ pointers: { sessionId: string; file: string; id: string | null; dir: string | null }[]; releases: DoctorRelease[] }> {
  const dir = path.join(projectRoot, ACTIVE_REVIEW_DIR, "sessions");
  let names: string[];
  try {
    names = (await readdir(dir)).sort();
  } catch {
    return { pointers: [], releases: [] };
  }
  const pointers: { sessionId: string; file: string; id: string | null; dir: string | null }[] = [];
  const releases: DoctorRelease[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const released = name.endsWith(".released.json");
    const sessionId = name.slice(0, name.length - (released ? ".released.json".length : ".json".length));
    if (!SESSION_ID.test(sessionId)) continue;
    const parsed = asObject(await readJson(path.join(dir, name)));
    const file = posix(path.join(ACTIVE_REVIEW_DIR, "sessions", name));
    if (released) {
      const ids = Array.isArray(parsed?.ids) ? parsed.ids.filter((id): id is string => typeof id === "string" && id !== "") : [];
      releases.push({ sessionId, file, ids, releasedAt: text(parsed?.releasedAt) });
    } else {
      pointers.push({ sessionId, file, id: text(parsed?.id), dir: text(parsed?.dir) });
    }
  }
  return { pointers, releases };
}

const currentOf = (review: DoctorReview): DoctorRound | undefined => review.rounds[review.rounds.length - 1];

/** Read every store and return what each says plus the discrepancies between them. Writes nothing. */
export async function diagnoseReview(input: DoctorInput): Promise<DoctorReport> {
  const deskRoot = input.deskRoot ?? deskRunRoot();
  const reviews = await readReviews(input);
  const repositoryIds = new Set((await listReviewStates(input.projectRoot)).reviews
    .filter((review) => reviews.some((mine) => mine.id === review.id)).flatMap((review) => (review.pr.repositoryId ? [review.pr.repositoryId] : [])));
  const attempts = readAttempts(input, deskRoot, repositoryIds.size === 1 ? [...repositoryIds][0] : undefined);
  const packages = await readPackages(input);
  const { pointers, releases: allReleases } = await readSessionFiles(input.projectRoot);
  const strayDirs = (await strayMetaprojectDirs(input.projectRoot)).map((dir) => posix(path.relative(input.projectRoot, dir)));

  // What names this pull request: the review ids, the package directory names of its rounds and of its packages.
  const ids = new Set<string>([...reviews.map((review) => review.id), ...packages.map((pkg) => pkg.name)]);
  const packageDirs = new Set<string>(packages.map((pkg) => path.resolve(input.projectRoot, pkg.dir)));
  const sessionIds = new Set<string>();
  for (const review of reviews) {
    for (const round of review.rounds) {
      if (round.package !== null) {
        ids.add(path.basename(round.package));
        packageDirs.add(path.resolve(input.projectRoot, round.package));
      }
      for (const id of [round.sessionId, ...round.sessions]) if (id) sessionIds.add(id);
    }
  }
  for (const attempt of attempts) if (attempt.sessionId) sessionIds.add(attempt.sessionId);

  const bindings: DoctorBinding[] = [];
  for (const pointer of pointers) {
    const resolved = pointer.dir === null ? undefined : path.resolve(input.projectRoot, pointer.dir);
    const named = (pointer.id !== null && ids.has(pointer.id)) || (resolved !== undefined && packageDirs.has(resolved)) || sessionIds.has(pointer.sessionId);
    if (!named) continue;
    bindings.push({
      sessionId: pointer.sessionId,
      file: pointer.file,
      id: pointer.id,
      dir: pointer.dir === null ? null : posix(path.relative(input.projectRoot, resolved!) || "."),
      package: resolved === undefined ? "unreadable" : await packageCondition(input.projectRoot, resolved),
      named,
    });
  }
  const releases = allReleases.filter((release) => sessionIds.has(release.sessionId) || release.ids.some((id) => ids.has(id)));

  const report: DoctorReport = {
    version: DOCTOR_JSON_VERSION, pr: input.pr, projectRoot: input.projectRoot, deskRoot,
    reviews, attempts, packages, bindings, releases, strayDirs, findings: [],
  };
  report.findings = await findingsOf(input, report);
  return report;
}

async function findingsOf(input: DoctorInput, report: DoctorReport): Promise<DoctorFinding[]> {
  const findings: DoctorFinding[] = [];
  const prUrl = input.pr.url;
  const { reviews, attempts, packages, bindings, releases, strayDirs } = report;

  if (reviews.length === 0 && attempts.length === 0 && packages.length === 0) {
    findings.push({
      code: "nothing-found", severity: "warning",
      message: `no review.json, Desktop attempt or package names ${input.pr.repo}#${input.pr.number} in this project (${input.projectRoot})`,
      fix: "check --pr and --cwd, or open a review: keryx review state open --pr <url> --base <sha> --head <sha>",
    });
  } else if (reviews.length === 0) {
    findings.push({
      code: "no-review-json", severity: "warning",
      message: "the Desktop store or a package knows this pull request, but there is no review.json for it",
      fix: `keryx review state open --pr ${prUrl} --base <sha> --head <sha>`,
    });
  }

  for (const review of reviews) {
    const round = currentOf(review);
    if (round === undefined) continue;
    const mine = attempts.filter((attempt) => review.viewer === null || attempt.viewer.toLowerCase() === review.viewer.toLowerCase());
    const latest = mine.find((attempt) => attempt.decision !== "archive");
    const roundPackage = round.package === null ? undefined : packages.find((pkg) => path.resolve(report.projectRoot, pkg.dir) === path.resolve(report.projectRoot, round.package!));
    const pkgRound = roundPackage?.round ?? (round.package === null ? Math.max(0, ...packages.map((pkg) => pkg.round ?? 0)) || null : null);

    // 1. The round number. A Desktop row is compared by its `details.prRound`; the `round` column only when it has none.
    const desktopRound = latest === undefined ? null : attemptRound(latest);
    const numbers: [string, number | null][] = [
      [`review.json ${round.prRound === null ? "round" : "prRound"} ${shownRound(round)}`, shownRound(round)],
      [`package round.json ${pkgRound ?? "-"}`, pkgRound],
      [`Desktop row ${latest?.prRound != null ? "prRound" : "round"} ${desktopRound ?? "-"}`, desktopRound],
    ];
    const present = numbers.filter(([, value]) => value !== null);
    if (new Set(present.map(([, value]) => value)).size > 1) {
      findings.push({
        code: "round-number-drift", severity: "error",
        message: `${review.id}: the stores number the current round differently: ${present.map(([label]) => label).join("; ")}`,
        fix: `keryx review state open --pr ${prUrl} --base ${round.baseSha} --head ${round.headSha} --fresh (opens a clean round on this range), or continue from the store that is right`,
      });
    }

    // 2. review.json state against the Desktop attempt.
    if (latest !== undefined) {
      const roundState = round.state;
      const attemptState = latest.state;
      const where = `${review.id}: review.json round ${shownRound(round)} is "${roundState}" but the Desktop attempt ${latest.id.slice(0, 8)} is "${attemptState}"${latest.phase ? ` (${latest.phase})` : ""}`;
      if (attemptState === "cancelling") {
        // Reported by the stuck-attempt finding below.
      } else if (roundState === "paused" && LIVE_ATTEMPT.has(attemptState)) {
        findings.push({ code: "state-disagree", severity: "error", message: where,
          fix: "stop the session's turn, then send the next message to resume the round (or keryx review state round --review " + review.id + " --state dispatching to put the round back to work)" });
      } else if (WORKING.has(roundState) && FINISHED_ATTEMPT.has(attemptState)) {
        findings.push({ code: "state-disagree", severity: "error", message: where,
          fix: `send the next message in the session to resume, or mark the round paused: keryx review state round --review ${review.id} --state paused` });
      } else if (roundState === "ready" && (LIVE_ATTEMPT.has(attemptState) || attemptState === "partial" || attemptState === "failed")) {
        findings.push({ code: "state-disagree", severity: "warning", message: where,
          fix: "check the report; if the attempt is stale, settle it from Desktop (close or archive it)" });
      }
    }
    for (const attempt of mine) {
      if (attempt.state === "cancelling") {
        const settleable = attempt.source === "session";
        findings.push({
          code: "attempt-stuck-cancelling", severity: "error",
          message: `${review.id}: Desktop attempt ${attempt.id.slice(0, 8)} (${attempt.source ?? "?"}, ${attemptRoundLabel(attempt)}) is stuck "cancelling"; nothing finishes a cancelling session attempt`,
          fix: settleable ? `keryx review doctor --pr ${prUrl} --repair (settles it to partial)` : "cancel it from Desktop, or wait for its worker to finish",
          ...(settleable && { repair: { kind: "settle-attempt" as const, target: attempt.id } }),
        });
      }
    }

    // 3. The current round's package.
    if (round.package !== null && round.state !== "abandoned") {
      const condition = await packageCondition(report.projectRoot, path.resolve(report.projectRoot, round.package));
      // A finished (ready) round's package is closed by design: the round writes nothing more through it.
      if (condition !== "ok" && !(condition === "closed" && round.state === "ready")) {
        findings.push({
          code: "round-package-unusable", severity: "error",
          message: `${review.id}: round ${shownRound(round)} is bound to package ${round.package}, which is ${condition === "missing" ? "missing" : condition}`,
          fix: `keryx review state round --review ${review.id} --package <existing package dir>, or open a clean round: keryx review state open --pr ${prUrl} --base ${round.baseSha} --head ${round.headSha} --fresh`,
        });
      }
    }

    // 4. A session of the current round that was released and holds no binding.
    const roundSessions = new Set([round.sessionId, ...round.sessions].filter((id): id is string => !!id));
    for (const sessionId of roundSessions) {
      const release = releases.find((entry) => entry.sessionId === sessionId);
      const bound = bindings.some((binding) => binding.sessionId === sessionId);
      const roundIds = [review.id, roundPackageName(round)].filter((id): id is string => !!id);
      if (release !== undefined && !bound && release.ids.some((id) => roundIds.includes(id))) {
        findings.push({
          code: "session-released-unbound", severity: "info",
          message: `${review.id}: session ${sessionId} is listed in round ${shownRound(round)}, but it was released (${release.file}) and holds no binding`,
          fix: "none needed: since stage 2 this session still writes through review.json; a new `keryx review start` binds it again",
        });
      }
    }
  }

  // 5. Bindings naming a missing or closed package.
  for (const binding of bindings) {
    if (binding.package === "missing" || binding.package === "closed") {
      findings.push({
        code: "binding-dangling", severity: "warning",
        message: `session ${binding.sessionId} is bound (${binding.file}) to ${binding.dir ?? binding.id ?? "?"}, a ${binding.package} package; the binding records nothing`,
        fix: `keryx review doctor --pr ${prUrl} --repair (removes the binding file)`,
        repair: { kind: "remove-binding", target: binding.file },
      });
    }
  }

  // 6. Stray directories.
  findings.push(...strayFindings(strayDirs, `keryx review doctor --pr ${prUrl} --repair`));
  return findings;
}

/** A stray `.metaproject` inside a reviews root belongs to the project, not to one pull request. */
function strayFindings(strayDirs: readonly string[], repairCommand: string): DoctorFinding[] {
  return strayDirs.map((stray) => ({
    code: "stray-metaproject", severity: "error" as const,
    message: `${stray} is a stray .metaproject directory inside a reviews root; lookups that walk up from a package stop there and refuse the session's own review`,
    fix: `${repairCommand} (moves it to .metaproject/reviews-stray-<date>)`,
    repair: { kind: "move-stray" as const, target: stray },
  }));
}

function roundPackageName(round: DoctorRound): string | undefined {
  return round.package === null ? undefined : path.basename(round.package);
}

async function freeName(base: string): Promise<string> {
  if (!existsSync(base)) return base;
  for (let n = 2; ; n++) if (!existsSync(`${base}-${n}`)) return `${base}-${n}`;
}

/** Same JSON update as `DeskRunStore.settleSessionDrafts`, guarded to one `cancelling` session attempt. */
function settleCancelling(deskRoot: string, id: string, at: string): boolean {
  const file = path.join(deskRoot, "runs.sqlite");
  if (!existsSync(file)) return false;
  const db = new Database(file, { readwrite: true });
  try {
    db.exec("PRAGMA busy_timeout=8000");
    return db.run(
      `UPDATE runs SET state='partial', details=json_set(details, '$.state', 'partial', '$.phase', 'Session review paused',
       '$.reason', 'The session turn ended before review ingest.', '$.finishedAt', ?)
       WHERE id=? AND state='cancelling' AND json_extract(details,'$.source')='session'`,
      [at, id],
    ).changes > 0;
  } finally {
    db.close();
  }
}

/** Apply the repairs the findings offer. Each is safe and reversible; review.json, packages and GitHub are never touched. */
export async function repairReview(input: DoctorInput, report: DoctorReport): Promise<DoctorRepair[]> {
  return applyRepairs(input.projectRoot, report.deskRoot, report.findings, input.now?.() ?? new Date());
}

async function applyRepairs(projectRoot: string, deskRoot: string, findings: readonly DoctorFinding[], now: Date): Promise<DoctorRepair[]> {
  const repairs: DoctorRepair[] = [];
  for (const finding of findings) {
    const repair = finding.repair;
    if (repair === undefined) continue;
    try {
      if (repair.kind === "move-stray") {
        const from = path.join(projectRoot, repair.target);
        const to = await freeName(path.join(projectRoot, ".metaproject", `reviews-stray-${now.toISOString().slice(0, 10)}`));
        if (!existsSync(from)) { repairs.push({ ...repair, result: "already gone" }); continue; }
        await rename(from, to);
        repairs.push({ ...repair, result: `moved to ${posix(path.relative(projectRoot, to))} (move it back to undo)` });
      } else if (repair.kind === "remove-binding") {
        const file = path.join(projectRoot, repair.target);
        // The binding is re-read: only one that still names a missing or closed package goes.
        const parsed = asObject(await readJson(file));
        const dir = text(parsed?.dir);
        const condition = dir === null ? "unreadable" : await packageCondition(projectRoot, path.resolve(projectRoot, dir));
        if (condition !== "missing" && condition !== "closed") { repairs.push({ ...repair, result: `kept (package is ${condition})` }); continue; }
        await rm(file, { force: true });
        repairs.push({ ...repair, result: `removed (the package is ${condition}; a new review start writes it again)` });
      } else {
        const settled = settleCancelling(deskRoot, repair.target, now.toISOString());
        repairs.push({ ...repair, result: settled ? "settled to partial, phase \"Session review paused\"" : "kept (no longer a cancelling session attempt)" });
      }
    } catch (error) {
      repairs.push({ ...repair, result: `failed: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
  return repairs;
}

/** Findings that fail the exit code: information notes explain a state and need no action. */
export const actionable = (report: DoctorReport): DoctorFinding[] => report.findings.filter((finding) => finding.severity !== "info");

export function renderDoctor(report: DoctorReport): string {
  const out: string[] = [];
  out.push(`review doctor: ${report.pr.repo}#${report.pr.number}  (${report.pr.url})`, `project: ${report.projectRoot}`, `desktop store: ${report.deskRoot}`, "");
  out.push("review.json");
  if (report.reviews.length === 0) out.push("  (none)");
  for (const review of report.reviews) {
    out.push(`  ${review.id}  viewer ${review.viewer ?? "-"}  state ${review.state}  ${review.file}`);
    for (const round of review.rounds) {
      const label = round.prRound === null ? `round ${round.number}` : `round ${round.number} (prRound ${round.prRound})`;
      out.push(`    ${label}  ${round.state}  ${short(round.baseSha)}..${short(round.headSha)}  package ${round.package ?? "-"}  sessions ${round.sessions.length === 0 ? "-" : round.sessions.join(", ")}`);
    }
  }
  out.push("", "Desktop attempts (newest first)");
  if (report.attempts.length === 0) out.push("  (none)");
  for (const attempt of report.attempts) {
    out.push(`  ${attempt.id}  ${attempt.state}${attempt.phase ? ` / ${attempt.phase}` : ""}  ${attemptRoundLabel(attempt)}  source ${attempt.source ?? "-"}  session ${attempt.sessionId ?? "-"}  viewer ${attempt.viewer}${attempt.decision ? `  decision ${attempt.decision}` : ""}`);
  }
  out.push("", "packages");
  if (report.packages.length === 0) out.push("  (none)");
  for (const pkg of report.packages) {
    out.push(`  ${pkg.dir}  status ${pkg.status ?? "?"}  round.json ${pkg.round ?? "-"}  head ${short(pkg.head)}  attempt ${pkg.attemptId ?? "-"}`);
  }
  out.push("", "session bindings and release stamps");
  if (report.bindings.length === 0 && report.releases.length === 0) out.push("  (none)");
  for (const binding of report.bindings) {
    out.push(`  binding ${binding.sessionId}  -> ${binding.dir ?? binding.id ?? "?"}  package ${binding.package}`);
  }
  for (const release of report.releases) {
    out.push(`  released ${release.sessionId}  ids ${release.ids.join(", ") || "-"}  at ${release.releasedAt ?? "?"}`);
  }
  out.push("", "stray directories");
  if (report.strayDirs.length === 0) out.push("  (none)");
  for (const stray of report.strayDirs) out.push(`  ${stray}`);
  if (report.repairs !== undefined) {
    out.push("", "repairs applied");
    if (report.repairs.length === 0) out.push("  (nothing to repair)");
    for (const repair of report.repairs) out.push(`  ${repair.kind} ${repair.target}: ${repair.result}`);
  }
  out.push("", `findings (${report.findings.length})`);
  if (report.findings.length === 0) out.push("  none: the stores agree");
  for (const finding of report.findings) {
    out.push(`  [${finding.severity}] ${finding.code}: ${finding.message}`, `      fix: ${finding.fix}`);
  }
  return `${terminalSafeLines(out)}\n`;
}

// ---------------------------------------------------------------------------
// Every reviewed pull request of the project (`keryx review doctor` without --pr)
// ---------------------------------------------------------------------------

export interface DoctorAllInput {
  projectRoot: string;
  viewer?: string | undefined;
  deskRoot?: string | undefined;
  now?: (() => Date) | undefined;
}

export interface DoctorAllReport {
  version: typeof DOCTOR_JSON_VERSION;
  scope: "all";
  projectRoot: string;
  deskRoot: string;
  /** One report per pull request a review.json names, without the project findings below. */
  reports: DoctorReport[];
  strayDirs: string[];
  /** What belongs to the project rather than one pull request: stray directories, unreadable review.json files. */
  findings: DoctorFinding[];
  repairs?: DoctorRepair[];
}

const REPAIR_ALL = "keryx review doctor --repair";

/** The pull requests the project's review.json records name, once each, ordered by repository and number. */
export function reviewedPullRequests(reviews: readonly ReviewRecord[], viewer?: string): { repo: string; number: number; url: string }[] {
  const seen = new Map<string, { repo: string; number: number; url: string }>();
  for (const review of reviews) {
    if (viewer !== undefined && (review.viewer ?? "").toLowerCase() !== viewer.toLowerCase()) continue;
    const key = `${String(review.pr.repo).toLowerCase()}#${review.pr.number}`;
    if (!seen.has(key)) seen.set(key, { repo: review.pr.repo, number: review.pr.number, url: review.pr.url });
  }
  return [...seen.values()].sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number);
}

/** Diagnose every pull request that has a review.json record. Writes nothing. */
export async function diagnoseAllReviews(input: DoctorAllInput): Promise<DoctorAllReport> {
  const deskRoot = input.deskRoot ?? deskRunRoot();
  const listing = await listReviewStates(input.projectRoot);
  const reports: DoctorReport[] = [];
  for (const pr of reviewedPullRequests(listing.reviews, input.viewer)) {
    const report = await diagnoseReview({ projectRoot: input.projectRoot, pr, viewer: input.viewer, deskRoot, now: input.now });
    // Stray directories are the project's: listed once below, not under every pull request.
    reports.push({ ...report, findings: report.findings.filter((finding) => finding.code !== "stray-metaproject") });
  }
  const strayDirs = (await strayMetaprojectDirs(input.projectRoot)).map((dir) => posix(path.relative(input.projectRoot, dir)));
  const findings: DoctorFinding[] = listing.unreadable.map((entry) => ({
    code: "review-json-unreadable", severity: "warning" as const,
    message: `${posix(path.join(".metaproject", "reviews", "pr", entry.id, "review.json"))} cannot be read (${entry.code}): ${entry.reason}`,
    fix: "inspect the file; the doctor never rewrites review.json",
  }));
  findings.push(...strayFindings(strayDirs, REPAIR_ALL));
  return { version: DOCTOR_JSON_VERSION, scope: "all", projectRoot: input.projectRoot, deskRoot, reports, strayDirs, findings };
}

/** `--repair` across every pull request, then the project's own repairs. */
export async function repairAllReviews(input: DoctorAllInput, all: DoctorAllReport): Promise<DoctorRepair[]> {
  const now = input.now?.() ?? new Date();
  const repairs: DoctorRepair[] = [];
  for (const report of all.reports) repairs.push(...(await applyRepairs(input.projectRoot, all.deskRoot, report.findings, now)));
  repairs.push(...(await applyRepairs(input.projectRoot, all.deskRoot, all.findings, now)));
  return repairs;
}

/** Every finding of the all-reviews form that fails the exit code. */
export const actionableAll = (all: DoctorAllReport): DoctorFinding[] =>
  [...all.reports.flatMap((report) => report.findings), ...all.findings].filter((finding) => finding.severity !== "info");

/** `2 error · 1 warning · 1 info`, or `no findings`. */
export function severityCounts(findings: readonly DoctorFinding[]): string {
  const parts = (["error", "warning", "info"] as const)
    .map((severity) => [severity, findings.filter((finding) => finding.severity === severity).length] as const)
    .filter(([, count]) => count > 0)
    .map(([severity, count]) => `${count} ${severity}`);
  return parts.length === 0 ? "no findings" : parts.join(" · ");
}

/** The current round and its state of each review of the pull request: `round 6 planning`, per viewer when there are several. */
function roundSummary(report: DoctorReport): string {
  if (report.reviews.length === 0) return "no review.json";
  return report.reviews.map((review) => {
    const round = currentOf(review);
    const text = round === undefined ? `no round, ${review.state}` : `round ${shownRound(round)} ${round.state}`;
    return report.reviews.length > 1 ? `${review.viewer ?? "-"}: ${text}` : text;
  }).join("; ");
}

export function renderDoctorAll(all: DoctorAllReport): string {
  const out: string[] = [];
  out.push("review doctor: every reviewed pull request", `project: ${all.projectRoot}`, `desktop store: ${all.deskRoot}`, "");
  out.push(`pull requests (${all.reports.length})`);
  if (all.reports.length === 0) out.push("  (no review.json in this project)");
  const name = (report: DoctorReport) => `${report.pr.repo}#${report.pr.number}`;
  const width = Math.max(0, ...all.reports.map((report) => name(report).length));
  const summaries = all.reports.map(roundSummary);
  const summaryWidth = Math.max(0, ...summaries.map((summary) => summary.length));
  all.reports.forEach((report, index) => {
    out.push(`  ${name(report).padEnd(width)}  ${summaries[index]!.padEnd(summaryWidth)}  ${severityCounts(report.findings)}`);
  });
  out.push("", "stray directories");
  if (all.strayDirs.length === 0) out.push("  (none)");
  for (const stray of all.strayDirs) out.push(`  ${stray}`);
  if (all.repairs !== undefined) {
    out.push("", "repairs applied");
    if (all.repairs.length === 0) out.push("  (nothing to repair)");
    for (const repair of all.repairs) out.push(`  ${repair.kind} ${repair.target}: ${repair.result}`);
  }
  const withFindings = all.reports.filter((report) => report.findings.length > 0);
  const every = [...all.reports.flatMap((report) => report.findings), ...all.findings];
  out.push("", `findings (${every.length})`);
  if (every.length === 0) out.push("  none: the stores agree");
  const list = (findings: readonly DoctorFinding[]) => {
    for (const finding of findings) out.push(`    [${finding.severity}] ${finding.code}: ${finding.message}`, `        fix: ${finding.fix}`);
  };
  for (const report of withFindings) {
    out.push(`  ${name(report)}  (${report.pr.url})`);
    list(report.findings);
  }
  if (all.findings.length > 0) {
    out.push("  project");
    list(all.findings);
  }
  out.push("", `${all.reports.length} pull request${all.reports.length === 1 ? "" : "s"}, ${withFindings.length} with findings: ${severityCounts(every)}`);
  out.push("one pull request with every store: keryx review doctor --pr <url>");
  return `${terminalSafeLines(out)}\n`;
}
