/**
 * `keryx skills overlay install|update`: a team's whole set of project skills
 * and rules, installed from a directory or a repository and kept up to date
 * against the record in `.metaproject/project-skills/overlay.json`.
 *
 * Everything is read, gated and checked for containment before the first write.
 * The record is saved after each package and rule, so it never claims a file
 * that was not written, and a run that stopped half way can be run again.
 */
import path from "node:path";
import { writeContained } from "../lib/contained-write";
import { pathExists, withFileLock } from "../lib/fs";
import { commandArgOr } from "../lib/terminal-safe";
import { loadOverlayRecord, OVERLAY_LAYOUTS, OVERLAY_RECORD_PATH, OverlayRecordError, type OverlayLayout, type OverlayRecord } from "./copy-state";
import {
  applyPackage,
  applyRules,
  decideUnits,
  folded,
  readIfPresent,
  refuseBlocked,
  refuseUncontained,
  respelling,
  type DecidedUnits,
  type RecordWriter,
} from "./overlay-apply";
import type { UnitDecision } from "./overlay-decide";
import { OverlayError } from "./overlay-error";
import { movedRulePath, planUnits, withheldPackage, withheldRule } from "./overlay-plan";
import { checkedInnerPath, overlaySourceId, readOverlaySource, type OverlaySource } from "./overlay-source";
import type { OverlayPackageRow, OverlayResult, SyncOverlayOptions } from "./overlay-types";
import { projectRulePathFor } from "./project-rules";
import { PROJECT_SKILLS_MANIFEST_PATH, projectSkillKey } from "./project-skills";
import { canonicalRuleReference } from "./rule-references";

export { OverlayError } from "./overlay-error";

export type { OverlayPackageRow, OverlayResult, OverlayRowStatus, OverlayRuleRow, SyncOverlayOptions } from "./overlay-types";

const LOCK_PATH = ".metaproject/data/gdskills/overlay.lock";

export async function syncOverlay(options: SyncOverlayOptions): Promise<OverlayResult> {
  const { projectRoot } = options;
  await requireMetaproject(projectRoot);
  const request = sourceRequest(options, await recordOrRefuse(projectRoot));
  const source = await readOverlaySource({ projectRoot, ...request, tempRoot: options.tempRoot });
  // Decided from the record and the disk as they are under the lock, so two runs cannot interleave.
  const decideAndApply = async (): Promise<OverlayResult> => {
    const record = await recordOrRefuse(projectRoot);
    if (JSON.stringify(sourceRequest(options, record)) !== JSON.stringify(request)) {
      throw new OverlayError("the installed overlay changed while the source was read; run the command again.", 2);
    }
    const moveCommand = moveCommandFor({ inner: request.path, ref: options.ref });
    const respelled = (recorded: string, wanted: readonly string[]) => respelling(projectRoot, recorded, wanted);
    const units = await decideUnits(options, await planUnits(options, { source, record, respelled }));
    const decided = { source, units, layout: request.layout, moveCommand };
    refuseEmpty(decided);
    refuseReorganisedSource(decided);
    await refuseBlocked(projectRoot, units);
    return apply(options, { source, record, units });
  };
  if (options.dryRun === true) return decideAndApply();
  // A sibling name: the lock itself is a directory while another run holds it.
  await refuseUncontained(projectRoot, [`${LOCK_PATH}.probe`]);
  return withFileLock(path.join(projectRoot, LOCK_PATH), decideAndApply);
}

type Reorganised = {
  source: OverlaySource;
  units: DecidedUnits;
  /** The recorded layout, when this run reads that one alone. */
  layout: OverlayLayout | undefined;
  moveCommand: string;
};

const removes = ({ plan }: { plan?: { decision: UnitDecision } }): boolean => plan?.decision.action === "remove";

/**
 * Nothing was read, and nothing installed is waiting for an entry that could
 * not be: a mistyped source, not an emptied one. A run of the recorded layout
 * goes on when all it does is keep what was edited and remove what is marked
 * deprecated there.
 */
function refuseEmpty({ source, units, layout, moveCommand }: Reorganised): void {
  if (source.packages.length + source.rules.length > 0) return;
  const all = [...units.packages, ...units.rules];
  if (all.some(({ unit }) => unit.source.state === "withheld")) return;
  const explained = source.deprecated.length > 0 || all.some(({ plan }) => plan?.decision.action === "orphaned");
  const loses = units.rules.some(removes) || units.packages.some((entry) => removes(entry) && !isDeprecated(source, entry.unit));
  if (layout !== undefined && explained && !loses) return;
  const unread = source.skipped.map((entry) => `${entry.path} (${entry.reason})`).join(", ");
  const notRead = unread === "" ? "" : ` that are read; not read: ${unread}`;
  if (layout === undefined) {
    throw new OverlayError(`nothing to install: the source has no skill packages and no rules in any layout${notRead}.`, 2);
  }
  const presentLayouts = [...new Set((source.elsewhere ?? []).map((entry) => `${entry.layout}/`))].join(" and ");
  throw new OverlayError(
    `nothing to install: the overlay was installed from the source's ${layout}/ layout, which has no skill packages ` +
      `and no rules any more${notRead}. Nothing was removed.` +
      (presentLayouts === "" ? "" : ` The source now has ${presentLayouts}; to read that, run \`${moveCommand}\`.`),
    2,
  );
}

type LostUnit = {
  shown: string;
  /** What another layout would have it under. */
  name: string;
  /** This run removes it from the project; not when it was edited or is gone there already. */
  removed: boolean;
};

const isDeprecated = (source: OverlaySource, { module, name }: { module: string; name: string }): boolean =>
  source.deprecated.some((entry) => entry.name === name && (entry.module === undefined || entry.module === module));

/** This run brings the unit into the project: one that is refused, or `local`, is no new place of a lost one. */
const arrives = ({ unit, plan }: { unit: { recorded?: unknown }; plan?: { decision: UnitDecision } }): boolean =>
  unit.recorded === undefined && plan !== undefined && plan.decision.action !== "local";

/** The installed units the source no longer has: neither dropped on purpose nor there under another module or spelling. */
function lostUnits(source: OverlaySource, units: DecidedUnits): Record<"packages" | "rules", LostUnit[]> {
  const changedModule = new Set(units.packages.filter(arrives).map(({ unit }) => unit.name));
  const newRules = new Set(units.rules.filter(arrives).map(({ unit }) => folded(unit.ref)));
  return {
    packages: units.packages
      .filter(({ unit }) => unit.source.state === "absent" && !isDeprecated(source, unit) && !changedModule.has(unit.name))
      .map((entry) => ({ shown: projectSkillKey(entry.unit), name: entry.unit.name, removed: removes(entry) })),
    rules: units.rules
      .filter(({ unit }) => unit.source.state === "absent" && !newRules.has(folded(unit.ref)))
      .map((entry) => ({ shown: `rule ${entry.unit.ref}`, name: canonicalRuleReference(entry.unit.ref), removed: removes(entry) })),
  };
}

/**
 * Stop a run that would remove installed, unedited units the source did not
 * drop but moved to a layout this run does not read. It moved them when that
 * layout has one of the same name, or when the recorded one has lost every
 * installed unit of the kind and the other holds any: they may be renamed too.
 */
function refuseReorganisedSource({ source, units, layout, moveCommand }: Reorganised): void {
  if (layout === undefined) return;
  const lost = lostUnits(source, units);
  const holders = (source.elsewhere ?? []).filter(({ kind, unitNames }) => {
    const atRisk = lost[kind].filter((unit) => unit.removed);
    const installed = units[kind].filter(({ unit }) => unit.recorded !== undefined).length;
    return atRisk.length > 0 && (lost[kind].length === installed || atRisk.some(({ name }) => unitNames.has(name)));
  });
  if (holders.length === 0) return;
  const kinds = new Set(holders.map((entry) => entry.kind));
  const shown = [...kinds].flatMap((kind) => lost[kind].map((unit) => unit.shown)).join(", ");
  const held = holders
    .map((entry) => `${entry.kind === "packages" ? "skill packages" : "rules"} in ${entry.path}/ (the ${entry.layout}/ layout)`)
    .join(" and ");
  throw new OverlayError(
    `the source was reorganised: the overlay was installed from its ${layout}/ layout, which no longer has ${shown}. ` +
      `The source now has ${held}. Nothing was removed. To choose the layout again, run \`${moveCommand}\`. ` +
      `It reads the first of ${OVERLAY_LAYOUTS.map((name) => `${name}/`).join(", ")} that has something to read and removes what that one ` +
      "does not have, so put a source split between two layouts into one first, and try --dry-run.",
    2,
  );
}

/** The command that reads the recorded source at `inner` and chooses the layout there again; `ref` is the one asked for. */
function moveCommandFor({ inner, ref }: { inner: string | undefined; ref: string | undefined }): string {
  const at = inner === undefined ? "." : commandArgOr(inner, "<dir>");
  return `keryx skills overlay update --path ${at}${ref === undefined ? "" : ` --ref ${commandArgOr(ref, "<ref>")}`}`;
}

async function requireMetaproject(projectRoot: string): Promise<void> {
  if (!(await pathExists(path.join(projectRoot, ".metaproject")))) {
    throw new OverlayError("Metaproject is not initialized. Run: keryx init", 2);
  }
  // A registry that does not parse would be read as empty and then overwritten.
  const text = await readIfPresent(path.join(projectRoot, PROJECT_SKILLS_MANIFEST_PATH));
  if (text === undefined) return;
  try {
    JSON.parse(text);
  } catch (error) {
    throw new OverlayError(`${PROJECT_SKILLS_MANIFEST_PATH} is not JSON; nothing was written.`, 2, { cause: error });
  }
}

async function recordOrRefuse(projectRoot: string): Promise<OverlayRecord | undefined> {
  try {
    return await loadOverlayRecord(projectRoot);
  } catch (error) {
    if (!(error instanceof OverlayRecordError)) throw error;
    throw new OverlayError(`${error.message}. Nothing was written.`, 2, { cause: error });
  }
}

type SourceRequest = {
  from: string;
  ref?: string | undefined;
  path?: string | undefined;
  /** The recorded layout, which only `update` leaves, for another source or an explicit `--path`. */
  layout?: OverlayLayout | undefined;
};

/** Which part of which source this run reads, from its options and the record. */
function sourceRequest(options: SyncOverlayOptions, record: OverlayRecord | undefined): SourceRequest {
  const { projectRoot, command, from, ref } = options;
  const inner = options.path === undefined ? undefined : checkedInnerPath(options.path);
  if (command === "install") {
    if (from === undefined) throw new OverlayError("install needs --from <dir|git-url>.");
    if (record !== undefined) refuseMove(record, { source: overlaySourceId(projectRoot, from), inner, ref });
    return { from, ref: ref ?? record?.ref, path: inner, layout: record?.layout };
  }
  if (record === undefined) {
    throw new OverlayError("no overlay is installed; run `keryx skills overlay install --from <dir|git-url>`.");
  }
  // The recorded ref and path belong to the recorded source, not to another one.
  const same = from === undefined || overlaySourceId(projectRoot, from) === record.source;
  const stays = same && options.path === undefined;
  return {
    from: from ?? record.source,
    ref: ref ?? (same ? record.ref : undefined),
    path: stays ? record.path : inner,
    layout: stays ? record.layout : undefined,
  };
}

/** `install` never moves an installed overlay; the refusal names the command that does. */
function refuseMove(
  record: OverlayRecord,
  { source, inner, ref }: { source: string; inner: string | undefined; ref: string | undefined },
): void {
  const installed = `${record.source}${record.path === undefined ? "" : `, path ${record.path}`}`;
  if (source !== record.source) {
    throw new OverlayError(
      `an overlay from another source is installed (${installed}). ` +
        "To move to this one run `keryx skills overlay update --from <source>`.",
    );
  }
  if (inner !== record.path) {
    throw new OverlayError(
      `an overlay from another directory of this source is installed (${installed}). ` +
        `To move to ${inner === undefined ? "the source's root" : "this one"} run \`${moveCommandFor({ inner, ref })}\`.`,
    );
  }
}

/**
 * The layout to record. None while an installed package or rule is kept for an
 * entry of a layout that was passed over: read alone from now on, the chosen
 * one would count it as dropped.
 */
function settledLayout(source: OverlaySource, record: OverlayRecord | undefined): OverlayLayout | undefined {
  const packages = new Set(source.packages.map(projectSkillKey));
  const rules = new Set(source.rules.map((rule) => projectRulePathFor(rule.ref)));
  const waiting =
    record?.packages.some((entry) => !packages.has(projectSkillKey(entry)) && withheldPackage(source, entry)?.passedOver === true) === true ||
    record?.rules.some((entry) => !rules.has(movedRulePath(entry.path) ?? entry.path) && withheldRule(source, entry)?.passedOver === true) === true;
  return waiting ? undefined : source.layout;
}

function recordWriter(options: SyncOverlayOptions, source: OverlaySource, record: OverlayRecord | undefined): RecordWriter {
  const packages = new Map((record?.packages ?? []).map((entry) => [projectSkillKey(entry), entry]));
  const rules = new Map((record?.rules ?? []).map((entry) => [entry.path, entry]));
  const layout = settledLayout(source, record);
  let saved = record === undefined ? undefined : `${JSON.stringify(record, null, 2)}\n`;
  const save = async (evenEmpty = false): Promise<void> => {
    if (options.dryRun === true) return;
    if (saved === undefined && packages.size + rules.size === 0 && !evenEmpty) return;
    const next: OverlayRecord = {
      schemaVersion: 1,
      source: source.source,
      ...(source.ref === undefined ? {} : { ref: source.ref }),
      ...(source.commit === undefined ? {} : { commit: source.commit }),
      ...(source.path === undefined ? {} : { path: source.path }),
      ...(layout === undefined ? {} : { layout }),
      packages: [...packages.values()].sort((a, b) => projectSkillKey(a).localeCompare(projectSkillKey(b))),
      rules: [...rules.values()].sort((a, b) => a.path.localeCompare(b.path)),
    };
    const text = `${JSON.stringify(next, null, 2)}\n`;
    if (text === saved) return;
    await writeContained(options.projectRoot, OVERLAY_RECORD_PATH, text);
    saved = text;
  };
  return { packages, rules, save };
}

type ApplyInput = { source: OverlaySource; record: OverlayRecord | undefined; units: DecidedUnits };

async function apply(options: SyncOverlayOptions, { source, record, units }: ApplyInput): Promise<OverlayResult> {
  const writer = recordWriter(options, source, record);
  const packages: OverlayPackageRow[] = [];
  for (const unit of units.packages) {
    packages.push(await applyPackage(options, unit, writer));
    await writer.save();
  }
  const rules = await applyRules(options, units.rules, writer);
  const refusals = [...packages, ...rules].filter((row) => row.status === "refused" || row.status === "would-refuse");
  // A `local` package needs the record for a later `update --force`; a run that refused everything installed no overlay.
  await writer.save(refusals.length < packages.length + rules.length);
  return {
    schemaVersion: 1,
    outcome: refusals.length > 0 ? "refused" : "ok",
    command: options.command,
    dryRun: options.dryRun === true,
    force: options.force === true,
    source: source.source,
    ...(source.ref === undefined ? {} : { ref: source.ref }),
    ...(source.commit === undefined ? {} : { commit: source.commit }),
    ...(source.path === undefined ? {} : { path: source.path }),
    packages,
    rules,
    skipped: source.skipped,
  };
}
