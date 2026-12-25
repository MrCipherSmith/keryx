/**
 * What `keryx skills overlay` would install: every package and rule of the
 * source through the security gate, joined with what the record lists. Reads
 * the source already in memory and the gate's configuration; writes nothing.
 */
import { maskUserInfo } from "../lib/url-credentials";
import type { SecurityAction } from "../security/types";
import { BUNDLED_GDSKILLS } from "./catalog";
import { overlayFileHash, sourceTextHash, type OverlayPackageRecord, type OverlayRecord, type OverlayRuleRecord } from "./copy-state";
import { gateRowParts, gateText, plannedSkillText, type ImportSecurity } from "./import-skills";
import type { FileHashes } from "./overlay-decide";
import type { OverlaySource, SourcePackage, SourceRule, WithheldSource } from "./overlay-source";
import type { SyncOverlayOptions } from "./overlay-types";
import { PROJECT_RULES_DIR, projectRulePathFor } from "./project-rules";
import {
  importHeaderValue,
  isRemoteOrigin,
  isSameOrigin,
  projectSkillKey,
  projectSkillPackagePath,
  replaceImportHeaderValue,
  withInstalledHash,
} from "./project-skills";
import { canonicalRuleReference, movedRuleReference, preMoveRuleReferences } from "./rule-references";

const CHANGELOG_FILE = "skill-changelog.md";
const BUNDLED_NAMES = new Set(BUNDLED_GDSKILLS.map((entry) => entry.name));

/** A file as it would be written: the text the gate returned. */
export type Planned = {
  content: string;
  /** What an installed copy is compared by: {@link overlayFileHash}. */
  hash: string;
  /** What two versions of the source are compared by: {@link sourceTextHash}. */
  sourceHash: string;
};

const planned = (file: string, content: string): Planned => ({
  content,
  hash: overlayFileHash(file, content),
  sourceHash: sourceTextHash(file, content),
});

export type InstalledUnit = {
  /** The text of every file of the unit that is on disk. */
  installed: ReadonlyMap<string, string>;
  /** The files as they would be written; absent when the source dropped the unit. */
  planned: ReadonlyMap<string, Planned> | undefined;
  /** The `sourceHash` of every recorded file. */
  recordedSourceHashes: FileHashes;
};

/** The hashes the decision compares on disk, and the files it has to write although those hashes are the wanted ones. */
export function compareInstalled({ installed, planned: files, recordedSourceHashes }: InstalledUnit): { disk: FileHashes; outdated: Set<string> } {
  const disk = new Map([...installed].map(([file, content]) => [file, overlayFileHash(file, content)]));
  const outdated = new Set<string>();
  for (const [file, content] of installed) {
    const next = files?.get(file);
    const recorded = recordedSourceHashes.get(file);
    if (next === undefined || recorded === undefined) continue;
    const sourceChanged = recorded !== next.sourceHash;
    const reencoded = sourceChanged && sourceTextHash(file, content) !== next.sourceHash;
    if (reencoded || hasMovedOrigin(content, next.content)) outdated.add(file);
  }
  return { disk, outdated };
}

/**
 * Whether the origin lines of an installed SKILL.md no longer say what the
 * source is. The hashes leave the header out, so they do not show it; in any
 * other file the same hash means the same lines. A copy without an Origin,
 * adopted as it was, has none to correct.
 */
function hasMovedOrigin(installed: string, next: string): boolean {
  const origin = importHeaderValue(installed, "Origin");
  if (origin === undefined) return false;
  const sameHash = importHeaderValue(installed, "Origin Hash") === importHeaderValue(next, "Origin Hash");
  return !sameHash || !isSameOrigin(origin, importHeaderValue(next, "Origin") ?? "");
}

/** What the source has for one unit: files to install, a reason it is left as it is, or nothing. */
export type SourceSide =
  | { state: "present"; files: Map<string, Planned>; security?: ImportSecurity; reason?: string }
  | { state: "withheld"; status: "refused" | "skipped"; reason: string; security?: ImportSecurity }
  | { state: "absent" };

export type PackageUnit = {
  module: string;
  name: string;
  source: SourceSide;
  optional: Set<string>;
  recorded?: OverlayPackageRecord;
};

export type RuleUnit = {
  path: string;
  ref: string;
  source: SourceSide;
  item?: SourceRule;
  /** Its `path` is not the unit's when only the case of the name changed, or keryx moved the rule: {@link movedRulePath}. */
  recorded?: OverlayRuleRecord;
};

export type Units = { packages: PackageUnit[]; rules: RuleUnit[] };

/** The entry that keeps `recorded` from counting as dropped by the source. */
export function withheldPackage(source: OverlaySource, recorded: OverlayPackageRecord): WithheldSource | undefined {
  return source.withheld.find(
    (entry) =>
      entry.kind === "packages" &&
      (entry.module === undefined || entry.module === recorded.module) &&
      (entry.name === undefined || entry.name === recorded.name),
  );
}

export function withheldRule(source: OverlaySource, recorded: OverlayRuleRecord): WithheldSource | undefined {
  const ref = refOf(recorded);
  const moved = canonicalRuleReference(ref);
  // The source may have it at its old name still.
  const names = [ref, moved, ...preMoveRuleReferences(moved)];
  // The slash has a layer directory itself (`Core`) spelled like a rule below it.
  const at = (under: string): string => canonicalRuleReference(`${under}/`).slice(0, -1);
  return source.withheld.find((entry) => entry.kind === "rules" && names.some((name) => isAtOrBelow(name, entry.under) || isAtOrBelow(name, at(entry.under))));
}

/** Where a copy at `rulePath` belongs, when keryx moved the rule of that name out of `core/`. */
export function movedRulePath(rulePath: string): string | undefined {
  const ref = movedRuleReference(rulePath.slice(PROJECT_RULES_DIR.length + 1));
  return ref === undefined ? undefined : projectRulePathFor(ref);
}

/** The ref of a recorded rule, as the source spells it. */
export const refOf = (recorded: Pick<OverlayRuleRecord, "path">): string => recorded.path.slice(PROJECT_RULES_DIR.length + 1);
const isAtOrBelow = (file: string, at: string): boolean => at === "" || file === at || file.startsWith(`${at}/`);

function notRead(entry: { path: string; reason: string } | undefined): SourceSide {
  if (entry === undefined) return { state: "absent" };
  return { state: "withheld", status: "skipped", reason: `kept: the source's ${entry.path} is not read, ${entry.reason}` };
}

export type PlanInput = {
  source: OverlaySource;
  record: OverlayRecord | undefined;
  /** Finds the source's rule a recorded one became when only its name's case changed. */
  respelled: (recorded: string, wanted: readonly string[]) => Promise<string | undefined>;
};

export async function planUnits(options: SyncOverlayOptions, { source, record, respelled }: PlanInput): Promise<Units> {
  const packages = new Map<string, PackageUnit>();
  for (const item of source.packages) {
    const key = projectSkillKey(item);
    const recorded = record?.packages.find((entry) => projectSkillKey(entry) === key);
    packages.set(key, await planPackage(options, item, recorded));
  }
  for (const recorded of record?.packages ?? []) {
    const key = projectSkillKey(recorded);
    if (packages.has(key)) continue;
    const { module, name } = recorded;
    packages.set(key, { module, name, recorded, optional: new Set(), source: notRead(withheldPackage(source, recorded)) });
  }

  return {
    packages: [...packages.values()].sort((a, b) => projectSkillKey(a).localeCompare(projectSkillKey(b))),
    rules: (await planRules(options, { source, record, respelled })).sort((a, b) => a.path.localeCompare(b.path)),
  };
}

async function planRules(options: SyncOverlayOptions, { source, record, respelled }: PlanInput): Promise<RuleUnit[]> {
  const rules = new Map<string, RuleUnit>();
  for (const item of source.rules) {
    const target = projectRulePathFor(item.ref);
    const twin = rules.get(target)?.item;
    rules.set(target, { path: target, ref: item.ref, item, source: twin === undefined ? await planRule(options, item) : sharedPlace(twin, item) });
  }
  const renamed: OverlayRuleRecord[] = [];
  for (const recorded of record?.rules ?? []) {
    const unit = rules.get(recorded.path);
    if (unit !== undefined) unit.recorded = recorded;
    else renamed.push(recorded);
  }
  // The moved ones last: a record that has a rule at both of its places keeps the new one for the unit there.
  for (const recorded of renamed.sort((a, b) => Number(movedRulePath(a.path) !== undefined) - Number(movedRulePath(b.path) !== undefined))) {
    const free = [...rules.values()].filter((unit) => unit.recorded === undefined).map((unit) => unit.path);
    const moved = movedRulePath(recorded.path);
    const target = moved !== undefined && free.includes(moved) ? moved : await respelled(recorded.path, free);
    const unit = rules.get(target ?? "");
    if (unit !== undefined) {
      unit.recorded = recorded;
      continue;
    }
    const newer = moved === undefined ? undefined : rules.get(moved);
    const at = moved === undefined || newer !== undefined ? recorded.path : moved;
    // Beside a unit that is left as it is, so is the older copy of the same rule.
    const side = newer?.source.state === "withheld" ? newer.source : notRead(withheldRule(source, recorded));
    rules.set(at, { path: at, ref: at.slice(PROJECT_RULES_DIR.length + 1), recorded, source: side });
  }
  return [...rules.values()];
}

/** Two files of the source for one place in the project: which one is meant is not keryx's to decide. */
function sharedPlace(first: SourceRule, second: SourceRule): SourceSide {
  const reason = `the source has it twice, at ${first.path} and ${second.path}, which install as one rule; keep one of them`;
  return { state: "withheld", status: "refused", reason };
}

type GateReport = { reason?: string; security?: ImportSecurity };

/** From the weakest to the strongest. */
const ACTIONS: readonly SecurityAction[] = ["allow", "warn", "redact", "require-approval", "block"];

/** What the gate said about the files of one package, every one of them named. */
function joinReports(reports: readonly (GateReport & { file: string })[]): GateReport {
  const reasons = reports.flatMap(({ file, reason }) => (reason === undefined ? [] : [`${file}: ${reason}`]));
  const verdicts = reports.flatMap(({ security }) => (security === undefined ? [] : [security]));
  const strongest = Math.max(-1, ...verdicts.map((verdict) => ACTIONS.indexOf(verdict.action)));
  const action = ACTIONS[strongest];
  return {
    ...(reasons.length === 0 ? {} : { reason: reasons.join("; ") }),
    ...(action === undefined
      ? {}
      : {
          security: {
            action,
            findings: verdicts.flatMap((verdict) => verdict.findings),
            redacted: verdicts.some((verdict) => verdict.redacted),
            refused: verdicts.some((verdict) => verdict.refused),
          },
        }),
  };
}

/** One file through the gate: the text to write, or a refusal, and what to report either way. */
async function gateFile(
  options: SyncOverlayOptions,
  target: string,
  text: string,
): Promise<{ content?: string; report: GateReport }> {
  const verdict = await gateText(options.projectRoot, text, target, options.allowFlagged === true);
  if (verdict.kind === "write") return { content: verdict.content, report: gateRowParts(verdict, options.dryRun === true) };
  return { report: { reason: verdict.reason, ...(verdict.kind === "refuse" ? { security: verdict.security } : {}) } };
}

/** A package as it would be written, every file through the gate; one refusal withholds all of it. */
async function planPackage(
  options: SyncOverlayOptions,
  item: SourcePackage,
  recorded: OverlayPackageRecord | undefined,
): Promise<PackageUnit> {
  const optional = new Set<string>();
  const unit = { module: item.module, name: item.name, optional, ...(recorded === undefined ? {} : { recorded }) };
  if (BUNDLED_NAMES.has(item.name)) {
    const reason = "the name of a bundled keryx skill; rename it in the source";
    return { ...unit, source: { state: "withheld", status: "refused", reason } };
  }
  // Without a file the source still has, the new version would count it as dropped. A changelog keryx made up is not the source's.
  const shipped = Object.entries(recorded?.files ?? {})
    .filter(([file, hash]) => file !== CHANGELOG_FILE || hash !== overlayFileHash(file, changelogFor(item)))
    .map(([file]) => file);
  const unread = item.unread.find(({ path: at }) => shipped.some((file) => isAtOrBelow(file, at)));
  if (unread !== undefined) return { ...unit, source: notRead(unread) };

  const root = projectSkillPackagePath(item.module, item.name);
  const files = new Map<string, Planned>();
  const refusals: (GateReport & { file: string })[] = [];
  const notes: (GateReport & { file: string })[] = [];
  for (const [file, content] of item.files) {
    const isSkill = file === "SKILL.md";
    const gated = await gateFile(options, `${root}/${file}`, isSkill ? plannedSkillText(content, { ...item, origin: item.path }) : content);
    if (gated.content === undefined) {
      refusals.push({ file, ...gated.report });
      continue;
    }
    notes.push({ file, ...gated.report });
    files.set(file, planned(file, isSkill ? withInstalledHash(withFullOrigin(gated.content, item)) : gated.content));
  }
  if (refusals.length > 0) {
    const { reason = "refused by the security gate", security } = joinReports(refusals);
    return { ...unit, source: { state: "withheld", status: "refused", reason, ...(security === undefined ? {} : { security }) } };
  }
  if (!files.has(CHANGELOG_FILE)) {
    // `keryx skills verify` and `learn` need one.
    files.set(CHANGELOG_FILE, planned(CHANGELOG_FILE, changelogFor(item)));
    optional.add(CHANGELOG_FILE);
  }
  return { ...unit, source: { state: "present", files, ...joinReports(notes) } };
}

/**
 * The gated SKILL.md, whose Origin is the path within the source, with the
 * address of the source put before that. The address is the user's own `--from`
 * and never went through the gate, which would take `git@host` for an e-mail
 * address; a user name in it other than `git` is masked.
 */
function withFullOrigin(gated: string, { origin, path: within }: SourcePackage): string {
  const gatedPath = importHeaderValue(gated, "Origin");
  if (gatedPath === undefined || !origin.endsWith(within)) return gated;
  const address = origin.slice(0, -within.length);
  return replaceImportHeaderValue(gated, "Origin", `${isRemoteOrigin(origin) ? maskUserInfo(address) : address}${gatedPath}`);
}

/**
 * Undated, so the same source gives the same bytes. A recorded changelog is
 * recognised by the hash of this text: changing a word of it, its `Version`
 * included, makes every one written before look like the source's own.
 */
function changelogFor(item: SourcePackage): string {
  return `# ${item.name} Skill Changelog

Version: 0.1.0

- Source: installed by \`keryx skills overlay\`.
- Module: \`${item.module}\`.
- Target: \`${item.name}\`.
`;
}

async function planRule(options: SyncOverlayOptions, item: SourceRule): Promise<SourceSide> {
  const target = projectRulePathFor(item.ref);
  const { content, report } = await gateFile(options, target, item.content);
  if (content === undefined) {
    return { state: "withheld", status: "refused", ...report, reason: report.reason ?? "refused by the security gate" };
  }
  return { state: "present", files: new Map([[target, planned(target, content)]]), ...report };
}
