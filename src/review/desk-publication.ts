import { createHash } from "node:crypto";
import path from "node:path";
import { withFileLock, writeFileAtomic } from "../lib/fs";
import { boardGh, projectGithubConnection, verifyGithubBindingUnchanged, withCurrentGithubBinding, type GithubConnection } from "./board-github";
import { autoDecisionsNote } from "./auto-decisions";
import { passNotInRound, unrecordedPassNote } from "./chunk-findings";
import { parseDiffHunks, type ReviewComment } from "./bot/post";
import { screenCommentBody } from "./bot/redaction";
import { verifyDeskSubject } from "./desk-run-service";
import { DeskRunStore } from "./desk-run-store";
import { recordDeskPublication } from "./desk-publication-record";
import { PUBLICATION_DRAFT, PUBLICATION_RECEIPT, PUBLICATION_REQUEST_LIMIT, PUBLICATION_SKIPPED, receiptVerdict, type PublicationAnswer, type PublicationOptionId, type PublicationRequest, type PublicationSettings, type PublicationState, type PublicationVerdict } from "./desk-publication-types";
import type { DeskRunKey } from "./desk-run-types";
import { applyReviewOverlay, DESK_TEMPLATE_SELECTION, deskReportEvidence, deskReportFinding, deskReportRecommendation, onlyMinorsOpen, projectReportSlots, projectReviewOverlay, renderDeskFinding,
  renderDeskReviewReport, REPORT_COMPACTIONS, reportFindingMetadata, reportTemplateFingerprint, scopedFile, type DeskReportFinding,
  type ReportCompaction } from "./desk-review-report";
import { namedGithubEnvironment, reviewCommandOptions, reviewTool } from "./github-cli";
import { callGitHub, createGhPort, parseGhJson, renderRoundBlock } from "./pr-comments";
import { premiseHoldState } from "./premise";
import { beginPublicationReceipt, confirmPublicationReceipt, dropPublicationReceipt, headMovedLine, mergedLine, publicationMarker, readPublicationReceipt, receiptPublished, type PublicationReceipt } from "./publication-guard";
import { buildRoundBlock, PUBLISHED_BODY_LIMIT, type ReviewEvent } from "./publish";
import { computeReadiness, failingItems } from "./readiness";
import { readRoundNumber } from "./round-record";
import { recordSkipForAttempt } from "./review-state";
import type { ManagedReviewManifest } from "./types";
import { earlierRoundAttempts, laterPassOf, newerRoundOf, passOf, type NewerRound, type RoundPlacement } from "./update-round";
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
type Receipt = PublicationReceipt;
type Prepared = { state: PublicationState; comments: ReviewComment[]; publicationBody: string; visibleBody: string; discussion?: string };
type Subject = Awaited<ReturnType<typeof verifyDeskSubject>>;
type HeadMoved = NonNullable<PublicationState["headMoved"]>;
type LaterPass = NonNullable<PublicationState["laterPass"]>;
type PreviewCache = { key: string; expires: number; subject: Subject; placements?: [string, number[]][]; discussion?: string;
  /** GitHub's definitive answer for one current head: ahead of the reviewed head, or not (diverged, behind, identical). */
  headStatus?: { head: string; ahead: boolean } };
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

function publicationLink(key: DeskRunKey, id: unknown): string | undefined {
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0
    ? `https://github.com/${key.repo}/pull/${key.number}#pullrequestreview-${id}` : undefined;
}

async function findPreviousPublication(cwd: string, key: DeskRunKey, auth: GithubConnection, marker: string) {
  const args = ["api", "--hostname", "github.com", "--paginate", `repos/${key.repo}/pulls/${key.number}/reviews?per_page=100`];
  const data = parseGhJson(await boardGh(cwd, args, auth));
  if (!Array.isArray(data)) return;
  for (const item of data) {
    const row = object(item);
    if (text(object(row?.user)?.login).toLowerCase() === key.viewer.toLowerCase() &&
        typeof row?.body === "string" && row.body.includes(marker)) return publicationLink(key, row.id);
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
 * The finding answers earlier attempts saved in their publication drafts, by finding id; never their other settings.
 * `directories` are newest first (the previous pass of the same round, then earlier rounds), and the newest answer to a
 * finding wins, so an answer survives a pass whose draft did not ask about that finding (flow 566, R1 item 3, AC9).
 */
async function earlierAnswers(directories: readonly string[]): Promise<Record<string, unknown> | undefined> {
  let answers: Record<string, unknown> | undefined;
  for (const directory of directories) {
    // An unreadable earlier draft only means nothing is pre-selected from it; the current draft does not depend on it.
    const earlier = await json<Draft>(directory, PUBLICATION_DRAFT, draftLimit).catch(() => undefined);
    const saved = object(object(object(earlier)?.settings)?.answers);
    if (!saved) continue;
    answers ??= {};
    for (const [id, answer] of Object.entries(saved)) if (!Object.hasOwn(answers, id)) answers[id] = answer;
  }
  return answers;
}

const withdrawn = (item: RoundPlacement): boolean => item.decision?.action === "delete" || item.decision?.action === "archive";

/**
 * The later pass of `run`'s own round, when one exists (update-round.ts {@link laterPassOf}): its number, whether it can
 * be published from, and the attempt that stands for it (the newest with a result, else the newest running, else the
 * newest). `placements` are newest first.
 */
function laterPassFor(placements: readonly RoundPlacement[], run: RoundPlacement): LaterPass | undefined {
  const pass = laterPassOf(placements, run);
  if (pass === undefined) return undefined;
  const attempts = placements.filter(item => item.id !== run.id && item.source !== "existing" && !withdrawn(item) &&
    item.reviewId === run.reviewId && item.round === run.round && passOf(item) === pass);
  const ready = attempts.find(item => (item.state === "completed" || item.state === "partial") && !!item.result?.reviewed);
  const running = attempts.find(item => item.state === "queued" || item.state === "running" || item.state === "cancelling");
  const stands = ready ?? running ?? attempts[0];
  if (!stands) return undefined;
  return { pass, status: ready ? "ready" : running ? "running" : "no-result", attemptId: stands.id };
}

/** The attempts of `run`'s own round (all its passes, `run` included) whose publication would close the round (R3). */
function sameRoundAttempts(placements: readonly RoundPlacement[], run: RoundPlacement): RoundPlacement[] {
  if (run.reviewId === undefined || run.round === undefined) return [run];
  return [run, ...placements.filter(item => item.id !== run.id && item.source !== "existing" && !withdrawn(item) &&
    item.reviewId === run.reviewId && item.round === run.round)];
}

/** Whether one of the directories holds a confirmed publication or a skip decision: the round is closed (R3, D-C1). */
async function roundClosedIn(directories: readonly string[]): Promise<boolean> {
  for (const directory of directories) {
    if (receiptPublished(await readPublicationReceipt(directory))) return true;
    if (await scopedFile(directory, PUBLICATION_SKIPPED, 64).catch(() => undefined) !== undefined) return true;
  }
  return false;
}

async function prepare(input: {
  cwd: string; directory: string; run: NonNullable<ReturnType<DeskRunStore["byId"]>>["run"];
  key: DeskRunKey; auth: GithubConnection; request: Operation; current: boolean; headMoved?: HeadMoved; cache: PreviewCache;
  /** The pull request is open, on any base: a base-only move does not change what was reviewed (flow 566, R2). */
  open: boolean;
  /** The pull request was merged: the draft is a Comment for it. */
  merged: boolean;
  /** The pull request was merged at another commit than the reviewed one: a general comment only, no inline lines. */
  mergedHead?: string | undefined;
  /** Earlier-round attempts of the same Review, newest first: an attempt without a draft of its own takes their answers. */
  earlier: readonly string[];
  /** A later round of the same Review exists: this attempt is superseded and is not published as is (T14 B6). */
  newerRound?: NewerRound | undefined;
  /** A later pass of this attempt's round exists: the round publishes its last pass, so this one is not (flow 566). */
  laterPass?: LaterPass | undefined;
  /** The round can be caught up to the pull request's head with a new pass (flow 566, R3): the primary action. */
  catchUp?: { headSha: string } | undefined;
}): Promise<Prepared> {
  const { cwd, directory, run, key, auth, request, current, open, merged, mergedHead, headMoved, cache, earlier, newerRound, laterPass, catchUp } = input;
  const packageDir = path.join(directory, "package");
  const target = `https://github.com/${key.repo}/pull/${key.number}`;
  const manifest = await json<ManagedReviewManifest>(directory, "package/manifest.json", 2 * 1024 * 1024);
  if (manifest?.target?.ref.toLowerCase() !== target.toLowerCase() ||
      manifest.target.base !== run.baseSha || manifest.target.head !== run.headSha) {
    throw new Error("configuration: This review has no matching local package to publish.");
  }
  const [recorded, verdict, draft, receipt, skipped, { overlay, overlayWarning }, readiness, report] = await Promise.all([
    premiseRecords(packageDir), computeVerdict(packageDir),
    json<Draft>(directory, PUBLICATION_DRAFT, draftLimit),
    json<Receipt>(directory, PUBLICATION_RECEIPT, 4096),
    scopedFile(directory, PUBLICATION_SKIPPED, 64),
    projectReviewOverlay(cwd), computeReadiness(packageDir), scopedFile(directory, "package/report.md", 2 * 1024 * 1024),
  ]);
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
  const roundNumber = readRoundNumber(packageDir) ?? 1;
  const solo = run.options?.orchestrator === false;
  const slots = projectReportSlots(overlay, report, roundNumber, settings.verdict, !solo);
  const emptyOverlay = overlay?.kind === "slots" && Object.keys(slots).length === 0;
  const coverageNote = complete ? "" : solo
    ? "**Single-reviewer coverage.**"
    : `**Partial review.** Reviewer coverage or readiness is incomplete.${failing.length ? ` Open checks: ${failing.map(item => item.id).join(", ")}.` : ""}`;
  const reported = verdict.reportedReviewers.length ? ` Reviewers: ${verdict.reportedReviewers.join(", ")}.` : "";
  const passNote = unrecordedPassNote((await passNotInRound(packageDir).catch(() => null))?.missing ?? []);
  const refuted = recorded.records.flatMap(row => {
    const verification = object(row.verification);
    const evidence = text(verification?.evidence);
    return verification?.verdict === "refuted" && evidence && typeof row.id === "string"
      ? [{ id: row.id, decision: `Refuted — ${evidence}` }] : [];
  });
  for (const entry of verdict.held) {
    if (selections.get(questionId(entry)) === "dismiss") refuted.push({ id: entry.id, decision: "Dismissed by the operator." });
  }
  const marker = publicationMarker(request.id);
  // The edit replaces everything the preview shows; the round block below then lists only the findings it still names.
  const edited = bodyOverride !== undefined && settings.general;
  const compose = (compaction: ReportCompaction) => {
    const summary = renderDeskReviewReport({
      ...revision, base: run.baseSha, round: roundNumber, verdict: settings.verdict,
      findings: settings.general ? publishable : publishable.filter(finding => !inBody.includes(finding)),
      bodyFindings: settings.general ? inBody : [], inlineCount: comments.length, omittedCount: settings.general ? 0 : inBody.length,
      evidenceLevel: deskReportEvidence(report), coverageNote: [coverageNote, passNote, autoDecisionsNote(readiness.autoDecisions ?? [])].filter(Boolean).join("\n\n"),
      slots, minorsOnly: !headMoved && !merged && onlyMinorsOpen(complete, publishable),
      ...(settings.general && { refuted }),
      howRun: `${solo ? "Single reviewer" : "Review orchestrator"} · ${run.options?.mode === "auto" ? "Auto" : "Manual"}.${reported}`,
      compaction,
    });
    let generated = applyReviewOverlay(summary, overlay);
    if (headMoved) generated = `${headMovedLine(headMoved)}\n\n${generated}`;
    else if (merged) generated = `${mergedLine(run.headSha, mergedHead)}\n\n${generated}`;
    const visible = edited && bodyOverride !== undefined ? bodyOverride : generated;
    const round = buildRoundBlock({ body: visible, round: roundNumber,
      reviewId: manifest.reviewId, reviewedHead: run.headSha, findings: settings.general ? inBody : [] });
    return { generated, visible, full: `${visible}\n\n${renderRoundBlock(round)}\n\n${marker}` };
  };
  // A body over GitHub's limit is shortened, least first, instead of refused: a large round (79 findings on one PR)
  // otherwise cannot be published at all. An operator's edit is never shortened; it is refused below if too long.
  const composed = edited ? compose(0)
    : REPORT_COMPACTIONS.map(compose).find(candidate => candidate.full.length <= PUBLISHED_BODY_LIMIT) ?? compose(3);
  const generatedBody = composed.generated;
  const visibleBody = composed.visible;
  const body = composed.full;
  const publishedUrl = receipt && (receipt.url ?? await findPreviousPublication(cwd, key, auth, marker));
  // A further push changes the current head, so it must make an earlier as-is preview stale.
  const digest = hash([request.id, key, run.headSha, settings, body, comments, questions, discussion,
    ...(headMoved ? [headMoved.currentHead] : []), ...(merged ? ["merged", mergedHead ?? run.headSha] : [])]);
  const approval = eventFor[settings.verdict] === "APPROVE";
  const nonEnglish = nonEnglishLine([visibleBody, ...comments.map(comment => comment.body)].join("\n"));
  const templateChanged = request.kind === "automatic" &&
    await json<string>(directory, DESK_TEMPLATE_SELECTION, 128) !== reportTemplateFingerprint(overlay);
  // A receipt that says posted without an address is a publication too, as the board reads it.
  const published = !!publishedUrl || receiptPublished(receipt);
  const blockedReason = publishedUrl ? "This review has already been published."
    : published ? "This review has already been published. Its address is unknown."
    : receipt ? "A previous submission has an unknown result. Check the pull request before sending another review."
    // A closed pull request comes first: no round of this review can publish then (T16 B2). A base-only move is not a
    // revision move (flow 566, R2); a head the reviewed commit is no longer in is.
    : !current && !merged && (!open || !headMoved && newerRound === undefined && laterPass === undefined)
      ? "The pull request is closed or its revision moved. You can still save this draft locally."
    : !current && !merged && newerRound !== undefined ? supersededReason(newerRound)
    // A round publishes its last pass (flow 566, R3), at whatever head.
    : laterPass !== undefined ? laterPassReason(laterPass)
    : answerLimitExceeded ? "This review has too many answers to submit together. Split the review into smaller runs."
    : !answered ? "Answer each finding question before publishing."
    : overlay?.kind === "slots" && !settings.general ? "Enable General comment to include the project report overlay."
    : request.kind === "automatic" && (headMoved || skipped || !complete || overlayWarning || emptyOverlay || templateChanged || overlay?.requiresApproval)
      ? "This review needs a publication decision in Desktop."
    : nonEnglish !== undefined
      ? `GitHub reviews must be written in English. This draft contains non-English prose: "${nonEnglish}". Translate it, or put a quotation in backticks.`
    : approval && !complete ? "A partial review cannot approve. Select Comment only or Request changes."
    : inlineUnavailable ? "The pull request diff is unavailable. Retry or turn off inline comments."
    : comments.length > 100 || body.length > PUBLISHED_BODY_LIMIT || comments.some(comment => comment.body.length > PUBLISHED_BODY_LIMIT)
      ? "This draft exceeds the GitHub review size limit. Change what is included or split the review."
    : !settings.general && !comments.length ? headMoved || mergedHead
      ? "Enable General comment. Inline comments are not available when publishing for an earlier commit."
      : "Enable General comment or select inline comments that are on the diff." : undefined;
  return { state: { version: 1, settings, body: visibleBody, ...(edited && { edited: true as const, generatedBody }),
    inlineCount: comments.length, inlineComments: comments,
    questions: answerLimitExceeded ? [] : questions, overlayAvailable: !!overlay && !emptyOverlay,
    ...(overlay?.requiresApproval && { overlayRequiresApproval: true }),
    canSubmit: !blockedReason, digest, ...(blockedReason ? { blockedReason } : {}),
    ...(overlayWarning ? { overlayWarning } : emptyOverlay ? { overlayWarning: "This draft has no project overlay content. Only the Keryx template is shown." } : {}),
    ...(draft ? { savedAt: draft.savedAt } : {}), ...(published ? { published: true as const, ...(publishedUrl && { publishedUrl }) } : skipped ? { skipped: true } : {}),
    ...(catchUp && !published && { catchUp }), ...(headMoved && { headMoved }), ...(laterPass && { laterPass }),
    ...(merged && { merged: true as const }) },
    comments, publicationBody: body, visibleBody, ...(discussion && { discussion }) };
}

/** Why a superseded attempt is not published, in terms of what its newer round can do (T16 B1). */
function supersededReason({ round, status }: NewerRound): string {
  if (status === "running") return `Round ${round} of this review is still running. Publish from it when it finishes. You can still save this draft locally.`;
  if (status === "no-result") return `Round ${round} of this review is newer but has no result. Start a new round or save this draft locally.`;
  return `Round ${round} of this review is newer. Publish from that round. You can still save this draft locally.`;
}

/** Why an earlier pass of a round is not published: the round publishes its last pass (flow 566, R3). */
function laterPassReason({ pass, status }: LaterPass): string {
  if (status === "running") return `Pass ${pass} of this round is still running. Publish from it when it finishes. You can still save this draft locally.`;
  if (status === "no-result") return `Pass ${pass} of this round is newer but has no result. Catch the round up again or save this draft locally.`;
  return `Pass ${pass} of this round is newer. Publish from that pass. You can still save this draft locally.`;
}

/** The first line with non-English prose, shortened for the message; undefined when there is none. */
export function nonEnglishLine(body: string): string | undefined {
  // Ignore source quotations and identifiers. Generated prose is requested in English at review time.
  const prose = body.replace(/^`{3,}[^\n]*\n[\s\S]*?^`{3,}[^\n]*$/gm, "").replace(/`+[^`\n]+`+/g, "")
    .replace(/^\s*>.*$/gm, "").replace(/https?:\/\/\S+/g, "");
  const line = prose.split("\n").find(row => /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(row))?.trim();
  return line === undefined || line.length <= 120 ? line : `${line.slice(0, 119)}…`;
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
  const { attempt, earlier, newerRound, laterPass, roundDirectories } = (() => {
    try {
      const found = store.byId(request.id);
      if (!found) return { attempt: found, earlier: [] as string[], newerRound: undefined, laterPass: undefined, roundDirectories: [] as string[] };
      // One rule for the attempts before this round (update-round.ts): same Review, earlier rounds and earlier passes of
      // this round, not withdrawn. The rules read placement only, so the lean query serves them without reports, receipts
      // or transcripts (T16 B6).
      const placements = store.roundPlacements(found.key);
      return { attempt: found, newerRound: newerRoundOf(placements, found.run), laterPass: laterPassFor(placements, found.run),
        roundDirectories: sameRoundAttempts(placements, found.run).map(item => store.directory(item.id)),
        earlier: earlierRoundAttempts(placements, found.run).slice(0, answerSourceLimit).map(item => store.directory(item.id)) };
    } finally { store.close(); }
  })();
  const run = attempt?.run;
  if (!attempt || !run?.result?.reviewed || run.source === "existing" ||
      (run.state !== "completed" && run.state !== "partial") ||
      (request.kind === "automatic" && (!run.options?.autoPublish || run.state !== "completed" || run.decision || attempt.cwd !== cwd)) ||
      attempt.key.number !== key.number || attempt.key.repositoryId !== key.repositoryId ||
      attempt.key.repo.toLowerCase() !== key.repo.toLowerCase() || attempt.key.viewer.toLowerCase() !== key.viewer.toLowerCase() ||
      !sha.test(run.baseSha) || !sha.test(run.headSha) ||
      run.result.reviewed.baseSha !== run.baseSha || run.result.reviewed.headSha !== run.headSha) {
    throw new Error("access: A verified local review for this account and pull request was not found.");
  }
  const cache = await previewSubject(cwd, directory, key, connection, request, run);
  const pr = cache.subject;
  // The revision of a pull request is its head (flow 566, R2): a base that moved in any way (advanced, retargeted,
  // rewritten) with the reviewed head still current leaves the review current. The body still names the reviewed range.
  const open = pr.state === "OPEN";
  const current = open && pr.headRefOid === run.headSha;
  // Merged while or after the round ran: the review still reaches the author, as a post-merge Comment only. Merged at
  // another commit than the reviewed one it is a general comment pinned to the merged head. A superseded round or pass
  // stays unpublished: a later round of the same Review, or the round's later pass, speaks for it.
  const merged = pr.state === "MERGED" && newerRound === undefined && laterPass === undefined && sha.test(pr.headRefOid);
  const mergedHead = merged && pr.headRefOid !== run.headSha ? pr.headRefOid : undefined;
  if (request.kind === "automatic" && merged) throw new Error("configuration: This review needs a publication decision in Desktop.");
  // Automatic publication never posts the as-is variant, so it is refused before any further GitHub read.
  if (request.kind === "automatic" && open && !current) throw new Error("configuration: This review needs a publication decision in Desktop.");
  // A newer head that still contains the reviewed commit, on any base (flow 566, R3): the draft becomes the as-is
  // Comment for it. An attempt a later round of its Review, or a later pass of its round, superseded is never published
  // as is: that round or pass may already cover the new head.
  const headMoved: HeadMoved | undefined = open && !current && newerRound === undefined && laterPass === undefined && sha.test(pr.headRefOid) &&
    await reviewedHeadInPull(cwd, key, connection, cache, run.headSha, pr.headRefOid)
    ? { reviewedHead: run.headSha, currentHead: pr.headRefOid } : undefined;
  // A moved head on an unpublished round: the primary action is a new pass of the same round up to it (R1/R3), whether or
  // not the reviewed commit is still in the pull request (a rewritten history is a `fallback-first` pass).
  const catchUp = open && !current && newerRound === undefined && laterPass === undefined && sha.test(pr.headRefOid) &&
    !await roundClosedIn(roundDirectories) ? { headSha: pr.headRefOid } : undefined;
  // The head the write requires: the reviewed one, or the as-is variant's current head.
  const expectedHead = headMoved ? headMoved.currentHead : run.headSha;
  const render = () => prepare({ cwd, directory, run, key, auth: connection, request, current, open, merged, mergedHead,
    ...(headMoved && { headMoved }), cache, earlier, newerRound, laterPass, catchUp });
  // The write requires the PR as rendered, read again: still open at the rendered head (its base may move, R2), or still
  // merged at the same commit.
  const verifySubject = async (auth: GithubConnection) => {
    const now = await verifyDeskSubject(cwd, key, undefined, auth);
    if (merged ? now.state !== "MERGED" || now.headRefOid !== pr.headRefOid : now.state !== "OPEN" || now.headRefOid !== expectedHead) {
      throw new Error("stale: The pull request changed. Refresh the preview and check the draft before publishing.");
    }
  };
  // A confirmed publication is recorded in the pull request's review.json, once per round and head.
  const recordPublished = (verdict: PublicationVerdict, url: string) => recordDeskPublication([attempt.cwd, cwd], key,
    { baseSha: run.baseSha, headSha: run.headSha, sessionId: run.sessionId, prRound: run.prRound }, { verdict, url });
  if (request.kind === "preview") {
    const { state } = await render();
    verifyGithubBindingUnchanged(connection);
    return state;
  }
  return withFileLock(path.join(directory, "publication.lock"), async () => {
    const { state, comments, publicationBody, visibleBody, discussion } = await render();
    if (request.kind === "skip") {
      if (state.published) return state;
      await writeFileAtomic(path.join(directory, PUBLICATION_SKIPPED), "true", { mode: 0o600 });
      // A skipped round is closed (D-C1): it is no longer caught up. review.json records it too, so a session's `state
      // open` treats the round as closed; a failure to record it never undoes the skip.
      const recorded = await recordSkipForAttempt([attempt.cwd, cwd], key,
        { baseSha: run.baseSha, headSha: run.headSha, sessionId: run.sessionId, prRound: run.prRound });
      const { catchUp: _closed, ...kept } = state;
      return { ...kept, skipped: true, ...(recorded.kind === "failed" && { reviewStateWarning: recorded.note }) };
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
      if (state.published) throw new Error("configuration: This review has already been published.");
      verifyGithubBindingUnchanged(connection);
      await save();
      return { ...state, savedAt };
    }
    if (state.publishedUrl && (request.kind === "submit" || request.kind === "automatic")) {
      // Published before a crash lost the record: record it now (once per round and head). The request is refused below.
      const receipt = await json<unknown>(directory, PUBLICATION_RECEIPT, 4096).catch(() => undefined);
      await recordPublished(receiptVerdict(receipt) ?? state.settings.verdict, state.publishedUrl);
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
    if (request.kind === "submit") await confirmSubmit?.(state);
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
    await beginPublicationReceipt(directory);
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
        await dropPublicationReceipt(directory);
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
    const publishedUrl = publicationLink(key, object(posted)?.id);
    if (!publishedUrl) {
      throw new Error("unavailable: Submission could not be confirmed. Check the pull request before sending another review.");
    }
    await confirmPublicationReceipt(directory, publishedUrl, { event: outbound.event, verdict: state.settings.verdict });
    // After the receipt: the post stands whatever recording does, and a failure to record is reported with it.
    const recorded = await recordPublished(state.settings.verdict, publishedUrl);
    const { skipped: _skipped, ...published } = state;
    return { ...published, savedAt, published: true, publishedUrl, canSubmit: false, blockedReason: "This review has already been published.",
      ...(recorded.kind === "failed" && { reviewStateWarning: recorded.note }) };
  });
}
