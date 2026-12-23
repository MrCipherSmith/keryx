// Read-only reader of Claude Code JSONL transcripts:
//   <config>/projects/<slug>/<session>.jsonl                     main sessions
//   <config>/projects/<slug>/<session>/subagents/**/*.jsonl      subagents
// One file is streamed line by line; content is measured and dropped.

import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { readArguments } from "./shell-commands";
import type {
  ReadOptions,
  ReadResult,
  SessionFiles,
  SessionListing,
  TokenUsage,
  Trace,
  TraceTurn,
  TranscriptAdapter,
} from "./types";

const IMAGE_TOKENS = 1600;
const CHARS_PER_TOKEN = 4;
const WORKTREE_MARK = "--claude-worktrees-";
/** The skills' own sources: reading one is work on the skill, not a run of it. */
const SKILL_SOURCES = "src/gdskills/bundled/";

/** Agent types the host ships; used as a role when nothing better is known. */
const BUILT_IN_ROLES = new Set([
  "general-purpose",
  "Explore",
  "Plan",
  "claude",
  "claude-code-guide",
  "fork",
  "statusline-setup",
  "web-fetch",
]);
export const OTHER_ROLE = "other role";

const SKILL_FILE = /(?:^|[/\s'"`<])(?:project-)?skills\/(?:[\w.-]+\/)*?([\w-]+)\/SKILL\.md/g;

export function projectSlug(projectRoot: string): string {
  return projectRoot.replace(/[^a-zA-Z0-9]/g, "-");
}

/** Where Claude Code keeps its files: `CLAUDE_CONFIG_DIR`, else `~/.claude`; an empty variable counts as unset. */
export function claudeConfigDir(env: Readonly<Record<string, string | undefined>> = process.env, home: string = homedir()): string {
  return env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
}

export const claudeProjectsDir = (configDir: string): string => path.join(configDir, "projects");

export const mainTranscriptPath = (projectsDir: string, folder: string, sessionId: string): string =>
  path.join(projectsDir, folder, `${sessionId}.jsonl`);

export function createClaudeAdapter(configDir: string): TranscriptAdapter {
  return {
    listSessions: (projectRoot, sinceMs) => listSessions(claudeProjectsDir(configDir), projectSlug(projectRoot), sinceMs),
    read: readTranscript,
  };
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : undefined;
}

async function entriesOf(dir: string, counter: { unreadable: number }) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error) {
    // A folder that does not exist holds no transcripts; any other failure is counted.
    if (errorCode(error) !== "ENOENT") counter.unreadable += 1;
    return [];
  }
}

async function modifiedAtOf(file: string): Promise<number | undefined> {
  try {
    return (await stat(file)).mtimeMs;
  } catch {
    return undefined;
  }
}

async function subagentFiles(dir: string, counter: { unreadable: number }): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await entriesOf(dir, counter)) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await subagentFiles(full, counter)));
    else if (entry.name.endsWith(".jsonl")) found.push(full);
  }
  return found.sort();
}

async function listSessions(projectsDir: string, slug: string, sinceMs: number): Promise<SessionListing> {
  const counter = { unreadable: 0 };
  const folders = (await entriesOf(projectsDir, counter))
    .filter((entry) => entry.isDirectory() && (entry.name === slug || entry.name.startsWith(`${slug}${WORKTREE_MARK}`)))
    .map((entry) => path.join(projectsDir, entry.name))
    .sort();

  const sessions: SessionFiles[] = [];
  for (const folder of folders) {
    for (const entry of await entriesOf(folder, counter)) {
      if (entry.isDirectory() || !entry.name.endsWith(".jsonl")) continue;
      const main = path.join(folder, entry.name);
      const subagents = await subagentFiles(path.join(folder, entry.name.slice(0, -".jsonl".length), "subagents"), counter);
      // The period is decided once per session: any file in it takes them all.
      const times: Array<number | undefined> = [];
      for (const file of [main, ...subagents]) times.push(await modifiedAtOf(file));
      // A file that cannot be stat'ed is kept, so that reading it is counted rather than skipped in silence.
      if (times.some((time) => time === undefined || time >= sinceMs)) {
        sessions.push({ main, subagents, modifiedAt: times.reduce<number>((newest, time) => Math.max(newest, time ?? 0), 0) });
      }
    }
  }
  sessions.sort((a, b) => a.main.localeCompare(b.main));
  return { sessions, unreadableFolders: counter.unreadable };
}

/** Calls `onLine` for each line without holding more than the current one, until it returns `false`. */
async function forEachLine(file: string, onLine: (line: string) => boolean): Promise<void> {
  let parts: string[] = [];
  for await (const chunk of createReadStream(file, { encoding: "utf8", highWaterMark: 1 << 20 })) {
    const text = chunk as string;
    let from = 0;
    for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", from)) {
      parts.push(text.slice(from, at));
      if (!onLine(parts.length === 1 ? (parts[0] as string) : parts.join(""))) return;
      parts = [];
      from = at + 1;
    }
    if (from < text.length) parts.push(text.slice(from));
  }
  if (parts.length > 0) onLine(parts.join(""));
}

type Json = Record<string, unknown>;

function asObject(value: unknown): Json | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : undefined;
}

function blocksOf(content: unknown): Json[] {
  return Array.isArray(content) ? content.map(asObject).filter((block): block is Json => block !== undefined) : [];
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export function usageOf(raw: unknown): TokenUsage | undefined {
  const usage = asObject(raw);
  if (usage === undefined) return undefined;
  const lifetimes = asObject(usage.cache_creation);
  const oneHour = count(lifetimes?.ephemeral_1h_input_tokens);
  return {
    input: count(usage.input_tokens),
    cacheWrite: Math.max(count(usage.cache_creation_input_tokens), oneHour + count(lifetimes?.ephemeral_5m_input_tokens)),
    cacheWrite1h: oneHour,
    cacheRead: count(usage.cache_read_input_tokens),
    output: count(usage.output_tokens),
  };
}

export function resultTokens(content: unknown): number {
  if (typeof content === "string") return content.length / CHARS_PER_TOKEN;
  let tokens = 0;
  for (const block of blocksOf(content)) {
    if (block.type === "image") tokens += IMAGE_TOKENS;
    else if (typeof block.text === "string") tokens += block.text.length / CHARS_PER_TOKEN;
    else tokens += JSON.stringify(block).length / CHARS_PER_TOKEN;
  }
  return tokens;
}

function skillsInText(text: string, known: ReadonlySet<string>): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(SKILL_FILE)) {
    const name = match[1] as string;
    if (known.has(name)) found.add(name);
  }
  return [...found];
}

const skillsInPath = (file: string, known: ReadonlySet<string>): string[] =>
  file.includes(SKILL_SOURCES) ? [] : skillsInText(file, known);

/** The known skills a call loads: a `Skill` call, or a read of `SKILL.md` files. */
export function loadedSkills(tool: string, input: Json, known: ReadonlySet<string>): string[] {
  if (tool === "Skill") {
    const name = typeof input.skill === "string" ? input.skill.slice(input.skill.lastIndexOf(":") + 1) : "";
    return known.has(name) ? [name] : [];
  }
  if (tool === "Read") return typeof input.file_path === "string" ? skillsInPath(input.file_path, known) : [];
  if (tool === "Bash" && typeof input.command === "string") {
    return [...new Set(readArguments(input.command).flatMap((arg) => skillsInPath(arg, known)))];
  }
  return [];
}

/** Orchestrators are named as callers, not as the role. */
const isRoleName = (name: string): boolean => !name.endsWith("-orchestrator");

const rolePatterns = new WeakMap<ReadonlySet<string>, RegExp | null>();

/** One pattern over the hyphenated role names, built once per set; single words such as "commit" are ordinary English. */
function rolePattern(known: ReadonlySet<string>): RegExp | null {
  let pattern = rolePatterns.get(known);
  if (pattern === undefined) {
    const names = [...known].filter((name) => name.includes("-") && isRoleName(name)).sort((a, b) => b.length - a.length);
    pattern = names.length === 0 ? null : new RegExp(`(?<![\\w-])(?:${names.join("|")})(?![\\w-])`);
    rolePatterns.set(known, pattern);
  }
  return pattern;
}

/** A known role named by the subagent's prompt: its skill file first, then the earliest hyphenated name. */
function roleFromPrompt(prompt: string, known: ReadonlySet<string>): string | undefined {
  return skillsInText(prompt, known).find(isRoleName) ?? rolePattern(known)?.exec(prompt)?.[0];
}

interface MetaRole {
  /** The host recorded a bundled role's own name. */
  readonly named?: string;
  /** The host recorded one of its built-in agent types. */
  readonly builtIn?: string;
}

async function roleFromMeta(file: string, known: ReadonlySet<string>): Promise<MetaRole> {
  try {
    const meta = asObject(JSON.parse(await readFile(file.replace(/\.jsonl$/, ".meta.json"), "utf8")));
    const type = meta?.agentType;
    if (typeof type !== "string") return {};
    if (known.has(type) && isRoleName(type)) return { named: type };
    return BUILT_IN_ROLES.has(type) ? { builtIn: type } : {};
  } catch {
    // The description file is optional and only names a role: without it the role stays generic.
    return {};
  }
}

interface RawCall {
  readonly id: string;
  readonly step: string;
  readonly skillLoads: readonly string[];
}

interface RawTurn {
  usage: TokenUsage | undefined;
  at: number | undefined;
  readonly calls: Map<string, RawCall>;
}

/** One transcript line as an object; `undefined` for a cut or damaged one. */
export function parseEntry(line: string): Json | undefined {
  try {
    return asObject(JSON.parse(line));
  } catch {
    return undefined; // the caller counts or skips it
  }
}

/** The message of a model turn; nothing for any other line, the host's own `<synthetic>` ones included. */
export function modelTurnMessage(entry: Json): Json | undefined {
  const message = entry.type === "assistant" ? asObject(entry.message) : undefined;
  return message?.model === "<synthetic>" ? undefined : message;
}

class TraceBuilder {
  private readonly turns = new Map<string, RawTurn>();
  private readonly results = new Map<string, number>();
  private damagedLines = 0;
  startedAt: number | undefined;
  private prompt: string | undefined;

  constructor(private readonly options: ReadOptions) {}

  add(line: string): void {
    if (line.trim() === "") return;
    const entry = parseEntry(line);
    if (entry === undefined) {
      this.damagedLines += 1;
      return;
    }
    const stamp = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
    const at = Number.isNaN(stamp) ? undefined : stamp;
    this.startedAt ??= at;
    const turn = modelTurnMessage(entry);
    if (turn !== undefined) this.addAssistant(entry, turn, at);
    else if (entry.type === "user") this.addUser(asObject(entry.message)?.content);
  }

  /** One message can span several lines with the same id: usage counts once (last wins), tool calls accumulate. */
  private addAssistant(entry: Json, message: Json, at: number | undefined): void {
    const id = typeof message.id === "string" ? message.id : String(entry.uuid ?? this.turns.size);
    let turn = this.turns.get(id);
    if (turn === undefined) {
      turn = { usage: undefined, at, calls: new Map() };
      this.turns.set(id, turn);
    }
    turn.usage = usageOf(message.usage) ?? turn.usage;
    for (const block of blocksOf(message.content)) {
      if (block.type !== "tool_use" || typeof block.id !== "string" || typeof block.name !== "string") continue;
      const input = asObject(block.input) ?? {};
      turn.calls.set(block.id, {
        id: block.id,
        step: this.options.stepName(block.name, input),
        skillLoads: loadedSkills(block.name, input, this.options.knownSkills),
      });
    }
  }

  private addUser(content: unknown): void {
    if (typeof content === "string") {
      this.prompt ??= content;
      return;
    }
    for (const block of blocksOf(content)) {
      if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
        this.results.set(block.tool_use_id, resultTokens(block.content));
      } else if (block.type === "text" && typeof block.text === "string") {
        this.prompt ??= block.text;
      }
    }
  }

  build(modifiedAt: number, meta: MetaRole | undefined): Trace {
    const turns: TraceTurn[] = [...this.turns.values()].map((turn) => ({
      usage: turn.usage,
      at: turn.at,
      calls: [...turn.calls.values()].map((call) => ({
        step: call.step,
        skillLoads: call.skillLoads,
        resultTokens: this.results.get(call.id) ?? 0,
      })),
    }));
    return { turns, damagedLines: this.damagedLines, startedAt: this.startedAt, modifiedAt, role: this.roleOf(turns, meta) };
  }

  private roleOf(turns: readonly TraceTurn[], meta: MetaRole | undefined): string {
    if (meta === undefined) return OTHER_ROLE;
    const loaded = turns.flatMap((turn) => turn.calls.flatMap((call) => call.skillLoads)).find(isRoleName);
    return meta.named ?? roleFromPrompt(this.prompt ?? "", this.options.knownSkills) ?? loaded ?? meta.builtIn ?? OTHER_ROLE;
  }
}

export async function readTranscript(file: string, options: ReadOptions): Promise<ReadResult> {
  const builder = new TraceBuilder(options);
  const notBefore = options.subagent?.notBefore;
  const early = () => notBefore !== undefined && builder.startedAt !== undefined && builder.startedAt < notBefore;
  let modifiedAt: number;
  try {
    const info = await stat(file);
    // A pipe or device in place of a transcript would block the scan.
    if (!info.isFile()) return { ok: false, kind: "unreadable" };
    modifiedAt = info.mtimeMs;
    await forEachLine(file, (line) => {
      builder.add(line);
      return !early();
    });
  } catch {
    // The caller counts it; the error text would carry the path.
    return { ok: false, kind: "unreadable" };
  }
  if (early()) return { ok: false, kind: "before-run" };
  const meta = options.subagent === undefined ? undefined : await roleFromMeta(file, options.knownSkills);
  return { ok: true, trace: builder.build(modifiedAt, meta) };
}
