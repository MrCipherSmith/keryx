import { LIGHT_FIXED_REVIEWERS } from "./coverage";
import { autoModeDecisions } from "./auto-decisions";
import { withCompletionLock } from "./completion-lock";
import type { CompletionWriter } from "./completion-write";
import { hostQuestionFields, type HostQuestion } from "./types";
// One checklist that a review passes before it may be called completed or reach GitHub. Every item reuses a check that
// already exists; this module only puts them in one list, names the repair command of each, and records a waiver in the
// operator's own words. Nothing here writes except `waiveReadiness`.

import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { shellWord } from "../lib/shell-quote";
import { testsNotRunWarning } from "./tests-to-run";
import { writeFileAtomic } from "../lib/fs";
import { readJsonFileOr } from "../lib/json";
import { isCapDrop, isReasonedDrop } from "./blast-radius";
import { computeCoverage, readManifest } from "./coverage-complete";
import { roleDispatchWaves } from "./waves";
import type { SliceManifest } from "./slice";
import { hasChunkPlan } from "./chunks";
import { packageScopeFiles } from "./coverage";
import { deltaAccount, packageReadFiles, recordedDelta } from "./recorded-delta";
import { completeHeadGate, isPrBound, type PrLookup } from "./complete-head-gate";
import { dispatchErrors } from "./dispatch";
import { ORCHESTRATOR_LOG, memoryCalls, readToolLog } from "./layers-usage";
import { CALLER_ORCHESTRATOR, CALLER_UNATTRIBUTED, ENV_REVIEW_CALLER_TOKEN } from "./orchestrator-log";
import { readRunProfile } from "./run-profile";
import { AUTO_MODE_ACTOR, decisionMaker, type PremiseQuestionDecision } from "./operator-decisions";
import { awaitingOperator, latestPremiseDecision, premiseHoldState } from "./premise";
import { premiseRecords } from "./verdict";
import { packageParityWarnings } from "./parity";
import { dispatchRuns, packageCoverageErrors, researchErrors, type DispatchRun } from "./research";
import { asRecord as record } from "./record";
import { COVERAGE_MD_MARK, parseCoverageEntries } from "./coverage-md";
import { SCOPE_DROP_REASONS } from "./scope";
import { FINDING_DISPOSITION_STATES, cardPressFields, type CardPress, type ConfirmedVia, type ManagedReviewManifest, type ReadinessWaiver } from "./types";

export const READINESS_ITEMS = [
  { number: 1, id: "files-covered", title: "every changed file is covered by a wave or a recorded waiver" },
  { number: 2, id: "blast-radius", title: "no file the blast radius cut is left unreviewed" },
  { number: 3, id: "reviewers", title: "every planned reviewer was dispatched and its result ingested" },
  { number: 4, id: "verifier", title: "the verifier checked every finding it should, or the report says how many it did not" },
  { number: 5, id: "ledger", title: "the ledger is READY: every obligation has a closure" },
  { number: 6, id: "coverage-md", title: "coverage.md states the ingest status of each reviewer truthfully" },
  { number: 7, id: "head", title: "the report's head matches the PR head" },
  { number: 8, id: "report-names", title: "pending mutation candidates and parity warnings are named in the report" },
  { number: 9, id: "pr-files", title: "the scope and recorded pre-filter omissions account for the PR's file list" },
  { number: 10, id: "memory-outside-stage", title: "the orchestrator read memory only in its own memory stage" },
  { number: 11, id: "premise-decisions", title: "every held finding has an operator decision" },
  { number: 12, id: "quotes-located", title: "every open finding's quote is placed in its file, or the finding is answered" },
] as const;

export type ReadinessItemId = (typeof READINESS_ITEMS)[number]["id"];
export type ReadinessStatus = "pass" | "fail" | "waived";

export type ReadinessItem = {
  number: number;
  id: ReadinessItemId;
  title: string;
  status: ReadinessStatus;
  evidence: string;
  /** The exact command (or edit) that repairs a failing item. Absent when the item passes. */
  repair?: string;
  /** The operator's own words, for a waived item. */
  waiver?: { operatorQuote: string; time: string; confirmedVia?: ReadinessWaiver["confirmedVia"] };
};

export type ReadinessReport = {
  schemaVersion: 1;
  review: string;
  verdict: "READY" | "NOT READY";
  items: ReadinessItem[];
  /** What Auto mode accepted unchecked or dismissed, one line each (`./auto-decisions.ts`). Absent when there is none. */
  autoDecisions?: string[];
  /** Non-blocking notes, e.g. "N tests listed to run; none recorded as run". Absent when there is none. */
  warnings?: string[];
};

export type ReadinessOptions = {
  /** Reads the PR's state and head; absent means the head check is not made. */
  prLookup?: PrLookup | undefined;
  /** Reads the PR's own file list; absent means item 9 checks the recorded scope against the blast-radius record only. */
  prFiles?: ((ref: string) => Promise<string[] | null>) | undefined;
  /** True when the caller has already run the head gate against the head it will record (`review complete --head`). */
  headChecked?: boolean | undefined;
};

/** A recount whose changed-file count exceeds this multiple of the PR's own list was made against the wrong base. */
export const RECOUNT_RATIO = 3;

/** The refusal text for a recount that would replace the package's scope with a base that changes the count past {@link RECOUNT_RATIO}x. */
export function recountRefusal(recountedCount: number, recordedScope: readonly string[], packageArg: string): string | undefined {
  if (recordedScope.length === 0 || recountedCount <= RECOUNT_RATIO * recordedScope.length) return undefined;
  return (
    `recount refused: this base gives ${recountedCount} changed file(s) but the package's recorded scope holds ${recordedScope.length} (more than ${RECOUNT_RATIO}x), which a recount against the wrong base produces. The recorded scope is kept and nothing was written. ` +
    `Recount from the PR's own file list: keryx review blast-radius --package ${packageArg} --changed <the PR's files, comma-separated>`
  );
}
const MIN_WAIVER_QUOTE_CHARS = 8;
const FIRST = 5;

const readJson = <T>(file: string): Promise<T | undefined> => readJsonFileOr<T | undefined>(file, undefined);
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const some = (names: readonly string[]): string => names.slice(0, FIRST).join(", ") + (names.length > FIRST ? `, … (+${names.length - FIRST})` : "");

function packageArg(packageDir: string): string {
  return shellWord(path.relative(process.cwd(), packageDir) || ".");
}

export function readinessItemId(selector: string): ReadinessItemId | undefined {
  const wanted = selector.trim().toLowerCase();
  const byNumber = /^\d+$/.test(wanted) ? READINESS_ITEMS.find((item) => item.number === Number(wanted)) : undefined;
  return (byNumber ?? READINESS_ITEMS.find((item) => item.id === wanted))?.id;
}

type Verdict = { pass: true; evidence: string } | { pass: false; evidence: string; repair: string };
const ok = (evidence: string): Verdict => ({ pass: true, evidence });
const bad = (evidence: string, repair: string): Verdict => ({ pass: false, evidence, repair });

type Context = {
  dir: string;
  arg: string;
  manifest: ManagedReviewManifest;
  report: string;
  research: Record<string, unknown> | undefined;
  findings: Array<Record<string, unknown>>;
  /**
   * The records the premise check reads, exactly as the verdict reads them (findings.json once ingested, raw results with
   * premises.json before), and the operator's answers to held findings (`premise-question` decisions).
   */
  premise: { records: Array<Record<string, unknown>>; decisions: PremiseQuestionDecision[]; ingested: boolean };
  /** True when the package carries the dispatch record (a package cut before it existed is not held to it). */
  dispatched: boolean;
  /** coverage.md as written, or undefined when it is missing. */
  coverageMd: string | undefined;
  /**
   * Whether item 6's omitted-reviewer check (flow 460 F) applies: coverage.md carries COVERAGE_MD_MARK (ingested by a
   * keryx that writes it from the dispatch record), or the package is still open, so its repair (a re-ingest) is
   * available. It reads the package's own files only.
   */
  coverageMdGated: boolean;
  /**
   * Whether item 3 re-runs the coverage gate `review complete` runs (flow 460): only while the package is open. A closed
   * package passed that gate at its close; its recorded decision (the dispatch's depth, the reviewer set) is final, and
   * the gate's inputs are live — the project's current roster and config, and a git diff whose base, once a pull request
   * is merged, is its own head — so publish, the publish guard and the panel must not re-derive it and call the close
   * NOT READY.
   */
  liveCoverageGate: boolean;
};

async function filesChecks(ctx: Context): Promise<{ files: Verdict; radius: Verdict }> {
  const coverage = await computeCoverage(ctx.dir, ctx.research === undefined ? {} : { research: ctx.research });
  if (!coverage.tracked) {
    const note = ok("coverage is not tracked: no slice manifest, no dropped blast-radius files");
    return { files: note, radius: note };
  }
  const blast = await readJson<{ dropped?: Array<{ file?: unknown; reason?: unknown }> }>(path.join(ctx.dir, "blast-radius.json"));
  const cut = new Set((blast?.dropped ?? []).filter((entry) => text(entry.file) && isCapDrop(entry.reason)).map((entry) => entry.file as string));
  const uncovered = coverage.files.filter((entry) => entry.status === "uncovered");
  const uncoveredCut = uncovered.filter((entry) => cut.has(entry.file)).map((entry) => entry.file);
  const uncoveredRest = uncovered.filter((entry) => !cut.has(entry.file)).map((entry) => entry.file);
  const counts = `${coverage.counts.covered} of ${coverage.counts.inScope} in-scope files covered, ${coverage.counts.omitted} omitted`;
  const waived = coverage.waived ? " (the uncovered files are waived by the recorded coverage waiver)" : "";
  const sliceRepair = `keryx review ledger build <input-dir> --package ${ctx.arg}`;
  const files: Verdict = uncoveredRest.length === 0 || coverage.waived
    ? ok(`${counts}${waived}`)
    : bad(`${uncoveredRest.length} file(s) uncovered: ${some(uncoveredRest)}; ${counts}`, sliceRepair);
  const waveRepair = hasChunkPlan(ctx.dir) ? `keryx review chunks next --package ${ctx.arg}` : `keryx review chunks plan --package ${ctx.arg}`;
  const reasoned = (blast?.dropped ?? []).filter((entry) => text(entry.file) && isReasonedDrop(entry.reason)).length;
  const omittedNote = reasoned === 0 ? "" : `; ${reasoned} graph-related file(s) omitted with a reason (not consumers of the changed contract)`;
  const radius: Verdict = uncoveredCut.length === 0 || coverage.waived
    ? ok(`${cut.size === 0 ? "the blast radius cut nothing" : `${cut.size} file(s) cut by the cap, all covered by a chunk pass${waived}`}${omittedNote}`)
    : bad(`${uncoveredCut.length} of ${cut.size} file(s) cut by the cap were never reviewed: ${some(uncoveredCut)}`, waveRepair);
  return { files, radius };
}

/** Complete runs whose recorded result file is gone from raw/ (only checked when the package has a raw/ directory). */
async function runsMissingResultFile(dir: string, runs: readonly DispatchRun[]): Promise<string[]> {
  if (!(await pathExists(path.join(dir, "raw")))) return [];
  const lost: string[] = [];
  const routed = runs.some(run => run.routedOut === true);
  const manifest = routed ? await readJson<SliceManifest>(path.join(dir, "slices/manifest.json")) ??
    await readJson<SliceManifest>(path.join(dir, "slice-manifest.json")) : undefined;
  for (const run of runs) {
    if (run.routedOut === true) {
      try {
        // Routing has no raw result. Check the package's manifest rather than treating its evidence path as a reply.
        if (manifest && roleDispatchWaves(manifest, run.reviewer).length === 0) continue;
      } catch { /* A broken manifest cannot account for a missing result. */ }
      lost.push(run.reviewer);
      continue;
    }
    const evidence = run.rawEvidence?.split("#")[0];
    if (run.status !== "complete" || evidence === undefined || evidence === "") continue;
    if (!(await pathExists(path.join(dir, evidence)))) lost.push(run.reviewer);
  }
  return lost;
}

/** The coverage gate's verdict for item 3: re-run on an open package, the recorded close on a closed one (Context.liveCoverageGate). */
async function coverageGateOf(ctx: Context, dispatch: Record<string, unknown>): Promise<{ errors: string[]; note: string }> {
  if (!ctx.liveCoverageGate) {
    const depth = typeof dispatch.depth === "string" ? `, depth ${dispatch.depth}` : "";
    return { errors: [], note: `the package is closed: the coverage gate ran at its close and its recorded decision stands (${dispatchRuns(ctx.research).length} run(s)${depth}); not re-derived from the live roster or git` };
  }
  // The coverage gate `review complete` runs, with the same options (flow 460): readiness must not say READY while
  // complete refuses the reviewer set, the round depth or an unwaived mutation pass. Its git diff is remembered briefly (./coverage.ts).
  return { errors: await packageCoverageErrors(ctx.dir, dispatch), note: "the coverage gate accepts the dispatch" };
}

function reviewersFailure(found: { unfinished: string[]; unplanned: string[]; lost: string[]; problems: string[]; coverage: string[] }, arg: string): Verdict {
  const all = [...new Set([...found.unfinished, ...found.unplanned, ...found.lost])];
  const parts = [
    ...(found.unfinished.length > 0 ? [`not run or incomplete: ${some(found.unfinished)}`] : []),
    ...(found.unplanned.length > 0 ? [`planned with no run recorded: ${some(found.unplanned)}`] : []),
    ...(found.lost.length > 0 ? [`result file missing from raw/: ${some(found.lost)}`] : []),
    ...found.problems.slice(0, 2),
    ...found.coverage.map((error) => `coverage gate (as review complete runs it): ${error}`),
  ];
  const repair = all.length === 0 && found.coverage.length > 0
    ? "do what the coverage gate message names (dispatch the missing reviewers, or record the operator's decision), then re-run `keryx review readiness`"
    : `dispatch ${some(all.length > 0 ? all : ["the missing reviewers"])}, save each reply to raw/<reviewer>.txt, then \`keryx review ledger build <input-dir> --package ${arg}\``;
  return bad(parts.join("; "), repair);
}

async function reviewersCheck(ctx: Context): Promise<Verdict> {
  if (!ctx.dispatched) return ok("this package predates the dispatch record, so there is nothing to hold it against");
  const dispatch = record(ctx.research?.dispatch);
  if (dispatch === undefined) return bad("no reviewer dispatch is recorded in research.json", `keryx review ledger build <input-dir> --package ${ctx.arg}`);
  const problems = dispatchErrors(dispatch);
  const runs = dispatchRuns(ctx.research);
  const selected = Array.isArray(dispatch.selected) ? dispatch.selected.filter(text) : [];
  const ran = new Set(runs.map((run) => run.reviewer));
  // An optional role that received no slice is a skip. A fixed light-round obligation still needs a real review, unless nothing in the change is left to read.
  const hasSlices = ((await readManifest(ctx.dir))?.slices.length ?? 1) > 0;
  const unfinished = runs.filter((run) => run.status !== "complete" || run.scopeComplete === false
    || (run.routedOut === true && hasSlices && dispatch.depth === "light" && selected.includes(run.reviewer) && LIGHT_FIXED_REVIEWERS.includes(run.reviewer))).map((run) => run.reviewer);
  const unplanned = selected.filter((name) => !ran.has(name));
  const lost = await runsMissingResultFile(ctx.dir, runs);
  const gate = problems.length === 0 ? await coverageGateOf(ctx, dispatch) : { errors: [], note: "" };
  if (problems.length === 0 && unfinished.length === 0 && unplanned.length === 0 && lost.length === 0 && gate.errors.length === 0) {
    const routed = runs.filter(run => run.routedOut === true).length;
    const skipped = routed ? `; ${routed} reviewer(s) had no assigned slices` : "";
    return ok(`${runs.length - routed} reviewer run(s), all complete with their result on disk${skipped}; ${gate.note}`);
  }
  return reviewersFailure({ unfinished, unplanned, lost, problems, coverage: gate.errors }, ctx.arg);
}

const pathExists = (file: string): Promise<boolean> => stat(file).then(() => true, () => false);

const NOT_VERIFIED = /not\s+verified\s*[:=]?\s*(\d+)/i;

function verifierCheck(ctx: Context): Verdict {
  const heavy = ctx.findings.filter((finding) => ["blocker", "major"].includes(String(finding.severity)));
  const unverified = heavy.filter((finding) => record(finding.verification) === undefined);
  if (unverified.length === 0) return ok(`${heavy.length} blocker/major finding(s), all verified`);
  const stated = NOT_VERIFIED.exec(ctx.report);
  if (stated !== null && Number(stated[1]) >= unverified.length) return ok(`${unverified.length} of ${heavy.length} blocker/major finding(s) unverified, and the report says so`);
  return bad(
    `${unverified.length} of ${heavy.length} blocker/major finding(s) carry no verification and the report does not state the count`,
    `run the verifier (review-verifier) on them, or add the line \`Not verified: ${unverified.length}\` to report.md`,
  );
}

/**
 * Flow 459. A finding the premise judge held (`challenged` / `owner-decision`) is a question for the operator, and a
 * review with an unanswered question is not finished: it is neither fixed nor dismissed. The repair is the answer, not a
 * waiver of the question.
 */
function premiseDecisionsCheck(ctx: Context): Verdict {
  const { records, decisions } = ctx.premise;
  const held = records.filter((finding) => premiseHoldState(finding, decisions) !== "none");
  if (held.length === 0) return ok("no finding is held by the premise judge");
  const awaiting = awaitingOperator(records, decisions);
  if (awaiting.length === 0) {
    // Flow 467: an answer the agent recorded from the host's own question is not a card press; say so and from where.
    const hostQuestions = held.flatMap((finding) => {
      const decision = latestPremiseDecision(finding, decisions);
      return decision?.confirmedVia === "host-question" && decision.hostQuestion !== undefined ? [`${decision.hostQuestion.source}:${decision.hostQuestion.ref}`] : [];
    });
    const viaHost = hostQuestions.length === 0 ? "" : `; ${hostQuestions.length} confirmed via host-question (${hostQuestions.join(", ")}), not by a card`;
    const auto = held.filter((finding) => latestPremiseDecision(finding, decisions)?.confirmedVia === AUTO_MODE_ACTOR).length;
    const decided = auto === 0 ? "every one with an operator decision" : `every one decided, ${auto} of them by Auto mode and not by a person`;
    return ok(`${held.length} held finding(s), ${decided}${viaHost}`);
  }
  const evidence = `${awaiting.length} of ${held.length} held finding(s) have no operator decision: ${some(awaiting)}`;
  // Before an ingest the held records come from raw results and premises.json, and the answer commands read
  // findings.json only (review F-002): the first repair is the ingest.
  if (!ctx.premise.ingested) {
    return bad(`${evidence} (not ingested yet)`, `ingest the round with its premise results first (\`keryx review ingest ... --premises ${ctx.arg}/research-evidence/premises.json\`), then ask the operator to answer each held finding`);
  }
  return bad(
    evidence,
    `ask the operator: in keryx shell call the review_decide_premise tool (a card); elsewhere ask with the host's question tool, or in a terminal run keryx review decide-premise --package ${ctx.arg} --finding <id> --answer uphold|dismiss --reason "<why>" (from a host question add --answered-by <source>:<ref> --answer-text "<their words>" --question-text "<the question>")`,
  );
}

/** Why `premise-decisions` is never waived (shared by `waiveReadiness` and the `review_waive_readiness` card). */
export const PREMISE_DECISIONS_NOT_WAIVABLE =
  "premise-decisions cannot be waived in the operator's own words. A held finding needs its own answer: run `keryx review decide-premise --package <review-dir> --finding <id> --answer uphold|dismiss --reason \"<why>\"`, or in keryx shell call the review_decide_premise tool (the operator answers a card).";

/**
 * Flow 460. `review ingest` keeps a finding whose quote is absent from its file, or in it more than once, with no line
 * and the flag `quote_unlocated`, instead of refusing the round. Such a finding is a claim nobody could place, so it may
 * not pass silently: while it has no disposition this item FAILS and names it. It is waivable in the operator's own
 * words like any other item (unlike `premise-decisions`): the repair is a re-quote and re-ingest, or a disposition with
 * evidence, and an operator may decide an unplaced claim is acceptable for this round.
 */
function quotesLocatedCheck(ctx: Context): Verdict {
  const flagged = ctx.findings.filter((finding) => record(finding.quote_unlocated) !== undefined);
  if (flagged.length === 0) return ok("every quoted finding was placed in its file at the reviewed head");
  const name = (finding: Record<string, unknown>): string => {
    const flag = record(finding.quote_unlocated) ?? {};
    const lines = Array.isArray(flag.candidate_lines) ? ` lines ${flag.candidate_lines.join(", ")}` : "";
    return `${String(finding.global_id ?? finding.id)} (${String(finding.file ?? "no file")}: ${String(flag.reason)}${lines})`;
  };
  // Only a real disposition state answers a finding (types.ts FINDING_DISPOSITION_STATES, "unknown" excepted): findings.json
  // is read raw, so a made-up word ("todo", "pending") is named as invalid rather than taken for an answer.
  const stateOf = (finding: Record<string, unknown>): unknown => record(finding.disposition)?.state;
  const answered = (finding: Record<string, unknown>): boolean => {
    const state = stateOf(finding);
    return typeof state === "string" && state !== "unknown" && (FINDING_DISPOSITION_STATES as readonly string[]).includes(state);
  };
  const open = flagged.filter((finding) => !answered(finding));
  if (open.length === 0) return ok(`${flagged.length} finding(s) with an unplaced quote, every one with a disposition: ${some(flagged.map(name))}`);
  const invalid = open.filter((finding) => typeof stateOf(finding) === "string" && stateOf(finding) !== "" && stateOf(finding) !== "unknown");
  const invalidNote = invalid.length === 0 ? "" : `; disposition state not one of ${FINDING_DISPOSITION_STATES.filter((state) => state !== "unknown").join(", ")}: ${some(invalid.map((finding) => `${String(finding.global_id ?? finding.id)} ("${String(stateOf(finding))}")`))}`;
  return bad(
    `${open.length} open finding(s) quote code that could not be placed in the file at the reviewed head (kept with no line, flagged quote_unlocated): ${some(open.map(name))}${invalidNote}`,
    `re-quote one distinct line from \`git show <head>:<path>\` in the reviewer's result and re-ingest, or record a disposition with evidence; or the operator waives it: in keryx shell call the review_waive_readiness tool with item quotes-located; in a terminal run keryx review complete ${ctx.arg} --waive quotes-located "<operator quote>"`,
  );
}

function ledgerCheck(ctx: Context): Verdict {
  if (!ctx.dispatched) return ok("this package predates the research ledger");
  if (ctx.research === undefined) return bad("research.json is missing or unreadable", `keryx review ledger build <input-dir> --package ${ctx.arg}`);
  const problems = researchErrors(ctx.research, ctx.findings);
  if (problems.length === 0) return ok(`ledger READY: ${Array.isArray(ctx.research.obligations) ? ctx.research.obligations.length : 0} obligation(s) all closed`);
  return bad(`${problems.length} ledger problem(s): ${problems.slice(0, 3).join("; ")}${problems.length > 3 ? "; …" : ""}`, `close each obligation with a disposition, then \`keryx review ledger build <input-dir> --package ${ctx.arg} --dispositions <file>\``);
}

function coverageMdCheck(ctx: Context): Verdict {
  const raw = ctx.coverageMd;
  const runs = dispatchRuns(ctx.research);
  const unfinished = new Set(runs.filter((run) => run.status !== "complete" || run.routedOut === true).map((run) => run.reviewer));
  if (raw === undefined) return bad("coverage.md is missing", `re-run keryx review ingest <input> for this package: it writes coverage.md`);
  const entries = parseCoverageEntries(raw, new Set(runs.filter(run => run.routedOut === true).map(run => run.reviewer)));
  const claimed = entries.filter((entry) => entry.status === "run").map((entry) => entry.reviewer);
  const lying = claimed.filter((name) => unfinished.has(name));
  // Flow 460 F: a reviewer the dispatch record ran must be listed too; coverage.md that names a stand-in omits it. Only
  // while it applies (Context.coverageMdGated): a closed package's older coverage.md predates ingest reading the record.
  const listed = new Set(entries.map((entry) => entry.reviewer));
  const omitted = ctx.coverageMdGated ? runs.filter((run) => !listed.has(run.reviewer)).map((run) => run.reviewer) : [];
  if (omitted.length === 0 && lying.length === 0) return ok(`${claimed.length} reviewer(s) listed as run, none contradicted by the dispatch record`);
  // Both contradictions in one verdict, so one repair cycle sees them all.
  const evidence = [
    ...(omitted.length > 0 ? [`coverage.md omits ${some(omitted)}, which the dispatch record ran`] : []),
    ...(lying.length > 0 ? [`coverage.md lists ${some(lying)} as "run", but the dispatch record says they did not finish`] : []),
  ].join("; ");
  return bad(
    evidence,
    omitted.length > 0
      ? "re-run keryx review ingest <input> for this package without --reviewers or --coverage: only then is coverage.md written from the dispatch record (an explicit list is written as given, and fails this item again)"
      : "re-run keryx review ingest <input> for this package: it rewrites coverage.md from the dispatch record",
  );
}

async function headCheck(ctx: Context, options: ReadinessOptions): Promise<Verdict> {
  if (!isPrBound(ctx.manifest.target)) return ok("not a pull-request package");
  if (options.headChecked === true) return ok("the head gate ran at this close");
  if (options.prLookup === undefined) return ok("the PR head was not read (no tracker available)");
  try {
    const { warnings } = await completeHeadGate({ manifest: ctx.manifest, report: withoutPartialHeader(ctx.report), lookup: options.prLookup });
    return ok(warnings.length === 0 ? "the reviewed head is the PR head" : warnings.join("; "));
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).replace(/^Cannot complete managed review;\s*/, "");
    return bad(message, `edit the first line of report.md to name the reviewed SHA and say the PR moved, or re-run the round on the new head`);
  }
}

async function reportNamesCheck(ctx: Context): Promise<Verdict> {
  const warnings = await packageParityWarnings(ctx.dir, ctx.report).catch(() => []);
  if (warnings.length === 0) return ok("every pending mutation candidate, held severity and follow-up is named in the report");
  return bad(warnings.slice(0, 2).join("; "), "add the lines named above to report.md (keryx review parity prints them)");
}

/** A diff scope lists a fully filtered path only in drops, even if it took several block drops to remove it. */
async function scopePrefilterCoversMissing(dir: string, scope: readonly string[], missing: readonly string[]): Promise<boolean> {
  const artifact = record(await readJson<unknown>(path.join(dir, "scope.json")));
  const counts = record(artifact?.counts);
  if (artifact?.schemaVersion !== 1 || artifact.mode !== "diff" || !Array.isArray(artifact.files) ||
      !Array.isArray(artifact.regions) || !Array.isArray(artifact.drops) || counts?.filesRetained !== scope.length ||
      counts.filesDropped !== missing.length || counts.filesSeen !== scope.length + missing.length) return false;

  const retained = new Set(scope);
  const matchesRetained = (paths: Set<unknown>): boolean =>
    paths.size === retained.size && [...paths].every((file) => text(file) && retained.has(file));
  if (!matchesRetained(new Set(artifact.files)) ||
      !matchesRetained(new Set(artifact.regions.map((region: unknown) => record(region)?.path)))) return false;

  const filtered = new Set<string>();
  let blocksDropped = 0;
  let changedLinesDropped = 0;
  for (const row of artifact.drops) {
    const drop = record(row);
    if (!text(drop?.path) || !SCOPE_DROP_REASONS.some((reason) => reason === drop.reason) || !text(drop.detail)) return false;
    const block = drop.reason === "comment-only" || drop.reason === "whitespace-only";
    if (drop.granularity !== (block ? "block" : "file") || (!block && retained.has(drop.path))) return false;
    if (typeof drop.changedLines !== "number" || !Number.isSafeInteger(drop.changedLines) || drop.changedLines < Number(block)) return false;
    blocksDropped += Number(block);
    changedLinesDropped += drop.changedLines;
    if (!retained.has(drop.path)) filtered.add(drop.path);
  }
  return counts.blocksDropped === blocksDropped && counts.changedLinesDropped === changedLinesDropped &&
    filtered.size === missing.length && missing.every((file) => filtered.has(file));
}

async function prFilesCheck(ctx: Context, options: ReadinessOptions): Promise<Verdict> {
  if (!isPrBound(ctx.manifest.target)) return ok("not a pull-request package");
  const recordedScope = await packageScopeFiles(ctx.dir);
  const scope = recordedScope ?? [];
  const blast = await readJson<{ changedFiles?: unknown }>(path.join(ctx.dir, "blast-radius.json"));
  const recounted = Array.isArray(blast?.changedFiles) ? blast.changedFiles : undefined;
  let list: string[] | null;
  try { list = await options.prFiles?.(ctx.manifest.target.ref) ?? null; } catch { list = null; }
  const have = new Set(scope);
  const prFiles = new Set(list ?? []);
  const missing = [...prFiles].filter((file) => !have.has(file));
  const extra = scope.filter((file) => !prFiles.has(file));
  const filtered = recordedScope !== undefined && missing.length > 0 && extra.length === 0 &&
    await scopePrefilterCoversMissing(ctx.dir, recordedScope, missing);

  const proven = list === null || missing.length + extra.length === 0 || filtered ? undefined : await recordedDelta(ctx.dir);
  const delta = proven !== undefined && "delta" in proven ? proven.delta : undefined;
  const account = delta === undefined ? undefined : await deltaAccount(ctx.dir, delta, have, prFiles);
  const leftOut = account?.leftOut ?? missing;
  // The delta may change a file the pull request no longer does: a reverted one, or one merged in from the base branch.
  const foreign = delta === undefined ? extra : extra.filter((file) => !delta.changed.has(file));

  const recountMatchesPr = filtered && recounted?.length === prFiles.size &&
    new Set(recounted).size === prFiles.size && recounted.every((file: unknown) => text(file) && prFiles.has(file));
  const readFiles = (await packageReadFiles(ctx.dir)).length;
  if (recounted !== undefined && scope.length > 0 && recounted.length > RECOUNT_RATIO * readFiles && !recountMatchesPr) {
    return bad(
      `blast-radius.json was computed for ${recounted.length} changed file(s) but the package scope holds ${readFiles}: more than ${RECOUNT_RATIO}x, which a recount against the wrong base produces`,
      `restore the recorded scope and recount from the PR's own file list: keryx review blast-radius --package ${ctx.arg} --changed <the PR's files, comma-separated>`,
    );
  }
  if (options.prFiles === undefined) return ok(`${scope.length} changed file(s) in scope; the PR's own file list was not read`);
  if (list === null) return ok(`${scope.length} changed file(s) in scope; the PR's own file list could not be read`);
  if (missing.length === 0 && extra.length === 0) return ok(`${scope.length} changed file(s), equal to the PR's file list`);
  if (filtered) return ok(`${scope.length} changed file(s) in scope and ${missing.length} intentionally filtered (${some(missing)}), equal to the PR's file list`);
  if (delta !== undefined && account !== undefined && leftOut.length === 0 && foreign.length === 0) {
    const caughtUp = account.caughtUp.length === 0 ? "" : `; ${account.caughtUp.length} unchanged file(s) read in this pass too, by reviewers that had not read them (${some(account.caughtUp)})`;
    const intended = account.filtered.length === 0 ? "" : `; ${account.filtered.length} intentionally filtered (${some(account.filtered)})`;
    return ok(`${scope.length} changed file(s) in the delta ${delta.base.slice(0, 12)}..${delta.head.slice(0, 12)}${caughtUp}${intended}; every other file of the PR's ${prFiles.size} was covered by the earlier pass ${delta.previous}`);
  }
  if (proven !== undefined && "refused" in proven && missing.length > 0) {
    return bad(
      `the package scope holds ${scope.length} file(s), the PR lists ${list.length}; not in scope: ${some(missing)}; ${proven.refused}`,
      `complete the earlier pass, or open a new pass that reads the whole change: keryx review plan --pass --target ${ctx.manifest.target.ref}`,
    );
  }
  return bad(`the package scope holds ${scope.length} file(s), the PR lists ${list.length}${leftOut.length > 0 ? `; not in scope${delta === undefined ? "" : " and not covered by an earlier pass"}: ${some(leftOut)}` : ""}${foreign.length > 0 ? `; not in the PR: ${some(foreign)}` : ""}`, `re-cut the scope from the PR's file list: keryx review start --pr ${ctx.manifest.target.ref}`);
}

const sameQuery = (a: string, b: string): boolean => a.trim().replace(/\s+/g, " ") === b.trim().replace(/\s+/g, " ");

/**
 * Flow 452. The orchestrator may read project memory once, in its memory stage (`keryx memory search "<query>" --status accepted`);
 * any other memory call in its own tool log is a read from outside that stage. The stage query is the one the manifest records,
 * else the first accepted search in the log. A reviewer's lookups are in the reviewers' own logs and are not read here.
 */
async function memoryStageCheck(ctx: Context): Promise<Verdict> {
  const log = await readToolLog(ctx.dir, ORCHESTRATOR_LOG);
  // Flow 457: outside keryx shell no layer can tell the orchestrator's calls from a reviewer's unless the host passes
  // the caller token; the item then says so instead of passing on a log it could not read.
  const host = readRunProfile(ctx.dir)?.host;
  const blind = host !== undefined && host !== "keryx-shell";
  const notObservable = (why: string): Verdict => ok(`not observable on this host (${host}): ${why}`);
  if (log === undefined) {
    return blind
      ? notObservable(`no orchestrator tool log (tool-calls/${ORCHESTRATOR_LOG}.jsonl) to read`)
      : ok(`no orchestrator tool log (tool-calls/${ORCHESTRATOR_LOG}.jsonl): this check could not see the orchestrator's own memory reads`);
  }
  const clean = ctx.manifest.cleanContext;
  const started = clean === undefined ? Number.NaN : Date.parse(clean.startedAt);
  let stage = clean?.memoryQuery;
  const outside: string[] = [];
  const unattributed: string[] = [];
  let inStage = 0;
  for (const call of memoryCalls(log)) {
    // A reviewer's lookups are its own; a call keryx could not attribute only warns (flow 454, D1).
    if (call.caller === CALLER_UNATTRIBUTED) { unattributed.push(call.summary); continue; }
    if (call.caller !== undefined && call.caller !== CALLER_ORCHESTRATOR) continue;
    const time = call.time === undefined ? Number.NaN : Date.parse(call.time);
    const stageCall = call.search && call.accepted && call.query !== undefined && (stage === undefined || sameQuery(call.query, stage));
    if (!stageCall) outside.push(call.summary);
    else if (time < started) outside.push(`${call.summary} (before the round started)`);
    else {
      stage ??= call.query;
      inStage += 1;
    }
  }
  const warning = unattributed.length === 0 ? "" : `; warning: ${unattributed.length} unattributed memory call(s) (CLI or MCP from a host that names no caller, not counted against the orchestrator): ${some(unattributed)}`;
  if (outside.length === 0 && inStage === 0 && blind) {
    return notObservable(
      `no memory call in the log is attributable to the orchestrator; export ${ENV_REVIEW_CALLER_TOKEN} from the token \`keryx review start\` printed so the host's own keryx calls are attributed${warning}`,
    );
  }
  if (outside.length === 0) {
    const recorded = log.split("\n").some((line) => line.includes('"log-start"') || line.includes('"source"'));
    const none = recorded ? "no memory call recorded by the orchestrator (log written by keryx)" : "the orchestrator made no memory call";
    return ok(`${inStage === 0 ? none : `${inStage} memory call(s) by the orchestrator, all the stage query${stage === undefined ? "" : ` "${stage}"`}`}${warning}`);
  }
  return bad(
    `${outside.length} memory call(s) by the orchestrator outside its memory stage: ${some(outside)}${warning}`,
    `run the review from a session whose only memory read is the stage query (keryx memory search "<query>" --status accepted, once), or record the operator's decision: in keryx shell call the review_waive_readiness tool with item memory-outside-stage (the operator answers a card); in a terminal run keryx review complete ${ctx.arg} --waive memory-outside-stage "<operator quote>"`,
  );
}

/** The checklist, computed from what the package holds. Writes nothing. */
export async function computeReadiness(packageDir: string, options: ReadinessOptions = {}): Promise<ReadinessReport> {
  const manifest = await readJson<ManagedReviewManifest>(path.join(packageDir, "manifest.json"));
  if (manifest === undefined) throw new Error(`Managed review package has no readable manifest.json: ${packageDir}`);
  const research = record(await readJson<unknown>(path.join(packageDir, "research.json")));
  const findingsRaw = await readJson<unknown>(path.join(packageDir, "findings.json"));
  const coverageMd = await readFile(path.join(packageDir, "coverage.md"), "utf8").catch(() => undefined);
  const ctx: Context = {
    dir: packageDir,
    arg: packageArg(packageDir),
    manifest,
    report: (await readFile(path.join(packageDir, "report.md"), "utf8").catch(() => "")) as string,
    research,
    findings: Array.isArray(findingsRaw) ? findingsRaw.map(record).filter((entry): entry is Record<string, unknown> => entry !== undefined) : [],
    premise: await premiseRecords(packageDir),
    dispatched: manifest.artifacts.reviewerDispatch !== undefined || manifest.artifacts.research !== undefined,
    coverageMd,
    coverageMdGated: coverageMd?.includes(COVERAGE_MD_MARK) === true || manifest.status !== "closed",
    liveCoverageGate: manifest.status !== "closed",
  };
  const { files, radius } = await filesChecks(ctx);
  const verdicts: Record<ReadinessItemId, Verdict> = {
    "files-covered": files,
    "blast-radius": radius,
    reviewers: await reviewersCheck(ctx),
    verifier: verifierCheck(ctx),
    ledger: ledgerCheck(ctx),
    "coverage-md": coverageMdCheck(ctx),
    head: await headCheck(ctx, options),
    "report-names": await reportNamesCheck(ctx),
    "pr-files": await prFilesCheck(ctx, options),
    "memory-outside-stage": await memoryStageCheck(ctx),
    "premise-decisions": premiseDecisionsCheck(ctx),
    "quotes-located": quotesLocatedCheck(ctx),
  };
  const waivers = new Map((manifest.readiness_waivers ?? []).map((waiver) => [waiver.item, waiver]));
  const items: ReadinessItem[] = READINESS_ITEMS.map((spec) => {
    const verdict = verdicts[spec.id];
    const waiver = waivers.get(spec.id);
    if (verdict.pass) return { ...spec, status: "pass", evidence: verdict.evidence };
    if (waiver !== undefined) return { ...spec, status: "waived", evidence: verdict.evidence, repair: verdict.repair, waiver: { operatorQuote: waiver.operator_quote, time: waiver.time, ...(waiver.confirmedVia === undefined ? {} : { confirmedVia: waiver.confirmedVia }) } };
    return { ...spec, status: "fail", evidence: verdict.evidence, repair: verdict.repair };
  });
  const testsNotRun = testsNotRunWarning(packageDir);
  const autoDecisions = await autoModeDecisions(packageDir, manifest.readiness_waivers);
  return { schemaVersion: 1, review: manifest.reviewId, verdict: items.every((item) => item.status !== "fail") ? "READY" : "NOT READY", items, ...(autoDecisions.length === 0 ? {} : { autoDecisions }), ...(testsNotRun === undefined ? {} : { warnings: [testsNotRun] }) };
}

export const failingItems = (report: ReadinessReport): ReadinessItem[] => report.items.filter((item) => item.status === "fail");

/** READY reached with Auto mode's own waivers says so in the same line. */
const autoSuffix = (report: ReadinessReport): string => report.autoDecisions === undefined ? "" : ` with ${report.autoDecisions.length} Auto mode decision(s)`;

/** The checklist as the CLI, `review status` and the panel print it. */
export function renderReadiness(report: ReadinessReport): string[] {
  const lines = [`readiness: ${report.verdict}${autoSuffix(report)} (${report.review})`, ...(report.autoDecisions ?? []).map((line) => `  accepted by Auto mode, no person confirmed it: ${line}`)];
  for (const item of report.items) {
    const mark = item.status === "pass" ? "pass  " : item.status === "waived" ? "waived" : "FAIL  ";
    lines.push(`  ${item.number}. [${mark}] ${item.id}: ${item.title}`);
    lines.push(`       ${item.evidence}`);
    if (item.id === "memory-outside-stage") lines.push(`       ${memoryLogNote(report)}`);
    if (item.status === "waived" && item.waiver !== undefined) lines.push(`       waived by ${decisionMaker(item.waiver.confirmedVia)}: ${item.waiver.operatorQuote}`);
    if (item.status === "fail" && item.repair !== undefined) lines.push(`       repair: ${item.repair}`);
  }
  for (const warning of report.warnings ?? []) lines.push(`  warning (not blocking): ${warning}`);
  return lines;
}

/** One line with the verdict and the failing item ids, for a status screen. */
export function readinessLine(report: ReadinessReport): string {
  const failing = failingItems(report);
  return failing.length === 0 ? `readiness: ${report.verdict}${autoSuffix(report)}` : `readiness: ${report.verdict}${autoSuffix(report)} — ${failing.length} failing: ${failing.map((item) => item.id).join(", ")}`;
}

/** The verdict and each failing item with what is missing; one projection for the depth tab, the readline text and `review status`. */
export function readinessDepthLines(report: ReadinessReport | undefined): string[] {
  if (report === undefined) return ["readiness: not read"];
  const memory = report.items.find((item) => item.id === "memory-outside-stage");
  const note = memoryLogNote(report);
  // A passing item is not listed above, yet whether its log was recorded or absent is what tells a pass from a blind pass (flow 454).
  const logLine = memory === undefined || memory.status === "fail" || note === "" ? [] : [`  memory-outside-stage: ${note}`];
  return [readinessLine(report), ...failingItems(report).map((item) => `  ${item.id}: ${item.evidence}`), ...logLine];
}

/**
 * The orchestrator log as the compact surfaces say it: `orchestrator log: recorded` or `orchestrator log: none`, and the count of
 * calls keryx could not attribute (flow 454). The same words the item's own detail line uses, taken from it so they cannot drift.
 */
export function memoryLogNote(report: ReadinessReport): string {
  const item = report.items.find((entry) => entry.id === "memory-outside-stage");
  if (item === undefined) return "";
  const state = item.evidence.startsWith("no orchestrator tool log") ? "none" : "recorded";
  const unattributed = /(\d+) unattributed memory call/.exec(item.evidence)?.[1];
  return `orchestrator log: ${state}${unattributed === undefined ? "" : `, ${unattributed} unattributed`}`;
}

/** What `complete` and `publish` refuse with. */
export function readinessRefusal(report: ReadinessReport, action: string): string {
  const failing = failingItems(report);
  return [
    `Cannot ${action}; the readiness checklist has ${failing.length} failing item(s):`,
    ...failing.flatMap((item) => [`  ${item.number}. ${item.id}: ${item.evidence}`, `     repair: ${item.repair}`]),
    action === "publish"
      ? "Repair them, or publish a partial review (the page says what is missing): `keryx review publish <review> --partial`."
      : "Repair them, or waive an item in the operator's own words: `keryx review complete <review> --waive <item> \"<operator quote>\"`.",
  ].join("\n");
}

const PARTIAL_LINE = /^Partial review:/;

/** The report without its waiver header, for checks that read the report's own first line. */
export const withoutPartialHeader = (report: string): string => report.split(/\r?\n/).filter((line) => !PARTIAL_LINE.test(line)).join("\n");

/** The first lines of report.md: one line per waived item, replacing any earlier set. */
export function partialHeader(waivers: readonly ReadinessWaiver[]): string[] {
  return waivers.map((waiver) => `Partial review: ${waiver.item} waived by ${decisionMaker(waiver.confirmedVia)}: ${waiver.operator_quote}`);
}

async function writePartialHeader(packageDir: string, waivers: readonly ReadinessWaiver[], write: CompletionWriter = writeFileAtomic): Promise<void> {
  const file = path.join(packageDir, "report.md");
  const lines = (await readFile(file, "utf8").catch(() => "")).split(/\r?\n/);
  while (lines.length > 0 && (PARTIAL_LINE.test(lines[0]!) || (lines[0]!.trim() === "" && PARTIAL_LINE.test(lines[1] ?? "")))) lines.shift();
  while (lines.length > 0 && lines[0]!.trim() === "") lines.shift();
  await write(file, `${[...partialHeader(waivers), "", ...lines].join("\n").replace(/\n+$/, "")}\n`);
}

/**
 * Waives the named failing items in the operator's own words: written into the manifest and into the first lines of
 * report.md. A quote that is a flag name, a one-word "ok" or too short is refused, as the coverage waiver does.
 * `premise-decisions` (item 11) is the one item that cannot be waived: a held finding needs its own answer
 * (`keryx review decide-premise` / the `review_decide_premise` card), which says uphold or dismiss for that finding; a
 * blanket quote would let every held finding through unanswered.
 */
export async function waiveReadiness(packageDir: string, selectors: readonly string[], operatorQuote: string, options: ReadinessOptions & { writeCompletion?: CompletionWriter; now?: Date; confirmedVia?: ConfirmedVia; hostQuestion?: HostQuestion } & CardPress = {}): Promise<ReadinessWaiver[]> {
  return withCompletionLock(packageDir, () => waiveReadinessLocked(packageDir, selectors, operatorQuote, options));
}

async function waiveReadinessLocked(packageDir: string, selectors: readonly string[], operatorQuote: string, options: ReadinessOptions & { writeCompletion?: CompletionWriter; now?: Date; confirmedVia?: ConfirmedVia; hostQuestion?: HostQuestion } & CardPress = {}): Promise<ReadinessWaiver[]> {
  const quote = operatorQuote.replace(/-{0,2}waive/gi, "").trim();
  if (quote.length < MIN_WAIVER_QUOTE_CHARS || !/[\p{L}\p{N}]/u.test(quote)) {
    throw new Error(`--waive needs the operator's own words as its value: at least ${MIN_WAIVER_QUOTE_CHARS} characters, with letters or digits in them.`);
  }
  const ids = selectors.map((selector) => {
    const id = readinessItemId(selector);
    if (id === undefined) throw new Error(`--waive: "${selector}" is not a readiness item. Items: ${READINESS_ITEMS.map((item) => `${item.number} ${item.id}`).join(", ")}.`);
    return id;
  });
  if (ids.includes("premise-decisions")) {
    throw new Error(`--waive: ${PREMISE_DECISIONS_NOT_WAIVABLE}`);
  }
  const report = await computeReadiness(packageDir, options);
  const notFailing = ids.filter((id) => report.items.find((item) => item.id === id)?.status === "pass");
  if (notFailing.length > 0) throw new Error(`--waive: ${notFailing.join(", ")} already pass${notFailing.length === 1 ? "es" : ""}; there is nothing to waive.`);
  const manifestPath = path.join(packageDir, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as ManagedReviewManifest;
  const time = (options.now ?? new Date()).toISOString();
  const kept = (manifest.readiness_waivers ?? []).filter((waiver) => !(ids as string[]).includes(waiver.item));
  const added: ReadinessWaiver[] = ids.map((item) => ({ item, operator_quote: quote, time, ...(options.confirmedVia === undefined ? {} : { confirmedVia: options.confirmedVia }), ...cardPressFields(options), ...hostQuestionFields(options) }));
  const all = [...kept, ...added].sort((a, b) => READINESS_ITEMS.findIndex((i) => (i.id as string) === a.item) - READINESS_ITEMS.findIndex((i) => (i.id as string) === b.item));
  const write = options.writeCompletion ?? writeFileAtomic;
  await write(manifestPath, `${JSON.stringify({ ...manifest, readiness_waivers: all }, null, 2)}\n`);
  await writePartialHeader(packageDir, all, write);
  return added;
}
