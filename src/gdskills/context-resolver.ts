// Decides, from the files on disk and the arguments alone, which project rules and
// project skills a code-writing or test-writing worker must read, and which are
// only listed. The result is the record the worker's `project_context_applied` is
// checked against. Nothing here asks a model anything.

import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { isPathInside, pathExists } from "../lib/fs";
import { writeContained } from "../lib/contained-write";
import { matchesAnyGlobWithBraces } from "../lib/glob";
import { resolveMaxBytes, type ProjectContextSource } from "./project-context-config";
import { resolveReferences } from "./reference-entries";
import { isDocumentCitation, loadReferences, normaliseCitedPath, REFERENCES_PATH, type ReferenceCondition, type ReferenceDeclaration } from "./references-config";
import { PROJECT_RULES_DIR, projectRulePathFor, readProjectRuleRegistry, sha256Hex, type ProjectRuleRegistryEntry } from "./project-rules";
import { PROJECT_SKILLS_MANIFEST_PATH, resolveOriginPath, type ProjectSkillRegistryEntry } from "./project-skills";
import { MOVED_RULES, movedToPackId } from "./retired-rules";
import { canonicalRuleReference, movedRuleReference } from "./rule-references";
import { parseRuleFrontmatter, type RuleFrontmatter } from "./rule-frontmatter";
import { frontmatterList, frontmatterScalar } from "./skill-frontmatter";
import { readJsonFileOr } from "../lib/json";

export type ContextFor = "implement" | "test" | "review";
export type ContextKind = "rule" | "skill" | "contract";

export type ContextEntry = {
  kind: ContextKind;
  source: "project" | "bundled";
  /** Project-relative, posix; an absolute path for a linked rule whose origin is outside the project. */
  path: string;
  sha256: string;
  bytes: number;
  reason: string;
  tier: "must_read" | "on_demand";
  description?: string;
  index?: true;
  linked?: true;
  shadows?: string;
  /** Other project paths holding the same bytes (same sha256); citing any of them counts. */
  also_at?: string[];
  /** Declared references only: the section that matters, from `references.json`. */
  anchor?: string;
  /** Declared references with an anchor: UTF-8 size of the section, the bytes the obligation and the budget count. */
  section_bytes?: number;
  /** Declared references only: where the document applies, so an `on_demand` entry says why it was not required. */
  condition?: ReferenceCondition;
};

export type ContextBudget = { limitBytes: number; usedBytes: number; exceeded: boolean; limitSource: ProjectContextSource };

export type ProjectContextResolution = {
  schema: 1;
  for: ContextFor;
  files: string[];
  entries: ContextEntry[];
  budget: ContextBudget;
  warnings: string[];
  /** Present only when the project has a references file: cited documents it does not declare. */
  undeclared?: string[];
};

export type ResolveContextInput = {
  projectRoot: string;
  files: readonly string[];
  taskType?: string;
  for: ContextFor;
  /** The `--max-bytes` flag. */
  maxBytes?: number;
  /** What the task is about; matched against the keywords of declared references. Cut to {@link TASK_TEXT_MAX_CHARS}. */
  taskText?: string;
};

/** The most task text matched against keywords, in characters. */
export const TASK_TEXT_MAX_CHARS = 4000;

/** The text cut to {@link TASK_TEXT_MAX_CHARS} characters (code points, never half a pair), and whether it was cut. */
export function truncateTaskText(text: string): { text: string; truncated: boolean } {
  const chars = Array.from(text);
  return chars.length > TASK_TEXT_MAX_CHARS ? { text: chars.slice(0, TASK_TEXT_MAX_CHARS).join(""), truncated: true } : { text, truncated: false };
}

/** An always-apply rule bigger than this is a routing index: listed, never read in full up front. */
export const INDEX_THRESHOLD_BYTES = 30720;
/** A cited contract file bigger than this is not listed. */
export const CONTRACT_MAX_BYTES = 262144;

export const LAST_RESOLVE_PATH = ".metaproject/data/skills/project-context/last.json";

const BUNDLED_RULES_DIR = ".metaproject/rules/core";
/** Where `keryx skills install --target keryx-shell` puts a stack pack's rules: `<pack>/<file>.mdc`, scoped by `paths:`. */
const STACK_RULES_DIR = ".metaproject/rules/stacks";

const ALWAYS_RULES = ["tdd-workflow", "error-handling", "solid-principles"];
/**
 * Rules a task type loads. A bare name is a core rule; `stacks/<pack>/<name>`
 * is a stack-pack rule (ADR-0001 P4), loaded only when the project's stack
 * installed that pack, so a backend task in a project without React no longer
 * loads React rules.
 */
const TYPE_RULES: Record<string, string[]> = {
  ui_component: [
    "stacks/react/code-style-patterns",
    "stacks/ts-js-node/coding-style",
    "frontend-assistant",
    "stacks/storybook/storybook-guidelines",
  ],
  store_logic: ["stacks/react/code-style-patterns", "stacks/mobx/mobx-store-template"],
  service_api: ["stacks/nestjs/nestjs-dto", "api-contracts"],
};

/**
 * The activity rule of each role (ADR-0001 D5): how to apply the layers in
 * that role. It sets scope and method and rates nothing. It leads the bundled
 * rules — after the project's own entries, its references and contracts, and
 * ahead of the stack packs and the core rules.
 */
const ACTIVITY_RULES: Record<ContextFor, string> = {
  implement: "activity/implement",
  test: "activity/test",
  review: "activity/review",
};

/** Project-relative path of a bundled rule named in `ALWAYS_RULES`/`TYPE_RULES`/`CONDITIONAL_RULES`/`ACTIVITY_RULES`. */
function bundledRulePath(name: string): string {
  return name.startsWith("stacks/") || name.startsWith("activity/") ? `.metaproject/rules/${name}.mdc` : `${BUNDLED_RULES_DIR}/${name}.mdc`;
}
const TEST_RULES = ["tdd-workflow"];

/**
 * A core rule for some work only. It is must_read when the task text, a file path or a
 * file's content names its subject; otherwise it is listed on_demand with its description.
 */
type ConditionalRule = { name: string; for: readonly ContextFor[]; text: RegExp; path: RegExp; content?: RegExp };
export const CONDITIONAL_RULES: readonly ConditionalRule[] = [
  {
    name: "security-baseline",
    for: ["implement"],
    text: /\b(auth\w*|log ?in|passwords?|secrets?|tokens?|credentials?|api[ _-]?keys?|oauth|jwt|cookies?|permissions?|encrypt\w*|crypto\w*|saniti[sz]\w*|injection|uploads?)\b/i,
    path: /(^|[/._-])(auth\w*|security|crypto|login|sessions?|secrets?|permissions?)([/._-]|$)/i,
  },
  {
    name: "async-patterns",
    for: ["implement", "test"],
    text: /\b(async|await|promises?|concurren\w*|parallel\w*|queues?|retry|retries|timeouts?|streams?|websockets?)\b/i,
    path: /(^|[/._-])(queues?|workers?|jobs?|streams?)([/._-]|$)/i,
    content: /\bawait\b|\.then\(|\bnew Promise\b/,
  },
  {
    // Shared state across processes: lock files, temp+rename writes, JSONL appends, child fan-out.
    name: "concurrency-patterns",
    for: ["implement"],
    text: /\b(lock ?files?|file locks?|multi[- ]session|concurrent (writes?|sessions?|processes)|jsonl|atomic writes?|child process\w*|spawn\w*|fan[- ]?out)\b/i,
    path: /(^|[/._-])(locks?|lockfile|journal|jsonl|spawn\w*)([/._-]|$)/i,
    content: /\bwriteFileSync\b|\brenameSync\b|\bappendFile(Sync)?\b|\bspawn\(|\bexecFile\(/,
  },
  {
    // keryx's own CLI decisions: exit codes, stdout vs stderr, --json shape, flag rename/removal.
    name: "cli-interface-design",
    for: ["implement"],
    text: /\b(cli|command[- ]line|subcommands?|exit codes?|stdout|stderr|cli flags?)\b|(?<![\w-])--[a-z][\w-]*/i,
    path: /^src\/(commands\/|cli(-registry)?\.ts$)/,
  },
];

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function bundledRuleNames(forWhat: ContextFor, taskType: string | undefined): string[] {
  const activity = ACTIVITY_RULES[forWhat];
  if (forWhat === "review") return [activity];
  if (forWhat === "test") return [activity, ...TEST_RULES];
  const names = [activity, ...ALWAYS_RULES];
  const byType = taskType === "mixed" ? ["ui_component", "store_logic", "service_api"].flatMap((type) => TYPE_RULES[type] ?? []) : (TYPE_RULES[taskType ?? ""] ?? []);
  for (const name of byType) if (!names.includes(name)) names.push(name);
  return names;
}

/** Front-matter lists split on commas; a brace glob such as `*.{ts,tsx}` has to be put back together. */
function mergeBraceFragments(globs: readonly string[]): string[] {
  const merged: string[] = [];
  let pending: string | undefined;
  for (const piece of globs) {
    const text = pending === undefined ? piece : `${pending},${piece}`;
    const open = (text.match(/\{/g) ?? []).length;
    const close = (text.match(/\}/g) ?? []).length;
    if (open > close) pending = text;
    else {
      merged.push(text);
      pending = undefined;
    }
  }
  if (pending !== undefined) merged.push(pending);
  return merged;
}

const hasWildcard = (glob: string): boolean => /[*?{[]/.test(glob);

function normaliseFiles(projectRoot: string, files: readonly string[], warnings: string[]): string[] {
  const kept = new Set<string>();
  for (const raw of files) {
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    const relative = path.isAbsolute(trimmed) ? path.relative(projectRoot, trimmed) : path.normalize(trimmed);
    const posix = relative.split(path.sep).join("/");
    if (posix === ".." || posix.startsWith("../") || path.isAbsolute(posix)) {
      warnings.push(`${raw}: outside the project root; ignored.`);
      continue;
    }
    kept.add(posix.replace(/^\.\//, ""));
  }
  return [...kept].sort(compare);
}

type RuleCandidate = {
  ref: string;
  path: string;
  text: string;
  sha256: string;
  bytes: number;
  front: RuleFrontmatter;
  linked: boolean;
  /** Every ref this content is reachable under; more than one after a same-sha256 merge. */
  refs: string[];
  alsoAt: string[];
};

async function listRuleFiles(projectRoot: string, relative = ""): Promise<string[]> {
  const found: string[] = [];
  let entries;
  try {
    entries = await readdir(path.join(projectRoot, PROJECT_RULES_DIR, relative), { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const ref = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await listRuleFiles(projectRoot, ref)));
    else if (entry.isFile() && /\.mdc?$/.test(entry.name)) found.push(ref);
  }
  return found;
}

/** Refs of the rule files copied under `.metaproject/rules/project/`. */
export async function listRuleRefs(projectRoot: string): Promise<string[]> {
  return listRuleFiles(projectRoot);
}

async function readText(absolute: string): Promise<string | undefined> {
  try {
    return await readFile(absolute, "utf8");
  } catch {
    return undefined;
  }
}

function candidateOf(ref: string, pathValue: string, text: string, linked: boolean): RuleCandidate {
  const front = parseRuleFrontmatter(text);
  return { ref, path: pathValue, text, sha256: sha256Hex(text), bytes: Buffer.byteLength(text), front: { ...front, globs: mergeBraceFragments(front.globs) }, linked, refs: [ref], alsoAt: [] };
}

const segments = (value: string): number => value.split("/").length;
const withoutCorePrefix = (ref: string): string => (ref.startsWith("core/") ? ref.slice("core/".length) : ref);

/** Two paths with one sha256 are one rule: the shallower path leads, the rest go to `alsoAt`. */
function mergeSameContent(candidates: readonly RuleCandidate[]): RuleCandidate[] {
  const bySha = new Map<string, RuleCandidate[]>();
  for (const candidate of candidates) bySha.set(candidate.sha256, [...(bySha.get(candidate.sha256) ?? []), candidate]);
  const merged: RuleCandidate[] = [];
  for (const group of bySha.values()) {
    const [primary, ...rest] = [...group].sort((a, b) => segments(a.path) - segments(b.path) || compare(a.path, b.path));
    merged.push({ ...primary!, refs: group.map((member) => member.ref), alsoAt: rest.map((member) => member.path) });
  }
  return merged.sort((a, b) => compare(a.ref, b.ref));
}

async function collectProjectRules(projectRoot: string, warnings: string[]): Promise<RuleCandidate[]> {
  const registry = new Map<string, ProjectRuleRegistryEntry>((await readProjectRuleRegistry(projectRoot)).map((entry) => [entry.ref, entry]));
  const refs = new Set<string>([...(await listRuleFiles(projectRoot)), ...registry.keys()]);
  const candidates: RuleCandidate[] = [];
  for (const ref of [...refs].sort(compare)) {
    const copy = await readText(path.join(projectRoot, projectRulePathFor(ref)));
    if (copy !== undefined) {
      candidates.push(candidateOf(ref, projectRulePathFor(ref), copy, false));
      continue;
    }
    const entry = registry.get(ref);
    if (entry === undefined || entry.mode !== "link") continue;
    const origin = resolveOriginPath(entry.origin, projectRoot);
    const text = await readText(origin);
    if (text === undefined) {
      warnings.push(`${ref}: the linked file ${origin} cannot be read; the rule is excluded. Fix the link or run \`keryx skills update --rules\`.`);
      continue;
    }
    if (sha256Hex(text) !== entry.sha256) {
      warnings.push(`${ref}: the linked file ${origin} changed since it was linked; the rule is excluded. Review it, then run \`keryx skills update --rules\`.`);
      continue;
    }
    candidates.push(candidateOf(ref, origin, text, true));
  }
  return mergeSameContent(candidates);
}

type Selected = { candidate: RuleCandidate; reason: string; sortKey: [number, number]; shadows?: string };

function selectRules(
  candidates: readonly RuleCandidate[],
  files: readonly string[],
  taskType: string | undefined,
  bundled: ReadonlyMap<string, string>,
): Selected[] {
  const selected: Selected[] = [];
  for (const candidate of candidates) {
    // `core/<name>.mdc` is the slot `keryx skills import` gives a cited rule keryx also ships: it replaces the bundled `<name>.mdc` as a flat one does.
    const shadowsPath = candidate.refs.map((ref) => bundled.get(ref) ?? bundled.get(withoutCorePrefix(ref))).find((found) => found !== undefined);
    const matching = candidate.front.globs.filter((glob) => files.some((file) => matchesAnyGlobWithBraces(file, [glob])));
    const base = { candidate, ...(shadowsPath !== undefined ? { shadows: shadowsPath } : {}) };
    if (matching.length > 0) {
      const ranked = matching
        .map((glob) => ({ glob, count: files.filter((file) => matchesAnyGlobWithBraces(file, [glob])).length }))
        .sort((a, b) => Number(hasWildcard(a.glob)) - Number(hasWildcard(b.glob)) || a.count - b.count || compare(a.glob, b.glob));
      const best = ranked[0]!;
      selected.push({ ...base, reason: `glob:${best.glob}`, sortKey: [hasWildcard(best.glob) ? 1 : 0, best.count] });
    } else if (candidate.front.alwaysApply) {
      selected.push({ ...base, reason: "always", sortKey: [2, 0] });
    } else if (taskType !== undefined && candidate.front.taskTypes.includes(taskType)) {
      selected.push({ ...base, reason: `task-type:${taskType}`, sortKey: [2, 0] });
    } else if (shadowsPath !== undefined) {
      selected.push({ ...base, reason: "replaces-bundled", sortKey: [3, 0] });
    }
  }
  return selected.sort(
    (a, b) => a.sortKey[0] - b.sortKey[0] || a.sortKey[1] - b.sortKey[1] || a.candidate.bytes - b.candidate.bytes || compare(a.candidate.path, b.candidate.path),
  );
}

/** One file name under two project paths with different content is a real conflict; both stay listed. */
function conflictWarnings(selected: readonly RuleCandidate[]): string[] {
  const byName = new Map<string, string[]>();
  for (const candidate of selected) {
    const name = withoutCorePrefix(candidate.ref);
    byName.set(name, [...(byName.get(name) ?? []), candidate.path]);
  }
  return [...byName]
    .filter(([, found]) => found.length > 1)
    .sort((a, b) => compare(a[0], b[0]))
    .map(([name, found]) => `${name}: found at ${found.join(" and ")} with different content; both are listed. Keep one copy or reconcile them.`);
}

function skillMatches(entry: ProjectSkillRegistryEntry, files: readonly string[], taskType: string | undefined): string | undefined {
  if (taskType !== undefined && entry.taskTypes?.includes(taskType)) return `task-type:${taskType}`;
  const target = entry.target.trim();
  if (target === "") return undefined;
  const prefix = target.replace(/\/+$/, "");
  const hit = files.some((file) => matchesAnyGlobWithBraces(file, [target]) || file === prefix || file.startsWith(`${prefix}/`));
  return hit ? "route" : undefined;
}

async function collectSkills(projectRoot: string, forWhat: ContextFor, files: readonly string[], taskType: string | undefined): Promise<ContextEntry[]> {
  if (forWhat === "review") return [];
  const manifest = await readJsonFileOr<{ modules?: { gdskills?: { projectSkillRegistry?: ProjectSkillRegistryEntry[] } } }>(
    path.join(projectRoot, PROJECT_SKILLS_MANIFEST_PATH),
    {},
  );
  const registry = manifest.modules?.gdskills?.projectSkillRegistry;
  if (!Array.isArray(registry)) return [];
  const module = forWhat === "test" ? "testing" : "implementation";
  const entries: ContextEntry[] = [];
  for (const skill of registry) {
    if (skill.module !== module || skill.status !== "active" || typeof skill.path !== "string" || typeof skill.target !== "string") continue;
    const reason = skillMatches(skill, files, taskType);
    if (reason === undefined) continue;
    const skillPath = `${skill.path.replace(/\/+$/, "")}/SKILL.md`;
    const text = await readText(path.join(projectRoot, skillPath));
    if (text === undefined) continue;
    const description = frontmatterScalar(text, "description") ?? "";
    entries.push({
      kind: "skill",
      source: "project",
      path: skillPath,
      sha256: sha256Hex(text),
      bytes: Buffer.byteLength(text),
      reason,
      tier: "must_read",
      ...(description !== "" ? { description } : {}),
    });
  }
  return entries.sort((a, b) => compare(a.path, b.path));
}

/**
 * Where a named bundled rule is installed in this project: its own path, or —
 * for a rule ADR-0001 P4 moved into a pack that is not installed here — the
 * unmodified core copy `keryx update` kept for it, so the rule still loads
 * until the pack is installed (review RT2-2). `undefined` when neither exists.
 */
async function installedBundledRulePath(projectRoot: string, name: string): Promise<string | undefined> {
  const rel = bundledRulePath(name);
  if (await pathExists(path.join(projectRoot, rel))) return rel;
  const kept = MOVED_PACK_RULE_NAMES.get(rel);
  if (kept === undefined) return undefined;
  const core = `${BUNDLED_RULES_DIR}/${kept}`;
  return (await pathExists(path.join(projectRoot, core))) ? core : undefined;
}

async function collectBundled(projectRoot: string, names: readonly string[]): Promise<ContextEntry[]> {
  const entries: ContextEntry[] = [];
  for (const name of names) {
    const rel = await installedBundledRulePath(projectRoot, name);
    if (rel === undefined) continue;
    const text = await readText(path.join(projectRoot, rel));
    if (text === undefined) continue;
    entries.push({ kind: "rule", source: "bundled", path: rel, sha256: sha256Hex(text), bytes: Buffer.byteLength(text), reason: "bundled-default", tier: "must_read" });
  }
  return entries;
}

const conditionalRulesFor = (forWhat: ContextFor, always: readonly string[]): ConditionalRule[] =>
  CONDITIONAL_RULES.filter((rule) => rule.for.includes(forWhat) && !always.includes(rule.name));

/** Why a conditional rule applies to this task, or undefined when nothing names its subject. */
async function conditionalReason(rule: ConditionalRule, projectRoot: string, files: readonly string[], taskText: string): Promise<string | undefined> {
  const word = rule.text.exec(taskText)?.[0];
  if (word !== undefined) return `task-text:${word.toLowerCase()}`;
  const byPath = files.find((file) => rule.path.test(file));
  if (byPath !== undefined) return `file:${byPath}`;
  if (rule.content === undefined) return undefined;
  for (const file of files) {
    const absolute = path.join(projectRoot, file);
    const info = await lstat(absolute).catch(() => undefined);
    if (info === undefined || !info.isFile() || info.size > CONTRACT_MAX_BYTES) continue;
    if (rule.content.test((await readText(absolute)) ?? "")) return `content:${file}`;
  }
  return undefined;
}

async function collectConditional(projectRoot: string, rules: readonly ConditionalRule[], files: readonly string[], taskText: string): Promise<ContextEntry[]> {
  const entries: ContextEntry[] = [];
  for (const rule of rules) {
    const rel = `${BUNDLED_RULES_DIR}/${rule.name}.mdc`;
    const text = await readText(path.join(projectRoot, rel));
    if (text === undefined) continue;
    const reason = await conditionalReason(rule, projectRoot, files, taskText);
    const description = parseRuleFrontmatter(text).description;
    entries.push({
      kind: "rule",
      source: "bundled",
      path: rel,
      sha256: sha256Hex(text),
      bytes: Buffer.byteLength(text),
      reason: reason ?? "when-relevant",
      tier: reason !== undefined ? "must_read" : "on_demand",
      ...(description !== "" ? { description } : {}),
    });
  }
  return entries;
}

/** Installed stack-pack rules whose `paths:` (or `globs:`) match a task file; nothing else selects them. */
async function collectStackRules(projectRoot: string, files: readonly string[]): Promise<ContextEntry[]> {
  const root = path.join(projectRoot, STACK_RULES_DIR);
  const packs = await readdir(root, { withFileTypes: true }).catch(() => []);
  const entries: ContextEntry[] = [];
  for (const pack of packs.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort(compare)) {
    const ruleFiles = await readdir(path.join(root, pack), { withFileTypes: true }).catch(() => []);
    for (const file of ruleFiles.filter((entry) => entry.isFile() && /\.mdc?$/.test(entry.name)).map((entry) => entry.name).sort(compare)) {
      const rel = `${STACK_RULES_DIR}/${pack}/${file}`;
      const text = await readText(path.join(projectRoot, rel));
      if (text === undefined) continue;
      const globs = mergeBraceFragments([...frontmatterList(text, "paths"), ...parseRuleFrontmatter(text).globs]);
      const glob = globs.find((candidate) => files.some((target) => matchesAnyGlobWithBraces(target, [candidate])));
      if (glob === undefined) continue;
      entries.push({ kind: "rule", source: "bundled", path: rel, sha256: sha256Hex(text), bytes: Buffer.byteLength(text), reason: `glob:${glob}`, tier: "must_read" });
    }
  }
  return entries;
}

async function bundledPaths(projectRoot: string, names: readonly string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (const name of names) {
    const rel = await installedBundledRulePath(projectRoot, name);
    if (rel === undefined) continue;
    map.set(`${name}.mdc`, rel);
    // A kept core copy of a moved rule: overrides keyed by the name it had in
    // core shadow it, as they did before the move.
    const kept = MOVED_PACK_RULE_NAMES.get(bundledRulePath(name));
    if (kept !== undefined && rel.startsWith(`${BUNDLED_RULES_DIR}/`) && !map.has(kept)) map.set(kept, rel);
  }
  return map;
}

/**
 * The selected rules without those left at the `core/` place keryx moved them
 * from while the project has another version at the new one. The new place is
 * the one every reference resolves to (`canonicalRuleReference`), and the one
 * `keryx update` and `skills overlay` keep current. It counts whether or not
 * the task selects it: a newer version may no longer apply to these files.
 */
function withoutSuperseded(selected: readonly Selected[], candidates: readonly RuleCandidate[], warnings: string[]): Selected[] {
  const byRef = new Map(candidates.flatMap((candidate) => candidate.refs.map((ref) => [ref, candidate] as const)));
  return selected.filter(({ candidate }) => {
    const superseded = candidate.refs.flatMap((ref) => {
      const newer = byRef.get(movedRuleReference(ref) ?? "");
      return newer === undefined || newer === candidate ? [] : [{ old: projectRulePathFor(ref), newer: newer.path }];
    });
    // Equal files are one candidate: it stays while any of its places is current.
    if (superseded.length < candidate.refs.length) return true;
    for (const { old, newer } of superseded) {
      warnings.push(`${old}: not read; keryx moved this rule, and the project's version at ${newer} is used. Merge what you need into that one, then remove the old one.`);
    }
    return false;
  });
}

/** `.metaproject/rules/<movedTo>` → the name the rule had in `core/`, for every rule ADR-0001 P4 moved into a pack. */
const MOVED_PACK_RULE_NAMES: ReadonlyMap<string, string> = new Map(
  MOVED_RULES.filter((entry) => entry.movedTo !== undefined && movedToPackId(entry.movedTo) !== undefined)
    .map((entry) => [`.metaproject/rules/${entry.movedTo}`, entry.fileName]),
);

/**
 * Add the keys a project override of a selected stack-pack rule can use: its
 * `stacks/<pack>/<file>` reference (`rules/project/stacks/<pack>/<file>`) and,
 * for a rule moved out of core, the flat name it had there
 * (`rules/project/<file>`, `rules/project/core/<file>`), which shadowed the core
 * copy before the move (review M2). Only rules this task selects get keys, so an
 * override is listed exactly when the pack copy it replaces would be.
 */
function withStackShadowKeys(map: Map<string, string>, stackPaths: readonly string[]): Map<string, string> {
  const selected = [...new Set([...stackPaths, ...[...map.values()].filter((rel) => rel.startsWith(`${STACK_RULES_DIR}/`))])];
  for (const rel of selected) {
    const ref = rel.slice(".metaproject/rules/".length);
    if (!map.has(ref)) map.set(ref, rel);
    const flat = MOVED_PACK_RULE_NAMES.get(rel);
    if (flat !== undefined && !map.has(flat)) map.set(flat, rel);
  }
  return map;
}

/** A backticked `.md`/`.mdc` path, with or without a `#heading` anchor; only the path is captured. */
const CITATION = /`([^`\s#]+\.mdc?)(?:#[^`\s]*)?`/g;

/** A rule cites `core/X.mdc` or `X.mdc` whichever way the project laid its rules out: the project rules folder where keryx moved the rule, then as written, then with the `core/` prefix flipped, then the repo path as written. A layer directory is tried in keryx's spelling first. */
function citationOptions(cite: string): string[] {
  const flipped = cite.startsWith("core/") ? cite.slice("core/".length) : `core/${cite}`;
  const moved = movedRuleReference(cite) ?? movedRuleReference(flipped);
  const names = moved === undefined ? [canonicalRuleReference(cite), cite, flipped] : [moved, cite, flipped];
  return [...names.map((name) => `${PROJECT_RULES_DIR}/${name}`), cite];
}

async function collectContracts(
  projectRoot: string,
  cited: ReadonlyMap<string, string>,
  taken: ReadonlySet<string>,
  declared: ReadonlySet<string>,
  warnings: string[],
): Promise<ContextEntry[]> {
  const rootReal = await realpath(projectRoot).catch(() => projectRoot);
  const entries: ContextEntry[] = [];
  const listed = new Set(taken);
  for (const [cite, by] of [...cited].sort((a, b) => compare(a[0], b[0]))) {
    if (declared.has(cite)) continue;
    const reject = (why: string): void => void warnings.push(`${cite}: cited by ${by} but ${why}; not listed.`);
    if (path.isAbsolute(cite) || cite.split("/").includes("..")) {
      reject("is not a repo-relative path");
      continue;
    }
    let rel: string | undefined;
    let real = "";
    for (const option of citationOptions(cite)) {
      try {
        await lstat(path.join(projectRoot, option));
        real = await realpath(path.join(projectRoot, option));
        rel = option;
        break;
      } catch {
        // try the next spelling
      }
    }
    if (rel === undefined) {
      reject("does not exist");
      continue;
    }
    if (listed.has(rel)) continue;
    listed.add(rel);
    if (!isPathInside(rootReal, real)) {
      reject("resolves outside the project root");
      continue;
    }
    const info = await lstat(real);
    if (!info.isFile()) {
      reject("is not a regular file");
      continue;
    }
    if (info.size > CONTRACT_MAX_BYTES) {
      reject(`is larger than ${CONTRACT_MAX_BYTES} bytes`);
      continue;
    }
    const text = await readText(real);
    if (text === undefined) {
      reject("cannot be read");
      continue;
    }
    entries.push({ kind: "contract", source: "project", path: rel, sha256: sha256Hex(text), bytes: Buffer.byteLength(text), reason: `referenced-by:${by}`, tier: "on_demand" });
  }
  return entries.sort((a, b) => compare(a.path, b.path));
}

export async function resolveProjectContext(input: ResolveContextInput): Promise<ProjectContextResolution> {
  const { projectRoot } = input;
  const warnings: string[] = [];
  const files = normaliseFiles(projectRoot, input.files, warnings);
  const cap = await resolveMaxBytes(projectRoot, input.maxBytes);
  warnings.push(...cap.warnings);

  const bundledNames = bundledRuleNames(input.for, input.taskType);
  const conditionalRules = conditionalRulesFor(input.for, bundledNames);
  const stackRules = await collectStackRules(projectRoot, files);
  const shadowable = withStackShadowKeys(
    await bundledPaths(projectRoot, [...bundledNames, ...conditionalRules.map((rule) => rule.name)]),
    stackRules.map((entry) => entry.path),
  );
  const candidates = await collectProjectRules(projectRoot, warnings);
  const rules = withoutSuperseded(selectRules(candidates, files, input.taskType, shadowable), candidates, warnings);
  const skills = await collectSkills(projectRoot, input.for, files, input.taskType);
  const declarations = await loadDeclarations(projectRoot, warnings);

  let used = 0;
  let exceeded = false;
  const projectEntries: ContextEntry[] = [];
  const fit = (bytes: number): boolean => {
    if (used + bytes > cap.limitBytes) {
      exceeded = true;
      return false;
    }
    used += bytes;
    return true;
  };
  const describe = (candidate: RuleCandidate): { description?: string } => (candidate.front.description !== "" ? { description: candidate.front.description } : {});

  for (const { candidate, reason, shadows } of rules) {
    const isIndex = candidate.front.alwaysApply && candidate.bytes > INDEX_THRESHOLD_BYTES;
    const tier = isIndex ? "on_demand" : fit(candidate.bytes) ? "must_read" : "on_demand";
    projectEntries.push({
      kind: "rule",
      source: "project",
      path: candidate.path,
      sha256: candidate.sha256,
      bytes: candidate.bytes,
      reason,
      tier,
      ...describe(candidate),
      ...(isIndex ? { index: true as const } : {}),
      ...(candidate.linked ? { linked: true as const } : {}),
      ...(shadows !== undefined ? { shadows } : {}),
      ...(candidate.alsoAt.length > 0 ? { also_at: candidate.alsoAt } : {}),
    });
  }
  warnings.push(...conflictWarnings(rules.map((rule) => rule.candidate)));
  for (const skill of skills) projectEntries.push({ ...skill, tier: fit(skill.bytes) ? "must_read" : "on_demand" });

  const shadowed = new Set(rules.flatMap((rule) => (rule.shadows !== undefined ? [rule.shadows] : [])));
  const task = truncateTaskText(input.taskText ?? "");
  // A stack rule a task type names can also match a task file's glob; it is listed once, by the glob.
  const seenBundled = new Set<string>();
  // The role's activity rule (ADR-0001 D5) leads the bundled rules, ahead of
  // the stack packs: it says how the rules after it are applied.
  const [activityRule, ...otherBundledNames] = bundledNames;
  const bundled = [
    ...(await collectBundled(projectRoot, activityRule === undefined ? [] : [activityRule])),
    ...stackRules,
    ...(await collectBundled(projectRoot, otherBundledNames)),
    ...(await collectConditional(projectRoot, conditionalRules, files, task.text)),
  ].filter((entry) => !shadowed.has(entry.path) && !seenBundled.has(entry.path) && Boolean(seenBundled.add(entry.path)));

  const cited = new Map<string, string>();
  for (const { candidate } of rules) {
    for (const match of candidate.text.matchAll(CITATION)) {
      // A spelling that cannot be normalised (absolute, climbing out) stays raw so the contract pass can refuse it by name.
      const rel = normaliseCitedPath(match[1]!) ?? match[1]!;
      if (!cited.has(rel)) cited.set(rel, candidate.path);
    }
  }
  const taken = new Set([...projectEntries, ...bundled].flatMap((entry) => [entry.path, ...(entry.also_at ?? [])]));
  if (task.truncated && (declarations ?? []).some((declaration) => declaration.when.keywords.length > 0)) {
    warnings.push(
      `the task text is longer than ${TASK_TEXT_MAX_CHARS} characters; only the first ${TASK_TEXT_MAX_CHARS} were matched against the keywords of declared references, so a keyword after the cut cannot promote a reference. Put what the task is about first, or match by files.`,
    );
  }
  const references = await resolveReferences({
    projectRoot,
    declarations: declarations ?? [],
    files,
    taskText: task.text,
    taken,
    maxFileBytes: CONTRACT_MAX_BYTES,
  });
  warnings.push(...references.warnings);
  const declaredPaths = new Set(references.entries.map((entry) => entry.path));
  const contracts = await collectContracts(projectRoot, cited, new Set([...taken, ...declaredPaths]), new Set((declarations ?? []).map((declaration) => declaration.path)), warnings);

  if (exceeded) {
    warnings.push(
      `project context is over the ${cap.limitBytes}-byte cap (${cap.limitSource}); some entries are on_demand. Raise gdskills.projectContext.maxBytes in .metaproject/tasks.config.json (or pass --max-bytes) instead of cutting rules.`,
    );
  }

  // A promoted reference is an obligation: the cap never demotes it, it only says so.
  const total = used + references.promotedBytes;
  const overCap = total > cap.limitBytes;
  if (references.promotedBytes > 0 && overCap) {
    const promoted = references.entries.filter((entry) => entry.tier === "must_read").map((entry) => `${entry.path} (${entry.section_bytes ?? entry.bytes} bytes)`);
    warnings.push(
      `promoted references ${promoted.join(", ")} bring the must_read total to ${total} bytes, over the ${cap.limitBytes}-byte cap (${cap.limitSource}); they stay must_read because a matched reference is an obligation. Raise gdskills.projectContext.maxBytes in .metaproject/tasks.config.json (or pass --max-bytes) or narrow the declared anchors.`,
    );
  }

  return {
    schema: 1,
    for: input.for,
    files,
    entries: [...projectEntries, ...references.entries, ...contracts, ...bundled],
    budget: { limitBytes: cap.limitBytes, usedBytes: total, exceeded: exceeded || overCap, limitSource: cap.limitSource },
    warnings,
    ...(declarations !== undefined ? { undeclared: contracts.map((contract) => contract.path).filter(isDocumentCitation) } : {}),
  };
}

/** The project's declarations, or undefined when there is no usable references file (a bad one warns and reads as absent). */
async function loadDeclarations(projectRoot: string, warnings: string[]): Promise<ReferenceDeclaration[] | undefined> {
  const loaded = await loadReferences(projectRoot);
  if (!loaded.ok) {
    for (const message of loaded.errors) warnings.push(`${message}; conditional references are ignored. Fix ${REFERENCES_PATH} (\`keryx skills references check\` lists every problem).`);
    return undefined;
  }
  return loaded.present ? loaded.references : undefined;
}

export type RecordedResolve = {
  recordedAt: string;
  result: ProjectContextResolution;
  /** How many characters of task text the resolve was given; the text itself is never recorded (it can hold secrets and the file is not git-ignored). Absent when none was given. */
  taskTextLength?: number;
  /** True when the text was longer than {@link TASK_TEXT_MAX_CHARS} and only its start was matched. */
  taskTextTruncated?: true;
};

/** Best effort: the TUI reads this, so a failed write must not fail a resolve. */
export async function recordLastResolve(projectRoot: string, result: ProjectContextResolution, options: { taskText?: string } = {}): Promise<void> {
  try {
    const task = options.taskText !== undefined && options.taskText.trim() !== "" ? truncateTaskText(options.taskText) : undefined;
    const record: RecordedResolve = {
      recordedAt: new Date().toISOString(),
      result,
      ...(task !== undefined ? { taskTextLength: Array.from(options.taskText!).length, ...(task.truncated ? { taskTextTruncated: true as const } : {}) } : {}),
    };
    await writeContained(projectRoot, LAST_RESOLVE_PATH, `${JSON.stringify(record, null, 2)}\n`);
  } catch {
    // nothing to do: the record is a convenience
  }
}

export async function readLastResolve(projectRoot: string): Promise<RecordedResolve | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path.join(projectRoot, LAST_RESOLVE_PATH), "utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const record = parsed as Partial<RecordedResolve>;
    return typeof record.recordedAt === "string" && typeof record.result === "object" && record.result !== null ? (record as RecordedResolve) : undefined;
  } catch {
    return undefined;
  }
}
