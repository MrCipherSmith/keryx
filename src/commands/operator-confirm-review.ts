// Operator-confirmed gate tools (review gates) — flow 456. Each spec is registered through operatorConfirmSpecs().
//
// Four decisions only the operator may take, each asked as a yes/no card in the shell and applied in process through the
// SAME library function its CLI counterpart calls (the CLI path needs a TTY, which `shell_exec` does not have):
//
//   review_chunks_answer    keryx review chunks estimate --answer yes|no --quote   -> answerChunkEstimate
//   review_publish          keryx review publish [--partial]                       -> publishReview
//   review_waive_coverage   keryx review complete --waive-coverage "<quote>"       -> recordCoverageWaiver
//   review_waive_readiness  keryx review complete --waive <item> "<quote>"         -> waiveReadiness
//
// Flow 457 (T7) adds four more, each with a terminal counterpart that refuses without a TTY:
//
//   review_waive_mutation      keryx review waive-mutation --package --reason          -> recordOperatorDecision
//   review_override_reviewers  keryx review override-reviewers --package --reason      -> recordOperatorDecision
//   review_comments_reply      keryx review comments reply --final                     -> commentsReplyPass
//   review_confirm_plan        keryx review confirm-plan --package                     -> recordPlanConfirmation
//
// Flow 464 adds review_complete (keryx review complete <package> [--head]): one card with the reviewed head, the report's
// evidence level and every waiver the package carries; a yes closes the round through the CLI's own gates.
//
// Flow 459 adds one more: review_decide_premise (keryx review decide-premise --package --finding --answer --reason ->
// recordPremiseDecision), the operator's answer to a finding the premise judge held.
//
// The waiver tools record the waiver only. Closing the review is the review_complete card, which finds the waiver in
// the package and passes the gate; at a terminal the CLI flags record the waiver and close in one run.
//
// Every card is built from the package on disk, never from the model's input alone, and `apply` refuses when the package
// moved between the card and the yes.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { cardSafe, HIDDEN_IN_CARD, hiddenInCard } from "../lib/card-safe";
import { cardPressFields, FINDING_DISPOSITION_STATES, type FindingDispositionState } from "../review/types";
import { githubAdapter, githubPrFiles } from "../flow/service";
import { githubFindPublished, githubPostPullReview, githubReviewedHeadInPull } from "../review/session-publish-github";
import { projectGithubEnvironment } from "../review/project-github-env";
import { withGithubEnv } from "../lib/github-env-scope";

/**
 * Run a card's GitHub work with the project's selected GitHub account. The agent session's own process keeps whichever
 * account `gh` has active globally, so a card that reads or posts for the project runs inside the project's account; a
 * project with no selection runs as before, and a selected account whose token cannot be read is an error, never a
 * silent switch to another account.
 */
async function asProject<T>(projectRoot: string, work: () => Promise<T>): Promise<T> {
  return withGithubEnv(await projectGithubEnvironment(projectRoot), work);
}
import { laterRoundOf, registerSessionPackageForProject, sessionPublication, type SessionAttemptRecord } from "../review/session-attempt";
import { placeReviewPath } from "../lib/review-path-flags";
import { DEFAULT_BLAST_RADIUS_MAX_FILES } from "../review/blast-radius";
import { readChunkPlan } from "../review/chunks";
import { answerChunkEstimate, chunkModeOf, estimateChunkRun, recordChunkEstimate } from "../review/chunks-estimate";
import { completeReviewGated } from "../review/complete-gated";
import { computeCoverage, readCoverageWaiver, recordCoverageWaiver } from "../review/coverage-complete";
import { evidenceLevelLine } from "../review/evidence-level";
import { writeFileAtomic } from "../lib/fs";
import { checkDispositions, resolveReviewPackagePath, type FindingDispositionRecord } from "../review/managed";
import { publishReview, reviewEvent, type HeadInPull, type PostResult, type ReviewEvent } from "../review/publish";
import { computeReadiness, PREMISE_DECISIONS_NOT_WAIVABLE, READINESS_ITEMS, readinessItemId, readinessLine, waiveReadiness, type ReadinessOptions } from "../review/readiness";
import type { PrLookup } from "../review/complete-head-gate";
import { defaultGitRunner } from "../review/git-base";
import { gitPullHead, withGitHeadFallback } from "../review/pr-head-fallback";
import type { OperatorApplyResult, OperatorCardResult, OperatorConfirmSpec } from "./operator-confirm-tools";
import { operatorDecisionSubject, reviewersLeftOut } from "../review/coverage";
import { readOperatorDecisions, recordOperatorDecision, type OperatorDecisionKind, type OperatorDecisionSubject } from "../review/operator-decisions";
import { answerPremiseQuestion, findHeldFinding } from "../review/premise-question";
import { estimatePlan, planKeyOf, planOverThreshold, recordPlanConfirmation } from "../review/plan-confirmation";
import type { CommentsReplyRun } from "./review";

/** What the specs read outside the package: the PR tracker. Tests replace these; the defaults are the CLI's. */
export interface ReviewConfirmSeams {
  prLookup?: PrLookup;
  prFiles?: (ref: string) => Promise<string[] | null>;
  postReview?: (ref: string, event: ReviewEvent, body: string, commitId?: string) => Promise<PostResult>;
  findPublished?: (ref: string, marker: string) => Promise<string | undefined | null>;
  reviewedHeadInPull?: (ref: string, reviewed: string, current: string) => Promise<HeadInPull>;
  /** Flow 521: registers a session package as a Desktop Attempt before it is shown and posted. Off unless set. */
  registerSession?: (packageDir: string, projectRoot: string) => Promise<SessionAttemptRecord | undefined>;
  replyPass?: (args: string[], dryRun: boolean) => Promise<CommentsReplyRun>;
}

async function defaultReplyPass(args: string[], dryRun: boolean): Promise<CommentsReplyRun> {
  const { commentsReplyPass } = await import("./review");
  return commentsReplyPass(args, dryRun);
}

/**
 * A body that is posted as written, shown whole line by line. One predicate (`hiddenInCard`) decides, the same one that
 * guards reasons, dispositions and quotes; a tab is the single tolerated rewrite (it shows as a space). Only trailing
 * EMPTY lines are dropped, so a trailing invisible character is tested, not trimmed away.
 */
function shownBody(text: string): { lines: string[] } | { refusal: string } {
  const lines = text.split(/\r?\n/).map((line) => line.replace(/\t/g, " "));
  while (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const bad = lines.findIndex((line) => hiddenInCard(line));
  if (bad !== -1) return { refusal: `holds control, escape, bidi or zero-width characters on line ${bad + 1} that the card would hide or rewrite; it is not shown, so it is not asked` };
  return { lines: lines.map((line) => `  ${line}`) };
}

/**
 * The pull request as the tracker reports it; when the tracker has no answer, its head alone from
 * `git ls-remote origin refs/pull/<n>/head`, so a moved head is still seen before a round completes or publishes.
 */
export const trackerPrLookup: PrLookup = withGitHeadFallback(
  async (ref) => ((await githubAdapter.detect()) ? githubAdapter.prStatus(ref) : null),
  (ref) => gitPullHead(defaultGitRunner(process.cwd(), { timeoutMs: 20_000 }), ref),
);

const packageSchema = { type: "string", description: "The review package: its directory or its review id." } as const;

function packageRef(input: Record<string, unknown>): string | undefined {
  const value = input["package"];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** The package directory, confined to the project like the CLI's `--package`; a bare review id is looked up. */
async function resolvePackage(ref: string, projectRoot: string): Promise<string> {
  const placed = placeReviewPath("chunks", "--package", ref, { projectRoot, cwd: projectRoot });
  if (placed.ok && placed.path !== "-" && existsSync(placed.path) && statSync(placed.path).isDirectory()) return placed.path;
  if (/[\\/]/.test(ref)) throw new Error(placed.ok ? `${ref} is not a directory.` : placed.message);
  return resolveReviewPackagePath(projectRoot, ref);
}

const label = (dir: string, projectRoot: string): string => path.relative(projectRoot, dir) || ".";

const failed = (error: unknown): { refusal: string } => ({ refusal: error instanceof Error ? error.message : String(error) });

function listFiles(files: readonly string[]): string[] {
  return files.map((file) => `  ${file}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// 1. review_chunks_answer

type ChunksPrepared = { dir: string; planKey: string; answer: "yes" | "no" };

function chunksAnswerSpec(): OperatorConfirmSpec<ChunksPrepared> {
  return {
    name: "review_chunks_answer",
    autoModeGrant: true,
    description:
      "Record the operator's answer to the chunk-run question: a blast-radius chunk run needs more review passes than the ceiling allows. " +
      "Pass the review package and the answer you are asking for (yes lifts the ceiling for this plan, no stops the run). Same effect as `keryx review chunks estimate --answer`.",
    inputSchema: {
      type: "object",
      properties: { package: packageSchema, answer: { type: "string", enum: ["yes", "no"], description: "The answer to record if the operator confirms." } },
      required: ["package", "answer"],
      additionalProperties: false,
    },
    async buildCard(input, ctx): Promise<OperatorCardResult<ChunksPrepared>> {
      const ref = packageRef(input);
      const answer = input["answer"];
      if (ref === undefined) return { refusal: "package is required" };
      if (answer !== "yes" && answer !== "no") return { refusal: 'answer must be "yes" or "no"' };
      try {
        const dir = await resolvePackage(ref, ctx.projectRoot);
        // Read-only: asking must not write `chunks.json` into the package.
        if ((await readChunkPlan(dir)) === undefined) {
          return { refusal: `No chunk plan exists yet for ${label(dir, ctx.projectRoot)}. Run \`keryx review chunks plan --package <dir>\` first (it writes chunks.json), then ask again.` };
        }
        const estimate = await estimateChunkRun(dir, ctx.projectRoot, undefined, { readOnly: true });
        if (estimate === null) return { refusal: "No chunks: the blast radius dropped no files, so there is nothing to run and nothing to answer." };
        if (!estimate.overCeiling) {
          return { refusal: `The chunk run needs ${estimate.chunks} pass(es), within the ceiling of ${estimate.maxPasses}: it goes ahead without a question.` };
        }
        const name = label(dir, ctx.projectRoot);
        const over = estimate.chunks - estimate.maxPasses;
        return {
          title:
            answer === "yes"
              ? `Allow ${estimate.chunks} review passes, over the ${estimate.maxPasses}-pass ceiling, for ${name}?`
              : `Stop the ${estimate.chunks}-pass chunk run, over the ${estimate.maxPasses}-pass ceiling, for ${name}?`,
          lines: [
            `passes requested: ${estimate.chunks} (${estimate.files} files, at most ${DEFAULT_BLAST_RADIUS_MAX_FILES} per pass)`,
            `ceiling: ${estimate.maxPasses} passes (${estimate.ceilingFiles} files), from ${estimate.limitsSource === "default" ? "the default" : "routing.config.json"}; ${over} over`,
            `estimate: ~${estimate.tokens.input} input + ~${estimate.tokens.output} output tokens, ~$${estimate.costUsd.toFixed(2)}, ~${Math.round(estimate.seconds / 60)} min`,
            answer === "yes"
              ? "yes: the run may hand out chunks past the ceiling, for this chunk plan only"
              : "yes: the run is recorded as declined and no chunk runs",
          ],
          subject: `package ${name}`,
          prepared: { dir, planKey: estimate.planKey, answer },
        };
      } catch (error) {
        return failed(error);
      }
    },
    async apply(_input, ctx, confirmation, prepared): Promise<OperatorApplyResult> {
      if (prepared === undefined) return { output: "review_chunks_answer: nothing prepared for this card", isError: true };
      const estimate = await estimateChunkRun(prepared.dir, ctx.projectRoot, undefined, { readOnly: true });
      if (estimate === null || estimate.planKey !== prepared.planKey) {
        return { output: "The chunk plan changed after the card was shown; nothing was recorded. Ask again.", isError: true };
      }
      // The CLI records the estimate before it answers (`chunks estimate`), so a first answer finds a record to extend.
      await recordChunkEstimate(prepared.dir, estimate, chunkModeOf(prepared.dir));
      const record = await answerChunkEstimate(prepared.dir, prepared.answer, confirmation.quote, new Date(confirmation.at), confirmation.confirmedVia, cardPressFields(confirmation));
      return { output: `chunk run answered ${record.answer?.value ?? prepared.answer} ${decidedBy(confirmation.confirmedVia, confirmation.at)}; ${estimate.chunks} pass(es) against a ceiling of ${estimate.maxPasses}` };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. review_publish

type PublishPrepared = { dir: string; body: string; ref: string; event: ReviewEvent; partial: boolean };

function publishSpec(seams: ReviewConfirmSeams): OperatorConfirmSpec<PublishPrepared> {
  const readiness = (): ReadinessOptions => ({ prLookup: seams.prLookup ?? trackerPrLookup, prFiles: seams.prFiles ?? githubPrFiles });
  const post = (): ((ref: string, event: ReviewEvent, body: string, commitId?: string) => Promise<PostResult>) => seams.postReview ?? githubPostPullReview;
  const attemptOf = (dir: string, projectRoot: string, warn: (text: string) => void = () => undefined) => sessionPublication(dir,
    seams.registerSession && ((packageDir) => seams.registerSession!(packageDir, projectRoot)), warn);
  // The same acceptance as `keryx review publish`: a superseded round and a commit the PR no longer holds are refused.
  const acceptance = (publication: { id: string } | undefined) => ({
    ...(publication !== undefined && { laterRound: async () => laterRoundOf(publication.id) }),
    reviewedHeadInPull: seams.reviewedHeadInPull ?? ((ref: string, reviewed: string, current: string) => githubReviewedHeadInPull(ref, reviewed, current)),
  });
  return {
    name: "review_publish",
    description:
      "Post a finished review to its pull request on GitHub. Pass the review package, optionally the event (COMMENT, REQUEST_CHANGES, APPROVE; default COMMENT) and partial=true to post a review whose readiness checklist still has failing items (the page then says what is missing). " +
      "Same effect as `keryx review publish`; the operator sees the target, the verdict and the whole body first (a body with hidden or control characters is refused; a card over 3000 characters is answered in the shell, not in the Telegram topic).",
    inputSchema: {
      type: "object",
      properties: {
        package: packageSchema,
        event: { type: "string", enum: ["COMMENT", "REQUEST_CHANGES", "APPROVE"], description: "The review verdict; default COMMENT." },
        partial: { type: "boolean", description: "Post despite failing readiness items, labelled as a partial review." },
      },
      required: ["package"],
      additionalProperties: false,
    },
    async buildCard(input, ctx): Promise<OperatorCardResult<PublishPrepared>> {
      const ref = packageRef(input);
      if (ref === undefined) return { refusal: "package is required" };
      try {
        const event = reviewEvent(typeof input["event"] === "string" ? input["event"] : undefined);
        const partialAsked = input["partial"] === true;
        const dir = await resolvePackage(ref, ctx.projectRoot);
        // A registration that failed is said on the card: the review then publishes with the package's own receipt.
        const warnings: string[] = [];
        const publication = await attemptOf(dir, ctx.projectRoot, (text) => warnings.push(text));
        let target = "";
        // A dry run of the real function: it checks readiness, builds the body and asks `confirm`, which declines. Its
        // readiness reads the pull request, so it runs with the project's account too.
        const result = await asProject(ctx.projectRoot, () => publishReview(dir, {
          event,
          partial: partialAsked,
          readiness: readiness(),
          publication,
          ...acceptance(publication),
          post: async () => ({ ok: false, detail: "dry run" }),
          confirm: async (_body, targetRef) => {
            target = targetRef;
            return false;
          },
        }));
        const shownReview = shownBody(result.body);
        if ("refusal" in shownReview) return { refusal: `The review body ${shownReview.refusal}` };
        const bodyLines = shownReview.lines;
        const failing = result.readiness.items.filter((item) => item.status === "fail").map((item) => item.id);
        const name = label(dir, ctx.projectRoot);
        return {
          title: `Post this ${result.event} review${result.partial ? " (PARTIAL)" : ""} to ${cardSafe(target)}?`,
          lines: [
            `target: ${cardSafe(target)}`,
            `verdict: ${result.event}`,
            result.partial ? `partial: yes — readiness is failing: ${cardSafe(failing.join(", "))}` : "partial: no — the readiness checklist passes",
            `body: ${result.body.length} characters, ${bodyLines.length} lines, shown whole:`,
            ...bodyLines,
            ...warnings.map((text) => `warning: ${cardSafe(text)}`),
            "yes: the review is posted to GitHub and cannot be taken back from here",
          ],
          subject: `${cardSafe(target)} (package ${name})`,
          prepared: { dir, body: result.body, ref: target, event: result.event, partial: result.partial },
        };
      } catch (error) {
        return failed(error);
      }
    },
    async apply(_input, ctx, confirmation, prepared): Promise<OperatorApplyResult> {
      if (prepared === undefined) return { output: "review_publish: nothing prepared for this card", isError: true };
      let changed = false;
      const result = await asProject(ctx.projectRoot, async () => publishReview(prepared.dir, {
        event: prepared.event,
        partial: prepared.partial,
        readiness: readiness(),
        // The Attempt registered when the card was built: the body shown carries its marker.
        ...await (async () => {
          const publication = await sessionPublication(prepared.dir, undefined, () => undefined);
          return { publication, ...acceptance(publication) };
        })(),
        post: post(),
        findPublished: seams.findPublished ?? githubFindPublished,
        now: () => new Date(confirmation.at),
        confirmedVia: confirmation.confirmedVia,
        ...cardPressFields(confirmation),
        // Only the body, the target and the verdict the operator saw are posted. The event is fixed from `prepared`
        // above; the target is re-read from the manifest, which a background job may have retargeted.
        confirm: async (body, targetRef) => {
          changed = body !== prepared.body || targetRef !== prepared.ref;
          return !changed;
        },
      }));
      if (!result.posted) {
        return { output: changed ? "The review body or target changed after the card was shown; nothing was posted. Ask again." : "review not published", isError: true };
      }
      return { output: `published: ${result.event}${result.partial ? " (partial review)" : ""} (${confirmation.confirmedVia}, ${confirmation.at})` };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// 3. review_waive_coverage

/**
 * What Auto mode may accept unreviewed on its own: a few files or mutants, never a hole in the review. Past these the
 * operator is asked. Decided by the owner on 2026-12-22, after Auto mode had waived 871, 269 and 141 files in three rounds.
 */
export const AUTO_MODE_MAX_UNREVIEWED_FILES = 20;
export const AUTO_MODE_MAX_UNREVIEWED_SHARE = 0.2;
export const AUTO_MODE_MAX_UNRUN_MUTANTS = 10;

/** Who a record says decided: Auto mode is never called the operator. */
const decidedBy = (via: string | undefined, at: string): string => via === "auto-mode" ? `by Auto mode (auto-mode, ${at}; no person confirmed it)` : `by the operator (${via ?? "unknown"}, ${at})`;

type CoveragePrepared = { dir: string; files: string[]; inScope: number };

function waiveCoverageSpec(): OperatorConfirmSpec<CoveragePrepared> {
  return {
    name: "review_waive_coverage",
    autoModeGrant: true,
    autoModeLimit: (prepared) => {
      if (prepared === undefined) return "the uncovered files could not be read";
      const { files, inScope } = prepared;
      return files.length <= AUTO_MODE_MAX_UNREVIEWED_FILES && files.length <= inScope * AUTO_MODE_MAX_UNREVIEWED_SHARE ? undefined
        : `${files.length} of ${inScope} in-scope files are unreviewed; it accepts at most ${AUTO_MODE_MAX_UNREVIEWED_FILES} and ${AUTO_MODE_MAX_UNREVIEWED_SHARE * 100}%`;
    },
    description:
      "Accept that the in-scope files no review slice or chunk covered stay unreviewed, so `keryx review complete` passes its coverage gate. Pass the review package. " +
      "Same effect as `keryx review complete --waive-coverage`: records the waiver (the operator's yes, the time, the files); call review_complete afterwards to close the review.",
    inputSchema: { type: "object", properties: { package: packageSchema }, required: ["package"], additionalProperties: false },
    async buildCard(input, ctx): Promise<OperatorCardResult<CoveragePrepared>> {
      const ref = packageRef(input);
      if (ref === undefined) return { refusal: "package is required" };
      try {
        const dir = await resolvePackage(ref, ctx.projectRoot);
        const report = await computeCoverage(dir);
        const files = report.files.filter((entry) => entry.status === "uncovered").map((entry) => entry.file);
        if (!report.tracked) return { refusal: "Coverage is not tracked for this package (no slice manifest, no dropped blast-radius files): there is nothing to waive." };
        if (files.length === 0) return { refusal: "No in-scope file is uncovered: there is nothing to waive." };
        const name = label(dir, ctx.projectRoot);
        return {
          title: `Accept ${files.length} uncovered file(s) as not reviewed in ${name}?`,
          lines: [
            `${files.length} of ${report.counts.inScope} in-scope files were not looked at by any slice or chunk:`,
            ...listFiles(files.map(cardSafe)),
            "yes: review complete will pass its coverage gate, and the package records that these files were not reviewed",
          ],
          subject: `package ${name}`,
          prepared: { dir, files, inScope: report.counts.inScope },
        };
      } catch (error) {
        return failed(error);
      }
    },
    async apply(_input, _ctx, confirmation, prepared): Promise<OperatorApplyResult> {
      if (prepared === undefined) return { output: "review_waive_coverage: nothing prepared for this card", isError: true };
      const now = (await computeCoverage(prepared.dir)).files.filter((entry) => entry.status === "uncovered").map((entry) => entry.file);
      if (now.length !== prepared.files.length || now.some((file, index) => file !== prepared.files[index])) {
        return { output: "The uncovered files changed after the card was shown; nothing was recorded. Ask again.", isError: true };
      }
      const waiver = await recordCoverageWaiver(prepared.dir, confirmation.quote, new Date(confirmation.at), confirmation.confirmedVia, cardPressFields(confirmation));
      if (waiver === undefined) return { output: "No coverage waiver was recorded: the package holds no dispatch record or nothing is uncovered.", isError: true };
      return { output: `coverage waived ${decidedBy(waiver.confirmedVia, waiver.time)}: ${waiver.files.length} file(s) not reviewed. Call review_complete to close the review.` };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// 4. review_waive_readiness

type ReadinessPrepared = { dir: string; item: string; evidence: string };

function waiveReadinessSpec(seams: ReviewConfirmSeams): OperatorConfirmSpec<ReadinessPrepared> {
  const readiness = (): ReadinessOptions => ({ prLookup: seams.prLookup ?? trackerPrLookup, prFiles: seams.prFiles ?? githubPrFiles });
  return {
    // No `autoModeGrant`: a failing readiness item says the review itself is not whole, so only a person accepts it.
    name: "review_waive_readiness",
    autoModeLimit: () => "a failing readiness item says the review is not whole, and only a person accepts that",
    description:
      "Accept one failing item of the review readiness checklist as it is, so the review can complete or be published as a partial review. Pass the review package and the item (its number or id). " +
      "Same effect as `keryx review complete --waive <item>`: records the waiver (the operator's yes, the time) in the manifest and the report header; call review_complete afterwards to close the review.",
    inputSchema: {
      type: "object",
      properties: { package: packageSchema, item: { type: "string", description: `The readiness item: its number (1-${READINESS_ITEMS.length}) or id, e.g. head, pr-files or quotes-located. Item ${READINESS_ITEMS.find((entry) => entry.id === "premise-decisions")?.number ?? "premise-decisions"} (premise-decisions) is never waived: each held finding is answered with review_decide_premise.` } },
      required: ["package", "item"],
      additionalProperties: false,
    },
    async buildCard(input, ctx): Promise<OperatorCardResult<ReadinessPrepared>> {
      const ref = packageRef(input);
      const selector = input["item"];
      if (ref === undefined) return { refusal: "package is required" };
      if (typeof selector !== "string" || selector.trim() === "") return { refusal: "item is required" };
      try {
        const id = readinessItemId(selector);
        if (id === undefined) return { refusal: `"${selector}" is not a readiness item.` };
        // Refused before the card is drawn (review RG2-003): waiveReadiness refuses it anyway, after the operator's yes.
        if (id === "premise-decisions") return { refusal: PREMISE_DECISIONS_NOT_WAIVABLE };
        const dir = await resolvePackage(ref, ctx.projectRoot);
        const report = await computeReadiness(dir, readiness());
        const item = report.items.find((entry) => entry.id === id);
        if (item === undefined) return { refusal: `"${selector}" is not a readiness item.` };
        // A model that retried this card on an item that already passes spent a round each time (5 such refusals in two
        // review sessions): the refusal names the step that follows instead.
        const failing = report.items.filter((entry) => entry.status !== "pass" && entry.status !== "waived").map((entry) => entry.id);
        const next = failing.length === 0
          ? " Every readiness item passes or is waived: call review_complete now."
          : ` Still failing: ${failing.join(", ")}; repair or waive those, then call review_complete.`;
        if (item.status === "pass") return { refusal: `Readiness item ${item.number} ${item.id} passes: there is nothing to waive.${next}` };
        if (item.status === "waived") return { refusal: `Readiness item ${item.number} ${item.id} is already waived.${next}` };
        const name = label(dir, ctx.projectRoot);
        return {
          title: `Accept failing readiness item ${item.number} (${item.id}) of ${name} as it is?`,
          lines: [
            `item ${item.number} ${item.id}: ${cardSafe(item.title)}`,
            `failing: ${cardSafe(item.evidence)}`,
            ...(item.repair === undefined ? [] : [`repair would be: ${cardSafe(item.repair)}`]),
            "yes: the item is recorded as waived by the operator, in the manifest and at the top of the report",
          ],
          subject: `package ${name}, item ${item.id}`,
          prepared: { dir, item: item.id, evidence: item.evidence },
        };
      } catch (error) {
        return failed(error);
      }
    },
    async apply(_input, _ctx, confirmation, prepared): Promise<OperatorApplyResult> {
      if (prepared === undefined) return { output: "review_waive_readiness: nothing prepared for this card", isError: true };
      const current = (await computeReadiness(prepared.dir, readiness())).items.find((entry) => entry.id === prepared.item);
      if (current === undefined || current.status !== "fail" || current.evidence !== prepared.evidence) {
        return { output: "The readiness item changed after the card was shown; nothing was recorded. Ask again.", isError: true };
      }
      const added = await waiveReadiness(prepared.dir, [prepared.item], confirmation.quote, { ...readiness(), now: new Date(confirmation.at), confirmedVia: confirmation.confirmedVia, ...cardPressFields(confirmation) });
      return { output: `readiness item waived ${decidedBy(confirmation.confirmedVia, confirmation.at)}: ${added.map((waiver) => waiver.item).join(", ")}. Call review_complete to close the review.` };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// 5-6. review_waive_mutation, review_override_reviewers (flow 457)

type DecisionPrepared = { dir: string; reason: string; detail: string; subject: OperatorDecisionSubject };

/** The reason is stored as the evidence of the decision, so it is refused when the card would show it differently. */
const reasonOf = (input: Record<string, unknown>): { reason: string } | { refusal: string } => {
  const value = input["reason"];
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "") return { refusal: "reason is required" };
  return hiddenInCard(text) ? { refusal: `reason ${HIDDEN_IN_CARD}` } : { reason: text };
};

function decisionSpec(kind: OperatorDecisionKind): OperatorConfirmSpec<DecisionPrepared> {
  const mutation = kind === "mutation-waiver";
  return {
    name: mutation ? "review_waive_mutation" : "review_override_reviewers",
    // Leaving out a required reviewer is the operator's: it is the readiness item `reviewers` by another name.
    ...(mutation ? {
      autoModeGrant: true,
      autoModeLimit: (prepared: DecisionPrepared | undefined) => {
        const unrun = prepared?.subject.items.length;
        return unrun !== undefined && unrun <= AUTO_MODE_MAX_UNRUN_MUTANTS ? undefined
          : `${unrun ?? "an unknown number of"} proposed mutants are unrun; it accepts at most ${AUTO_MODE_MAX_UNRUN_MUTANTS}`;
      },
    } : { autoModeLimit: () => "only a person leaves out a required reviewer" }),
    description: mutation
      ? "Record the operator's waiver of the mutation pass: the proposed mutants stay unrun and the review records `Not run: mutation pass`. Pass the review package and the reason. " +
        "Same effect as `keryx review waive-mutation` at a terminal. A mutationWaiver quote you write into the dispatch is not accepted on its own."
      : "Record the operator's decision to run a smaller reviewer set than `keryx review required` names (an override, or mode diff). Pass the review package, the reason and, optionally, the reviewers that will run. " +
        "Same effect as `keryx review override-reviewers` at a terminal. An override quote you write into the dispatch is not accepted on its own.",
    inputSchema: {
      type: "object",
      properties: {
        package: packageSchema,
        reason: { type: "string", description: "Why, in a sentence the operator will read." },
        ...(mutation ? {} : { selected: { type: "array", items: { type: "string" }, description: "The reviewers that will run." } }),
      },
      required: ["package", "reason"],
      additionalProperties: false,
    },
    async buildCard(input, ctx): Promise<OperatorCardResult<DecisionPrepared>> {
      const ref = packageRef(input);
      const given = reasonOf(input);
      if (ref === undefined) return { refusal: "package is required" };
      if ("refusal" in given) return given;
      const { reason } = given;
      try {
        const dir = await resolvePackage(ref, ctx.projectRoot);
        const name = label(dir, ctx.projectRoot);
        if (mutation) {
          const subject = await operatorDecisionSubject(dir, kind);
          const pending = subject.items.length;
          if (pending === 0) return { refusal: "No proposed mutant is unrun: there is no mutation pass to waive." };
          return {
            title: `Waive the mutation pass for ${name}: ${pending} proposed mutant(s) stay unrun?`,
            lines: [
              `unrun mutants: ${pending} (research-evidence/mutants.json): ${cardSafe(subject.items.join(", "))}`,
              `head: ${cardSafe(subject.head ?? "not recorded")}`,
              `reason: ${cardSafe(reason)}`,
              "yes: the review records `Not run: mutation pass` with your words for these mutants at this head; a new head or a new mutant asks again",
            ],
            subject: `package ${name}`,
            prepared: { dir, reason, detail: `${pending} mutant(s)`, subject },
          };
        }
        const selected = Array.isArray(input["selected"]) ? (input["selected"] as unknown[]).filter((v): v is string => typeof v === "string") : undefined;
        const { required } = await reviewersLeftOut(dir, selected);
        const subject = await operatorDecisionSubject(dir, kind, selected);
        const missing = subject.items;
        return {
          title: `Run a smaller reviewer set than required for ${name}?`,
          lines: [
            `required (mode all): ${required.length} reviewer(s)`,
            `head: ${cardSafe(subject.head ?? "not recorded")}`,
            selected === undefined ? "selected: not named" : `selected: ${cardSafe(selected.join(", "))}`,
            `not run: ${cardSafe(missing.join(", ") || "none")}`,
            `reason: ${cardSafe(reason)}`,
            "yes: the gate accepts leaving out exactly these reviewers at this head; dropping another one or a new head asks again",
          ],
          subject: `package ${name}`,
          prepared: { dir, reason, detail: missing.join(","), subject },
        };
      } catch (error) {
        return failed(error);
      }
    },
    async apply(input, _ctx, confirmation, prepared): Promise<OperatorApplyResult> {
      if (prepared === undefined) return { output: `${mutation ? "review_waive_mutation" : "review_override_reviewers"}: nothing prepared for this card`, isError: true };
      const selected = Array.isArray(input["selected"]) ? (input["selected"] as unknown[]).filter((v): v is string => typeof v === "string") : undefined;
      const again = await operatorDecisionSubject(prepared.dir, kind, mutation ? undefined : selected);
      if (JSON.stringify(again) !== JSON.stringify(prepared.subject)) {
        return { output: "The head, the unrun mutants or the reviewer set changed after the card was shown; nothing was recorded. Ask again.", isError: true };
      }
      await recordOperatorDecision(prepared.dir, { kind, quote: confirmation.quote, reason: prepared.reason, confirmedVia: confirmation.confirmedVia, ...cardPressFields(confirmation), at: confirmation.at, subject: prepared.subject });
      return { output: `${mutation ? "mutation pass waived" : "reviewer-set override recorded"} ${decidedBy(confirmation.confirmedVia, confirmation.at)} in operator-decisions.json` };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// 7. review_comments_reply (flow 457)

type ReplyPrepared = { argv: string[]; requests: string };

function replyArgv(input: Record<string, unknown>): string[] | { refusal: string } {
  const repo = input["repo"];
  const pr = input["pr"];
  const sha = input["sha"];
  if (typeof repo !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return { refusal: "repo must be <owner>/<repo>" };
  if (typeof pr !== "number" || !Number.isInteger(pr) || pr <= 0) return { refusal: "pr must be the pull request number" };
  if (typeof sha !== "string" || !/^[0-9a-f]{7,40}$/i.test(sha)) return { refusal: "sha must be the pull request head commit" };
  const argv = ["--repo", repo, "--pr", String(pr), "--sha", sha, "--final"];
  for (const [key, flag] of [["outcomes", "--outcomes"], ["review", "--review"], ["result", "--result"], ["flow_link", "--flow-link"]] as const) {
    const value = input[key];
    if (typeof value === "string" && value.trim() !== "") argv.push(flag, value.trim());
  }
  if (typeof input["round"] === "number") argv.push("--round", String(input["round"]));
  return argv;
}

function replySpec(seams: ReviewConfirmSeams): OperatorConfirmSpec<ReplyPrepared> {
  const pass = seams.replyPass ?? defaultReplyPass;
  return {
    name: "review_comments_reply",
    description:
      "Post the final review-comment replies on a pull request (`keryx review comments reply --final`). Pass the repo, the PR number, its head sha, the outcomes file and the review package or result. " +
      "The operator sees every reply whole before anything is posted (a reply with hidden or control characters is refused; a card over 3000 characters is answered in the shell, not in the Telegram topic).",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "owner/repo" },
        pr: { type: "integer", description: "The pull request number." },
        sha: { type: "string", description: "The pull request head commit." },
        outcomes: { type: "string", description: "The outcomes file (--outcomes)." },
        review: { type: "string", description: "The managed review package (--review)." },
        result: { type: "string", description: "The review result file (--result)." },
        round: { type: "integer", description: "The review round (--round)." },
        flow_link: { type: "string", description: "A flow link to add to replies (--flow-link)." },
      },
      required: ["repo", "pr", "sha"],
      additionalProperties: false,
    },
    async buildCard(input, ctx): Promise<OperatorCardResult<ReplyPrepared>> {
      const argv = replyArgv(input);
      if (!Array.isArray(argv)) return argv;
      try {
        const dry = await asProject(ctx.projectRoot, () => pass([...argv], true));
        const requests = dry.result.requests;
        if (requests.length === 0) return { refusal: "The reply pass has nothing to post." };
        const bodies: string[] = [];
        for (const [index, request] of requests.entries()) {
          const shown = shownBody((request.body as { body?: string }).body ?? "");
          if ("refusal" in shown) return { refusal: `Reply ${index + 1} ${shown.refusal}` };
          bodies.push(`reply ${index + 1}:`, ...shown.lines);
        }
        return {
          title: `Post ${requests.length} reply(ies) on ${cardSafe(dry.repo)}#${dry.number}?`,
          lines: [`replies: ${requests.length}, each shown whole:`, ...bodies,"yes: the replies are posted on the pull request and cannot be taken back from here"],
          subject: `${cardSafe(dry.repo)}#${dry.number}`,
          prepared: { argv, requests: JSON.stringify(requests) },
        };
      } catch (error) {
        return failed(error);
      }
    },
    async apply(_input, ctx, confirmation, prepared): Promise<OperatorApplyResult> {
      if (prepared === undefined) return { output: "review_comments_reply: nothing prepared for this card", isError: true };
      const again = await asProject(ctx.projectRoot, () => pass([...prepared.argv], true));
      if (JSON.stringify(again.result.requests) !== prepared.requests) return { output: "The replies changed after the card was shown; nothing was posted. Ask again.", isError: true };
      const posted = await asProject(ctx.projectRoot, () => pass([...prepared.argv], false));
      return { output: `posted ${posted.result.posted.length} reply(ies) (${confirmation.confirmedVia}, ${confirmation.at}); skipped ${posted.result.skipped.length}` };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// 8. review_confirm_plan (flow 457, AC6)

type PlanPrepared = { dir: string; planKey: string };

function confirmPlanSpec(): OperatorConfirmSpec<PlanPrepared> {
  return {
    name: "review_confirm_plan",
    autoModeGrant: true,
    description:
      "Confirm a review plan over the threshold: the operator sees the dispatches and minutes `keryx review estimate` computes and says yes before any wave runs. Pass the review package. " +
      "Same effect as `keryx review confirm-plan` at a terminal; records plan-confirmation.json for exactly this plan.",
    inputSchema: { type: "object", properties: { package: packageSchema }, required: ["package"], additionalProperties: false },
    async buildCard(input, ctx): Promise<OperatorCardResult<PlanPrepared>> {
      const ref = packageRef(input);
      if (ref === undefined) return { refusal: "package is required" };
      try {
        const dir = await resolvePackage(ref, ctx.projectRoot);
        const estimate = await estimatePlan(dir);
        if (!planOverThreshold(estimate)) {
          return { refusal: `The plan needs ${estimate.dispatches} dispatch(es), ${estimate.minutes.min}-${estimate.minutes.max} min: within the threshold (${estimate.thresholds.maxDispatches} dispatches, ${estimate.thresholds.maxMinutes} min), so it runs without a confirmation.` };
        }
        const name = label(dir, ctx.projectRoot);
        return {
          title: `Run ${estimate.dispatches} reviewer dispatches (${estimate.minutes.min}-${estimate.minutes.max} min) for ${name}?`,
          lines: [
            `dispatches: ${estimate.dispatches} (${estimate.roles} roles, ${estimate.slices} slices, ${estimate.sequentialBatches} batch(es) one after another)`,
            `expected duration: ${estimate.minutes.min}-${estimate.minutes.max} min`,
            `threshold: ${estimate.thresholds.maxDispatches} dispatches or ${estimate.thresholds.maxMinutes} min (${estimate.overReasons.join("; ")})`,
            ...estimate.perRole.map((role) => `  ${cardSafe(role.role)}: ${role.slices} slice(s), ${role.waves} wave(s)`),
            "yes: this plan may run; a re-cut plan asks again",
          ],
          subject: `package ${name}`,
          prepared: { dir, planKey: planKeyOf(estimate) },
        };
      } catch (error) {
        return failed(error);
      }
    },
    async apply(_input, _ctx, confirmation, prepared): Promise<OperatorApplyResult> {
      if (prepared === undefined) return { output: "review_confirm_plan: nothing prepared for this card", isError: true };
      const estimate = await estimatePlan(prepared.dir);
      if (planKeyOf(estimate) !== prepared.planKey) return { output: "The plan changed after the card was shown; nothing was recorded. Ask again.", isError: true };
      const record = await recordPlanConfirmation(prepared.dir, estimate, { quote: confirmation.quote, confirmedVia: confirmation.confirmedVia, ...cardPressFields(confirmation), at: confirmation.at });
      return { output: `plan confirmed ${decidedBy(record.confirmedVia, record.at)}: ${record.dispatches} dispatch(es), ${record.minutes[0]}-${record.minutes[1]} min` };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// 9. review_decide_premise (flow 459)

/** `digest` is the shown finding's (see `HeldFinding.digest`): apply records only while the finding still reads the same. */
type PremisePrepared = { dir: string; finding: string; severity: string; answer: "uphold" | "dismiss"; reason: string; digest: string };

function decidePremiseSpec(): OperatorConfirmSpec<PremisePrepared> {
  return {
    name: "review_decide_premise",
    autoModeGrant: true,
    autoModeLimit: (prepared) => prepared !== undefined && (prepared.answer === "uphold" || ["minor", "info"].includes(prepared.severity)) ? undefined
      : `dismissing a ${prepared?.severity ?? "held"} finding needs a person; it may uphold one, or dismiss a minor one`,
    description:
      "Record the operator's answer to a finding the premise judge held (verdict challenged or owner-decision): uphold keeps it at its original severity, dismiss records it dismissed-incorrect with the reason as evidence. " +
      "Pass the review package, the finding (its global_id or id), the answer you are asking for and the reason. Same effect as `keryx review decide-premise` at a terminal. A held finding never goes to a fixer before this is answered.",
    inputSchema: {
      type: "object",
      properties: {
        package: packageSchema,
        finding: { type: "string", description: "The held finding: its global_id or id." },
        answer: { type: "string", enum: ["uphold", "dismiss"], description: "The answer to record if the operator confirms." },
        reason: { type: "string", description: "Why, in a sentence the operator will read." },
      },
      required: ["package", "finding", "answer", "reason"],
      additionalProperties: false,
    },
    async buildCard(input, ctx): Promise<OperatorCardResult<PremisePrepared>> {
      const ref = packageRef(input);
      const given = reasonOf(input);
      const finding = typeof input["finding"] === "string" ? input["finding"].trim() : "";
      const answer = input["answer"];
      if (ref === undefined) return { refusal: "package is required" };
      if (finding === "") return { refusal: "finding is required" };
      if (answer !== "uphold" && answer !== "dismiss") return { refusal: 'answer must be "uphold" or "dismiss"' };
      if ("refusal" in given) return given;
      const { reason } = given;
      try {
        const dir = await resolvePackage(ref, ctx.projectRoot);
        const held = await findHeldFinding(dir, finding);
        if (!held.ok) return { refusal: held.refusal };
        const found = held.finding;
        const name = label(dir, ctx.projectRoot);
        return {
          title: answer === "uphold" ? `Uphold finding ${cardSafe(found.key)} in ${name} at ${cardSafe(found.severity)}?` : `Dismiss finding ${cardSafe(found.key)} in ${name} as incorrect?`,
          lines: [
            `finding: ${cardSafe(found.key)} (${cardSafe(found.severity)}): ${cardSafe(found.problem)}`,
            `premise judge: ${cardSafe(found.verdict)}: ${cardSafe(found.question)}`,
            ...(found.answered === undefined ? [] : [`already answered: ${found.answered}; this answer replaces it`]),
            `reason: ${cardSafe(reason)}`,
            answer === "uphold"
              ? `yes: the finding is kept at ${cardSafe(found.severity)} and goes to the fixer again`
              : "yes: the finding is recorded dismissed-incorrect with your reason as the evidence",
          ],
          subject: `package ${name}, finding ${cardSafe(found.key)}`,
          prepared: { dir, finding: found.key, severity: found.severity, answer, reason, digest: found.digest },
        };
      } catch (error) {
        return failed(error);
      }
    },
    async apply(_input, ctx, confirmation, prepared): Promise<OperatorApplyResult> {
      if (prepared === undefined) return { output: "review_decide_premise: nothing prepared for this card", isError: true };
      // Everything the card showed (the problem, the judge's question, an earlier answer, the severity and the verdict),
      // compared as one digest: a change to any of them after the card was drawn needs the operator again.
      const again = await findHeldFinding(prepared.dir, prepared.finding);
      if (!again.ok || again.finding.digest !== prepared.digest) {
        return { output: "The finding changed after the card was shown; nothing was recorded. Ask again.", isError: true };
      }
      const warnings: string[] = [];
      await answerPremiseQuestion(
        prepared.dir,
        { finding: again.finding, answer: prepared.answer, reason: prepared.reason, quote: confirmation.quote, at: confirmation.at, confirmedVia: confirmation.confirmedVia, ...cardPressFields(confirmation) },
        { cwd: ctx.projectRoot, warn: (line) => warnings.push(`warning: ${line}`) },
      );
      return { output: [`premise question on ${prepared.finding} answered ${prepared.answer} ${decidedBy(confirmation.confirmedVia, confirmation.at)} in operator-decisions.json and findings.json`, ...warnings].join("\n") };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// 10. review_complete (flow 464)

const COMPLETION_FILE = "completion-confirmation.json";
const MAX_DISPOSITION_FINDING_CHARS = 200;
const MAX_DISPOSITION_EVIDENCE_CHARS = 300;

type CompletePrepared = { dir: string; head: string | undefined; digest: string; dispositions: readonly FindingDispositionRecord[] };

const dispositionsSchema = {
  type: "array",
  description:
    "Optional. How each earlier finding was handled in this fix round, recorded when the round closes (the same as `review complete --finding … --disposition … --evidence …`). The operator sees every entry on the card, whole, so a long list makes a long card (a card over the Telegram limit is answered in the shell). A finding the package does not hold, and any state but `unknown` without evidence, refuse the card.",
  items: {
    type: "object",
    properties: {
      finding: { type: "string", maxLength: MAX_DISPOSITION_FINDING_CHARS, description: "The finding's global id or display id; it must be a finding this package holds." },
      disposition: { type: "string", enum: [...FINDING_DISPOSITION_STATES] },
      evidence: {
        type: "string",
        maxLength: MAX_DISPOSITION_EVIDENCE_CHARS,
        description: `The commit or reasoning behind the disposition; required for every state except \`unknown\`. At most ${MAX_DISPOSITION_EVIDENCE_CHARS} characters of plain single-line text; the card shows it whole.`,
      },
    },
    required: ["finding", "disposition"],
    additionalProperties: false,
  },
} as const;

/** The `dispositions` input, checked entry by entry; the first bad entry refuses the card. */
function completionDispositions(input: Record<string, unknown>): FindingDispositionRecord[] | { refusal: string } {
  const raw = input["dispositions"];
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return { refusal: "dispositions must be an array of { finding, disposition, evidence? }" };
  const records: FindingDispositionRecord[] = [];
  for (const [index, entry] of raw.entries()) {
    const item = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    const finding = typeof item["finding"] === "string" ? item["finding"].trim() : "";
    const state = item["disposition"];
    const evidence = item["evidence"];
    if (finding === "") return { refusal: `dispositions[${index}]: finding is required` };
    if (typeof state !== "string" || !(FINDING_DISPOSITION_STATES as readonly string[]).includes(state)) {
      return { refusal: `dispositions[${index}]: disposition must be one of ${FINDING_DISPOSITION_STATES.join(", ")}` };
    }
    if (evidence !== undefined && typeof evidence !== "string") return { refusal: `dispositions[${index}]: evidence must be text` };
    const text = evidence?.trim();
    if (finding.length > MAX_DISPOSITION_FINDING_CHARS) return { refusal: `dispositions[${index}]: finding is longer than ${MAX_DISPOSITION_FINDING_CHARS} characters` };
    if (text !== undefined && text.length > MAX_DISPOSITION_EVIDENCE_CHARS) {
      return { refusal: `dispositions[${index}]: evidence is ${text.length} characters; the card shows it whole, so the limit is ${MAX_DISPOSITION_EVIDENCE_CHARS}` };
    }
    for (const [field, value] of [["finding", finding], ["evidence", text ?? ""]] as const) {
      if (hiddenInCard(value)) return { refusal: `dispositions[${index}]: ${field} ${HIDDEN_IN_CARD}` };
    }
    records.push({ finding, state: state as FindingDispositionState, ...(text === undefined || text === "" ? {} : { evidence: text }) });
  }
  return records;
}

const dispositionLine = (record: FindingDispositionRecord): string =>
  `disposition: ${cardSafe(record.finding)} → ${record.state}${record.evidence === undefined ? "" : `: "${cardSafe(record.evidence)}"`}`;

type CompletionFacts = { reviewId: string; head: string | undefined; evidence: string; waivers: string[]; status: string };

/** What the card shows, read from the package. The same read is repeated in `apply` to see that nothing moved. */
async function completionFacts(dir: string): Promise<CompletionFacts> {
  const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")) as {
    reviewId?: string;
    status?: string;
    target?: { kind?: string; head?: unknown };
    readiness_waivers?: Array<{ item: string; operator_quote: string; confirmedVia?: string }>;
  };
  const recorded = typeof manifest.target?.head === "string" && manifest.target.head !== "" ? manifest.target.head : undefined;
  const report = readFileSync(path.join(dir, "report.md"), "utf8");
  const evidenceLine = evidenceLevelLine(report);
  const waivers = (manifest.readiness_waivers ?? []).map((waiver) => `waiver: readiness item ${cardSafe(waiver.item)}: "${quoteWhole(waiver.operator_quote)}"${waiver.confirmedVia === "auto-mode" ? " (auto-mode)" : ""}`);
  let coverage: ReturnType<typeof readCoverageWaiver>;
  try {
    coverage = readCoverageWaiver((JSON.parse(readFileSync(path.join(dir, "research.json"), "utf8")) as { dispatch?: unknown }).dispatch);
  } catch (error) {
    // A package with no research.json carries no coverage waiver; one that cannot be read is not "none".
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      waivers.push(`waiver: coverage, could not read research.json (${cardSafe(error instanceof Error ? error.message : String(error))}); the research gate will refuse`);
    }
    coverage = undefined;
  }
  if (coverage !== undefined) waivers.push(`waiver: coverage, ${coverage.files.length} file(s) not reviewed: "${quoteWhole(coverage.operatorQuote)}"${coverage.confirmedVia === "auto-mode" ? " (auto-mode)" : ""}`);
  for (const decision of await readOperatorDecisions(dir)) {
    const items = decision.subject?.items ?? [];
    const what = decision.kind === "mutation-waiver" ? "mutation pass not run" : "reviewer override, left out";
    waivers.push(`waiver: ${what}${items.length === 0 ? "" : ` ${cardSafe(items.join(", "))}`}: "${quoteWhole(decision.quote)}" (${decision.confirmedVia}${decision.hostQuestion === undefined ? "" : ` ${cardSafe(decision.hostQuestion.source)}:${cardSafe(decision.hostQuestion.ref)}`})`);
  }
  return {
    reviewId: manifest.reviewId ?? path.basename(dir),
    head: recorded === undefined ? undefined : cardSafe(recorded),
    evidence: evidenceLine === undefined ? "evidence level: the report has no `Evidence level:` line; the gate will refuse" : cardSafe(evidenceLine),
    waivers,
    status: manifest.status ?? "",
  };
}

/** A stored waiver quote shown whole; when the card has to rewrite or hide something in it, the card says so. */
function quoteWhole(text: string): string {
  return hiddenInCard(text) ? `${cardSafe(text)} [the stored quote holds characters this card hides or rewrites]` : text;
}

const factsDigest = (facts: CompletionFacts): string => createHash("sha256").update(JSON.stringify(facts)).digest("hex");

function completeSpec(seams: ReviewConfirmSeams): OperatorConfirmSpec<CompletePrepared> {
  return {
    name: "review_complete",
    autoModeGrant: true,
    description:
      "Close a review round: the operator sees the reviewed head SHA, the report's evidence level and every waiver the package carries (readiness, coverage, mutation, reviewer override), and says yes before the round is closed. " +
      "Pass the review package; the round closes against the head the package recorded. Same gates and same effect as `keryx review complete` at a terminal; " +
      "record the waivers first with review_waive_readiness or review_waive_coverage. A fix round passes `dispositions` (finding, disposition, evidence) for the earlier findings; the card lists each one. A refused gate closes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        package: packageSchema,
        dispositions: dispositionsSchema,
      },
      required: ["package"],
      additionalProperties: false,
    },
    async buildCard(input, ctx): Promise<OperatorCardResult<CompletePrepared>> {
      const ref = packageRef(input);
      if (ref === undefined) return { refusal: "package is required" };
      const dispositions = completionDispositions(input);
      if ("refusal" in dispositions) return dispositions;
      try {
        const dir = await resolvePackage(ref, ctx.projectRoot);
        const facts = await completionFacts(dir);
        if (facts.status === "closed") return { refusal: `${facts.reviewId} is already complete` };
        if (dispositions.length > 0) await checkDispositions(dir, dispositions);
        const name = label(dir, ctx.projectRoot);
        const at = facts.head === undefined ? "" : ` at ${facts.head.slice(0, 12)}`;
        return {
          title: `Complete review ${cardSafe(facts.reviewId)}${at}?`,
          lines: [
            facts.head === undefined
              ? "reviewed head: not recorded (the package does not carry a commit)"
              : `reviewed head: ${facts.head}`,
            facts.evidence,
            ...(facts.waivers.length === 0 ? ["waivers: none"] : facts.waivers),
            ...dispositions.map(dispositionLine),
            "yes: the head, evidence-level, research and readiness gates run now; a refusal closes nothing",
          ],
          subject: `package ${name}${facts.head === undefined ? "" : `, head ${facts.head.slice(0, 12)}`}`,
          prepared: { dir, head: facts.head, digest: factsDigest(facts), dispositions },
        };
      } catch (error) {
        return failed(error);
      }
    },
    async apply(_input, ctx, confirmation, prepared): Promise<OperatorApplyResult> {
      if (prepared === undefined) return { output: "review_complete: nothing prepared for this card", isError: true };
      let facts: CompletionFacts;
      try {
        facts = await completionFacts(prepared.dir);
      } catch (error) {
        return { output: `review_complete refused: ${errorText(error)} — nothing was recorded`, isError: true };
      }
      if (factsDigest(facts) !== prepared.digest) {
        return { output: "The head, the evidence level or the waivers changed after the card was shown; nothing was recorded. Ask again.", isError: true };
      }
      const run = await runCompletionGates(ctx.projectRoot, prepared, confirmation.at, seams);
      if (!run.closed) return { output: `review_complete refused: ${errorText(run.gateError)} — nothing was recorded`, isError: true };
      const recordError = await writeCompletionRecord(prepared.dir, {
        quote: confirmation.quote,
        confirmedVia: confirmation.confirmedVia,
        ...cardPressFields(confirmation),
        at: confirmation.at,
        head: prepared.head,
        evidence: facts.evidence,
        waivers: facts.waivers,
        dispositions: prepared.dispositions,
      });
      return completionOutput(`review ${facts.reviewId} complete${prepared.head === undefined ? "" : ` at ${prepared.head.slice(0, 12)}`} (${confirmation.confirmedVia}, ${confirmation.at})`, run, recordError);
    },
  };
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

type CompletionRun = { done: Awaited<ReturnType<typeof completeReviewGated>> | undefined; gateError: unknown; closed: boolean };

/** Runs the gates and the close. The engine closes the manifest before its own bookkeeping, so a throw is not proof that nothing closed. */
async function runCompletionGates(projectRoot: string, prepared: CompletePrepared, at: string, seams: ReviewConfirmSeams): Promise<CompletionRun> {
  let done: CompletionRun["done"];
  let gateError: unknown;
  try {
    done = await completeReviewGated(projectRoot, prepared.dir, {
      dispositions: prepared.dispositions,
      prLookup: seams.prLookup ?? trackerPrLookup,
      prFiles: seams.prFiles ?? githubPrFiles,
      now: new Date(at),
    });
  } catch (error) {
    gateError = error;
  }
  // Flow 521: like `keryx review complete` at a terminal, a closed PR round becomes an Attempt of its Desktop Review.
  if (done !== undefined && seams.registerSession !== undefined) {
    try {
      await seams.registerSession(prepared.dir, projectRoot);
    } catch (error) {
      done.warnings.push(`not registered as a Desktop review attempt: ${errorText(error)}`);
    }
  }
  const closed = done !== undefined || (await completionFacts(prepared.dir).catch(() => undefined))?.status === "closed";
  return { done, gateError, closed };
}

/** The error when the record could not be written; undefined when it was. */
async function writeCompletionRecord(dir: string, record: Record<string, unknown>): Promise<unknown> {
  try {
    await writeFileAtomic(path.join(dir, COMPLETION_FILE), `${JSON.stringify(record, null, 2)}\n`);
    return undefined;
  } catch (error) {
    return error;
  }
}

function completionOutput(closedLine: string, run: CompletionRun, recordError: unknown): OperatorApplyResult {
  const problems: string[] = [];
  if (recordError !== undefined) problems.push(`the round is closed but the confirmation record could not be written: ${errorText(recordError)}`);
  if (run.gateError !== undefined) problems.push(`the round is closed but its bookkeeping stopped: ${errorText(run.gateError)}`);
  return {
    output: [
      closedLine,
      ...problems,
      ...(run.done?.readiness === undefined ? [] : [readinessLine(run.done.readiness)]),
      ...(run.done?.warnings ?? []).map((warning) => `warning: ${warning}`),
    ].join("\n"),
    ...(problems.length === 0 ? {} : { isError: true }),
  };
}

/** The specs with the tracker seams a test replaces; `reviewConfirmSpecs()` is this with the CLI's defaults. */
export function buildReviewConfirmSpecs(seams: ReviewConfirmSeams = {}): readonly OperatorConfirmSpec[] {
  return [
    chunksAnswerSpec(),
    publishSpec(seams),
    waiveCoverageSpec(),
    waiveReadinessSpec(seams),
    decisionSpec("mutation-waiver"),
    decisionSpec("reviewer-override"),
    replySpec(seams),
    confirmPlanSpec(),
    decidePremiseSpec(),
    completeSpec(seams),
  ] as readonly OperatorConfirmSpec[];
}

export function reviewConfirmSpecs(): readonly OperatorConfirmSpec[] {
  return buildReviewConfirmSpecs({
    registerSession: (packageDir, projectRoot) => registerSessionPackageForProject(projectRoot, packageDir, { prLookup: trackerPrLookup, prFiles: githubPrFiles }),
  });
}
