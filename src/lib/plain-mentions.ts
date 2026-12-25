// Simple commands that only print, search for or record text given on the line, or show a file: `echo '…'`,
// `rg '…' src`, `git commit -m '…'`, `cat x`. A floor that matches on text (command-risk.ts) leaves them out where the
// text cannot run and the file cannot be a secret, so naming a command is not taken for running it.
//
// Fail-closed. Nothing is left out when the line holds anything the shell rewrites or redirects outside single quotes
// (`$`, a backtick, a backslash, a glob, a brace, a comment, `<`, `>`, `(`, `&`): the text may then end up in a file or in a shell.
// Nor is a command whose output goes into a pipe that ends in anything but another command of this list (`echo '…' | sh`,
// `rg … | xargs`), one with an option not listed here (`rg --pre`), or any other program: `sh -c`, `eval`, `env`, `ssh`.

import { splitSegments, type Segment } from "./shell-syntax";

/** A simple command of the list, taken apart. */
export interface PlainCommand {
  readonly head: string;
  /** Words it only prints, looks for or records. */
  readonly text: readonly string[];
  /** Its other words: options and the files it reads. */
  readonly rest: readonly string[];
}

/** Output thrown away or joined to the other stream: it writes no file. */
const DISCARDED_OUTPUT = /(^|\s)(?:[12]?>\s?\/dev\/null|2>&1)(?=\s|$)/g;

/** Whether the words of `command` are what the shell hands on: no expansion, substitution, redirection or background job. */
function readsPlainly(command: string): boolean {
  let quote: string | undefined;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (quote === "'") {
      if (ch === "'") quote = undefined;
    } else if (quote === '"') {
      if (/[$`\\]/.test(ch)) return false;
      if (ch === '"') quote = undefined;
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "&" && command[i + 1] === "&") i += 1;
    else if (/[$`\\*?[\]{}<>()&#\r]/.test(ch)) return false;
  }
  return quote === undefined;
}

const SEARCH_FLAGS = /^(?:-[EFHILchilnoqsvwx]+|--(?:hidden|no-ignore|no-heading|line-number|ignore-case|fixed-strings|files-with-matches|count|word-regexp|(?:glob|type|include|exclude|exclude-dir|context|max-count|color)=.*)|-[ABCm]\d+)$/;
/** `-r` recurses in grep and takes a value in rg, which then only leaves more words to look at. */
const RECURSIVE = /^-[EFHILchilnoqsvwxr]+$/;
const SEARCH_VALUED: ReadonlySet<string> = new Set(["-A", "-B", "-C", "-m", "-g", "-t", "--glob", "--type"]);

/** The pattern and the other words of a grep or rg call; undefined with an option not known here. */
function searchWords(head: string, args: readonly string[]): PlainCommand | undefined {
  const patterns: string[] = [];
  const rest: string[] = [];
  let given = false;
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i]!;
    if (word === "--") {
      rest.push(...args.slice(i + 1));
      break;
    }
    if (word === "-e") {
      patterns.push(args[(i += 1)] ?? "");
      given = true;
    } else if (SEARCH_VALUED.has(word)) i += 1;
    else if (!word.startsWith("-") || word === "-") rest.push(word);
    else if (!SEARCH_FLAGS.test(word) && !(head !== "rg" && RECURSIVE.test(word))) return undefined;
  }
  if (!given && rest.length > 0) patterns.push(rest.shift()!);
  return { head, text: patterns, rest };
}

/** The message and the other words of `git commit`. */
function commitWords(args: readonly string[]): PlainCommand {
  const text: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i]!;
    if (/^-[aqsn]*m$/.test(word) || word === "--message") text.push(args[(i += 1)] ?? "");
    else if (word.startsWith("--message=")) text.push(word.slice("--message=".length));
    else rest.push(word);
  }
  return { head: "git commit", text, rest };
}

const SHOWS: ReadonlySet<string> = new Set(["cat", "head", "tail", "wc", "ls", "stat"]);

function plainCommandOf(segment: Segment): PlainCommand | undefined {
  const [head = "", ...args] = segment.words;
  // Written as itself: not quoted, a path or behind an assignment.
  if (!/^[a-z]+$/.test(head) || !new RegExp(`^${head}(?:\\s|$)`).test(segment.raw)) return undefined;
  if (head === "echo" || head === "printf") return { head, text: args, rest: [] };
  if (head === "rg" || head === "grep" || head === "egrep" || head === "fgrep") return searchWords(head, args);
  if (head === "git" && args[0] === "commit") return commitWords(args.slice(1));
  if (head === "git" && args[0] === "grep") return searchWords("grep", args.slice(1));
  if (SHOWS.has(head) || (head === "sort" && args.every((word) => /^-[nruhV]+$/.test(word)))) return { head, text: [], rest: args };
  return undefined;
}

/** `command` without its commands of this list that `harmless` agrees to leave out. See the file header. */
export function withoutPlainCommands(command: string, harmless: (plain: PlainCommand) => boolean): string {
  const judged = command.replace(DISCARDED_OUTPUT, "$1");
  if (!readsPlainly(judged)) return command;
  const segments = splitSegments(judged);
  const kept: string[] = [];
  let pipedOn = false;
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const segment = segments[i]!;
    const plain: PlainCommand | undefined = pipedOn ? undefined : plainCommandOf(segment);
    const leaveOut: boolean = plain !== undefined && harmless(plain);
    if (!leaveOut) kept.unshift(segment.raw);
    // What goes into a pipe that is kept is kept with it.
    pipedOn = !leaveOut && segment.precededBy === "|";
  }
  return kept.length === segments.length ? command : kept.join(" ; ");
}
