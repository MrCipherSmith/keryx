// `keryx review consolidate`: fold the saved reviewer results (raw/*.txt) into the canonical findings and the default
// dispositions `ledger build` reads. Written by the command, so a model never has to emit that JSON in one huge call.

import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { optionValue } from "../lib/args";
import { shellWord } from "../lib/shell-quote";
import { followUpsOf, type RawFile } from "../review/ledger";
import { loadRaws } from "./review-ledger";

export const CONSOLIDATE_FLAGS = ["--package", "--input", "--out", "--dispositions-out", "--force", "--close-follow-ups", "--dry-run", "--json", "--help", "-h"] as const;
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
                           [--dispositions-out <dispositions.json>] [--close-follow-ups] [--force] [--dry-run] [--json]

Folds every reviewer result under <input>/raw/*.txt (default: the package) into
  findings.json       one canonical finding per distinct problem: id <raw stem>:<finding id> (unique), reported_by
                      every reviewer that raised it, merged_from the duplicates folded into it (same file, line and
                      title), the highest severity reported. Nothing is invented: every field is the reviewer's own.
  dispositions.json   empty unless --close-follow-ups: then each parent follow-up a reviewer handed back is recorded
                      as narrowed with remains = its text. Without the flag the ledger keeps every follow-up as an
                      open obligation until a disposition with evidence closes it.
Then run: keryx review ledger build --package <review-dir> --findings <findings.json> --dispositions <dispositions.json>

A findings.json this command did not write (for example from \`review ingest\`), or a dispositions.json holding rows it did not
write (an edited closure), is not overwritten without --force; both are checked before either is written.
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
export function consolidateRaws(raws: readonly RawFile[], closeFollowUps = false): Consolidated {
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
      // The reviewer schema leaves `line` null and asks for a verbatim `quote`: the key is the finding's own `dedupe_key`, else
      // the file with its quote, else the file, line and title.
      const quote = str(finding.quote);
      const key =
        str(finding.dedupe_key) !== undefined ? `key|${String(finding.dedupe_key)}`
        : file !== undefined && quote !== undefined ? `quote|${file}|${norm(quote)}`
        : file !== undefined && line !== undefined && title !== undefined ? `line|${file}|${line}|${norm(title)}`
        : undefined;
      const oid = `${stem}:${fid}`;
      const twin = key === undefined ? undefined : byKey.get(key);
      if (twin !== undefined) {
        duplicates += 1;
        (twin.merged_from as string[]).push(oid);
        const reporters = twin.reported_by as string[];
        if (!reporters.includes(result.reviewer!)) reporters.push(result.reviewer!);
        // The report that carries the higher severity brings its own reasoning (class_scope, evidence, fix): a major with the
        // minor report's body would fail the schema's class_scope rule.
        if ((RANK[String(finding.severity)] ?? 0) > (RANK[String(twin.severity)] ?? 0)) {
          const { id: ownId, reported_by, merged_from, consolidated_by } = twin;
          for (const k of Object.keys(twin)) delete twin[k];
          Object.assign(twin, finding, { id: ownId, reviewer: result.reviewer, reported_by, merged_from, source: raw.name, consolidated_by });
        }
        return;
      }
      let id = oid;
      for (let n = 2; usedIds.has(id); n += 1) id = `${oid}~${n}`;
      usedIds.add(id);
      const canonical: Record<string, unknown> = { ...finding, id, reviewer: result.reviewer, reported_by: [result.reviewer], merged_from: [], source: raw.name, consolidated_by: CONSOLIDATED_BY };
      findings.push(canonical);
      if (key !== undefined) byKey.set(key, canonical);
    });
    // A parent follow-up is work somebody still has to do: it gets no default closure unless --close-follow-ups asks for
    // one. The ledger keeps it as an open obligation with its own `next:` line until a disposition with evidence closes it.
    if (closeFollowUps) {
      followUpsOf(result).forEach((followUp, at) => {
        dispositions.push({
          id: `${stem}:fu${at + 1}`,
          status: "narrowed",
          evidence: `${raw.name}#follow-up`,
          reason: "handed back by the reviewer; carried as open work by review consolidate --close-follow-ups, not done in this round",
          remains: followUp,
        });
      });
    }
  }
  return { findings, dispositions, rawFindings, duplicates, reviewers: [...reviewers].sort(), skipped };
}

/** Write to a temporary file and rename it: an interrupted run leaves the old file or the new one, never half of either. */
async function writeAtomic(file: string, body: string): Promise<void> {
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, body);
  await rename(temporary, file);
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
  const done = consolidateRaws(raws, args.includes("--close-follow-ups"));
  const findingsFile = path.resolve(optionValue(args, "--out") ?? path.join(packageDir, "findings.json"));
  const dispositionsFile = path.resolve(optionValue(args, "--dispositions-out") ?? path.join(packageDir, "dispositions.json"));
  const dryRun = args.includes("--dry-run");
  // Both guards run before either file is written, so a refusal leaves both untouched. A dispositions.json is the operator's
  // or the model's work unless every row is one this command wrote (an edited closure survives a re-run).
  if (!dryRun && !(await mayOverwrite(findingsFile, args.includes("--force")))) {
    throw new Error(`${findingsFile} was not written by \`keryx review consolidate\` (for example \`review ingest\` wrote it); pass --force to replace it, or --out <other file>.`);
  }
  if (!dryRun && !(await mayOverwrite(dispositionsFile, args.includes("--force")))) {
    throw new Error(`${dispositionsFile} holds rows this command did not write (an edited closure, for example); pass --force to replace it, or --dispositions-out <other file>. Nothing was written.`);
  }
  if (!dryRun) {
    await writeAtomic(findingsFile, `${JSON.stringify(done.findings, null, 2)}\n`);
    await writeAtomic(dispositionsFile, `${JSON.stringify(done.dispositions.map((row) => ({ ...row, consolidated_by: CONSOLIDATED_BY })), null, 2)}\n`);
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
  console.log(`next: keryx review ledger build --package ${shellWord(packageDir)} --findings ${shellWord(findingsFile)} --dispositions ${shellWord(dispositionsFile)}`);
}
