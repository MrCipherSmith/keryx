// Completion gate for a managed review run in the shell. The shell's model ends
// a turn at the first friction ("this is not the final report") and the harness
// used to accept it; a review is finished when `keryx review complete` accepts
// the package, not when the model stops writing. Deterministic: no model judges.

import { constants, readFileSync, type Dirent, type Stats } from "node:fs";
import { lstat, opendir, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { resolveProjectActiveReview, sessionReleasedReviewIds } from "./active-review";
import { reviewCompletionBlockers, reviewsRoot } from "./managed";
import { SCRATCH_DIR } from "./mutate";
import { readManifestHead } from "./package-location";
import { lastPassOf, listReviewStates } from "./review-state";
import { parseReviewResult } from "./ledger";
import type { DriverFile } from "./driver-read";
import { SHELL_TOOL_NAMES } from "../lib/shell-tool-names";
import { mapBounded } from "../lib/map-bounded";
import { SUBAGENT_POOL_SPENT_MARKER } from "../lib/subagent-pool";
import { shellWord } from "../lib/shell-quote";

export const MAX_REVIEW_GATE_CONTINUES = 20;
export const MAX_REVIEW_GATE_STALLS = 3;

export type OpenManagedReview = {
  reviewId: string;
  packageDir: string;
  blockers: string[];
  /** Set when the package comes from the Desktop review state this session is bound to (`review.json`). */
  binding?: { stateId: string; round: number } | undefined;
  /** Finished raw results matching their individual drivers; undefined when not counted. */
  rawResults?: number | undefined;
  /** Dispatches the package planned (`drivers/*.json`, one per reviewer and wave); 0 or undefined when unknown. */
  plannedDispatches?: number | undefined;
  /**
   * Changes whenever the package or the working data under it gains or changes an artifact within what the gate reads:
   * at most {@link MAX_SIGNATURE_FILES} entries per tree (data/review and the package), newest first, with the mutation
   * scratch left out. A tree larger than that ends in the truncation marker, and a change past that point is not seen.
   */
  signature: string;
};

/** At most this many file hashes are remembered between stops; the oldest goes first. */
export const MAX_HASHED_FILES = 4096;
/** The trees the gate signs per stop: the working data under `data/review` and the package itself. */
export const SIGNATURE_WALKS_PER_STOP = 2;
/**
 * Entries (files and directories) one {@link dirSignature} walk visits before it stops and marks the signature
 * truncated. The gate walks {@link SIGNATURE_WALKS_PER_STOP} trees per stop, so their budgets together stay within
 * {@link MAX_HASHED_FILES}: an unchanged tree is then served entirely from the hash cache on the next stop.
 */
export const MAX_SIGNATURE_FILES = MAX_HASHED_FILES / SIGNATURE_WALKS_PER_STOP;
/**
 * A remembered hash is reused only for a file whose timestamps were already this much older than the moment it was
 * hashed. Inside a filesystem's timestamp granularity a same-size rewrite can leave size and times unchanged (git's
 * "racily clean" entries); such a file is hashed again on every stop.
 */
const RACY_WINDOW_MS = 2_000;
/** File -> its stat key and content hash, so a stop re-reads only the files that changed since the last one. */
const fileHashes = new Map<string, { key: string; hash: string }>();

/** The number of file hashes currently remembered (for tests). */
export const hashedFileCount = (): number => fileHashes.size;

let fileReads = 0;
/** How many times {@link fileHash} actually read a file's bytes (a cache miss), since the process started (for tests). */
export const hashReadCount = (): number => fileReads;

/**
 * A file larger than this is signed by its size, times and inode instead of its content, so one evaluation never reads
 * more than this from one file (a log redirected into a package can grow without bound). A rewrite of such a file with
 * the same bytes then reads as a change.
 */
export const MAX_CONTENT_HASH_BYTES = 1024 * 1024;

/**
 * `now` is injectable so a test can age a file past {@link RACY_WINDOW_MS} without sleeping. Anything that is not a
 * regular file (a FIFO, a socket, a device) is never opened: reading a FIFO blocks until a writer appears.
 */
export async function fileHash(file: string, now: number = Date.now()): Promise<string> {
  return hashWithInfo(file, await stat(file).catch(() => undefined), now);
}

/** {@link fileHash} for a file whose stat the caller already holds. */
async function hashWithInfo(file: string, info: Stats | undefined, now: number = Date.now()): Promise<string> {
  if (info === undefined) return "unreadable";
  if (!info.isFile()) return `special:${(info.mode & constants.S_IFMT).toString(8)}`;
  const key = `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}`;
  if (info.size > MAX_CONTENT_HASH_BYTES) return `meta:${key}`;
  const hit = fileHashes.get(file);
  if (hit !== undefined && hit.key === key) return hit.hash;
  fileReads += 1;
  const hash = await readFile(file).then((body) => createHash("sha256").update(body).digest("hex")).catch(() => "unreadable");
  fileHashes.delete(file);
  if (hash !== "unreadable" && now - Math.max(info.mtimeMs, info.ctimeMs) > RACY_WINDOW_MS) {
    fileHashes.set(file, { key, hash });
    if (fileHashes.size > MAX_HASHED_FILES) fileHashes.delete(fileHashes.keys().next().value as string);
  }
  return hash;
}

/** Thrown when the turn's signal aborts a gate scan; `name` is `AbortError` so callers can tell it from a failed read. */
export class ReviewGateAbortedError extends Error {
  override readonly name = "AbortError";
  constructor() {
    super("review gate scan aborted");
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new ReviewGateAbortedError();
}

/** Appended where a walk ran out of budget; fixed text keeps an unchanged tree's signature stable. */
export const TRUNCATION_MARKER = "…truncated";

type SignatureOptions = {
  /** Absolute paths never walked or hashed. */
  skip?: ReadonlySet<string> | undefined;
  /** Entries this walk may still visit; shared by the recursion so one tree has one budget. */
  budget?: { remaining: number };
  signal?: AbortSignal | undefined;
  /** The clock {@link fileHash} judges a file's age by; a test moves it instead of sleeping. */
  now?: number | undefined;
};

/**
 * At most `limit` entries of `dir`, in the order the filesystem lists them (stable for an unchanged directory), and
 * whether it holds more. A directory of 10^5 entries costs `limit` reads, not a full listing and sort.
 */
async function listEntries(dir: string, limit: number): Promise<{ entries: Dirent[]; more: boolean }> {
  const handle = await opendir(dir);
  try {
    const entries: Dirent[] = [];
    for (let entry = await handle.read(); entry !== null; entry = await handle.read()) {
      if (entries.length >= limit) return { entries, more: true };
      entries.push(entry);
    }
    return { entries, more: false };
  } finally {
    // Bun 1.3 returns void here, while Node returns a Promise. Await supports both;
    // calling .catch() on the result discards a successful listing on older Bun.
    await handle.close();
  }
}

/** Code-unit order: deterministic, and far cheaper than locale collation. */
const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A signature of the files under `dir` (by content; a file unchanged since the last stop is not read again, and one
 * over {@link MAX_CONTENT_HASH_BYTES} is signed by its metadata): at most {@link MAX_SIGNATURE_FILES} entries (files
 * and directories), newest first by mtime and then by name, with `skip` left out and symlinks and special files never
 * read. Newest first, so when the budget runs out what is cut off is the oldest history, not what this session just
 * wrote. A directory is listed only as far as the budget can reach. When the budget runs out the signature ends in
 * {@link TRUNCATION_MARKER}, so a change past that point is not seen.
 */
async function dirSignature(dir: string, options: SignatureOptions = {}): Promise<string> {
  const { skip, signal, now } = options;
  const budget = options.budget ?? { remaining: MAX_SIGNATURE_FILES };
  try {
    const { entries, more } = await listEntries(dir, budget.remaining + 1);
    const walked = entries
      .map((entry) => ({ entry, file: path.join(dir, entry.name) }))
      .filter(({ entry, file }) => !entry.isSymbolicLink() && skip?.has(file) !== true);
    const dated = await mapBounded(walked, SCAN_CONCURRENCY, async (item) => ({ ...item, info: await lstat(item.file).catch(() => undefined) }));
    dated.sort((a, b) => (b.info?.mtimeMs ?? 0) - (a.info?.mtimeMs ?? 0) || byName(a.entry.name, b.entry.name));
    const parts: string[] = [];
    for (const { entry, file, info } of dated) {
      throwIfAborted(signal);
      if (budget.remaining <= 0) {
        parts.push(TRUNCATION_MARKER);
        return parts.join(",");
      }
      budget.remaining -= 1;
      // The stat is the authority on the type; a filesystem that lists an entry with no type still gets it right.
      const isDirectory = info?.isDirectory() ?? entry.isDirectory();
      const content = isDirectory ? await dirSignature(file, { skip, budget, signal, now }) : await hashWithInfo(file, info, now);
      parts.push(`${entry.name}:${content}`);
    }
    // The listing stopped short of the directory's end: what it did not list is not seen either.
    if (more) parts.push(TRUNCATION_MARKER);
    return parts.join(",");
  } catch (error) {
    // A cancelled scan must reach the caller; every other failure keeps the old meaning of "nothing readable here".
    if (error instanceof ReviewGateAbortedError) throw error;
    return "";
  }
}

type PackageCandidate = { dir: string; mtime: number; id: string; root: string };

/** True when this session released the package (history `keryx review release` or a session release stamp on disk). */
async function isReleasedPackage(
  reviewId: string,
  dirName: string,
  named: Partial<SessionReviewNames>,
  sessionIds: readonly string[],
  roots: readonly string[],
): Promise<boolean> {
  const released = new Set(named.releasedIds ?? []);
  if (released.has(reviewId) || released.has(dirName)) return true;
  for (const root of roots) {
    for (const sessionId of sessionIds) {
      const ids = await sessionReleasedReviewIds(root, sessionId);
      if (ids.has(reviewId) || ids.has(dirName)) return true;
    }
  }
  return false;
}

const METAPROJECT = ".metaproject";
const REVIEWS = "reviews";
/** A package path's prefix ends at whitespace, a quote, a shell operator or `=` (`--package=dir`). */
const PREFIX_DELIMITERS = new Set([..."\"'`<>|;&()="]);
/** The longest prefix walked back from `.metaproject`: a longer one is not a package path the session named. */
const MAX_PREFIX_CHARS = 1024;
const MAX_NAME_CHARS = 255;
/** The most recent project roots the gate scans: each one costs directory reads on every stop. */
export const MAX_SESSION_REVIEW_ROOTS = 8;
/** The most recent package directories the session named by path. */
const MAX_SESSION_REVIEW_DIRS = 32;
/** The most recent review ids the session named (an explicit argument, or keryx's own `# managed review:` line). */
const MAX_SESSION_REVIEW_IDS = 32;
/** Tool calls awaiting their result: one that never gets one is dropped once this many are newer. */
const MAX_PENDING_CALLS = 64;
/** A review id fit to quote in a harness nudge or to match as a token. */
const SAFE_REVIEW_ID = /^[A-Za-z0-9._:-]{1,120}$/;

const isPathDelimiter = (ch: string): boolean => PREFIX_DELIMITERS.has(ch) || /\s/.test(ch);
const isSeparator = (ch: string | undefined): boolean => ch === "/" || ch === "\\";

/**
 * Every `<prefix>.metaproject/reviews/<name>` in `text`, in linear time: each occurrence of the literal is found
 * with indexOf, the prefix is walked back to the nearest delimiter (never past the previous match and never more
 * than {@link MAX_PREFIX_CHARS}), and the name is walked forward. No regex runs over the whole text.
 */
export function reviewPackagePaths(text: string): Array<{ prefix: string; name: string }> {
  const found: Array<{ prefix: string; name: string }> = [];
  let from = 0;
  let floor = 0;
  for (;;) {
    const at = text.indexOf(METAPROJECT, from);
    if (at < 0) return found;
    const sep = at + METAPROJECT.length;
    from = sep;
    if (!isSeparator(text[sep]) || !text.startsWith(REVIEWS, sep + 1) || !isSeparator(text[sep + 1 + REVIEWS.length])) continue;
    const nameStart = sep + REVIEWS.length + 2;
    let end = nameStart;
    while (end < text.length && end - nameStart < MAX_NAME_CHARS && !isSeparator(text[end]) && !isPathDelimiter(text[end]!)) end += 1;
    if (end === nameStart) continue;
    let start = at;
    while (start > floor && at - start < MAX_PREFIX_CHARS && !isPathDelimiter(text[start - 1]!)) start -= 1;
    found.push({ prefix: text.slice(start, at), name: text.slice(nameStart, end) });
    from = end;
    floor = end;
  }
}

/** What this session's own executed `keryx review` commands named. The gate looks only here, never at arbitrary tool output. */
type ScopedReviewId = { root: string; id: string };

export type SessionReviewNames = {
  /** Project roots (the directory holding `.metaproject`) inside `cwd`, other than `cwd`: the newest {@link MAX_SESSION_REVIEW_ROOTS}. */
  roots: readonly string[];
  /** Absolute package directories named by path. */
  packageDirs: readonly string[];
  /** Bare review ids named in the session cwd, never applied to another root. */
  reviewIds: readonly string[];
  /** Bare review ids named by commands run in another project root. */
  scopedReviewIds?: readonly ScopedReviewId[] | undefined;
  /** Whether this session ran a review: loaded the review skill, or executed any `keryx review` command. */
  runSeen?: boolean | undefined;
  /** When the session started: the earliest message timestamp seen, kept when the history is later compacted. */
  startedAt?: number | undefined;
  /** Package directory names (review ids) this session released with `keryx review release` — the gate must not hold on them. */
  releasedIds?: readonly string[] | undefined;
};

type HistoryMessage = {
  role?: string | undefined;
  content?: unknown;
  ts?: string | undefined;
  toolCalls?: ReadonlyArray<{ id?: string | undefined; name?: string | undefined; arguments: string }> | undefined;
  toolCallId?: string | undefined;
  provenance?: string | undefined;
};

/**
 * The `spawn_subagent` refusal line that says this operator turn's subagent runtime pool is spent, when the latest
 * dispatch outcome of the turn is that refusal; `undefined` otherwise. Walks back from the newest message and stops
 * at an admitted child (`MAE reservation:`) or at the operator's own message, which starts a turn with a fresh pool.
 */
export function spentSubagentPool(history: ReadonlyArray<HistoryMessage>): string | undefined {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const message = history[i];
    if (message === undefined) continue;
    if (message.role === "user" && message.provenance !== "harness") return undefined;
    if (message.role !== "tool" || typeof message.content !== "string") continue;
    const content = message.content;
    if (content.includes(SUBAGENT_POOL_SPENT_MARKER)) {
      return content.split("\n").find((line) => line.includes(SUBAGENT_POOL_SPENT_MARKER))?.trim();
    }
    if (content.includes("MAE reservation:")) return undefined;
  }
  return undefined;
}

/** Standalone lookups and diagnostics do not start a managed review. */
const LOOKUP_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "", "pr-context", "board", "reviews", "accounts", "loop", "budget", "tier", "floor", "stack", "reviewers",
  "ci-triage", "conform", "metrics", "plan-eval", "lightweight", "release", "help", "--help", "-h",
]);

/** Read-only modes of commands that can also do work in a managed review. */
const LOOKUP_ACTIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ["state", ["show", "list"]],
  ["jev-edit-guard", ["status"]],
  ["layers", ["status"]],
  ["agents", ["status", "capabilities"]],
]);

function continuesReview({ subcommand, args }: ReviewInvocation): boolean {
  if (LOOKUP_SUBCOMMANDS.has(subcommand) || args.some((arg) => arg === "--help" || arg === "-h")) return false;
  const action = args[0];
  if (action !== undefined && LOOKUP_ACTIONS.get(subcommand)?.includes(action) === true) return false;
  // Estimate only reads unless the operator is confirming a round plan.
  return subcommand !== "estimate" || args.includes("--confirm");
}

/** The subcommands that print the package they opened (`# managed review: <id>` and `path: <dir>`). */
const OPENING_SUBCOMMANDS: ReadonlySet<string> = new Set(["start", "attach", "ingest", "plan"]);
/** The subcommands whose first positional argument is a review id or package path. */
const PACKAGE_ARG_SUBCOMMANDS: ReadonlySet<string> = new Set(["status", "readiness", "complete", "attach", "publish", "verdict", "show", "release"]);
/**
 * The `keryx review` flags that take no value (the ones `review.ts` reads with `args.includes`, plus the publish and
 * import switches): the word after one can still be the positional id. Any other `--flag` (no `=`) takes the next word,
 * so `--waive-coverage "<reason>"` and `--detail`-less forms stay right. A test keeps this list equal to the flags
 * `review.ts` reads as switches.
 */
export const VALUELESS_FLAGS: ReadonlySet<string> = new Set([
  "--json",
  "--yes",
  "--dry-run",
  "--force",
  "--partial",
  "--help",
  "--unattended",
  "--automatic",
  "--final",
  "--allow-closed-pr",
  "--no-prior-round",
  "--detail",
  "--brief",
  "--degradation",
  "--all",
  "--gating",
  "--style",
  "--confirm",
  "--explain",
  "--live",
  "--full",
  "--no-related-tests",
  "--no-text-links",
  "--report-only",
  "--scoped-diff",
  "--security",
  "--premise",
  "--from-shell-config",
  "--forced-strategy-change",
  "--allow-flagged",
  "--pass",
]);
/** The lines `keryx review start|attach|ingest` prints about the package it opened. */
const OWN_OUTPUT_LINE = /^(# managed review(?: released)?|path): (\S.*)$/;
/** The npm package keryx runs from through `npx`/`bunx`/`pnpx`/`bun x`, with an optional `@version`. */
const KERYX_PACKAGE = /^(?:@mrciphersmith\/)?keryx(?:@[^\s/]+)?$/;
/**
 * Programs a pipeline's later stage may run while what the tool printed stays the left command's output: they pass on,
 * cut or copy what they read. Every reader of files (`cat`, `head`, `tail`, `less`, `more`, `grep`) counts only as a pure
 * stdin filter: naming a file of its own, or searching a tree, prints something that is not keryx's output.
 */
const PIPE_FILTERS: ReadonlySet<string> = new Set(["tee", "head", "tail", "cat", "grep", "less", "more"]);
/**
 * Options that consume the next word as their value, per reader, so that word is not a file operand. `cat`, `less` and
 * `more` have none here: their `-n`, `-c`, `-m` are plain switches, and a word after one is a file (review LG-R5-001).
 */
const NO_VALUE_OPTIONS: ReadonlySet<string> = new Set();
const HEAD_TAIL_VALUE_OPTIONS: ReadonlySet<string> = new Set(["-n", "-c", "--lines", "--bytes"]);
const GREP_VALUE_OPTIONS: ReadonlySet<string> = new Set(["-m", "--max-count", "-A", "-B", "-C", "--include", "--exclude"]);
const READER_VALUE_OPTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  head: HEAD_TAIL_VALUE_OPTIONS,
  tail: HEAD_TAIL_VALUE_OPTIONS,
  cat: NO_VALUE_OPTIONS,
  less: NO_VALUE_OPTIONS,
  more: NO_VALUE_OPTIONS,
};
/** grep options that take the pattern (or the pattern file) from the option, so a file operand is every positional word. */
const GREP_PATTERN_OPTIONS: ReadonlySet<string> = new Set(["-e", "--regexp", "-f", "--file"]);
/** grep options that read a tree or a directory instead of stdin. */
const GREP_TREE_OPTION = /^(?:--(?:recursive|dereference-recursive|directories(?:=.*)?)|-[A-Za-z]*[rRd][A-Za-z]*)$/;
/** The keryx package names a checkout's or install's `package.json` carries. */
const KERYX_PACKAGE_NAMES: ReadonlySet<string> = new Set(["keryx", "@mrciphersmith/keryx"]);

/** One `keryx review` invocation of a shell line: the directory it ran in, its words after `review`, and whether it ran alone. */
export type ReviewInvocation = { cwd: string; subcommand: string; args: string[]; alone: boolean };

/** One command of a shell line: its words, and whether it reads a pipe (a later stage of a pipeline). */
export type ShellCommand = { words: string[]; piped: boolean };

/** What {@link shellCommands} has read so far: the finished commands and the command and word being built. */
type LexState = {
  commands: ShellCommand[];
  words: string[];
  word: string;
  inWord: boolean;
  quotedWord: boolean;
  quote: "'" | '"' | undefined;
  piped: boolean;
  /** The next word is a redirection's target: dropped. */
  dropNext: boolean;
};

const nextIs = (line: string, at: number, chars: string): boolean => at + 1 < line.length && chars.includes(line[at + 1]!);

function endWord(state: LexState): void {
  if (state.inWord) {
    if (state.dropNext) state.dropNext = false;
    else state.words.push(state.word);
  }
  state.word = "";
  state.inWord = false;
  state.quotedWord = false;
}

function endCommand(state: LexState, nextPiped: boolean): void {
  endWord(state);
  state.dropNext = false;
  if (state.words.length > 0) state.commands.push({ words: state.words, piped: state.piped });
  state.words = [];
  state.piped = nextPiped;
}

/**
 * A character inside quotes. In double quotes a backslash escapes only `$`, a backtick, `"`, `\` and a newline (as sh
 * reads it): a Windows path keeps its separators. Returns the index of the last character used.
 */
function readQuoted(state: LexState, line: string, at: number): number {
  const ch = line[at]!;
  if (ch === state.quote) state.quote = undefined;
  else if (ch === "\\" && state.quote === '"' && at + 1 < line.length && '$`"\\\n'.includes(line[at + 1]!)) {
    state.word += line[at + 1];
    return at + 1;
  } else state.word += ch;
  return at;
}

/** A redirection operator at `at` (`>`, `<` or `&>`): ends the word before it and drops its target. Returns the index of the operator's last character. */
function readRedirection(state: LexState, line: string, at: number): number {
  const ch = line[at]!;
  // The fd number of `2>` belongs to the redirection, not to the command.
  if (state.inWord && !state.quotedWord && /^\d+$/.test(state.word)) {
    state.word = "";
    state.inWord = false;
  } else endWord(state);
  let last = at;
  if (ch === "&") {
    last += 1;
    if (nextIs(line, last, ">")) last += 1;
  } else if (ch === ">") {
    if (nextIs(line, last, ">&|")) last += 1;
  } else if (nextIs(line, last, "<")) {
    last += 1;
    if (nextIs(line, last, "<")) last += 1;
  } else if (nextIs(line, last, "&>")) last += 1;
  state.dropNext = true;
  return last;
}

/** A command separator at `at` (`&`, `&&`, `;`, newline, `|`, `||`, `|&`): ends the command. Returns the index of its last character. */
function readSeparator(state: LexState, line: string, at: number): number {
  const ch = line[at]!;
  if (ch !== "|") {
    endCommand(state, false);
    return ch === "&" && nextIs(line, at, "&") ? at + 1 : at;
  }
  if (nextIs(line, at, "|")) {
    endCommand(state, false);
    return at + 1;
  }
  endCommand(state, true);
  return nextIs(line, at, "&") ? at + 1 : at;
}

/**
 * The shell line split into commands, each into words (quotes removed, a backslash escaping the next character outside
 * single quotes). A command ends at `;`, `&&`, `||`, a background `&`, a newline, or a pipe `|`/`|&` (the command after
 * a pipe is `piped`). A redirection is neither a separator nor a word: `>`, `>>`, `<`, `<<`, `<<<`, `>|`, `<>`, `>&n`,
 * `<&n`, `&>`, `&>>`, and an fd number written right before one (`2>&1`), are dropped with their target. A small reader,
 * not a shell: it is enough to tell which program a command runs and with which words. Subshells, command
 * substitutions and heredocs are not read.
 */
export function shellCommands(line: string): ShellCommand[] {
  const state: LexState = { commands: [], words: [], word: "", inWord: false, quotedWord: false, quote: undefined, piped: false, dropNext: false };
  for (let at = 0; at < line.length; at += 1) {
    const ch = line[at]!;
    if (state.quote !== undefined) at = readQuoted(state, line, at);
    else if (ch === "'" || ch === '"') {
      state.quote = ch;
      state.inWord = true;
      state.quotedWord = true;
    } else if (ch === "\\" && at + 1 < line.length) {
      state.word += line[++at];
      state.inWord = true;
    } else if (ch === ">" || ch === "<" || (ch === "&" && nextIs(line, at, ">"))) at = readRedirection(state, line, at);
    else if (ch === "&" || ch === ";" || ch === "\n" || ch === "|") at = readSeparator(state, line, at);
    else if (/\s/.test(ch)) endWord(state);
    else {
      state.word += ch;
      state.inWord = true;
    }
  }
  endCommand(state, false);
  return state.commands;
}

/** The last path component of a program or script word, for a `/` or a `\` separated path. */
const baseName = (word: string): string => path.posix.basename(word.replace(/\\/g, "/"));

/**
 * The words after the keryx program when `command` runs keryx, else undefined: `keryx` by any path; `npx`, `bunx`,
 * `pnpx` or `bun x` of the `keryx` / `@mrciphersmith/keryx` package (any version); `bun`/`node` [`run`] of a `cli.ts` or
 * `cli.js` that is keryx's own entry point (see {@link isKeryxEntry}; `bun src/cli.ts` in a keryx checkout, resolved from
 * `cwd`); `bun run keryx` (the package script).
 */
export function keryxArgs(command: readonly string[], cwd: string = process.cwd()): string[] | undefined {
  const [program, ...rest] = command;
  if (program === undefined) return undefined;
  const name = baseName(program);
  if (name === "keryx") return rest;
  const bunX = name === "bun" && rest[0] === "x";
  if (name === "npx" || name === "bunx" || name === "pnpx" || bunX) {
    const words = bunX ? rest.slice(1) : rest;
    let at = 0;
    for (; at < words.length && words[at]!.startsWith("-"); at += 1) {
      if (words[at] === "--") {
        at += 1;
        break;
      }
      if (words[at] === "-p" || words[at] === "--package") at += 1;
    }
    return at < words.length && KERYX_PACKAGE.test(words[at]!) ? words.slice(at + 1) : undefined;
  }
  if (name !== "bun" && name !== "node") return undefined;
  const run = rest[0] === "run";
  let at = run ? 1 : 0;
  while (at < rest.length && rest[at]!.startsWith("-")) at += 1;
  const script = rest[at];
  if (script === undefined) return undefined;
  const bunScript = name === "bun" && run && script === "keryx";
  return bunScript || isKeryxEntry(script, cwd) ? rest.slice(at + 1) : undefined;
}

/**
 * Whether `script` (resolved from `cwd`) is a `cli.ts` / `cli.js` of the keryx package: the nearest `package.json` above it
 * (at most three directories up) names keryx. Another project's `cli.js` is not keryx's.
 */
function isKeryxEntry(script: string, cwd: string): boolean {
  const scriptName = baseName(script);
  if (scriptName !== "cli.ts" && scriptName !== "cli.js") return false;
  let dir = path.dirname(path.resolve(cwd, script));
  for (let up = 0; up < 3; up += 1, dir = path.dirname(dir)) {
    try {
      const { name } = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { name?: unknown };
      return typeof name === "string" && KERYX_PACKAGE_NAMES.has(name);
    } catch {
      // No readable package.json here: look one directory up.
    }
  }
  return false;
}

/** The words of a file-reading filter that name a file (or, for grep, a tree): positional words other than option values. */
function readerOperands(args: readonly string[], skipValue: ReadonlySet<string>): string[] {
  const operands: string[] = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]!;
    if (arg === "--") operands.push(...args.slice(at + 1));
    else if (skipValue.has(arg)) at += 1;
    else if (!arg.startsWith("-")) operands.push(arg);
    if (arg === "--") break;
  }
  return operands;
}

/** True for a pipeline stage that only passes the left command's output on (see {@link PIPE_FILTERS}). */
function isPipeFilter(command: readonly string[]): boolean {
  const program = command[0] === undefined ? "" : baseName(command[0]);
  if (!PIPE_FILTERS.has(program)) return false;
  const args = command.slice(1);
  if (program === "tee") return true;
  if (program !== "grep") return readerOperands(args, READER_VALUE_OPTIONS[program] ?? NO_VALUE_OPTIONS).length === 0;
  if (args.some((arg) => GREP_TREE_OPTION.test(arg))) return false;
  // The pattern is one positional word, unless an option supplies it; any further word is a file.
  const patternFromOption = args.some((arg) => GREP_PATTERN_OPTIONS.has(arg));
  return readerOperands(args, new Set([...GREP_VALUE_OPTIONS, ...GREP_PATTERN_OPTIONS])).length <= (patternFromOption ? 0 : 1);
}

const SHELL_ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/;
const SHELL_VARIABLE = /\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g;
/** A word longer than this after expansion is left as written: a variable naming a package path is short. */
const MAX_EXPANDED_WORD_CHARS = 4096;

/**
 * `word` with `$NAME` and `${NAME}` replaced by the value the same shell line assigned (`NAME=value`) and `$PWD` by the
 * directory the command runs in. A variable the line never assigned stays as written. Enough to follow the package
 * variable a review command line sets for itself; not a shell: quoting, defaults (`${X:-y}`) and substitutions are not read.
 */
function expandVariables(word: string, variables: ReadonlyMap<string, string>, dir: string): string {
  if (!word.includes("$")) return word;
  const expanded = word.replace(SHELL_VARIABLE, (match, braced: string | undefined, bare: string | undefined) => {
    const name = braced ?? bare ?? "";
    return variables.get(name) ?? (name === "PWD" ? dir : match);
  });
  return expanded.length > MAX_EXPANDED_WORD_CHARS ? word : expanded;
}

/**
 * The `keryx review` invocations of one executed shell line, each with the directory it ran in: the session's cwd, moved
 * by a `cd <dir>` command before it (`cd sub && keryx review start …`). `alone` is true when the line holds nothing but
 * `cd` commands, this one invocation and pipe filters reading its output (`| tee log`), so what the tool printed is
 * keryx's own output. A redirection (`2>&1`) is neither a command nor a word (see {@link shellCommands}); keryx is
 * recognised however it is run (see {@link keryxArgs}).
 */
export function keryxReviewInvocations(line: string, cwd: string): ReviewInvocation[] {
  const found: ReviewInvocation[] = [];
  let dir = cwd;
  let others = 0;
  let pipedKeryx = false;
  // `P=.metaproject/reviews/<name>; keryx review readiness "$P"` names the package as much as the literal path does.
  const variables = new Map<string, string>();
  for (const { words, piped } of shellCommands(line)) {
    let start = 0;
    for (; start < words.length; start += 1) {
      const assignment = SHELL_ASSIGNMENT.exec(words[start]!);
      if (assignment === null) break;
      variables.set(assignment[1]!, expandVariables(assignment[2]!, variables, dir));
    }
    const command = words.slice(start).map((word) => expandVariables(word, variables, dir));
    if (!piped && command[0] === "cd" && command.length === 2) {
      dir = path.resolve(dir, command[1]!);
      continue;
    }
    const keryx = keryxArgs(command, dir);
    if (keryx !== undefined && keryx[0] === "review") {
      found.push({ cwd: dir, subcommand: keryx[1] ?? "", args: keryx.slice(2), alone: false });
      // A keryx fed by a pipe ran, but what the tool printed may still be the left command's.
      if (piped) pipedKeryx = true;
      continue;
    }
    // A pipeline keeps its left command: a filter reading that command's output is not another command.
    if (piped && isPipeFilter(command)) continue;
    others += 1;
  }
  const alone = found.length === 1 && others === 0 && !pipedKeryx;
  return found.map((invocation) => ({ ...invocation, alone }));
}

/**
 * `command` without the bodies of its heredocs. A heredoc body is data fed to a program (a script, a file being
 * written), not commands: a test file or a help text written through one that holds a line starting `keryx review …`
 * must not read as a review the session ran. The opening line stays; the body and its terminator line are dropped.
 */
export function stripHeredocBodies(command: string): string {
  const lines = command.split("\n");
  const kept: string[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]!;
    kept.push(line);
    const terminator = heredocTerminator(line);
    if (terminator === undefined) continue;
    // A body with no closing line is not a heredoc this reader understands: keep everything after it, so a real
    // `keryx review` command below is never dropped for want of a delimiter.
    const end = lines.findIndex((candidate, index) => index > at && candidate.trim() === terminator);
    if (end === -1) continue;
    at = end;
  }
  return kept.join("\n");
}

/** Programs that run their standard input: a heredoc fed to one is commands, not data. */
const SHELL_READERS: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "source", ".", "eval", "xargs", "ssh"]);

/** The delimiter of a data heredoc opened on `line`: outside quotes and arithmetic, and not fed to a shell. */
function heredocTerminator(line: string): string | undefined {
  const opened = /(?<!<)<<(?!<)-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_.-]*)\1/.exec(line);
  if (opened === null) return undefined;
  const before = line.slice(0, opened.index);
  if (before.includes("((") || (before.match(/'/g)?.length ?? 0) % 2 === 1 || (before.match(/"/g)?.length ?? 0) % 2 === 1) return undefined;
  const words = before.split(/[|;&]/).pop()?.trim().split(/\s+/) ?? [];
  const program = words.find((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
  if (program !== undefined && SHELL_READERS.has(path.basename(program))) return undefined;
  return opened[2];
}

/** The shell line of a tool call, when it is a shell tool's (`{ command }`); undefined for any other tool. */
function executedCommand(call: { name?: string | undefined; arguments: string }): string | undefined {
  if (call.name === undefined || !SHELL_TOOL_NAMES.has(call.name)) return undefined;
  try {
    const parsed = JSON.parse(call.arguments) as { command?: unknown };
    return typeof parsed?.command === "string" ? stripHeredocBodies(parsed.command) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The package a review operator card names (`review_complete`, `review_decide_premise`, `review_override_reviewers`,
 * `review_waive_coverage`, …: `{ package }`), as a path or a review id; undefined for any other tool. The card is this
 * session's own call on its package, so it names the package as an executed `keryx review` command does.
 */
function cardPackage(call: { name?: string | undefined; arguments: string }): string | undefined {
  if (call.name === undefined || !call.name.startsWith("review_") || !call.arguments.includes("package")) return undefined;
  try {
    const parsed = JSON.parse(call.arguments) as { package?: unknown };
    return typeof parsed?.package === "string" && parsed.package.length <= MAX_PREFIX_CHARS + MAX_NAME_CHARS ? parsed.package : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The review ids an invocation names at an explicit argument position: the value of `--review-id`/`--package`, and for a
 * subcommand that takes a package, its first positional word. A word right after another `--flag` (no `=`) is that flag's
 * value, not the positional (`readiness --flow 460 <id>` names `<id>`, never `460`), unless the flag takes none.
 */
export function explicitReviewIds(invocation: ReviewInvocation): string[] {
  const ids: string[] = [];
  const args = invocation.args;
  let positional: string | undefined;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]!;
    const flag = /^--(review-id|package)(?:=(.*))?$/.exec(arg);
    if (flag !== null) {
      const value = flag[2] ?? args[at + 1];
      if (flag[2] === undefined) at += 1;
      if (value !== undefined && SAFE_REVIEW_ID.test(value)) ids.push(value);
    } else if (arg.startsWith("-")) {
      if (arg.startsWith("--") && !arg.includes("=") && !VALUELESS_FLAGS.has(arg)) at += 1;
    } else positional ??= arg;
  }
  if (PACKAGE_ARG_SUBCOMMANDS.has(invocation.subcommand) && positional !== undefined && SAFE_REVIEW_ID.test(positional)) ids.push(positional);
  return ids;
}

function remember<T>(items: Map<T, true>, item: T, cap: number): void {
  items.delete(item);
  items.set(item, true);
  if (items.size > cap) items.delete(items.keys().next().value as T);
}

function inside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (rel.split(/[\\/]/)[0] !== ".." && !path.isAbsolute(rel));
}

/**
 * Collects {@link SessionReviewNames} from a history incrementally: `update` scans only the messages added since the
 * last call. When the history is rewritten (compacted or cleared) the scan starts over on the new history, but what
 * the session named so far is kept: a compaction drops the `keryx review` calls that named a package, not the fact
 * that they ran. Only executed shell commands count (a file write that mentions `keryx review` names nothing), and
 * only the ids and paths they name are kept, never the command text.
 */
export class SessionReviewTracker {
  private cursor = 0;
  private last: unknown;
  private runSeen = false;
  private startedAt: number | undefined;
  /** Call id -> the invocation whose result is awaited (only one that ran alone and opens a package). */
  private readonly pendingCalls = new Map<string, ReviewInvocation>();
  private readonly roots = new Map<string, true>();
  private readonly packageDirs = new Map<string, true>();
  private readonly reviewIds = new Map<string, ScopedReviewId>();
  private readonly releasedIds = new Map<string, true>();

  constructor(readonly cwd: string) {}

  update(history: ReadonlyArray<HistoryMessage>): SessionReviewNames {
    if (history.length < this.cursor || (this.cursor > 0 && history[this.cursor - 1] !== this.last)) this.rescan();
    for (; this.cursor < history.length; this.cursor += 1) this.scan(history[this.cursor]!);
    this.last = history[this.cursor - 1];
    const cwd = path.resolve(this.cwd);
    const ids = [...this.reviewIds.values()];
    return {
      roots: [...this.roots.keys()],
      packageDirs: [...this.packageDirs.keys()],
      reviewIds: ids.filter((entry) => entry.root === cwd).map((entry) => entry.id),
      scopedReviewIds: ids.filter((entry) => entry.root !== cwd),
      runSeen: this.runSeen,
      releasedIds: [...this.releasedIds.keys()],
      ...(this.startedAt === undefined ? {} : { startedAt: this.startedAt }),
    };
  }

  /** The history was rewritten: read it again from the start, keeping what was already named. */
  private rescan(): void {
    this.cursor = 0;
    this.last = undefined;
    this.pendingCalls.clear();
  }

  private scan(message: HistoryMessage): void {
    const at = message.ts === undefined ? Number.NaN : Date.parse(message.ts);
    if (!Number.isNaN(at) && (this.startedAt === undefined || at < this.startedAt)) this.startedAt = at;
    for (const call of message.toolCalls ?? []) {
      if (call.name === "skill_load" && call.arguments.includes("review-orchestrator")) this.runSeen = true;
      const carded = cardPackage(call);
      if (carded !== undefined) {
        this.namePaths(carded, path.resolve(this.cwd));
        this.nameId(path.resolve(this.cwd), carded);
      }
      const command = executedCommand(call);
      if (command === undefined || !command.includes("review")) continue;
      const cwd = path.resolve(this.cwd);
      for (const invocation of keryxReviewInvocations(command, cwd)) {
        if (invocation.subcommand === "release" && inside(cwd, invocation.cwd)) {
          for (const id of explicitReviewIds(invocation)) remember(this.releasedIds, id, MAX_SESSION_REVIEW_IDS);
          for (const arg of invocation.args) {
            for (const { name } of reviewPackagePaths(arg)) remember(this.releasedIds, name, MAX_SESSION_REVIEW_IDS);
          }
          continue;
        }
        if (!continuesReview(invocation) || !inside(cwd, invocation.cwd)) continue;
        this.runSeen = true;
        // A `keryx review` command run in another directory (`cd sub && …`) works on that directory's project, whether or
        // not its output was read: it is a root to scan.
        if (invocation.cwd !== cwd) remember(this.roots, invocation.cwd, MAX_SESSION_REVIEW_ROOTS);
        for (const arg of invocation.args) this.namePaths(arg, invocation.cwd);
        for (const id of explicitReviewIds(invocation)) this.nameId(invocation.cwd, id);
        if (call.id !== undefined && invocation.alone && OPENING_SUBCOMMANDS.has(invocation.subcommand)) {
          this.pendingCalls.delete(call.id);
          this.pendingCalls.set(call.id, invocation);
          if (this.pendingCalls.size > MAX_PENDING_CALLS) this.pendingCalls.delete(this.pendingCalls.keys().next().value as string);
        }
      }
    }
    if (message.role !== "tool" || message.toolCallId === undefined) return;
    const invocation = this.pendingCalls.get(message.toolCallId);
    if (invocation === undefined) return;
    this.pendingCalls.delete(message.toolCallId);
    if (typeof message.content !== "string") return;
    if (invocation.subcommand === "plan") {
      if (invocation.args.includes("--json")) {
        try {
          const plan = JSON.parse(message.content) as { package?: unknown } | null;
          if (typeof plan?.package === "string") this.namePaths(plan.package, invocation.cwd);
        } catch { /* A failed or truncated plan is not a package binding. */ }
      } else {
        const planPath = /^plan: (.+)$/m.exec(message.content)?.[1];
        if (planPath !== undefined) this.namePaths(planPath, invocation.cwd);
      }
      return;
    }
    if (!message.content.includes("# managed review")) return;
    const lines = message.content.split("\n").flatMap((line) => {
      const match = OWN_OUTPUT_LINE.exec(line.trimEnd());
      return match === null ? [] : [match];
    });
    for (const [, kind, id] of lines) {
      if (kind === "# managed review released" && id !== undefined) {
        remember(this.releasedIds, path.basename(id), MAX_SESSION_REVIEW_IDS);
      }
    }
    if (!message.content.includes("# managed review: ")) return;
    const paths = lines.filter((line) => line[1] === "path");
    // A printed path is authoritative, including when it points outside the project's standalone reviews.
    // Do not alias it to a same-id directory under the invocation's cwd.
    if (paths.length > 0) {
      for (const [, , dir] of paths) if (dir !== undefined) this.namePaths(dir, invocation.cwd);
    } else {
      for (const [, kind, id] of lines) if (kind === "# managed review" && id !== undefined) this.nameId(invocation.cwd, id);
    }
  }

  private nameId(root: string, id: string): void {
    if (!SAFE_REVIEW_ID.test(id) || id === "." || id === "..") return;
    const key = path.join(reviewsRoot(root), id);
    this.reviewIds.delete(key);
    this.reviewIds.set(key, { root, id });
    const oldest = this.reviewIds.keys().next().value;
    if (this.reviewIds.size > MAX_SESSION_REVIEW_IDS && oldest !== undefined) this.reviewIds.delete(oldest);
  }

  private namePaths(text: string, from: string): void {
    const cwd = path.resolve(this.cwd);
    for (const { prefix, name } of reviewPackagePaths(text)) {
      const root = path.resolve(from, prefix === "" ? "." : prefix);
      if (!inside(cwd, root) || name === "." || name === "..") continue;
      remember(this.packageDirs, path.join(root, METAPROJECT, REVIEWS, name), MAX_SESSION_REVIEW_DIRS);
      if (root !== cwd) remember(this.roots, root, MAX_SESSION_REVIEW_ROOTS);
    }
  }
}

const trackers = new WeakMap<object, SessionReviewTracker>();

/**
 * {@link SessionReviewNames} for `history`, cached per history array so each stop scans only the new messages.
 * Taken only from this session's executed `keryx review` commands (a shell tool call), from explicit argument
 * positions and paths, and from the `path:` and `# managed review:` lines keryx printed in reply to one that ran alone,
 * and only for paths inside `cwd`.
 */
export function sessionReviewNames(history: ReadonlyArray<HistoryMessage>, cwd: string): SessionReviewNames {
  let tracker = trackers.get(history);
  if (tracker === undefined || tracker.cwd !== cwd) {
    tracker = new SessionReviewTracker(cwd);
    trackers.set(history, tracker);
  }
  return tracker.update(history);
}

/** Resolve ids to directory names in their own root; never trust an id claimed by a manifest. */
function namedPackageDirs(cwd: string, named: Partial<SessionReviewNames>): ReadonlySet<string> {
  const dirs = new Set((named.packageDirs ?? []).map((dir) => path.resolve(dir)));
  for (const { root, id } of [...(named.scopedReviewIds ?? []), ...(named.reviewIds ?? []).map((id) => ({ root: cwd, id }))]) {
    if (SAFE_REVIEW_ID.test(id) && id !== "." && id !== "..") dirs.add(path.join(reviewsRoot(path.resolve(root)), id));
  }
  return dirs;
}

/** At most this many package manifests of one root are read at once. */
const SCAN_CONCURRENCY = 16;

type NamedPackageScan = { open: PackageCandidate[]; closed: boolean };

async function scanRoot(root: string, since: number, namedDirs: ReadonlySet<string>): Promise<NamedPackageScan> {
  const reviews = reviewsRoot(root);
  let entries: Dirent[];
  try {
    entries = await readdir(reviews, { withFileTypes: true });
  } catch {
    return { open: [], closed: false }; // An unreadable root provides no package or closure evidence.
  }
  const names = entries.filter((entry) => entry.isDirectory() && namedDirs.has(path.join(reviews, entry.name)));
  const read = await mapBounded(names, SCAN_CONCURRENCY, async ({ name }) => {
    const dir = path.join(reviews, name);
    const head = await readManifestHead(dir);
    if (head === undefined || (head.mode !== "review-flow" && head.mode !== "ingest")) return undefined;
    const info = await stat(path.join(dir, "manifest.json")).catch(() => undefined);
    return info === undefined ? undefined : { dir, name, head, mtime: info.mtimeMs };
  });
  const open: PackageCandidate[] = [];
  let closed = false;
  for (const entry of read) {
    if (entry === undefined) continue;
    const { dir, name, head, mtime } = entry;
    if (head.status === "closed") closed ||= mtime >= since;
    else open.push({ dir, mtime, id: name, root });
  }
  return { open, closed };
}

/** Among named open packages, prefer the active-review pointer; otherwise take the newest. */
async function pickPackage(roots: readonly string[], candidates: readonly PackageCandidate[]): Promise<PackageCandidate | null> {
  if (candidates.length === 0) return null;
  const pointers = await Promise.all(roots.map((root) => resolveProjectActiveReview(root)));
  const pointed = candidates.find((candidate) => pointers.some((pointer) => pointer !== undefined && path.resolve(pointer.dir) === candidate.dir));
  return pointed ?? candidates.reduce<PackageCandidate | null>((best, candidate) => (best === null || candidate.mtime > best.mtime ? candidate : best), null);
}

/** The review id as quoted in a harness nudge: an id that is not a plain token is replaced, never rendered raw. */
function displayId(id: string, dir: string): string {
  if (SAFE_REVIEW_ID.test(id)) return id;
  const base = path.basename(dir).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
  return base === "" ? "(unnamed package)" : base;
}

/** The placeholder blocker when this session neither opened nor named a package. It never claims none exists. */
export const NO_PACKAGE_BLOCKER =
  "no review package this session opened or named: `keryx review start` has not opened one, and no `keryx review` command in this session names an open package by its path or review id";

/** Only a result matching its driver counts. Chunk output and truncated replies cannot substitute for it. */
async function dispatchProgress(packageDir: string): Promise<Pick<OpenManagedReview, "rawResults" | "plannedDispatches">> {
  const driverDir = path.join(packageDir, "drivers");
  const rawDir = path.join(packageDir, "raw");
  const drivers = await readdir(driverDir, { withFileTypes: true }).catch(() => []);
  const files = drivers.filter((entry) => entry.isFile() && entry.name.endsWith(".json"));
  const seen = new Set<string>();
  const results = await mapBounded(files, SCAN_CONCURRENCY, async ({ name }) => {
    try {
      const driver = JSON.parse(await readFile(path.join(driverDir, name), "utf8")) as DriverFile | null;
      if (typeof driver?.result !== "string" || typeof driver.reviewer !== "string") return false;
      const file = path.resolve(packageDir, driver.result);
      if (path.dirname(file) !== rawDir || path.extname(file) !== ".txt" || seen.has(file)) return false;
      seen.add(file);
      const info = await lstat(file);
      if (!info.isFile() || info.size > MAX_CONTENT_HASH_BYTES) return false;
      const reply = parseReviewResult(await readFile(file, "utf8"));
      return reply?.reviewer === driver.reviewer && (reply.status === "DONE" || reply.status === "DONE_WITH_CONCERNS");
    } catch { return false; /* Unreadable evidence never counts as a result. */ }
  });
  return { plannedDispatches: files.length, rawResults: results.filter(Boolean).length };
}

/** The round of a Desktop review (`review.json`) this session is bound to, and the package that round names. */
export type SessionBinding = {
  root: string;
  /** The review-state id (`<owner>-<repo>-<pr>-<viewer>`), not a package directory name. */
  stateId: string;
  round: number;
  /** Absolute package directory the round names; null while the round has no package. */
  packageDir: string | null;
  /** When the round opened (ms): a package closed before that is not this round's finish. */
  openedAt: number;
};

/**
 * The review whose CURRENT round lists one of `sessionIds` among its sessions (`keryx review state open --session`),
 * newest first when several do. A review's last round that this session never joined is another run's: a concurrent
 * session reviewing another pull request in the same project is never bound here. A closed review binds nothing.
 */
export async function sessionBinding(roots: readonly string[], sessionIds: readonly string[]): Promise<SessionBinding | undefined> {
  const ids = new Set(sessionIds.filter((id) => id !== ""));
  if (ids.size === 0) return undefined;
  let best: (SessionBinding & { at: number }) | undefined;
  const listings = await mapBounded(roots, SCAN_CONCURRENCY, async (root) => ({ root, listing: await listReviewStates(root).catch(() => undefined) }));
  for (const { root, listing } of listings) {
    for (const review of listing?.reviews ?? []) {
      if (review.state === "closed") continue;
      const round = review.rounds[review.rounds.length - 1];
      // A round replaced by `state open --fresh` is finished: it binds nothing.
      if (round === undefined || round.state === "abandoned") continue;
      // A later pass (flow 566, R1) binds like a new round did: a session that joined only an earlier pass, and is not
      // the current one, is not nudged about the package of another session's pass.
      const pass = lastPassOf(round);
      // The recorded pass decides; times alone tie when two passes open in the same millisecond.
      const joined = pass.number === 1 ? round.sessions : round.sessions.filter((session) => session.pass === undefined ? session.openedAt >= pass.openedAt : session.pass === pass.number);
      if (!((round.sessionId !== null && ids.has(round.sessionId)) || joined.some((session) => ids.has(session.id)))) continue;
      const parsed = Date.parse(round.updatedAt);
      const at = Number.isNaN(parsed) ? 0 : parsed;
      if (best !== undefined && at <= best.at) continue;
      const absolute = round.package === null ? null : path.resolve(root, round.package);
      const opened = Date.parse(round.openedAt);
      best = { root, stateId: review.id, round: round.number, packageDir: absolute !== null && inside(root, absolute) ? absolute : null, openedAt: Number.isNaN(opened) ? 0 : opened, at };
    }
  }
  if (best === undefined) return undefined;
  const { at: _at, ...binding } = best;
  return binding;
}

/**
 * The gate state of a session bound to a review round. The round's own package is the only one it looks at; a round with
 * no package is reported as that (never replaced by the newest package of the project, which may be a concurrent
 * session's). The signature is the package's own: another session's writes under the shared `data/review` tree must not
 * look like this session's progress. A package closed BEFORE the round opened is not its finish (a round can be pointed at
 * an old closed package with `state round --package`): the gate stays on and says so. `null` once it closed after.
 */
async function boundReviewGateState(binding: SessionBinding, options: { signal?: AbortSignal | undefined; now?: number | undefined }): Promise<OpenManagedReview | null> {
  const { signal, now } = options;
  const label = displayId(binding.stateId, binding.root);
  const mark = { stateId: binding.stateId, round: binding.round };
  if (binding.packageDir === null) {
    return {
      reviewId: label,
      packageDir: "",
      blockers: [
        `round ${binding.round} of review ${label} has no package bound: no package is chosen for it from the project; bind the one this round reviews with \`keryx review state round --review ${label} --package <dir>\`, or, when this round will not be reviewed, let it go with \`keryx review release ${binding.stateId}\``,
      ],
      signature: `unbound#${binding.stateId}#${binding.round}`,
      binding: mark,
    };
  }
  const head = await readManifestHead(binding.packageDir);
  if (head === undefined) {
    return {
      reviewId: label,
      packageDir: "",
      blockers: [`round ${binding.round} of review ${label} binds package ${path.relative(binding.root, binding.packageDir)}, which has no readable manifest.json`],
      signature: `unreadable#${binding.stateId}#${binding.round}`,
      binding: mark,
    };
  }
  if (head.status === "closed") {
    const closedAt = await stat(path.join(binding.packageDir, "manifest.json")).then((info) => info.mtimeMs).catch(() => 0);
    if (closedAt >= binding.openedAt) return null;
    return {
      reviewId: label,
      packageDir: "",
      blockers: [`round ${binding.round} of review ${label} binds package ${path.relative(binding.root, binding.packageDir)}, which was closed before this round opened: bind the package this round reviews`],
      signature: `closed-before#${binding.stateId}#${binding.round}`,
      binding: mark,
    };
  }
  throwIfAborted(signal);
  const blockers = await reviewCompletionBlockers(binding.packageDir);
  throwIfAborted(signal);
  const packageSignature = await dirSignature(binding.packageDir, { budget: { remaining: MAX_SIGNATURE_FILES }, signal, now });
  return {
    reviewId: displayId(path.basename(binding.packageDir), binding.packageDir),
    packageDir: binding.packageDir,
    blockers,
    signature: [blockers.join("|"), packageSignature].join("#"),
    binding: mark,
    ...await dispatchProgress(binding.packageDir),
  };
}

/**
 * The state `keryx review complete` is waiting on. A bound round owns its exact package; otherwise only package paths
 * or root-scoped ids named by this session are eligible. A closure since `since` releases an unbound gate only when
 * it matches a named package and there is no named open package left. With neither, return a placeholder rather than
 * adopting another session's package, even when a fresh active-review pointer names it.
 */
export async function findReviewGateState(
  cwd: string,
  since: number,
  named: Partial<SessionReviewNames> = {},
  options: { signal?: AbortSignal | undefined; now?: number | undefined; sessionIds?: readonly string[] | undefined } = {},
): Promise<OpenManagedReview | null> {
  const { signal, now } = options;
  throwIfAborted(signal);
  const roots = [...new Set([cwd, ...(named.roots ?? [])].map((r) => path.resolve(r)))];
  // A session that knows its own id is held to its own review: the Desktop round it joined, else only what it named.
  const sessionIds = (options.sessionIds ?? []).filter((id) => id !== "");
  const strict = sessionIds.length > 0;
  const binding = strict ? await sessionBinding(roots, sessionIds) : undefined;
  // `keryx review release <review-state-id>` lets go of the Desktop round itself, the one way out of a round that never
  // got a package (its blocker named only `state round --package`).
  if (binding !== undefined && await isReleasedPackage(binding.stateId, binding.stateId, named, sessionIds, roots)) return null;
  // Respect an open binding. A completed binding must not hide another open
  // package explicitly named in this session; never fall back to foreign packages.
  const bound = binding !== undefined && binding.packageDir !== null
    ? await boundReviewGateState(binding, { signal, now })
    : undefined;
  if (bound !== undefined && bound !== null) {
    if (await isReleasedPackage(bound.reviewId, path.basename(bound.packageDir), named, sessionIds, roots)) return null;
    return bound;
  }
  const dirs = namedPackageDirs(cwd, named);
  // The roots are independent: read them together.
  const scanned = await Promise.all(roots.map((root) => scanRoot(root, since, dirs)));
  throwIfAborted(signal);
  const best = await pickPackage(roots, scanned.flatMap((entry) => entry.open));
  if (best !== null && (await isReleasedPackage(best.id, path.basename(best.dir), named, sessionIds, roots))) return null;
  if (best === null) {
    if (bound === null) return null;
    if (binding !== undefined) return boundReviewGateState(binding, { signal, now });
    if (scanned.some((entry) => entry.closed)) return null;
  }
  const workingRoot = best?.root ?? cwd;
  // The mutation pass's scratch holds full worktree copies (hundreds of thousands of files after an interrupted run) and
  // is not review evidence, so the walk never enters it.
  const working = await dirSignature(path.join(workingRoot, ".metaproject", "data", "review"), {
    skip: new Set([path.join(workingRoot, SCRATCH_DIR)]),
    budget: { remaining: MAX_SIGNATURE_FILES },
    signal,
    now,
  });
  if (best === null) {
    return {
      reviewId: "(no package yet)",
      packageDir: "",
      blockers: [NO_PACKAGE_BLOCKER],
      signature: `none#${working}`,
    };
  }
  throwIfAborted(signal);
  const blockers = await reviewCompletionBlockers(best.dir);
  throwIfAborted(signal);
  const packageSignature = await dirSignature(best.dir, { budget: { remaining: MAX_SIGNATURE_FILES }, signal, now });
  return {
    reviewId: displayId(best.id, best.dir),
    packageDir: best.dir,
    blockers,
    signature: [blockers.join("|"), packageSignature, working].join("#"),
    ...await dispatchProgress(best.dir),
  };
}

/**
 * True when the transcript shows the review skill was loaded or a command started or continued a managed review.
 * Standalone diagnostics, lookups and help do not count, but explicit resume commands such as `status` do.
 */
export function reviewRunSeenInHistory(history: ReadonlyArray<HistoryMessage>): boolean {
  return new SessionReviewTracker(process.cwd()).update(history).runSeen === true;
}

/** The earliest message timestamp in the transcript: packages closed before it are not this run's. */
export function sessionStartedAt(history: ReadonlyArray<{ ts?: string | undefined }>): number {
  for (const message of history) {
    const at = message.ts === undefined ? Number.NaN : Date.parse(message.ts);
    if (!Number.isNaN(at)) return at;
  }
  return Date.now();
}

/** How the agent closes the package: the card when this session has the tool, the command otherwise (a session with no card tool). */
function closeStep(card: boolean): string {
  return card
    ? "call the `review_complete` card (the operator answers it; you never run `keryx review complete` yourself)"
    : "run `keryx review complete`";
}

/** Blockers that mean the saved reviewer results are not yet folded into canonical findings and closures. */
const RECONCILE_BLOCKER = /raw observations are not reconciled|unresolved research|closure needs evidence|finding link must resolve|not in the canonical findings/;

const DISPATCH_BLOCKER = /selected reviewer was not dispatched|reviewer scope is incomplete|raw result evidence is required/;

/** What the gate does next, computed from the package: the step, and the command that performs it. */
export function nextStepCommand(open: OpenManagedReview): { step: "dispatch" | "consolidation"; command: string } | undefined {
  const dir = open.packageDir;
  if (dir === "") return undefined;
  if (open.blockers.some((blocker) => DISPATCH_BLOCKER.test(blocker))) {
    return { step: "dispatch", command: `keryx review next --package ${shellWord(dir)}` };
  }
  const consolidated = open.blockers.some((b) => RECONCILE_BLOCKER.test(b));
  // Consolidation only when every planned dispatch has its result: a package starts with an unreconciled ledger, so that
  // refusal alone says nothing about whether the reviewers are done.
  const planned = open.plannedDispatches ?? 0;
  const saved = open.rawResults ?? 0;
  if (consolidated && planned > 0 && saved >= planned) {
    const pkg = shellWord(dir);
    return {
      step: "consolidation",
      command: `keryx review consolidate --package ${pkg} && keryx review ledger build --package ${pkg} --findings ${shellWord(`${dir}/findings.json`)} --dispositions ${shellWord(`${dir}/dispositions.json`)}`,
    };
  }
  return undefined;
}

function nextStep(open: OpenManagedReview, card: boolean): string {
  if (open.packageDir === "") {
    if (open.binding !== undefined) {
      return `Next: this session's round ${open.binding.round} of review ${open.binding.stateId} has no usable package. Bind the package it reviews with \`keryx review state round --review ${open.binding.stateId} --package <dir>\`, or open one with \`keryx review plan --target <pr-url> --host <host>\`; a package of another session is never used for it.`;
    }
    return `Next: to continue a review opened in an earlier session, name its package (\`keryx review status <review-id-or-path>\`); otherwise \`keryx review start --pr <n> --report <path>\` opens the package; then dispatch the reviewers per slice, save each result, \`keryx review ledger build <input-dir> --package <review-dir>\`, \`keryx review ingest ... --research <review-dir>/research.json\`, then ${closeStep(card)}.`;
  }
  const computed = nextStepCommand(open);
  if (computed?.step === "dispatch") {
    return `Next: check outstanding reviewer assignments with \`${computed.command}\` before consolidation.`;
  }
  if (computed !== undefined) {
    return (
      `Next: ${open.rawResults} result files for ${open.plannedDispatches} planned dispatches are present. Try ${computed.step} and check the ledger for any remaining gaps. Run: \`${computed.command}\` ` +
      `(it merges raw/*.txt one reviewer at a time into findings.json without replacing existing dispositions, so you never write that JSON by hand in one call), ` +
      `then \`keryx review ingest ... --research ${shellWord(`${open.packageDir}/research.json`)}\`, then ${closeStep(card)}.`
    );
  }
  if (open.blockers.some((b) => /research|dispatch/.test(b))) {
    return `Next: dispatch the reviewers per slice, build the research ledger with \`keryx review ledger build <input-dir> --package <review-dir>\` (it names every gap), \`keryx review ingest ... --research <review-dir>/research.json\`, then ${closeStep(card)}.`;
  }
  return `Next: write or ingest the missing artifacts (\`keryx review ingest\`), then ${closeStep(card)}.`;
}

/**
 * What `review complete` refuses on right now: the stall counter keys off this, not the package tree hash.
 * Incidental writes (orchestrator logs, busywork tools) must not reset the soft-stop and burn tokens.
 */
export function reviewGateRefusalKey(open: OpenManagedReview): string {
  return `${open.reviewId}\0${open.blockers.join("\0")}`;
}

/** Consecutive nudges that changed nothing (same completion refusals) before the shell stops nudging. */
export type ReviewGateInput = {
  open: OpenManagedReview | null;
  runSeen: boolean;
  continues: number;
  stalls: number;
  /** Previous {@link reviewGateRefusalKey}; renamed historically as `lastSignature`. */
  lastSignature: string | undefined;
  /** Whether this session has the `review_complete` card tool; false (a readline session) keeps the command wording. Default true. */
  cardAvailable?: boolean | undefined;
  /**
   * The refusal that says this turn's subagent runtime pool is spent ({@link spentSubagentPool}). A nudge cannot
   * refill it, only the operator's next message can, so the gate stops instead of driving more refused dispatches.
   */
  childPoolSpent?: string | undefined;
  /**
   * keryx's refusal of this session's writes to the open package ({@link lastWriteRefusal}), when the session got one and
   * a check now still refuses. No retry, flag or `--help` changes it, so the gate stops and tells the operator instead of
   * telling the model "a command that is refused is not a blocker".
   */
  writeRefusal?: string | undefined;
  /**
   * A card of this review a person did not confirm in this turn ({@link unconfirmedReviewCard}). Only that person can move
   * the review now, and the orchestrator tells the model to leave the round open and end with what is missing, so the gate
   * stops instead of asking for another way to close.
   */
  unconfirmedCard?: UnconfirmedReviewCard | undefined;
  /**
   * @deprecated Ignored. Tool calls that do not change completion refusals are not progress; passing this used to
   * reset stalls and keep the gate continuing forever (review-gate token burn).
   */
  progress?: boolean | undefined;
};

/**
 * The command that unbinds this session from `open` without closing it: the package path, else the Desktop review's id
 * (a round with no package is released by that id), else the package's id. Always with its argument — the bare
 * `keryx review release` the reminders used to print is a usage error.
 */
function releaseCommand(open: OpenManagedReview): string {
  const ref = open.packageDir !== "" ? open.packageDir : open.binding?.stateId ?? open.reviewId;
  return `keryx review release ${shellWord(ref)}`;
}

/** What keryx prints when it refuses a session's package write (package-write-auth.ts). */
export const WRITE_REFUSAL_MARK = "is not authorized to mutate";

/**
 * The last line of a tool result in `history` in which keryx refused this session's writes to `packageDir`, or undefined
 * when there is none. Evidence that a refusal happened; the caller checks it still holds before stopping on it.
 */
export function lastWriteRefusal(history: ReadonlyArray<HistoryMessage>, packageDir: string): string | undefined {
  if (packageDir === "") return undefined;
  const target = `${WRITE_REFUSAL_MARK} ${path.resolve(packageDir)}`;
  for (let at = history.length - 1; at >= 0; at -= 1) {
    const message = history[at]!;
    if (message.role !== "tool" || typeof message.content !== "string" || !message.content.includes(target)) continue;
    return message.content.split("\n").find((line) => line.includes(target))?.trim();
  }
  return undefined;
}

/**
 * The refusal line to stop the gate on: this session got one for `open`'s package ({@link lastWriteRefusal}) and the
 * same check, run now for the session, still refuses. A refusal that has since cleared (the binding was restored, a
 * caller token exported) is not a reason to stop.
 */
export async function ownershipRefusal(
  open: OpenManagedReview,
  history: ReadonlyArray<HistoryMessage>,
  sessionIds: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  const line = lastWriteRefusal(history, open.packageDir);
  const sessionId = sessionIds.find((id) => id !== "");
  if (line === undefined || sessionId === undefined) return undefined;
  const { authorizePackageWrite } = await import("./package-write-auth");
  const now = await authorizePackageWrite(open.packageDir, { ...env, KERYX_REVIEW_SESSION_ID: sessionId }, { cwd });
  return now.allowed ? undefined : line;
}

/** An operator card put to a person and not confirmed (`InteractiveToolResult.unconfirmedCard`). */
export type UnconfirmedReviewCard = { tool: string; package?: string; unanswered?: string };

/** The cards a review cannot close without. A declined publication or thread reply leaves nothing for `review complete` to wait on. */
const CLOSING_CARDS: ReadonlySet<string> = new Set([
  "review_confirm_plan",
  "review_waive_readiness",
  "review_waive_coverage",
  "review_waive_mutation",
  "review_override_reviewers",
  "review_chunks_answer",
  "review_decide_premise",
  "review_complete",
]);

/** The newest of `cards` that belongs to `open` and that its completion waits on. A card names its package by directory or by id. */
export function unconfirmedReviewCard(open: OpenManagedReview, cards: readonly UnconfirmedReviewCard[]): UnconfirmedReviewCard | undefined {
  const ids = new Set([open.reviewId, ...(open.packageDir === "" ? [] : [path.basename(open.packageDir)])]);
  return cards.filter((card) => CLOSING_CARDS.has(card.tool) && card.package !== undefined && ids.has(path.basename(card.package.trim()))).at(-1);
}

export type ReviewGateDecision =
  | { action: "accept" }
  | { action: "continue"; message: string; stalls: number; signature: string; waitMs: number; escalated: boolean }
  | { action: "stop"; report: string };

/** Backoff before the Nth no-progress nudge: none for the first, then 5 s doubling to a minute. */
export function reviewGateBackoffMs(stalls: number): number {
  return stalls <= 0 ? 0 : Math.min(5_000 * 2 ** (stalls - 1), 60_000);
}

/** The state one session's gate keeps between turns: a new turn does not reset how long it has been going nowhere. */
/** `executed` counts tool calls the session ran (monotonic: compaction rewrites the history, never this). */
export type ReviewGateSession = { stalls: number; lastSignature: string | undefined; toolCalls: number; emptyRounds: number; executed: number };

const gateSessions = new WeakMap<object, ReviewGateSession>();

/** The gate's counters for the session whose history is `history` (created on first use). */
export function reviewGateSession(history: object): ReviewGateSession {
  let session = gateSessions.get(history);
  if (session === undefined) {
    session = { stalls: 0, lastSignature: undefined, toolCalls: 0, emptyRounds: 0, executed: 0 };
    gateSessions.set(history, session);
  }
  return session;
}

const MAX_NUDGE_BLOCKER_CHARS = 300;
/** More refusals than this are shown as groups, not one line each. */
const GROUPED_ABOVE = 8;
const MAX_GROUP_LINES = 8;

/** One blocker as one bounded line: line breaks and control characters carried in from package text are flattened. */
function nudgeLine(blocker: string): string {
  // eslint-disable-next-line no-control-regex
  const flat = blocker.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();
  return flat.length > MAX_NUDGE_BLOCKER_CHARS ? `${flat.slice(0, MAX_NUDGE_BLOCKER_CHARS)}…` : flat;
}

/**
 * The refusals as lines: each one while there are few, else a summary by cause (`86 refusals in 3 groups`), so a nudge
 * names what is wrong once instead of repeating it per reviewer and finding. An id looks like `<reviewer>-w<wave>:<finding>`.
 */
export function summarizeBlockers(blockers: readonly string[]): string[] {
  if (blockers.length <= GROUPED_ABOVE) return blockers.map((b) => `- ${nudgeLine(b)}`);
  const groups = new Map<string, { count: number; reviewers: Set<string> }>();
  for (const blocker of blockers) {
    const id = /^([^\s:]+):([^\s:]+): ([\s\S]*)$/.exec(blocker.trim());
    const key = nudgeLine(id === null ? blocker : id[3]!).slice(0, 120);
    const group = groups.get(key) ?? { count: 0, reviewers: new Set<string>() };
    group.count += 1;
    if (id !== null) group.reviewers.add(nudgeLine(id[1]!.replace(/-w\d+$/, "")).slice(0, 60));
    groups.set(key, group);
  }
  const ordered = [...groups.entries()].sort((a, b) => b[1].count - a[1].count);
  const lines = [`- ${blockers.length} refusals in ${groups.size} group(s):`];
  for (const [key, group] of ordered.slice(0, MAX_GROUP_LINES)) {
    const who = group.reviewers.size === 0 ? "" : ` — ${group.reviewers.size} reviewer(s): ${[...group.reviewers].slice(0, 4).join(", ")}${group.reviewers.size > 4 ? ", …" : ""}`;
    lines.push(`  - ${group.count} × ${key}${who}`);
  }
  if (ordered.length > MAX_GROUP_LINES) lines.push(`  - … and ${ordered.length - MAX_GROUP_LINES} more group(s) (\`keryx review complete\` lists every refusal)`);
  return lines;
}

export function describeBlockers(open: OpenManagedReview, card = true): string {
  if (open.blockers.length === 0) return `- none listed; ${card ? "call the `review_complete` card" : "run `keryx review complete`"} to close the package`;
  return summarizeBlockers(open.blockers).join("\n");
}

export function decideReviewGate(input: ReviewGateInput): ReviewGateDecision {
  const { open } = input;
  if (open === null || !input.runSeen) return { action: "accept" };
  const card = input.cardAvailable !== false;
  if (input.childPoolSpent !== undefined) {
    return {
      action: "stop",
      report:
        `Review ${open.reviewId} is not complete, and this turn cannot start another subagent: ${nudgeLine(input.childPoolSpent)}\n` +
        "The pool refills when the operator sends the next message. " +
        `${card ? "The review_complete card" : "`keryx review complete`"} would still be refused on:\n${describeBlockers(open, card)}`,
    };
  }
  const release = releaseCommand(open);
  if (input.writeRefusal !== undefined) {
    return {
      action: "stop",
      report:
        `Review ${open.reviewId} cannot go on in this session: keryx refuses this session's writes to its package, and retrying does not change that.\n` +
        `${input.writeRefusal}\n` +
        "This is an ownership refusal, not a flag error. Start the review again from Desktop (a new launch opens its own package), " +
        `or stop the reminders without closing the package: \`${release}\`.`,
    };
  }
  if (input.unconfirmedCard !== undefined) {
    const { tool, unanswered } = input.unconfirmedCard;
    return {
      action: "stop",
      report:
        `Review ${open.reviewId} stays open: ${unanswered === undefined ? `the ${tool} card was not confirmed` : `nobody answered the ${tool} card within ${unanswered}`}. ` +
        `${card ? "The review_complete card" : "`keryx review complete`"} would still be refused on:\n${describeBlockers(open, card)}\n` +
        "Send a message to go on with it.",
    };
  }
  const refusalKey = reviewGateRefusalKey(open);
  // Stall on the same completion refusals — not the package tree hash, and not "a tool call ran".
  const stalls = input.lastSignature === refusalKey ? input.stalls + 1 : 0;
  if (input.continues >= MAX_REVIEW_GATE_CONTINUES || stalls >= MAX_REVIEW_GATE_STALLS) {
    const stalled = ` and the same completion refusals in the last ${stalls} continues`;
    const computed = nextStepCommand(open);
    return {
      action: "stop",
      report:
        `Review ${open.reviewId} is not complete after ${input.continues} continue(s)` +
        `${stalls >= MAX_REVIEW_GATE_STALLS ? stalled : ""}. ` +
        `${card ? "The review_complete card" : "`keryx review complete`"} would still be refused on:\n${describeBlockers(open, card)}` +
        `${computed === undefined ? "" : `\nThe missing step is ${computed.step}; run: ${computed.command}`}` +
        `\nTo stop the gate without closing the package: \`${release}\`.`,
    };
  }
  const escalated = stalls >= MAX_REVIEW_GATE_STALLS - 1 && stalls > 0;
  const closing = `Stop only after ${card ? "the `review_complete` card has" : "`keryx review complete` has"} closed the package, or report the one real blocker with its evidence. To unbind without completing: \`${release}\`.`;
  if (escalated) {
    return {
      action: "continue",
      stalls,
      signature: refusalKey,
      waitMs: reviewGateBackoffMs(stalls),
      escalated,
      message:
        `The managed review ${open.reviewId} has not changed over ${stalls} reminders and this is the last one. It still refuses on:\n${describeBlockers(open, card)}\n` +
        `${nextStep(open, card)}\n` +
        `Do that one step with a tool call now; a reply without a tool call ends the reminders and shows the operator the blocker. If the step cannot run, say which command failed and its output in one line and stop. ${closing}`,
    };
  }
  return {
    action: "continue",
    stalls,
    signature: refusalKey,
    waitMs: reviewGateBackoffMs(stalls),
    escalated,
    message:
      `The managed review ${open.reviewId} is not finished: it is finished when the package is closed (${card ? "the operator answers the `review_complete` card and its gates pass" : "`keryx review complete` accepts it"}), not when you stop writing. ` +
      `It still refuses on:\n${describeBlockers(open, card)}\n` +
      `${nextStep(open, card)}\n` +
      "Do the next missing step now. Step 1 (Build Review Context Pack) has no CLI command; it is a prose step, so mark it done and move on. " +
      "A command refused for its usage or flags is not a blocker: run `keryx review --help` for the accepted usage and retry with the right flags. " +
      "A refusal that says this session is not authorized to mutate the package is different: no retry changes it, so report it with its line and stop. " +
      "A routing refusal is the exception: when `keryx review tier` reports `dispatchable: false`, the operator's routing configuration refuses the reviewer model and no retry changes that, so report it as the one real blocker with the `routing:` lines it printed. " +
      "A plan item you marked blocked for such a reason is not blocked: mark it in_progress. " +
      "A tool loop guard or an empty child result is not a reason to ask the operator to resend the request or to continue: change the arguments, retry the failed pass on a smaller slice, and keep going. " +
      closing,
  };
}
