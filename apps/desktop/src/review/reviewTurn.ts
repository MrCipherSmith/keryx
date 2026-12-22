// Desktop Review v3, stage 1 (docs/requirements/keryx-desktop-review-v3/specification.md, «Ход ревью (этап 1)»): a
// manual review is a turn in a live session. These builders produce the exact turn texts; they send nothing.
// A literal `/review` would be keryx's review-inbox view in the ACP shell, so the turn names the skill in plain text.
import type { DeskRevision, DeskRunKey, DeskRunSnapshot } from "../../../../src/review/desk-run-types";
import { sameRange } from "../../../../src/review/board-badges";
import { DEFAULT_REVIEW_MAX_ROUNDS, DEFAULT_REVIEW_PARALLEL, DESK_REVIEW_POOLS, deskOptionsKey, readDeskOptionsJson, type DeskReviewModel, type DeskReviewOptions } from "../../../../src/review/desk-run-options";
import { reviewStateId } from "../../../../src/review/review-state-id";

export const REVIEW_SKILL_PATH = ".metaproject/skills/gdskills/review/review-orchestrator/SKILL.md";

/** Shown when the target session is running a turn: nothing is sent and nothing is queued (AC8). */
export const REVIEW_SESSION_BUSY = "The session is running a turn. Send the review when it finishes.";

/** Session prompts currently have no transport contract for a total input + output token ceiling.
 * Refuse a bounded review before opening a session or changing its permission mode. */
export function assertSessionReviewBudget(options?: Pick<DeskReviewOptions, "maxTokens">): void {
  if (options?.maxTokens !== undefined && options.maxTokens > 0) {
    throw new Error("This session cannot enforce a hard token limit. No review was started. Use 0 only if you want to run without a token limit.");
  }
}

/**
 * Recheck after the form opened: its GitHub account, range and local badge may all have changed. A `fresh` launch (a
 * Restart, whose `state open --fresh` abandons the current round) is not refused for an interrupted round or an
 * existing result; it is still refused while a review really runs.
 */
export function assertReviewLaunch(snapshot: DeskRunSnapshot, revision: DeskRevision, explicitSession: boolean, fresh = false): void {
  const review = snapshot.review;
  if (!review) return; // Older CLI versions only return worker history.
  if (!review.open || !sameRange(review, revision)) throw new Error("stale: The pull request changed. Refresh the board and open the review again.");
  if (review.unavailable) throw new Error("The local review status could not be read. Refresh the board before trying again.");
  if (!fresh && review.localReview?.runState === "interrupted") throw new Error("Resume the interrupted round from Reviews.");
  if (review.localReview?.active) throw new Error("A review is already running. Open it from Reviews.");
  if (!fresh && !explicitSession && review.localReview?.source === "session" && review.localReview.ready) {
    throw new Error("This revision already has a result. Open it from Reviews.");
  }
}

export function reviewPullRequestUrl(key: Pick<DeskRunKey, "repo" | "number">): string {
  return `https://github.com/${key.repo}/pull/${key.number}`;
}

/** One shell word: plain tokens stay as they are, anything else is single-quoted. */
function shellWord(value: string): string {
  return /^[\w.,:/@%+=-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The review round limit keryx enforces, as the settings line says it: 0 is none, omitted is the default. */
export function describeRoundLimit(maxRounds: number | undefined): string {
  return maxRounds === 0 ? "no round limit" : `round limit ${maxRounds ?? DEFAULT_REVIEW_MAX_ROUNDS}`;
}

/** The PR round of a review attempt, when the CLI reports it (`prRound`); read structurally, as older CLIs do not. */
export function attemptPrRound(attempt: unknown): number | undefined {
  const value = attempt && typeof attempt === "object" ? (attempt as { prRound?: unknown }).prRound : undefined;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * What the Restart dialog starts its round limit from: the saved limit, or, when the review's current PR round has
 * reached it, one round more (`reached`), so the restarted round is allowed. An unknown PR round keeps the saved limit.
 */
export function restartRoundLimit(options: DeskReviewOptions | undefined, prRound: number | undefined): { saved: number; initial: number; reached: boolean } {
  const saved = options?.maxRounds ?? DEFAULT_REVIEW_MAX_ROUNDS;
  const reached = saved > 0 && prRound !== undefined && prRound >= saved;
  return { saved, initial: reached ? prRound + 1 : saved, reached };
}

/** The restart's launch settings with round limit `maxRounds`; the default is left out, as canonical settings do. */
export function withRoundLimit(options: DeskReviewOptions, maxRounds: number): DeskReviewOptions {
  const next: DeskReviewOptions = { ...options, maxRounds };
  if (maxRounds === DEFAULT_REVIEW_MAX_ROUNDS) delete next.maxRounds;
  return next;
}

/** The launch form's own starting settings: Auto, adaptive, no limits, no model pools (empty tiers use the project's routing). */
export function sessionDefaultReviewOptions(): DeskReviewOptions {
  return { mode: "auto", adaptive: true, modelPools: { strong: [], middle: [], light: [] } };
}

/**
 * The settings a Restart starts its round with. Saved settings keep everything but the limit; a review with none starts
 * from the launch form's defaults plus the limit, and stays without settings while the limit is still the default.
 */
export function restartLaunchOptions(options: DeskReviewOptions | undefined, maxRounds: number): DeskReviewOptions | undefined {
  if (options === undefined && maxRounds === DEFAULT_REVIEW_MAX_ROUNDS) return undefined;
  return withRoundLimit(options ?? sessionDefaultReviewOptions(), maxRounds);
}

/** The launch settings in one readable line: mode, adaptivity, parallelism, round limit, limits, model pools and Flow. */
export function describeLaunchSettings(options?: DeskReviewOptions): string {
  if (!options) return "defaults";
  const parts = [`mode ${options.mode}`];
  if (options.orchestrator === false) parts.push("single reviewer");
  else parts.push(`adaptive ${options.adaptive ? "on" : "off"}`);
  if (options.maxParallel !== undefined) parts.push(`max parallel ${options.maxParallel}`);
  if (options.orchestrator !== false) parts.push(describeRoundLimit(options.maxRounds));
  const limits = [
    options.maxMinutes !== undefined && `${options.maxMinutes} min`,
    options.maxWaves !== undefined && `${options.maxWaves} waves`,
    options.maxTokens !== undefined && `${options.maxTokens} tokens`,
  ].filter((limit): limit is string => typeof limit === "string");
  parts.push(limits.length ? `limits ${limits.join(", ")}` : "no limits");
  const pools = DESK_REVIEW_POOLS.filter(pool => options.modelPools[pool].length > 0)
    .map(pool => `${pool} ${options.modelPools[pool].map(model => `${model.provider}/${model.model}`).join(", ")}`);
  parts.push(pools.length ? `models ${pools.join(" / ")}` : "models: session default");
  if (options.autoPublish) parts.push("publish automatically");
  parts.push(options.flowId ? `Flow ${options.flowId}` : "no Flow");
  return parts.join("; ");
}

/** The transcript already persists the generated request. Decode its display facts without using it to start a turn. */
export function reviewLaunchReceipt(text: string) {
  if (!text.startsWith("Review pull request https://github.com/")) return;
  const [target, , revision, command, settings, ...rest] = text.split("\n");
  // An update round's turn carries its rule between the settings and the request.
  const request = rest[0]?.startsWith("Update: ") ? rest.slice(1) : rest;
  const subject = /^Review pull request https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*) (as the single reviewer\.|with the review-orchestrator skill \()/.exec(target!);
  const range = /^Review this revision: base ([a-f0-9]{40}), head ([a-f0-9]{40})\.$/.exec(revision ?? "");
  if (!subject || !range || !settings?.startsWith("Launch settings: ")) return;
  const pin = `--pr https://github.com/${subject[1]}/pull/${subject[2]} --base ${range[1]} --head ${range[2]}`;
  if (!command?.startsWith(`First run: keryx review state open ${pin} `)) return;
  const serialized = / --settings '([^']*)'/.exec(command)?.[1];
  let options: DeskReviewOptions | undefined;
  if (serialized) {
    try { options = readDeskOptionsJson(serialized); }
    catch { /* A legacy request may carry no portable settings. */ }
  }
  const unknown = !!serialized && !options;
  const oneReviewer = subject[3] === "as the single reviewer.";
  const limits = [
    options?.maxMinutes === undefined ? "No added time limit" : `${options.maxMinutes} min`,
    options?.maxTokens === undefined ? "No added token limit" : `${options.maxTokens.toLocaleString()} tokens`,
    !oneReviewer && options?.maxWaves !== undefined ? `${options.maxWaves} waves` : "",
    !oneReviewer && options ? options.maxRounds === 0 ? "No round limit" : `Round limit ${options.maxRounds ?? DEFAULT_REVIEW_MAX_ROUNDS}` : "",
  ].filter(Boolean).join(" · ");
  return {
    pr: `${subject[1]} #${subject[2]}`, baseSha: range[1]!, headSha: range[2]!,
    mode: options ? options.mode === "auto" ? "Auto" : "Manual" : unknown ? "Unrecorded" : "Session defaults",
    reviewers: oneReviewer ? "1 reviewer" : unknown ? "Total set by the plan" : `Up to ${options?.maxParallel ?? DEFAULT_REVIEW_PARALLEL} in parallel · total set by the plan`,
    limits: unknown ? "Unrecorded" : limits,
    publication: unknown ? "Unrecorded" : options?.autoPublish ? "Automatic publication requested" : "Automatic publication off",
    request: request[0]?.startsWith("Request: ") ? request.join("\n").slice("Request: ".length) : "",
  };
}

/** A live model catalogue may be unavailable until the project connects. Unknown inventory makes no claim. */
export function unavailableReviewModels(required: readonly DeskReviewModel[], available?: readonly DeskReviewModel[]): string[] {
  if (!available?.length) return [];
  const key = (model: DeskReviewModel) => `${model.provider}/${model.model}`;
  const inventory = new Set(available.map(key));
  return [...new Set(required.map(key))].filter(value => !inventory.has(value));
}

export function unavailableReviewModelMessage(models: readonly string[]): string {
  return `The saved reviewer plan requires ${models.join(", ")}, unavailable in this project’s model list. Check model routing. Restore the saved route before resuming, or prepare updated reviewer assignments for the same revision with the existing review settings.`;
}

export interface ReviewStartTurnInput {
  key: DeskRunKey;
  revision: DeskRevision;
  /** The session the turn goes into; the skill records it as the round's session. */
  sessionId: string;
  options?: DeskReviewOptions | undefined;
  /** Defaults to `deskOptionsKey(options)`; an empty key leaves `--settings` out (unknown settings). */
  settingsKey?: string | undefined;
  /** The user's own request, when the review was asked for in words. */
  request?: string | undefined;
  /** An update round: `state open` reopens a Review the operator closed instead of refusing it. */
  reopen?: boolean | undefined;
  /** An update round: the head the Review's latest round read. The turn then asks for a delta from it, not a new review. */
  updateFrom?: string | undefined;
  /** A Restart: `state open --fresh` abandons the last round on the same range and opens the next one. */
  fresh?: boolean | undefined;
  /**
   * A new round opened because the author re-requested a review on an unchanged head (flow 566, R4): the request's
   * ISO time. `state open` reopens a published round on the same head only with `--requested-at` later than the
   * publication; a new head needs none.
   */
  requestedAt?: string | undefined;
  deadline?: number | undefined;
}

/** The `keryx review state open` command the start turn asks the skill to run first. */
export function reviewStateOpenCommand(input: ReviewStartTurnInput): string {
  const { key, revision, sessionId } = input;
  const settings = input.settingsKey ?? deskOptionsKey(input.options);
  const args = ["--pr", reviewPullRequestUrl(key), "--base", revision.baseSha, "--head", revision.headSha,
    ...(key.viewer ? ["--viewer", key.viewer] : []), "--session", sessionId, ...(settings ? ["--settings", settings] : []),
    "--source", "desktop", ...(input.deadline !== undefined ? ["--deadline", new Date(input.deadline).toISOString()] : []), ...(input.reopen ? ["--reopen"] : []), ...(input.fresh ? ["--fresh"] : []),
    ...(input.requestedAt !== undefined ? ["--requested-at", input.requestedAt] : [])];
  return ["keryx review state open", ...args.map(shellWord)].join(" ");
}

/**
 * How the launch pools reach a reviewer, said in the turn itself: the project's copy of the skill may be older than this
 * rule, and a reviewer dispatched without it runs on the session model with nothing said.
 */
export const REVIEW_POOLS_RULE = "The launch model pools are applied by keryx, not by you: before each reviewer run `keryx review tier` without `--session-provider`/`--session-model` and pass the provider and model it prints as `expected_model` on that reviewer's `spawn_subagent` call (and its `model_class` when it prints one).";

/**
 * What an update round is, said in the turn: the next round of the SAME Review on the head the pull request moved to.
 * Without it the turn read as a fresh review of the whole range, and a session that planned the delta by hand
 * (`--target branch`, `--no-prior-round`) lost the earlier findings and the package's pull request, so nothing of it
 * could be published. One line, starting with `Update: `: `reviewLaunchReceipt` skips it by that prefix.
 */
export function reviewUpdateRule(url: string, reviewedHead: string, head: string): string {
  return `Update: this is the update round of the Review that read ${reviewedHead}; the pull request has moved to ${head}. `
    + "Keep that Review and its findings: do not start a new review. "
    + `Plan the round with \`keryx review plan --target ${url} --head ${head}\` (never \`--target branch\`, never \`--no-prior-round\`), so it is a delta from ${reviewedHead} whose package stays bound to the pull request and can be published. `
    + "Re-check on the new head every earlier finding whose code changed and say for each whether it is closed, still open, partly fixed or regressed; review the code that is new since that head; carry every other earlier finding with its status. "
    + "If the plan widens the round beyond that delta, tell the operator its `weakPrevious` reason and ask before running the wider round. "
    + "The report is the Review's current state on the new head, in three lists: fixed since the last round, still open, new. "
    + "Record the round's counts with `keryx review state round --findings <blocker>,<major>,<minor>,<info>,<carried>,<rechecked>`.";
}

/** The turn that starts (or resumes, by the round rule R5) a Desktop review in a session. */
export function reviewStartTurn(input: ReviewStartTurnInput): string {
  const { key, revision } = input;
  const url = reviewPullRequestUrl(key);
  const request = input.request?.trim();
  const pools = DESK_REVIEW_POOLS.some(pool => (input.options?.modelPools[pool].length ?? 0) > 0);
  return [
    ...(input.options?.orchestrator === false ? [
      `Review pull request ${url} as the single reviewer. Do the review yourself without dispatching other reviewers.`,
      "Keep the round's progress and findings with `keryx review state`. Record your verdict with the local state command when finished.",
    ] : [
      `Review pull request ${url} with the review-orchestrator skill (${REVIEW_SKILL_PATH}).`,
      "This is a Desktop review: keep its state with `keryx review state` as the skill's \"Desktop review state\" section says (a copy of the skill without that section is older than this keryx: follow `keryx review state --help` instead)."
        // Kept on this line: `reviewLaunchReceipt` reads the turn by line position.
        + (pools ? ` ${REVIEW_POOLS_RULE}` : ""),
    ]),
    `Review this revision: base ${revision.baseSha}, head ${revision.headSha}.`,
    `First run: ${reviewStateOpenCommand(input)}`,
    `Launch settings: ${describeLaunchSettings(input.options)}.`,
    ...(input.updateFrom && input.updateFrom !== revision.headSha ? [reviewUpdateRule(url, input.updateFrom, revision.headSha)] : []),
    ...(request ? [`Request: ${request}`] : []),
  ].join("\n");
}

export interface ReviewContinueTurnInput {
  key: DeskRunKey;
  note?: string | undefined;
  /** The earlier Desktop attempt the Continue button belongs to (a v2 attempt may have no review.json yet). */
  attemptId?: string | undefined;
  /** The attempt's revision: with `sessionId`, the turn can open the round when the review has no review.json. */
  revision?: DeskRevision | undefined;
  /** The session the turn goes into. */
  sessionId?: string | undefined;
}

/** `keryx review desk-run status` for one attempt, with the flags that command requires. */
function deskRunStatusCommand(key: DeskRunKey, attemptId: string): string {
  const args = ["--json", "--repo", key.repo, "--repository-id", key.repositoryId, "--viewer", key.viewer,
    "--number", String(key.number), "--id", attemptId];
  return ["keryx review desk-run status", ...args.map(shellWord)].join(" ");
}

/** The turn that continues a Desktop review in the session that holds it. */
export function reviewContinueTurn({ key, note, attemptId, revision, sessionId }: ReviewContinueTurnInput): string {
  const id = reviewStateId(key.repo, key.number, key.viewer || null);
  const text = note?.trim();
  const attempt = attemptId?.trim();
  const findings = attempt && key.viewer && key.repositoryId ? ` (its findings: \`${deskRunStatusCommand(key, attempt)}\`)` : "";
  // Review v2 attempts are imported into review.json only at stage 2: until then `state show` finds no review.
  const fallback = revision && sessionId
    ? [`If \`state show\` reports no review, run \`${reviewStateOpenCommand({ key, revision, sessionId })}\`${attempt ? ` and continue the earlier Desktop attempt ${attempt}${findings}` : ""}.`]
    : [];
  return [
    `Continue the Desktop review of ${reviewPullRequestUrl(key)} in this session (review ${id}).`,
    ...(revision ? [`Attempt${attempt ? ` ${attempt}` : ""} revision: base ${revision.baseSha}, head ${revision.headSha}.`] : []),
    `Run \`keryx review state show --review ${id}\`, take the round's package and carry on from the step its state names; do not start a new package for the same head.`,
    ...fallback,
    ...(text ? [text] : []),
  ].join("\n");
}
