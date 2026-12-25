import { readFile } from "node:fs/promises";
import { optionValue } from "../lib/args";
import { resolveProjectRoot } from "../lib/contained-path";
import { placeReviewPath } from "../lib/review-path-flags";
import { printLines, printText } from "../lib/terminal-print";
import { CHUNK_STATE_FILE, ensureChunkPlan, mergeChunkPass, nextChunk, readChunkPlan, recordChunk } from "../review/chunks";
import {
  type ChunkEstimate,
  DEFAULT_MAX_PASSES,
  answerChunkEstimate,
  chunkModeOf,
  chunkRunBlocker,
  estimateChunkRun,
  readChunkEstimate,
  recordChunkEstimate,
  renderChunkEstimate,
} from "../review/chunks-estimate";
import { describePassFinding, passFindingsNotInRound, readRoundSites } from "../review/chunk-findings";
import { coverageLine, writeCoverage } from "../review/coverage-complete";
import { DEFAULT_BLAST_RADIUS_MAX_FILES } from "../review/blast-radius";
import { resolvePackageDir, wantsHelp } from "./review-layers";

export type ChunksDeps = {
  rejectUnknownFlags: (args: readonly string[], allowed: readonly string[], usage: string) => void;
};

export const CHUNKS_FLAGS = ["--package", "--result", "--chunk", "--status", "--mode", "--answer", "--quote", "--json", "--help", "-h"] as const;
export const COVERAGE_FLAGS = ["--package", "--json", "--help", "-h"] as const;

export function printChunksHelp(): void {
  printText(`keryx review chunks — usage:

  keryx review chunks plan     --package <dir> [--json]
  keryx review chunks estimate --package <dir> [--mode automatic|interactive] [--answer yes|no --quote "<operator quote>"] [--json]
  keryx review chunks next     --package <dir> [--json]
  keryx review chunks record   --package <dir> --chunk <id> (--status <DONE|BLOCKED|...> | --result <file|->) [--json]
  keryx review chunks merge    --package <dir> [--json]

The blast radius keeps at most ${DEFAULT_BLAST_RADIUS_MAX_FILES} files per pass; the rest are listed as \`dropped\`. \`plan\` writes
<dir>/chunks.json, a deterministic split of every dropped file into chunks of at most ${DEFAULT_BLAST_RADIUS_MAX_FILES} files and the
slice byte cap, each file in exactly one chunk. No dropped files means no plan.

Chunks run one at a time through review-regression on the middle tier. \`next\` prints the chunk to
dispatch; \`record\` takes what the pass returned (a status, or a JSON result {"status", "findings"}) and
applies the retry plan: a failed chunk is handed back in smaller pieces while the plan allows it, and
stays pending afterwards. \`merge\` writes <dir>/chunk-pass.json: the state of each chunk (done, failed or
pending) and the findings of the finished ones, two on the same file and line counted once. When the pass found
something, \`merge\` prints each finding (id, severity, file:line, chunk) and how many of them \`findings.json\` does not hold;
\`--json\` adds \`notInRound\`. \`keryx review ingest\` brings them in; \`keryx review complete\` warns about the ones still out.

\`estimate\` says what a run will cost before it starts: chunks, files, tokens, cost at the middle tier
and duration. The ceiling is ${DEFAULT_MAX_PASSES} passes of ${DEFAULT_BLAST_RADIUS_MAX_FILES} files (${DEFAULT_MAX_PASSES * DEFAULT_BLAST_RADIUS_MAX_FILES} files);
set reviewChunks.maxPasses in routing.config.json to move it. For automatic runs the project can
preapprove a larger range with reviewChunks.autoApprovePasses (up to 400). Above the applicable ceiling,
the run waits for the operator. The estimate, applied policy and any human
answer are recorded in <dir>/chunk-estimate.json.

A reviewer's tool calls go to <input-dir>/tool-calls/<reviewer>.jsonl, one JSON line per call; the
review counts the graph, wiki, memory and ctx calls from it.`);
}

export function printCoverageHelp(): void {
  console.log(`keryx review coverage — usage:

  keryx review coverage --package <dir> [--json]

Writes <dir>/coverage.json and prints four counts over every file in scope (the changed files and the
blast radius together): in scope, covered by a finished slice or chunk, covered by a named omission
(with the reasons), and uncovered. \`keryx review complete\` refuses while any file is uncovered; the
refusal names the first files and the command that runs the missing chunks. The only way past is
\`--waive-coverage "<operator quote>"\`, which records the quote, the time and the files not reviewed.`);
}

async function readResult(args: readonly string[], cwd: string = process.cwd()): Promise<{ status: string; findings?: unknown } | undefined> {
  const raw = optionValue([...args], "--result");
  if (raw === undefined) return undefined;
  const placed = placeReviewPath("chunks", "--result", raw, { projectRoot: resolveProjectRoot(cwd), cwd });
  if (!placed.ok) throw new Error(placed.message);
  const text = placed.path === "-" ? await Bun.stdin.text() : await readFile(placed.path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`--result is not JSON: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (parsed === null || typeof parsed !== "object" || typeof (parsed as { status?: unknown }).status !== "string") {
    throw new Error('--result must be a JSON object with a "status" string, e.g. {"status":"DONE","findings":[]}.');
  }
  return parsed as { status: string; findings?: unknown };
}

const out = (json: boolean, value: unknown, lines: string[]): void => {
  if (json) console.log(JSON.stringify(value, null, 2));
  else printLines(lines);
};

/** Records the estimate when none is on file, so a run that needs no question still leaves its estimate in the package. */
async function ensureEstimateRecorded(packageDir: string, estimate: ChunkEstimate | null): Promise<void> {
  if (estimate === null) return;
  const previous = await readChunkEstimate(packageDir);
  if (previous?.estimate.planKey === estimate.planKey) return;
  await recordChunkEstimate(packageDir, estimate, chunkModeOf(packageDir));
}

export type ChunksSeams = { isTerminal?: () => boolean };

export async function runChunks(args: string[], deps: ChunksDeps, seams?: ChunksSeams): Promise<void> {
  const [sub, ...rest] = args;
  if (sub === undefined || wantsHelp(args)) {
    printChunksHelp();
    return;
  }
  deps.rejectUnknownFlags(rest, CHUNKS_FLAGS, `chunks ${sub}`);
  // The command-risk floor is a text match; this is the check behind it. The answer lifts the pass ceiling on the operator's word.
  const isTerminal = seams?.isTerminal ?? (() => process.stdin.isTTY === true && process.stdout.isTTY === true);
  if (sub === "estimate" && optionValue(rest, "--answer") !== undefined && !isTerminal()) {
    throw new Error("--answer needs a terminal: the answer is the operator's own statement and is refused when stdin or stdout is not a TTY. Inside keryx shell, call the review_chunks_answer tool: the operator answers it as a card. Outside keryx shell, run this command in a terminal.");
  }
  // Flow 457 (T7, audit row 7; security review M2): automatic mode is a person's at a terminal to choose; an agent's
  // shell that names it would turn "wait for the operator's yes" into "ask once" on its own say. The autonomous
  // runner's environment variable is no exemption (any process can set it); an autonomous run omits --mode.
  if (sub === "estimate" && optionValue(rest, "--mode") === "automatic" && !isTerminal()) {
    throw new Error("--mode automatic needs a terminal: it changes how an over-ceiling chunk run is decided, and is refused when stdin or stdout is not a TTY (an unattended or autonomous run included: run `keryx review chunks estimate` without --mode and, when the run is over the ceiling, record it as needing the operator). Inside keryx shell, run `keryx review chunks estimate` without --mode and call the review_chunks_answer tool: the operator answers it as a card. Outside keryx shell, run this command in a terminal.");
  }
  const packageDir = resolvePackageDir(rest, process.cwd(), "chunks");
  const projectRoot = resolveProjectRoot(process.cwd());
  const json = rest.includes("--json");

  if (sub === "plan") {
    const plan = await ensureChunkPlan(packageDir, projectRoot);
    if (plan === null) {
      out(json, { plan: null }, ["no chunks: the blast radius dropped no files, so there is nothing to plan"]);
      return;
    }
    out(json, plan, [`chunks.json: ${plan.chunks.length} chunk(s) for ${plan.dropped} dropped file(s), at most ${plan.maxFiles} files each (${plan.tier} tier, ${plan.reviewer})`]);
    return;
  }

  if (sub === "estimate") {
    const estimate = await estimateChunkRun(packageDir, projectRoot);
    if (estimate === null) {
      out(json, { estimate: null }, ["no chunks: the blast radius dropped no files, so there is nothing to run"]);
      return;
    }
    let record = await recordChunkEstimate(packageDir, estimate, chunkModeOf(packageDir, optionValue(rest, "--mode")));
    const answer = optionValue(rest, "--answer");
    if (answer !== undefined) {
      if (answer !== "yes" && answer !== "no") throw new Error('--answer must be "yes" or "no".');
      record = await answerChunkEstimate(packageDir, answer, optionValue(rest, "--quote") ?? "");
    }
    out(json, record, renderChunkEstimate(record));
    return;
  }

  if (sub === "next") {
    if ((await readChunkPlan(packageDir)) === undefined && (await ensureChunkPlan(packageDir, projectRoot)) === null) {
      out(json, { chunk: null }, ["no chunks: the blast radius dropped no files"]);
      return;
    }
    const estimate = await estimateChunkRun(packageDir, projectRoot);
    const blocker = await chunkRunBlocker(packageDir, projectRoot, estimate);
    if (blocker !== undefined) {
      out(json, { chunk: null, blocked: blocker }, [`blocked: ${blocker}`]);
      process.exitCode = 1;
      return;
    }
    await ensureEstimateRecorded(packageDir, estimate);
    const next = await nextChunk(packageDir);
    const lines =
      next.chunk === null
        ? [`no chunk left to run (${next.reason})`]
        : [`next: ${next.chunk.id} — ${next.chunk.files.length} file(s), ${next.reviewer} on the ${next.tier} tier; ${next.remaining} chunk(s) left`, ...next.chunk.files.map((file) => `  ${file}`)];
    out(json, next, lines);
    return;
  }

  if (sub === "record") {
    const chunk = optionValue(rest, "--chunk");
    if (chunk === undefined) throw new Error("Missing --chunk <id>. See `keryx review chunks --help`.");
    const result = (await readResult(rest)) ?? { status: optionValue(rest, "--status") ?? "" };
    if (result.status === "") throw new Error("Missing --status <DONE|BLOCKED|...> or --result <file|->.");
    const recorded = await recordChunk(packageDir, chunk, result);
    out(json, recorded, [`${chunk}: ${recorded.state} (${recorded.decision} — ${recorded.reason}); state in ${CHUNK_STATE_FILE}`]);
    return;
  }

  if (sub === "merge") {
    const pass = await mergeChunkPass(packageDir);
    if (pass === null) {
      out(json, { pass: null }, ["no chunks: the blast radius dropped no files"]);
      return;
    }
    const summary = `chunk-pass.json: ${pass.totals.done}/${pass.totals.chunks} chunk(s) done, ${pass.totals.failed} failed, ${pass.totals.pending} pending; ${pass.uncoveredFiles.length} file(s) uncovered; ${pass.findings.length} finding(s)`;
    if (pass.findings.length === 0) {
      out(json, pass, [summary]);
      return;
    }
    // A pass that found something names it here: chunk-pass.json is read by nobody else until the round ingests it.
    const missing = passFindingsNotInRound(pass, await readRoundSites(packageDir));
    const missingIds = new Set(missing);
    out(json, { ...pass, notInRound: missing }, [
      summary,
      ...pass.findings.map((finding) => `  ${describePassFinding(finding)}${missingIds.has(finding) ? "" : " (in round)"}`),
      ...(missing.length > 0 ? [`${missing.length} chunk-pass findings not in round: \`keryx review ingest --review-id <id>\` brings them in.`] : []),
    ]);
    return;
  }

  throw new Error(`Unknown chunks command "${sub}". Use plan, estimate, next, record or merge.`);
}

export async function runCoverage(args: string[], deps: ChunksDeps): Promise<void> {
  if (wantsHelp(args)) {
    printCoverageHelp();
    return;
  }
  deps.rejectUnknownFlags(args, COVERAGE_FLAGS, "coverage");
  const report = await writeCoverage(resolvePackageDir(args, process.cwd(), "coverage"));
  out(args.includes("--json"), report, [coverageLine(report)]);
}
