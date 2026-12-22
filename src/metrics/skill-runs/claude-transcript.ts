// Read-only reader of Claude Code JSONL transcripts:
//   <config>/projects/<slug>/<session>.jsonl                     main sessions
//   <config>/projects/<slug>/<session>/subagents/**/*.jsonl      subagents
// One file is streamed line by line; content is measured and dropped.

import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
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
/** A context below this share of the previous turn's is a compaction. */
const COMPACTION_RATIO = 0.6;
const CACHE_WRITE_WEIGHT = 1.25;
const CACHE_READ_WEIGHT = 0.1;
const WORKTREE_MARK = "--claude-worktrees-";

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

const SKILL_FILE = /(?:^|[/\s'"`])(?:project-)?skills\/(?:[\w.-]+\/)*?([\w-]+)\/SKILL\.md/g;
/** Shell programs that read a file; searching or editing one does not load a skill. */
const SHELL_READ = /(?:^|[;&|\n]\s*)(?:cat|head|tail|less|sed(?!\s+-\w*i)|keryx\s+ctx\s+read)\s[^;&|\n]*/g;

export function projectSlug(projectRoot: string): string {
  return projectRoot.replace(/[^a-zA-Z0-9]/g, "-");
}

export function createClaudeAdapter(configDir: string): TranscriptAdapter {
  return {
    listSessions: (projectRoot, sinceMs) => listSessions(path.join(configDir, "projects"), projectSlug(projectRoot), sinceMs),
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

/** A file that cannot be stat'ed is kept, so that reading it is counted rather than skipped in silence. */
async function changedSince(file: string, sinceMs: number): Promise<boolean> {
  try {
    return (await stat(file)).mtimeMs >= sinceMs;
  } catch {
    return true;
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
      const subagents: string[] = [];
      for (const file of await subagentFiles(path.join(folder, entry.name.slice(0, -".jsonl".length), "subagents"), counter)) {
        if (await changedSince(file, sinceMs)) subagents.push(file);
      }
      if (subagents.length > 0 || (await changedSince(main, sinceMs))) sessions.push({ main, subagents });
    }
  }
  sessions.sort((a, b) => a.main.localeCompare(b.main));
  return { sessions, unreadableFolders: counter.unreadable };
}

/** Calls `onLine` for each line without holding more than the current one. */
async function forEachLine(file: string, onLine: (line: string) => void): Promise<void> {
  let parts: string[] = [];
  for await (const chunk of createReadStream(file, { encoding: "utf8", highWaterMark: 1 << 20 })) {
    const text = chunk as string;
    let from = 0;
    for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", from)) {
      parts.push(text.slice(from, at));
      onLine(parts.length === 1 ? (parts[0] as string) : parts.join(""));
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

function usageOf(raw: unknown): TokenUsage | undefined {
  const usage = asObject(raw);
  if (usage === undefined) return undefined;
  return {
    input: count(usage.input_tokens),
    cacheWrite: count(usage.cache_creation_input_tokens),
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

function skillsInText(text: string, known: ReadonlySet<string>): string | undefined {
  for (const match of text.matchAll(SKILL_FILE)) {
    const name = match[1] as string;
    if (known.has(name)) return name;
  }
  return undefined;
}

/** The known skill a call loads: a `Skill` call, or a read of its `SKILL.md`. */
export function loadedSkill(tool: string, input: Json, known: ReadonlySet<string>): string | undefined {
  if (tool === "Skill") {
    const name = typeof input.skill === "string" ? input.skill.slice(input.skill.lastIndexOf(":") + 1) : "";
    return known.has(name) ? name : undefined;
  }
  if (tool === "Read") return typeof input.file_path === "string" ? skillsInText(input.file_path, known) : undefined;
  if (tool === "Bash" && typeof input.command === "string") {
    for (const read of input.command.matchAll(SHELL_READ)) {
      const name = skillsInText(read[0], known);
      if (name !== undefined) return name;
    }
  }
  return undefined;
}

/** A known role named by the subagent's prompt: its skill file first, then the earliest hyphenated name. */
function roleFromPrompt(prompt: string, known: ReadonlySet<string>): string | undefined {
  const fromFile = skillsInText(prompt, known);
  if (fromFile !== undefined) return fromFile;
  let best: { at: number; name: string } | undefined;
  for (const name of known) {
    // Single words such as "commit" are ordinary English; orchestrators are named as callers, not as the role.
    if (!name.includes("-") || name.endsWith("-orchestrator")) continue;
    const match = new RegExp(`(?<![\\w-])${name}(?![\\w-])`).exec(prompt);
    if (match && (best === undefined || match.index < best.at)) best = { at: match.index, name };
  }
  return best?.name;
}

async function roleFromMeta(file: string): Promise<string | undefined> {
  try {
    const meta = asObject(JSON.parse(await readFile(file.replace(/\.jsonl$/, ".meta.json"), "utf8")));
    const type = meta?.agentType;
    return typeof type === "string" && BUILT_IN_ROLES.has(type) ? type : undefined;
  } catch {
    // The description file is optional and only names a role: without it the role stays generic.
    return undefined;
  }
}

interface RawCall {
  readonly id: string;
  readonly step: string;
  readonly skillLoad: string | undefined;
}

interface RawTurn {
  usage: TokenUsage | undefined;
  at: number | undefined;
  readonly calls: Map<string, RawCall>;
}

class TraceBuilder {
  private readonly turns = new Map<string, RawTurn>();
  private readonly results = new Map<string, number>();
  private damagedLines = 0;
  private startedAt: number | undefined;
  private prompt: string | undefined;

  constructor(private readonly options: ReadOptions) {}

  add(line: string): void {
    if (line.trim() === "") return;
    let entry: Json | undefined;
    try {
      entry = asObject(JSON.parse(line));
    } catch {
      entry = undefined; // counted below
    }
    if (entry === undefined) {
      this.damagedLines += 1;
      return;
    }
    const stamp = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
    const at = Number.isNaN(stamp) ? undefined : stamp;
    this.startedAt ??= at;
    const message = asObject(entry.message);
    if (message === undefined) return;
    if (entry.type === "assistant") this.addAssistant(entry, message, at);
    else if (entry.type === "user") this.addUser(message.content);
  }

  /** One message can span several lines with the same id: usage counts once (last wins), tool calls accumulate. */
  private addAssistant(entry: Json, message: Json, at: number | undefined): void {
    if (message.model === "<synthetic>") return; // written by the host, not a model turn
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
        skillLoad: loadedSkill(block.name, input, this.options.knownSkills),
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

  build(metaRole: string | undefined): Trace {
    const raw = [...this.turns.values()];
    const compacted = compactions(raw);
    const turns: TraceTurn[] = [];
    let segmentEnd = raw.length;
    // Walked backwards so each turn knows where its stretch of context ends.
    for (let index = raw.length - 1; index >= 0; index -= 1) {
      const turn = raw[index] as RawTurn;
      // Turns that re-read a result after the one that first wrote it into the cache.
      const laterReads = segmentEnd - index - 2;
      turns[index] = {
        usage: turn.usage,
        compacted: compacted[index] === true,
        at: turn.at,
        calls: [...turn.calls.values()].map((call) => {
          const size = this.results.get(call.id) ?? 0;
          return {
            step: call.step,
            skillLoad: call.skillLoad,
            resultTokens: size,
            resultCarryCost: laterReads < 0 ? 0 : size * (CACHE_WRITE_WEIGHT + CACHE_READ_WEIGHT * laterReads),
          };
        }),
      };
      if (compacted[index] === true) segmentEnd = index;
    }
    const loaded = turns.flatMap((turn) => turn.calls).find((call) => call.skillLoad !== undefined)?.skillLoad;
    const role = roleFromPrompt(this.prompt ?? "", this.options.knownSkills) ?? loaded ?? metaRole ?? OTHER_ROLE;
    return { turns, damagedLines: this.damagedLines, startedAt: this.startedAt, role };
  }
}

function compactions(turns: readonly RawTurn[]): boolean[] {
  let previous: number | undefined;
  return turns.map(({ usage }) => {
    if (usage === undefined) return false;
    const context = usage.input + usage.cacheWrite + usage.cacheRead;
    const dropped = previous !== undefined && context < COMPACTION_RATIO * previous;
    previous = context;
    return dropped;
  });
}

export async function readTranscript(file: string, options: ReadOptions): Promise<ReadResult> {
  const builder = new TraceBuilder(options);
  try {
    // A pipe or device in place of a transcript would block the scan.
    if (!(await stat(file)).isFile()) return { ok: false, kind: "unreadable" };
    await forEachLine(file, (line) => builder.add(line));
  } catch {
    // The caller counts it; the error text would carry the path.
    return { ok: false, kind: "unreadable" };
  }
  return { ok: true, trace: builder.build(await roleFromMeta(file)) };
}
