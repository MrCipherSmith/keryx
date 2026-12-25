// `keryx review consolidate`: fold the saved reviewer results (raw/*.txt) into canonical findings and
// initialize the dispositions file `ledger build` reads, without replacing operator decisions.

import { existsSync } from "node:fs";
import { lstat, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { printLine } from "../lib/terminal-print";
import { optionValue } from "../lib/args";
import { placePathWithinSync, resolveProjectRoot } from "../lib/contained-path";
import { isNotFound, writeFileAtomic, writeFileAtomicIfAbsent } from "../lib/fs";
import { pathFrom, shellWord } from "../lib/shell-quote";
import { mergeDuplicates } from "../review/dedupe";
import { rawFindingKey } from "../review/finding-key";
import { followUpsOf, type RawFile } from "../review/ledger";
import { assertPackageWriteAuthorized } from "../review/package-write-auth";
import { REVIEW_FINDING_CONFIDENCES, REVIEW_FINDING_SEVERITIES, type StructuredReviewFinding } from "../review/types";
import { loadRaws } from "./review-ledger";

export const CONSOLIDATE_FLAGS = ["--package", "--input", "--out", "--dispositions-out", "--force", "--close-follow-ups", "--dry-run", "--json", "--help", "-h"] as const;
const VALUE_FLAGS = new Set(["--package", "--input", "--out", "--dispositions-out"]);
/** Marks a findings.json this command wrote: it may be rewritten; any other (an `ingest` result) is never overwritten without --force. */
export const CONSOLIDATED_BY = "keryx review consolidate";

export type Consolidated = {
  findings: Array<Record<string, unknown>>;
  followUps: number;
  rawFindings: number;
  duplicates: number;
  reviewers: string[];
  skipped: string[];
};

export function printConsolidateHelp(): void {
  console.log(`keryx review consolidate — usage:

  keryx review consolidate --package <review-dir> [--input <dir>] [--out <findings.json>]
                           [--dispositions-out <dispositions.json>] [--force] [--dry-run] [--json]

Folds reviewer results under <input>/raw/*.txt (default: the package) into findings.json using the same duplicate
rules as review ingest. Canonical ids use <raw stem>:<finding id>; reported_by and merged_from preserve origins.
Initializes dispositions.json to [] only if missing. Existing dispositions are left untouched, even with --force.
Unfinished follow-ups remain open until the ledger has an explicit disposition backed by evidence and a reason.
Then run: keryx review ledger build --package <review-dir> --findings <findings.json> --dispositions <dispositions.json>

A findings.json this command did not write (for example from review ingest) is not overwritten without --force.
--close-follow-ups is deprecated and has no effect: consolidation never closes follow-ups.
Files in raw/ that are not reviewer results are listed and left in place.
`);
}

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

type RawFinding = { id: string; reviewer: string; source: string; finding: Record<string, unknown> };

/** Project only the fields the ingest merger needs; don't turn legacy fallbacks into reported facts. */
function dedupeInput({ id, reviewer, finding }: RawFinding): StructuredReviewFinding | undefined {
  const severity = REVIEW_FINDING_SEVERITIES.find((value) => value === finding.severity);
  // Lifecycle decisions do not belong to raw reviewer findings. Leave such records separate rather than interpreting them.
  if (severity === undefined || finding.source === "external" || [finding.disposition, finding.verification, finding.premise].some((value) => value !== undefined)) return undefined;
  const where = record(finding.location);
  const rawLine = finding.line ?? finding.line_start ?? where?.line ?? where?.start_line;
  const line = typeof rawLine === "string" && /^\d+$/.test(rawLine) ? Number(rawLine) : rawLine;
  const scope = record(finding.class_scope);
  const sites: unknown = scope?.sites;
  const method = scope?.enumeration_method;
  return {
    id, reviewer, severity,
    problem: str(finding.problem) ?? str(finding.title) ?? str(finding.summary) ?? str(finding.message) ?? "",
    evidence: str(finding.evidence) ?? "",
    impact: "", suggested_fix: "",
    confidence: REVIEW_FINDING_CONFIDENCES.find((value) => value === finding.confidence) ?? "low",
    file: str(finding.file) ?? str(finding.path) ?? str(where?.file) ?? str(where?.path),
    line: typeof line === "number" && Number.isSafeInteger(line) && line > 0 ? line : null,
    quote: str(finding.quote),
    dedupe_key: str(finding.dedupe_key),
    symbol: str(finding.symbol),
    related_skill: str(finding.related_skill),
    blocking_merge: finding.blocking_merge === true,
    learning_candidate: finding.learning_candidate === true,
    class_scope: typeof method === "string" && Array.isArray(sites) && sites.every((site) => typeof site === "string")
      ? { sites, enumeration_method: method }
      : undefined,
  };
}

function canonicalFindings(raw: readonly RawFinding[]): Array<Record<string, unknown>> {
  const byId = new Map(raw.map((entry, at) => [entry.id, { entry, at }] as const));
  const { findings, merges } = mergeDuplicates(raw.flatMap((entry) => dedupeInput(entry) ?? []));
  const mergedById = new Map(findings.map((finding) => [finding.id, finding] as const));
  const replacements = new Map<string, { winner: RawFinding; merged: StructuredReviewFinding; otherIds: string[] }>();
  const absorbed = new Set<string>();
  for (const merge of merges) {
    const winner = byId.get(merge.kept)?.entry;
    const merged = mergedById.get(merge.kept);
    const [first, ...otherIds] = [merge.kept, ...merge.absorbed].sort((a, b) => (byId.get(a)?.at ?? Infinity) - (byId.get(b)?.at ?? Infinity));
    if (first === undefined || winner === undefined || merged === undefined) throw new Error(`Cannot trace duplicate merge for ${merge.kept} to its raw findings.`);
    // Keep the first origin's id for existing ledger links, independently of which report won on severity.
    replacements.set(first, { winner, merged, otherIds });
    for (const id of otherIds) absorbed.add(id);
  }
  return raw.filter(({ id }) => !absorbed.has(id)).map((entry) => {
    const replacement = replacements.get(entry.id);
    const winner = replacement?.winner ?? entry;
    const merged = replacement?.merged;
    return {
      ...winner.finding,
      ...(merged?.evidence ? { evidence: merged.evidence } : {}),
      ...(merged?.merged_problems === undefined ? {} : { merged_problems: merged.merged_problems }),
      ...(merged?.class_scope === undefined ? {} : { class_scope: merged.class_scope }),
      ...(merged?.blocking_merge === true ? { blocking_merge: true } : {}),
      ...(merged?.learning_candidate === true ? { learning_candidate: true } : {}),
      id: entry.id,
      reviewer: winner.reviewer,
      reported_by: merged?.reported_by ?? [winner.reviewer],
      merged_from: replacement?.otherIds ?? [],
      source: winner.source,
      consolidated_by: CONSOLIDATED_BY,
    };
  });
}

/** Pure: consolidate the raw findings; count follow-ups without disposing of them. */
export function consolidateRaws(raws: readonly RawFile[]): Consolidated {
  const entries: RawFinding[] = [];
  const usedIds = new Set<string>();
  const reviewers = new Set<string>();
  const skipped: string[] = [];
  let followUps = 0;
  for (const raw of [...raws].sort((a, b) => a.name.localeCompare(b.name))) {
    const result = raw.result;
    const reviewer = str(result?.reviewer);
    if (result === undefined || reviewer === undefined || raw.empty) {
      skipped.push(`${raw.name}${raw.diagnosis === undefined ? "" : ` (${raw.diagnosis})`}`);
      continue;
    }
    reviewers.add(reviewer);
    followUps += followUpsOf(result).length;
    const stem = raw.name.replace(/^raw\//, "").replace(/\.txt$/, "");
    const list = Array.isArray(result.findings) ? result.findings : [];
    list.forEach((value, at) => {
      const finding = record(value);
      if (finding === undefined) return;
      const fid = str(finding.id) ?? `F-${String(at + 1).padStart(3, "0")}`;
      const origin = rawFindingKey(stem, fid);
      let id = origin;
      for (let n = 2; usedIds.has(id); n += 1) id = `${origin}~${n}`;
      usedIds.add(id);
      entries.push({ id, reviewer, source: raw.name, finding });
    });
  }
  const findings = canonicalFindings(entries);
  return { findings, followUps, rawFindings: entries.length, duplicates: entries.length - findings.length, reviewers: [...reviewers].sort(), skipped };
}

async function mayOverwrite(file: string, force: boolean): Promise<boolean> {
  if (force || !existsSync(file)) return true;
  try {
    const current = JSON.parse(await readFile(file, "utf8")) as unknown;
    return Array.isArray(current) && current.every((entry) => entry !== null && typeof entry === "object" && (entry as { consolidated_by?: unknown }).consolidated_by === CONSOLIDATED_BY);
  } catch {
    return false;
  }
}

/** Never rewrite existing dispositions, even if they carry an old consolidate marker. */
async function initializeDispositions(file: string): Promise<void> {
  try {
    await lstat(file);
  } catch (error) {
    if (!isNotFound(error)) throw new Error(`Cannot inspect dispositions at ${file}.`, { cause: error });
    await writeFileAtomicIfAbsent(file, "[]\n");
  }
}

async function checkOutputAlias(findings: string, dispositions: string): Promise<void> {
  if (findings === dispositions) throw new Error("Findings and dispositions outputs must be distinct.");
  try {
    const [a, b] = await Promise.all([stat(findings), stat(dispositions)]);
    if (a.dev === b.dev && a.ino === b.ino) throw new Error("Findings and dispositions outputs must be distinct.");
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}

export async function runConsolidate(args: string[], deps: { rejectUnknownFlags: (args: readonly string[], allowed: readonly string[], usage: string) => void; cwd?: string }): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) return printConsolidateHelp();
  deps.rejectUnknownFlags(args, CONSOLIDATE_FLAGS, "consolidate");
  const packageArg = optionValue(args, "--package") ?? args.find((arg, i) => !arg.startsWith("-") && !VALUE_FLAGS.has(args[i - 1] ?? ""));
  if (packageArg === undefined) throw new Error("Missing --package <review-dir>. See `keryx review consolidate --help`.");
  const cwd = deps.cwd ?? process.cwd();
  const root = resolveProjectRoot(cwd);
  const insideProject = (candidate: string): string => {
    const placed = placePathWithinSync(root, candidate, cwd);
    if (!placed.ok) throw new Error(`review consolidate: ${placed.message}`);
    return placed.path;
  };
  const packageDir = insideProject(packageArg);
  const inputDir = insideProject(optionValue(args, "--input") ?? packageDir);
  const findingsFile = insideProject(optionValue(args, "--out") ?? path.join(packageDir, "findings.json"));
  const dispositionsFile = insideProject(optionValue(args, "--dispositions-out") ?? path.join(packageDir, "dispositions.json"));
  if (!existsSync(insideProject(path.join(inputDir, "raw")))) throw new Error(`${inputDir} has no raw/ directory: nothing to consolidate.`);
  const { raws, ignored } = await loadRaws(inputDir, { files: new Set(), reviewers: [] }, insideProject);
  if (args.includes("--close-follow-ups")) console.error("--close-follow-ups is deprecated and has no effect; follow-ups require explicit dispositions with evidence.");
  const done = consolidateRaws(raws);
  const dryRun = args.includes("--dry-run");
  await checkOutputAlias(findingsFile, dispositionsFile);
  if (!dryRun) {
    await assertPackageWriteAuthorized(packageDir, process.env, { cwd });
    if (!(await mayOverwrite(findingsFile, args.includes("--force")))) {
      throw new Error(`${findingsFile} was not written by \`keryx review consolidate\` (for example \`review ingest\` wrote it); pass --force to replace it, or --out <other file>.`);
    }
    await initializeDispositions(dispositionsFile);
    // Recheck after initialization: aliases through a directory symlink can become visible only once the file exists.
    await checkOutputAlias(findingsFile, dispositionsFile);
    await writeFileAtomic(findingsFile, `${JSON.stringify(done.findings, null, 2)}\n`);
  }
  const summary = {
    reviewers: done.reviewers.length,
    rawFindings: done.rawFindings,
    findings: done.findings.length,
    duplicatesMerged: done.duplicates,
    followUps: done.followUps,
    skipped: [...done.skipped, ...ignored],
    findingsFile,
    dispositionsFile,
    dryRun,
  };
  if (args.includes("--json")) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  printLine(`${dryRun ? "would consolidate" : "consolidated"} ${done.rawFindings} raw finding(s) from ${done.reviewers.length} reviewer(s) into ${done.findings.length} (${done.duplicates} duplicate(s) merged); ${done.followUps} follow-up(s) reported; no dispositions synthesized.`);
  // Relative, so that a directory name the terminal escape would change is not part of what is copied from here.
  const shown = (file: string): string => pathFrom(cwd, file);
  printLine(`${dryRun ? "findings (not written)" : "findings"}: ${shown(findingsFile)}`);
  printLine(`${dryRun ? "dispositions (not written)" : "dispositions"}: ${shown(dispositionsFile)}`);
  for (const line of summary.skipped) printLine(`not a reviewer result: ${line}`);
  printLine(`next: keryx review ledger build --package ${shellWord(shown(packageDir))} --findings ${shellWord(shown(findingsFile))} --dispositions ${shellWord(shown(dispositionsFile))}`);
}
