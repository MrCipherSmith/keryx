// What the shell fills in on a command line, for the owner's risk rule (owner-risk.ts).
//
// Agents write heredocs, `$(git diff --name-only)`, loops and variables into ordinary work. Read as "keryx cannot read
// this", each would be a needless card. So the line is rewritten before it is judged:
//
//   - a heredoc's body is taken out and kept beside the line. It is text for whoever reads it: only a shell or an
//     interpreter that runs it has it judged. What the shell itself runs in an unquoted body (`$(…)`) is judged.
//   - `$(…)` around commands that only print something becomes the word READ_OUTPUT. The commands are judged apart.
//   - a variable the line sets itself, by an assignment, a `for` or a `read`, becomes its value, or READ_OUTPUT.
//
// Anything else stays as it is, and owner-risk.ts asks about it. Pure.

import { readSimpleCommands } from "../lib/command-risk";
import { isSecretVariable } from "../lib/credential-access";
import { closingBacktick, closingParen, redirectionsOf, splitWords } from "../lib/shell-syntax";
import { inlineCodeOf, inlineCodeRisk } from "../lib/inline-code-risk";

/** Stands for the output of commands that only print something. */
export const READ_OUTPUT = "KERYX_READ_OUTPUT";

export interface Heredoc {
  readonly body: string;
  /** The delimiter was quoted, so the shell leaves the body as it is. */
  readonly quoted: boolean;
}

export interface ReadLine {
  /** The line to judge, once for each value its variables can have. */
  readonly variants: readonly string[];
  /** Command lines the shell runs inside it that are no longer in `variants`. */
  readonly inner: readonly string[];
}

const base = (word: string | undefined): string => ((word ?? "").split("/").pop() ?? "").toLowerCase();

// ---- heredocs --------------------------------------------------------------------------------------------------------

const HEREDOC = /(?<!<)<<(-?)(?!<)\s*(?:'([^'\n]+)'|"([^"\n]+)"|\\([\w.-]+)|([\w.-]+))/g;

/**
 * `command` with each heredoc's body moved to `bodies`, under the new delimiter the line names. An opening whose end never
 * comes is left alone: it may be text in a quoted word, and the lines after it commands.
 */
function takeHeredocs(command: string, bodies: Map<string, Heredoc>): string {
  if (!command.includes("<<")) return command;
  const lines = command.split("\n");
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    let next = i + 1;
    kept.push(
      lines[i]!.replace(HEREDOC, (whole: string, _dash: string, single?: string, double?: string, escaped?: string, plain?: string) => {
        const delimiter = single ?? double ?? escaped ?? plain ?? "";
        if (bodies.has(delimiter)) return whole;
        const end = lines.findIndex((line, at) => at >= next && line.trim() === delimiter);
        if (end < 0) return whole;
        const name = `KERYX_TEXT_${bodies.size}`;
        bodies.set(name, { body: lines.slice(next, end).join("\n"), quoted: plain === undefined });
        next = end + 1;
        return `<<'${name}'`;
      }),
    );
    i = next - 1;
  }
  return kept.join("\n");
}

/** `command` without its heredoc bodies. */
export const withoutHeredocs = (command: string): string => takeHeredocs(command, new Map());

/** The heredoc bodies simple command `raw` reads. */
export function heredocsOf(raw: string, bodies: ReadonlyMap<string, Heredoc>): Heredoc[] {
  return redirectionsOf(raw).flatMap(({ operator, target }) => {
    const found = operator.startsWith("<<") ? bodies.get(target) : undefined;
    return found === undefined ? [] : [found];
  });
}

// ---- walking outside single quotes -----------------------------------------------------------------------------------

/**
 * `text` with `change` applied at every place the shell expands something: outside single quotes, a backslash skipped.
 * `change` returns the replacement and where the walk goes on, or undefined.
 */
function rewriteLive(text: string, change: (at: number, inDouble: boolean) => { put: string; next: number } | undefined): string {
  let out = "";
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote === "'") {
      if (ch === "'") quote = undefined;
      out += ch;
      continue;
    }
    if (ch === "\\" && text[i + 1] !== undefined) {
      out += ch + text[++i]!;
      continue;
    }
    if (ch === '"') quote = quote === '"' ? undefined : '"';
    else if (ch === "'" && quote === undefined) quote = "'";
    const changed = change(i, quote === '"');
    if (changed === undefined) out += ch;
    else {
      out += changed.put;
      i = changed.next - 1;
    }
  }
  return out;
}

/** The commands the shell runs in the body of an unquoted heredoc, where quotes mean nothing. */
export function liveInBody(body: string): string[] {
  const found: string[] = [];
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === "\\") i += 1;
    else if (body[i] === "`" || (body[i] === "$" && body[i + 1] === "(")) {
      const open = body[i] === "`" ? i + 1 : i + 2;
      const close = body[i] === "`" ? closingBacktick(body, open) : closingParen(body, open);
      found.push(body.slice(open, close));
      i = close;
    }
  }
  return found;
}

// ---- output of plain reads -------------------------------------------------------------------------------------------

const PRINTS: ReadonlySet<string> = new Set([
  "cat", "head", "tail", "ls", "rg", "grep", "egrep", "fgrep", "fd", "find", "sort", "uniq", "wc", "cut", "tr", "date", "dirname", "basename", "pwd", "mktemp", "which", "command", "type", "jq", "yq", "sed", "awk", "gawk",
  "echo", "printf", "seq", "uname", "hostname", "whoami", "id", "nproc", "lsof", "pgrep", "realpath", "readlink", "stat", "diff", "comm", "column", "paste", "tac", "rev", "nl", "xargs", "true", "sleep", "cd", "test", "[",
]);
const GIT_PRINTS: ReadonlySet<string> = new Set(["diff", "ls-files", "ls-tree", "grep", "log", "show", "status", "rev-parse", "rev-list", "merge-base", "describe", "symbolic-ref", "shortlog", "blame", "cherry", "diff-tree", "name-rev", "for-each-ref"]);

/** Whether `command`, its own substitutions already rewritten, does nothing but print what it read. */
function onlyPrints(command: string): boolean {
  if (/\$\(|`/.test(command)) return false;
  const reads = readSimpleCommands(command);
  return reads.length > 0 && reads.every(({ raw, words, expanded, inner }) => {
    if (inner !== undefined || words.length === 0) return false;
    if (expanded.some((live, i) => live && words[i]!.includes("$"))) return false;
    if (redirectionsOf(raw).some(({ operator, target }) => operator.includes(">") && !/^(\/dev\/null|&?\d)$/.test(target))) return false;
    const name = base(words[0]);
    const operands = words.slice(1).filter((word) => !word.startsWith("-"));
    if (name === "git") return GIT_PRINTS.has(operands[0] ?? "") || (operands[0] === "branch" && words.some((word) => word === "--show-current" || word === "--list")) || (operands[0] === "remote" && operands[1] === "get-url");
    if (name === "gh") return ["view", "list", "diff", "checks", "status"].includes(operands[1] ?? "");
    if (name === "find" || name === "fd") return !words.some((word) => /^-(delete|exec|execdir|ok|okdir|fprint.*|fls|x|X)$/.test(word) || word.startsWith("--exec"));
    if (name === "sed") return !words.some((word) => /^(-[A-Za-z]*i|--in-place)/.test(word));
    const code = inlineCodeOf(words);
    if (code !== undefined) return inlineCodeRisk(name, code) === undefined;
    return PRINTS.has(name);
  });
}

/** `text` with every substitution that only prints something replaced, `>|` as `>`, arithmetic as a number, and comments out. */
function foldSubstitutions(text: string, inner: string[], nesting = 0): string {
  if (nesting > 8) return text;
  return rewriteLive(text, (at, inDouble) => {
    const ch = text[at];
    if (!inDouble && ch === "#" && (at === 0 || /[\s;&|(]/.test(text[at - 1]!))) {
      const end = text.indexOf("\n", at);
      return { put: "", next: end < 0 ? text.length : end };
    }
    if (!inDouble && ch === ">" && text[at + 1] === "|") return { put: ">", next: at + 2 };
    if (ch !== "`" && !(ch === "$" && text[at + 1] === "(")) return undefined;
    const open = ch === "`" ? at + 1 : at + 2;
    const close = ch === "`" ? closingBacktick(text, open) : closingParen(text, open);
    const body = text.slice(open, close);
    if (ch === "$" && /^\([^$`()]*\)$/.test(body)) return { put: "1", next: close + 1 };
    const deeper: string[] = [];
    const folded = foldSubstitutions(body, deeper, nesting + 1);
    // Places an agent writes to by way of a substitution: a fresh temporary file, and the folder it is in.
    const place = /^\s*mktemp\b[^;&|<>]*$/.test(folded) ? "/tmp/KERYX_TEMP" : /^\s*(pwd(\s+-[LP])?|git\s+rev-parse\s+--show-toplevel)\s*$/.test(folded) ? "." : undefined;
    if (place !== undefined) return { put: place, next: close + 1 };
    if (!onlyPrints(folded)) return { put: text.slice(at, close + 1), next: close + 1 };
    inner.push(folded, ...deeper);
    return { put: READ_OUTPUT, next: close + 1 };
  });
}

// ---- variables the line sets itself ----------------------------------------------------------------------------------

const VARIANTS_MAX = 16;
/** Characters that would change how the line is cut if a value were put into it. */
const CUTS = /[;&|<>()'"`$\\\n]/;
const COMMAND_START = String.raw`(?:^|[;&|(\n]|\b(?:do|then|else)\s)\s*`;

/** The value of each variable the line sets, all of them when it sets one more than once; undefined: keryx cannot tell. */
function variablesOf(text: string): Map<string, readonly string[] | undefined> {
  const found = new Map<string, readonly string[] | undefined>();
  const set = (name: string, values: readonly string[] | undefined): void => {
    const known = found.has(name) ? found.get(name) : [];
    found.set(name, known === undefined || values === undefined || values.some((value) => CUTS.test(value)) ? undefined : [...new Set([...known, ...values])]);
  };
  const assignment = new RegExp(String.raw`${COMMAND_START}(?:(?:export|local|readonly|declare)\s+)?([A-Za-z_]\w*)(\+?)=('[^']*'|"[^"]*"|[^\s;&|<>()]*)(\s*(?:[;&|)\n]|$))?`, "g");
  for (const [, name, plus, value, ends] of text.matchAll(assignment)) {
    // `NAME=x command`: the command's own environment, not a variable of the line.
    if (ends === undefined && !/^['"]?[^'"]*\$/.test(value!)) continue;
    set(name!, plus === "+" ? undefined : [/^(['"]).*\1$/s.test(value!) ? value!.slice(1, -1) : value!]);
  }
  for (const [, name, list] of text.matchAll(/\bfor\s+([A-Za-z_]\w*)\s+in\s+([^;\n]*)/g)) set(name!, splitWords(list!));
  for (const [whole, names] of text.matchAll(/\bread\s+((?:-\w+\s+(?:''\s+)?)*[A-Za-z_][\w \t]*)/g)) {
    const before = text.slice(0, text.indexOf(whole));
    const piped = /([^;&\n]*)\|\s*while\b[^;\n]*$/.exec(before)?.[1];
    const fed = /\bdone\s*<\s*(?:<\(([^()]*)\)|([\w./-]+))/.exec(text);
    const source = piped ?? fed?.[1];
    const plain = source === undefined ? fed?.[2] !== undefined : onlyPrints(source);
    for (const name of names!.split(/\s+/)) if (/^[A-Za-z_]\w*$/.test(name)) set(name, plain ? [READ_OUTPUT] : undefined);
  }
  return found;
}

function withVariable(text: string, name: string, value: string): string {
  const use = new RegExp(String.raw`^\$(?:${name}(?!\w)|\{${name}\})`);
  return rewriteLive(text, (at) => {
    const matched = text[at] === "$" ? use.exec(text.slice(at, at + name.length + 4)) : null;
    return matched === null ? undefined : { put: value, next: at + matched[0].length };
  });
}

/** `command` as owner-risk.ts judges it; heredoc bodies go to `bodies`. */
export function readLine(command: string, bodies: Map<string, Heredoc>): ReadLine {
  const inner: string[] = [];
  const seen = new Set(bodies.keys());
  const text = takeHeredocs(command, bodies);
  for (const [name, { body, quoted }] of bodies) if (!seen.has(name) && !quoted) inner.push(...liveInBody(body));
  const folded = foldSubstitutions(text, inner);
  let variants = [folded];
  if (folded.includes("$")) {
    for (const [name, values] of variablesOf(folded)) {
      if (values === undefined || values.length === 0 || isSecretVariable(name) || !new RegExp(String.raw`\$\{?${name}\b`).test(folded)) continue;
      const each = variants.length * values.length > VARIANTS_MAX ? [READ_OUTPUT] : values;
      variants = variants.flatMap((variant) => each.map((value) => withVariable(variant, name, value)));
    }
    // A substitution that used such a variable may read as plain now: `$(basename "$f")`.
    variants = [...new Set(variants.map((variant) => foldSubstitutions(variant, inner)))];
  }
  return { variants, inner };
}
