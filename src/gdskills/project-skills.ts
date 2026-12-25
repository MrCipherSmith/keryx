import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { assertWritableContained, writeContained } from "../lib/contained-write";
import { pathExists, toPosix, withFileLock } from "../lib/fs";
import { readJsonFileOr } from "../lib/json";
import { withPlainLineEndings } from "../lib/text-lines";
import { guardOutput, prepareOutputForPersistence } from "../security/guard";

export type ProjectSkillFormat = "auto" | "single" | "package";

export type CreateProjectSkillOptions = {
  target: string;
  module?: string | undefined;
  name?: string | undefined;
  /**
   * A one-line human gist about WHY this skill exists, kept out of `target`.
   *
   * `target` is a routing key: `keryx skills route` matches queries against it
   * and `verify` resolves it as a path. Prose in that slot yields a skill that
   * matches nothing and verifies as permanently stale, so callers that have a
   * sentence to contribute pass it here instead.
   */
  note?: string | undefined;
  /**
   * Path to an external file this skill was built FROM — a rules file, a
   * profile, an exported convention doc — recorded so the skill can say where
   * it came from and detect that the source has moved on since.
   *
   * The path is stored verbatim (a `~` stays a `~`) because it is a human
   * reference, and hashed from the resolved file so drift is detectable.
   */
  origin?: string | undefined;
  /**
   * Already-fetched origin bytes. When set, `origin` is recorded as the
   * reference (a path or an https URL) and hashed from these bytes instead of
   * being read from disk. Required for a GitHub SKILL.md, which is not a file.
   */
  originContent?: string | undefined;
  /**
   * The version to register and write into the `Version:` header. An imported
   * skill carries its author's `metadata.version`; a registry that says 0.1.0
   * for a 2.0.0 reviewer is a provenance record nobody can trust.
   */
  version?: string | undefined;
  format?: ProjectSkillFormat | undefined;
  /**
   * The task types (`ui_component`, `store_logic`, `service_api`, `fix`, `mixed`,
   * or a project's own) this skill supplements the implementer for; recorded in
   * the registry for `keryx skills resolve-context`.
   */
  taskTypes?: string[] | undefined;
  dryRun?: boolean | undefined;
};

export type ProjectSkillRegistryEntry = {
  /** Absent on a registry written before flow 461; read as `skill`. */
  kind?: "skill";
  module: string;
  name: string;
  target: string;
  path: string;
  version: string;
  status: "active";
  /** Absent when the skill declares none. */
  taskTypes?: string[];
  updatedAt: string;
};

export type CreateProjectSkillResult = {
  module: string;
  name: string;
  target: string;
  skillPath: string;
  files: string[];
  warnings: string[];
  dryRun: boolean;
};

type MetaprojectManifest = {
  modules?: {
    gdskills?: {
      projectSkillRegistry?: ProjectSkillRegistryEntry[];
    };
  };
};

type Evidence = {
  targetExists: boolean;
  targetKind: "file" | "directory" | "symbol-or-concept";
  targetPath?: string | undefined;
  graphArtifacts: string[];
  ctxArtifacts: string[];
  wikiArtifacts: string[];
};

/** The version of a skill whose source or header names none. */
export const DEFAULT_SKILL_VERSION = "0.1.0";

// The on-disk format a project skill is written in — project-relative, posix.
// Exported so `keryx skills remove` (remove-skill.ts) undoes exactly what is
// written here instead of keeping its own copy of each literal.
export const PROJECT_SKILLS_DIR = ".metaproject/project-skills";
export const PROJECT_SKILLS_MANIFEST_PATH = ".metaproject/metaproject.json";
export const PROJECT_SKILLS_CATALOG_PATH = ".metaproject/skills/catalog.md";
/** Held by every writer of the three paths above. */
export const PROJECT_SKILLS_LOCK_PATH = ".metaproject/data/gdskills/project-skills.lock";
export const PROJECT_SKILLS_CATALOG_START = "<!-- gdskills:project-skills:start -->";
export const PROJECT_SKILLS_CATALOG_END = "<!-- gdskills:project-skills:end -->";
/** The one row the catalog section carries when the registry is empty. */
export const PROJECT_SKILLS_CATALOG_EMPTY_ROW = "| _none_ | _none_ | _none_ | - |";
export const PROJECT_SKILL_REPORTS_DIR = ".metaproject/data/gdskills/reports";
export const PROJECT_SKILL_REPORT_SUFFIX = "-verification.json";

/** The file name `keryx skills verify` gives a skill's report (verify.ts writes it under {@link PROJECT_SKILL_REPORTS_DIR}). */
export function projectSkillReportFileName(moduleName: string, skillName: string): string {
  return `${moduleName}-${skillName}${PROJECT_SKILL_REPORT_SUFFIX}`;
}

const METAPROJECT_PREFIX = ".metaproject/";

/**
 * One of the project-relative paths above, relative to `.metaproject/`
 * instead — for a caller that holds the metaproject root rather than the
 * project root (install.ts, `keryx skills status`).
 */
export function metaprojectRelative(projectRelative: string): string {
  if (!projectRelative.startsWith(METAPROJECT_PREFIX)) {
    throw new Error(`${projectRelative} is not under ${METAPROJECT_PREFIX}`);
  }
  return projectRelative.slice(METAPROJECT_PREFIX.length);
}

/** Project-relative, posix: the directory a project skill's package is written to. */
export function projectSkillPackagePath(moduleName: string, skillName: string): string {
  return `${PROJECT_SKILLS_DIR}/${moduleName}/${skillName}`;
}

/** How the registry, the catalog and `keryx skills` name one project skill: `<module>/<name>`. */
export function projectSkillKey(entry: { module: string; name: string }): string {
  return `${entry.module}/${entry.name}`;
}

/** One row of the catalog's Project Skills table, in its column order: Module, Skill, Target, Entry. */
export function projectSkillCatalogRow(entry: Pick<ProjectSkillRegistryEntry, "module" | "name" | "target" | "path">): string {
  return `| ${entry.module} | ${entry.name} | \`${entry.target}\` | ${entry.path}/SKILL.md |`;
}

const CATALOG_ROW_ENTRY_SUFFIX = "/SKILL.md";

/**
 * The inverse of {@link projectSkillCatalogRow}: the skill a catalog line is
 * the row of, or undefined for any other line — the header, the separator, the
 * empty-registry row, prose. A hand-edited target without its backticks is
 * still read; a row whose Entry cell does not end in `/SKILL.md` is not a row.
 */
export function parseProjectSkillCatalogRow(
  line: string,
): Pick<ProjectSkillRegistryEntry, "module" | "name" | "target" | "path"> | undefined {
  const trimmed = line.trim();
  if (trimmed.length < 2 || !trimmed.startsWith("|") || !trimmed.endsWith("|")) return undefined;
  const cells = trimmed.slice(1, -1).split("|").map((cell) => cell.trim());
  if (cells.length !== 4) return undefined;
  const [moduleName = "", skillName = "", target = "", entry = ""] = cells;
  if (moduleName === "" || skillName === "" || !entry.endsWith(CATALOG_ROW_ENTRY_SUFFIX)) return undefined;
  return {
    module: moduleName,
    name: skillName,
    target: /^`(.*)`$/.exec(target)?.[1] ?? target,
    path: entry.slice(0, -CATALOG_ROW_ENTRY_SUFFIX.length),
  };
}

/**
 * Every project-relative file `createProjectSkill` writes for `moduleName/skillName`
 * in `format`: the package's files, then the registry manifest and the catalog.
 */
export function projectSkillWritePaths(moduleName: string, skillName: string, format: ProjectSkillFormat): string[] {
  const packagePath = projectSkillPackagePath(moduleName, skillName);
  const files = format === "single"
    ? ["SKILL.md", "skill-changelog.md"]
    : ["SKILL.md", "skill-changelog.md", "references/context.md", "templates/README.md", "verification.md"];
  return [...files.map((file) => `${packagePath}/${file}`), PROJECT_SKILLS_MANIFEST_PATH, PROJECT_SKILLS_CATALOG_PATH];
}

/**
 * Refuse, before anything is written, a planned write that would leave the
 * project through a symlink: each of `paths` (project-relative files), and
 * the lock every writer of the registry takes.
 *
 * Throws the `ContainedWriteError` the write itself would throw, so a dry run
 * and a real run refuse in the same words.
 */
export async function assertProjectWritesContained(projectRoot: string, paths: readonly string[]): Promise<void> {
  await assertWritableContained(projectRoot, PROJECT_SKILLS_LOCK_PATH, "directory");
  for (const rel of [...new Set(paths)]) {
    await assertWritableContained(projectRoot, rel);
  }
}

export async function createProjectSkill(
  projectRoot: string,
  options: CreateProjectSkillOptions,
): Promise<CreateProjectSkillResult> {
  const metaprojectRoot = path.join(projectRoot, ".metaproject");
  if (!(await pathExists(metaprojectRoot))) {
    throw new Error("Metaproject is not initialized. Run: keryx init");
  }

  // The routable-target guard belongs on EVERY write path, not just the
  // automatic one. It was added after two prose-target skills reached `main` —
  // matching no `skills route` query and verifying as permanently stale — and
  // wired into `skill-owner-writer` (the SAC wrap-up path) only. `keryx skills
  // create` is the other path, and it is the one an agent is told to use:
  // `reviewer-skill-creator` instructs exactly that command. So the entry point
  // most likely to be handed a sentence was the one left unguarded.
  //
  // Checked before anything is inferred or written, so a rejected target cannot
  // leave a half-made package or a slug derived from prose.
  if (!isRoutableSkillTarget(options.target)) {
    throw new Error(
      `keryx skills create: target ${JSON.stringify(options.target)} reads as prose, not a routing key. ` +
        "A target is what `keryx skills route` matches against — a concept (\"auth flow\"), a symbol (`IResultDqReport`), " +
        "or a path (`src/dq/DqScoreCard.tsx`). A sentence matches nothing and verifies as permanently stale.",
    );
  }

  const moduleName = projectSkillSlug(options.module ?? inferModule(options.target));
  const skillName = projectSkillSlug(options.name ?? inferSkillName(options.target));
  const format = options.format ?? "auto";
  const relativeSkillPath = projectSkillPackagePath(moduleName, skillName);
  const packageRoot = path.join(projectRoot, relativeSkillPath);
  // Every file below is written through writeContained; checked here first as
  // well, so a symlink out of the project on the way to any one of them is
  // refused before the first is written — and by a dry run too.
  await assertProjectWritesContained(projectRoot, projectSkillWritePaths(moduleName, skillName, format));
  const origin = options.origin
    ? options.originContent !== undefined
      ? {
          ref: options.origin.trim(),
          hash: hashOriginContent(options.originContent),
          importedAt: new Date().toISOString(),
        }
      : await readSkillOrigin(projectRoot, options.origin)
    : undefined;
  const evidence = await collectEvidence(projectRoot, options.target);
  const warnings = collectWarnings(evidence, format);
  const files = filesForPackage(packageRoot, format);

  if (!options.dryRun) {
    await withFileLock(path.join(projectRoot, PROJECT_SKILLS_LOCK_PATH), async () => {
      await writeProjectSkillPackage({
        projectRoot,
        packageRoot,
        moduleName,
        skillName,
        target: options.target,
        note: options.note,
        origin,
        evidence,
        format,
      });

      await updateManifest(projectRoot, {
        kind: "skill",
        module: moduleName,
        name: skillName,
        target: options.target,
        path: relativeSkillPath,
        version: options.version ?? DEFAULT_SKILL_VERSION,
        status: "active",
        ...(options.taskTypes !== undefined && options.taskTypes.length > 0 ? { taskTypes: options.taskTypes } : {}),
        updatedAt: new Date().toISOString(),
      });
      await updateSkillsCatalog(projectRoot);
    });
  }

  return {
    module: moduleName,
    name: skillName,
    target: options.target,
    skillPath: relativeSkillPath,
    files: files.map((filePath) => toPosix(path.relative(projectRoot, filePath))),
    warnings,
    dryRun: options.dryRun === true,
  };
}

/**
 * The longest a `target` may be and still be a routing key.
 *
 * `target` is not a description. `keryx skills route` matches queries against
 * it, `verify` resolves it as a path to check the skill is still about
 * something real, and the generated SKILL.md repeats it in four places. A
 * sentence in that slot produces a skill that matches no query, verifies as
 * permanently stale, and reads as noise wherever it is quoted.
 */
export const MAX_SKILL_TARGET_LENGTH = 80;

export type SkillOrigin = {
  /** Verbatim, as the caller wrote it — `~` preserved. */
  ref: string;
  /** `sha256:<hex>` of the source file's bytes at import time. */
  hash: string;
  importedAt: string;
};

/** Expand a leading `~`; anything else is left to `path.resolve`. */
export function resolveOriginPath(ref: string, projectRoot: string): string {
  const trimmed = ref.trim();
  if (trimmed === "~" || trimmed.startsWith("~/")) {
    return path.join(homedir(), trimmed.slice(1));
  }
  return path.resolve(projectRoot, trimmed);
}

/** Whether an Origin names something remote, a URL or `git+<url>#<commit>:<path>`: it is never opened as a path. */
export function isRemoteOrigin(origin: string): boolean {
  return /^(https:\/\/|git\+)/i.test(origin);
}

/** Whether two Origins name one file; which commit of a repository it was read at does not count. */
export function isSameOrigin(a: string, b: string): boolean {
  const withoutCommit = (origin: string): string => origin.replace(/^(git\+[^#]*#)[0-9a-f]+:/, "$1:");
  return withoutCommit(a) === withoutCommit(b);
}

export function hashOriginContent(content: string): string {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

/** The hash an installed text is compared by: line ends and a BOM alone do not change it. */
export function hashInstalledText(content: string): string {
  return hashOriginContent(withPlainLineEndings(content));
}

/**
 * Read and hash an origin file. Throws when it cannot be read, deliberately:
 * a skill claiming an origin it could not open would record a provenance that
 * was never true, and a wrong provenance is worse than none — it is the thing
 * a later drift check would trust.
 */
export async function readSkillOrigin(
  projectRoot: string,
  ref: string,
  now: () => Date = () => new Date(),
): Promise<SkillOrigin> {
  const resolved = resolveOriginPath(ref, projectRoot);
  let content: string;
  try {
    content = await readFile(resolved, "utf8");
  } catch (cause) {
    // eslint-disable-next-line preserve-caught-error -- Preserve the sanitized public diagnostic without exposing the raw caught value or stack.
    throw new Error(
      `Cannot read the origin file ${ref} (resolved to ${resolved}): ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
  return { ref: ref.trim(), hash: hashOriginContent(content), importedAt: now().toISOString() };
}

/**
 * The header keryx writes into an installed SKILL.md: `Version`, `Target`,
 * `Module`, the origin lines, `Installed Hash`, `Status`, `Last Verified`, one
 * `Label: value` per line, directly after the frontmatter. A scaffold without
 * an origin has it under its title instead.
 *
 * Everything that asks which lines the header is, or what a label says, goes
 * through the functions below. Lines end at `\n` only, each is looked at once,
 * and the frontmatter is never read: its labels are the author's.
 */
const IMPORT_HEADER_LABELS = [
  "Version",
  "Target",
  "Module",
  "Origin",
  "Origin Hash",
  "Installed Hash",
  "Imported At",
  "Status",
  "Last Verified",
] as const;

type ImportHeaderLabel = (typeof IMPORT_HEADER_LABELS)[number];

const IMPORT_HEADER_LINE = new RegExp(`^(${IMPORT_HEADER_LABELS.join("|")}):\\s`);

/** Whether `line` is one of a header, wherever it stands. A label with nothing after it, its line end aside, is none. */
export function isImportHeaderLine(line: string): boolean {
  return IMPORT_HEADER_LINE.test(line.endsWith("\n") ? line.slice(0, -1) : line);
}

/** U+FEFF, which the frontmatter reader skips at the start of a file. */
const BYTE_ORDER_MARK = 0xfeff;

function byteOrderMarkOf(text: string): string {
  return text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(0, 1) : "";
}

/** The lines of `text` from `start` up to `end`, each with its line end. */
function* linesOf(text: string, start: number, end = text.length): Generator<{ start: number; end: number; line: string }> {
  let offset = start;
  while (offset < end) {
    const lineEnd = text.indexOf("\n", offset);
    const next = lineEnd === -1 ? text.length : lineEnd + 1;
    yield { start: offset, end: next, line: text.slice(offset, next) };
    offset = next;
  }
}

/**
 * The offset just past the frontmatter's closing fence line, its line end
 * included, or nothing when `text` does not open with a `---` line that is
 * closed by another. The same fences `frontmatterLines` reads.
 */
function afterFrontmatter(text: string): number | undefined {
  let opened = false;
  for (const { end, line } of linesOf(text, 0)) {
    const fence = line.trimEnd() === "---";
    if (opened && fence) return end;
    if (!opened && !fence) return undefined;
    opened = true;
  }
  return undefined;
}

/** `content` without its BOM and its frontmatter. */
export function withoutFrontmatter(content: string): string {
  const { text, hasFrontmatter, start } = locateHeader(content);
  return hasFrontmatter ? text.slice(start) : text;
}

/** The offset of the first line at or after `start` that is not a header line. */
function afterHeaderRun(text: string, start: number): number {
  let offset = start;
  for (const { end, line } of linesOf(text, start)) {
    if (!isImportHeaderLine(line)) break;
    offset = end;
  }
  return offset;
}

type HeaderPlace = {
  bom: string;
  /** The content after the BOM; the offsets are into it. */
  text: string;
  hasFrontmatter: boolean;
  /** The run of header lines after the frontmatter, at the top when there is none; `start === end` when it is empty. */
  start: number;
  end: number;
};

function locateHeader(content: string): HeaderPlace {
  const bom = byteOrderMarkOf(content);
  const text = content.slice(bom.length);
  const frontmatterEnd = afterFrontmatter(text);
  const start = frontmatterEnd ?? 0;
  return { bom, text, hasFrontmatter: frontmatterEnd !== undefined, start, end: afterHeaderRun(text, start) };
}

/** The offset of the first `## ` heading at or after `start`, the end of the text when there is none. */
function firstSection(text: string, start: number): number {
  if (text.startsWith("## ", start)) return start;
  const lineEnd = text.indexOf("\n## ", start);
  return lineEnd === -1 ? text.length : lineEnd + 1;
}

/**
 * Where `label` has its value, as offsets into the text after the BOM: in the
 * run after the frontmatter; else above the first `## ` heading, where a
 * scaffold and an older import have it; else, only in a file no import stamped,
 * anywhere below. A run of nothing but `Last Verified` is no import's:
 * `keryx skills verify` starts one in a file without a header, and what it
 * writes must not change what the other labels read.
 */
function findHeaderValue({ text, start, end }: HeaderPlace, label: ImportHeaderLabel): { start: number; end: number } | undefined {
  const within = (from: number, to: number): { start: number; end: number } | undefined => {
    for (const { start: lineStart, line } of linesOf(text, from, to)) {
      if (!line.startsWith(`${label}:`)) continue;
      const [, gap = "", value = ""] = /^([ \t]*)(\S.*)/.exec(line.slice(label.length + 1)) ?? [];
      const valueStart = lineStart + label.length + 1 + gap.length;
      if (value !== "") return { start: valueStart, end: valueStart + value.trimEnd().length };
    }
    return undefined;
  };
  const recorded = within(start, end);
  // The hash is of the text around the run it stands in: elsewhere the line is the author's.
  if (recorded !== undefined || label === "Installed Hash") return recorded;
  const stamped = [...linesOf(text, start, end)].some(({ line }) => !line.startsWith("Last Verified:"));
  return within(end, stamped ? firstSection(text, end) : text.length);
}

/** What the header says for `label`: {@link findHeaderValue} has the order in which places are read. */
export function importHeaderValue(content: string, label: ImportHeaderLabel): string | undefined {
  const place = locateHeader(content);
  const found = findHeaderValue(place, label);
  return found && place.text.slice(found.start, found.end);
}

/** `content` with the value {@link importHeaderValue} reads for `label` replaced; as it is when there is none. */
export function replaceImportHeaderValue(content: string, label: ImportHeaderLabel, value: string): string {
  const place = locateHeader(content);
  const found = findHeaderValue(place, label);
  if (found === undefined) return content;
  return `${place.bom}${place.text.slice(0, found.start)}${value}${place.text.slice(found.end)}`;
}

/** The run of header lines that opens at the first line in `from`..`to` that `opens` accepts. */
function headerRunIn(text: string, { from, to }: { from: number; to: number }, opens: (line: string) => boolean): { start: number; end: number } | undefined {
  for (const { start, line } of linesOf(text, from, to)) {
    if (opens(line)) return { start, end: afterHeaderRun(text, start) };
  }
  return undefined;
}

/**
 * The header `Last Verified` belongs to: the run after the frontmatter; else
 * the one a scaffold has under its title, which opens with `Version`; else an
 * empty one after the frontmatter. A file without frontmatter has no place to
 * start one: there it is the run of its first `Last Verified`, or of its first
 * label, below a heading too.
 */
function verifiedRun({ text, hasFrontmatter, start, end }: HeaderPlace): { start: number; end: number } | undefined {
  if (start !== end) return { start, end };
  const scaffolded = headerRunIn(text, { from: start, to: firstSection(text, start) }, (line) => /^Version:[ \t]/.test(line));
  if (scaffolded !== undefined) return scaffolded;
  if (hasFrontmatter) return { start, end };
  const whole = { from: start, to: text.length };
  return headerRunIn(text, whole, (line) => /^Last Verified:[ \t]/.test(line)) ?? headerRunIn(text, whole, isImportHeaderLine);
}

/**
 * `content` with `Last Verified` recorded where {@link importHeaderValue}
 * reads it: the line it reads now, when that is in the header or above it,
 * else a new one at the end of the header. A file with neither frontmatter nor
 * a label is returned as it is. The author's frontmatter and text are left
 * alone.
 */
export function withLastVerified(content: string, verifiedAt: string): string {
  const place = locateHeader(content);
  const { bom, text } = place;
  const run = verifiedRun(place);
  if (run === undefined) return content;

  const read = findHeaderValue(place, "Last Verified");
  if (read !== undefined && read.start < run.end) return `${bom}${text.slice(0, read.start)}${verifiedAt}${text.slice(read.end)}`;
  const entry = `Last Verified: ${verifiedAt}`;
  for (const { start, line } of linesOf(text, run.start, run.end)) {
    if (!line.startsWith("Last Verified:")) continue;
    return `${bom}${text.slice(0, start)}${entry}${text.slice(start + line.replace(/\r?\n$/, "").length)}`;
  }
  const before = text.slice(0, run.end);
  const lineEnd = before.includes("\r\n") ? "\r\n" : "\n";
  return `${bom}${before}${before.endsWith("\n") ? "" : lineEnd}${entry}${lineEnd}${text.slice(run.end)}`;
}

/**
 * An installed SKILL.md without its import header: the run of header lines after
 * the frontmatter (at the top when there is none). Nothing else is removed, so a
 * header-like line added to the body is still there to be seen.
 */
export function stripImportHeader(installed: string): string {
  const { bom, text, start, end } = locateHeader(installed);
  return `${bom}${text.slice(0, start)}${text.slice(end)}`;
}

/**
 * The text with every origin line dropped, whatever its line end. An import
 * stamps its own, and a source's must not stand for them.
 */
function dropOriginLines(text: string): string {
  const lines = text.split("\n");
  // What follows the last line end is no whole line and stays.
  const last = lines.pop() ?? "";
  return [...lines.filter((line) => !ORIGIN_LINE.test(line)), last].join("\n");
}

/** `Installed Hash` only with a recorded value: the words alone may be the author's prose. */
const ORIGIN_LINE = /^(?:(?:Origin Hash|Origin|Imported At):|Installed Hash: sha256:[0-9a-f]{64}\r?$)/;

/**
 * Insert `header` right after the source's frontmatter.
 *
 * A header left by an earlier import — the run of header lines directly after
 * the frontmatter — is replaced, not stacked. Origin lines are stripped
 * wherever they are, as before. Other labels deeper in the body are the
 * author's text and are left alone: a `Status:` line in a template is not ours.
 */
export function stampImportHeader(source: string, header: string): string {
  if (!header) return source;
  // The frontmatter reader (skill-frontmatter.ts) accepts a leading BOM and
  // CRLF line ends, so the fences are found the same way here: the BOM stays in
  // front of the file, and the header goes after the whole closing fence line.
  const sourceBom = byteOrderMarkOf(source);
  const { bom, text, hasFrontmatter, start, end } = locateHeader(`${sourceBom}${dropOriginLines(source.slice(sourceBom.length))}`);
  if (!hasFrontmatter) return `${bom}${header}${text}`;
  // A closing fence at the very end of the file has no line end of its own.
  const separator = text[start - 1] === "\n" ? "" : "\n";
  return `${bom}${text.slice(0, start)}${separator}${header}${text.slice(end)}`;
}

/**
 * What {@link stripImportHeader} gives for an import of `source`: the import also
 * drops the source's own origin lines and header run.
 */
export function importedBody(source: string): string {
  const bom = byteOrderMarkOf(source);
  return stripImportHeader(`${bom}${dropOriginLines(source.slice(bom.length))}`);
}

/** The hash the header records for the installed text, or nothing: no header, or one written before the line existed. */
export function installedHashOf(content: string): string | undefined {
  return importHeaderValue(content, "Installed Hash")?.split(/\s/, 1)[0];
}

/**
 * `content` with its header recording the hash of its own text, header left out,
 * so a later edit can be told from what was installed. `Origin Hash` stays the
 * source's: it is what drift is computed from. A header with no `Origin Hash`
 * has no source, so none is recorded there.
 */
export function withInstalledHash(content: string): string {
  const { bom, text, start, end } = locateHeader(content);
  const entry = `Installed Hash: ${hashInstalledText(stripImportHeader(content))}\n`;
  const lines = [...linesOf(text, start, end)].map(({ line }) => line).filter((line) => !line.startsWith("Installed Hash:"));
  const originHash = lines.findIndex((line) => line.startsWith("Origin Hash:") && line.endsWith("\n"));
  if (originHash !== -1) lines.splice(originHash + 1, 0, entry);
  return `${bom}${text.slice(0, start)}${lines.join("")}${text.slice(end)}`;
}

/**
 * Whether a target can serve as a routing key.
 *
 * Deliberately permissive: a short concept ("auth flow"), a symbol
 * (`IResultDqReport`) and a path (`src/dq/components/DqScoreCard.tsx`) all
 * pass, because `classifyTarget` supports all three. What it rejects is prose —
 * a sentence, a commit message, a wrap-up summary — which is the shape that
 * actually reached this code and put two content-free skills in the registry.
 */
export function isRoutableSkillTarget(target: string): boolean {
  const trimmed = target.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SKILL_TARGET_LENGTH) {
    return false;
  }
  if (/[\n\r]/.test(trimmed)) {
    return false;
  }
  // Sentence punctuation is the tell that separates a target from prose. A path
  // and a symbol carry neither; a summary carries at least one.
  return !/[.!?;:—–]|\s-\s/.test(trimmed.replace(/\.[a-z0-9]+$/i, ""));
}

export function normalizeProjectSkillFormat(value: string | undefined): ProjectSkillFormat {
  if (value === "single" || value === "package" || value === "auto") {
    return value;
  }

  return "auto";
}

async function writeProjectSkillPackage({
  projectRoot,
  packageRoot,
  moduleName,
  skillName,
  target,
  note,
  origin,
  evidence,
  format,
}: {
  projectRoot: string;
  packageRoot: string;
  moduleName: string;
  skillName: string;
  target: string;
  note?: string | undefined;
  origin?: SkillOrigin | undefined;
  evidence: Evidence;
  format: ProjectSkillFormat;
}): Promise<void> {
  const packageFormat = format === "single" ? "single" : "package";
  const skillContent = renderProjectSkill({ moduleName, skillName, target, note, origin, evidence, packageFormat });

  // Security write seam, mirroring `keryx wiki collect`'s guard before publishing
  // a generated page (src/wiki/service.ts) and `keryx memory new`'s
  // writeCanonicalEntry (src/memory/write.ts): SKILL.md is read as agent routing
  // instructions, so its content is scanned BEFORE anything reaches disk. A
  // blocked write refuses outright rather than landing unscanned content that
  // would steer every future agent turn that reads this skill.
  const relativeSkillMdPath = toPosix(path.join(path.relative(projectRoot, packageRoot), "SKILL.md"));
  const guard = await guardOutput({ cwd: projectRoot, content: skillContent, target: "skill", source: "generated", path: relativeSkillMdPath });
  const output = prepareOutputForPersistence(guard, skillContent);
  if (!output.allowed) {
    throw new Error(`Project skill blocked by the security gate: ${output.reason}`);
  }

  // Every write is contained to the project: writeContained creates the
  // package's directories and refuses a symlink on the way that resolves out
  // of the project (flow 360, G-001).
  const packageRel = toPosix(path.relative(projectRoot, packageRoot));
  const write = (file: string, content: string): Promise<void> =>
    writeContained(projectRoot, `${packageRel}/${file}`, content);

  // Hashed after the gate, so the record is of the bytes on disk.
  await write("SKILL.md", withInstalledHash(output.content));

  if (!(await pathExists(path.join(packageRoot, "skill-changelog.md")))) {
    await write("skill-changelog.md", renderSkillChangelog({ moduleName, skillName, target }));
  }

  if (packageFormat === "package") {
    await write("references/context.md", renderReferenceContext({ moduleName, skillName, target, evidence }));
    await write("templates/README.md", renderTemplatesReadme({ moduleName, skillName }));
    await write("verification.md", renderVerification({ moduleName, skillName, evidence }));
  }
}

async function collectEvidence(projectRoot: string, target: string): Promise<Evidence> {
  const absoluteTarget = path.resolve(projectRoot, target);
  const targetExists = await pathExists(absoluteTarget);
  const targetKind = await classifyTarget(absoluteTarget, targetExists);
  const maybeRelativeTarget = targetExists ? toPosix(path.relative(projectRoot, absoluteTarget)) : undefined;

  const graphArtifacts = await existingRelativePaths(projectRoot, [
    ".metaproject/data/gdgraph/artifacts/summary.md",
    ".metaproject/data/gdgraph/artifacts/module-map.json",
  ]);
  const ctxArtifacts = await existingRelativePaths(projectRoot, [
    ".metaproject/data/gdctx/artifacts/latest.md",
  ]);
  const wikiArtifacts = await existingRelativePaths(projectRoot, [
    ".metaproject/wiki/index.md",
  ]);

  return {
    targetExists,
    targetKind,
    targetPath: maybeRelativeTarget,
    graphArtifacts,
    ctxArtifacts,
    wikiArtifacts,
  };
}

async function classifyTarget(
  absoluteTarget: string,
  targetExists: boolean,
): Promise<Evidence["targetKind"]> {
  if (!targetExists) {
    return "symbol-or-concept";
  }

  const stats = await stat(absoluteTarget);
  return stats.isDirectory() ? "directory" : "file";
}

async function existingRelativePaths(projectRoot: string, candidates: string[]): Promise<string[]> {
  const existing: string[] = [];
  for (const candidate of candidates) {
    if (await pathExists(path.join(projectRoot, candidate))) {
      existing.push(candidate);
    }
  }

  return existing;
}

function collectWarnings(evidence: Evidence, format: ProjectSkillFormat): string[] {
  const warnings: string[] = [];
  if (!evidence.targetExists) {
    warnings.push("Target was not found as a file or directory; generated skill treats it as a symbol or concept.");
  }
  if (evidence.graphArtifacts.length === 0) {
    warnings.push("No gdgraph artifacts found; run keryx gdgraph build for stronger evidence.");
  }
  if (evidence.ctxArtifacts.length === 0) {
    warnings.push("No gdctx artifact found; run keryx ctx commands when deeper compact context is needed.");
  }
  if (evidence.wikiArtifacts.length === 0) {
    warnings.push("No gdwiki index found; add wiki pages for domain and architecture evidence.");
  }
  if (format === "auto") {
    warnings.push("Format auto selected package format for this first implementation slice.");
  }

  return warnings;
}

function filesForPackage(packageRoot: string, format: ProjectSkillFormat): string[] {
  const base = [
    path.join(packageRoot, "SKILL.md"),
    path.join(packageRoot, "skill-changelog.md"),
  ];
  if (format === "single") {
    return base;
  }

  return [
    ...base,
    path.join(packageRoot, "verification.md"),
    path.join(packageRoot, "references", "context.md"),
    path.join(packageRoot, "templates", "README.md"),
  ];
}

function renderProjectSkill({
  moduleName,
  skillName,
  target,
  note,
  origin,
  evidence,
  packageFormat,
}: {
  moduleName: string;
  skillName: string;
  target: string;
  note?: string | undefined;
  origin?: SkillOrigin | undefined;
  evidence: Evidence;
  packageFormat: "single" | "package";
}): string {
  // The note is prose, so it belongs in prose. It is rendered once, under
  // Purpose, and never interpolated into `target`, the frontmatter description,
  // or the "When To Use" match list — those four are what routing and
  // verification read, and a sentence in any of them makes the skill unmatchable.
  const noteLine = note && note.trim().length > 0 ? `\n\n${note.trim()}` : "";
  // Provenance goes in the metadata header, one `Label: value` per line, the
  // same shape `parseSkillMetadata` (gdskills/verify.ts) already reads. Absent
  // for a skill with no external source — an empty `Origin:` would be a claim
  // that there is one.
  const originLines = origin
    ? `\nOrigin: ${origin.ref}\nOrigin Hash: ${origin.hash}\nImported At: ${origin.importedAt}`
    : "";
  const header = `Version: ${DEFAULT_SKILL_VERSION}
Target: ${target}
Module: ${moduleName}${originLines}
Status: active
Last Verified: never`;
  // With an origin the header goes directly after the frontmatter, where an
  // import puts it and where it is found when the installed text is hashed.
  const [headerAfterFrontmatter, headerUnderTitle] = origin ? [`${header}\n`, ""] : ["", `${header}\n\n`];
  const filesToRead = evidence.targetPath
    ? `- \`${evidence.targetPath}\``
    : "- Resolve target with `keryx gdgraph affected <target>` or compact search before broad reads.";
  const evidenceRefs = [
    ...evidence.graphArtifacts,
    ...evidence.ctxArtifacts,
    ...evidence.wikiArtifacts,
  ];
  const evidenceRows = evidenceRefs.length > 0
    ? evidenceRefs.map((entry) => `- \`${entry}\``).join("\n")
    : "- No generated evidence artifacts were available when this skill was created.";
  const referenceHint = packageFormat === "package"
    ? "\nRead `references/context.md` for the initial evidence snapshot when details are needed."
    : "";

  return `---
name: ${moduleName}-${skillName}
description: Use when working with ${target} in module ${moduleName}; prefer this project-local skill before generic guidance.
---
${headerAfterFrontmatter}
# ${titleize(skillName)} Skill

${headerUnderTitle}## Purpose

Provide project-local guidance for creating, changing, reviewing, and verifying work related to \`${target}\`.${noteLine}${referenceHint}

## When To Use

- The task mentions \`${target}\`, \`${skillName}\`, or module \`${moduleName}\`.
- The task changes nearby files, stores, components, services, tests, or domain rules.
- The agent needs local patterns before applying generic implementation guidance.

## Evidence

<!-- gdskills:generated:start section="evidence" source="target,gdgraph,gdctx,gdwiki" -->
- Target kind: \`${evidence.targetKind}\`
- Target exists: \`${String(evidence.targetExists)}\`
${evidenceRows}
<!-- gdskills:generated:end -->

## Files To Read

<!-- gdskills:generated:start section="files-to-read" source="target" -->
${filesToRead}
<!-- gdskills:generated:end -->

## Architecture Rules

- Preserve the existing module boundaries around \`${moduleName}\`.
- Check graph affected context before changing public exports, shared stores, service APIs, adapters, or templates.
- Keep reusable logic in the established local layer instead of adding cross-module coupling.

## Business Rules

- Read related wiki pages before changing user-visible behavior or domain decisions.
- If wiki coverage is missing, document the discovered rule in gdwiki or Documentation Memory after implementation.

## Implementation Patterns

- Start from existing nearby files and tests.
- Use gdctx for compact reads, command output, diffs, and logs before loading large raw files.
- Keep changes scoped to the target entity and directly affected collaborators.

## Create Workflow

1. Resolve the exact target and related files through gdgraph or compact search.
2. Read this skill and the generated context reference when present.
3. Identify local patterns from neighboring implementation and tests.
4. Ask only for missing product or domain decisions that cannot be inferred.
5. Implement the smallest coherent change and run focused verification.

## Refactor Workflow

1. Build affected context before moving or renaming files.
2. Preserve public contracts unless the task explicitly changes them.
3. Update tests, wiki, memory, and this skill when the pattern changes.

## Questions To Ask

- What behavior or contract changes, if any?
- Should this follow an existing entity pattern or introduce a new one?
- Which tests or scenarios prove the change?

## Testing Rules

- Prefer nearby tests and module-level conventions.
- Cover behavior, edge cases, and regression risks that match the change.
- Record unavailable verification in the final answer.

## Review Checklist

- Target and affected files were found through Metaproject context tools before broad search.
- Local architecture and business rules were checked.
- Tests or explicit verification evidence exist.
- Skill updates are proposed when implementation reveals a reusable pattern or mistake.

## Anti-patterns

- Duplicating module-specific rules into unrelated modules.
- Editing generated or runtime-only artifacts as the canonical source.
- Treating this skill as fresher than source code when verification is stale.

## Review Lessons

- No review lessons recorded yet.

## Verification

- Verification status: see \`verification.md\` (written by \`keryx skills verify\`).
- Run: \`keryx skills verify ${moduleName}/${skillName}\`
`;
}

function renderSkillChangelog({
  moduleName,
  skillName,
  target,
}: {
  moduleName: string;
  skillName: string;
  target: string;
}): string {
  return `# ${titleize(skillName)} Skill Changelog

Version: 0.1.0

## 0.1.0 - ${today()}

- Reason: initial project-skill creation.
- Source: \`keryx skills create\`.
- Module: \`${moduleName}\`.
- Target: \`${target}\`.
- Changed sections: all initial sections.
- Confidence: medium.
- Applied mode: manual.
`;
}

function renderReferenceContext({
  moduleName,
  skillName,
  target,
  evidence,
}: {
  moduleName: string;
  skillName: string;
  target: string;
  evidence: Evidence;
}): string {
  const artifacts = [
    ...evidence.graphArtifacts,
    ...evidence.ctxArtifacts,
    ...evidence.wikiArtifacts,
  ];
  const artifactList = artifacts.length > 0
    ? artifacts.map((entry) => `- \`${entry}\``).join("\n")
    : "- No generated artifacts were available.";

  return `# ${titleize(skillName)} Context

Version: 0.1.0

## Target

- Module: \`${moduleName}\`
- Target: \`${target}\`
- Target kind: \`${evidence.targetKind}\`
- Target exists: \`${String(evidence.targetExists)}\`

## Evidence Sources

${artifactList}

## Notes For Agents

- Treat this file as an initial context snapshot.
- Verify claims against source code before editing.
- Use gdgraph, gdctx, gdwiki, Code Health and Documentation Memory to refresh evidence when needed.
`;
}

function renderTemplatesReadme({
  moduleName,
  skillName,
}: {
  moduleName: string;
  skillName: string;
}): string {
  return `# Templates

Version: 0.1.0

This directory stores reusable templates for project skill \`${moduleName}/${skillName}\`.

Add templates only when a repeated implementation pattern becomes stable enough to reuse.
`;
}

function renderVerification({
  moduleName,
  skillName,
  evidence,
}: {
  moduleName: string;
  skillName: string;
  evidence: Evidence;
}): string {
  return `# ${titleize(skillName)} Verification

Version: 0.1.0

Status: not-verified
Module: ${moduleName}
Skill: ${skillName}
Last Verified: never

## Initial Signals

- Target exists: \`${String(evidence.targetExists)}\`
- Graph artifacts: \`${String(evidence.graphArtifacts.length > 0)}\`
- Context artifacts: \`${String(evidence.ctxArtifacts.length > 0)}\`
- Wiki artifacts: \`${String(evidence.wikiArtifacts.length > 0)}\`

## Next Verification Command

\`\`\`bash
keryx skills verify ${moduleName}/${skillName}
\`\`\`
`;
}

/** Add or replace one skill in the registry and the catalog, for a writer that wrote the package itself. */
export async function registerProjectSkill(projectRoot: string, entry: ProjectSkillRegistryEntry): Promise<void> {
  await withFileLock(path.join(projectRoot, PROJECT_SKILLS_LOCK_PATH), async () => {
    await updateManifest(projectRoot, entry);
    await updateSkillsCatalog(projectRoot);
  });
}

/** The registered project skills; none when the manifest is missing or lists none. */
export async function readProjectSkillRegistry(projectRoot: string): Promise<ProjectSkillRegistryEntry[]> {
  const manifest = await readJsonFileOr<MetaprojectManifest>(path.join(projectRoot, PROJECT_SKILLS_MANIFEST_PATH), {});
  return manifest.modules?.gdskills?.projectSkillRegistry ?? [];
}

/** Drop one skill from the registry and the catalog. The package's files are the caller's. */
export async function unregisterProjectSkill(projectRoot: string, packagePath: string): Promise<void> {
  await withFileLock(path.join(projectRoot, PROJECT_SKILLS_LOCK_PATH), async () => {
    const manifest = await readJsonFileOr<MetaprojectManifest>(path.join(projectRoot, PROJECT_SKILLS_MANIFEST_PATH), {});
    const gdskills = manifest.modules?.gdskills;
    const registry = gdskills?.projectSkillRegistry ?? [];
    const kept = registry.filter((entry) => entry.path !== packagePath);
    if (gdskills !== undefined && kept.length < registry.length) {
      gdskills.projectSkillRegistry = kept;
      await writeContained(projectRoot, PROJECT_SKILLS_MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
    } else if (!(await isInSkillsCatalog(projectRoot, packagePath))) {
      return;
    }
    await updateSkillsCatalog(projectRoot);
  });
}

/** Whether the catalog has a row for the package: a run that stopped after the registry left the two apart. */
export async function isInSkillsCatalog(projectRoot: string, packagePath: string): Promise<boolean> {
  const catalogPath = path.join(projectRoot, PROJECT_SKILLS_CATALOG_PATH);
  if (!(await pathExists(catalogPath))) return false;
  const lines = (await readFile(catalogPath, "utf8")).split("\n");
  return lines.some((line) => parseProjectSkillCatalogRow(line)?.path === packagePath);
}

async function updateManifest(
  projectRoot: string,
  entry: ProjectSkillRegistryEntry,
): Promise<void> {
  const manifestPath = path.join(projectRoot, PROJECT_SKILLS_MANIFEST_PATH);
  const manifest = await readJsonFileOr<MetaprojectManifest>(manifestPath, {});
  manifest.modules ??= {};
  manifest.modules.gdskills ??= {};

  const registry = manifest.modules.gdskills.projectSkillRegistry ?? [];
  const nextRegistry = [
    ...registry.filter((existing) => existing.path !== entry.path),
    entry,
  ].sort((a, b) => projectSkillKey(a).localeCompare(projectSkillKey(b)));

  manifest.modules.gdskills.projectSkillRegistry = nextRegistry;
  await writeContained(projectRoot, PROJECT_SKILLS_MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
}

async function updateSkillsCatalog(projectRoot: string): Promise<void> {
  const catalogPath = path.join(projectRoot, PROJECT_SKILLS_CATALOG_PATH);
  const registry = await readProjectSkillRegistry(projectRoot);
  const rows = registry.length > 0
    ? registry.map(projectSkillCatalogRow).join("\n")
    : PROJECT_SKILLS_CATALOG_EMPTY_ROW;
  const section = `${PROJECT_SKILLS_CATALOG_START}
## Project Skills

| Module | Skill | Target | Entry |
|---|---|---|---|
${rows}
${PROJECT_SKILLS_CATALOG_END}`;

  const current = (await pathExists(catalogPath))
    ? await readFile(catalogPath, "utf8")
    : "# Metaproject Skills Catalog\n";

  const start = PROJECT_SKILLS_CATALOG_START;
  const end = PROJECT_SKILLS_CATALOG_END;
  const startIndex = current.indexOf(start);
  const endIndex = current.indexOf(end);
  const next = startIndex >= 0 && endIndex > startIndex
    ? `${current.slice(0, startIndex).trimEnd()}\n\n${section}\n${current.slice(endIndex + end.length).trimStart()}`
    : `${current.trimEnd()}\n\n${section}\n`;

  await writeContained(projectRoot, PROJECT_SKILLS_CATALOG_PATH, next);
}

function inferModule(target: string): string {
  const normalized = toPosix(target).replace(/^\.\//, "");
  const parts = normalized.split("/").filter(Boolean);
  if (parts[0] === "src" && parts[1]) {
    return parts[1];
  }

  if (parts[0] && !parts[0].includes(".")) {
    return parts[0];
  }

  return "general";
}

function inferSkillName(target: string): string {
  const normalized = target.trim().replace(/[#:]+/g, "/");
  const base = path.basename(normalized).replace(/\.[^.]+$/, "");
  return base || "entity";
}

/**
 * The directory name a module or a package is written under. Exported so a
 * caller that decides on a name before the write — `keryx skills import`'s
 * bundled-name and already-exists guards — tests the name that gets written.
 */
export function projectSkillSlug(value: string): string {
  return slugOf(value) || "entity";
}

/**
 * Whether `value` has a slug of its own — at least one ASCII letter or digit.
 * A name without one (`___`, `ревью`) gets {@link projectSkillSlug}'s fallback,
 * a name nobody chose; `keryx skills import` refuses it instead (flow 360, G-012).
 */
export function hasProjectSkillSlug(value: string): boolean {
  return slugOf(value) !== "";
}

function slugOf(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function titleize(value: string): string {
  return value
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}
