// The one reading of a shell command line, used to name a step and to tell which
// files a command reads. It is local because the shared readers of
// lib/shell-syntax answer other questions: `splitSegments` cuts inside `$(…)`
// and at no single `&`, `structuralCommands` does not say which stages belong to
// one pipeline or where each stage writes, and `stripHeredocBodies` may drop
// commands, which is safe for a grant and not for a count.
//
// A `$(…)` or a backtick pair is one piece of its word, kept as written, so that
// reading it again sees its quotes. It is not a full shell parser: a redirect on
// a group or a loop is not applied to the commands inside.

import path from "node:path";

export interface Stage {
  /** Words with quotes removed. Output redirections and heredoc openings are left out; `<` and its file stay as words. */
  readonly words: readonly string[];
  /** Standard output is redirected into a file other than `/dev/null`. */
  readonly writes: boolean;
  /** The command lines inside the stage's `$(…)`, backticks and `<(…)`. */
  readonly substitutions: readonly string[];
}

export interface Pipeline {
  /** In order. */
  readonly stages: readonly Stage[];
  /** The `( … )` subshells around it, outermost first: a `cd` inside one holds only there. */
  readonly subshells: readonly number[];
}

export const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;
/** Shell words that precede the real command. */
const PREFIXES = new Set(["!", "{", "do", "elif", "else", "if", "then", "until", "while"]);
/** How deep substitutions and groups are followed; deeper text is read as plain characters. */
const MAX_NESTING = 32;
const HEREDOC_OPENING = /<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([^\s;&|<>()'"`]+))/y;

interface Heredoc {
  readonly delimiter: string;
  /** `<<-`: tabs in front of the closing line are allowed. */
  readonly tabs: boolean;
}

interface Scanned {
  /** Index of the `)` that closed the scan, or the length of the text. */
  readonly end: number;
  readonly pipelines: Pipeline[];
  /** Heredocs opened on the last line, whose bodies are still to come. */
  readonly heredocs: Heredoc[];
}

interface Frame {
  /** Inside a group or substitution: the first `)` nothing opened ends it. */
  readonly closes: boolean;
  readonly nesting: number;
  readonly subshells: readonly number[];
  readonly ids: { next: number };
}

/** Index of the backtick closing a substitution whose body starts at `from`, or `text.length`. */
function closingBacktick(text: string, from: number): number {
  for (let i = from; i < text.length; i += 1) {
    if (text[i] === "\\") i += 1;
    else if (text[i] === "`") return i;
  }
  return text.length;
}

/** For `((` at `open`: the index of the closing `))`'s second character, or -1 when these are two plain groups. */
function arithmeticEnd(text: string, open: number): number {
  let depth = 0;
  for (let i = open + 1; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")") {
      depth -= 1;
      if (depth === 0) return text[i + 1] === ")" ? i + 1 : -1;
    }
  }
  return -1;
}

/**
 * Skips the heredoc bodies that start after the line end at `at`. Returns the
 * last index consumed. A body without its closing line is kept as text.
 */
function afterHeredocs(text: string, at: number, heredocs: readonly Heredoc[], closes: boolean): number {
  let consumed = at;
  for (const { delimiter, tabs } of heredocs) {
    let start = consumed + 1;
    while (start < text.length) {
      const newline = text.indexOf("\n", start);
      const stop = newline === -1 ? text.length : newline;
      const line = text.slice(start, stop);
      const body = tabs ? line.replace(/^\t+/, "") : line;
      // Inside `$(…)` the shell also takes `EOF)` as the closing line.
      if (closes && body.startsWith(`${delimiter})`)) return start + line.indexOf(`${delimiter})`) + delimiter.length - 1;
      if (body.trim() === delimiter) {
        consumed = stop;
        break;
      }
      start = stop + 1;
    }
  }
  return consumed;
}

/** Whether a word after `words` would be the program of the command. */
const inCommandPosition = (words: readonly string[]): boolean => words.every((word) => PREFIXES.has(word) || ASSIGNMENT.test(word));

function scan(text: string, from: number, frame: Frame): Scanned {
  const out: Pipeline[] = [];
  const heredocs: Heredoc[] = [];
  let stages: Stage[] = [];
  let words: string[] = [];
  let substitutions: string[] = [];
  let writes = false;
  let word = "";
  let quote: "" | "'" | '"' | "$'" = "";
  /** Set after `>`: the next word is its target, and says whether it is standard output. */
  let redirect: { readonly output: boolean } | undefined;
  /** After `|`: a line end does not end the pipeline yet. */
  let piped = false;
  /** Inside `[[ … ]]`, where nothing splits. */
  let inTest = false;
  /** Open `${`: an operator inside is part of the expansion. */
  let braces = 0;
  /** One entry per open `case`: reading its label, or the commands of a branch. */
  const cases: Array<"pattern" | "body"> = [];
  const deeper = frame.nesting < MAX_NESTING;

  const endStage = () => {
    endWord();
    if (words.length > 0 || writes) stages.push({ words, writes, substitutions });
    words = [];
    substitutions = [];
    writes = false;
    redirect = undefined;
  };
  const endPipeline = () => {
    endStage();
    if (stages.length > 0) out.push({ stages, subshells: frame.subshells });
    stages = [];
    piped = false;
  };
  function endWord(): void {
    if (word === "") return;
    const ended = word;
    word = "";
    if (redirect !== undefined) {
      if (redirect.output && ended !== "/dev/null") writes = true;
      redirect = undefined;
      return;
    }
    words.push(ended);
    if (ended === "[[" && inCommandPosition(words.slice(0, -1))) inTest = true;
    else if (ended === "esac" && inCommandPosition(words.slice(0, -1))) cases.pop();
    else if (ended === "in" && words.at(-3) === "case" && inCommandPosition(words.slice(0, -3))) {
      endPipeline();
      cases.push("pattern");
    }
  }
  /** Reads a nested command line from `open`; returns the index of its `)`. */
  const nested = (open: number, subshells: readonly number[] = frame.subshells): Scanned => {
    const inner = scan(text, open, { closes: true, nesting: frame.nesting + 1, subshells, ids: frame.ids });
    heredocs.push(...inner.heredocs);
    return inner;
  };

  let i = from;
  for (; i < text.length; i += 1) {
    const char = text[i] as string;
    const next = text[i + 1];
    if (quote === "'") {
      if (char === "'") quote = "";
      else word += char;
    } else if (char === "\\") {
      // Inside double quotes a backslash escapes only these; elsewhere it stays.
      if (quote === '"' && !'"\\$`\n'.includes(next ?? "")) word += char;
      else {
        word += next === "\n" ? "" : (next ?? "");
        i += 1;
      }
    } else if (quote === "$'") {
      if (char === "'") quote = "";
      else word += char;
    } else if (char === "$" && next === "(" && deeper) {
      const arithmetic = text[i + 2] === "(" ? arithmeticEnd(text, i + 1) : -1;
      const end = arithmetic !== -1 ? arithmetic : nested(i + 2).end;
      if (arithmetic === -1) substitutions.push(text.slice(i + 2, end));
      word += text.slice(i, end + 1);
      i = end;
    } else if (char === "`") {
      const end = closingBacktick(text, i + 1);
      substitutions.push(text.slice(i + 1, end));
      word += text.slice(i, end + 1);
      i = end;
    } else if (quote === '"') {
      if (char === '"') quote = "";
      else word += char;
    } else if (char === "$" && next === "'") {
      quote = "$'";
      i += 1;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === "$" && next === "{") {
      braces += 1;
      word += "${";
      i += 1;
    } else if (braces > 0) {
      if (char === "}") braces -= 1;
      word += char;
    } else if (char === "#" && word === "") {
      while (i + 1 < text.length && text[i + 1] !== "\n") i += 1;
    } else if (inTest) {
      if (word === "" && text.startsWith("]]", i)) {
        words.push("]]");
        inTest = false;
        i += 1;
      } else if (char === " " || char === "\t" || char === "\n") endWord();
      else word += char;
    } else if (cases.at(-1) === "pattern") {
      if (char === ")" && !(word === "esac" && words.length === 0)) {
        // The label carries no command.
        word = "";
        words = [];
        substitutions = [];
        cases[cases.length - 1] = "body";
      } else if (" \t\n(|;&)".includes(char)) {
        endWord();
        // That word was `esac`: what ended it separates commands again.
        if (cases.at(-1) !== "pattern") i -= 1;
      } else word += char;
    } else if (char === "(") {
      if (!deeper) {
        word += char;
      } else if (word !== "") {
        // Part of the word: `arr=(…)`, `f()`, `<(…)`.
        const end = nested(i + 1).end;
        if (word.endsWith("<") || word.endsWith(">")) substitutions.push(text.slice(i + 1, end));
        word += text.slice(i, end + 1);
        i = end;
      } else {
        const arithmetic = next === "(" ? arithmeticEnd(text, i) : -1;
        if (arithmetic !== -1) {
          i = arithmetic;
          continue;
        }
        endPipeline();
        const inner = nested(i + 1, [...frame.subshells, (frame.ids.next += 1)]);
        out.push(...inner.pipelines);
        i = inner.end;
        // `( … ) | x`: the group is the first stage, so that `x` is a later one.
        if (/^[ \t]*\|(?!\|)/.test(text.slice(i + 1, i + 40))) words = [")"];
      }
    } else if (char === ")") {
      endPipeline();
      if (frame.closes) return { end: i, pipelines: out, heredocs };
    } else if (char === "\n") {
      endWord();
      if (heredocs.length > 0) {
        i = afterHeredocs(text, i, heredocs, frame.closes);
        heredocs.length = 0;
      }
      if (!(piped && words.length === 0)) endPipeline();
    } else if (char === ";") {
      endPipeline();
      if (cases.at(-1) === "body" && (next === ";" || next === "&")) {
        i += text.startsWith(";;&", i) ? 2 : 1;
        cases[cases.length - 1] = "pattern";
      }
    } else if (char === "<" && next !== "(") {
      HEREDOC_OPENING.lastIndex = i;
      const heredoc = text.startsWith("<<<", i) || text[i - 1] === "<" ? null : HEREDOC_OPENING.exec(text);
      if (heredoc !== null) {
        endWord();
        heredocs.push({ delimiter: (heredoc[2] ?? heredoc[3] ?? heredoc[4]) as string, tabs: heredoc[1] === "-" });
        i += heredoc[0].length - 1;
      } else if (text.startsWith("<<<", i)) {
        endWord();
        words.push("<<<");
        i += 2;
      } else if (next === "&") {
        word += "<&";
        i += 1;
      } else word += char;
    } else if (char === ">" && next !== "(") {
      // `2>`, `&>`: what stands in front of the operator names the stream.
      const stream = /^(?:\d+|&)$/.test(word) ? word : "";
      if (stream !== "") word = "";
      else endWord();
      if (text[i + 1] === ">" || text[i + 1] === "|") i += 1;
      const output = stream === "" || stream === "1" || stream === "&";
      if (text[i + 1] !== "&") redirect = { output };
      else {
        i += 1;
        const copy = /^[ \t]*(?:\d+|-)(?![^\s;&|()<>])/.exec(text.slice(i + 1, i + 24))?.[0];
        // `>&2` and `>&$FD` copy a descriptor; `>& file` writes the file.
        if (copy !== undefined) i += copy.length;
        else redirect = { output: output && !/^[ \t]*"?\$/.test(text.slice(i + 1, i + 24)) };
      }
    } else if (char === "&") {
      if (next === ">") {
        endWord();
        word = "&";
      } else {
        endPipeline();
        if (next === "&") i += 1;
      }
    } else if (char === "|") {
      if (next === "|") {
        endPipeline();
        i += 1;
      } else {
        endStage();
        piped = true;
        if (next === "&") i += 1;
      }
    } else if (char === " " || char === "\t") {
      endWord();
    } else {
      word += char;
    }
  }
  endPipeline();
  return { end: text.length, pipelines: out, heredocs };
}

/**
 * Pipelines split at `;`, `&&`, `||`, `&`, line ends, the parentheses of a
 * group and a `case` label, all outside quotes, substitutions and `[[ … ]]`.
 * Heredoc bodies and arithmetic carry no command and are left out.
 */
export function parseCommandLine(command: string): Pipeline[] {
  return scan(command, 0, { closes: false, nesting: 0, subshells: [], ids: { next: 0 } }).pipelines;
}

interface Wrapper {
  /** Short options that take a value. */
  readonly short: string;
  /** Long options that take a value in the next word. */
  readonly long?: readonly string[];
  /** Words of its own between the options and the command. */
  readonly operands?: number;
}

/** Programs that start the command given to them. */
const WRAPPERS: Readonly<Record<string, Wrapper>> = {
  command: { short: "" },
  env: { short: "uCS", long: ["--unset", "--chdir", "--split-string"] },
  exec: { short: "a" },
  nohup: { short: "" },
  time: { short: "of", long: ["--output", "--format"] },
  timeout: { short: "ks", long: ["--kill-after", "--signal"], operands: 1 },
  xargs: {
    short: "adEIJLnPRsS",
    long: ["--arg-file", "--delimiter", "--max-args", "--max-chars", "--max-lines", "--max-procs"],
  },
};

/** Index of the command a wrapper at `at - 1` starts. */
function afterOptions(words: readonly string[], at: number, wrapper: Wrapper): number {
  let next = at;
  while (next < words.length && (words[next] as string).startsWith("-")) {
    const option = words[next] as string;
    next += 1;
    if (option === "--") break;
    if (option.startsWith("--")) {
      if (wrapper.long?.includes(option)) next += 1;
      continue;
    }
    // `-k 5` takes the next word, `-k5` does not.
    const valued = [...option.slice(1)].findIndex((letter) => wrapper.short.includes(letter));
    if (valued !== -1 && valued === option.length - 2) next += 1;
  }
  return next + (wrapper.operands ?? 0);
}

export interface Invocation {
  /** Base name of the program, `keryx` for the CLI run from source; empty when the words hold none. */
  readonly program: string;
  readonly args: readonly string[];
  /** The command was run under `keryx ctx run --`. */
  readonly captured: boolean;
}

const baseName = (word: string): string => word.slice(word.lastIndexOf("/") + 1);

/** The group and subcommand of a keryx command's arguments. */
export function keryxCommandOf(args: readonly string[]): { readonly group?: string | undefined; readonly sub?: string | undefined } {
  const [group, sub] = args.filter((arg) => !arg.startsWith("-"));
  return { group, sub };
}

/** The command that actually runs: assignments, wrappers, `keryx ctx run --` and the source-run CLI taken off. */
export function invocationOf(words: readonly string[]): Invocation {
  let at = 0;
  while (at < words.length) {
    const word = words[at] as string;
    if (ASSIGNMENT.test(word) || PREFIXES.has(word)) {
      at += 1;
      continue;
    }
    const name = baseName(word);
    if (!Object.hasOwn(WRAPPERS, name)) break;
    const start = afterOptions(words, at + 1, WRAPPERS[name] as Wrapper);
    // `command -v x` only asks where `x` is.
    if (name === "command" && words.slice(at + 1, start).some((option) => /^-p?[vV]/.test(option))) {
      return { program: name, args: words.slice(at + 1), captured: false };
    }
    // With no command of its own, `xargs` prints its input.
    if (name === "xargs" && start >= words.length) return { program: name, args: [], captured: false };
    at = start;
  }
  const head = words[at];
  if (head === undefined) return { program: "", args: [], captured: false };
  let program = baseName(head);
  let args = words.slice(at + 1);
  // This repository runs its own CLI from source as often as the installed one.
  if (program === "bun" || program === "bunx") {
    const entry = args[0] === "run" ? 1 : 0;
    const target = args[entry] ?? "";
    if (target === "keryx" || /(^|\/)src\/cli\.ts$/.test(target)) {
      program = "keryx";
      args = args.slice(entry + 1);
    }
  }
  if (program === "keryx") {
    const { group, sub } = keryxCommandOf(args);
    const separator = args.indexOf("--");
    if (group === "ctx" && sub === "run" && separator !== -1 && separator + 1 < args.length) {
      return { ...invocationOf(args.slice(separator + 1)), captured: true };
    }
  }
  return { program, args, captured: false };
}

/** `sed` that rewrites its file instead of printing it. */
export function editsInPlace(args: readonly string[]): boolean {
  return args.some((arg) => /^-[a-zA-Z]*i/.test(arg) || arg.startsWith("--in-place"));
}

const READERS = new Set(["cat", "head", "tail", "less", "sed"]);
const SHELLS = new Set(["bash", "sh", "zsh"]);
/** How many levels of substitution and `-c` are searched for reads. */
const MAX_READ_DEPTH = 8;

/** The command line given to `bash -c` or `sh -lc`, if there is one. */
function shellScript(args: readonly string[]): string | undefined {
  const flag = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg));
  return flag === -1 ? undefined : args.slice(flag + 1).find((arg) => !arg.startsWith("-"));
}

/** The folder in force inside `subshells`: its own `cd`, else the nearest one outside. */
function folderIn(folders: ReadonlyMap<string, string | undefined>, subshells: readonly number[]): string | undefined {
  for (let depth = subshells.length; depth >= 0; depth -= 1) {
    const key = subshells.slice(0, depth).join(".");
    if (folders.has(key)) return folders.get(key);
  }
  return undefined;
}

const inFolder = (folder: string | undefined, file: string): string =>
  folder === undefined || /^[/~$]/.test(file) ? file : path.posix.join(folder, file);

/**
 * The arguments of every command that prints files, with relative ones resolved
 * against an earlier `cd` of the same line. Editing, searching and writing into
 * a file are not reading. Substitutions and `bash -c` are searched too.
 */
export function readArguments(command: string, folder?: string, depth = 0): string[] {
  const folders = new Map<string, string | undefined>([["", folder]]);
  const found: string[] = [];
  for (const { stages, subshells } of parseCommandLine(command)) {
    const here = folderIn(folders, subshells);
    for (const [at, stage] of stages.entries()) {
      if (depth < MAX_READ_DEPTH) {
        for (const inner of stage.substitutions) found.push(...readArguments(inner, here, depth + 1));
      }
      // What goes into a file is not shown to the model.
      if (stages.slice(at).some((later) => later.writes)) continue;
      const { program, args } = invocationOf(stage.words);
      if (SHELLS.has(program)) {
        const script = shellScript(args);
        if (script !== undefined && depth < MAX_READ_DEPTH) found.push(...readArguments(script, here, depth + 1));
        continue;
      }
      const { group, sub } = keryxCommandOf(args);
      const reads = READERS.has(program)
        ? !(program === "sed" && editsInPlace(args))
        : program === "keryx" && group === "ctx" && sub === "read";
      if (reads) found.push(...args.map((arg) => inFolder(here, arg)));
    }
    // A `cd` in a pipe stage changes only that stage's own process.
    const [only, more] = stages;
    if (only === undefined || more !== undefined) continue;
    const { program, args } = invocationOf(only.words);
    if (program !== "cd") continue;
    const target = args.find((arg) => !arg.startsWith("-"));
    folders.set(subshells.join("."), target === undefined ? undefined : inFolder(here, target));
  }
  return found;
}
