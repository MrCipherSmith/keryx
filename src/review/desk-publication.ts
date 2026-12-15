import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { isPathInside, writeFileAtomic } from "../lib/fs";
import { boardGh, projectGithubConnection, verifyGithubBindingUnchanged, withCurrentGithubBinding, type GithubConnection } from "./board-github";
import { parseDiffHunks, type ReviewComment } from "./bot/post";
import { screenCommentBody } from "./bot/redaction";
import { verifyDeskSubject } from "./desk-run-service";
import { DeskRunStore } from "./desk-run-store";
import { PUBLICATION_DRAFT, PUBLICATION_REQUEST_LIMIT, PUBLICATION_SKIPPED, receiptVerdict, type PublicationAnswer, type PublicationOptionId, type PublicationRequest, type PublicationSettings, type PublicationState } from "./desk-publication-types";
import type { DeskRunKey } from "./desk-run-types";
import { applyReviewOverlay, DESK_TEMPLATE_SELECTION, deskReportEvidence, deskReportFinding, deskReportRecommendation, projectReportSlots, projectReviewOverlay, renderDeskFinding,
  renderDeskReviewReport, reportFindingMetadata, reportTemplateFingerprint, scopedFile, type DeskReportFinding } from "./desk-review-report";
import { namedGithubEnvironment, reviewCommandOptions, reviewTool } from "./github-cli";
import { callGitHub, createGhPort, renderRoundBlock } from "./pr-comments";
import { premiseHoldState } from "./premise";
import { beginPublicationReceipt, confirmPublicationReceipt, dropPublicationReceipt, headMovedLine, mergedLine, publicationMarker, publicationRejection, publicationReviewId, readPublicationCopies, rejectPublication, withPublicationLock } from "./publication-guard";
import { buildRoundBlock, PUBLISHED_BODY_LIMIT, type ReviewEvent } from "./publish";
import { computeReadiness, failingItems } from "./readiness";
import { readRoundNumber } from "./round-record";
import { projectReviewPublication, readReviewState, type Verdict } from "./review-state";
import { reviewStateId } from "./review-state-id";
import { readSessionAttemptBinding, readSessionPublicationSource, SESSION_ATTEMPT_FILE, sessionAttemptId, sessionProjectRoot } from "./session-attempt";
import type { ManagedReviewManifest } from "./types";
import { earlierRoundAttempts, newerRoundOf, type NewerRound } from "./update-round";
import { computeVerdict, premiseRecords, type VerdictFinding } from "./verdict";

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const sha = /^[a-f\d]{40}$/i;
const eventFor: Record<PublicationSettings["verdict"], ReviewEvent> = {
  approve: "APPROVE", suggestions: "APPROVE", changes: "REQUEST_CHANGES", comment: "COMMENT",
};
type Draft = { settings: PublicationSettings; savedAt: string };
/** How many earlier attempts an update round looks through for a draft to take answers from. */
const answerSourceLimit = 8;
type Operation = PublicationRequest | { kind: "automatic"; id: string; settings: PublicationSettings };
type Confirmed = { url: string; event: ReviewEvent; at?: string | undefined; registered?: boolean | undefined };
type Prepared = { receiptDirs: readonly string[]; link?: Awaited<ReturnType<typeof linkedRound>>; state: PublicationState; comments: ReviewComment[]; publicationBody: string; visibleBody: string; discussion?: string };
type Subject = Awaited<ReturnType<typeof verifyDeskSubject>>;
type HeadMoved = NonNullable<PublicationState["headMoved"]>;
type PreviewCache = { key: string; expires: number; subject: Subject; placements?: [string, number[]][]; discussion?: string;
  /** GitHub's definitive answer for one current head: ahead of the reviewed head, or not (diverged, behind, identical). */
  headStatus?: { head: string; ahead: boolean }; baseStatus?: { base: string; ahead: boolean } };
const draftLimit = 3 * PUBLICATION_REQUEST_LIMIT;
const previewCacheLimit = 2 * PUBLICATION_REQUEST_LIMIT;
const previewCacheFile = "publication-preview-cache.json";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const object = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
const text = (v: unknown) => typeof v === "string" ? v.trim() : "";

async function json<T>(root: string, relative: string, limit: number): Promise<T | undefined> {
  const content = await scopedFile(root, relative, limit);
  return content === undefined ? undefined : JSON.parse(content) as T;
}

async function previewSubject(cwd: string, directory: string, key: DeskRunKey, auth: GithubConnection,
  request: Operation, revision: { baseSha: string; headSha: string }): Promise<PreviewCache> {
  const cacheKey = hash([cwd, key, revision, auth.binding, auth.env.GH_TOKEN, auth.env.GITHUB_TOKEN]);
  const cached = request.kind === "preview" && !request.refresh
    ? await json<PreviewCache>(directory, previewCacheFile, previewCacheLimit).catch(() => undefined) : undefined;
  const previous = cached?.key === cacheKey && cached.expires > Date.now() && cached.subject ? cached : undefined;
  // An unbound project can switch its effective gh account without a Keryx binding update.
  if (auth.login && previous) return previous;
  const subject = await verifyDeskSubject(cwd, key, undefined, auth);
  if (previous && previous.subject.baseRefOid === subject.baseRefOid && previous.subject.headRefOid === subject.headRefOid) {
    return { ...previous, subject };
  }
  return { key: cacheKey, expires: Date.now() + 15_000, subject };
}

const projectedVerdict: Record<ReviewEvent, Verdict> = { APPROVE: "approve", COMMENT: "comment", REQUEST_CHANGES: "request-changes" };

async function linkedRound(input: { cwd: string; key: DeskRunKey;
  run: NonNullable<ReturnType<DeskRunStore["byId"]>>["run"]; manifest: ManagedReviewManifest; round: number }) {
  const { cwd, key, run, manifest, round } = input;
  if (run.source !== "session") return;
  if (run.id !== sessionAttemptId(key, manifest.reviewId, round) && run.id !== sessionAttemptId(key, manifest.reviewId, round, run.headSha)) {
    throw new Error("access: The stored package does not match the publication attempt ID.");
  }
  const id = reviewStateId(key.repo, key.number, key.viewer);
  const review = await readReviewState(cwd, id);
  if (!review) return;
  const rounds = review.rounds.filter(row => row.number === round);
  const candidate = rounds[0];
  const packagePath = candidate?.package;
  if (!packagePath || path.isAbsolute(packagePath) || path.normalize(packagePath) !== packagePath ||
      !isPathInside(cwd, path.resolve(cwd, packagePath))) return;
  const [original, binding] = await Promise.all([
    json<ManagedReviewManifest>(cwd, `${packagePath}/manifest.json`, 2 * 1024 * 1024),
    json<Record<string, unknown>>(cwd, `${packagePath}/${SESSION_ATTEMPT_FILE}`, 4096),
  ]);
  if (!original || original.reviewId !== manifest.reviewId) return;
  if (!candidate || rounds.length !== 1 || review.id !== id || review.pr.repositoryId !== key.repositoryId ||
      text(review.pr.repo).toLowerCase() !== key.repo.toLowerCase() || review.pr.number !== key.number ||
      text(review.viewer).toLowerCase() !== key.viewer.toLowerCase() ||
      candidate.baseSha !== run.baseSha || candidate.headSha !== run.headSha ||
      text(original.target?.ref).toLowerCase() !== manifest.target.ref.toLowerCase() || original.target.head !== run.headSha ||
      (sha.test(original.target.base ?? "") && original.target.base !== run.baseSha) ||
      binding?.attemptId !== run.id || binding.repositoryId !== key.repositoryId || binding.number !== key.number ||
      text(binding.viewer).toLowerCase() !== key.viewer.toLowerCase()) {
    throw new Error("access: The package does not match the linked publication attempt.");
  }
  return { packagePath, round, original };
}

function publicationTime(value: unknown): string | undefined {
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
}

function publicationLink(key: DeskRunKey, id: unknown): string | undefined {
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0
    ? `https://github.com/${key.repo}/pull/${key.number}#pullrequestreview-${id}` : undefined;
}

async function publicationDirectories(input: { cwd: string; directory: string; key: DeskRunKey;
  run: NonNullable<ReturnType<DeskRunStore["byId"]>>["run"]; manifest: ManagedReviewManifest; round: number;
  link: Awaited<ReturnType<typeof linkedRound>> }): Promise<readonly string[]> {
  const { cwd, directory, key, run, manifest, round, link } = input;
  if (run.source !== "session") return [directory];
  const source = await readSessionPublicationSource(directory);
  const linked = link && await realpath(path.join(cwd, link.packagePath)).catch(() => {
    throw new Error("access: The original session publication package could not be verified.");
  });
  const original = source ?? linked;
  if (!original || (linked && original !== linked) || await realpath(original).catch(() => undefined) !== original) {
    throw new Error("access: The original session publication package could not be verified.");
  }
  const project = await realpath(cwd);
  const sameProject = isPathInside(project, original) || await sessionProjectRoot(original, {
    KERYX_REVIEW_SESSION_ID: "publication-binding", KERYX_REVIEW_SESSION_PROJECT_ROOT: project,
  }) !== undefined;
  if (!sameProject) throw new Error("access: The original publication package belongs to a different project.");
  const [binding, recorded] = await Promise.all([
    readSessionAttemptBinding(original), link && linked === original
      ? link.original : json<ManagedReviewManifest>(original, "manifest.json", 2 * 1024 * 1024),
  ]);
  // Reuse only the manifest scoped to this same canonical source, and only within this render.
  if (binding?.attemptId !== run.id || binding.repositoryId !== key.repositoryId || binding.number !== key.number ||
      binding.viewer.toLowerCase() !== key.viewer.toLowerCase() || recorded?.reviewId !== manifest.reviewId ||
      text(recorded.target?.ref).toLowerCase() !== manifest.target.ref.toLowerCase() ||
      text(recorded.target.head).toLowerCase() !== run.headSha || (sha.test(recorded.target.base ?? "") &&
        recorded.target.base?.toLowerCase() !== run.baseSha) || (readRoundNumber(original) ?? 1) !== round) {
    throw new Error("access: The original package does not match this publication attempt.");
  }
  return [directory, original];
}

const remoteEvent = (state: unknown): ReviewEvent | undefined =>
  state === "APPROVED" ? "APPROVE" : state === "COMMENTED" ? "COMMENT" : state === "CHANGES_REQUESTED" ? "REQUEST_CHANGES" : undefined;

async function findPreviousPublication(input: { cwd: string; key: DeskRunKey; auth: GithubConnection;
  marker: string; head: string; id?: number | undefined }): Promise<Confirmed | undefined> {
  const { cwd, key, auth, marker, head, id } = input;
  // Do not use the preview cache for recovery. Pin even an unbound account after checking its effective viewer.
  await verifyDeskSubject(cwd, key, undefined, auth);
  const pinned = auth.login ? auth : { ...auth, login: key.viewer, env: await namedGithubEnvironment(cwd, key.viewer, auth.env) };
  if (pinned !== auth) await verifyDeskSubject(cwd, key, undefined, pinned);
  const resource = `repos/${key.repo}/pulls/${key.number}/reviews`;
  const args = id === undefined ? ["--paginate", `${resource}?per_page=100`, "--slurp"] : [`${resource}/${id}`];
  let response: unknown;
  try {
    response = JSON.parse(await boardGh(cwd, ["api", "--hostname", "github.com", ...args], pinned)) as unknown;
  } catch {
    // A missing review (or failed read) is not proof that nothing was posted. Recheck the project binding before returning.
    verifyGithubBindingUnchanged(pinned);
    return undefined;
  }
  const rows: unknown[] = id !== undefined ? [response] : Array.isArray(response) ? response.flat(1) : [];
  const matches = rows.flatMap(item => {
    const row = object(item);
    const event = remoteEvent(row?.state);
    const url = publicationLink(key, row?.id);
    if (!url || !event || publicationReviewId(row?.html_url, key) !== row?.id ||
        text(object(row?.user)?.login).toLowerCase() !== key.viewer.toLowerCase() || row?.commit_id !== head ||
        (id === undefined ? typeof row.body !== "string" || row.body.trimEnd().split(/\r?\n/).at(-1) !== marker : row.id !== id)) return [];
    return [{ url, event, at: publicationTime(row.submitted_at) }];
  });
  return matches.length === 1 ? matches[0] : undefined;
}

async function projectConfirmed(input: { cwd: string; key: DeskRunKey; run: NonNullable<ReturnType<DeskRunStore["byId"]>>["run"];
  link: NonNullable<Awaited<ReturnType<typeof linkedRound>>>; receipt: Confirmed; auth: GithubConnection }) {
  const { cwd, key, run, link, receipt, auth } = input;
  await verifyDeskSubject(cwd, key, undefined, auth);
  verifyGithubBindingUnchanged(auth);
  try {
    const review = await readReviewState(cwd, reviewStateId(key.repo, key.number, key.viewer));
    // Relinking needs an atomic change under the review-state lock; do not guess which older row belongs to this receipt.
    if (review?.publications.some(row => row.round === link.round && row.headSha === run.headSha &&
        publicationReviewId(row.url, key) === undefined)) return "upgrade" as const;
    await projectReviewPublication(cwd, { key, packagePath: link.packagePath, round: link.round, baseSha: run.baseSha, headSha: run.headSha,
      url: receipt.url, verdict: projectedVerdict[receipt.event], at: receipt.at, registered: receipt.registered });
    return "ok" as const;
  } catch {
    return "failed" as const; // The confirmed receipt remains authoritative; another preview retries the projection.
  }
}

async function publicationDiscussion(cwd: string, key: DeskRunKey, auth: GithubConnection) {
  const base = `repos/${key.repo}`;
  const resources = [`pulls/${key.number}/reviews`, `pulls/${key.number}/comments`, `issues/${key.number}/comments`];
  const pages = await Promise.all(resources.map(resource => boardGh(cwd, [
    "api", "--hostname", "github.com", "--paginate", "--slurp", `${base}/${resource}?per_page=100`,
  ], auth)));
  return hash(pages);
}

/**
 * Whether the reviewed head is still in the pull request: GitHub reports the current head `ahead` of it.
 * Anything else (a force-push or rebase reports `diverged`, an older head `behind`) or any failed read, a transient
 * `unavailable:` included, keeps the refusal: posting `commit_id` for a commit outside the PR is never attempted, the
 * draft still saves locally, and a refresh asks again. A definitive status is cached per current head (T14 B5); a failed
 * read is not, so the next preview asks again.
 */
async function reviewedHeadInPull(cwd: string, key: DeskRunKey, auth: GithubConnection, cache: PreviewCache,
  reviewedHead: string, currentHead: string): Promise<boolean> {
  if (cache.headStatus?.head === currentHead) return cache.headStatus.ahead;
  let status: string;
  try {
    status = (await boardGh(cwd, ["api", "--hostname", "github.com",
      `repos/${key.repo}/compare/${reviewedHead}...${currentHead}?per_page=1`, "--jq", ".status"], auth)).trim();
  } catch {
    return false; // Fail closed, as described above.
  }
  if (!["ahead", "behind", "diverged", "identical"].includes(status)) return false;
  cache.headStatus = { head: currentHead, ahead: status === "ahead" };
  return status === "ahead";
}

/**
 * Whether the pull request's base only moved forward from the reviewed base: GitHub reports the current base `ahead` of
 * it. The base branch advancing is routine; with the head unchanged the pull request's own changes are the reviewed ones.
 * A retarget or a rewritten base (`diverged`, `behind`) or any failed read fails closed, as for the head.
 */
async function baseAdvancedFrom(cwd: string, key: DeskRunKey, auth: GithubConnection, cache: PreviewCache,
  reviewedBase: string, currentBase: string): Promise<boolean> {
  if (cache.baseStatus?.base === currentBase) return cache.baseStatus.ahead;
  let status: string;
  try {
    status = (await boardGh(cwd, ["api", "--hostname", "github.com",
      `repos/${key.repo}/compare/${reviewedBase}...${currentBase}?per_page=1`, "--jq", ".status"], auth)).trim();
  } catch {
    return false;
  }
  if (!["ahead", "behind", "diverged", "identical"].includes(status)) return false;
  cache.baseStatus = { base: currentBase, ahead: status === "ahead" };
  return status === "ahead";
}

/** The finding answers of the newest earlier attempt that saved a publication draft; never its other settings. */
async function earlierAnswers(directories: readonly string[]): Promise<Record<string, unknown> | undefined> {
  for (const directory of directories) {
    // An unreadable earlier draft only means nothing is pre-selected from it; the current draft does not depend on it.
    const earlier = await json<Draft>(directory, PUBLICATION_DRAFT, draftLimit).catch(() => undefined);
    if (earlier) return object(object(object(earlier)?.settings)?.answers);
  }
}

async function prepare(input: {
  cwd: string; directory: string; run: NonNullable<ReturnType<DeskRunStore["byId"]>>["run"];
  key: DeskRunKey; auth: GithubConnection; request: Operation; current: boolean; headMoved?: HeadMoved; cache: PreviewCache;
  /** The pull request is open on the reviewed base. */
  open: boolean;
  /** The pull request was merged: the draft is a Comment for it. */
  merged: boolean;
  /** The pull request was merged at another commit than the reviewed one: a general comment only, no inline lines. */
  mergedHead?: string | undefined;
  /** Earlier-round attempts of the same Review, newest first: an attempt without a draft of its own takes their answers. */
  earlier: readonly string[];
  /** A later round of the same Review exists: this attempt is superseded and is not published as is (T14 B6). */
  newerRound?: NewerRound | undefined;
}): Promise<Prepared> {
  const { cwd, directory, run, key, auth, request, current, open, merged, mergedHead, headMoved, cache, earlier, newerRound } = input;
  const packageDir = path.join(directory, "package");
  const target = `https://github.com/${key.repo}/pull/${key.number}`;
  const manifest = await json<ManagedReviewManifest>(directory, "package/manifest.json", 2 * 1024 * 1024);
  if (text(manifest?.target?.ref).toLowerCase() !== target.toLowerCase() ||
      manifest?.target?.base !== run.baseSha || manifest.target.head !== run.headSha) {
    throw new Error("configuration: This review has no matching local package to publish.");
  }
  if (!manifest || typeof manifest.reviewId !== "string" || !manifest.reviewId) {
    throw new Error("configuration: This review has no matching local package identity.");
  }
  const roundNumber = readRoundNumber(packageDir) ?? 1;
  const [recorded, verdict, draft, skipped, { overlay, overlayWarning }, readiness, report, link] = await Promise.all([
    premiseRecords(packageDir), computeVerdict(packageDir),
    json<Draft>(directory, PUBLICATION_DRAFT, draftLimit),
    scopedFile(directory, PUBLICATION_SKIPPED, 64),
    projectReviewOverlay(cwd), computeReadiness(packageDir), scopedFile(directory, "package/report.md", 2 * 1024 * 1024),
    linkedRound({ cwd, key, run, manifest, round: roundNumber }),
  ]);
  const receiptDirs = await publicationDirectories({ cwd, directory, key, run, manifest, round: roundNumber, link });
  const [copies, rejection] = await Promise.all([readPublicationCopies(receiptDirs, key), publicationRejection(receiptDirs)]);
  const receipt = copies.conflict ? undefined : copies.receipt;
  const recordFor = (entry: VerdictFinding) => recorded.records.find(row =>
    row.id === entry.id && (!row.reviewer || row.reviewer === entry.reviewer));
  const questionId = (entry: VerdictFinding) => text(recordFor(entry)?.global_id) || entry.id;
  const questions = verdict.held.map<PublicationState["questions"][number]>(entry => {
    const premise = object(recordFor(entry)?.premise);
    const id = questionId(entry);
    const labels = Array.isArray(premise?.options) ? [...new Set(premise.options.map(text).filter(Boolean))] : [];
    const options = labels.map(label => ({
      // Store the option's identity, so a reordered report never changes a saved choice.
      id: `option:${createHash("sha256").update(JSON.stringify([id, label])).digest("hex")}` as PublicationOptionId,
      label,
    }));
    const question = { id, text: text(premise?.question) || entry.problem };
    const recommendation = premise?.verdict === "challenged" ? "dismiss" as const : "uphold" as const;
    return options.length ? { ...question, options } : { ...question, recommendation };
  });
  const saved = request.settings ?? draft?.settings;
  // An edit is taken from the request only when the request names one; otherwise from the saved draft, where an agent's
  // edit (an `edit` request) lands while a dialog may already be open on older settings.
  const override = request.settings && Object.hasOwn(request.settings, "bodyOverride")
    ? request.settings.bodyOverride : draft?.settings?.bodyOverride;
  const bodyOverride = typeof override === "string" && override.trim() !== "" ? override : undefined;
  // An update round starts with the answers given to the same findings before; only answers, never the verdict or content.
  const savedAnswers: Record<string, unknown> | undefined = saved?.answers ?? await earlierAnswers(earlier);
  const selections = new Map<string, PublicationAnswer>();
  const selectedLabels = new Map<string, string>();
  for (const question of questions) {
    if (!savedAnswers || !Object.hasOwn(savedAnswers, question.id)) continue;
    const answer = savedAnswers[question.id];
    if (question.options) {
      const selected = question.options.find(option => option.id === answer);
      if (selected) {
        selections.set(question.id, selected.id);
        selectedLabels.set(question.id, selected.label);
      }
    } else if (answer === "uphold" || answer === "dismiss") selections.set(question.id, answer);
  }
  const answers = Object.fromEntries(selections);
  const metadata = reportFindingMetadata(report);
  const forReport = (entry: VerdictFinding) => deskReportFinding(entry, recordFor(entry), metadata.get(entry.id));
  const findings = [...verdict.open, ...verdict.minors, ...(verdict.info ?? [])].map(forReport);
  for (const entry of verdict.held) {
    const id = questionId(entry);
    const selectedAnswer = selectedLabels.get(id);
    if (selectedAnswer || selections.get(id) === "uphold") findings.push({
      ...forReport(entry), ...(selectedAnswer && { selectedAnswer }),
    });
  }
  // A finding collected from someone else's pull-request comment is theirs and already on GitHub. It counts in the round,
  // but the published review neither lists it as ours nor lets it set the recommended verdict.
  const external = new Set([...verdict.open, ...verdict.minors, ...(verdict.info ?? []), ...verdict.held]
    .filter(entry => entry.external === true).map(entry => entry.id));
  const publishable = findings.filter(finding => !external.has(finding.id) &&
    (finding.severity !== "info" || finding.question || finding.locationClass === "pr-process"));
  const answered = questions.every(question => Object.hasOwn(answers, question.id));
  const failing = failingItems(readiness).filter(item =>
    item.id !== "premise-decisions" || !answered ||
    recorded.records.some(row => premiseHoldState(row, recorded.decisions) === "awaiting" && !Object.hasOwn(answers, text(row.global_id ?? row.id))));
  const complete = run.result?.coverage === "complete" && failing.length === 0;
  const discussion = overlay?.kind === "slots" && overlay.rereadDiscussion && (current || headMoved || merged) &&
    (request.kind === "preview" || request.kind === "submit" || request.kind === "automatic")
    ? cache.discussion ?? await publicationDiscussion(cwd, key, auth) : undefined;
  if (discussion) cache.discussion = discussion;
  const verdictOverride = saved?.verdictOverride === undefined ? saved?.verdict ?? null : saved.verdictOverride;
  const settings: PublicationSettings = headMoved
    // The as-is variant is a Comment only, and the current diff cannot place lines on the reviewed commit.
    ? { inline: false, general: saved?.general ?? true, keryxTemplate: true, overlay: !!overlay,
      verdict: "comment", verdictOverride: "comment", answers }
    // A merged pull request takes a Comment only. Merged at the reviewed commit its diff is the reviewed one, so inline
    // comments still place; merged at another commit they cannot.
    : merged ? { inline: mergedHead ? false : saved?.inline ?? false, general: saved?.general ?? true, keryxTemplate: true, overlay: !!overlay,
      verdict: "comment", verdictOverride: "comment", answers }
    : { inline: saved?.inline ?? false, general: saved?.general ?? true, keryxTemplate: true,
      overlay: !!overlay, verdict: verdictOverride ?? deskReportRecommendation(complete, publishable), verdictOverride, answers };
  if (bodyOverride !== undefined) settings.bodyOverride = bodyOverride;
  const largestAnswers = Object.fromEntries(questions.map(question => [question.id, question.options?.[0]?.id ?? "dismiss"]));
  const answerLimitExceeded = Buffer.byteLength(JSON.stringify({
    kind: "submit", id: request.id, settings: { ...settings, answers: largestAnswers }, digest: "0".repeat(64),
  })) > PUBLICATION_REQUEST_LIMIT;
  const comments: ReviewComment[] = [];
  const inBody: DeskReportFinding[] = [];
  const revision = { repo: key.repo, head: run.headSha };
  let inlineUnavailable = false;
  if (settings.inline && (current || merged && !mergedHead) && publishable.some(finding => finding.file && finding.line)) {
    try {
      let hunks: Map<string, Set<number>>;
      if (Array.isArray(cache.placements) && cache.placements.every(entry =>
        Array.isArray(entry) && typeof entry[0] === "string" && Array.isArray(entry[1]))) {
        hunks = new Map(cache.placements.map(([file, lines]) => [file, new Set(lines)]));
      }
      else {
        const diff = await boardGh(cwd, ["api", "--hostname", "github.com", "-H", "Accept: application/vnd.github.v3.diff",
          `repos/${key.repo}/pulls/${key.number}`], auth);
        hunks = parseDiffHunks(diff);
        if (request.kind === "preview") cache.placements = [...hunks].map(([file, lines]) => [file, [...lines]]);
      }
      for (const finding of publishable) {
        if (finding.file && finding.line && !finding.question && finding.locationClass !== "pre-existing" && finding.locationClass !== "pr-process" &&
            hunks.get(finding.file)?.has(finding.line)) {
          comments.push({ path: finding.file, line: finding.line, side: "RIGHT",
            body: renderDeskFinding({ ...finding, locationClass: "in-diff" }, revision) });
        } else inBody.push(finding);
      }
    } catch (error) {
      if (!(error instanceof Error && error.message.startsWith("unavailable:"))) throw error;
      inlineUnavailable = true;
      inBody.push(...publishable);
    }
  } else inBody.push(...publishable);
  if (request.kind === "preview") {
    const encoded = JSON.stringify(cache);
    if (Buffer.byteLength(encoded) <= previewCacheLimit) {
      await writeFileAtomic(path.join(directory, previewCacheFile), encoded, { mode: 0o600 }).catch(() => undefined);
    }
  }
  const solo = run.options?.orchestrator === false;
  const slots = projectReportSlots(overlay, report, roundNumber, settings.verdict, !solo);
  const emptyOverlay = overlay?.kind === "slots" && Object.keys(slots).length === 0;
  const coverageNote = complete ? "" : solo
    ? "**Single-reviewer coverage.**"
    : `**Partial review.** Reviewer coverage or readiness is incomplete.${failing.length ? ` Open checks: ${failing.map(item => item.id).join(", ")}.` : ""}`;
  const reported = verdict.reportedReviewers.length ? ` Reviewers: ${verdict.reportedReviewers.join(", ")}.` : "";
  const refuted = recorded.records.flatMap(row => {
    const verification = object(row.verification);
    const evidence = text(verification?.evidence);
    return verification?.verdict === "refuted" && evidence && typeof row.id === "string"
      ? [{ id: row.id, decision: `Refuted — ${evidence}` }] : [];
  });
  for (const entry of verdict.held) {
    if (selections.get(questionId(entry)) === "dismiss") refuted.push({ id: entry.id, decision: "Dismissed by the operator." });
  }
  const summary = renderDeskReviewReport({
    ...revision, base: run.baseSha, round: roundNumber, verdict: settings.verdict,
    findings: settings.general ? publishable : publishable.filter(finding => !inBody.includes(finding)),
    bodyFindings: settings.general ? inBody : [], inlineCount: comments.length, omittedCount: settings.general ? 0 : inBody.length,
    evidenceLevel: deskReportEvidence(report), coverageNote,
    slots,
    ...(settings.general && { refuted }),
    howRun: `${solo ? "Single reviewer" : "Review orchestrator"} · ${run.options?.mode === "auto" ? "Auto" : "Manual"}.${reported}`,
  });
  let body = applyReviewOverlay(summary, overlay);
  if (headMoved) body = `${headMovedLine(headMoved)}\n\n${body}`;
  else if (merged) body = `${mergedLine(run.headSha, mergedHead)}\n\n${body}`;
  const generatedBody = body;
  // The edit replaces everything the preview shows; the round block below then lists only the findings it still names.
  const edited = bodyOverride !== undefined && settings.general;
  if (edited) body = bodyOverride;
  const visibleBody = body;
  const round = buildRoundBlock({ body, round: roundNumber,
    reviewId: manifest.reviewId, reviewedHead: run.headSha, findings: settings.general ? inBody : [] });
  body += `\n\n${renderRoundBlock(round)}`;
  const marker = publicationMarker(request.id);
  body += `\n\n${marker}`;
  const id = publicationReviewId(receipt?.url, key);
  const legacyPrUrl = receipt?.url === target;
  const event = receipt?.event;
  let confirmed: Confirmed | undefined;
  if (request.kind === "preview" && receipt && (receipt.url === undefined || legacyPrUrl || id !== undefined)) {
    const commit = receipt.commit ?? run.headSha;
    if (commit === run.headSha || (mergedHead && commit === mergedHead))
      confirmed = await findPreviousPublication({ cwd, key, auth, marker, head: commit, id });
    if (confirmed && event && event !== confirmed.event) confirmed = undefined;
    if (confirmed) {
      confirmed.registered = confirmed.at === undefined;
      confirmed.at ??= new Date().toISOString();
      verifyGithubBindingUnchanged(auth);
      for (const dir of receiptDirs) await confirmPublicationReceipt(dir, confirmed.url, { ...confirmed, commit });
      await writeFileAtomic(path.join(directory, "publication-verified.json"), JSON.stringify({ url: confirmed.url, event: confirmed.event, commit }), { mode: 0o600 });
    }
  }
  const projection = request.kind === "preview" && link && confirmed &&
    await projectConfirmed({ cwd, key, run, link, receipt: confirmed, auth });
  const publishedUrl = confirmed?.url;
  // A package-supplied verdict is not provenance; the checked GitHub event is authoritative.
  const publishedVerdict = confirmed && receiptVerdict({ event: confirmed.event });
  const publicationUncertain = !confirmed && (copies.conflict || !!receipt);
  // A further push changes the current head, so it must make an earlier as-is preview stale.
  const digest = hash([request.id, key, run.headSha, settings, body, comments, questions, discussion, rejection,
    ...(headMoved ? [headMoved.currentHead] : []), ...(merged ? ["merged", mergedHead ?? run.headSha] : [])]);
  const approval = eventFor[settings.verdict] === "APPROVE";
  const templateChanged = request.kind === "automatic" &&
    await json<string>(directory, DESK_TEMPLATE_SELECTION, 128) !== reportTemplateFingerprint(overlay);
  const blockedReason = publishedUrl ? projection === "upgrade"
    ? "This review has already been published. The local record needs an upgrade to reconcile its legacy publication; do not repost."
    : projection === "failed"
    ? "This review has already been published. The local review record could not be updated; refresh to retry."
    : "This review has already been published."
    : copies.conflict ? "The publication receipts disagree. The result is unknown; check the pull request."
    : receipt?.url !== undefined || receipt?.posted === true ? "Publication was recorded, but its details could not be confirmed."
    : receipt ? "A previous submission has an unknown result. Check the pull request before sending another review."
    // A closed pull request or a changed base comes first: no round of this review can publish then (T16 B2).
    : !current && !merged && (!open || !headMoved && newerRound === undefined)
      ? "The pull request is closed or its revision moved. You can still save this draft locally."
    : !current && !merged && newerRound !== undefined ? supersededReason(newerRound)
    : answerLimitExceeded ? "This review has too many answers to submit together. Split the review into smaller runs."
    : !answered ? "Answer each finding question before publishing."
    : overlay?.kind === "slots" && !settings.general ? "Enable General comment to include the project report overlay."
    : request.kind === "automatic" && (headMoved || skipped || rejection.length > 0 || !complete || overlayWarning || emptyOverlay || templateChanged || overlay?.requiresApproval)
      ? "This review needs a publication decision in Desktop."
    : !englishReviewText([visibleBody, ...comments.map(comment => comment.body)].join("\n"))
      ? "GitHub reviews must be written in English. This draft contains non-English prose."
    : approval && !complete ? "A partial review cannot approve. Select Comment only or Request changes."
    : inlineUnavailable ? "The pull request diff is unavailable. Retry or turn off inline comments."
    : comments.length > 100 || body.length > PUBLISHED_BODY_LIMIT || comments.some(comment => comment.body.length > PUBLISHED_BODY_LIMIT)
      ? "This draft exceeds the GitHub review size limit. Change what is included or split the review."
    : !settings.general && !comments.length ? headMoved || mergedHead
      ? "Enable General comment. Inline comments are not available when publishing for an earlier commit."
      : "Enable General comment or select inline comments that are on the diff." : undefined;
  return { link, receiptDirs, state: { version: 1, settings, body: visibleBody, ...(edited && { edited: true as const, generatedBody }),
    inlineCount: comments.length, inlineComments: comments,
    questions: answerLimitExceeded ? [] : questions, overlayAvailable: !!overlay && !emptyOverlay,
    ...(overlay?.requiresApproval && { overlayRequiresApproval: true }),
    canSubmit: !blockedReason, digest, ...(blockedReason ? { blockedReason } : {}),
    ...(overlayWarning ? { overlayWarning } : emptyOverlay ? { overlayWarning: "This draft has no project overlay content. Only the Keryx template is shown." } : {}),
    ...(draft ? { savedAt: draft.savedAt } : {}), ...(publishedUrl ? { publishedUrl } : skipped ? { skipped: true } : {}),
    ...(publishedVerdict && { publishedVerdict }), ...(publicationUncertain && { publicationUncertain: true as const }),
    ...(headMoved && { headMoved }), ...(merged && { merged: true as const }) },
    comments, publicationBody: body, visibleBody, ...(discussion && { discussion }) };
}

/** Why a superseded attempt is not published, in terms of what its newer round can do (T16 B1). */
function supersededReason({ round, status }: NewerRound): string {
  if (status === "running") return `Round ${round} of this review is still running. Publish from it when it finishes. You can still save this draft locally.`;
  if (status === "no-result") return `Round ${round} of this review is newer but has no result. Start a new round or save this draft locally.`;
  return `Round ${round} of this review is newer. Publish from that round. You can still save this draft locally.`;
}

function englishReviewText(body: string): boolean {
  // Ignore source quotations and identifiers. Generated prose is requested in English at review time.
  const prose = body.replace(/^`{3,}[^\n]*\n[\s\S]*?^`{3,}[^\n]*$/gm, "").replace(/`+[^`\n]+`+/g, "")
    .replace(/^\s*>.*$/gm, "").replace(/https?:\/\/\S+/g, "");
  return !/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(prose);
}

export function requestDeskPublication(cwd: string, key: DeskRunKey, request: PublicationRequest,
  confirmSubmit?: (state: PublicationState) => Promise<void>): Promise<PublicationState> {
  return publication(cwd, key, request, confirmSubmit);
}

export async function publishCompletedDeskReview(cwd: string, key: DeskRunKey, id: string): Promise<void> {
  await publication(cwd, key, { kind: "automatic", id, settings: {
    inline: false, general: true, keryxTemplate: true, overlay: true,
    verdict: "comment", verdictOverride: "comment", answers: {},
  } });
}

async function publication(cwd: string, key: DeskRunKey, request: Operation,
  confirmSubmit?: (state: PublicationState) => Promise<void>): Promise<PublicationState> {
  if (!uuid.test(request.id) || !/^[\w-]+\/[\w.-]+$/.test(key.repo) || !Number.isSafeInteger(key.number) || key.number < 1) {
    throw new Error("configuration: Invalid review publication target.");
  }
  const connection = await projectGithubConnection(cwd, process.env, key.viewer);
  const store = new DeskRunStore(undefined, true);
  const directory = store.directory(request.id);
  try {
    if (!store.byId(request.id)) throw new Error("access: A verified local review for this account and pull request was not found.");
  } finally { store.close(); }
  const confirmation: { discussion?: string } = {};
  const input = { cwd, key, request, confirmSubmit, connection, directory, confirmation };
  if (request.kind !== "submit") return withPublicationLock(directory, () => publicationLocked(input));
  const initial = await withPublicationLock(directory, async () => {
    const state = await publicationLocked({ ...input, preflight: true });
    return { state, draft: await scopedFile(directory, PUBLICATION_DRAFT, draftLimit) };
  });
  // Human interaction must not hold the attempt lock. Everything is checked again under the lock afterwards.
  await confirmSubmit?.(initial.state);
  return withPublicationLock(directory, async () => {
    verifyGithubBindingUnchanged(connection);
    if (initial.draft !== await scopedFile(directory, PUBLICATION_DRAFT, draftLimit)) {
      throw new Error("stale: The review draft changed. Refresh it before submitting.");
    }
    return publicationLocked(input);
  });
}

async function publicationLocked(input: { cwd: string; key: DeskRunKey; request: Operation;
  confirmSubmit: ((state: PublicationState) => Promise<void>) | undefined; connection: GithubConnection; directory: string;
  preflight?: boolean; confirmation: { discussion?: string } }): Promise<PublicationState> {
  const { cwd, key, request, confirmSubmit, connection, directory, preflight, confirmation } = input;
  const store = new DeskRunStore(undefined, true);
  const { attempt, earlier, newerRound } = (() => {
    try {
      const found = store.byId(request.id);
      if (!found) return { attempt: found, earlier: [] as string[], newerRound: undefined };
      // One rule for the attempts before this round (update-round.ts): same Review, earlier rounds, not withdrawn. The
      // rules read placement only, so the lean query serves them without reports, receipts or transcripts (T16 B6).
      const placements = store.roundPlacements(found.key);
      return { attempt: found, newerRound: newerRoundOf(placements, found.run),
        earlier: earlierRoundAttempts(placements, found.run).slice(0, answerSourceLimit).map(item => store.directory(item.id)) };
    } finally { store.close(); }
  })();
  const run = attempt?.run;
  if (!attempt || !run?.result?.reviewed || run.source === "existing" ||
      (run.state !== "completed" && run.state !== "partial") ||
      attempt.cwd !== cwd || (request.kind === "automatic" && (!run.options?.autoPublish || run.state !== "completed" || run.decision)) ||
      attempt.key.number !== key.number || attempt.key.repositoryId !== key.repositoryId ||
      attempt.key.repo.toLowerCase() !== key.repo.toLowerCase() || attempt.key.viewer.toLowerCase() !== key.viewer.toLowerCase() ||
      !sha.test(run.baseSha) || !sha.test(run.headSha) ||
      run.result.reviewed.baseSha !== run.baseSha || run.result.reviewed.headSha !== run.headSha) {
    throw new Error("access: A verified local review for this account and pull request was not found.");
  }
  const cache = await previewSubject(cwd, directory, key, connection, request, run);
  const pr = cache.subject;
  // The base branch moving forward under an open pull request is routine and does not change what was reviewed.
  const baseAdvanced = pr.state === "OPEN" && pr.baseRefOid !== run.baseSha && sha.test(pr.baseRefOid) &&
    await baseAdvancedFrom(cwd, key, connection, cache, run.baseSha, pr.baseRefOid);
  const open = pr.state === "OPEN" && (pr.baseRefOid === run.baseSha || baseAdvanced);
  const current = open && pr.headRefOid === run.headSha;
  // Merged while or after the round ran: the review still reaches the author, as a post-merge Comment only. Merged at
  // another commit than the reviewed one it is a general comment pinned to the merged head. A superseded round stays
  // unpublished: a later round of the same Review speaks for it.
  const merged = pr.state === "MERGED" && newerRound === undefined && sha.test(pr.headRefOid);
  const mergedHead = merged && pr.headRefOid !== run.headSha ? pr.headRefOid : undefined;
  if (request.kind === "automatic" && merged) throw new Error("configuration: This review needs a publication decision in Desktop.");
  // Automatic publication never posts the as-is variant, so it is refused before any further GitHub read.
  if (request.kind === "automatic" && open && !current) throw new Error("configuration: This review needs a publication decision in Desktop.");
  // Same base, a newer head that still contains the reviewed commit: the draft becomes the as-is Comment for it.
  // An attempt a later round of its Review superseded is never published as is: that round may already cover the new head.
  const headMoved: HeadMoved | undefined = open && !current && newerRound === undefined && sha.test(pr.headRefOid) &&
    await reviewedHeadInPull(cwd, key, connection, cache, run.headSha, pr.headRefOid)
    ? { reviewedHead: run.headSha, currentHead: pr.headRefOid } : undefined;
  // The write requires the PR exactly as rendered: the reviewed range, or the as-is variant's current head.
  const expected = headMoved ? { baseSha: run.baseSha, headSha: headMoved.currentHead } : run;
  const render = () => prepare({ cwd, directory, run, key, auth: connection, request, current, open, merged, mergedHead, ...(headMoved && { headMoved }), cache, earlier, newerRound });
  // The write requires the PR exactly as rendered. A merged pull request is read again: still merged, at the same commit.
  // An open one whose base moved is read again too: still open at the rendered head, its base still ahead of the reviewed.
  const verifySubject = async (auth: GithubConnection) => {
    if (!merged && !baseAdvanced) {
      await verifyDeskSubject(cwd, key, expected, auth);
      return;
    }
    const now = await verifyDeskSubject(cwd, key, undefined, auth);
    if (!merged) {
      if (now.state !== "OPEN" || now.headRefOid !== expected.headSha ||
          now.baseRefOid !== pr.baseRefOid && !(sha.test(now.baseRefOid) && await baseAdvancedFrom(cwd, key, auth, cache, run.baseSha, now.baseRefOid))) {
        throw new Error("stale: The pull request changed. Refresh the preview and check the draft before publishing.");
      }
      return;
    }
    if (now.state !== "MERGED" || now.headRefOid !== pr.headRefOid) {
      throw new Error("stale: The pull request changed. Refresh the preview and check the draft before publishing.");
    }
  };
  const { state, comments, publicationBody, visibleBody, discussion, link, receiptDirs } = await render();
  if (request.kind === "preview") {
    verifyGithubBindingUnchanged(connection);
    return state;
  }
  if (request.kind === "skip") {
    if (state.publishedUrl) return state;
    await writeFileAtomic(path.join(directory, PUBLICATION_SKIPPED), "true", { mode: 0o600 });
    return { ...state, skipped: true };
  }
  const savedAt = new Date().toISOString();
  if (request.kind === "edit") {
    verifyGithubBindingUnchanged(connection);
    const { bodyOverride: _previous, ...kept } = state.settings;
    const body = request.body === null || request.body.trim() === "" ? undefined : request.body;
    const edited: Draft = { settings: body === undefined ? kept : { ...kept, bodyOverride: body }, savedAt };
    const encoded = JSON.stringify(edited);
    if (Buffer.byteLength(encoded) > draftLimit) throw new Error("configuration: The edited review is too large to save. Shorten it.");
    await writeFileAtomic(path.join(directory, "publication-draft.json"), encoded, { mode: 0o600 });
    return { ...(await render()).state, savedAt };
  }
  const draft: Draft = { settings: state.settings, savedAt };
  const encoded = JSON.stringify(draft);
  if (Buffer.byteLength(encoded) > draftLimit) throw new Error("configuration: The review settings are too large to save. Split the review.");
  const save = () => writeFileAtomic(path.join(directory, PUBLICATION_DRAFT), encoded, { mode: 0o600 });
  if (request.kind === "save") {
    // A posted review's settings are its record: a later save would change the verdict the board shows for it.
    if (state.publishedUrl) throw new Error("configuration: This review has already been published.");
    verifyGithubBindingUnchanged(connection);
    await save();
    return { ...state, savedAt };
  }
  if (request.kind === "submit" && !preflight && confirmation.discussion && confirmation.discussion !== discussion) {
    throw new Error("stale: The pull request discussion changed. Refresh the preview and check the draft before publishing.");
  }
  if (request.kind === "submit" && request.digest !== state.digest) throw new Error("stale: The review preview changed. Refresh it before submitting.");
  if (!state.canSubmit) throw new Error(`configuration: ${state.blockedReason}`);
  if (request.kind === "submit" && !confirmSubmit) throw new Error("permission: Confirm the exact review before publishing.");
  const outbound = { event: eventFor[state.settings.verdict], body: publicationBody, comments, commit_id: mergedHead ?? run.headSha };
  // The text a person reads is screened: the visible body and each inline comment. The round block and the marker
  // appended to it are generated from ids, paths and line numbers the visible body already prints, plus commit and
  // quote hashes, and those hashes and numeric ids read as secrets and phone numbers to the screen.
  for (const body of [visibleBody, ...comments.map(comment => comment.body)]) {
    if (!(await screenCommentBody(cwd, body)).ok) {
      throw new Error("configuration: The security output check withheld this draft. Review the selected content before submitting.");
    }
  }
  if (preflight) {
    if (discussion) confirmation.discussion = discussion;
    verifyGithubBindingUnchanged(connection);
    return state;
  }
  await verifySubject(connection);
  // Pin only after independently verifying the active viewer with the default connection.
  const auth: GithubConnection = connection.login ? connection : {
    ...connection, login: key.viewer, env: await namedGithubEnvironment(cwd, key.viewer, connection.env),
  };
  if (auth !== connection) await verifySubject(auth);
  if (discussion && discussion !== await publicationDiscussion(cwd, key, auth)) {
    throw new Error("stale: The pull request discussion changed. Refresh the preview and check the draft before publishing.");
  }
  await save();
  // Persist the intent before the network call. A lost response must not cause a duplicate review.
  const begun: string[] = [];
  try {
    for (const dir of receiptDirs) {
      await beginPublicationReceipt(dir, outbound.commit_id);
      begun.push(dir);
    }
  } catch (error) {
    const cleanup = await Promise.allSettled(begun.map(dropPublicationReceipt));
    const failures = cleanup.flatMap(result => result.status === "rejected" ? [result.reason] : []);
    if (failures.length) throw new AggregateError([error, ...failures], "Could not roll back publication intent.", { cause: error });
    throw error;
  }
  const options = reviewCommandOptions(cwd, auth.env);
  let rejected: number | undefined;
  let postStarted = false;
  const port = createGhPort(async (argv, stdin) => {
    const proc = withCurrentGithubBinding(auth, () => Bun.spawn([reviewTool("gh", auth.env), "api", "--hostname", "github.com", ...argv.slice(2)], {
      cwd, env: options.env, stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
      stdout: "pipe", stderr: "pipe", signal: AbortSignal.timeout(options.timeout),
    }));
    postStarted = true;
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (exitCode !== 0) {
      const status = /\(HTTP (400|401|403|404|422)\)/.exec(stderr)?.[1];
      if (status) rejected = Number(status);
    }
    return { stdout, stderr: "", exitCode };
  });
  let posted: unknown;
  try {
    posted = await callGitHub(port, { method: "POST", path: `repos/${key.repo}/pulls/${key.number}/reviews`, body: outbound });
  } catch (error) {
    if (rejected !== undefined || !postStarted) {
      if (rejected !== undefined) await rejectPublication(receiptDirs);
      else for (const dir of receiptDirs) await dropPublicationReceipt(dir);
      // eslint-disable-next-line preserve-caught-error -- GitHub errors can contain private review bodies.
      if (rejected === 422) throw new Error("configuration: GitHub rejected this review. Check the verdict and inline comments. Authors cannot approve their own pull requests.");
      // eslint-disable-next-line preserve-caught-error -- GitHub errors can contain private review bodies.
      if (rejected !== undefined) throw new Error("permission: GitHub refused the review. Check the project's account and its permission to submit reviews.");
      if (error instanceof Error && /^(access|configuration):/.test(error.message)) throw error;
      // eslint-disable-next-line preserve-caught-error -- Subprocess errors can include private arguments.
      throw new Error("unavailable: GitHub CLI could not start. Retry when it is available.");
    }
    // eslint-disable-next-line preserve-caught-error -- GitHub subprocess errors may contain private response bodies.
    throw new Error("unavailable: Submission could not be confirmed. Check the pull request before sending another review.");
  }
  const response = object(posted);
  const publishedUrl = publicationLink(key, response?.id);
  if (!publishedUrl || (response?.html_url !== undefined && publicationReviewId(response.html_url, key) !== response.id)) {
    throw new Error("unavailable: Submission could not be confirmed. Check the pull request before sending another review.");
  }
  const submittedAt = publicationTime(response?.submitted_at);
  const receipt = { url: publishedUrl, event: outbound.event, verdict: state.settings.verdict,
    at: submittedAt ?? new Date().toISOString(), registered: submittedAt === undefined, commit: outbound.commit_id };
  for (const dir of receiptDirs) await confirmPublicationReceipt(dir, publishedUrl, receipt);
  await writeFileAtomic(path.join(directory, "publication-verified.json"), JSON.stringify({ url: publishedUrl, event: receipt.event, commit: receipt.commit }), { mode: 0o600 });
  const projection = link && await projectConfirmed({ cwd, key, run, link, receipt, auth });
  const { skipped: _skipped, ...published } = state;
  return { ...published, savedAt, publishedUrl, publishedVerdict: receipt.verdict, canSubmit: false, blockedReason: projection === "upgrade"
    ? "This review has already been published. The local record needs an upgrade to reconcile its legacy publication; do not repost."
    : projection === "failed"
    ? "This review has already been published. The local review record could not be updated; refresh to retry." : "This review has already been published." };
}
