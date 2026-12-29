import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathExists } from "./fs";
import { removeContained, writeContained } from "./contained-write";
import { indexHoldsFile, readHeadBlob, restoreWorktreeFileFromHead, worktreeFileIsClean } from "./git-head";
import {
  explainIgnoredPaths,
  planLocalIgnoreBlock,
  replaceLocalIgnoreBlock,
  resolveLocalExcludePath,
  type PlanLocalIgnoreResult,
} from "./git-local-ignore";

export const LEGACY_MEMORY_ARTIFACT_PATHS = [
  ".metaproject/data/memory/artifacts/latest.md",
  ".metaproject/data/memory/artifacts/latest.json",
] as const;

export type LegacyMemoryArtifact = {
  path: (typeof LEGACY_MEMORY_ARTIFACT_PATHS)[number];
  tracked: boolean;
};

const GITIGNORE = ".gitignore";
const BLOCK_START = "# keryx:begin";
const BLOCK_END = "# keryx:end";
const LOCAL_TARGETS_COMMENT = "# Per-developer agent files keryx writes; they are never committed.";
/** Stands in for `*` and `**` when a pattern is turned into a path git can be asked about. */
const PROBE_SEGMENT = "keryx-probe";

export type SyncIgnoreRulesOptions = {
  /** The project-relative paths keryx writes under `scope: "local"` (`localTargetPaths`). */
  localTargets?: readonly string[];
  /** Receives one line per thing the developer should know: a migrated `.gitignore`, a skipped step. */
  onNotice?: (line: string) => void;
};

export type SyncIgnoreRulesResult = {
  status: "not-a-git-repository" | "unchanged" | "written" | "refused";
  /** The patterns the managed block holds after this run, as written in `.gitignore` terms. */
  entries: string[];
};

/**
 * Flow 361: keryx's ignore rules, without touching a tracked file. The
 * managed block goes to `<git-common-dir>/info/exclude` and holds every entry
 * keryx wants, whether or not this checkout's `.gitignore` already covers it:
 * `info/exclude` is shared by every worktree of the clone, while `.gitignore`
 * is one branch's, so trimming the block against it would un-ignore files in
 * a worktree whose branch lacks those lines (review round 1, F-005). A
 * redundant line is harmless; the block comes out the same whichever
 * worktree runs this.
 *
 * That holds for a blanket `.metaproject/` rule too (AC6, review round 2,
 * F-014): it is one branch's line like any other, so the full set is written
 * even where it is present. The rule itself is read, never edited — it used
 * to be dropped where `.metaproject` was tracked.
 *
 * A managed block an older keryx left in `.gitignore` is moved out first —
 * see `moveBlockOutOfGitignore`. Outside a git repository there is no exclude
 * file and no `HEAD`; the step is skipped with one note and `.gitignore` is
 * neither created nor changed.
 */
export async function syncMetaprojectIgnoreRules(
  projectRoot: string,
  options: SyncIgnoreRulesOptions = {},
): Promise<SyncIgnoreRulesResult> {
  const notice = options.onNotice ?? (() => {});
  const localTargets = [...new Set(options.localTargets ?? [])];
  const excludePath = await resolveLocalExcludePath(projectRoot);
  if (excludePath === undefined) {
    notice(
      "Ignore rules: skipped — not a git repository, so there is no info/exclude to write and .gitignore is left as it is. " +
        "Run `keryx update` after `git init` to have keryx's generated and per-developer files ignored.",
    );
    return { status: "not-a-git-repository", entries: [] };
  }

  const movedOutOfGitignore = await moveBlockOutOfGitignore(projectRoot, notice);

  const wanted = await wantedIgnoreLines(projectRoot, localTargets);
  if (wanted === undefined) {
    notice("Ignore rules: skipped — git could not evaluate ignore rules here (no working tree); nothing was written.");
    return { status: "not-a-git-repository", entries: [] };
  }
  const { lines, entries, reincluded } = wanted;
  const result = await replaceLocalIgnoreBlock(projectRoot, lines);

  const shown = displayPath(projectRoot, excludePath);
  if (result.status === "refused") {
    notice(`Ignore rules: not written — ${result.detail}`);
  } else if (result.status === "written") {
    // The run that just took the block out of `.gitignore` has said so on its
    // own line; "not modified" would contradict it.
    const gitignoreState = movedOutOfGitignore ? "no keryx lines remain in .gitignore" : ".gitignore is not modified";
    notice(`Ignore rules: ${shown} now holds keryx's managed block (${entries.length} entries); ${gitignoreState}.`);
  }
  if (reincluded.length > 0) {
    notice(
      `Ignore rules: ${reincluded.join(", ")} — a \`!\` rule re-includes ${reincluded.length === 1 ? "this per-developer file" : "these per-developer files"}, ` +
        "and it outranks info/exclude. Remove that rule, or the file will show up in `git status`.",
    );
  }
  return { status: result.status, entries };
}

export type IgnoreRulesPlan =
  | { status: "not-a-git-repository" }
  | {
      status: "planned";
      /** What becomes of a managed block in `.gitignore`: none there, committed in `HEAD` (stays), or moved out. */
      gitignoreBlock: "none" | "committed" | "moves";
      /** `info/exclude`: already holding exactly these entries, or about to be written. */
      exclude: PlanLocalIgnoreResult;
      /** The patterns the managed block would hold, as written in `.gitignore` terms. */
      entries: string[];
    };

/**
 * What `syncMetaprojectIgnoreRules` would do, without writing anything — the
 * read-only twin `init --preview` and `update --preview` print.
 */
export async function planMetaprojectIgnoreRules(
  projectRoot: string,
  options: Pick<SyncIgnoreRulesOptions, "localTargets"> = {},
): Promise<IgnoreRulesPlan> {
  if ((await resolveLocalExcludePath(projectRoot)) === undefined) return { status: "not-a-git-repository" };
  const gitignorePath = path.join(projectRoot, GITIGNORE);
  const content = (await pathExists(gitignorePath)) ? await readFile(gitignorePath, "utf8") : "";
  let gitignoreBlock: "none" | "committed" | "moves" = "none";
  if (managedBlockPattern().test(content)) {
    const head = await readHeadBlob(projectRoot, GITIGNORE);
    gitignoreBlock = head !== undefined && managedBlockPattern().test(head) ? "committed" : "moves";
  }
  const wanted = await wantedIgnoreLines(projectRoot, [...new Set(options.localTargets ?? [])]);
  if (wanted === undefined) return { status: "not-a-git-repository" };
  return { status: "planned", gitignoreBlock, exclude: await planLocalIgnoreBlock(projectRoot, wanted.lines), entries: wanted.entries };
}

/**
 * The lines the managed block in `info/exclude` should hold: every one of
 * keryx's `.metaproject` entries and every local target, always. The block
 * depends on nothing this checkout's ignore rules say (see
 * `syncMetaprojectIgnoreRules`); git is asked only which local target a `!`
 * rule re-includes, so the run can say so. `undefined` when git cannot
 * evaluate ignore rules here.
 */
async function wantedIgnoreLines(
  projectRoot: string,
  localTargets: readonly string[],
): Promise<{ lines: string[]; entries: string[]; reincluded: string[] } | undefined> {
  const lines = [
    ...renderMetaprojectGitignoreBlock().trim().split("\n"),
    ...(localTargets.length > 0 ? [LOCAL_TARGETS_COMMENT, ...localTargets] : []),
  ];
  const entries = lines.filter((line) => !line.startsWith("#"));
  const explanations = await explainIgnoredPaths(projectRoot, entries.map(probePathFor));
  if (explanations === undefined) return undefined;

  const reincluded: string[] = [];
  for (const [index, pattern] of entries.entries()) {
    const explanation = explanations[index];
    if (explanation === undefined || !localTargets.includes(pattern)) continue;
    if (!explanation.ignored && explanation.rule !== undefined) reincluded.push(`${pattern} (${explanation.rule})`);
  }
  return { lines, entries, reincluded };
}

/** True when `content` (a `.gitignore`) carries keryx's managed `# keryx:begin … # keryx:end` block. */
export function hasManagedIgnoreBlock(content: string): boolean {
  return managedBlockPattern().test(content);
}

/**
 * Takes the managed block out of `.gitignore`, by the same cases as the
 * index block in a team file (`moveBlockOutOfTeamFile`):
 *
 * - The block is in `HEAD`: the team committed it. The file is left alone.
 * - Not in `HEAD`, the file otherwise equal to `HEAD`: restored to `HEAD`,
 *   so `git diff --quiet -- .gitignore` passes. "Otherwise equal" ignores
 *   blank lines — the old writer trimmed the file's tail before appending —
 *   and the team lines the old writer itself deleted outside its block
 *   (`headAsLegacyWriterLeftIt`): those were keryx's edits, not the developer's.
 * - Not in `HEAD`, other uncommitted edits: only the block goes.
 * - The file is not in `HEAD` at all: only the block goes — unless that
 *   leaves nothing but whitespace and the file is not staged either. Then
 *   every byte of it was keryx's, and it is removed: an empty untracked
 *   `.gitignore` is the only other way to end, and it would stay in
 *   `git status` for good.
 *
 * Returns true when it took the block out (the file was changed or removed).
 */
async function moveBlockOutOfGitignore(projectRoot: string, notice: (line: string) => void): Promise<boolean> {
  const gitignorePath = path.join(projectRoot, GITIGNORE);
  if (!(await pathExists(gitignorePath))) return false;
  const content = await readFile(gitignorePath, "utf8");
  if (!managedBlockPattern().test(content)) return false;

  const head = await readHeadBlob(projectRoot, GITIGNORE);
  if (head !== undefined && managedBlockPattern().test(head)) {
    notice(
      `${GITIGNORE}: the managed keryx ignore block is committed in HEAD, so it stays there; info/exclude carries the same entries for ` +
        `worktrees whose branch lacks it. To move it, delete the block from ${GITIGNORE} and commit that.`,
    );
    return false;
  }

  const stripped = stripManagedBlock(content);
  if (head === undefined) {
    if (stripped.trim().length === 0 && !(await indexHoldsFile(projectRoot, GITIGNORE))) {
      await removeContained(projectRoot, GITIGNORE);
      notice(
        `${GITIGNORE}: removed the file — it was untracked and held nothing but the managed keryx ignore block. keryx now keeps its ignore rules in info/exclude.`,
      );
      return true;
    }
    await writeContained(projectRoot, GITIGNORE, stripped);
    notice(
      `${GITIGNORE}: removed the managed keryx ignore block (keryx now keeps its ignore rules in info/exclude). ` +
        "The file is untracked, so the rest of it is left in place.",
    );
    return true;
  }
  if (sameApartFromBlankLines(stripped, head) || sameApartFromBlankLines(stripped, await headAsLegacyWriterLeftIt(projectRoot, head, content))) {
    if (!(await restoreWorktreeFileFromHead(projectRoot, GITIGNORE))) {
      await writeContained(projectRoot, GITIGNORE, head);
    }
    notice(
      (await worktreeFileIsClean(projectRoot, GITIGNORE))
        ? `${GITIGNORE}: moved the managed keryx ignore block to info/exclude; the file is back at HEAD.`
        : `${GITIGNORE}: restored from HEAD, but git still reports a difference — a staged copy may still carry the keryx block (\`git restore --staged ${GITIGNORE}\`).`,
    );
    return true;
  }
  await writeContained(projectRoot, GITIGNORE, stripped);
  notice(
    `${GITIGNORE}: removed the managed keryx ignore block (keryx now keeps its ignore rules in info/exclude); ` +
      `your other uncommitted edits in ${GITIGNORE} are kept as they were.`,
  );
  return true;
}

/** Whole marker lines, so a line that merely mentions a marker is not taken for one. A fresh regex per use: it is global. */
function managedBlockPattern(): RegExp {
  return new RegExp(`^${escapeRegExp(BLOCK_START)}[ \\t]*\\r?\\n[\\s\\S]*?^${escapeRegExp(BLOCK_END)}[ \\t]*$`, "gm");
}

/**
 * `content` without its managed block(s). Besides the marker-delimited text,
 * only what the old writer itself put around it goes: the block's own line
 * terminator and the one blank line it was separated by. Every other byte
 * stays.
 */
function stripManagedBlock(content: string): string {
  let result = content;
  for (let match = managedBlockPattern().exec(result); match !== null; match = managedBlockPattern().exec(result)) {
    const before = result.slice(0, match.index).replace(/(\r?\n)\r?\n$/, "$1");
    const after = result.slice(match.index + match[0].length).replace(/^\r?\n/, "");
    result = `${before}${after}`;
  }
  return result;
}

/** A path the ignore pattern matches, to ask `git check-ignore` about: wildcards become a fixed name. */
function probePathFor(pattern: string): string {
  return pattern.replace(/^\//, "").replace(/\*\*/g, PROBE_SEGMENT).replace(/\*/g, PROBE_SEGMENT);
}

function sameApartFromBlankLines(a: string, b: string): boolean {
  const significant = (text: string) => text.split(/\r?\n/).filter((line) => line.trim() !== "");
  const left = significant(a);
  const right = significant(b);
  return left.length === right.length && left.every((line, index) => line === right[index]);
}

/**
 * `head` (the committed `.gitignore`) as the pre-361 writer would have left
 * it outside its block. Besides appending the block, that writer deleted
 * every line elsewhere in the file repeating one of the block's own lines
 * (comments included), and a blanket `.metaproject/` line where
 * `.metaproject` was tracked. The block's lines are both the current ones and
 * those the file's own block carries, since an older keryx wrote older lines.
 */
async function headAsLegacyWriterLeftIt(projectRoot: string, head: string, content: string): Promise<string> {
  const blockLines = new Set(
    [...renderMetaprojectGitignoreBlock().split("\n"), ...managedBlockLines(content)]
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
  );
  const blanketDropped = await metaprojectIsTracked(projectRoot);
  return head
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      if (trimmed === ".metaproject/" || trimmed === ".metaproject") return !blanketDropped;
      return !blockLines.has(trimmed);
    })
    .join("\n");
}

/** The lines between the markers of every managed block in `content`. */
function managedBlockLines(content: string): string[] {
  const lines: string[] = [];
  for (const match of content.matchAll(managedBlockPattern())) {
    lines.push(...match[0].split(/\r?\n/).slice(1, -1));
  }
  return lines;
}

/** True when git tracks at least one file under `.metaproject/`. No git, or a git error, counts as not tracked. */
async function metaprojectIsTracked(projectRoot: string): Promise<boolean> {
  try {
    const proc = Bun.spawn(["git", "--literal-pathspecs", "ls-files", "--", ".metaproject"], { cwd: projectRoot, stdout: "pipe", stderr: "ignore" });
    const out = await new Response(proc.stdout).text();
    return (await proc.exited) === 0 && out.trim().length > 0;
  } catch {
    return false;
  }
}

/** `.git/info/exclude` for the main checkout; the absolute path from a linked worktree, where it lies outside the project. */
function displayPath(projectRoot: string, target: string): string {
  const relative = path.relative(projectRoot, target);
  return relative.startsWith("..") || path.isAbsolute(relative) ? target : relative.split(path.sep).join("/");
}

export async function findLegacyMemoryArtifacts(projectRoot: string): Promise<LegacyMemoryArtifact[]> {
  const found: LegacyMemoryArtifact[] = [];
  for (const relativePath of LEGACY_MEMORY_ARTIFACT_PATHS) {
    if (!(await pathExists(path.join(projectRoot, relativePath)))) continue;
    let tracked = false;
    try {
      tracked = (await Bun.spawn(
        ["git", "ls-files", "--error-unmatch", "--", relativePath],
        { cwd: projectRoot, stdout: "ignore", stderr: "ignore" },
      ).exited) === 0;
    } catch {
      // A project without Git still receives a useful untracked-path advisory.
    }
    found.push({ path: relativePath, tracked });
  }
  return found;
}

export function formatLegacyMemoryMigrationAdvisory(artifacts: LegacyMemoryArtifact[]): string {
  const tracked = artifacts.filter((artifact) => artifact.tracked).map((artifact) => artifact.path);
  const untracked = artifacts.filter((artifact) => !artifact.tracked).map((artifact) => artifact.path);
  const details = [
    tracked.length > 0 ? `tracked legacy reports: ${tracked.join(", ")}` : "",
    untracked.length > 0 ? `existing legacy reports: ${untracked.join(", ")}` : "",
  ].filter(Boolean).join("; ");
  return `Memory migration advisory: ${details}. Keryx no longer writes these paths. Preserve canonical .metaproject/memory entries; a maintainer may optionally untrack legacy reports with git rm --cached, but init/update never delete files or mutate the Git index.`;
}

export function renderMetaprojectGitignoreBlock(): string {
  return `# Metaproject: keep agent-facing context versioned, ignore executable/generated internals.
.metaproject/runtime/
.metaproject/core/**/*.ts
.metaproject/data/**/storage/
.metaproject/data/**/raw/
.metaproject/data/**/queries/
.metaproject/data/**/summaries/
.metaproject/data/gdctx/artifacts/
.metaproject/data/gdwiki/artifacts/
.metaproject/data/gdwiki/link-check/
# Per-page wiki version history (flow 367): every enrich/collect run stores the
# pages it replaced. Local undo state; committing it would put that churn into
# every branch that runs a wiki command.
.metaproject/data/gdwiki/history/
.metaproject/data/health/history/
.metaproject/data/health/artifacts/latest.md
.metaproject/data/health/artifacts/latest.json
.metaproject/data/testing/history/
.metaproject/data/testing/logs/
.metaproject/data/testing/artifacts/latest.md
.metaproject/data/testing/artifacts/latest.json
.metaproject/data/tasks/runtime/
.metaproject/data/tasks/logs/
# The bundle ledger and staged/inspected bundle artifacts are local runtime
# state (applied-state.json, temp audit copies), not something a project
# commits.
.metaproject/data/bundles/
# Skills stocktake reports and cache are dated, regenerated-on-demand runtime
# output, not project content. (Install-state under data/integrations/ stays
# tracked — see install-state.ts for why.)
.metaproject/data/skills/stocktake/
.metaproject/flows/.flow-init.lock/
.metaproject/flows/.flow-lock-*/
# Memory generated views, caches, reports, and atomic staging are disposable.
.metaproject/data/memory/index/
.metaproject/data/memory/embeddings/
.metaproject/data/memory/artifacts/
.metaproject/runtime/memory/
# Security: local-only HMAC key, self-protect state, and local hash report must never be committed.
.metaproject/data/security/raw/
.metaproject/data/security/raw/**
.metaproject/data/security/artifacts/latest.md
.metaproject/data/security/artifacts/latest.json
# The impact-evidence gate's per-session touch state and event log, written on a
# session's first edit of each file: per-machine runtime state.
.metaproject/data/security/impact-evidence/
# Forgetting/retention runtime state: the auto-sweep stamp is rewritten by the
# gdctx write path on every call, not a project artifact. These lines were added
# to this repository's .gitignore by hand INSIDE the managed block, where the
# next \`keryx update\` regenerated them away — which is how they came to belong
# here instead.
.metaproject/data/forgetting/
.metaproject/data/retention/
.metaproject/reports/
# Self-learning loop: passive observation events and not-yet-reviewed
# candidate patterns are per-machine, never meant to be shared/committed.
# ".metaproject/data/" is not blanket-ignored, so these two get their own
# entries rather than inheriting coverage that does not exist.
.metaproject/data/learning/observations/
.metaproject/data/learning/candidates/
.metaproject/data/learning/probes/
# Recommendation journal (flow 392): what the human chose and why they deviated.
# Personal runtime state, written 0o600.
.metaproject/data/decisions/
# \`keryx review mutate\` runs the project's tests in a scratch copy of the tree under here; it is
# removed when the run ends, but a killed run can leave it behind.
.metaproject/data/review/mutate-scratch/
# Copies of hand-edited service, skill and rule files that an install or update saved before replacing them.
.metaproject/data/service-backups/
.metaproject/data/gdskills/project-skill-backups/
.metaproject/data/gdskills/skill-backups/
.metaproject/data/gdskills/stack-rule-backups/
`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The managed block's path patterns: what `keryx init` ignores is exactly what an
 * owned native workspace treats as keryx's own runtime data, with or without the
 * block in the checkout's `.gitignore`.
 */
export function metaprojectManagedIgnorePatterns(): readonly string[] {
  return renderMetaprojectGitignoreBlock().split("\n").map((line) => line.trim()).filter((line) => line.length > 0 && !line.startsWith("#"));
}

/** Gitignore semantics for the block's own shape: root-anchored, `*`, `**`, and a trailing `/` for a directory. */
function managedPatternRegExp(pattern: string): RegExp {
  // Every managed pattern is anchored under `.metaproject/` and none negates; any other shape would need full gitignore semantics.
  if (pattern.startsWith("!") || !pattern.startsWith(".metaproject/")) throw new Error(`unsupported managed ignore pattern: ${pattern}`);
  const directory = pattern.endsWith("/");
  const body = directory ? pattern.slice(0, -1) : pattern;
  let source = "";
  for (let index = 0; index < body.length; index++) {
    const char = body[index]!;
    if (char === "*" && body[index + 1] === "*") {
      if (body[index + 2] === "/") { source += "(?:.*/)?"; index += 2; } else { source += ".*"; index += 1; }
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += escapeRegExp(char);
  }
  return new RegExp(`^${source}${directory ? "/" : "(?:/|$)"}`);
}

let managedMatchers: readonly RegExp[] | undefined;
/** True for a checkout-relative path the managed block ignores (keryx runtime data and generated internals). */
export function isMetaprojectManagedPath(relative: string): boolean {
  managedMatchers ??= metaprojectManagedIgnorePatterns().map(managedPatternRegExp);
  return managedMatchers.some((matcher) => matcher.test(relative));
}
