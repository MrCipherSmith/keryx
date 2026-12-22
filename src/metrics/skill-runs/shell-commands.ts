// The one reading of a shell command line, used to name a step and to tell which
// files a command reads. Heredoc bodies are dropped by the shared
// `stripHeredocBodies`; the splitting is local because the shared `splitSegments`
// cuts inside `$(…)` and at no single `&`, and neither it nor
// `structuralCommands` says which stages belong to one pipeline and where each
// stage writes.

import { stripHeredocBodies } from "../../lib/shell-syntax";

export interface Stage {
  /** Words with quotes removed; redirection operators and their targets are left out. */
  readonly words: readonly string[];
  /** Output is redirected into a file other than `/dev/null`. */
  readonly writes: boolean;
}

/** One pipeline: its stages in order. */
export type Pipeline = readonly Stage[];

/**
 * Pipelines split at `;`, `&&`, `||`, `&`, line ends, a `(` that opens a group
 * and a `)` nothing opened, all outside quotes and `$(…)`.
 */
export function parseCommandLine(command: string): Pipeline[] {
  const text = stripHeredocBodies(command);
  const out: Stage[][] = [];
  let stages: Stage[] = [];
  let words: string[] = [];
  let writes = false;
  let word = "";
  let quote = "";
  let depth = 0;
  /** Set after `>`: the next word is its target, and says whether it is standard output. */
  let redirect: { readonly output: boolean } | undefined;

  const endWord = () => {
    if (word === "") return;
    if (redirect === undefined) words.push(word);
    else if (redirect.output && word !== "/dev/null") writes = true;
    redirect = undefined;
    word = "";
  };
  const endStage = () => {
    endWord();
    if (words.length > 0 || writes) stages.push({ words, writes });
    words = [];
    writes = false;
    redirect = undefined;
  };
  const endPipeline = () => {
    endStage();
    if (stages.length > 0) out.push(stages);
    stages = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] as string;
    if (char === "\\" && quote !== "'") {
      word += text[i + 1] === "\n" ? "" : (text[i + 1] ?? "");
      i += 1;
    } else if (quote !== "") {
      if (char === quote) quote = "";
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === "(" && (word !== "" || depth > 0)) {
      depth += 1;
      word += char;
    } else if (depth > 0) {
      if (char === ")") depth -= 1;
      word += char;
    } else if (char === "#" && word === "") {
      while (i + 1 < text.length && text[i + 1] !== "\n") i += 1;
    } else if (char === "\n" || char === ";" || char === "(" || char === ")") {
      endPipeline();
    } else if (char === ">" && text[i + 1] !== "(") {
      // `2>`, `&>`: what stands in front of the operator names the stream.
      const stream = /^(?:\d+|&)$/.test(word) ? word : "";
      if (stream !== "") word = "";
      else endWord();
      if (text[i + 1] === ">" || text[i + 1] === "|") i += 1;
      const duplicate = /^&[\d-]+/.exec(text.slice(i + 1))?.[0];
      if (duplicate !== undefined) i += duplicate.length;
      else redirect = { output: stream === "" || stream === "1" || stream === "&" };
    } else if (char === "&" && text[i + 1] !== ">") {
      endPipeline();
    } else if (char === "|") {
      if (text[i + 1] === "|") {
        endPipeline();
        i += 1;
      } else {
        endStage();
        if (text[i + 1] === "&") i += 1;
      }
    } else if (char === " " || char === "\t") {
      endWord();
    } else {
      word += char;
    }
  }
  endPipeline();
  return out;
}

export const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;
/** Words that precede the real command. */
const PREFIXES = new Set(["!", "{", "command", "do", "elif", "else", "env", "exec", "if", "nohup", "then", "time", "until", "while"]);

export interface Invocation {
  /** Base name of the program, `keryx` for the CLI run from source; empty when the words hold none. */
  readonly program: string;
  readonly args: readonly string[];
  /** The command was run under `keryx ctx run --`. */
  readonly captured: boolean;
}

/** The command that actually runs: assignments, `timeout`, `keryx ctx run --` and the source-run CLI taken off. */
export function invocationOf(words: readonly string[]): Invocation {
  let at = 0;
  while (at < words.length) {
    const word = words[at] as string;
    if (ASSIGNMENT.test(word) || PREFIXES.has(word)) at += 1;
    else if (word === "timeout") at += 2;
    else break;
  }
  const head = words[at];
  if (head === undefined) return { program: "", args: [], captured: false };
  let program = head.slice(head.lastIndexOf("/") + 1);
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
    const [group, sub] = args.filter((arg) => !arg.startsWith("-"));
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

/** The arguments of every command that prints files. Editing, searching and writing are not reading. */
export function readArguments(command: string): string[] {
  return parseCommandLine(command).flatMap((pipeline) =>
    pipeline.flatMap((stage) => {
      const { program, args } = invocationOf(stage.words);
      if (READERS.has(program)) return program === "sed" && editsInPlace(args) ? [] : [...args];
      if (program !== "keryx") return [];
      const [group, sub] = args.filter((arg) => !arg.startsWith("-"));
      return group === "ctx" && sub === "read" ? [...args] : [];
    }),
  );
}
