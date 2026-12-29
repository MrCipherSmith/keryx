import { lstat, readFile, readlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { hasNestedPackageJson } from "../stack/detect";
import path from "node:path";
import { packageAssetRoot } from "../lib/package-assets";
import { pathExists } from "../lib/fs";
import { ContainedWriteError, mkdirContained, writeContained } from "../lib/contained-write";
import { CONTRACTS, contractPath } from "./contracts";
import { preserveBeforeReplace, readKnownHashes, sha256Bytes, writeHashRecord } from "./install-backups";
import { openServiceBackups, type ServiceBackupSession } from "./service-backups";
import { openSkillBackups, readBundledFiles, replaceInstalledDirectory, type SkillBackupSession } from "./install-skill-backups";
import {
  type GdskillsProfile,
  getBundledSkillsForProfile,
  renderBundledSkill,
  renderGdskillsCatalog,
  renderGdskillsManifest,
} from "./catalog";
import {
  bundledSkillSourcePath,
  CORE_CLEANUP_ENTRIES,
  errorCodeOf,
  isErrnoException,
  isMissingPathError,
  keptPackCopiesWarning,
  migrateMovedRuleOverrides,
  movedRuleNotice,
  normalizeRetiredRuleContent,
  movedRuleOverrideMessage,
  type ProjectOverrideOutcome,
  removeStaleRuntimeBuilds,
  removeUnmodifiedRetiredRules,
  retiredRuleWarning,
  staleRuntimeBuildMessage,
  staleRuntimeBuildSeverity,
} from "./guarded-fs-ops";
import {
  metaprojectRelative,
  PROJECT_SKILL_REPORTS_DIR,
  PROJECT_SKILLS_CATALOG_END,
  PROJECT_SKILLS_CATALOG_PATH,
  PROJECT_SKILLS_CATALOG_START,
  PROJECT_SKILLS_DIR,
} from "./project-skills";
import { migrateMovedRuleRegistry, type MovedRegistryEntry } from "./project-rules";
import { movedToPackId, type RetiredRuleEntry, type RetiredRuleOutcome } from "./retired-rules";
import { isKeryxRuleLayer, KERYX_RULE_LAYERS, type KeryxRuleLayer } from "./rule-references";
import {
  bundledPackRulesPath,
  bundledStackPackProblems,
  bundledStacksSourcePath,
  detectStackPacks,
  STACK_RULES_LAYER_DIR,
  stackPackComponent,
} from "./stack-rules-install";

/**
 * `mkdirContained`, but a containment refusal becomes a warning string
 * instead of a thrown `ContainedWriteError` — matching
 * `checkInstallDestination`'s posture: a directory keryx cannot safely
 * create (an escaping symlink or cycle anywhere on the path, a dangling
 * link, a non-directory in the way) is reported and simply not created,
 * rather than aborting the whole install (R1-F1).
 */
async function mkdirContainedOrWarn(metaprojectRoot: string, target: string): Promise<string | null> {
  const rel = path.relative(metaprojectRoot, target);
  try {
    await mkdirContained(metaprojectRoot, rel);
    return null;
  } catch (error) {
    if (error instanceof ContainedWriteError) {
      return `${rel} was not created because ${error.message}`;
    }
    throw error;
  }
}

export type InstallGdskillsResult = {
  profile: GdskillsProfile;
  installedSkills: number;
  skillsRoot: string;
  catalogPath: string;
  manifestPath: string;
  /**
   * Things the operator has to act on, same convention as `createProjectSkill`'s
   * result (`src/gdskills/project-skills.ts`): plain strings a caller prints
   * under a "Warnings:" heading. Every entry names a file keryx would have
   * cleaned up or written and did NOT — a retired rule kept because it was
   * modified, oversized or unreadable (see `retired-rules.ts`), a stale
   * per-runtime build kept because it is a symlink or its `unlink` failed, a
   * directory left unswept, an install destination skipped because it is not a
   * plain directory (see `checkInstallDestination`) — so each one leaves
   * something to do by hand.
   */
  warnings: string[];
  /**
   * Informational outcomes: work that succeeded exactly as designed, chiefly
   * the per-runtime builds `removeStaleRuntimeBuilds` deleted. Reported so no
   * file leaves a project's tree without the operator being told, but kept out
   * of `warnings` because nothing is wrong and nothing is owed: the release
   * that retired the identical-copy builds removes ~88 of them on a project's
   * first `keryx update`, and 88 lines under "Warnings" for a clean sweep
   * teaches an operator to skip the heading that matters.
   */
  notices: string[];
};

export type InstallGdskillsOptions = {
  createDataDirs?: boolean;
  /** The caller's session for files outside `skills/gdskills/`; the caller finishes it and prints its warnings. */
  serviceBackups?: ServiceBackupSession;
  /** Test seam: passed through to `installBundledRules`. */
  ruleSeams?: InstallBundledRulesSeams;
};

export async function installGdskills(
  metaprojectRoot: string,
  profile: GdskillsProfile,
  options: InstallGdskillsOptions = {},
): Promise<InstallGdskillsResult> {
  const skills = getBundledSkillsForProfile(profile);
  const skillsRoot = path.join(metaprojectRoot, "skills", "gdskills");
  const dataRoot = path.join(metaprojectRoot, "data", "gdskills");
  const coreRoot = path.join(metaprojectRoot, "core", "gdskills");
  const contractsRoot = path.join(coreRoot, "contracts");
  const projectSkillsRoot = path.join(metaprojectRoot, metaprojectRelative(PROJECT_SKILLS_DIR));

  const skippedDestinationWarnings: string[] = [];

  // R1-F1: each scaffold directory is containment-checked individually,
  // never as one `Promise.all` — a single escaping symlink anywhere used to
  // be either silently followed (the vulnerability) or, naively routed
  // through `mkdirContained` in a batch, would abort the WHOLE install with
  // an uncaught exception the first time any one of them refused. Neither is
  // right: a directory keryx cannot safely create is reported as a warning
  // and simply not created, the same posture `checkInstallDestination`
  // already takes for a write target, and the rest of the install proceeds.
  // `skillsRoot` and `contractsRoot` are deliberately NOT pre-created here:
  // every write beneath them re-validates full-path containment on its own
  // (the per-skill loop's own `mkdirContained` below, and `installContracts`'s
  // `checkInstallDestination` + `writeContained`, which creates its own
  // parent directories) — pre-creating them here would only add a second,
  // redundant place this could silently diverge from those checks.
  for (const dir of [
    path.join(metaprojectRoot, "jobs"),
    path.join(metaprojectRoot, "modules"),
    projectSkillsRoot,
    ...(options.createDataDirs === false ? [] : [
      path.join(dataRoot, "artifacts"),
      path.join(metaprojectRoot, metaprojectRelative(PROJECT_SKILL_REPORTS_DIR)),
      path.join(dataRoot, "proposals"),
    ]),
  ]) {
    const warning = await mkdirContainedOrWarn(metaprojectRoot, dir);
    if (warning) skippedDestinationWarnings.push(warning);
  }
  let installedSkills = 0;
  const projectRoot = path.dirname(metaprojectRoot);
  const backups = await openSkillBackups(projectRoot);
  const serviceBackups = options.serviceBackups ?? await openServiceBackups(projectRoot);

  for (const skillEntry of skills) {
    const skillDir = path.join(skillsRoot, skillEntry.category, skillEntry.name);
    const relSkillDir = path.relative(metaprojectRoot, skillDir);
    const destination = await checkInstallDestination(skillDir, relSkillDir);
    if (!destination.usable) {
      skippedDestinationWarnings.push(destination.warning);
      continue;
    }
    // mkdirContainedOrWarn walks metaprojectRoot -> relSkillDir segment by
    // segment, refusing an escaping symlink anywhere on the path (R1-F1) —
    // the gap `checkInstallDestination` above does not close, since it only
    // lstats the FINAL component (a symlinked CATEGORY directory, for
    // example, leaves `skillDir` itself lstat-ing as a plain directory
    // reached THROUGH the link).
    const mkdirWarning = await mkdirContainedOrWarn(metaprojectRoot, skillDir);
    if (mkdirWarning) {
      skippedDestinationWarnings.push(mkdirWarning);
      continue;
    }
    const bundledSkillPath = bundledSkillSourcePath(skillEntry.category, skillEntry.name);
    const skillPath = `${skillEntry.category}/${skillEntry.name}`;
    if (existsSync(bundledSkillPath)) {
      // Known, pre-existing, and NOT addressed here: if `skillDir` is a symlink
      // (a relocated or shared skill directory), `fs.cp` on Linux refuses to
      // overwrite a non-directory with a directory — `ERR_FS_CP_DIR_TO_NON_DIR`
      // / `EISDIR` — and the rejection aborts the whole install, including the
      // sweep and rule cleanup below. macOS's `cp` accepts the same call, so the
      // difference only shows on Linux (it surfaced as a CI-only failure in flow
      // 257 T24). Changing the copy strategy is out of that flow's scope; this
      // note exists so the next person does not rediscover it from a CI log.
      //
      // `cp` itself has no containment primitive to route through (it copies a
      // whole directory tree, not a single file). The `mkdirContained` just
      // above already confirmed `skillDir` resolves inside `metaprojectRoot`
      // with no escaping symlink anywhere on the way — belt-and-braces, not
      // gap-free (a symlink swapped in between the two calls is not caught),
      // the same narrowing every other TOCTOU note in this file accepts.
      const files = await readBundledFiles(bundledSkillPath);
      const kept = await backups.preserve(skillPath, files);
      await replaceInstalledDirectory({ source: bundledSkillPath, target: skillDir, files, kept });
    } else {
      const rendered = renderBundledSkill(skillEntry);
      const kept = await backups.preserve(skillPath, new Map([["SKILL.md", Buffer.from(rendered)]]));
      if (!kept.has("SKILL.md")) await writeContained(metaprojectRoot, path.join(relSkillDir, "SKILL.md"), rendered);
    }
    installedSkills += 1;
  }

  const staleBuildOutcomes = await removeStaleRuntimeBuilds(skillsRoot);
  const sharedWarning = await installBundledSharedSkills(skillsRoot, metaprojectRoot, backups);
  skippedDestinationWarnings.push(...await backups.finish());
  if (sharedWarning !== null) {
    skippedDestinationWarnings.push(sharedWarning);
  }
  const rulesInstall = await installBundledRules(metaprojectRoot, options.ruleSeams, serviceBackups);
  if (rulesInstall.warning !== null) {
    skippedDestinationWarnings.push(rulesInstall.warning);
  }
  const retiredRuleOutcomes = rulesInstall.outcomes;

  const catalogPath = path.join(metaprojectRoot, metaprojectRelative(PROJECT_SKILLS_CATALOG_PATH));
  await writeContained(
    metaprojectRoot,
    path.relative(metaprojectRoot, catalogPath),
    await preserveProjectSkillsSection(catalogPath, renderGdskillsCatalog(profile)),
  );

  const manifestPath = path.join(metaprojectRoot, "modules", "gdskills.md");
  const manifestText = renderGdskillsManifest(profile);
  if (await serviceBackups.prepare("modules/gdskills.md", manifestText)) {
    await writeContained(metaprojectRoot, path.relative(metaprojectRoot, manifestPath), manifestText);
  }

  skippedDestinationWarnings.push(...await installContracts(contractsRoot, metaprojectRoot, serviceBackups));
  if (options.serviceBackups === undefined) skippedDestinationWarnings.push(...await serviceBackups.finish());

  // Every stale-build outcome is reported, removals included — but a removal
  // is the sweep working, so it goes to `notices` and only the outcomes that
  // left a file behind go to `warnings` (see `staleRuntimeBuildSeverity`).
  // Skipped install destinations lead: a skill that was never written is a
  // bigger fact about this install than a leftover the sweep could not clear.
  const warnings = [
    ...skippedDestinationWarnings,
    ...retiredRuleOutcomes
      .filter((outcome) => outcome.action !== "kept-pack-not-selected")
      .map((outcome) => retiredRuleWarning(outcome))
      .filter((warning): warning is string => warning !== null),
    ...[keptPackCopiesWarning(retiredRuleOutcomes)].filter((warning): warning is string => warning !== null),
    ...staleBuildOutcomes
      .filter((outcome) => staleRuntimeBuildSeverity(outcome) === "warning")
      .map((outcome) => staleRuntimeBuildMessage(outcome, projectRoot)),
  ];
  const overrideMessages = rulesInstall.overrideOutcomes.map(movedRuleOverrideMessage);
  warnings.push(...overrideMessages.filter((message) => message.kind === "warning").map((message) => message.text));
  const notices = [
    ...retiredRuleOutcomes.map(movedRuleNotice).filter((notice): notice is string => notice !== null),
    ...overrideMessages.filter((message) => message.kind === "notice").map((message) => message.text),
    ...rulesInstall.registryMoves.map((move) =>
      `the imported rule ${move.from} follows its move: \`skills update --rules\` now writes rules/project/${move.to}`),
    ...staleBuildOutcomes
      .filter((outcome) => staleRuntimeBuildSeverity(outcome) === "notice")
      .map((outcome) => staleRuntimeBuildMessage(outcome, projectRoot)),
  ];

  return {
    profile,
    installedSkills,
    skillsRoot,
    catalogPath,
    manifestPath,
    warnings,
    notices,
  };
}

async function installBundledSharedSkills(
  skillsRoot: string,
  metaprojectRoot: string,
  backups: SkillBackupSession,
): Promise<string | null> {
  const sharedSource = bundledSharedSourcePath();
  if (!existsSync(sharedSource)) {
    return null;
  }
  const sharedTarget = path.join(skillsRoot, "shared");
  const relSharedTarget = path.relative(metaprojectRoot, sharedTarget);
  const destination = await checkInstallDestination(sharedTarget, relSharedTarget);
  if (!destination.usable) {
    return destination.warning;
  }
  // See the identical note in installGdskills's per-skill loop:
  // mkdirContainedOrWarn confirms containment before the raw recursive `cp`,
  // refusing (with a warning, not a crash) rather than following an
  // escaping symlink.
  const mkdirWarning = await mkdirContainedOrWarn(metaprojectRoot, sharedTarget);
  if (mkdirWarning) {
    return mkdirWarning;
  }
  const files = await readBundledFiles(sharedSource);
  await replaceInstalledDirectory({ source: sharedSource, target: sharedTarget, files, kept: await backups.preserve("shared", files) });
  return null;
}

export type InstallDestinationCheck =
  | { usable: true }
  | { usable: false; warning: string };

/**
 * Decide whether an install target is a directory keryx may copy over, and
 * describe it in the result's `warnings` when it is not.
 *
 * A symlink at an install target is a real shape — a shared checkout, a
 * relocated tree, a skill kept under version control elsewhere — and the two
 * platforms disagreed about it in opposite, equally wrong directions. On Linux
 * `cp(dir, symlink, { recursive: true })` throws `ERR_FS_CP_DIR_TO_NON_DIR`
 * (EISDIR) out of `installGdskills`, so not one rule, contract or skill is
 * written: the whole install dies on one linked directory. On macOS the same
 * call *succeeds* by following the link and writing the bundled tree into
 * whatever directory it points at — silently overwriting files outside
 * `.metaproject` entirely. That divergence is why this never surfaced locally.
 *
 * Both are fixed by one rule, the same posture `removeUnmodifiedRetiredRules`
 * takes for a retired rule's name: `lstat`, never follow the link, and never
 * write through something that is not what we expected to find. A destination
 * that is not a plain directory is left exactly as it is, the operator is told
 * which path was skipped and what it is, and the rest of the install proceeds.
 *
 * `ENOENT` is the ordinary case (a fresh install), not a problem: nothing is
 * there, so the caller's `mkdir` will create it.
 */
export async function checkInstallDestination(
  destination: string,
  displayPath: string,
): Promise<InstallDestinationCheck> {
  let stats;
  try {
    stats = await lstat(destination);
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      return { usable: true };
    }
    return {
      usable: false,
      warning: `${displayPath} was not updated because it could not be inspected `
        + `(${isErrnoException(error) && error.code ? error.code : "UNKNOWN"}) — `
        + `check its permissions, then re-run the install`,
    };
  }

  if (stats.isDirectory()) {
    return { usable: true };
  }

  if (stats.isSymbolicLink()) {
    // `readlink` is only for the message. If it fails the skip still stands —
    // the decision was already made by `lstat`, which never followed the link.
    const linkTarget = await readlink(destination).catch(() => null);
    const where = linkTarget === null ? "" : ` (-> ${linkTarget})`;
    return {
      usable: false,
      warning: `${displayPath} was not updated because it is a symlink${where}; keryx will not write `
        + `through it — replace it with a real directory to let keryx manage it, or update whatever `
        + `the link points at yourself`,
    };
  }

  return {
    usable: false,
    warning: `${displayPath} was not updated because it is not a directory (a regular file, FIFO, or `
      + `similar); keryx will not overwrite it — delete or rename it, then re-run the install`,
  };
}

/**
 * Copy every bundled rule layer (`rules/core`, `rules/process`,
 * `rules/activity` — ADR-0001 D1) over the project's installed copy, saving an
 * edited file first (`service-backups.ts`), and the
 * rules of every stack pack the project's detected stack selects over
 * `rules/stacks/<pack>/` (P4), then clean up any core rule this bundle no
 * longer ships there, whether it was retired or moved to another layer or a
 * pack (see `retired-rules.ts` for why a plain `cp` can't do that itself).
 *
 * A layer the bundle does not ship (no source directory) is skipped without
 * a word, so a new layer installs as soon as its first file ships (P5 added
 * `rules/activity/` that way).
 *
 * A moved rule's old copy is removed only when its new path is a regular file
 * in a plain layer directory; a layer that was refused or not shipped keeps
 * the old copy, with a warning (`kept-destination-missing`).
 *
 * Returns one `RetiredRuleOutcome` per retired- or moved-rule file name found
 * in `rules/core` (after every layer is copied — so a rule retired or moved in
 * this very release is caught on the run that retires it, not the next one,
 * and a moved rule's new path is already in place when its old copy goes). A
 * name absent from the target directory produces no outcome; that is the
 * steady state once every installation has caught up.
 *
 * If a layer directory is not a plain directory (`checkInstallDestination`),
 * that layer is neither copied nor cleaned: cleanup walks the same directory,
 * and reading or unlinking through a link the operator put there is the same
 * hazard as writing through it. The other layers still install.
 */
export type InstallBundledRulesSeams = {
  /** Test seam: where each layer's bundled source lives. */
  sourcePathFor?: (layer: KeryxRuleLayer) => string;
  /** Test seam: the retired and moved entries the core cleanup checks. */
  cleanupEntries?: readonly RetiredRuleEntry[];
  /** Test seam: the bundled `stacks/` directory. */
  stacksSourceRoot?: string;
  /** Test seam: the stack packs this project selects (default: stack detection on the project root). */
  selectStackPacks?: (projectRoot: string, stacksSourceRoot: string) => Promise<readonly string[]>;
};

export async function installBundledRules(
  metaprojectRoot: string,
  seams: InstallBundledRulesSeams = {},
  serviceBackups?: ServiceBackupSession,
): Promise<{
  outcomes: RetiredRuleOutcome[];
  overrideOutcomes: ProjectOverrideOutcome[];
  registryMoves: MovedRegistryEntry[];
  warning: string | null;
}> {
  const sourcePathFor = seams.sourcePathFor ?? bundledRulesSourcePath;
  const cleanupEntries = seams.cleanupEntries ?? CORE_CLEANUP_ENTRIES;
  const stacksSourceRoot = seams.stacksSourceRoot ?? bundledStacksSourcePath();
  const projectRoot = path.dirname(metaprojectRoot);
  const warnings: string[] = [];
  const backups = serviceBackups ?? await openServiceBackups(projectRoot);
  let coreTarget: string | null = null;
  for (const layer of KERYX_RULE_LAYERS) {
    const installed = await installBundledRuleLayer(metaprojectRoot, layer, sourcePathFor(layer), backups);
    if (installed.warning !== null) warnings.push(installed.warning);
    if (layer === "core") coreTarget = installed.target;
  }
  if (serviceBackups === undefined) warnings.push(...await backups.finish());
  // The language and framework layers (ADR-0001 D1): every pack the project's
  // stack selects. Since P4 they carry rows core used to ship, so they install
  // with the layers rather than only through `keryx skills install`.
  const selectedPacks = [...await (seams.selectStackPacks ?? detectStackPacks)(projectRoot, stacksSourceRoot)].sort();
  const bundleProblems = bundledStackPackProblems(stacksSourceRoot);
  warnings.push(...bundleProblems);
  const stackInstall = await installStackPackRules(metaprojectRoot, stacksSourceRoot, selectedPacks);
  warnings.push(...stackInstall.warnings);
  // A moved rule's new path is shipped when this bundle carries the file in
  // its layer or pack source; otherwise a kept old copy is the package's
  // fault, not the project's.
  const isDestinationShipped = (movedTo: string): boolean => {
    const pack = movedToPackId(movedTo);
    if (pack !== undefined) return existsSync(path.join(bundledPackRulesPath(stacksSourceRoot, pack), path.basename(movedTo)));
    const layer = movedTo.slice(0, movedTo.indexOf("/"));
    return isKeryxRuleLayer(layer) && existsSync(path.join(sourcePathFor(layer), path.basename(movedTo)));
  };
  // A rule moved to a pack this project's stack does not select keeps its old
  // core copy, reported with the command that installs the pack: a missed
  // detection must not delete a rule the project used (review M1).
  const isDestinationRequired = (movedTo: string): boolean => {
    const pack = movedToPackId(movedTo);
    return pack === undefined || selectedPacks.includes(pack);
  };
  // Every rule P4 moved into a pack is JS-family. With no JS stack selected and
  // no package.json within the depth detection walks, a missed JS stack is not
  // plausible, so an unmodified copy is removed rather than kept and reported
  // forever (RT2-3, R3-5).
  // A broken bundle selects nothing, so it decides nothing: keep (LS-3).
  const jsMissPlausible = bundleProblems.length > 0 || selectedPacks.includes("ts-js-node")
    || existsSync(path.join(projectRoot, "package.json")) || await hasNestedPackageJson(projectRoot);
  const isObsolete = (movedTo: string): boolean => movedToPackId(movedTo) !== undefined && !jsMissPlausible;
  // Cleanup runs after every layer and pack is in place, so a moved rule's
  // new path is installed before its old copy is removed.
  const outcomes = coreTarget === null
    ? []
    : await removeUnmodifiedRetiredRules(coreTarget, undefined, cleanupEntries, isDestinationShipped, isDestinationRequired, isObsolete);
  // A project's own version of a moved rule follows it to the new slot.
  const moves = cleanupEntries.filter((entry): entry is RetiredRuleEntry & { movedTo: string } => entry.movedTo !== undefined);
  const overrideOutcomes = await migrateMovedRuleOverrides(path.join(metaprojectRoot, "rules"), moves);
  // ...and so does its `skills import --rules` registry entry (review LS-2).
  const registryMoves = await migrateMovedRuleRegistry(projectRoot, moves, async (ref) =>
    (await lstat(path.join(metaprojectRoot, "rules", "project", ref)).catch(() => null)) !== null);
  warnings.push(...await staleClaudeRuleCopies(projectRoot, cleanupEntries));
  return {
    outcomes,
    overrideOutcomes,
    registryMoves,
    warning: warnings.length === 0 ? null : warnings.join("; "),
  };
}

/**
 * Copy each selected pack's bundled `rules/` over `rules/stacks/<pack>/`, with
 * the same containment checks as a layer. A pack directory that is not a plain
 * directory is skipped with a warning; the other packs still install. Files a
 * pack no longer selects keep whatever is installed: an explicit
 * `keryx skills install --with` may have put them there.
 */
async function installStackPackRules(
  metaprojectRoot: string,
  stacksSourceRoot: string,
  packs: readonly string[],
): Promise<{ warnings: string[] }> {
  const warnings: string[] = [];
  const toInstall = packs.filter((pack) => existsSync(bundledPackRulesPath(stacksSourceRoot, pack)));
  if (toInstall.length === 0) return { warnings };
  const stacksTarget = path.join(metaprojectRoot, "rules", STACK_RULES_LAYER_DIR);
  const root = await checkInstallDestination(stacksTarget, path.relative(metaprojectRoot, stacksTarget));
  if (!root.usable) return { warnings: [root.warning] };
  const projectRoot = path.dirname(metaprojectRoot);
  const known = await readKnownHashes(projectRoot, STACK_RULES_RECORD, `.metaproject/rules/${STACK_RULES_LAYER_DIR}/`);
  const record: Record<string, string> = { ...known.recorded };
  for (const pack of toInstall) {
    const target = path.join(stacksTarget, pack);
    const destination = await checkInstallDestination(target, path.relative(metaprojectRoot, target));
    if (!destination.usable) {
      warnings.push(destination.warning);
      continue;
    }
    const mkdirWarning = await mkdirContainedOrWarn(metaprojectRoot, target);
    if (mkdirWarning) {
      warnings.push(mkdirWarning);
      continue;
    }
    const source = bundledPackRulesPath(stacksSourceRoot, pack);
    const files = await readBundledFiles(source);
    const preserved = await preserveEditedStackRules(projectRoot, pack, files, known.all);
    warnings.push(...preserved.warnings);
    // See the note in installGdskills's per-skill loop: containment is
    // confirmed by mkdirContainedOrWarn before the recursive copy.
    await replaceInstalledDirectory({ source, target, files, kept: preserved.kept });
    // A rule left as it is keeps its old record entry, so it is seen as differing again.
    for (const [file, bytes] of files) {
      if (!preserved.kept.has(file)) record[stackRuleRel(pack, file)] = sha256Bytes(bytes);
    }
  }
  const recordError = await writeHashRecord(projectRoot, STACK_RULES_RECORD, record);
  if (recordError !== null) {
    warnings.push(`${STACK_RULES_RECORD} could not be written (${recordError}); the next \`keryx update\` cannot tell an edited stack rule from an older keryx version of it`);
  }
  return { warnings };
}

/**
 * A `keryx skills install --target claude` before ADR-0001 P4 copied each
 * moved rule flat into `.claude/rules/<file>`; Claude still auto-loads it, with
 * the rows P4 moved elsewhere, beside (or instead of) the new
 * `.claude/rules/<pack>-<file>`. The manifest install-state records it, so it
 * is reported, never deleted here (review LS-7).
 */
async function staleClaudeRuleCopies(projectRoot: string, entries: readonly RetiredRuleEntry[]): Promise<string[]> {
  const warnings: string[] = [];
  for (const entry of entries) {
    const pack = entry.movedTo === undefined ? undefined : movedToPackId(entry.movedTo);
    if (pack === undefined) continue;
    const rel = `.claude/rules/${entry.fileName}`;
    const stats = await lstat(path.join(projectRoot, rel)).catch(() => undefined);
    if (stats === undefined || !stats.isFile() || stats.size > (entry.largestShippedBytes ?? Number.POSITIVE_INFINITY) * 4) continue;
    // Only a copy of a version keryx shipped: a project's own rule that happens
    // to share the name is not keryx's to report (N-5).
    const content = await readFile(path.join(projectRoot, rel)).catch(() => undefined);
    if (content === undefined) continue;
    const hash = createHash("sha256").update(normalizeRetiredRuleContent(content)).digest("hex");
    if (!entry.shippedSha256.includes(hash)) continue;
    warnings.push(
      `${rel} is a copy of a core rule from before keryx moved it to the ${pack} stack pack; Claude still `
        + `loads it, with rows keryx has since moved — delete it, and if the project uses ${pack} run `
        + `\`keryx skills install --profile core --target claude --with ${stackPackComponent(pack)}\` to get .claude/rules/${pack}-${entry.fileName}`,
    );
  }
  return warnings;
}

/**
 * What keryx itself wrote under `rules/stacks/`, so `keryx update` can tell a
 * hand edit there from an older keryx version of the same file (review R-3).
 */
const STACK_RULES_RECORD = ".metaproject/data/gdskills/stack-rules-installed.json";
/** Where a hand-edited stack rule is saved before `keryx update` replaces it. */
const STACK_RULE_BACKUPS = ".metaproject/data/gdskills/stack-rule-backups";

const stackRuleRel = (pack: string, file: string): string => `.metaproject/rules/${STACK_RULES_LAYER_DIR}/${pack}/${file}`;

/**
 * Save every installed rule of `pack` that differs both from the bundled copy
 * and from every version keryx is known to have written there — a hand edit —
 * before the force-copy replaces it, and say where it went. One that cannot be
 * saved is in `kept`: it must not be written. Edits belong in
 * `rules/project/stacks/<pack>/`, which replaces the pack's copy.
 */
async function preserveEditedStackRules(
  projectRoot: string,
  pack: string,
  files: ReadonlyMap<string, Uint8Array>,
  known: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<{ warnings: string[]; kept: Set<string> }> {
  const warnings: string[] = [];
  const kept = new Set<string>();
  for (const [file, incoming] of files) {
    const rel = stackRuleRel(pack, file);
    const shown = rel.slice(".metaproject/".length);
    const hint = `carry your edits into rules/project/${STACK_RULES_LAYER_DIR}/${pack}/${file}, which keryx reads in place of the pack's copy`;
    const outcome = await preserveBeforeReplace(projectRoot, {
      rel,
      backup: `${STACK_RULE_BACKUPS}/${pack}/${file}`,
      incoming,
      known: known.get(rel),
    });
    if (outcome.status === "failed" || outcome.status === "unreadable") {
      kept.add(file);
      const why = outcome.status === "unreadable"
        ? `it could not be read to be saved (${outcome.code})`
        : `it differs from every version keryx installed there, and saving it to ${outcome.backup} failed (${outcome.code})`;
      warnings.push(`${shown} was not updated: ${why}; it is left as it is, and the next \`keryx update\` tries again — ${hint}`);
    }
    if (outcome.status === "saved") {
      warnings.push(
        `${shown} differed from every version keryx installed there and was replaced by keryx's copy; `
          + `your version is saved at ${outcome.backup} — ${hint}`,
      );
    }
  }
  return { warnings, kept };
}

/**
 * Copy one layer. `target` is the installed directory when it is safe to clean
 * (it exists as a plain directory keryx just wrote), `null` when the layer was
 * skipped or refused.
 */
async function installBundledRuleLayer(
  metaprojectRoot: string,
  layer: KeryxRuleLayer,
  rulesSource: string,
  backups: ServiceBackupSession,
): Promise<{ target: string | null; warning: string | null }> {
  const rulesTarget = path.join(metaprojectRoot, "rules", layer);
  if (!existsSync(rulesSource)) {
    return { target: null, warning: null };
  }
  const relRulesTarget = path.relative(metaprojectRoot, rulesTarget);
  const destination = await checkInstallDestination(rulesTarget, relRulesTarget);
  if (!destination.usable) {
    return { target: null, warning: destination.warning };
  }
  // See the identical note in installGdskills's per-skill loop:
  // mkdirContainedOrWarn confirms containment before the raw recursive `cp`,
  // refusing (with a warning, not a crash) rather than following an
  // escaping symlink.
  const mkdirWarning = await mkdirContainedOrWarn(metaprojectRoot, rulesTarget);
  if (mkdirWarning) {
    return { target: null, warning: mkdirWarning };
  }
  const files = await readBundledFiles(rulesSource);
  const kept = new Set<string>();
  for (const [file, bytes] of files) {
    if (!(await backups.prepare(`rules/${layer}/${file}`, bytes))) kept.add(file);
  }
  await replaceInstalledDirectory({ source: rulesSource, target: rulesTarget, files, kept });
  return { target: rulesTarget, warning: null };
}

async function preserveProjectSkillsSection(catalogPath: string, nextCatalog: string): Promise<string> {
  if (!(await pathExists(catalogPath))) {
    return nextCatalog;
  }

  const current = await readFile(catalogPath, "utf8");
  const start = PROJECT_SKILLS_CATALOG_START;
  const end = PROJECT_SKILLS_CATALOG_END;
  const startIndex = current.indexOf(start);
  const endIndex = current.indexOf(end);
  if (startIndex === -1 || endIndex <= startIndex) {
    return nextCatalog;
  }

  const section = current.slice(startIndex, endIndex + end.length);
  return `${nextCatalog.trimEnd()}\n\n${section}\n`;
}

/**
 * Mirror every registered contract into `.metaproject/core/gdskills/contracts/`.
 *
 * Derived from `CONTRACTS` rather than from a second hand-written list. The list
 * that used to live here named five files while the registry named five, and the
 * job-orchestrator state schema was in neither — so it could not be validated
 * and was not installed. Deriving means adding a contract to the registry
 * installs it, with no way to add one and forget this.
 *
 * A contract that declares `sourcePath` (its authoritative file lives with the
 * skill that owns it) is resolved through `contractPath`; the rest keep the
 * original `contracts/<fileName>` lookup.
 *
 * Returns one warning per contract that was NOT written. `copyFile` FOLLOWS a
 * symlinked destination and overwrites whatever it points at, so a contract
 * name someone has linked elsewhere would be a silent write outside
 * `.metaproject` — the same hazard `checkInstallDestination` closes for the
 * directory copies, with a quieter failure mode: no error, just a modified file
 * the operator never named. `checkInstallFile` closes it here.
 */
async function installContracts(contractsRoot: string, metaprojectRoot: string, backups: ServiceBackupSession): Promise<string[]> {
  // The directory itself first: a symlinked `contracts/` would send every
  // entry below through the link, and `mkdir(…, { recursive: true })` follows
  // it without complaint.
  const rootCheck = await checkInstallDestination(contractsRoot, path.relative(metaprojectRoot, contractsRoot));
  if (!rootCheck.usable) {
    return [rootCheck.warning];
  }

  const results = await Promise.all(
    CONTRACTS.map(async (contract) => {
      const destination = path.join(contractsRoot, contract.fileName);
      const relDestination = path.relative(metaprojectRoot, destination);
      const check = await checkInstallFile(destination, relDestination);
      if (!check.usable) {
        return check.warning;
      }
      const sourcePath = contract.sourcePath ? contractPath(contract) : contractSourcePath(contract.fileName);
      // Routed through writeContained rather than `copyFile` (R1-F1):
      // `copyFile` FOLLOWS a symlinked destination (see the file-header note
      // above), and writeContained's containment walk refuses an escaping
      // symlink anywhere on `relDestination`'s path, not just the final
      // component `checkInstallFile` already lstats.
      const content = await readFile(sourcePath);
      if (await backups.prepare(relDestination.split(path.sep).join("/"), content)) {
        await writeContained(metaprojectRoot, relDestination, content);
      }
      return null;
    }),
  );
  return results.filter((warning): warning is string => warning !== null);
}

/**
 * The single-file counterpart to `checkInstallDestination`: may keryx write
 * this path as a plain file?
 *
 * Missing is the ordinary case, and an existing regular file is the steady
 * state of a re-install — `copyFile` replacing it is exactly right. Everything
 * else is refused for the same reason the directory check refuses: a symlink
 * would be written THROUGH, silently landing the bundled contents somewhere
 * the operator never pointed keryx at, and a directory (or FIFO, socket,
 * device) at a file's name is not something to overwrite unasked.
 */
export async function checkInstallFile(
  destination: string,
  displayPath: string,
): Promise<InstallDestinationCheck> {
  let stats;
  try {
    stats = await lstat(destination);
  } catch (error) {
    if (isMissingPathError(error)) {
      return { usable: true };
    }
    return {
      usable: false,
      warning: `${displayPath} was not written because it could not be inspected (${errorCodeOf(error)}) — `
        + `check its permissions, then re-run the install`,
    };
  }

  if (stats.isFile()) {
    return { usable: true };
  }

  if (stats.isSymbolicLink()) {
    const linkTarget = await readlink(destination).catch(() => null);
    const where = linkTarget === null ? "" : ` (-> ${linkTarget})`;
    return {
      usable: false,
      warning: `${displayPath} was not written because it is a symlink${where}; keryx will not write `
        + `through it — replace it with a regular file to let keryx manage it, or update whatever the `
        + `link points at yourself`,
    };
  }

  return {
    usable: false,
    warning: `${displayPath} was not written because it is not a regular file (a directory, FIFO, or `
      + `similar); keryx will not overwrite it — delete or rename it, then re-run the install`,
  };
}

function contractSourcePath(fileName: string): string {
  return path.join(packageAssetRoot(), "src/gdskills/contracts", fileName);
}

function bundledSharedSourcePath(): string {
  return path.join(packageAssetRoot(), "src/gdskills/bundled/skills/shared");
}

/** Rule layers this release installs (ADR-0001 D1). */
export type BundledRuleLayer = KeryxRuleLayer;

export function bundledRulesSourcePath(layer: BundledRuleLayer = "core"): string {
  return path.join(packageAssetRoot(), "src/gdskills/bundled/rules", layer);
}
