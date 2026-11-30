// `keryx review consolidate`: fold the saved reviewer results (raw/*.txt) into the canonical findings and the default
// dispositions `ledger build` reads. Written by the command, so a model never has to emit that JSON in one huge call.

import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { optionValue } from "../lib/args";
import { followUpsOf, type RawFile } from "../review/ledger";
import { loadRaws } from "./review-ledger";

export const CONSOLIDATE_FLAGS = ["--package", "--input", "--out", "--dispositions-out", "--force", "--dry-run", "--json", "--help", "-h"] as const;
const VALUE_FLAGS = new Set(["--package", "--input", "--out", "--dispositions-out"]);
/** Marks a findings.json this command wrote: it may be rewritten; any other (an `ingest` result) is never overwritten without --force. */
export const CONSOLIDATED_BY = "keryx review consolidate";
const RANK: Record<string, number> = { blocker: 4, major: 3, minor: 2, info: 1 };

export type Consolidated = {
  findings: Array<Record<string, unknown>>;
  dispositions: Array<Record<string, unknown>>;
  rawFindings: number;
  duplicates: number;
  reviewers: string[];
  skipped: string[];
};

export function printConsolidateHelp(): void {
  console.log(`keryx review consolidate — usage:

  keryx review consolidate --package <review-dir> [--input <dir>] [--out <findings.json>]
                           [--dispositions-out <dispositions.json>] [--force] [--dry-run] [--json]

Folds every reviewer result under <input>/raw/*.txt (default: the package) into
  findings.json       one canonical finding per distinct problem: id <raw stem>:<finding id> (unique), reported_by
                      every reviewer that raised it, merged_from the duplicates folded into it (same file, line and
                      title), the highest severity reported. Nothing is invented: every field is the reviewer's own.
  dispositions.json   the default closure of each parent follow-up a reviewer handed back: status narrowed, remains =
                      the follow-up text. They stay open work, recorded as such; refute or finish them by editing the row.
Then run: keryx review ledger build --package <review-dir> --findings <findings.json> --dispositions <dispositions.json>

A findings.json this command did not write (for example from \`review ingest\`) is not overwritten without --force.
Files in raw/ that are not reviewer results are listed and left in place.
`);
}

const norm = (value: unknown): string => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);

function locationOf(finding: Record<string, unknown>): { file: string | undefined; line: string | undefined } {
  const where = finding.location !== null && typeof finding.location === "object" ? (finding.location as Record<string, unknown>) : {};
  const file = str(finding.file) ?? str(finding.path) ?? str(where.file) ?? str(where.path);
  const line = finding.line ?? finding.line_start ?? where.line ?? where.start_line;
  return { file, line: line === undefined || line === null ? undefined : String(line) };
}

/** Pure: the canonical findings and default dispositions of a set of parsed raw results. */
export function consolidateRaws(raws: readonly RawFile[]): Consolidated {
  const findings: Array<Record<string, unknown>> = [];
  const dispositions: Array<Record<string, unknown>> = [];
  const byKey = new Map<string, Record<string, unknown>>();
  const usedIds = new Set<string>();
  const reviewers = new Set<string>();
  const skipped: string[] = [];
  let rawFindings = 0;
  let duplicates = 0;
  for (const raw of [...raws].sort((a, b) => a.name.localeCompare(b.name))) {
    const result = raw.result;
    if (result === undefined || typeof result.reviewer !== "string" || raw.empty) {
      skipped.push(`${raw.name}${raw.diagnosis === undefined ? "" : ` (${raw.diagnosis})`}`);
      continue;
    }
    reviewers.add(result.reviewer);
    const stem = raw.name.replace(/^raw\//, "").replace(/\.txt$/, "");
    const list = Array.isArray(result.findings) ? result.findings : [];
    list.forEach((finding, at) => {
      if (finding === null || typeof finding !== "object") return;
      rawFindings += 1;
      const fid = str(finding.id) ?? `F-${String(at + 1).padStart(3, "0")}`;
      const { file, line } = locationOf(finding);
      const title = str(finding.title) ?? str(finding.problem) ?? str(finding.summary) ?? str(finding.message);
      const key = file !== undefined && line !== undefined && title !== undefined ? `${file}|${line}|${norm(title)}` : undefined;
      const oid = `${stem}:${fid}`;
      const twin = key === undefined ? undefined : byKey.get(key);
      if (twin !== undefined) {
        duplicates += 1;
        (twin.merged_from as string[]).push(oid);
        const reporters = twin.reported_by as string[];
        if (!reporters.includes(result.reviewer!)) reporters.push(result.reviewer!);
        if ((RANK[String(finding.severity)] ?? 0) > (RANK[String(twin.severity)] ?? 0)) twin.severity = finding.severity;
        return;
      }
      let id = oid;
      for (let n = 2; usedIds.has(id); n += 1) id = `${oid}~${n}`;
      usedIds.add(id);
      const canonical: Record<string, unknown> = { ...finding, id, reviewer: result.reviewer, reported_by: [result.reviewer], merged_from: [], source: raw.name, consolidated_by: CONSOLIDATED_BY };
      findings.push(canonical);
      if (key !== undefined) byKey.set(key, canonical);
    });
    followUpsOf(result).forEach((followUp, at) => {
      dispositions.push({
        id: `${stem}:fu${at + 1}`,
        status: "narrowed",
        evidence: `${raw.name}#follow-up`,
        reason: "handed back by the reviewer; carried as open work by review consolidate, not done in this round",
        remains: followUp,
      });
    });
  }
  return { findings, dispositions, rawFindings, duplicates, reviewers: [...reviewers].sort(), skipped };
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

export async function runConsolidate(args: string[], deps: { rejectUnknownFlags: (args: readonly string[], allowed: readonly string[], usage: string) => void }): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) return printConsolidateHelp();
  deps.rejectUnknownFlags(args, CONSOLIDATE_FLAGS, "consolidate");
  const packageArg = optionValue(args, "--package") ?? args.find((arg, i) => !arg.startsWith("-") && !VALUE_FLAGS.has(args[i - 1] ?? ""));
  if (packageArg === undefined) throw new Error("Missing --package <review-dir>. See `keryx review consolidate --help`.");
  const packageDir = path.resolve(packageArg);
  const inputDir = path.resolve(optionValue(args, "--input") ?? packageDir);
  if (!existsSync(path.join(inputDir, "raw"))) throw new Error(`${inputDir} has no raw/ directory: nothing to consolidate.`);
  const { raws, ignored } = await loadRaws(inputDir, { files: new Set(), reviewers: [] });
  const done = consolidateRaws(raws);
  const findingsFile = path.resolve(optionValue(args, "--out") ?? path.join(packageDir, "findings.json"));
  const dispositionsFile = path.resolve(optionValue(args, "--dispositions-out") ?? path.join(packageDir, "dispositions.json"));
  const dryRun = args.includes("--dry-run");
  if (!dryRun && !(await mayOverwrite(findingsFile, args.includes("--force")))) {
    throw new Error(`${findingsFile} was not written by \`keryx review consolidate\` (for example \`review ingest\` wrote it); pass --force to replace it, or --out <other file>.`);
  }
  if (!dryRun) {
    await writeFile(findingsFile, `${JSON.stringify(done.findings, null, 2)}\n`);
    await writeFile(dispositionsFile, `${JSON.stringify(done.dispositions, null, 2)}\n`);
  }
  const summary = {
    reviewers: done.reviewers.length,
    rawFindings: done.rawFindings,
    findings: done.findings.length,
    duplicatesMerged: done.duplicates,
    followUps: done.dispositions.length,
    skipped: [...done.skipped, ...ignored],
    findingsFile,
    dispositionsFile,
    dryRun,
  };
  if (args.includes("--json")) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  console.log(`${dryRun ? "would consolidate" : "consolidated"} ${done.rawFindings} raw finding(s) from ${done.reviewers.length} reviewer(s) into ${done.findings.length} (${done.duplicates} duplicate(s) merged); ${done.dispositions.length} follow-up(s) recorded as narrowed.`);
  console.log(`${dryRun ? "findings (not written)" : "findings"}: ${findingsFile}\n${dryRun ? "dispositions (not written)" : "dispositions"}: ${dispositionsFile}`);
  for (const line of summary.skipped) console.log(`not a reviewer result: ${line}`);
  console.log(`next: keryx review ledger build --package ${packageDir} --findings ${findingsFile} --dispositions ${dispositionsFile}`);
}
